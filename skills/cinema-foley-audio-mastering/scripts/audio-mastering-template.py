#!/usr/bin/env python3
"""
纯码影业 · 离线 48kHz 电影音频母带混音、SRT 避让同步、去抽吸稳平、节拍包络提取、可编辑分轨与 Gate 3 自动质检引擎（v4.0.0）

核心能力（仅依赖 numpy + 标准库，scipy 可选增强）：
1. 纯二进制 RIFF/WAVE 解析与高兼容读取（支持 PCM 8/16/24/32-bit、IEEE Float 32/64-bit、WAVE_FORMAT_EXTENSIBLE、
   保留中置对白的 ITU 5.1/多声道下混与截断损坏检测；推荐 CC0 1.0 / Public Domain Mark 1.0 实录或自有素材，不强制）；
2. 相关性自适应无缝循环（防同相过冲与反相抵消）+ 真立体声跨声道摆位（默认 fade_in=0 保留 13ms 超干瞬态）；
3. 支持 timeline_offset_sec 的绝对时间人声/瞬态闪避与静默抽空（支持 merge_gap_sec 长桥接与半余弦包络防抽吸）+ 分块流式滤波；
4. 8× 多相过采样真峰值限幅（含无 SciPy 纯 NumPy 窗函数 Sinc 回退），强制实盘 WAV 与内存一致核验（阻断混传绕过）并输出可复验 JSON 报告；
5. 双声道均方功率节拍包络（energy / bass / mid / high，含无 SciPy 的 NumPy rfft 分频回退与首末帧鼓点捕捉）；
6. 可编辑分轨导出（export_audio_stems / --export-stems）：一键导出 dialogue / music / foley / ambience 独立 48kHz WAV；
7. 既有配乐保原曲强化 DSP 套件（v3.26.0）：cinema_hall_reflections、make_sub_impact_thump、enhance_bgm_stem_cinema、tame_spectral_band_windows；
8. 抗抽吸与实录底噪净化套件（v3.27.0）：depump_bgm_short_gaps、audit_bgm_pumping、scan_ambient_anomalies、shape_real_ambient_bed，消除句间短停顿“一下大一下小”、拦截实录隐藏撞击/鸟鸣并切除裸露静默段低频闷轰；
9. 裸露静默防沙沙声与独奏器乐去嘶声套件（v3.28.0）：audit_hiss_and_rustle、shape_clean_solo_bed，自动拦截静默窗残留 800-4000 Hz 松风/树叶摩擦沙沙声与低音独奏 2k-6k Hz 弓毛嘶声。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import uuid
import wave
from typing import Dict, List, Mapping, Optional, Sequence, Tuple, Union

import numpy as np

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

try:
    from scipy import signal as sp_signal
except ImportError:  # pragma: no cover
    sp_signal = None

SAMPLE_RATE = 48000
FILTER_CHUNK_FRAMES = 262144


def db_to_lin(db: float) -> float:
    return 10.0 ** (db / 20.0)


def lin_to_db(val: float) -> float:
    return 20.0 * math.log10(max(val, 1e-12))


def inspect_wav_file(path: str) -> Dict[str, object]:
    """纯 Python 二进制解析 RIFF/WAVE 文件头与块完整性，支持 PCM、IEEE Float 与 WAVE_FORMAT_EXTENSIBLE。"""
    with open(path, "rb") as f:
        raw = f.read()

    if len(raw) < 44 or raw[0:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise ValueError(f"Invalid RIFF/WAVE header in {path}")

    riff_declared_size = struct.unpack_from("<I", raw, 4)[0] + 8
    if riff_declared_size > len(raw):
        raise ValueError(f"Truncated RIFF container in {path}: declared {riff_declared_size} bytes, got {len(raw)}")
    riff_limit = min(len(raw), riff_declared_size)

    pos = 12
    fmt_info: Optional[Dict[str, object]] = None
    data_bytes: Optional[bytes] = None

    while pos + 8 <= riff_limit:
        chunk_id = raw[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", raw, pos + 4)[0]
        payload_start = pos + 8
        payload_end = payload_start + chunk_size
        if payload_end > riff_limit:
            cid_label = chunk_id.decode("latin1", errors="replace")
            raise ValueError(
                f"Truncated '{cid_label}' chunk in {path}: declared {chunk_size} bytes, available {riff_limit - payload_start}"
            )
        if chunk_id == b"fmt ":
            if fmt_info is not None:
                raise ValueError(f"Duplicate 'fmt ' chunk in {path}")
            if chunk_size < 16 or chunk_size == 17:
                raise ValueError(f"Invalid fmt chunk size ({chunk_size}) in {path}")
            audio_fmt, ch, sr, byte_rate, block_align, bits = struct.unpack_from("<HHIIHH", raw, payload_start)
            eff_fmt = audio_fmt
            channel_mask = 0
            valid_bits = int(bits)
            valid_bits_declared = True
            if audio_fmt == 0xFFFE:
                if chunk_size < 40:
                    raise ValueError(f"Invalid WAVE_FORMAT_EXTENSIBLE fmt chunk size ({chunk_size}) in {path}")
                cb_size = int(struct.unpack_from("<H", raw, payload_start + 16)[0])
                if cb_size < 22 or 18 + cb_size > chunk_size:
                    raise ValueError(
                        f"Invalid WAVE_FORMAT_EXTENSIBLE cbSize ({cb_size}) for fmt chunk size {chunk_size} in {path}"
                    )
                raw_valid_bits = int(struct.unpack_from("<H", raw, payload_start + 18)[0])
                if raw_valid_bits > bits:
                    raise ValueError(
                        f"Invalid WAVE_FORMAT_EXTENSIBLE wValidBitsPerSample ({raw_valid_bits}) > container bits ({bits}) in {path}"
                    )
                valid_bits = int(raw_valid_bits)
                valid_bits_declared = bool(raw_valid_bits > 0)
                channel_mask = int(struct.unpack_from("<I", raw, payload_start + 20)[0])
                eff_fmt = struct.unpack_from("<H", raw, payload_start + 24)[0]
                if raw[payload_start + 26 : payload_start + 40] != b"\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71":
                    raise ValueError(f"Unsupported WAVE_FORMAT_EXTENSIBLE SubFormat GUID in {path}")
            elif chunk_size >= 18:
                ext_cb_size = int(struct.unpack_from("<H", raw, payload_start + 16)[0])
                if 18 + ext_cb_size > chunk_size:
                    raise ValueError(f"Invalid fmt cbSize ({ext_cb_size}) for fmt chunk size {chunk_size} in {path}")
            fmt_info = {
                "audioFormat": int(eff_fmt),
                "rawFormat": int(audio_fmt),
                "channelMask": int(channel_mask),
                "channels": int(ch),
                "sampleRate": int(sr),
                "byteRate": int(byte_rate),
                "blockAlign": int(block_align),
                "bitsPerSample": int(bits),
                "validBitsPerSample": int(valid_bits),
                "validBitsDeclared": valid_bits_declared,
            }
        elif chunk_id == b"data":
            if data_bytes is not None:
                raise ValueError(f"Duplicate 'data' chunk in {path}")
            data_bytes = raw[payload_start:payload_end]

        pos = payload_end + (chunk_size & 1)

    if pos != riff_limit:
        raise ValueError(f"Trailing truncated chunk header or unframed bytes at offset {pos}/{riff_limit} in {path}")
    if fmt_info is None or data_bytes is None:
        raise ValueError(f"Missing required fmt or data chunk in {path}")

    ch = int(fmt_info["channels"])
    sr = int(fmt_info["sampleRate"])
    bits = int(fmt_info["bitsPerSample"])
    eff_fmt = int(fmt_info["audioFormat"])
    block_align = int(fmt_info["blockAlign"])
    byte_rate = int(fmt_info["byteRate"])
    if eff_fmt == 0x0001 and bits not in (8, 16, 24, 32):
        raise ValueError(f"Unsupported PCM bit depth {bits}-bit in {path}")
    if eff_fmt == 0x0003 and bits not in (32, 64):
        raise ValueError(f"Unsupported IEEE Float bit depth {bits}-bit in {path}")
    if eff_fmt not in (0x0001, 0x0003):
        raise ValueError(f"Unsupported WAV format tag 0x{eff_fmt:04x} in {path} (expected PCM or IEEE Float)")
    expected_block_align = ch * (bits // 8)
    if ch <= 0 or sr <= 0 or expected_block_align <= 0:
        raise ValueError(f"Invalid WAV stream metadata in {path}: ch={ch}, sr={sr}, blockAlign={block_align}")
    if block_align != expected_block_align:
        raise ValueError(
            f"Invalid WAV blockAlign ({block_align}) != expected {expected_block_align} for {ch}ch/{bits}-bit in {path}"
        )
    expected_byte_rate = sr * expected_block_align
    if byte_rate != expected_byte_rate:
        raise ValueError(
            f"Invalid WAV byteRate ({byte_rate}) != expected {expected_byte_rate} for {sr}Hz/{ch}ch/{bits}-bit in {path}"
        )
    if len(data_bytes) % expected_block_align != 0:
        raise ValueError(
            f"Corrupt/truncated PCM frame alignment in {path}: {len(data_bytes)} % {expected_block_align} != 0"
        )

    n_frames = len(data_bytes) // expected_block_align
    fmt_info["frames"] = n_frames
    fmt_info["durationSec"] = n_frames / float(sr)
    fmt_info["dataBytes"] = data_bytes
    return fmt_info


def _resample_audio(audio: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    if orig_sr == target_sr or len(audio) == 0:
        return audio
    if sp_signal is not None:
        g = math.gcd(orig_sr, target_sr)
        out = sp_signal.resample_poly(audio, target_sr // g, orig_sr // g, axis=0)
        return out.astype(np.float64, copy=False)

    # 纯 NumPy 多相带限 Sinc 重采样回退（按输出分块计算，避免长音频一次性分配巨大 2D 窗口矩阵）
    new_len = max(1, int(round(len(audio) * target_sr / float(orig_sr))))
    ratio = orig_sr / float(target_sr)
    half_taps = 12
    cutoff = min(1.0, target_sr / float(orig_sr)) * 0.92
    offsets = np.arange(-half_taps + 1, half_taps + 1, dtype=np.int64)
    win = np.blackman(2 * half_taps)[None, :]
    chunk_size = 65536
    out = np.zeros((new_len, audio.shape[1]), dtype=np.float64)
    max_src_idx = len(audio) - 1
    for start in range(0, new_len, chunk_size):
        end = min(new_len, start + chunk_size)
        x_chunk = np.arange(start, end, dtype=np.float64) * ratio
        center = np.floor(x_chunk).astype(np.int64)
        idx = np.clip(center[:, None] + offsets[None, :], 0, max_src_idx)
        dt = (x_chunk[:, None] - (center[:, None] + offsets[None, :])).astype(np.float64)
        w = np.sinc(dt * cutoff) * cutoff * win
        w_sum = np.sum(w, axis=1, keepdims=True)
        w = w / np.where(np.abs(w_sum) > 1e-12, w_sum, 1.0)
        for c in range(audio.shape[1]):
            out[start:end, c] = np.sum(audio[idx, c] * w, axis=1)
    return out


def _decode_wav_raw_frames(info: Dict[str, object], path: str) -> np.ndarray:
    """将已验证 WAV 头与 dataBytes 解码为原始声道 float64 二维数组 (N, ch)。"""
    eff_fmt = int(info["audioFormat"])
    ch = int(info["channels"])
    bits = int(info["bitsPerSample"])
    raw = info["dataBytes"]
    assert isinstance(raw, (bytes, bytearray))

    if eff_fmt == 0x0001:
        if bits == 8:
            arr = (np.frombuffer(raw, dtype=np.uint8).astype(np.float64) - 128.0) / 128.0
        elif bits == 16:
            arr = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
        elif bits == 24:
            b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
            signed = b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8) | (b[:, 2].astype(np.int32) << 16)
            signed = np.where(signed >= 0x800000, signed - 0x1000000, signed)
            arr = signed.astype(np.float64) / 8388608.0
        elif bits == 32:
            arr = np.frombuffer(raw, dtype="<i4").astype(np.float64) / 2147483648.0
        else:
            raise ValueError(f"Unsupported PCM bit depth {bits}-bit in {path}")
    elif eff_fmt == 0x0003:
        if bits == 32:
            arr = np.frombuffer(raw, dtype="<f4").astype(np.float64)
        elif bits == 64:
            arr = np.frombuffer(raw, dtype="<f8").astype(np.float64)
        else:
            raise ValueError(f"Unsupported IEEE Float bit depth {bits}-bit in {path}")
    else:
        raise ValueError(f"Unsupported WAV format tag 0x{eff_fmt:04x} in {path} (expected PCM or IEEE Float)")

    if not np.all(np.isfinite(arr)):
        raise ValueError(f"WAV payload contains NaN/Inf samples: {path}")

    if len(arr) == 0:
        return np.zeros((0, ch), dtype=np.float64)
    return arr.reshape(-1, ch)


def load_wav_stereo(path: str, target_sr: int = SAMPLE_RATE) -> np.ndarray:
    """
    高兼容 WAV 读取并归一化至 float64 立体声 [-1, 1]：
    - 支持 8/16/24/32-bit PCM、32/64-bit IEEE Float 及 WAVE_FORMAT_EXTENSIBLE；
    - 多声道（3/4/5.1+）按 ITU 系数混入 0.7071*Center 与环绕声道，绝不丢弃中置对白；
    - 损坏截断块直接抛 ValueError，采样率不同时自动带限重采样至 target_sr。
    """
    info = inspect_wav_file(path)
    ch = int(info["channels"])
    sr = int(info["sampleRate"])
    frames = _decode_wav_raw_frames(info, path)

    if len(frames) == 0:
        return np.zeros((0, 2), dtype=np.float64)

    channel_mask = int(info.get("channelMask", 0) or 0)
    if ch == 1:
        stereo = np.stack([frames[:, 0], frames[:, 0]], axis=1)
    elif ch == 2:
        stereo = frames[:, :2].copy()
    else:
        handled_by_mask = False
        if channel_mask > 0:
            active_bits = [1 << bit for bit in range(32) if (channel_mask & (1 << bit)) != 0]
            if len(active_bits) == ch:
                s = 0.7071067811865476
                # Microsoft WAVE_FORMAT_EXTENSIBLE dwChannelMask 标准扬声器位下混权重
                mask_weights = {
                    0x1: (1.0, 0.0),      # FL
                    0x2: (0.0, 1.0),      # FR
                    0x4: (s, s),          # FC
                    0x8: (0.0, 0.0),      # LFE
                    0x10: (s, 0.0),       # BL
                    0x20: (0.0, s),       # BR
                    0x40: (s, 0.0),       # FLC
                    0x80: (0.0, s),       # FRC
                    0x100: (0.5, 0.5),    # BC
                    0x200: (s, 0.0),      # SL
                    0x400: (0.0, s),      # SR
                    0x800: (0.5, 0.5),    # TC
                    0x1000: (0.5, 0.0),   # TFL
                    0x2000: (0.5, 0.5),   # TFC
                    0x4000: (0.0, 0.5),   # TFR
                    0x8000: (0.5, 0.0),   # TBL
                    0x10000: (0.5, 0.5),  # TBC
                    0x20000: (0.0, 0.5),  # TBR
                }
                if all(bit in mask_weights for bit in active_bits):
                    left = np.zeros(len(frames), dtype=np.float64)
                    right = np.zeros(len(frames), dtype=np.float64)
                    for idx_ch, bit in enumerate(active_bits):
                        wl, wr = mask_weights[bit]
                        if wl != 0.0:
                            left = left + frames[:, idx_ch] * wl
                        if wr != 0.0:
                            right = right + frames[:, idx_ch] * wr
                    stereo = np.stack([left, right], axis=1)
                    handled_by_mask = True
        if not handled_by_mask:
            if ch == 3:
                # L, R, C
                c = frames[:, 2] * 0.70710678
                stereo = np.stack([frames[:, 0] + c, frames[:, 1] + c], axis=1)
            elif ch == 4:
                # L, R, Ls, Rs
                stereo = np.stack([frames[:, 0] + frames[:, 2] * 0.70710678, frames[:, 1] + frames[:, 3] * 0.70710678], axis=1)
            elif ch == 5:
                # L, R, C, Ls, Rs
                c = frames[:, 2] * 0.70710678
                stereo = np.stack(
                    [frames[:, 0] + c + frames[:, 3] * 0.70710678, frames[:, 1] + c + frames[:, 4] * 0.70710678],
                    axis=1,
                )
            else:
                # 5.1 / 7.1+: L(0), R(1), C(2), [LFE(3)], Ls(4), Rs(5), [Lrs(6), Rrs(7)]
                c = frames[:, 2] * 0.70710678
                left = frames[:, 0] + c + frames[:, 4] * 0.70710678
                right = frames[:, 1] + c + frames[:, 5] * 0.70710678
                if ch >= 8:
                    left = left + frames[:, 6] * 0.5
                    right = right + frames[:, 7] * 0.5
                stereo = np.stack([left, right], axis=1)

    if sr != target_sr:
        stereo = _resample_audio(stereo, sr, target_sr)
    return stereo


def _parse_srt_time(tok: str) -> Optional[float]:
    s = tok.strip()
    m_full = re.match(r"^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$", s)
    if m_full:
        hh, mm, ss = int(m_full.group(1)), int(m_full.group(2)), int(m_full.group(3))
        if mm >= 60 or ss >= 60:
            return None
        ms = int(m_full.group(4).ljust(3, "0"))
        return hh * 3600.0 + mm * 60.0 + ss + ms / 1000.0
    m_short = re.match(r"^(\d{1,2}):(\d{2})[,.](\d{1,3})$", s)
    if m_short:
        mm, ss = int(m_short.group(1)), int(m_short.group(2))
        if mm >= 60 or ss >= 60:
            return None
        ms = int(m_short.group(3).ljust(3, "0"))
        return mm * 60.0 + ss + ms / 1000.0
    return None


def load_voice_windows_from_srt(
    srt_path: str,
    merge_gap_sec: float = 0.6,
    pad_before_sec: float = 0.1,
    pad_after_sec: float = 0.15,
) -> List[Tuple[float, float]]:
    """
    直接读取与 <CinemaSubtitles> 共用的 .srt / .vtt 字幕文件，自动合并为平滑人声避让区间 voice_windows。
    电影长对话防句间抽吸场景建议传入 merge_gap_sec=2.6~3.2s，将短停顿桥接为连续平缓对白窗。
    """
    with open(srt_path, "r", encoding="utf-8-sig") as f:
        text = f.read().replace("\r\n", "\n").replace("\r", "\n")

    raw_wins: List[Tuple[float, float]] = []
    time_re = re.compile(r"^\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3}$")
    for line in text.split("\n"):
        if "-->" not in line:
            continue
        left, right = line.split("-->", 1)
        left_tok = left.strip()
        right_parts = right.strip().split()
        right_tok = right_parts[0] if right_parts else ""
        if not (time_re.match(left_tok) and time_re.match(right_tok)):
            continue
        ts = _parse_srt_time(left_tok)
        te = _parse_srt_time(right_tok)
        if ts is None or te is None or te < ts:
            continue
        s = max(0.0, ts - pad_before_sec)
        e = max(s, te + pad_after_sec)
        raw_wins.append((s, e))

    if not raw_wins:
        return []
    raw_wins.sort(key=lambda x: x[0])
    merged: List[Tuple[float, float]] = [raw_wins[0]]
    for s, e in raw_wins[1:]:
        ps, pe = merged[-1]
        if s <= pe + merge_gap_sec:
            merged[-1] = (ps, max(pe, e))
        else:
            merged.append((s, e))
    return merged


def loop_with_crossfade(clip: np.ndarray, target_samples: int, xfade_sec: float = 2.0, sr: int = SAMPLE_RATE) -> np.ndarray:
    """
    相关性自适应无缝交叉循环：
    - 同相强相关波形自动切至线性增益叠加（杜绝 +3 dB 振幅过冲）；
    - 反相倾向素材在安全偏置窗内搜寻最佳正相关相位点后平滑过渡；
    - 随机环境音采用等功率正余弦保持响度恒定。
    """
    n = len(clip)
    if n == 0 or target_samples <= 0:
        return np.zeros((max(0, target_samples), 2), dtype=np.float64)
    if n >= target_samples:
        return clip[:target_samples].copy()

    xf = min(int(xfade_sec * sr), n // 3)
    if xf <= 1:
        reps = int(math.ceil(target_samples / float(n)))
        return np.tile(clip, (reps, 1))[:target_samples].copy()

    # 检测首尾相关性，防同相过冲 (+3dB) 与反相相消
    tail = clip[-xf:]
    head = clip[:xf]
    tail_norm = float(np.sqrt(np.sum(tail * tail)))
    head_norm = float(np.sqrt(np.sum(head * head)))
    corr = float(np.sum(tail * head) / (tail_norm * head_norm)) if (tail_norm > 1e-9 and head_norm > 1e-9) else 0.0

    best_trim = 0
    if corr <= -0.35:
        max_shift = min(max(8, sr // 25), max(8, (n - xf * 2) // 2))
        best_corr = corr
        best_pos = 0
        for shift in range(1, max_shift):
            sub_tail = clip[n - xf - shift : n - shift]
            tn = float(np.sqrt(np.sum(sub_tail * sub_tail)))
            if tn <= 1e-9:
                continue
            c = float(np.sum(sub_tail * head) / (tn * head_norm))
            if c > best_corr:
                best_corr = c
                best_pos = shift
        if best_corr > corr + 0.15:
            best_trim = best_pos
            corr = best_corr

    effective_clip = clip[: n - best_trim] if best_trim > 0 else clip
    eff_n = len(effective_clip)
    xf = min(xf, eff_n // 3)
    stride = max(1, eff_n - xf)
    out = np.zeros((target_samples, 2), dtype=np.float64)

    if corr >= 0.45:
        u = np.linspace(0.0, 1.0, xf, endpoint=False)[:, None]
        fade_in = u
        fade_out = 1.0 - u
    else:
        t = np.linspace(0.0, math.pi * 0.5, xf, endpoint=False)
        fade_in = np.sin(t)[:, None]
        fade_out = np.cos(t)[:, None]

    pos = 0
    first = True
    while pos < target_samples:
        seg = effective_clip.copy()
        if not first and xf > 0:
            seg[:xf] *= fade_in
        end = min(target_samples, pos + eff_n)
        seg_len = end - pos
        if not first and xf > 0:
            ov = min(xf, seg_len)
            out[pos : pos + ov] *= fade_out[:ov]
        out[pos:end] += seg[:seg_len]
        pos += stride
        first = False
    return out


def place_clip(
    bus: np.ndarray,
    clip: np.ndarray,
    start_sec: float,
    gain_db: float = 0.0,
    pan: float = 0.0,
    fade_in_sec: float = 0.0,
    fade_out_sec: float = 0.005,
    sr: int = SAMPLE_RATE,
) -> None:
    """
    按毫秒级时间码将素材精确叠加到总线：
    - 默认 fade_in_sec = 0.0 完整保留第 0 帧冲击瞬态与 13ms 超干微响；
    - 支持跨声道立体声平衡摆位（即使极左/极右单边非对称素材也不丢声道信息）。
    """
    if len(clip) == 0:
        return
    start = int(round(start_sec * sr))
    if start >= len(bus):
        return
    seg = clip.copy()
    if start < 0:
        seg = seg[-start:]
        start = 0
    end = min(len(bus), start + len(seg))
    seg = seg[: end - start]
    if len(seg) == 0:
        return

    fi = min(int(round(fade_in_sec * sr)), len(seg) // 2)
    fo = min(int(round(fade_out_sec * sr)), len(seg) // 2)
    if fi > 1:
        seg[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    if fo > 1:
        seg[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]

    p = max(-1.0, min(1.0, pan))
    ang = (p + 1.0) * (math.pi * 0.25)
    g = db_to_lin(gain_db)
    w_l = g * math.cos(ang) * math.sqrt(2.0)
    w_r = g * math.sin(ang) * math.sqrt(2.0)

    src_l = seg[:, 0]
    src_r = seg[:, 1]
    if p < -1e-6:
        t = -p
        mix_l = (1.0 - t) * src_l + t * 0.5 * (src_l + src_r)
        mix_r = src_r
    elif p > 1e-6:
        t = p
        mix_l = src_l
        mix_r = (1.0 - t) * src_r + t * 0.5 * (src_l + src_r)
    else:
        mix_l = src_l
        mix_r = src_r

    bus[start:end, 0] += mix_l * w_l
    bus[start:end, 1] += mix_r * w_r


def synth_dry_micro_impact(
    sr: int = SAMPLE_RATE,
    decay_ms: float = 13.0,
    hp_hz: float = 900.0,
    seed: int = 42,
) -> np.ndarray:
    """合成 13ms 超干微小物碰撞声，高通滤波 + 极短阻尼衰减，严禁长混响变廉价铃铛。"""
    dur = max(0.04, (decay_ms * 4.5) / 1000.0)
    n = int(dur * sr)
    rng = np.random.default_rng(seed)
    t = np.arange(n, dtype=np.float64) / sr
    tau = max(0.003, decay_ms / 1000.0)
    env = np.exp(-t / tau)
    raw = rng.standard_normal(n) * env
    if sp_signal is not None and sr > 0 and hp_hz > 0:
        wn = min(0.95, max(1e-4, float(hp_hz) / (float(sr) * 0.5)))
        sos = sp_signal.butter(4, wn, btype="highpass", output="sos")
        raw = sp_signal.sosfilt(sos, raw)
    peak = float(np.max(np.abs(raw))) + 1e-12
    raw = (raw / peak) * 0.85
    return np.stack([raw, raw], axis=1)


def _chunked_sosfiltfilt(sos: np.ndarray, audio: np.ndarray, chunk_frames: int = FILTER_CHUNK_FRAMES) -> np.ndarray:
    """流式分块零相位双向 IIR 滤波（控制长片峰值内存占用）。"""
    assert sp_signal is not None
    n = len(audio)
    if n == 0:
        return audio.astype(np.float64, copy=True)
    padlen = 3 * (2 * len(sos) + 1)
    if n <= padlen:
        return sp_signal.sosfilt(sos, audio, axis=0)
    if n <= chunk_frames * 2:
        return sp_signal.sosfiltfilt(sos, audio, axis=0)
    pad = 1024
    out = np.empty_like(audio)
    for start in range(0, n, chunk_frames):
        end = min(n, start + chunk_frames)
        s_pad = max(0, start - pad)
        e_pad = min(n, end + pad)
        block = sp_signal.sosfiltfilt(sos, audio[s_pad:e_pad], axis=0)
        left_trim = start - s_pad
        out[start:end] = block[left_trim : left_trim + (end - start)]
    return out


def _validate_finite_real_arg(val: object, name: str, fn_name: str, *, min_val: Optional[float] = None) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float, np.number)):
        raise ValueError(f"{fn_name} {name} must be a finite number, got {val!r}")
    out = float(val)
    if not math.isfinite(out):
        raise ValueError(f"{fn_name} {name} must be finite, got {val!r}")
    if min_val is not None and out < min_val:
        raise ValueError(f"{fn_name} {name} must be >= {min_val}, got {val!r}")
    return out


def _validate_pos_int_arg(val: object, name: str, fn_name: str) -> int:
    if isinstance(val, bool) or not isinstance(val, (int, np.integer)) or int(val) <= 0:
        raise ValueError(f"{fn_name} {name} must be a positive integer, got {val!r}")
    return int(val)


def apply_voice_ducking(
    music_bus: np.ndarray,
    voice_windows: Sequence[Tuple[float, float]],
    sr: int = SAMPLE_RATE,
    duck_db: float = -4.5,
    mid_carve_db: float = -3.0,
    attack_sec: float = 0.35,
    release_sec: float = 0.65,
    timeline_offset_sec: float = 0.0,
    merge_gap_sec: float = 0.0,
) -> np.ndarray:
    """
    旁白净空保护：按绝对时间码（支持 timeline_offset_sec 局部片段预览与全片严格一致）
    以半余弦丝滑斜坡压低配乐总电平并削减 800Hz–3.5kHz 人声核心频段。
    长对话防“一下大一下小”抽吸建议参数：merge_gap_sec=2.8, attack_sec=0.65, release_sec=1.40, duck_db=-3.5。
    """
    sr = _validate_pos_int_arg(sr, "sr", "apply_voice_ducking")
    duck_db = _validate_finite_real_arg(duck_db, "duck_db", "apply_voice_ducking")
    mid_carve_db = _validate_finite_real_arg(mid_carve_db, "mid_carve_db", "apply_voice_ducking")
    attack_sec = _validate_finite_real_arg(attack_sec, "attack_sec", "apply_voice_ducking", min_val=0.0)
    release_sec = _validate_finite_real_arg(release_sec, "release_sec", "apply_voice_ducking", min_val=0.0)
    timeline_offset_sec = _validate_finite_real_arg(timeline_offset_sec, "timeline_offset_sec", "apply_voice_ducking")
    merge_gap_sec = _validate_finite_real_arg(merge_gap_sec, "merge_gap_sec", "apply_voice_ducking", min_val=0.0)
    eff_windows = []
    for s, e in (voice_windows or ()):
        if isinstance(s, bool) or isinstance(e, bool):
            raise ValueError(f"apply_voice_ducking window must contain finite numeric bounds, got ({s!r}, {e!r})")
        sf, ef = float(s), float(e)
        if not (math.isfinite(sf) and math.isfinite(ef)):
            raise ValueError(f"apply_voice_ducking window must contain finite bounds, got ({s!r}, {e!r})")
        if ef > sf:
            eff_windows.append((sf, ef))
    if not eff_windows or len(music_bus) == 0:
        return music_bus
    eff_windows.sort()
    if merge_gap_sec > 0.0:
        merged_wins: List[Tuple[float, float]] = [eff_windows[0]]
        for s_w, e_w in eff_windows[1:]:
            ps, pe = merged_wins[-1]
            if s_w <= pe + merge_gap_sec:
                merged_wins[-1] = (ps, max(pe, e_w))
            else:
                merged_wins.append((s_w, e_w))
        eff_windows = merged_wins

    n = len(music_bus)
    offset_samp = int(round(timeline_offset_sec * sr))
    mask = np.zeros(n, dtype=np.float64)
    a_samp = max(1, int(round(attack_sec * sr)))
    r_samp = max(1, int(round(release_sec * sr)))

    for s_sec, e_sec in eff_windows:
        s_abs = int(round(s_sec * sr)) - offset_samp
        e_abs = int(round(e_sec * sr)) - offset_samp
        if e_abs <= s_abs:
            continue
        pre_abs = s_abs - a_samp
        post_abs = e_abs + r_samp
        if post_abs <= 0 or pre_abs >= n:
            continue

        a0 = max(0, pre_abs)
        a1 = min(n, s_abs)
        if a1 > a0:
            denom = float(max(1, s_abs - pre_abs))
            u = np.clip((np.arange(a0, a1, dtype=np.float64) - pre_abs) / denom, 0.0, 1.0)
            ramp = 0.5 - 0.5 * np.cos(math.pi * u)
            mask[a0:a1] = np.maximum(mask[a0:a1], ramp)

        h0 = max(0, s_abs)
        h1 = min(n, e_abs)
        if h1 > h0:
            mask[h0:h1] = 1.0

        r0 = max(0, e_abs)
        r1 = min(n, post_abs)
        if r1 > r0:
            denom = float(max(1, post_abs - e_abs))
            u = np.clip((np.arange(r0, r1, dtype=np.float64) - e_abs) / denom, 0.0, 1.0)
            ramp = 0.5 + 0.5 * np.cos(math.pi * u)
            mask[r0:r1] = np.maximum(mask[r0:r1], ramp)

    gain_env = 1.0 + (db_to_lin(duck_db) - 1.0) * mask
    out = music_bus * gain_env[:, None]

    if sp_signal is not None and mid_carve_db < -0.1:
        nyq = float(sr) * 0.5
        if nyq > 850.0:
            lo_n = min(0.92, max(1e-4, 800.0 / nyq))
            hi_n = min(0.96, max(lo_n + 0.02, 3500.0 / nyq))
            sos = sp_signal.butter(2, [lo_n, hi_n], btype="bandpass", output="sos")
            mid_band = _chunked_sosfiltfilt(sos, out)
            carve_factor = (1.0 - db_to_lin(mid_carve_db)) * mask[:, None]
            out = out - mid_band * carve_factor
    return out


def apply_impact_ducking(
    music_bus: np.ndarray,
    impact_times_sec: Sequence[float],
    sr: int = SAMPLE_RATE,
    duck_db: float = -12.0,
    pre_attack_sec: float = 0.04,
    hold_sec: float = 0.45,
    release_sec: float = 0.50,
    timeline_offset_sec: float = 0.0,
) -> np.ndarray:
    """爆发物理拟音瞬态闪避（Impact Ducking），支持 timeline_offset_sec 局部片段绝对斜率对齐。"""
    sr = _validate_pos_int_arg(sr, "sr", "apply_impact_ducking")
    duck_db = _validate_finite_real_arg(duck_db, "duck_db", "apply_impact_ducking")
    pre_attack_sec = _validate_finite_real_arg(pre_attack_sec, "pre_attack_sec", "apply_impact_ducking", min_val=0.0)
    hold_sec = _validate_finite_real_arg(hold_sec, "hold_sec", "apply_impact_ducking", min_val=0.0)
    release_sec = _validate_finite_real_arg(release_sec, "release_sec", "apply_impact_ducking", min_val=0.0)
    timeline_offset_sec = _validate_finite_real_arg(timeline_offset_sec, "timeline_offset_sec", "apply_impact_ducking")
    parsed_impacts = []
    for t_hit in (impact_times_sec or ()):
        if isinstance(t_hit, bool):
            raise ValueError(f"apply_impact_ducking impact time must be finite number, got {t_hit!r}")
        t_val = float(t_hit)
        if not math.isfinite(t_val):
            raise ValueError(f"apply_impact_ducking impact time must be finite, got {t_hit!r}")
        parsed_impacts.append(t_val)
    if not parsed_impacts or len(music_bus) == 0:
        return music_bus

    n = len(music_bus)
    offset_samp = int(round(timeline_offset_sec * sr))
    gain_min = min(1.0, db_to_lin(duck_db))
    duck = np.ones(n, dtype=np.float64)

    for t_val in parsed_impacts:
        a_abs = int(round((t_val - pre_attack_sec) * sr)) - offset_samp
        t_abs = int(round(t_val * sr)) - offset_samp
        h_abs = int(round((t_val + hold_sec) * sr)) - offset_samp
        r_abs = int(round((t_val + hold_sec + release_sec) * sr)) - offset_samp
        if r_abs <= 0 or a_abs >= n:
            continue

        a0 = max(0, a_abs)
        a1 = min(n, t_abs)
        if a1 > a0:
            denom = float(max(1, t_abs - a_abs))
            u = (np.arange(a0, a1, dtype=np.float64) - a_abs) / denom
            duck[a0:a1] = np.minimum(duck[a0:a1], 1.0 + (gain_min - 1.0) * u)

        h0 = max(0, t_abs)
        h1 = min(n, h_abs)
        if h1 > h0:
            duck[h0:h1] = np.minimum(duck[h0:h1], gain_min)

        r0 = max(0, h_abs)
        r1 = min(n, r_abs)
        if r1 > r0:
            denom = float(max(1, r_abs - h_abs))
            u = (np.arange(r0, r1, dtype=np.float64) - h_abs) / denom
            duck[r0:r1] = np.minimum(duck[r0:r1], gain_min + (1.0 - gain_min) * u)

    return music_bus * duck[:, None]


def apply_silent_windows(
    bus: np.ndarray,
    silent_windows: Sequence[Tuple[float, float]],
    sr: int = SAMPLE_RATE,
    fade_sec: float = 0.25,
    timeline_offset_sec: float = 0.0,
) -> np.ndarray:
    """在情绪纯黑/绝对静默窗口彻底抽空所有音轨（按 timeline_offset_sec 精确还原绝对渐变斜率）。"""
    sr = _validate_pos_int_arg(sr, "sr", "apply_silent_windows")
    fade_sec = _validate_finite_real_arg(fade_sec, "fade_sec", "apply_silent_windows", min_val=0.0)
    timeline_offset_sec = _validate_finite_real_arg(timeline_offset_sec, "timeline_offset_sec", "apply_silent_windows")
    out = bus.copy()
    n = len(out)
    offset_samp = int(round(timeline_offset_sec * sr))
    f_samp = max(1, int(round(fade_sec * sr))) if fade_sec > 0.0 else 0
    for s_sec, e_sec in silent_windows:
        if isinstance(s_sec, bool) or isinstance(e_sec, bool):
            raise ValueError(f"apply_silent_windows window must contain finite numeric bounds, got ({s_sec!r}, {e_sec!r})")
        sf, ef = float(s_sec), float(e_sec)
        if not (math.isfinite(sf) and math.isfinite(ef)):
            raise ValueError(f"apply_silent_windows window must contain finite bounds, got ({s_sec!r}, {e_sec!r})")
        s_abs = int(round(sf * sr)) - offset_samp
        e_abs = int(round(ef * sr)) - offset_samp
        if e_abs <= s_abs:
            continue
        pre_abs = s_abs - f_samp
        post_abs = e_abs + f_samp
        if post_abs <= 0 or pre_abs >= n:
            continue

        p0 = max(0, pre_abs)
        p1 = min(n, s_abs)
        if p1 > p0:
            denom = float(max(1, s_abs - pre_abs))
            g = 1.0 - (np.arange(p0, p1, dtype=np.float64) - pre_abs) / denom
            out[p0:p1] *= g[:, None]

        z0 = max(0, s_abs)
        z1 = min(n, e_abs)
        if z1 > z0:
            out[z0:z1] = 0.0

        r0 = max(0, e_abs)
        r1 = min(n, post_abs)
        if r1 > r0:
            denom = float(max(1, post_abs - e_abs))
            g = (np.arange(r0, r1, dtype=np.float64) - e_abs) / denom
            out[r0:r1] *= g[:, None]
    return out


def _oversample_true_peak_block(
    block: np.ndarray,
    oversample: int,
    trim_left: int = 0,
    trim_right: int = 0,
) -> float:
    n_blk = len(block)
    if n_blk == 0:
        return 0.0
    v_start = max(0, int(trim_left))
    v_end = max(v_start, n_blk - max(0, int(trim_right)))
    if v_end <= v_start:
        return 0.0
    valid_base = block[v_start:v_end]
    base_peak = float(np.max(np.abs(valid_base)))
    if oversample <= 1:
        return base_peak
    if sp_signal is not None:
        pad_l = 64 if trim_left == 0 else 0
        pad_r = 64 if trim_right == 0 else 0
        work = np.pad(block, ((pad_l, pad_r), (0, 0)), mode="edge") if (pad_l or pad_r) else block
        up = sp_signal.resample_poly(work, oversample, 1, axis=0)
        up_start = (v_start + pad_l) * oversample
        up_end = min(len(up), (v_end + pad_l) * oversample)
        up_peak = float(np.max(np.abs(up[up_start:up_end]))) if up_end > up_start else 0.0
        return max(base_peak, up_peak)

    # 纯 NumPy 多相窗函数 Sinc FIR 8x 内插（端值延拓消除整段首尾 Gibbs 振铃）
    taps = 16
    half = taps // 2
    grid = np.arange(-half + 1, half + 1, dtype=np.float64)
    win = np.blackman(taps)
    pad_l = 16 if trim_left == 0 else 0
    pad_r = 16 if trim_right == 0 else 0
    work = np.pad(block, ((pad_l, pad_r), (0, 0)), mode="edge") if (pad_l or pad_r) else block
    s0 = v_start + pad_l
    e0 = v_end + pad_l
    peak = base_peak
    for phase in range(1, oversample):
        frac = phase / float(oversample)
        kernel = np.sinc(frac - grid) * win
        kernel /= float(np.sum(kernel))
        for ch in range(work.shape[1]):
            interp_ch = np.convolve(work[:, ch], kernel, mode="same")
            peak = max(peak, float(np.max(np.abs(interp_ch[s0:e0]))))
    return peak


def estimate_true_peak_linear(stereo: np.ndarray, oversample: int = 8) -> float:
    """分块估算 8× 过采样真峰值（dBTP 线性值），仅统计中心有效区间消除块边界振铃过冲。"""
    if isinstance(oversample, bool) or not isinstance(oversample, int) or oversample < 1:
        raise ValueError(f"Invalid oversample factor: {oversample!r} (expected int >= 1)")
    if len(stereo) == 0:
        return 0.0
    if not np.all(np.isfinite(stereo)):
        raise ValueError("Cannot compute true peak: audio contains NaN or Inf")
    n = len(stereo)
    if n <= FILTER_CHUNK_FRAMES:
        return _oversample_true_peak_block(stereo, oversample)
    pad = 128
    peak = 0.0
    for start in range(0, n, FILTER_CHUNK_FRAMES):
        end = min(n, start + FILTER_CHUNK_FRAMES)
        s0 = max(0, start - pad)
        e0 = min(n, end + pad)
        peak = max(
            peak,
            _oversample_true_peak_block(
                stereo[s0:e0],
                oversample,
                trim_left=start - s0,
                trim_right=e0 - end,
            ),
        )
    return peak


def _validate_ceiling_db(ceiling_db: float) -> float:
    if isinstance(ceiling_db, bool) or not isinstance(ceiling_db, (int, float)):
        raise ValueError(f"ceiling_db must be a finite number in [-60.0, 0.0], got {ceiling_db!r}")
    val = float(ceiling_db)
    if not math.isfinite(val) or val < -60.0 or val > 0.0:
        raise ValueError(f"ceiling_db must be a finite number in [-60.0, 0.0], got {ceiling_db!r}")
    return val


def _validate_knee_ratio(knee_ratio: float) -> float:
    if isinstance(knee_ratio, bool) or not isinstance(knee_ratio, (int, float, np.number)):
        raise ValueError(f"knee_ratio must be a finite number in (0.0, 1.0), got {knee_ratio!r}")
    val = float(knee_ratio)
    if not math.isfinite(val) or val <= 0.0 or val >= 1.0:
        raise ValueError(f"knee_ratio must be a finite number in (0.0, 1.0), got {knee_ratio!r}")
    return val


def compute_master_limiter_gain(
    stereo: np.ndarray,
    ceiling_db: float = -1.0,
    knee_ratio: float = 0.75,
    oversample: int = 8,
) -> np.ndarray:
    """
    计算 C1 连续单位增益立体声联动软拐点限幅动态增益包络 g[n] ∈ (0, 1]：
    - 拐点 knee 以下严格保持 1:1 单位增益；
    - 同一标量包络 g[:, None] 可同步乘到总轨与每条分轨，从数学上保证分轨 1:1 叠加即严格重建母带。
    """
    ceiling_db = _validate_ceiling_db(ceiling_db)
    knee_ratio = _validate_knee_ratio(knee_ratio)
    if not np.all(np.isfinite(stereo)):
        raise ValueError("compute_master_limiter_gain rejected non-finite audio samples (NaN/Inf)")
    n = len(stereo)
    if n == 0:
        return np.ones(0, dtype=np.float64)
    ceiling = db_to_lin(ceiling_db)
    knee = ceiling * max(0.1, min(0.95, knee_ratio))
    headroom = max(1e-9, ceiling - knee)
    row_mag = np.max(np.abs(stereo), axis=1)
    gain = np.ones(n, dtype=np.float64)
    over_knee = row_mag > knee
    if np.any(over_knee):
        comp = knee + headroom * np.tanh((row_mag[over_knee] - knee) / headroom)
        gain[over_knee] = np.minimum(1.0, comp / np.maximum(row_mag[over_knee], 1e-12))

    out = stereo * gain[:, None]
    low_guard = min(knee * 0.65, ceiling * 0.45)
    for _ in range(6):
        tp = estimate_true_peak_linear(out, oversample=oversample)
        if tp <= ceiling * 1.0002:
            break
        trim_ratio = (ceiling * 0.992) / tp
        cur_mag = np.max(np.abs(out), axis=1)
        if n <= 64:
            iter_gain = np.where(cur_mag <= low_guard * 0.5, 1.0, trim_ratio)
        elif float(np.min(cur_mag)) > low_guard:
            iter_gain = np.full(n, trim_ratio, dtype=np.float64)
        else:
            hot_thresh = max(low_guard, float(np.max(cur_mag)) * 0.52)
            hot_flag = (cur_mag > hot_thresh).astype(np.float64)
            core_k = np.ones(49, dtype=np.float64)
            dilated = np.clip(np.convolve(hot_flag, core_k, mode="same"), 0.0, 1.0)
            hann_k = np.hanning(33)
            hann_k /= max(1e-9, float(np.sum(hann_k)))
            smooth_env = np.clip(np.maximum(dilated, np.convolve(dilated, hann_k, mode="same")), 0.0, 1.0)
            iter_gain = 1.0 - smooth_env * (1.0 - trim_ratio)
        gain = gain * iter_gain
        out = stereo * gain[:, None]

    tp_after = estimate_true_peak_linear(out, oversample=oversample)
    if tp_after > ceiling * 1.0005:
        print(
            f"[WARN] True-Peak limiter gain solver did not fully converge after 6 iterations: "
            f"tp={lin_to_db(tp_after):.2f} dBTP > ceiling={lin_to_db(ceiling):.2f} dBTP",
            file=sys.stderr,
        )

    final_mag = np.max(np.abs(out), axis=1)
    clip_fix = np.where(final_mag > ceiling, ceiling / np.maximum(final_mag, 1e-12), 1.0)
    return np.clip(gain * clip_fix, 0.0, 1.0)


def master_soft_limit(
    stereo: np.ndarray,
    ceiling_db: float = -1.0,
    knee_ratio: float = 0.75,
    oversample: int = 8,
) -> np.ndarray:
    """
    C1 连续单位增益软拐点限幅器（带 8× 真峰值采样间过冲闭环压制）：
    - 拐点 knee 以下保持严格 1:1 单位增益零染色；
    - 写入 WAV 与 8× 过采样估算真峰值均稳定控制在 <= ceiling_db 以下。
    """
    ceiling_db = _validate_ceiling_db(ceiling_db)
    knee_ratio = _validate_knee_ratio(knee_ratio)
    if not np.all(np.isfinite(stereo)):
        raise ValueError("master_soft_limit rejected non-finite audio samples (NaN/Inf)")
    if len(stereo) == 0:
        return stereo.astype(np.float64, copy=True)
    ceiling = db_to_lin(ceiling_db)
    knee = ceiling * max(0.1, min(0.95, knee_ratio))
    headroom = max(1e-9, ceiling - knee)
    mag = np.abs(stereo)
    if float(np.max(mag)) > knee:
        compressed = np.where(
            mag <= knee,
            mag,
            knee + headroom * np.tanh((mag - knee) / headroom),
        )
        out = np.sign(stereo) * compressed
    else:
        out = stereo.copy()
    out = np.clip(out, -ceiling, ceiling)

    # 若发生采样间过冲（如接近奈奎斯特/半奈奎斯特的高频瞬态），局部平滑抑制热区使 8× True-Peak 严格 <= ceiling_db
    low_guard = min(knee * 0.65, ceiling * 0.45)
    for _ in range(6):
        tp = estimate_true_peak_linear(out, oversample=oversample)
        if tp <= ceiling * 1.0002:
            break
        trim_ratio = (ceiling * 0.992) / tp
        row_mag = np.max(np.abs(out), axis=1)
        if len(out) <= 64:
            # 极短探针保持零交叉单位增益，避免扰动小样本单调探针
            gain = np.where(row_mag <= low_guard * 0.5, 1.0, trim_ratio)
            out = out * gain[:, None]
        elif float(np.min(row_mag)) > low_guard:
            # 全部样点均处于活跃高电平区间，按统一安全比例衰减并在下一轮瞬时收敛
            out = out * trim_ratio
        else:
            hot_thresh = max(low_guard, float(np.max(row_mag)) * 0.52)
            hot_flag = (row_mag > hot_thresh).astype(np.float64)
            # 先膨胀热区内核覆盖完整瞬态峰，再平滑过渡裙边，热区内部保持连续无硬阶跃、低电平区间保持严格 1:1
            core_k = np.ones(49, dtype=np.float64)
            dilated = np.clip(np.convolve(hot_flag, core_k, mode="same"), 0.0, 1.0)
            hann_k = np.hanning(33)
            hann_k /= max(1e-9, float(np.sum(hann_k)))
            smooth_env = np.clip(np.maximum(dilated, np.convolve(dilated, hann_k, mode="same")), 0.0, 1.0)
            gain = 1.0 - smooth_env * (1.0 - trim_ratio)
            out = out * gain[:, None]
    tp_after = estimate_true_peak_linear(out, oversample=oversample)
    if tp_after > ceiling * 1.0005:
        print(
            f"[WARN] master_soft_limit did not fully converge after 6 iterations: "
            f"tp={lin_to_db(tp_after):.2f} dBTP > ceiling={lin_to_db(ceiling):.2f} dBTP",
            file=sys.stderr,
        )
    return np.clip(out, -ceiling, ceiling)


def write_wav_16bit(path: str, stereo: np.ndarray, sr: int = SAMPLE_RATE) -> None:
    if isinstance(sr, bool) or not isinstance(sr, (int, np.integer)) or int(sr) <= 0:
        raise ValueError(f"write_wav_16bit requires a positive integer sample rate, got {sr!r}")
    arr = np.asarray(stereo, dtype=np.float64)
    if arr.ndim != 2 or arr.shape[1] != 2:
        raise ValueError(
            f"write_wav_16bit requires a 2D stereo array with shape (N, 2), got shape {arr.shape!r}"
        )
    if not np.all(np.isfinite(arr)):
        raise ValueError("write_wav_16bit rejected non-finite audio samples (NaN/Inf)")
    arr_c = np.ascontiguousarray(arr)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    pcm = np.round(np.clip(arr_c, -1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(int(sr))
        wf.writeframes(pcm.tobytes())


def _bandpass_numpy_rfft(mono: np.ndarray, sr: int, lo_hz: Optional[float], hi_hz: Optional[float]) -> np.ndarray:
    """无 SciPy 环境下的纯 NumPy 实数 FFT 频段滤波器回退（余弦柔和过渡裙边防振铃）。"""
    n = len(mono)
    if n == 0 or (lo_hz is None and hi_hz is None):
        return mono
    spec = np.fft.rfft(mono)
    freqs = np.fft.rfftfreq(n, d=1.0 / float(sr))
    mask = np.ones_like(freqs, dtype=np.float64)
    if lo_hz is not None and lo_hz > 0.0:
        lo_tw = max(8.0, lo_hz * 0.25)
        u_lo = np.clip((freqs - (lo_hz - lo_tw)) / (2.0 * lo_tw), 0.0, 1.0)
        mask *= 0.5 - 0.5 * np.cos(math.pi * u_lo)
    if hi_hz is not None and hi_hz < sr * 0.5:
        hi_tw = max(20.0, hi_hz * 0.15)
        u_hi = np.clip((freqs - (hi_hz - hi_tw)) / (2.0 * hi_tw), 0.0, 1.0)
        mask *= 0.5 + 0.5 * np.cos(math.pi * u_hi)
    return np.fft.irfft(spec * mask, n=n)


def _filter_channel_chunked(
    mono: np.ndarray,
    sr: int,
    lo_hz: Optional[float],
    hi_hz: Optional[float],
) -> Tuple[np.ndarray, str]:
    if lo_hz is None and hi_hz is None:
        return mono, "none"
    if sp_signal is not None:
        nyq = sr * 0.5
        lo_n = min(0.92, max(0.0005, lo_hz / nyq)) if lo_hz is not None else None
        hi_n = min(0.98, max(0.001, hi_hz / nyq)) if hi_hz is not None else None
        sos = None
        if lo_n is not None and hi_n is not None and lo_n < hi_n:
            sos = sp_signal.butter(3, [lo_n, hi_n], btype="bandpass", output="sos")
        elif lo_n is not None and hi_n is None:
            sos = sp_signal.butter(3, lo_n, btype="highpass", output="sos")
        elif hi_n is not None and lo_n is None:
            sos = sp_signal.butter(3, hi_n, btype="lowpass", output="sos")
        if sos is not None:
            if len(mono) <= FILTER_CHUNK_FRAMES:
                return sp_signal.sosfilt(sos, mono), "scipy-sos"
            zi = sp_signal.sosfilt_zi(sos) * mono[0]
            out = np.empty_like(mono)
            for s in range(0, len(mono), FILTER_CHUNK_FRAMES):
                e = min(len(mono), s + FILTER_CHUNK_FRAMES)
                out[s:e], zi = sp_signal.sosfilt(sos, mono[s:e], zi=zi)
            return out, "scipy-sos"
    return _bandpass_numpy_rfft(mono, sr, lo_hz, hi_hz), "numpy-rfft"


def _stereo_band_filter(
    stereo: np.ndarray,
    sr: int,
    lo_hz: Optional[float] = None,
    hi_hz: Optional[float] = None,
    order: int = 2,
) -> np.ndarray:
    """零相移双声道分频滤波（优先 SciPy 可调阶数 SOS 分块零相移滤波，无 SciPy 时自动回退纯 NumPy rfft）。"""
    if len(stereo) == 0 or (lo_hz is None and hi_hz is None):
        return stereo.astype(np.float64, copy=True)
    eff_order = max(1, min(6, int(order)))
    if sp_signal is not None:
        nyq = sr * 0.5
        lo_n = min(0.92, max(0.0005, lo_hz / nyq)) if lo_hz is not None else None
        hi_n = min(0.98, max(0.001, hi_hz / nyq)) if hi_hz is not None else None
        sos = None
        if lo_n is not None and hi_n is not None and lo_n < hi_n:
            sos = sp_signal.butter(eff_order, [lo_n, hi_n], btype="bandpass", output="sos")
        elif lo_n is not None and hi_n is None:
            sos = sp_signal.butter(eff_order, lo_n, btype="highpass", output="sos")
        elif hi_n is not None and lo_n is None:
            sos = sp_signal.butter(eff_order, hi_n, btype="lowpass", output="sos")
        if sos is not None:
            return _chunked_sosfiltfilt(sos, stereo.astype(np.float64, copy=False))
    l = _bandpass_numpy_rfft(stereo[:, 0].astype(np.float64, copy=False), sr, lo_hz, hi_hz)
    r = _bandpass_numpy_rfft(stereo[:, 1].astype(np.float64, copy=False), sr, lo_hz, hi_hz)
    return np.stack([l, r], axis=1)


def _cosine_window_mask(n_frames: int, start_sec: float, end_sec: float, sr: int, fade_sec: float = 0.14) -> np.ndarray:
    mask = np.zeros(n_frames, dtype=np.float64)
    if end_sec <= start_sec or n_frames <= 0:
        return mask
    i0 = int(round(start_sec * sr))
    i1 = int(round(end_sec * sr))
    f_n = max(1, min((i1 - i0) // 2, int(round(fade_sec * sr))))
    a0, a1 = max(0, i0), min(n_frames, i0 + f_n)
    if a1 > a0:
        u = np.clip((np.arange(a0, a1, dtype=np.float64) - i0) / float(f_n), 0.0, 1.0)
        mask[a0:a1] = 0.5 - 0.5 * np.cos(math.pi * u)
    m0, m1 = max(0, i0 + f_n), min(n_frames, i1 - f_n)
    if m1 > m0:
        mask[m0:m1] = 1.0
    b0, b1 = max(0, i1 - f_n), min(n_frames, i1)
    if b1 > b0:
        u = np.clip((np.arange(b0, b1, dtype=np.float64) - (i1 - f_n)) / float(f_n), 0.0, 1.0)
        mask[b0:b1] = 0.5 + 0.5 * np.cos(math.pi * u)
    return mask


def make_sub_impact_thump(
    duration_sec: float = 0.85,
    start_hz: float = 66.0,
    end_hz: float = 32.0,
    amp: float = 0.32,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """生成干净物理亚低音冲击波（用于叠加补强实录枪声、落石、爆炸等爆发瞬态的低频影院震感）。"""
    n = max(1, int(round(duration_sec * sr)))
    t = np.arange(n, dtype=np.float64) / float(sr)
    phase = 2.0 * math.pi * (end_hz * t + (start_hz - end_hz) * (1.0 - np.exp(-t * 7.2)) / 7.2)
    env = np.minimum(1.0, t / 0.012) * np.exp(-t * 4.5)
    sig = np.sin(phase) * env * float(amp)
    return np.stack([sig, sig], axis=1)


def cinema_hall_reflections(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    hp_hz: float = 160.0,
    lp_hz: float = 4200.0,
) -> np.ndarray:
    """生成清透无浑浊的电影音乐厅立体声早期反射与散射尾韵（仅返回湿声，用于按比例混入纯配乐/拟音轨、零染色人声）。"""
    if len(stereo) == 0:
        return stereo.astype(np.float64, copy=True)
    feed = _stereo_band_filter(stereo, sr, lo_hz=hp_hz, hi_hz=lp_hz)
    mono = 0.5 * (feed[:, 0] + feed[:, 1])
    side = 0.5 * (feed[:, 0] - feed[:, 1])
    wet = np.zeros((len(stereo), 2), dtype=np.float64)
    taps = (
        (17.3, 0.24, -0.75),
        (26.9, 0.22, +0.75),
        (41.7, 0.19, -0.60),
        (63.1, 0.16, +0.65),
        (94.7, 0.13, -0.50),
        (137.3, 0.10, +0.55),
        (193.1, 0.075, -0.45),
        (263.9, 0.055, +0.45),
        (359.3, 0.038, -0.35),
    )
    n = len(stereo)
    for ms, g, pan in taps:
        d = int(round(ms * 0.001 * sr))
        if d <= 0 or d >= n:
            continue
        gl = g * math.sqrt(0.5 * (1.0 - pan))
        gr = g * math.sqrt(0.5 * (1.0 + pan))
        wet[d:, 0] += (mono[:-d] + side[:-d] * 0.35) * gl
        wet[d:, 1] += (mono[:-d] - side[:-d] * 0.35) * gr
    return wet


def enhance_bgm_stem_cinema(
    bg_stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    *,
    low_shelf_db: float = 3.2,
    low_band: Tuple[float, float] = (38.0, 160.0),
    analog_warmth: float = 0.28,
    deharsh_db: float = -1.6,
    deharsh_band: Tuple[float, float] = (3200.0, 5600.0),
    air_db: float = 1.8,
    air_hz: float = 8200.0,
    hall_wet: float = 0.14,
    stereo_width: float = 1.26,
) -> np.ndarray:
    """对既有配乐或相位分离出的纯 BGM/拟音轨施加电影级母带强化（保留 100% 原旋律，零染色独立人声轨）。"""
    if len(bg_stereo) == 0:
        return bg_stereo.astype(np.float64, copy=True)
    out = _stereo_band_filter(bg_stereo, sr, lo_hz=28.0, hi_hz=None)
    if abs(low_shelf_db) > 1e-3:
        low_b = _stereo_band_filter(out, sr, lo_hz=low_band[0], hi_hz=low_band[1])
        out = out + low_b * (db_to_lin(low_shelf_db) - 1.0)
    if analog_warmth > 1e-3:
        warm_b = _stereo_band_filter(out, sr, lo_hz=120.0, hi_hz=2500.0)
        sat = np.tanh(warm_b * 2.6) / 2.6 - warm_b
        out = out + sat * float(analog_warmth)
    if deharsh_db < -1e-3:
        harsh_b = _stereo_band_filter(out, sr, lo_hz=deharsh_band[0], hi_hz=deharsh_band[1])
        out = out - harsh_b * (1.0 - db_to_lin(deharsh_db))
    if abs(air_db) > 1e-3:
        air_b = _stereo_band_filter(out, sr, lo_hz=air_hz, hi_hz=None)
        out = out + air_b * (db_to_lin(air_db) - 1.0)
    if hall_wet > 1e-3:
        out = out + cinema_hall_reflections(out, sr=sr) * float(hall_wet)
    if abs(stereo_width - 1.0) > 1e-3:
        mid = 0.5 * (out[:, 0] + out[:, 1])
        side = 0.5 * (out[:, 0] - out[:, 1]) * float(stereo_width)
        out = np.stack([mid + side, mid - side], axis=1)
    return out


def tame_spectral_band_windows(
    stereo: np.ndarray,
    windows_db: Sequence[Tuple[float, float, float]],
    band_hz: Tuple[float, float],
    sr: int = SAMPLE_RATE,
    fade_sec: float = 0.14,
    echo_source_window: Optional[Tuple[float, float]] = None,
    canyon_taps_ms_db: Sequence[Tuple[float, float, float]] = ((360.0, -9.5, -0.60), (780.0, -15.5, 0.60), (1250.0, -21.5, -0.40)),
    echo_lp_hz: float = 2400.0,
) -> np.ndarray:
    """按精确时间窗与频段平滑陷波（用于柔化风哨共振峰或削减机械复读禽鸣/音效），并可选为首声叠远山立体声散射回声。"""
    n = len(stereo)
    if n == 0 or not windows_db:
        return stereo.astype(np.float64, copy=True)
    out = stereo.astype(np.float64, copy=True)
    band = _stereo_band_filter(out, sr, lo_hz=band_hz[0], hi_hz=band_hz[1])

    att_db = np.zeros(n, dtype=np.float64)
    for t0, t1, cut_db in windows_db:
        if cut_db >= 0.0:
            continue
        m = _cosine_window_mask(n, t0, t1, sr, fade_sec=fade_sec)
        att_db = np.minimum(att_db, m * float(cut_db))
    att_lin = np.power(10.0, att_db / 20.0)
    out = out - band * (1.0 - att_lin)[:, None]

    if echo_source_window is not None and canyon_taps_ms_db:
        s0 = max(0, int(round(echo_source_window[0] * sr)))
        s1 = min(n, int(round(echo_source_window[1] * sr)))
        if s1 > s0 + 16:
            lead = band[s0:s1].copy()
            f_len = min(len(lead) // 4, int(round(0.06 * sr)))
            if f_len > 1:
                u = np.linspace(0.0, 1.0, f_len, dtype=np.float64)
                lead[:f_len] *= u[:, None]
                lead[-f_len:] *= u[::-1, None]
            lead_lp = _stereo_band_filter(lead, sr, lo_hz=None, hi_hz=echo_lp_hz)
            mono_l = 0.5 * (lead_lp[:, 0] + lead_lp[:, 1])
            for delay_ms, gdb, pan in canyon_taps_ms_db:
                d0 = s0 + int(round(delay_ms * 0.001 * sr))
                d1 = min(n, d0 + len(mono_l))
                if d1 > d0:
                    g = db_to_lin(gdb)
                    out[d0:d1, 0] += mono_l[: d1 - d0] * (g * math.sqrt(max(0.05, 0.5 * (1.0 - pan))))
                    out[d0:d1, 1] += mono_l[: d1 - d0] * (g * math.sqrt(max(0.05, 0.5 * (1.0 + pan))))
    return out


def _hann_smooth_1d(arr: np.ndarray, win_frames: int) -> np.ndarray:
    """边缘填充零相移汉宁平滑（用于控制包络去抖与稳平）。"""
    if len(arr) == 0:
        return arr.astype(np.float64, copy=True)
    w = max(3, int(win_frames) | 1)
    k = np.hanning(w).astype(np.float64)
    k_sum = float(np.sum(k))
    k /= k_sum if k_sum > 1e-12 else 1.0
    pad = w // 2
    padded = np.pad(arr.astype(np.float64, copy=False), (pad, pad), mode="edge")
    return np.convolve(padded, k, mode="valid")


def _cosine_mask_on_grid(t_grid: np.ndarray, s0: float, s1: float, fade_sec: float) -> np.ndarray:
    m = np.where((t_grid >= s0) & (t_grid <= s1), 1.0, 0.0)
    if fade_sec > 0.0:
        fi = (t_grid >= s0) & (t_grid < s0 + fade_sec)
        fo = (t_grid > s1 - fade_sec) & (t_grid <= s1)
        m[fi] = np.minimum(m[fi], 0.5 - 0.5 * np.cos(math.pi * (t_grid[fi] - s0) / fade_sec))
        m[fo] = np.minimum(m[fo], 0.5 - 0.5 * np.cos(math.pi * (s1 - t_grid[fo]) / fade_sec))
    return np.clip(m, 0.0, 1.0)


def depump_bgm_short_gaps(
    bg_stereo: np.ndarray,
    voice_windows: Sequence[Tuple[float, float]],
    sr: int = SAMPLE_RATE,
    *,
    bridge_gap_sec: float = 3.2,
    allowed_gap_headroom_db: float = 0.6,
    pull_ratio: float = 0.94,
    max_cut_db: float = -16.5,
    hold_allow_db: float = 4.2,
    hold_ceiling_db: float = -19.2,
    active_ranges: Optional[Sequence[Tuple[float, float]]] = None,
) -> np.ndarray:
    """
    语音锚定零相位短停顿去抽吸（De-Pumping）：
    - 在 <= bridge_gap_sec 的句间短停顿处，仅平滑下拉冒头尖峰至邻近人声垫底基准（严禁反向猛提人声段，杜绝放大分离残余或遮蔽对白）；
    - 对紧接长留白后的首个短停顿亦施以完整权重，并对 >= bridge_gap_sec 的长戏剧留白柔和限顶；
    - 可传入 active_ranges 限定作用幕段（自动跳过静默空窗或物理爆炸撞击区）。
    """
    n_samples = len(bg_stereo)
    if n_samples == 0 or not voice_windows:
        return bg_stereo.astype(np.float64, copy=True)

    hop = max(1, int(round(0.01 * sr)))
    n_ctrl = n_samples // hop
    if n_ctrl < 4:
        return bg_stereo.astype(np.float64, copy=True)

    sorted_wins = _merge_overlapping_windows(voice_windows)
    if not sorted_wins:
        return bg_stereo.astype(np.float64, copy=True)

    fps_ctrl = float(sr) / float(hop)
    t_ctrl = (np.arange(n_ctrl, dtype=np.float64) + 0.5) / fps_ctrl

    blk = bg_stereo[: n_ctrl * hop, :2].reshape(n_ctrl, hop, 2).astype(np.float64)
    pwr_frame = np.mean(blk ** 2, axis=(1, 2))
    env_fast_db = 10.0 * np.log10(np.maximum(_hann_smooth_1d(pwr_frame, int(round(0.36 * fps_ctrl))), 1e-12))
    env_med_db = 10.0 * np.log10(np.maximum(_hann_smooth_1d(pwr_frame, int(round(0.55 * fps_ctrl))), 1e-12))

    if active_ranges is None:
        active_mask = np.ones(n_ctrl, dtype=np.float64)
    else:
        active_mask = np.zeros(n_ctrl, dtype=np.float64)
        for r0, r1 in active_ranges:
            if float(r1) > float(r0):
                active_mask += _cosine_mask_on_grid(t_ctrl, float(r0), float(r1), 0.5)
        active_mask = np.clip(active_mask, 0.0, 1.0)

    def _in_active(t_mid: float) -> bool:
        if active_ranges is None:
            return True
        idx = min(n_ctrl - 1, max(0, int(round(t_mid * fps_ctrl))))
        return bool(active_mask[idx] > 0.25)

    filtered_wins = [w for w in sorted_wins if _in_active(0.5 * (w[0] + w[1]))]
    if not filtered_wins:
        return bg_stereo.astype(np.float64, copy=True)

    anchor_t: List[float] = []
    anchor_db: List[float] = []
    short_gap_mask = np.zeros(n_ctrl, dtype=np.float64)
    bridged_mask = np.zeros(n_ctrl, dtype=np.float64)

    for s_w, e_w in filtered_wins:
        i0 = max(0, int(round((s_w + min(0.08, 0.2 * (e_w - s_w))) * fps_ctrl)))
        i1 = min(n_ctrl, max(i0 + 1, int(round((e_w - min(0.06, 0.15 * (e_w - s_w))) * fps_ctrl))))
        b0 = max(0, int(round(s_w * fps_ctrl)))
        b1 = min(n_ctrl, int(round(e_w * fps_ctrl)))
        if b1 > b0:
            bridged_mask[b0:b1] = 1.0
        seg = env_med_db[i0:i1]
        valid = seg[seg > -58.0]
        if len(valid) == 0:
            continue
        cue_bed = float(np.percentile(valid, 55))
        if (e_w - s_w) >= 2.2 and (i1 - i0) >= 4:
            mid_i = (i0 + i1) // 2
            seg_a = env_med_db[i0:mid_i]
            seg_b = env_med_db[mid_i:i1]
            bed_a = float(np.percentile(seg_a[seg_a > -58.0], 55)) if np.any(seg_a > -58.0) else cue_bed
            bed_b = float(np.percentile(seg_b[seg_b > -58.0], 55)) if np.any(seg_b > -58.0) else cue_bed
            anchor_t.extend([s_w + 0.15, e_w - 0.15])
            anchor_db.extend([min(bed_a, -25.0), min(bed_b, -25.0)])
        else:
            anchor_t.append(0.5 * (s_w + e_w))
            anchor_db.append(min(cue_bed, -25.0))

    if not anchor_t:
        fallback = float(np.median(env_med_db))
        ref_db = np.full(n_ctrl, fallback, dtype=np.float64)
    else:
        order = np.argsort(np.array(anchor_t, dtype=np.float64))
        at_arr = np.array(anchor_t, dtype=np.float64)[order]
        adb_arr = np.array(anchor_db, dtype=np.float64)[order]
        ref_db = _hann_smooth_1d(np.interp(t_ctrl, at_arr, adb_arr), int(round(1.60 * fps_ctrl)))

    for idx in range(len(filtered_wins) - 1):
        _, e1 = filtered_wins[idx]
        s2, _ = filtered_wins[idx + 1]
        gap = s2 - e1
        if 0.0 < gap <= bridge_gap_sec:
            mid_gap = 0.5 * (e1 + s2)
            if not _in_active(mid_gap):
                continue
            g0 = max(0, int(round((e1 - 0.18) * fps_ctrl)))
            g1 = min(n_ctrl, int(round((s2 + 0.18) * fps_ctrl)))
            if g1 > g0:
                short_gap_mask[g0:g1] = 1.0
            br0 = max(0, int(round(e1 * fps_ctrl)))
            br1 = min(n_ctrl, int(round(s2 * fps_ctrl)))
            if br1 > br0:
                bridged_mask[br0:br1] = 1.0

    short_gap_env = np.clip(_hann_smooth_1d(short_gap_mask, int(round(0.30 * fps_ctrl))), 0.0, 1.0)
    bridged_smooth = np.clip(_hann_smooth_1d(bridged_mask, int(round(1.40 * fps_ctrl))), 0.0, 1.0)
    long_hold_env = 1.0 - bridged_smooth
    sig_present = np.clip((env_fast_db - (-52.0)) / 8.0, 0.0, 1.0)

    target_bridged = ref_db + float(allowed_gap_headroom_db)
    excess_short = np.maximum(0.0, env_fast_db - target_bridged)
    gap_strength = np.maximum(0.55 * bridged_smooth, short_gap_env)
    depump_cut = np.maximum(-float(pull_ratio) * excess_short * gap_strength * sig_present * active_mask, float(max_cut_db))

    hold_ceil = np.minimum(float(hold_ceiling_db), ref_db + float(hold_allow_db))
    env_after_short = env_fast_db + depump_cut
    excess_hold = np.maximum(0.0, env_after_short - hold_ceil)
    hold_cut = np.maximum(-0.88 * excess_hold * long_hold_env * sig_present * active_mask, float(max_cut_db))

    gain_db = np.minimum(0.0, depump_cut + hold_cut)
    gain_db_smooth = _hann_smooth_1d(gain_db, int(round(0.24 * fps_ctrl)))
    lin_ctrl = np.power(10.0, gain_db_smooth / 20.0)
    sample_idx = np.arange(n_samples, dtype=np.float64) / float(hop)
    lin_full = np.interp(sample_idx, np.arange(n_ctrl, dtype=np.float64), lin_ctrl)
    return bg_stereo.astype(np.float64, copy=False) * lin_full[:, None]


def _merge_overlapping_windows(
    voice_windows: Sequence[Tuple[float, float]],
    merge_gap_sec: float = 0.0,
) -> List[Tuple[float, float]]:
    """合并重叠、嵌套或紧密相邻的时间窗口，避免句间检测出现虚假空隙。"""
    clean = [
        (float(s), float(e))
        for s, e in voice_windows
        if math.isfinite(float(s)) and math.isfinite(float(e)) and float(e) > float(s)
    ]
    if not clean:
        return []
    clean.sort(key=lambda w: (w[0], w[1]))
    merged: List[Tuple[float, float]] = [clean[0]]
    gap = max(0.0, float(merge_gap_sec))
    for s, e in clean[1:]:
        prev_s, prev_e = merged[-1]
        if s <= prev_e + gap:
            merged[-1] = (prev_s, max(prev_e, e))
        else:
            merged.append((s, e))
    return merged


def audit_bgm_pumping(
    bg_stereo: np.ndarray,
    voice_windows: Sequence[Tuple[float, float]],
    sr: int = SAMPLE_RATE,
    *,
    min_gap_sec: float = 0.35,
    max_gap_sec: float = 6.0,
    threshold_db: float = 5.0,
    min_gap_peak_db: float = -42.0,
) -> List[Dict[str, object]]:
    """定量扫描全片纯配乐轨句间停顿波动，返回所有冒头抽吸 >= threshold_db 的高危区间列表（按起伏降序）。"""
    n_samples = len(bg_stereo)
    if n_samples == 0:
        return []
    sorted_wins = _merge_overlapping_windows(voice_windows)
    if len(sorted_wins) < 2:
        return []
    hop = max(1, int(round(0.25 * sr)))
    n_bins = n_samples // hop
    if n_bins < 4:
        return []
    blk = bg_stereo[: n_bins * hop, :2].reshape(n_bins, hop, 2).astype(np.float64)
    e_db = 10.0 * np.log10(np.maximum(np.mean(blk ** 2, axis=(1, 2)), 1e-12))

    events: List[Dict[str, object]] = []
    for idx in range(len(sorted_wins) - 1):
        _, e1 = sorted_wins[idx]
        s2, _ = sorted_wins[idx + 1]
        gap = s2 - e1
        if not (min_gap_sec <= gap <= max_gap_sec):
            continue
        i_e1 = min(n_bins, max(1, int(round(e1 * 4.0))))
        i_pre0 = max(0, int(round((e1 - 1.0) * 4.0)))
        if i_pre0 >= i_e1:
            i_pre0 = max(0, i_e1 - 1)
        i_s2 = min(n_bins - 1, max(0, int(round(s2 * 4.0))))
        i_post1 = min(n_bins, max(i_s2 + 1, int(round((s2 + 1.0) * 4.0))))
        g_lo = max(0, int(e1 * 4.0))
        g_hi = min(n_bins, max(g_lo + 1, int(s2 * 4.0)))
        if g_hi <= g_lo:
            continue
        pre_db = float(np.median(e_db[i_pre0:i_e1]))
        gap_peak_db = float(np.max(e_db[g_lo:g_hi]))
        post_db = float(np.median(e_db[i_s2:i_post1]))
        swing_db = gap_peak_db - 0.5 * (pre_db + post_db)
        if swing_db >= threshold_db and gap_peak_db >= min_gap_peak_db:
            events.append({
                "startSec": round(e1, 3),
                "endSec": round(s2, 3),
                "gapSec": round(gap, 3),
                "swingDb": round(swing_db, 2),
                "preDb": round(pre_db, 2),
                "gapPeakDb": round(gap_peak_db, 2),
                "postDb": round(post_db, 2),
            })
    events.sort(key=lambda it: float(it["swingDb"]), reverse=True)
    return events


def scan_ambient_anomalies(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    *,
    window_sec: float = 2.0,
    need_sec: float = 20.0,
    skip_edge_sec: float = 2.0,
    bird_band_hz: Tuple[float, float] = (2200.0, 6500.0),
    peak_spike_db: float = 6.5,
    high_band_max_ratio: float = 0.22,
) -> Dict[str, object]:
    """
    分窗扫描户外实录素材全长，检出隐藏中后段的碰麦撞击、突发杂响或欢快雀鸣高频突刺，
    并返回最干净连续 need_sec 窗口的建议起始秒数 bestStartSec。
    """
    n_samples = len(stereo)
    if n_samples == 0:
        return {"peakSpreadDb": 0.0, "flaggedBins": [], "bestStartSec": 0.0, "bestPeakSpreadDb": 0.0, "bestHighBandMaxPct": 0.0}

    arr2 = stereo[:, :2].astype(np.float64, copy=False)
    if not np.all(np.isfinite(arr2)):
        raise ValueError("Input audio contains NaN/Inf samples")

    hop = max(1, int(round(window_sec * sr)))
    n_bins = int(math.ceil(n_samples / float(hop)))
    bins = [(i * hop, min(n_samples, (i + 1) * hop)) for i in range(n_bins)]

    rms_list: List[float] = []
    pk_list: List[float] = []
    hi_list: List[float] = []
    for s0, e0 in bins:
        seg = arr2[s0:e0]
        rms_list.append(lin_to_db(math.sqrt(max(0.0, float(np.mean(seg ** 2))))))
        pk_list.append(lin_to_db(float(np.max(np.abs(seg)))))
        sp_l = np.abs(np.fft.rfft(seg[:, 0])) ** 2
        sp_r = np.abs(np.fft.rfft(seg[:, 1])) ** 2
        sp = 0.5 * (sp_l + sp_r)
        fr = np.fft.rfftfreq(len(seg), d=1.0 / float(sr))
        tot = float(np.sum(sp))
        hi_ratio = float(np.sum(sp[(fr >= bird_band_hz[0]) & (fr <= bird_band_hz[1])]) / tot) if tot > 1e-24 else 0.0
        hi_list.append(hi_ratio)

    med_pk = float(np.median(pk_list))
    peak_spread = float(np.max(pk_list) - med_pk)
    flagged: List[Dict[str, object]] = []
    for i, (s0, e0) in enumerate(bins):
        if pk_list[i] - med_pk > peak_spike_db or hi_list[i] > high_band_max_ratio:
            flagged.append({
                "startSec": round(s0 / float(sr), 2),
                "endSec": round(e0 / float(sr), 2),
                "rmsDb": round(rms_list[i], 2),
                "peakDb": round(pk_list[i], 2),
                "highBandPct": round(hi_list[i] * 100.0, 1),
            })

    need_samples = max(1, int(round(float(need_sec) * sr)))
    edge_samples = max(0, int(round(float(skip_edge_sec) * sr)))
    eligible_bins = [b0 for b0, (s0, _) in enumerate(bins) if n_samples - s0 >= need_samples - 1]
    edge_eligible = [
        b0 for b0 in eligible_bins
        if bins[b0][0] >= edge_samples - 1 and (n_samples - (bins[b0][0] + need_samples)) >= edge_samples - 1
    ]
    cand_bins = edge_eligible if edge_eligible else eligible_bins

    best_score = 1e12
    best_bin = 0
    best_pk_sp = peak_spread
    best_hi_max = float(np.max(hi_list))
    found_clean = False
    for b0 in cand_bins:
        end_target = bins[b0][0] + need_samples
        cov_idx = [k for k in range(b0, n_bins) if bins[k][0] < end_target]
        if not cov_idx:
            continue
        pks = [pk_list[k] for k in cov_idx]
        rmss = [rms_list[k] for k in cov_idx]
        his = [hi_list[k] for k in cov_idx]
        if float(np.median(rmss)) < -65.0:
            continue
        p_sp = float(np.max(pks) - np.median(pks))
        r_sp = float(np.max(rmss) - np.min(rmss))
        h_mx = float(np.max(his))
        h_md = float(np.median(his))
        score = p_sp * 2.0 + r_sp + h_mx * 45.0 + h_md * 20.0
        if score < best_score:
            found_clean = True
            best_score = score
            best_bin = b0
            best_pk_sp = p_sp
            best_hi_max = h_mx
    if not found_clean and cand_bins:
        best_bin = cand_bins[0]

    return {
        "peakSpreadDb": round(peak_spread, 2),
        "flaggedBins": flagged,
        "bestStartSec": round(bins[best_bin][0] / float(sr), 2),
        "bestPeakSpreadDb": round(best_pk_sp, 2),
        "bestHighBandMaxPct": round(best_hi_max * 100.0, 1),
    }


def shape_real_ambient_bed(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    *,
    hp_hz: float = 180.0,
    lp_hz: float = 3800.0,
    target_rms_db: float = -39.5,
    level_strength: float = 0.45,
    level_window_sec: float = 3.0,
    min_ref_rms_db: float = -78.0,
    max_gain_db: float = 24.0,
) -> np.ndarray:
    """
    裸露无声留白段实录环境底噪净化（如山风/林风）：
    - 先切净 <180 Hz 麦克风低频喷麦与机舱/排风扇式闷轰 + >3.8 kHz 毛刺嘶声；
    - 再施以 3s 慢速稳平并定标至指定响度（默认 -39.5 dBFS）。
    - 注意：户外风/树叶实录在 HPF 180 + LPF 3800 条件下于 -39.5 dBFS 裸放仍可能暴露
      800-3800 Hz 树叶摩擦“沙沙声”；无音乐/稀疏对白的肃穆留白建议优先纯静默（< -70 dBFS）
      或调用 shape_clean_solo_bed() 改用纯净低音独奏器乐，确需户外风床时应有混音遮蔽或压暗压轻
      （如 lp_hz=1400..1800, target_rms_db=-46..-50）并用 audit_hiss_and_rustle() 核验。
    """
    n_samples = len(stereo)
    if n_samples == 0:
        return stereo.astype(np.float64, copy=True)

    raw_in = stereo[:, :2].astype(np.float64, copy=False)
    if not np.all(np.isfinite(raw_in)):
        raise ValueError("Input audio contains NaN/Inf samples")
    raw_rms = math.sqrt(max(0.0, float(np.mean(raw_in ** 2))))
    out = raw_in.copy()
    if hp_hz > 0.0:
        out = _stereo_band_filter(out, sr, lo_hz=hp_hz, hi_hz=None)
    if lp_hz > 0.0 and lp_hz < sr * 0.49:
        out = _stereo_band_filter(out, sr, lo_hz=None, hi_hz=lp_hz)

    if level_strength > 0.0 and n_samples >= int(0.2 * sr):
        hop = max(1, int(round(0.05 * sr)))
        m = n_samples // hop
        if m >= 3:
            blk = out[: m * hop].reshape(m, hop, 2)
            pwr = np.mean(blk ** 2, axis=(1, 2))
            k_len = max(3, int(round(level_window_sec / 0.05)) | 1)
            pwr_sm = _hann_smooth_1d(pwr, k_len)
            env_db = 10.0 * np.log10(np.maximum(pwr_sm, 1e-12))
            med_db = float(np.median(env_db))
            adj_lin = np.power(10.0, (-float(level_strength) * (env_db - med_db)) / 20.0)
            gain_full = np.interp(np.arange(n_samples, dtype=np.float64) / float(hop), np.arange(m, dtype=np.float64), adj_lin)
            out = out * gain_full[:, None]

    cur_rms = math.sqrt(max(0.0, float(np.mean(out ** 2))))
    min_ref_rms = db_to_lin(min_ref_rms_db)
    if raw_rms >= min_ref_rms and cur_rms >= min_ref_rms:
        gain = min(db_to_lin(target_rms_db) / cur_rms, db_to_lin(max_gain_db))
        out = out * gain
    return out


def _band_spectral_metrics(
    stereo_seg: np.ndarray,
    sr: int,
    f_lo: float,
    f_hi: float,
) -> Tuple[float, float, float]:
    """纯 NumPy Welch 平均功率谱频带指标（75% 重叠 COLA 周期 Hann 窗 + 两端补零）：返回 (band_rms_db, band_ratio, spectral_flatness)。"""
    n_samples = len(stereo_seg)
    if n_samples < 16:
        return (-120.0, 0.0, 0.0)
    seg64 = (
        stereo_seg[:, :2].astype(np.float64, copy=False)
        if stereo_seg.ndim == 2
        else np.stack([stereo_seg, stereo_seg], axis=1).astype(np.float64, copy=False)
    )
    if not np.all(np.isfinite(seg64)):
        return (math.nan, math.nan, math.nan)
    full_rms_db = lin_to_db(math.sqrt(max(0.0, float(np.mean(seg64 ** 2)))))
    if full_rms_db <= -118.0:
        return (-120.0, 0.0, 0.0)

    nperseg = (min(2048, n_samples) // 4) * 4
    if nperseg < 16:
        return (full_rms_db, 0.0, 0.0)
    hop = nperseg // 4
    win = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(nperseg, dtype=np.float64) / float(nperseg))
    pad_l = nperseg - hop
    rem = (pad_l + n_samples + (nperseg - hop) - nperseg) % hop
    pad_r = (nperseg - hop) + ((hop - rem) % hop)
    padded = np.pad(seg64, ((pad_l, pad_r), (0, 0)), mode="constant", constant_values=0.0)
    starts = range(0, len(padded) - nperseg + 1, hop)

    psd_acc: Optional[np.ndarray] = None
    win_count = 0
    for st in starts:
        blk = padded[st : st + nperseg]
        sl = np.abs(np.fft.rfft(blk[:, 0] * win)) ** 2
        sr_ = np.abs(np.fft.rfft(blk[:, 1] * win)) ** 2
        p = 0.5 * (sl + sr_)
        psd_acc = p if psd_acc is None else (psd_acc + p)
        win_count += 1
    assert psd_acc is not None and win_count > 0
    psd = psd_acc / float(win_count)
    freqs = np.fft.rfftfreq(nperseg, d=1.0 / float(sr))
    mask = (freqs >= float(f_lo)) & (freqs <= float(f_hi))
    if not np.any(mask):
        return (-120.0, 0.0, 0.0)

    total_p = float(np.sum(psd)) + 1e-24
    band_p = float(np.sum(psd[mask]))
    band_ratio = band_p / total_p
    band_rms_db = full_rms_db + 10.0 * math.log10(max(band_ratio, 1e-12))
    p_sub = np.maximum(psd[mask], 1e-24)
    flatness = float(math.exp(float(np.mean(np.log(p_sub)))) / max(float(np.mean(p_sub)), 1e-24))
    return (band_rms_db, band_ratio, flatness)


def shape_clean_solo_bed(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    *,
    hp_hz: float = 48.0,
    lp_hz: float = 2100.0,
    lp_order: int = 4,
    target_rms_db: float = -31.2,
    ref_window_sec: Optional[Tuple[float, float]] = None,
    min_ref_rms_db: float = -72.0,
    max_gain_db: float = 24.0,
) -> np.ndarray:
    """
    裸露低音独奏室内乐去弓毛空气嘶声与响度定标（如独奏大提琴/低音弦乐）：
    - 零相位 HPF（默认 48 Hz, 2 阶）切除次低频隆隆；
    - 陡峭零相位 LPF（默认 2100 Hz, 4 阶）滚降 2k-12k Hz 弓毛空气嘶声，保留温暖琴腔基频与泛音；
    - 按指定参考窗或有效非静音段 RMS 归一化至 target_rms_db（默认 -31.2 dBFS，静音参考窗安全回退且上限保护）。
    """
    n_samples = len(stereo)
    if n_samples == 0:
        return stereo.astype(np.float64, copy=True)

    raw_in = stereo[:, :2].astype(np.float64, copy=False)
    if not np.all(np.isfinite(raw_in)):
        raise ValueError("Input audio contains NaN/Inf samples")
    out = raw_in.copy()
    if hp_hz > 0.0:
        out = _stereo_band_filter(out, sr, lo_hz=hp_hz, hi_hz=None, order=2)
    if lp_hz > 0.0 and lp_hz < sr * 0.49:
        out = _stereo_band_filter(out, sr, lo_hz=None, hi_hz=lp_hz, order=lp_order)

    raw_ref_seg = raw_in
    ref_seg = out
    if ref_window_sec is not None:
        r0 = max(0, min(n_samples, int(round(float(ref_window_sec[0]) * sr))))
        r1 = max(0, min(n_samples, int(round(float(ref_window_sec[1]) * sr))))
        if r1 > r0 + 16:
            raw_ref_seg = raw_in[r0:r1]
            ref_seg = out[r0:r1]

    raw_ref_rms = math.sqrt(max(0.0, float(np.mean(raw_ref_seg ** 2))))
    cur_rms = math.sqrt(max(0.0, float(np.mean(ref_seg ** 2))))
    min_ref_rms = db_to_lin(min_ref_rms_db)
    if raw_ref_rms < min_ref_rms or cur_rms < min_ref_rms:
        cur_rms = 0.0
        blk_len = max(16, min(n_samples, int(round(0.05 * sr))))
        m_blks = n_samples // blk_len
        if m_blks >= 1:
            raw_blk_pwr = np.mean(raw_in[: m_blks * blk_len].reshape(m_blks, blk_len, 2) ** 2, axis=(1, 2))
            out_blk_pwr = np.mean(out[: m_blks * blk_len].reshape(m_blks, blk_len, 2) ** 2, axis=(1, 2))
            active_mask = (raw_blk_pwr >= (min_ref_rms ** 2)) & (out_blk_pwr >= (min_ref_rms ** 2))
            active_pwr = out_blk_pwr[active_mask]
            if len(active_pwr) > 0:
                cur_rms = math.sqrt(float(np.mean(active_pwr)))
        if cur_rms < min_ref_rms:
            raw_full_rms = math.sqrt(max(0.0, float(np.mean(raw_in ** 2))))
            out_full_rms = math.sqrt(max(0.0, float(np.mean(out ** 2))))
            cur_rms = out_full_rms if (raw_full_rms >= min_ref_rms and out_full_rms >= min_ref_rms) else 0.0

    if cur_rms >= min_ref_rms:
        gain = min(db_to_lin(target_rms_db) / cur_rms, db_to_lin(max_gain_db))
        out = out * gain
    return out


def audit_hiss_and_rustle(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    *,
    silent_windows: Sequence[Tuple[float, float]] = (),
    solo_windows: Sequence[Tuple[float, float]] = (),
    rustle_band_hz: Tuple[float, float] = (800.0, 4000.0),
    bow_hiss_band_hz: Tuple[float, float] = (2000.0, 6000.0),
    ultra_hiss_band_hz: Tuple[float, float] = (6000.0, 12000.0),
    max_silent_rms_db: float = -70.0,
    max_rustle_ratio: float = 0.35,
    min_rustle_flatness: float = 0.25,
    rustle_rms_floor_db: float = -52.0,
    max_solo_bow_hiss_db: float = -58.0,
    max_solo_ultra_hiss_db: float = -75.0,
) -> Dict[str, object]:
    """
    量化巡检静默窗与裸露低音独奏窗的高频“沙沙声”与弓毛空气嘶声：
    - silent_windows：拦截残留底噪（> max_silent_rms_db）或 800-4000 Hz 树叶/松风宽带摩擦沙沙声（EXPOSED_RUSTLE_HISS）；
    - solo_windows：拦截独奏低音乐器 2k-6k Hz 弓毛嘶声（BOW_AIR_HISS）与 6k-12k Hz 超高频气声（ULTRA_HF_HISS）。
    """
    n_samples = len(stereo)
    total_dur_sec = (n_samples / float(sr)) if sr > 0 else 0.0
    issues: List[str] = []
    issue_details: List[str] = []
    silent_reports: List[Dict[str, object]] = []
    solo_reports: List[Dict[str, object]] = []

    def _add_issue(code: str, detail: str) -> None:
        if code not in issues:
            issues.append(code)
        issue_details.append(detail)

    def _safe_round(val: Optional[float], digits: int) -> Optional[float]:
        if val is None or not math.isfinite(val):
            return None
        return round(float(val), digits)

    for th_name, th_val in (
        ("max_silent_rms_db", max_silent_rms_db),
        ("max_rustle_ratio", max_rustle_ratio),
        ("min_rustle_flatness", min_rustle_flatness),
        ("rustle_rms_floor_db", rustle_rms_floor_db),
        ("max_solo_bow_hiss_db", max_solo_bow_hiss_db),
        ("max_solo_ultra_hiss_db", max_solo_ultra_hiss_db),
    ):
        if isinstance(th_val, bool) or not isinstance(th_val, (int, float)) or not math.isfinite(float(th_val)):
            _add_issue("INVALID_THRESHOLD", f"{th_name} must be finite, got {th_val!r}")
    for band_name, band_pair in (
        ("rustle_band_hz", rustle_band_hz),
        ("bow_hiss_band_hz", bow_hiss_band_hz),
        ("ultra_hiss_band_hz", ultra_hiss_band_hz),
    ):
        if (
            not isinstance(band_pair, (tuple, list))
            or len(band_pair) != 2
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)) for v in band_pair)
            or float(band_pair[0]) < 0.0
            or float(band_pair[1]) <= float(band_pair[0])
        ):
            _add_issue("INVALID_THRESHOLD", f"{band_name} must satisfy 0 <= lo < hi, got {band_pair!r}")

    if "INVALID_THRESHOLD" in issues:
        return {
            "passed": False,
            "issues": issues,
            "issueDetails": issue_details,
            "silentReports": silent_reports,
            "soloReports": solo_reports,
        }

    def _prepare_window(kind: str, w_st: float, w_en: float) -> Tuple[Optional[np.ndarray], List[str], Optional[float], Optional[float], float]:
        st_f = float(w_st)
        en_f = float(w_en)
        win_flags: List[str] = []
        if not (math.isfinite(st_f) and math.isfinite(en_f)) or en_f <= st_f:
            win_flags.append("INVALID_WINDOW")
            _add_issue("INVALID_WINDOW", f"[{st_f}-{en_f}s] {kind} INVALID_WINDOW")
            return (None, win_flags, None, None, 0.0)
        req_dur = en_f - st_f
        s0 = max(0, min(n_samples, int(round(st_f * sr))))
        e0 = max(0, min(n_samples, int(round(en_f * sr))))
        if e0 <= s0:
            win_flags.append("WINDOW_OUT_OF_RANGE")
            _add_issue(
                "WINDOW_OUT_OF_RANGE",
                f"[{st_f:.2f}-{en_f:.2f}s] {kind} WINDOW_OUT_OF_RANGE (audio duration {total_dur_sec:.3f}s)",
            )
            return (None, win_flags, None, None, round(req_dur, 3))
        cov_start = s0 / float(sr)
        cov_end = e0 / float(sr)
        missing_sec = max(0.0, req_dur - (cov_end - cov_start))
        if st_f < -1e-6 or en_f > total_dur_sec + 1e-6:
            win_flags.append("WINDOW_PARTIALLY_OUT_OF_RANGE")
            _add_issue(
                "WINDOW_PARTIALLY_OUT_OF_RANGE",
                f"[{st_f:.2f}-{en_f:.2f}s] {kind} WINDOW_PARTIALLY_OUT_OF_RANGE (covered {cov_start:.3f}-{cov_end:.3f}s, missing {missing_sec:.3f}s)",
            )
        seg = stereo[s0:e0, :2].astype(np.float64, copy=False)
        if not np.all(np.isfinite(seg)):
            win_flags.append("NON_FINITE_SAMPLES")
            _add_issue(
                "NON_FINITE_SAMPLES",
                f"[{st_f:.2f}-{en_f:.2f}s] {kind} NON_FINITE_SAMPLES: window contains NaN/Inf",
            )
            return (None, win_flags, round(cov_start, 3), round(cov_end, 3), round(missing_sec, 3))
        return (seg, win_flags, round(cov_start, 3), round(cov_end, 3), round(missing_sec, 3))

    for w_st, w_en in silent_windows:
        seg, win_flags, cov_start, cov_end, missing_sec = _prepare_window("silent", w_st, w_en)
        if seg is None:
            silent_reports.append({
                "startSec": _safe_round(float(w_st), 3),
                "endSec": _safe_round(float(w_en), 3),
                "coveredStartSec": cov_start,
                "coveredEndSec": cov_end,
                "missingSec": missing_sec,
                "rmsDb": None,
                "rustleDb": None,
                "rustlePct": None,
                "rustleFlatness": None,
                "flags": win_flags,
            })
            continue
        full_rms_db = lin_to_db(math.sqrt(max(0.0, float(np.mean(seg ** 2)))))
        rustle_db, rustle_ratio, rustle_flat = _band_spectral_metrics(
            seg, sr, rustle_band_hz[0], rustle_band_hz[1]
        )
        if not (math.isfinite(full_rms_db) and math.isfinite(rustle_db) and math.isfinite(rustle_ratio) and math.isfinite(rustle_flat)):
            win_flags.append("NON_FINITE_METRICS")
            _add_issue("NON_FINITE_METRICS", f"[{float(w_st):.2f}-{float(w_en):.2f}s] silent NON_FINITE_METRICS")
        else:
            if full_rms_db > max_silent_rms_db:
                win_flags.append("SILENT_FLOOR_EXCEEDED")
                _add_issue(
                    "SILENT_FLOOR_EXCEEDED",
                    f"[{float(w_st):.2f}-{float(w_en):.2f}s] SILENT_FLOOR_EXCEEDED: rms={full_rms_db:.2f} dBFS > {max_silent_rms_db:.2f}",
                )
            if rustle_db > rustle_rms_floor_db and rustle_ratio > max_rustle_ratio and rustle_flat >= min_rustle_flatness:
                win_flags.append("EXPOSED_RUSTLE_HISS")
                _add_issue(
                    "EXPOSED_RUSTLE_HISS",
                    f"[{float(w_st):.2f}-{float(w_en):.2f}s] EXPOSED_RUSTLE_HISS: rustle={rustle_db:.2f} dBFS, ratio={rustle_ratio * 100.0:.1f}%, flatness={rustle_flat:.3f}",
                )
        silent_reports.append({
            "startSec": round(float(w_st), 3),
            "endSec": round(float(w_en), 3),
            "coveredStartSec": cov_start,
            "coveredEndSec": cov_end,
            "missingSec": missing_sec,
            "rmsDb": _safe_round(full_rms_db, 2),
            "rustleDb": _safe_round(rustle_db, 2),
            "rustlePct": _safe_round(rustle_ratio * 100.0, 1) if math.isfinite(rustle_ratio) else None,
            "rustleFlatness": _safe_round(rustle_flat, 3),
            "flags": win_flags,
        })

    for w_st, w_en in solo_windows:
        seg, win_flags, cov_start, cov_end, missing_sec = _prepare_window("solo", w_st, w_en)
        if seg is None:
            solo_reports.append({
                "startSec": _safe_round(float(w_st), 3),
                "endSec": _safe_round(float(w_en), 3),
                "coveredStartSec": cov_start,
                "coveredEndSec": cov_end,
                "missingSec": missing_sec,
                "rmsDb": None,
                "bowHissDb": None,
                "ultraHissDb": None,
                "flags": win_flags,
            })
            continue
        full_rms_db = lin_to_db(math.sqrt(max(0.0, float(np.mean(seg ** 2)))))
        bow_db, _, _ = _band_spectral_metrics(seg, sr, bow_hiss_band_hz[0], bow_hiss_band_hz[1])
        ultra_db, _, _ = _band_spectral_metrics(seg, sr, ultra_hiss_band_hz[0], ultra_hiss_band_hz[1])
        if not (math.isfinite(full_rms_db) and math.isfinite(bow_db) and math.isfinite(ultra_db)):
            win_flags.append("NON_FINITE_METRICS")
            _add_issue("NON_FINITE_METRICS", f"[{float(w_st):.2f}-{float(w_en):.2f}s] solo NON_FINITE_METRICS")
        else:
            if bow_db > max_solo_bow_hiss_db:
                win_flags.append("BOW_AIR_HISS")
                _add_issue(
                    "BOW_AIR_HISS",
                    f"[{float(w_st):.2f}-{float(w_en):.2f}s] BOW_AIR_HISS: 2k-6k={bow_db:.2f} dBFS > {max_solo_bow_hiss_db:.2f}",
                )
            if ultra_db > max_solo_ultra_hiss_db:
                win_flags.append("ULTRA_HF_HISS")
                _add_issue(
                    "ULTRA_HF_HISS",
                    f"[{float(w_st):.2f}-{float(w_en):.2f}s] ULTRA_HF_HISS: 6k-12k={ultra_db:.2f} dBFS > {max_solo_ultra_hiss_db:.2f}",
                )
        solo_reports.append({
            "startSec": round(float(w_st), 3),
            "endSec": round(float(w_en), 3),
            "coveredStartSec": cov_start,
            "coveredEndSec": cov_end,
            "missingSec": missing_sec,
            "rmsDb": _safe_round(full_rms_db, 2),
            "bowHissDb": _safe_round(bow_db, 2),
            "ultraHissDb": _safe_round(ultra_db, 2),
            "flags": win_flags,
        })

    return {
        "passed": len(issues) == 0,
        "issues": issues,
        "issueDetails": issue_details,
        "silentReports": silent_reports,
        "soloReports": solo_reports,
    }


def _stereo_band_rms_per_frame(
    stereo: np.ndarray,
    sr: int,
    fps: float,
    lo_hz: Optional[float],
    hi_hz: Optional[float],
) -> Tuple[np.ndarray, str]:
    """按双声道均方功率 sqrt(0.5*(L^2+R^2)) 提取逐帧包络，彻底避免反相声道直接相加归零。"""
    if isinstance(fps, bool) or not isinstance(fps, (int, float)) or not math.isfinite(float(fps)) or float(fps) <= 0.0:
        raise ValueError(f"fps must be a positive finite number, got {fps!r}")
    fps_val = float(fps)
    if len(stereo) > 0 and not np.all(np.isfinite(stereo)):
        raise ValueError("extract_audio_beats rejected non-finite audio samples (NaN/Inf)")
    if len(stereo) == 0:
        return np.zeros(0, dtype=np.float64), "none"
    sig_l, backend = _filter_channel_chunked(stereo[:, 0], sr, lo_hz, hi_hz)
    sig_r, _ = _filter_channel_chunked(stereo[:, 1], sr, lo_hz, hi_hz)

    total_frames = max(1, int(math.ceil(len(sig_l) * fps_val / float(sr))))
    hop = sr / fps_val
    out = np.zeros(total_frames, dtype=np.float64)
    for f in range(total_frames):
        s0 = int(round(f * hop))
        s1 = min(len(sig_l), int(round((f + 1) * hop)))
        if s1 > s0:
            p_l = float(np.mean(sig_l[s0:s1] ** 2))
            p_r = float(np.mean(sig_r[s0:s1] ** 2))
            out[f] = math.sqrt(0.5 * (p_l + p_r))

    scale = float(np.percentile(out, 98)) if len(out) > 10 else float(np.max(out))
    if scale > 1e-9:
        out = np.clip(out / scale, 0.0, 1.0)
    smoothed = np.zeros_like(out)
    prev = 0.0
    for i, v in enumerate(out):
        prev = v if v > prev else (prev * 0.72 + v * 0.28)
        smoothed[i] = prev
    return smoothed, backend


def extract_audio_beats(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    fps: float = 30.0,
    min_beat_gap_sec: float = 0.26,
    threshold_ratio: float = 1.38,
) -> Dict[str, object]:
    """
    离线逐帧双声道功率音频能量包络与重拍提取（含无 SciPy 纯 NumPy rfft 分频回退及首/末帧鼓点捕捉，支持小数帧率）。
    """
    if isinstance(fps, bool) or not isinstance(fps, (int, float)) or not math.isfinite(float(fps)) or float(fps) <= 0.0:
        raise ValueError(f"fps must be a positive finite number, got {fps!r}")
    fps_val = float(fps)
    if isinstance(min_beat_gap_sec, bool) or not isinstance(min_beat_gap_sec, (int, float)) or not math.isfinite(float(min_beat_gap_sec)) or float(min_beat_gap_sec) <= 0.0:
        raise ValueError(f"min_beat_gap_sec must be a positive finite number, got {min_beat_gap_sec!r}")
    if isinstance(threshold_ratio, bool) or not isinstance(threshold_ratio, (int, float)) or not math.isfinite(float(threshold_ratio)) or float(threshold_ratio) <= 0.0:
        raise ValueError(f"threshold_ratio must be a positive finite number, got {threshold_ratio!r}")
    if len(stereo) > 0 and not np.all(np.isfinite(stereo)):
        raise ValueError("extract_audio_beats rejected non-finite audio samples (NaN/Inf)")
    if len(stereo) == 0:
        return {
            "fps": int(fps_val) if fps_val.is_integer() else fps_val,
            "durationSec": 0.0,
            "totalFrames": 0,
            "bpmEstimate": 0.0,
            "filterBackend": "none",
            "beatsSec": [],
            "beatFrames": [],
            "energy": [],
            "bass": [],
            "mid": [],
            "high": [],
        }
    energy, _ = _stereo_band_rms_per_frame(stereo, sr, fps_val, None, None)
    bass, backend = _stereo_band_rms_per_frame(stereo, sr, fps_val, 30.0, 165.0)
    mid, _ = _stereo_band_rms_per_frame(stereo, sr, fps_val, 300.0, 2500.0)
    high, _ = _stereo_band_rms_per_frame(stereo, sr, fps_val, 4000.0, 12000.0)

    flux_src = bass * 0.72 + energy * 0.28
    # prepend=0.0 让第 0 帧本身突发重音也能形成显著正向突增被检出
    flux = np.maximum(0.0, np.diff(flux_src, prepend=0.0))
    win = max(5, int(round(fps_val * 0.65)))
    kernel = np.ones(win, dtype=np.float64) / win
    local_mean = np.convolve(flux, kernel, mode="same")
    min_gap_frames = max(1, int(round(min_beat_gap_sec * fps_val)))
    abs_floor = max(0.04, float(np.percentile(flux, 75)) * 0.5)

    beat_frames: List[int] = []
    last_f = -min_gap_frames
    n_flux = len(flux)
    for i in range(n_flux):
        if i - last_f < min_gap_frames:
            continue
        prev_v = flux[i - 1] if i > 0 else 0.0
        next_v = flux[i + 1] if i + 1 < n_flux else 0.0
        if flux[i] >= prev_v and flux[i] >= next_v:
            if flux[i] > max(abs_floor, local_mean[i] * threshold_ratio):
                beat_frames.append(i)
                last_f = i

    beats_sec = [round(f / fps_val, 4) for f in beat_frames]
    bpm = 0.0
    if len(beats_sec) >= 2:
        diffs = np.diff(beats_sec)
        med = float(np.median(diffs))
        if med > 0.15:
            bpm = round(60.0 / med, 1)

    return {
        "fps": int(fps_val) if fps_val.is_integer() else fps_val,
        "durationSec": round(len(stereo) / float(sr), 4),
        "totalFrames": len(energy),
        "bpmEstimate": bpm,
        "filterBackend": backend,
        "beatsSec": beats_sec,
        "beatFrames": beat_frames,
        "energy": [round(float(x), 4) for x in energy],
        "bass": [round(float(x), 4) for x in bass],
        "mid": [round(float(x), 4) for x in mid],
        "high": [round(float(x), 4) for x in high],
    }


def _sanitize_stem_name(raw_name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]+', "_", raw_name.strip())
    cleaned = re.sub(r"\s+", "_", cleaned)
    cleaned = "".join(
        ch if (ch.isalnum() or ch in {"_", "-"}) else "_"
        for ch in cleaned
    )
    cleaned = re.sub(r"_+", "_", cleaned).strip("_.- ")
    if not cleaned or cleaned in {".", ".."}:
        return "stem"
    if cleaned.lower() == "master_mix":
        return "master_mix_stem"
    return cleaned


def export_audio_stems(
    stem_dir: Union[str, os.PathLike[str]],
    stems: Mapping[str, np.ndarray],
    sr: int = SAMPLE_RATE,
    silent_windows: Sequence[Tuple[float, float]] = (),
    ceiling_db: float = -1.0,
    knee_ratio: float = 0.75,
    protected_input_paths: Sequence[Union[str, os.PathLike[str]]] = (),
) -> Dict[str, object]:
    """
    导出可继续编辑的独立分轨 WAV（如 dialogue / music / foley / ambience 或 Unicode 分轨名）与混音总轨：
    - 先校验所有输出与过期清理候选是否与受保护输入文件碰撞（防同名/硬链接/符号链接覆盖源 WAV）；
    - 先清洗静默窗得到纯净分轨并累加总轨，再基于总轨计算共享立体声联动母带动态包络 g[n]；
    - 同步将该共享包络（必要时含防反相单轨削波保护常数余量）乘到每条分轨，先写入独立暂存目录并完成回读校验后再原子提交。
    """
    ceiling_db = _validate_ceiling_db(ceiling_db)
    stem_dir_str = os.fspath(stem_dir)
    if not isinstance(stem_dir_str, str) or not stem_dir_str.strip():
        raise ValueError(f"stem_dir must be a non-empty path, got {stem_dir!r}")
    if not stems:
        raise ValueError("stems dict cannot be empty")
    protected_inputs: List[str] = []
    for raw_inp in protected_input_paths:
        if raw_inp is None:
            continue
        inp_str = os.fspath(raw_inp)
        if isinstance(inp_str, str) and inp_str.strip():
            protected_inputs.append(inp_str)

    stem_dir_abs = os.path.abspath(stem_dir_str)
    manifest_path = os.path.join(stem_dir_abs, "stems_manifest.json")
    prev_stem_files: List[str] = []
    if os.path.isfile(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as prev_mf:
                prev_manifest = json.load(prev_mf)
            prev_stems = prev_manifest.get("stems", {}) if isinstance(prev_manifest, dict) else {}
            if isinstance(prev_stems, dict):
                for info in prev_stems.values():
                    if isinstance(info, dict) and isinstance(info.get("file"), str):
                        prev_stem_files.append(info["file"])
        except Exception:
            prev_stem_files = []

    max_len = max((len(arr) for arr in stems.values()), default=0)
    ceiling = db_to_lin(ceiling_db)
    master_sum = np.zeros((max_len, 2), dtype=np.float64)
    cleaned_stems: Dict[str, np.ndarray] = {}
    used_lower: set[str] = set()
    used_counts: Dict[str, int] = {}

    # 预先分配全部输出文件名与校验输入碰撞，避免写出或清理时破坏原素材
    planned_names: List[Tuple[str, str, np.ndarray]] = []
    for raw_name, arr in stems.items():
        base_name = _sanitize_stem_name(raw_name)
        base_lower = base_name.lower()
        candidate = base_name
        suffix_idx = used_counts.get(base_lower, 0)
        while candidate.lower() in used_lower:
            suffix_idx += 1
            candidate = f"{base_name}_{suffix_idx}"
        used_counts[base_lower] = suffix_idx
        used_lower.add(candidate.lower())
        planned_names.append((raw_name, candidate, arr))

    new_norm_files = {os.path.normcase(f"{safe_name}.wav") for _, safe_name, _ in planned_names}
    planned_outputs: List[Tuple[str, str]] = [
        ("master_mix.wav", os.path.join(stem_dir_abs, "master_mix.wav")),
        ("stems_manifest.json", manifest_path),
    ]
    for _, safe_name, _ in planned_names:
        planned_outputs.append((f"{safe_name}.wav", os.path.join(stem_dir_abs, f"{safe_name}.wav")))

    stale_cleanup_paths: List[str] = []
    for old_file in prev_stem_files:
        old_base = os.path.basename(old_file)
        if not old_base.lower().endswith(".wav") or old_base.lower() == "master_mix.wav":
            continue
        if os.path.normcase(old_base) in new_norm_files:
            continue
        old_path = os.path.abspath(os.path.join(stem_dir_abs, old_base))
        if os.path.dirname(old_path) == stem_dir_abs and os.path.isfile(old_path):
            stale_cleanup_paths.append(old_path)

    for label, out_cand in planned_outputs:
        for inp in protected_inputs:
            if _paths_refer_to_same_file(out_cand, inp):
                raise ValueError(
                    f"Refusing to overwrite protected input file ({inp!r}) with stem output {label} ({out_cand!r})"
                )
    for stale_cand in stale_cleanup_paths:
        for inp in protected_inputs:
            if _paths_refer_to_same_file(stale_cand, inp):
                raise ValueError(
                    f"Refusing to remove protected input file ({inp!r}) during stale stem cleanup ({stale_cand!r})"
                )

    for raw_name, safe_name, arr in planned_names:

        raw_arr = np.asarray(arr)
        if raw_arr.dtype == np.bool_ or not np.issubdtype(raw_arr.dtype, np.number) or np.issubdtype(raw_arr.dtype, np.complexfloating):
            raise ValueError(f"Stem '{raw_name}' must be a real numeric audio array, got dtype={raw_arr.dtype}")
        stem_f64 = raw_arr.astype(np.float64, copy=False)
        if stem_f64.size > 0 and not np.all(np.isfinite(stem_f64)):
            raise ValueError(f"Stem '{raw_name}' contains NaN or Inf samples")
        if stem_f64.ndim == 1:
            stem_stereo = np.stack([stem_f64, stem_f64], axis=1)
        elif stem_f64.ndim == 2:
            ch = int(stem_f64.shape[1])
            if ch == 1:
                stem_stereo = np.stack([stem_f64[:, 0], stem_f64[:, 0]], axis=1)
            elif ch == 2:
                stem_stereo = stem_f64
            elif ch == 3:
                c = stem_f64[:, 2] * 0.7071067811865476
                stem_stereo = np.stack([stem_f64[:, 0] + c, stem_f64[:, 1] + c], axis=1)
            elif ch == 4:
                s = 0.7071067811865476
                stem_stereo = np.stack([stem_f64[:, 0] + stem_f64[:, 2] * s, stem_f64[:, 1] + stem_f64[:, 3] * s], axis=1)
            elif ch == 5:
                s = 0.7071067811865476
                c = stem_f64[:, 2] * s
                stem_stereo = np.stack([stem_f64[:, 0] + c + stem_f64[:, 3] * s, stem_f64[:, 1] + c + stem_f64[:, 4] * s], axis=1)
            elif ch == 6:
                s = 0.7071067811865476
                c = stem_f64[:, 2] * s
                stem_stereo = np.stack([stem_f64[:, 0] + c + stem_f64[:, 4] * s, stem_f64[:, 1] + c + stem_f64[:, 5] * s], axis=1)
            elif ch == 8:
                s = 0.7071067811865476
                c = stem_f64[:, 2] * s
                stem_stereo = np.stack(
                    [
                        stem_f64[:, 0] + c + stem_f64[:, 4] * s + stem_f64[:, 6] * 0.5,
                        stem_f64[:, 1] + c + stem_f64[:, 5] * s + stem_f64[:, 7] * 0.5,
                    ],
                    axis=1,
                )
            else:
                raise ValueError(f"Unsupported channel count {ch} for stem '{raw_name}' (expected 1, 2, 3, 4, 5, 6, or 8)")
        else:
            raise ValueError(f"Stem '{raw_name}' must be 1D or 2D audio array, got shape {stem_f64.shape!r}")

        buf = np.zeros((max_len, 2), dtype=np.float64)
        if len(stem_stereo) > 0:
            buf[: len(stem_stereo)] = stem_stereo
        cleaned = apply_silent_windows(buf, silent_windows=silent_windows, sr=sr, fade_sec=0.15)
        cleaned_stems[safe_name] = cleaned
        master_sum += cleaned

    os.makedirs(stem_dir_abs, exist_ok=True)
    stage_dir = os.path.join(stem_dir_abs, f".stems_stage_{os.getpid()}_{uuid.uuid4().hex[:8]}")
    os.makedirs(stage_dir, exist_ok=False)
    try:
        bus_gain = compute_master_limiter_gain(master_sum, ceiling_db=ceiling_db, knee_ratio=knee_ratio, oversample=8)
        master_limited = np.clip(master_sum * bus_gain[:, None], -ceiling, ceiling)
        stage_master_path = os.path.join(stage_dir, "master_mix.wav")
        write_wav_16bit(stage_master_path, master_limited, sr=sr)

        post_stems: Dict[str, np.ndarray] = {}
        max_stem_tp = 0.0
        for safe_name, cleaned in cleaned_stems.items():
            post = cleaned * bus_gain[:, None]
            post_stems[safe_name] = post
            if len(post) > 0:
                max_stem_tp = max(max_stem_tp, estimate_true_peak_linear(post, oversample=8))

        headroom_scale = 1.0
        if max_stem_tp > ceiling * 1.0002:
            headroom_scale = (ceiling * 0.992) / max_stem_tp
        remix_linear_gain = 1.0 / max(headroom_scale, 1e-9)

        stem_reports: Dict[str, Dict[str, object]] = {}
        disk_sum = np.zeros((max_len, 2), dtype=np.float64)
        staged_files: List[Tuple[str, str]] = [(stage_master_path, os.path.join(stem_dir_abs, "master_mix.wav"))]
        for safe_name, post in post_stems.items():
            scaled_stem = np.clip(post * headroom_scale, -ceiling, ceiling)
            stage_out_path = os.path.join(stage_dir, f"{safe_name}.wav")
            write_wav_16bit(stage_out_path, scaled_stem, sr=sr)
            disk_buf = load_wav_stereo(stage_out_path, target_sr=sr)
            disk_sum += disk_buf
            tp_db = lin_to_db(estimate_true_peak_linear(disk_buf, oversample=8))
            rms_db = lin_to_db(float(np.sqrt(np.mean(disk_buf ** 2)))) if len(disk_buf) > 0 else -120.0
            stem_reports[safe_name] = {
                "file": f"{safe_name}.wav",
                "gainDb": 0.0,
                "truePeakDbtp": round(tp_db, 3),
                "rmsDbfs": round(rms_db, 3),
            }
            staged_files.append((stage_out_path, os.path.join(stem_dir_abs, f"{safe_name}.wav")))

        master_disk = load_wav_stereo(stage_master_path, target_sr=sr)
        direct_sum_diff = float(np.max(np.abs(disk_sum - master_disk))) if max_len > 0 else 0.0
        reconstructed = np.clip(disk_sum * remix_linear_gain, -1.0, 1.0)
        reconstructed_diff = float(np.max(np.abs(reconstructed - master_disk))) if max_len > 0 else 0.0
        manifest: Dict[str, object] = {
            "sampleRate": sr,
            "durationSec": round(max_len / float(sr), 4),
            "ceilingDb": ceiling_db,
            "kneeRatio": knee_ratio,
            "sharedMasterGainApplied": True,
            "stemHeadroomScale": round(headroom_scale, 6),
            "remixLinearGain": round(remix_linear_gain, 6),
            "remixGainDb": round(lin_to_db(remix_linear_gain), 3),
            "maxDirectSumDiff": round(direct_sum_diff, 6),
            "maxReconstructedDiff": round(reconstructed_diff, 6),
            "parityPass": reconstructed_diff <= 1e-3,
            "stems": stem_reports,
            "master": {
                "file": "master_mix.wav",
                "truePeakDbtp": round(lin_to_db(estimate_true_peak_linear(master_disk, oversample=8)), 3),
            },
        }
        stage_manifest_path = os.path.join(stage_dir, "stems_manifest.json")
        with open(stage_manifest_path, "w", encoding="utf-8", newline="\n") as mf:
            json.dump(manifest, mf, ensure_ascii=False, indent=2)
            mf.write("\n")
        staged_files.append((stage_manifest_path, manifest_path))

        # 提交前二次校验，防止并发新建符号链接/文件导致输入被覆盖
        for stage_p, final_p in staged_files:
            for inp in protected_inputs:
                if _paths_refer_to_same_file(final_p, inp):
                    raise ValueError(
                        f"Refusing to overwrite protected input file ({inp!r}) with stem output ({final_p!r})"
                    )
        for stage_p, final_p in staged_files:
            os.replace(stage_p, final_p)

        for old_path in stale_cleanup_paths:
            if any(_paths_refer_to_same_file(old_path, inp) for inp in protected_inputs):
                continue
            if os.path.dirname(old_path) == stem_dir_abs and os.path.isfile(old_path):
                os.remove(old_path)

        return manifest
    finally:
        if os.path.isdir(stage_dir):
            shutil.rmtree(stage_dir, ignore_errors=True)


def reconstruct_master_from_stems(stem_dir: str) -> Tuple[np.ndarray, int, float]:
    """
    读取 export_audio_stems() 导出的分轨 WAV 与 stems_manifest.json，
    按记录的母带重混参数重建总轨，并返回 (重建信号, 采样率, 与 master_mix.wav 实测最大绝对误差)。
    """
    manifest_path = os.path.join(stem_dir, "stems_manifest.json")
    if not os.path.exists(manifest_path):
        raise FileNotFoundError(f"Missing stems_manifest.json in {stem_dir}")
    with open(manifest_path, "r", encoding="utf-8") as mf:
        manifest = json.load(mf)
    if not isinstance(manifest, dict):
        raise ValueError("stems_manifest.json must be a JSON object")
    raw_sr = manifest.get("sampleRate", SAMPLE_RATE)
    if isinstance(raw_sr, bool) or not isinstance(raw_sr, int) or raw_sr <= 0:
        raise ValueError(f"Invalid sampleRate in stems_manifest.json: {raw_sr!r}")
    sr = raw_sr
    raw_lin_gain = manifest.get("remixLinearGain")
    raw_gain_db = manifest.get("remixGainDb")
    parsed_lin_gain: Optional[float] = None
    parsed_gain_db: Optional[float] = None
    if raw_lin_gain is not None:
        if isinstance(raw_lin_gain, bool) or not isinstance(raw_lin_gain, (int, float)) or not math.isfinite(float(raw_lin_gain)) or float(raw_lin_gain) <= 0.0:
            raise ValueError(f"Invalid remixLinearGain in stems_manifest.json: {raw_lin_gain!r}")
        parsed_lin_gain = float(raw_lin_gain)
    if raw_gain_db is not None:
        if isinstance(raw_gain_db, bool) or not isinstance(raw_gain_db, (int, float)) or not math.isfinite(float(raw_gain_db)):
            raise ValueError(f"Invalid remixGainDb in stems_manifest.json: {raw_gain_db!r}")
        parsed_gain_db = float(raw_gain_db)
    if parsed_lin_gain is not None and parsed_gain_db is not None:
        lin_as_db = lin_to_db(parsed_lin_gain)
        if abs(lin_as_db - parsed_gain_db) > 0.05:
            raise ValueError(
                f"Conflicting remixLinearGain ({parsed_lin_gain} -> {lin_as_db:.3f} dB) and remixGainDb ({parsed_gain_db:.3f} dB) in stems_manifest.json"
            )
        remix_gain = parsed_lin_gain
    elif parsed_lin_gain is not None:
        remix_gain = parsed_lin_gain
    elif parsed_gain_db is not None:
        remix_gain = db_to_lin(parsed_gain_db)
    else:
        remix_gain = 1.0
    stems_meta = manifest.get("stems", {})
    if not isinstance(stems_meta, dict) or len(stems_meta) == 0:
        raise ValueError("stems_manifest.json contains no stems entries")

    stem_root = os.path.realpath(stem_dir)

    def _resolve_stem_child(rel_path: object, role_label: str) -> str:
        if not isinstance(rel_path, str) or not rel_path.strip():
            raise ValueError(f"Missing or invalid file path for '{role_label}' in stems_manifest.json")
        candidate = os.path.realpath(os.path.join(stem_root, rel_path))
        try:
            common = os.path.commonpath([stem_root, candidate])
        except ValueError as exc:
            raise ValueError(f"Path '{rel_path}' for '{role_label}' escapes stem directory {stem_dir}") from exc
        if common != stem_root or candidate == stem_root:
            raise ValueError(f"Path '{rel_path}' for '{role_label}' escapes stem directory {stem_dir}")
        return candidate

    acc: Optional[np.ndarray] = None
    for role, info in stems_meta.items():
        if isinstance(info, str):
            rel_file = info
            stem_gain_db = 0.0
        elif isinstance(info, dict):
            rel_file = info.get("file")
            raw_sg = info.get("gainDb")
            if raw_sg is None:
                stem_gain_db = 0.0
            elif isinstance(raw_sg, bool) or not isinstance(raw_sg, (int, float)) or not math.isfinite(float(raw_sg)):
                raise ValueError(f"Invalid gainDb for stem '{role}' in stems_manifest.json: {raw_sg!r}")
            else:
                stem_gain_db = float(raw_sg)
        else:
            raise ValueError(f"Invalid stem entry for '{role}' in stems_manifest.json")
        stem_file = _resolve_stem_child(rel_file, f"stems.{role}")
        buf = load_wav_stereo(stem_file, target_sr=sr)
        if stem_gain_db != 0.0:
            buf = buf * db_to_lin(stem_gain_db)
        if acc is None:
            acc = np.zeros_like(buf)
        elif len(buf) > len(acc):
            padded = np.zeros_like(buf)
            padded[: len(acc)] = acc
            acc = padded
        acc[: len(buf)] += buf
    assert acc is not None
    reconstructed = np.clip(acc * remix_gain, -1.0, 1.0)

    if "master" in manifest:
        master_meta = manifest["master"]
        if not isinstance(master_meta, dict):
            raise ValueError("Invalid 'master' entry in stems_manifest.json (expected object)")
    else:
        master_meta = {}
    master_file = _resolve_stem_child(master_meta.get("file", "master_mix.wav"), "master")
    if not os.path.isfile(master_file):
        raise FileNotFoundError(f"Missing master mix WAV: {master_file}")
    master_wav = load_wav_stereo(master_file, target_sr=sr)
    if len(master_wav) == 0 and len(reconstructed) == 0:
        max_diff = 0.0
    elif len(master_wav) == len(reconstructed):
        max_diff = float(np.max(np.abs(reconstructed - master_wav)))
    else:
        max_diff = 1.0
    return reconstructed, sr, max_diff


def _sanitize_report_wav_path(
    wav_path: Optional[Union[str, os.PathLike[str]]],
    report_path: Union[str, os.PathLike[str]],
) -> Optional[str]:
    if wav_path is None:
        return None
    wav_str = os.fspath(wav_path)
    rep_str = os.fspath(report_path)
    rep_dir = os.path.dirname(os.path.abspath(rep_str))
    abs_wav = os.path.abspath(wav_str)
    try:
        rel = os.path.relpath(abs_wav, rep_dir)
    except ValueError:
        return os.path.basename(abs_wav)
    posix_rel = rel.replace("\\", "/")
    if posix_rel == ".." or posix_rel.startswith("../") or os.path.isabs(posix_rel):
        return os.path.basename(abs_wav)
    return posix_rel


def _paths_refer_to_same_file(
    path_a: Union[str, os.PathLike[str]],
    path_b: Union[str, os.PathLike[str]],
) -> bool:
    abs_a = os.path.abspath(os.fspath(path_a))
    abs_b = os.path.abspath(os.fspath(path_b))
    if os.path.normcase(abs_a) == os.path.normcase(abs_b):
        return True
    real_a = os.path.normcase(os.path.realpath(abs_a))
    real_b = os.path.normcase(os.path.realpath(abs_b))
    if real_a == real_b:
        return True
    if os.path.exists(abs_a) and os.path.exists(abs_b):
        try:
            return os.path.samefile(abs_a, abs_b)
        except OSError:
            return False
    return False


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as rf:
        while True:
            chunk = rf.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def run_gate3_audit(
    stereo: Optional[np.ndarray] = None,
    sr: int = SAMPLE_RATE,
    silent_windows: Sequence[Tuple[float, float]] = (),
    scene_markers: Sequence[Tuple[str, float, float]] = (),
    max_peak_db: float = -1.0,
    max_silent_rms_db: float = -80.0,
    wav_path: Optional[Union[str, os.PathLike[str]]] = None,
    expected_sr: int = SAMPLE_RATE,
    expected_channels: int = 2,
    expected_bits: int = 16,
    min_duration_sec: Optional[float] = None,
    oversample: int = 8,
    report_path: Optional[Union[str, os.PathLike[str]]] = None,
    allow_unspecified_valid_bits: bool = False,
) -> bool:
    """
    Gate 3 音频母带硬门禁核验（零误放行）：
    - 统一归一化 Path / str 并前置报告防覆盖保护与辅助函数绑定，保证所有失败路径都能覆写失败报告；
    - 校验原始 WAV 头参数（采样率/声道/位深/截断），并强制加载磁盘 WAV 实测波形（禁止内存数组覆盖磁盘超峰 WAV）；
    - 同时传入 wav_path 与 stereo 时校验长度与波形一致性，并对两路峰值与静默窗同时取最响值；
    - 拦截 NaN/Inf、过短时长或未覆盖到的 scene_markers / silent_windows，并支持导出可复验 JSON 审计报告。
    """
    ok = True
    wav_sha256: Optional[str] = None
    in_memory_consistent: Optional[bool] = None
    hdr: Optional[Dict[str, object]] = None
    actual_channels: Optional[int] = None

    def _is_real_numeric_array(arr: np.ndarray) -> bool:
        return arr.dtype != np.bool_ and np.issubdtype(arr.dtype, np.number) and not np.issubdtype(arr.dtype, np.complexfloating)

    def _is_finite_real(val: object) -> bool:
        return not isinstance(val, bool) and isinstance(val, (int, float, np.number)) and math.isfinite(float(val))

    def _is_pos_int(val: object) -> bool:
        return not isinstance(val, bool) and isinstance(val, (int, np.integer)) and int(val) > 0

    def _coerce_path_arg(val: object) -> Tuple[Optional[str], Optional[str]]:
        if val is None:
            return None, None
        if isinstance(val, (str, os.PathLike)):
            try:
                coerced = os.fspath(val)
            except TypeError as exc:
                return None, f"invalid path object: {exc}"
            if isinstance(coerced, str) and coerced.strip():
                return coerced, None
            return None, f"expected non-empty str or PathLike, got {val!r}"
        return None, f"expected str or PathLike, got {type(val).__name__}"

    def _safe_rms_db(buf: np.ndarray) -> float:
        if buf.size == 0:
            return -120.0
        f64 = np.asarray(buf, dtype=np.float64)
        peak_abs = float(np.max(np.abs(f64)))
        if peak_abs == 0.0:
            return -120.0
        if not math.isfinite(peak_abs):
            return float("inf")
        scaled = f64 / peak_abs
        rms_scaled = float(np.sqrt(np.mean(scaled * scaled)))
        if rms_scaled <= 0.0:
            return -120.0
        return 20.0 * (math.log10(peak_abs) + math.log10(max(rms_scaled, 1e-300)))

    def _safe_max_ch_rms_db(buf: np.ndarray) -> float:
        if buf.size == 0:
            return -120.0
        f64 = np.asarray(buf, dtype=np.float64)
        if f64.ndim == 2 and f64.shape[1] > 1:
            return max(_safe_rms_db(f64[:, c]) for c in range(f64.shape[1]))
        return _safe_rms_db(f64)

    wav_path_str, wav_path_err = _coerce_path_arg(wav_path)
    report_path_str, report_path_err = _coerce_path_arg(report_path)

    if report_path is not None:
        if report_path_err is not None or report_path_str is None:
            print(f"  [FAIL] Invalid Gate 3 report_path={report_path!r} ({report_path_err})!", file=sys.stderr)
            print("GATE3_AUDIO_PASS=0")
            return False
        rep_abs_guard = os.path.abspath(report_path_str)
        if os.path.isdir(rep_abs_guard):
            print(f"  [FAIL] Gate 3 report_path points to a directory: {report_path!r}!", file=sys.stderr)
            print("GATE3_AUDIO_PASS=0")
            return False
        if wav_path_str is not None and _paths_refer_to_same_file(wav_path_str, report_path_str):
            print(
                f"  [FAIL] Gate 3 report_path ({report_path!r}) resolves to input wav_path ({wav_path!r}); refusing to overwrite source WAV!",
                file=sys.stderr,
            )
            print("GATE3_AUDIO_PASS=0")
            return False

    def _write_audit_report(payload: Dict[str, object]) -> None:
        if report_path_str is None:
            return
        rep_abs = os.path.abspath(report_path_str)
        if wav_path_str is not None and _paths_refer_to_same_file(wav_path_str, rep_abs):
            raise ValueError(f"Refusing to overwrite input wav_path with audit report: {report_path!r}")
        rep_dir = os.path.dirname(rep_abs)
        os.makedirs(rep_dir, exist_ok=True)
        tmp_rep = f"{rep_abs}.{os.getpid()}.tmp"
        if wav_path_str is not None and _paths_refer_to_same_file(wav_path_str, tmp_rep):
            raise ValueError(f"Temp audit report path collides with input wav_path: {tmp_rep!r}")
        try:
            with open(tmp_rep, "w", encoding="utf-8", newline="\n") as rf:
                json.dump(payload, rf, ensure_ascii=False, indent=2, allow_nan=False)
                rf.write("\n")
            os.replace(tmp_rep, rep_abs)
        finally:
            if os.path.exists(tmp_rep):
                try:
                    os.remove(tmp_rep)
                except OSError:
                    pass

    def _write_early_fail_report(error_msg: str, fail_sr: int, fail_sha: Optional[str]) -> None:
        if report_path_str is None:
            return
        rep_ch = int(hdr["channels"]) if hdr is not None else (actual_channels if actual_channels is not None else 0)
        rep_bits = int(hdr["bitsPerSample"]) if hdr is not None else (None if wav_path is not None else (int(expected_bits) if _is_pos_int(expected_bits) else None))
        rep_valid_bits = int(hdr.get("validBitsPerSample", rep_bits)) if hdr is not None else (None if wav_path is not None else rep_bits)
        rep_valid_declared = bool(hdr.get("validBitsDeclared", (rep_valid_bits or 0) > 0)) if hdr is not None else (False if wav_path is not None else True)
        _write_audit_report({
            "version": "4.0.0",
            "wavPath": _sanitize_report_wav_path(wav_path_str, report_path_str),
            "wavSha256": fail_sha,
            "sampleRate": int(fail_sr) if _is_pos_int(fail_sr) else None,
            "channels": rep_ch,
            "bitsPerSample": rep_bits,
            "validBitsPerSample": rep_valid_bits,
            "validBitsDeclared": rep_valid_declared,
            "durationSec": 0.0,
            "rmsDbfs": None,
            "samplePeakDbfs": None,
            "truePeakDbtp": None,
            "oversample": int(oversample) if _is_pos_int(oversample) else None,
            "inMemoryConsistent": in_memory_consistent,
            "error": error_msg,
            "pass": False,
        })

    if wav_path is not None and (wav_path_err is not None or wav_path_str is None):
        err_msg = f"Invalid Gate 3 wav_path={wav_path!r} ({wav_path_err})."
        print(f"  [FAIL] {err_msg}", file=sys.stderr)
        _write_early_fail_report(err_msg, sr if _is_pos_int(sr) else expected_sr, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False

    if stereo is not None:
        raw_mem = np.asarray(stereo)
        if not _is_real_numeric_array(raw_mem):
            err_msg = f"Invalid in-memory audio dtype={raw_mem.dtype!r} (expected real numeric array)."
            print(f"  [FAIL] {err_msg}", file=sys.stderr)
            _write_early_fail_report(err_msg, sr if _is_pos_int(sr) else expected_sr, wav_sha256)
            print("GATE3_AUDIO_PASS=0")
            return False
        mem_arr = raw_mem.astype(np.float64, copy=False)
    else:
        mem_arr = None
    audit_buf = mem_arr

    param_errors: List[str] = []
    if not _is_pos_int(expected_sr):
        param_errors.append(f"Invalid expected_sr={expected_sr!r} (expected positive int)")
    if not _is_pos_int(expected_channels):
        param_errors.append(f"Invalid expected_channels={expected_channels!r} (expected positive int)")
    if not _is_pos_int(expected_bits):
        param_errors.append(f"Invalid expected_bits={expected_bits!r} (expected positive int)")
    if not _is_pos_int(oversample):
        param_errors.append(f"Invalid oversample={oversample!r} (expected positive int)")
    if wav_path_str is None and not _is_pos_int(sr):
        param_errors.append(f"Invalid sampleRate sr={sr!r} (expected positive int)")
    if param_errors:
        for perr in param_errors:
            print(f"  [FAIL] {perr}!", file=sys.stderr)
        if wav_path_str is not None and os.path.isfile(wav_path_str):
            try:
                wav_sha256 = _sha256_file(wav_path_str)
            except OSError:
                wav_sha256 = None
        _write_early_fail_report("; ".join(param_errors), sr if _is_pos_int(sr) else 0, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False

    disk_raw: Optional[np.ndarray] = None
    mem_cmp: Optional[np.ndarray] = None
    if wav_path_str is not None:
        try:
            hdr = inspect_wav_file(wav_path_str)
            wav_sha256 = _sha256_file(wav_path_str)
            raw_ch = int(hdr["channels"])
            actual_channels = raw_ch
            raw_sr = int(hdr["sampleRate"])
            raw_bits = int(hdr["bitsPerSample"])
            raw_valid_bits = int(hdr.get("validBitsPerSample", raw_bits))
            valid_declared = bool(hdr.get("validBitsDeclared", raw_valid_bits > 0))
            if raw_sr != expected_sr:
                print(f"  [FAIL] Source WAV sampleRate {raw_sr}Hz != expected {expected_sr}Hz", file=sys.stderr)
                ok = False
            if raw_ch != expected_channels:
                print(f"  [FAIL] Source WAV channels {raw_ch} != expected {expected_channels}", file=sys.stderr)
                ok = False
            if raw_bits < expected_bits:
                print(f"  [FAIL] Source WAV bits {raw_bits} < expected {expected_bits}", file=sys.stderr)
                ok = False
            if not valid_declared:
                if not allow_unspecified_valid_bits:
                    print(
                        f"  [FAIL] Source WAV wValidBitsPerSample=0 (unspecified valid precision in {raw_bits}-bit container; pass allow_unspecified_valid_bits=True to override)",
                        file=sys.stderr,
                    )
                    ok = False
            elif raw_valid_bits < expected_bits:
                print(
                    f"  [FAIL] Source WAV validBitsPerSample {raw_valid_bits} (container {raw_bits}-bit) < expected {expected_bits}",
                    file=sys.stderr,
                )
                ok = False
            disk_raw = _decode_wav_raw_frames(hdr, wav_path_str)
            disk_stereo = load_wav_stereo(wav_path_str, target_sr=raw_sr)
        except Exception as exc:
            err_msg = f"Failed to inspect/load WAV header: {exc}"
            print(f"  [FAIL] {err_msg}", file=sys.stderr)
            if wav_sha256 is None and os.path.isfile(wav_path_str):
                try:
                    wav_sha256 = _sha256_file(wav_path_str)
                except OSError:
                    wav_sha256 = None
            _write_early_fail_report(err_msg, int(hdr["sampleRate"]) if hdr is not None else sr, wav_sha256)
            print("GATE3_AUDIO_PASS=0")
            return False

        if mem_arr is not None:
            in_memory_consistent = True
            mem_cmp = mem_arr[:, None] if (mem_arr.ndim == 1 and raw_ch == 1) else mem_arr
            disk_ref: Optional[np.ndarray] = None
            if mem_cmp.ndim == 2 and mem_cmp.shape == disk_raw.shape:
                disk_ref = disk_raw
            elif raw_ch != 2 and mem_cmp.ndim == 2 and mem_cmp.shape == disk_stereo.shape:
                disk_ref = disk_stereo
            if sr != raw_sr or disk_ref is None:
                in_memory_consistent = False
                ok = False
                print(
                    f"  [FAIL] In-memory audio (sr={sr}, shape={mem_arr.shape}) does not match wav_path (sr={raw_sr}, raw_shape={disk_raw.shape})!",
                    file=sys.stderr,
                )
            elif not np.all(np.isfinite(mem_cmp)):
                in_memory_consistent = False
                ok = False
                print("  [FAIL] In-memory stereo contains NaN/Inf alongside wav_path!", file=sys.stderr)
            elif len(mem_cmp) > 0:
                wave_diff = float(np.max(np.abs(mem_cmp - disk_ref)))
                if wave_diff > 0.005:
                    in_memory_consistent = False
                    ok = False
                    print(
                        f"  [FAIL] In-memory stereo diverges from wav_path waveform (maxDiff={wave_diff:.4f} > 0.005)!",
                        file=sys.stderr,
                    )
        sr = raw_sr
        audit_buf = disk_raw[:, None] if disk_raw.ndim == 1 else disk_raw

    if audit_buf is None or audit_buf.size == 0 or (audit_buf.ndim >= 1 and audit_buf.shape[0] == 0):
        err_msg = "Empty audio buffer."
        print(f"  [FAIL] {err_msg}", file=sys.stderr)
        _write_early_fail_report(err_msg, sr, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False

    if wav_path_str is None:
        if audit_buf.ndim == 1:
            actual_channels = 1
            audit_buf = audit_buf[:, None]
        elif audit_buf.ndim == 2:
            actual_channels = int(audit_buf.shape[1])
        else:
            err_msg = f"Invalid in-memory audio array ndim={audit_buf.ndim} (expected 2D array with shape (N, {expected_channels}))."
            print(f"  [FAIL] {err_msg}", file=sys.stderr)
            _write_early_fail_report(err_msg, sr, wav_sha256)
            print("GATE3_AUDIO_PASS=0")
            return False
        if actual_channels != expected_channels:
            print(
                f"  [FAIL] In-memory audio channels {actual_channels} != expected {expected_channels}",
                file=sys.stderr,
            )
            ok = False

    if sr != expected_sr:
        print(f"  [FAIL] Effective sampleRate {sr}Hz != expected {expected_sr}Hz", file=sys.stderr)
        ok = False

    if not np.all(np.isfinite(audit_buf)):
        err_msg = "Audio buffer contains NaN or Inf values!"
        print(f"  [FAIL] {err_msg}", file=sys.stderr)
        _write_early_fail_report(err_msg, sr, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False

    total_dur = len(audit_buf) / float(sr)
    if min_duration_sec is not None:
        if not _is_finite_real(min_duration_sec) or float(min_duration_sec) < 0.0:
            print(f"  [FAIL] Invalid min_duration_sec={min_duration_sec!r}!", file=sys.stderr)
            ok = False
        elif total_dur + 1e-4 < float(min_duration_sec):
            print(f"  [FAIL] Audio duration {total_dur:.3f}s < required {float(min_duration_sec):.3f}s", file=sys.stderr)
            ok = False

    if isinstance(oversample, bool) or not isinstance(oversample, int) or oversample < 1:
        err_msg = f"Invalid oversample factor: {oversample!r} (expected int >= 1)"
        print(f"  [FAIL] {err_msg}", file=sys.stderr)
        _write_early_fail_report(err_msg, sr, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False

    sample_peak_lin = float(np.max(np.abs(audit_buf)))
    true_peak_lin = estimate_true_peak_linear(audit_buf, oversample=oversample)
    if (
        wav_path_str is not None
        and mem_cmp is not None
        and mem_cmp.ndim == 2
        and len(mem_cmp) == len(audit_buf)
        and len(mem_cmp) > 0
        and np.all(np.isfinite(mem_cmp))
    ):
        mem_tp_lin = estimate_true_peak_linear(mem_cmp, oversample=oversample)
        true_peak_lin = max(true_peak_lin, mem_tp_lin)
        sample_peak_lin = max(sample_peak_lin, float(np.max(np.abs(mem_cmp))))
    total_peak = lin_to_db(sample_peak_lin)
    total_tp = lin_to_db(true_peak_lin)
    total_rms = _safe_rms_db(audit_buf)
    if not (math.isfinite(total_peak) and math.isfinite(total_tp) and math.isfinite(total_rms)):
        err_msg = f"Non-finite audio metric computed (rms={total_rms!r}, peak={total_peak!r}, tp={total_tp!r})!"
        print(f"  [FAIL] {err_msg}", file=sys.stderr)
        _write_early_fail_report(err_msg, sr, wav_sha256)
        print("GATE3_AUDIO_PASS=0")
        return False
    print(
        f"[Gate 3] Master Summary: sr={sr}Hz, dur={total_dur:.2f}s, "
        f"RMS={total_rms:.2f} dBFS, SamplePeak={total_peak:.2f} dBFS, TruePeak({oversample}x)={total_tp:.2f} dBTP"
    )

    if not _is_finite_real(max_peak_db):
        print(
            f"  [FAIL] Invalid max_peak_db={max_peak_db!r}!",
            file=sys.stderr,
        )
        ok = False
    elif total_peak > float(max_peak_db) + 0.05 or total_tp > float(max_peak_db) + 0.05:
        print(
            f"  [FAIL] Master Peak (sample={total_peak:.2f} dBFS, true={total_tp:.2f} dBTP) "
            f"exceeds ceiling {float(max_peak_db):.2f}!",
            file=sys.stderr,
        )
        ok = False

    for name, s_sec, e_sec in scene_markers:
        if not (_is_finite_real(s_sec) and _is_finite_real(e_sec)):
            print(
                f"  [FAIL] Scene '{name}' has non-finite bounds ({s_sec!r}-{e_sec!r})!",
                file=sys.stderr,
            )
            ok = False
            continue
        s_sec = float(s_sec)
        e_sec = float(e_sec)
        if s_sec < -1e-4 or e_sec <= s_sec or e_sec > total_dur + 1e-3:
            print(
                f"  [FAIL] Scene '{name}' ({s_sec:.3f}s-{e_sec:.3f}s) is out of audio bounds [0, {total_dur:.3f}s]!",
                file=sys.stderr,
            )
            ok = False
            continue
        s0 = max(0, int(round(s_sec * sr)))
        e0 = min(len(audit_buf), int(round(e_sec * sr)))
        if e0 <= s0:
            print(f"  [FAIL] Scene '{name}' yielded 0 samples!", file=sys.stderr)
            ok = False
            continue
        seg = audit_buf[s0:e0]
        seg_rms = _safe_rms_db(seg)
        seg_peak = lin_to_db(float(np.max(np.abs(seg))))
        print(f"  Scene '{name}' ({s_sec:.1f}s-{e_sec:.1f}s): RMS={seg_rms:.2f} dBFS, Peak={seg_peak:.2f} dBFS")

    silent_thresh_ok = _is_finite_real(max_silent_rms_db)
    if not silent_thresh_ok:
        print(f"  [FAIL] Invalid max_silent_rms_db={max_silent_rms_db!r}!", file=sys.stderr)
        ok = False

    silent_window_reports: List[Dict[str, object]] = []
    has_comparable_mem = (
        wav_path_str is not None
        and mem_cmp is not None
        and mem_cmp.ndim == 2
        and len(mem_cmp) == len(audit_buf)
        and len(mem_cmp) > 0
        and np.all(np.isfinite(mem_cmp))
    )
    for idx, (s_sec, e_sec) in enumerate(silent_windows):
        if not (_is_finite_real(s_sec) and _is_finite_real(e_sec)):
            print(
                f"  [FAIL] Silent Window #{idx+1} has non-finite bounds ({s_sec!r}-{e_sec!r})!",
                file=sys.stderr,
            )
            ok = False
            continue
        s_sec = float(s_sec)
        e_sec = float(e_sec)
        if s_sec < -1e-4 or e_sec <= s_sec or e_sec > total_dur + 1e-3:
            print(
                f"  [FAIL] Silent Window #{idx+1} ({s_sec:.3f}s-{e_sec:.3f}s) exceeds audio bounds [0, {total_dur:.3f}s]!",
                file=sys.stderr,
            )
            ok = False
            continue
        s0 = max(0, int(round(s_sec * sr)))
        e0 = min(len(audit_buf), int(round(e_sec * sr)))
        if e0 <= s0:
            print(f"  [FAIL] Silent Window #{idx+1} yielded 0 samples!", file=sys.stderr)
            ok = False
            continue
        seg = audit_buf[s0:e0]
        disk_rms = _safe_max_ch_rms_db(seg)
        s_rms = disk_rms
        rms_source = "disk" if wav_path_str is not None else "memory"
        mem_rms: Optional[float] = None
        if has_comparable_mem and mem_cmp is not None:
            mem_rms = _safe_max_ch_rms_db(mem_cmp[s0:e0])
            if mem_rms > disk_rms + 1e-6:
                s_rms = mem_rms
                rms_source = "memory"
            elif abs(mem_rms - disk_rms) <= 1e-6:
                rms_source = "both"
        win_pass = bool(silent_thresh_ok and s_rms <= float(max_silent_rms_db))
        status = "PASS" if win_pass else "FAIL"
        print(f"  Silent Window #{idx+1} ({s_sec:.2f}s-{e_sec:.2f}s): RMS={s_rms:.2f} dBFS (source={rms_source}) [{status}]")
        silent_window_reports.append({
            "index": idx + 1,
            "startSec": round(s_sec, 4),
            "endSec": round(e_sec, 4),
            "rmsDbfs": round(s_rms, 3),
            "diskRmsDbfs": round(disk_rms, 3) if wav_path_str is not None else None,
            "memoryRmsDbfs": round(mem_rms, 3) if mem_rms is not None else (round(disk_rms, 3) if wav_path_str is None else None),
            "source": rms_source,
            "pass": win_pass,
        })
        if not win_pass:
            ok = False

    if report_path_str is not None:
        rep_bits = int(hdr["bitsPerSample"]) if hdr is not None else (None if wav_path_str is not None else (int(expected_bits) if _is_pos_int(expected_bits) else None))
        rep_valid_bits = int(hdr.get("validBitsPerSample", rep_bits)) if hdr is not None else (None if wav_path_str is not None else rep_bits)
        rep_valid_declared = bool(hdr.get("validBitsDeclared", (rep_valid_bits or 0) > 0)) if hdr is not None else (False if wav_path_str is not None else True)
        _write_audit_report({
            "version": "4.0.0",
            "wavPath": _sanitize_report_wav_path(wav_path_str, report_path_str),
            "wavSha256": wav_sha256,
            "sampleRate": sr,
            "channels": int(hdr["channels"]) if hdr is not None else (actual_channels if actual_channels is not None else expected_channels),
            "bitsPerSample": rep_bits,
            "validBitsPerSample": rep_valid_bits,
            "validBitsDeclared": rep_valid_declared,
            "durationSec": round(total_dur, 4),
            "rmsDbfs": round(total_rms, 3),
            "samplePeakDbfs": round(total_peak, 3),
            "truePeakDbtp": round(total_tp, 3),
            "oversample": oversample,
            "inMemoryConsistent": in_memory_consistent,
            "silentWindows": silent_window_reports,
            "pass": ok,
        })

    print(f"GATE3_AUDIO_PASS={1 if ok else 0}")
    return ok


def run_self_test() -> int:
    """内置端到端正负全链路测试：覆盖真峰值、多声道/浮点/截断WAV、相关循环、立体声摆位、局部偏移一致性与分轨导出。"""
    dur_sec = 4.0
    n = int(dur_sec * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE

    with tempfile.TemporaryDirectory() as td:
        # 1. 测试一源多用 SRT 解析为 voice_windows（含超限分秒防御）
        srt_path = os.path.join(td, "sample.srt")
        with open(srt_path, "w", encoding="utf-8", newline="\n") as sf:
            sf.write(
                "1\n00:00:00,500 --> 00:00:01,100\n第一句旁白\nFirst line\n\n"
                "2\n00:00:01,350 --> 00:00:01,850\n紧接第二句\n\n"
                "3\n00:99:99,000 --> 00:99:99,500\n非法分秒应忽略\n"
            )
        voice_wins = load_voice_windows_from_srt(srt_path, merge_gap_sec=0.6)
        if len(voice_wins) != 1:
            print(f"[FAIL] Expected 1 merged voice window from SRT, got {voice_wins}", file=sys.stderr)
            return 1

        # 2. 测试 48kHz 母带混音 + 13ms 微响首样本保真 + 静默窗 + 真峰值软限幅 + wav_path 原头核验
        short_amb = np.sin(2.0 * math.pi * 110.0 * t[: int(1.2 * SAMPLE_RATE)]) * 0.05
        amb_clip = np.stack([short_amb, short_amb * 0.96], axis=1)
        amb_bus = loop_with_crossfade(amb_clip, n, xfade_sec=0.25)

        pad = (np.sin(2.0 * math.pi * 220.0 * t) + 0.5 * np.sin(2.0 * math.pi * 1200.0 * t)) * 0.14
        music_bus = apply_voice_ducking(np.stack([pad, pad], axis=1), voice_windows=voice_wins)

        foley_bus = np.zeros((n, 2), dtype=np.float64)
        impulse = np.zeros((256, 2), dtype=np.float64)
        impulse[0, :] = 0.75
        place_clip(foley_bus, impulse, start_sec=0.85, gain_db=0.0, pan=0.0)
        impulse_preserved = float(foley_bus[int(round(0.85 * SAMPLE_RATE)), 0]) > 0.70

        silent = [(2.2, 3.0)]
        master = master_soft_limit(apply_silent_windows(amb_bus + music_bus + foley_bus, silent_windows=silent, fade_sec=0.15))

        out_wav = os.path.join(td, "selftest_master.wav")
        gate3_report = os.path.join(td, "gate3_report.json")
        write_wav_16bit(out_wav, master)
        reloaded = load_wav_stereo(out_wav)
        g3_ok = run_gate3_audit(
            reloaded,
            wav_path=out_wav,
            silent_windows=silent,
            scene_markers=[("Intro", 0.0, 2.0), ("Silence", 2.2, 3.0)],
            min_duration_sec=3.9,
            report_path=gate3_report,
        )
        with open(gate3_report, "r", encoding="utf-8") as rf:
            rep_data = json.load(rf)
        nested_report = os.path.join(td, "sub", "nested_report.json")
        nested_ok = run_gate3_audit(
            reloaded,
            wav_path=out_wav,
            silent_windows=silent,
            scene_markers=[("Intro", 0.0, 2.0), ("Silence", 2.2, 3.0)],
            min_duration_sec=3.9,
            report_path=nested_report,
        )
        with open(nested_report, "r", encoding="utf-8") as rf:
            nested_rep_data = json.load(rf)
        report_wav_sanitized = (
            rep_data.get("wavPath") == "selftest_master.wav"
            and nested_rep_data.get("wavPath") == "selftest_master.wav"
            and not os.path.isabs(str(rep_data.get("wavPath", "")))
            and not os.path.isabs(str(nested_rep_data.get("wavPath", "")))
        )
        report_ok = (
            bool(rep_data.get("pass"))
            and nested_ok
            and len(str(rep_data.get("wavSha256", ""))) == 64
            and rep_data.get("inMemoryConsistent") is True
            and report_wav_sanitized
        )

        # 3. 验证单位增益 + 采样间真峰值过冲抑制 + 严防“磁盘超峰 WAV + 安静内存数组”混传绕过
        mix_probe = np.array([[0.10, -0.10], [1.35, -1.35]], dtype=np.float64)
        limited_probe = master_soft_limit(mix_probe, ceiling_db=-1.0)
        ceiling_lin = db_to_lin(-1.0)
        limiter_ok = (
            abs(limited_probe[0, 0] - 0.10) < 1e-12
            and abs(limited_probe[0, 1] + 0.10) < 1e-12
            and float(np.max(np.abs(limited_probe))) <= ceiling_lin + 1e-9
        )
        k = np.arange(4096, dtype=np.float64)
        hot_sig = np.sin(math.pi * 0.5 * (k - 0.5)) * 1.199
        hot_stereo = np.stack([hot_sig, hot_sig], axis=1)
        tp_hot_db = lin_to_db(estimate_true_peak_linear(hot_stereo, oversample=8))
        gate3_blocks_hot_tp = not run_gate3_audit(hot_stereo, sr=SAMPLE_RATE, max_peak_db=-1.0)
        hot_tp_wav = os.path.join(td, "hot_tp.wav")
        write_wav_16bit(hot_tp_wav, hot_stereo)
        quiet_decoy = np.ones_like(hot_stereo) * 0.05
        split_brain_blocked = not run_gate3_audit(stereo=quiet_decoy, wav_path=hot_tp_wav, sr=SAMPLE_RATE, max_peak_db=-1.0)
        print(f"GATE3_SPLIT_BRAIN_BLOCKED={1 if split_brain_blocked else 0}")
        limited_hot = master_soft_limit(hot_stereo, ceiling_db=-1.0)
        tp_limited_db = lin_to_db(estimate_true_peak_linear(limited_hot, oversample=8))
        true_peak_ok = tp_hot_db > 0.5 and gate3_blocks_hot_tp and split_brain_blocked and tp_limited_db <= -0.95
        print(f"LIMITER_UNITY_GAIN_PASS={1 if (limiter_ok and true_peak_ok) else 0} (tp_raw={tp_hot_db:.2f}dBTP, tp_lim={tp_limited_db:.2f}dBTP)")

        # 4. 负向测试：8kHz 单声道 WAV、1ms 音频 + 4s 场景标记、截断 WAV 均必须失败/抛异常
        low_wav = os.path.join(td, "bad_8khz_mono.wav")
        with wave.open(low_wav, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(8000)
            wf.writeframes((np.ones(800, dtype=np.int16) * 2000).tobytes())
        neg_8k_blocked = not run_gate3_audit(wav_path=low_wav, expected_sr=48000, expected_channels=2)
        neg_1ms_blocked = not run_gate3_audit(np.zeros((48, 2), dtype=np.float64), sr=SAMPLE_RATE, scene_markers=[("S", 0.0, 4.0)])

        trunc_wav = os.path.join(td, "truncated.wav")
        with open(low_wav, "rb") as rf:
            full_bytes = rf.read()
        with open(trunc_wav, "wb") as wf:
            wf.write(full_bytes[: len(full_bytes) - 100])
        trunc_rejected = False
        try:
            load_wav_stereo(trunc_wav)
        except ValueError:
            trunc_rejected = True

        # 5. 验证 IEEE Float 32-bit + 6ch 5.1 中置声道保留下混
        surround_wav = os.path.join(td, "surround_51_float.wav")
        frames_51 = np.zeros((256, 6), dtype="<f4")
        frames_51[:, 2] = 0.5  # Center channel dialogue
        raw_pcm = frames_51.tobytes()
        fmt_chunk = struct.pack("<HHIIHH", 0x0003, 6, 48000, 48000 * 6 * 4, 6 * 4, 32)
        riff_body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt_chunk)) + fmt_chunk + b"data" + struct.pack("<I", len(raw_pcm)) + raw_pcm
        with open(surround_wav, "wb") as sf_out:
            sf_out.write(b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body)
        mix_51 = load_wav_stereo(surround_wav)
        surround_ok = abs(float(mix_51[10, 0]) - 0.5 * 0.70710678) < 1e-4

        # 6. 验证相关性循环无过冲 + 右声道素材极左摆位不丢声道 + timeline_offset_sec 精确一致
        period = 480  # 100 Hz integer cycles -> strictly correlated loop
        corr_clip = np.stack([np.sin(2 * math.pi * 100.0 * t[:period]) * 0.80] * 2, axis=1)
        corr_loop = loop_with_crossfade(corr_clip, 4800, xfade_sec=0.005)
        corr_loop_ok = float(np.max(np.abs(corr_loop))) <= 0.805

        right_only = np.zeros((480, 2), dtype=np.float64)
        right_only[:, 1] = 0.6
        pan_bus = np.zeros((960, 2), dtype=np.float64)
        place_clip(pan_bus, right_only, start_sec=0.0, pan=-1.0, fade_in_sec=0.0, fade_out_sec=0.0)
        pan_ok = float(np.max(np.abs(pan_bus[:, 0]))) > 0.35

        full_imp = apply_impact_ducking(np.ones((n, 2), dtype=np.float64), [1.0], sr=SAMPLE_RATE)
        s_off = int(0.98 * SAMPLE_RATE)
        slice_imp = apply_impact_ducking(np.ones((SAMPLE_RATE, 2), dtype=np.float64), [1.0], sr=SAMPLE_RATE, timeline_offset_sec=0.98)
        offset_ok = float(np.max(np.abs(full_imp[s_off : s_off + SAMPLE_RATE] - slice_imp))) < 1e-9

        # 7. 验证 120 BPM 双声道功率与首末帧鼓点提取 + 可编辑分轨导出
        beat_bus = np.zeros((n, 2), dtype=np.float64)
        for bt in [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5]:
            s0 = int(bt * SAMPLE_RATE)
            k_len = int(0.14 * SAMPLE_RATE)
            kt = np.arange(k_len, dtype=np.float64) / SAMPLE_RATE
            kick = np.sin(2.0 * math.pi * (95.0 * np.exp(-kt * 9.0) + 48.0) * kt) * np.exp(-kt * 24.0) * 0.85
            beat_bus[s0 : s0 + k_len, 0] += kick
            beat_bus[s0 : s0 + k_len, 1] -= kick  # 故意反相检验双声道功率不丢失
        beats_info = extract_audio_beats(beat_bus, fps=30)
        beats_23976 = extract_audio_beats(beat_bus, fps=23.976)
        beats_2997 = extract_audio_beats(beat_bus, fps=29.97)
        beat_wav = os.path.join(td, "beat_probe.wav")
        beat_json = os.path.join(td, "beats_23976.json")
        write_wav_16bit(beat_wav, beat_bus)
        cli_beats_ok = False
        cli_bad_fps_rejected = False
        try:
            r_ok = subprocess.run(
                [sys.executable, os.path.abspath(__file__), "--extract-beats", beat_wav, "--out", beat_json, "--fps", "23.976"],
                capture_output=True,
                text=True,
                check=False,
            )
            if r_ok.returncode == 0 and os.path.isfile(beat_json):
                with open(beat_json, "r", encoding="utf-8") as bf:
                    bj = json.load(bf)
                cli_beats_ok = abs(float(bj.get("fps", 0)) - 23.976) < 1e-6 and int(bj.get("totalFrames", 0)) == 96
            r_bad = subprocess.run(
                [sys.executable, os.path.abspath(__file__), "--extract-beats", beat_wav, "--out", beat_json, "--fps", "0"],
                capture_output=True,
                text=True,
                check=False,
            )
            cli_bad_fps_rejected = r_bad.returncode != 0
        except Exception:
            cli_beats_ok = False
            cli_bad_fps_rejected = False
        decimal_fps_ok = (
            abs(float(beats_23976["fps"]) - 23.976) < 1e-6  # type: ignore[arg-type]
            and int(beats_23976["totalFrames"]) == 96  # type: ignore[arg-type]
            and abs(float(beats_2997["fps"]) - 29.97) < 1e-6  # type: ignore[arg-type]
            and int(beats_2997["totalFrames"]) == 120  # type: ignore[arg-type]
            and len(beats_23976["beatsSec"]) >= 6  # type: ignore[arg-type]
            and cli_beats_ok
            and cli_bad_fps_rejected
        )
        beat_ok = (
            len(beats_info["beatsSec"]) >= 6
            and 105.0 <= float(beats_info["bpmEstimate"]) <= 135.0
            and decimal_fps_ok
        )
        print(f"BEAT_EXTRACT_PASS={1 if beat_ok else 0} (detected={len(beats_info['beatsSec'])}, bpm={beats_info['bpmEstimate']}, backend={beats_info['filterBackend']}, fps23976Frames={beats_23976['totalFrames']})")

        # 8. 验证爆发物理拟音瞬态闪避与分轨导出
        expected_min = db_to_lin(-12.0)
        before_att = float(full_imp[int(0.50 * SAMPLE_RATE), 0])
        mid_hold = float(full_imp[int(1.05 * SAMPLE_RATE), 0])
        after_rel = float(full_imp[int(2.50 * SAMPLE_RATE), 0])
        impact_duck_ok = abs(before_att - 1.0) < 1e-9 and abs(mid_hold - expected_min) < 1e-9 and abs(after_rel - 1.0) < 1e-9
        print(f"IMPACT_DUCK_PASS={1 if impact_duck_ok else 0} (before={before_att:.4f}, hold={mid_hold:.4f}, after={after_rel:.4f})")

        stems_dir = os.path.join(td, "stems_out")
        manifest = export_audio_stems(
            stems_dir,
            {"ambience": amb_bus, "music": music_bus, "foley": foley_bus},
            silent_windows=silent,
        )
        _, _, bus_recon_diff = reconstruct_master_from_stems(stems_dir)

        # 验证两路同相 0.785 高电平信号（直加峰值 1.57 vs 母带 ~0.88）导出的磁盘分轨叠加与 master_mix.wav 严格一致
        parity_dir = os.path.join(td, "stems_parity")
        p_t = np.arange(4800, dtype=np.float64) / SAMPLE_RATE
        in_phase = np.stack([np.sin(2.0 * math.pi * 220.0 * p_t) * 0.785] * 2, axis=1)
        parity_manifest = export_audio_stems(
            parity_dir,
            {"stem_a": in_phase, "stem_b": in_phase.copy()},
            ceiling_db=-1.0,
        )
        _, _, parity_diff = reconstruct_master_from_stems(parity_dir)
        stems_parity_ok = (
            bus_recon_diff <= 1e-3
            and parity_diff <= 1e-3
            and float(parity_manifest.get("maxDirectSumDiff", 1.0)) <= 1e-3  # type: ignore[arg-type]
            and bool(parity_manifest.get("parityPass"))
        )
        print(f"STEMS_REMIX_PARITY_OK={1 if stems_parity_ok else 0} (inPhaseDiff={parity_diff:.6f}, busDiff={bus_recon_diff:.6f})")

        # 验证 Unicode 分轨名保留、非法字符重名去重、旧分轨清理与缺失 master_mix.wav 阻断
        unicode_dir = os.path.join(td, "stems_unicode")
        u_manifest = export_audio_stems(
            unicode_dir,
            {
                "对白": amb_bus[:4800],
                "音乐": music_bus[:4800],
                "对白/主": foley_bus[:4800],
                "对白:主": in_phase * 0.25,
            },
            ceiling_db=-1.0,
        )
        _, _, u_recon_diff = reconstruct_master_from_stems(unicode_dir)
        u_files = set(os.listdir(unicode_dir))
        unicode_ok = (
            "对白.wav" in u_files
            and "音乐.wav" in u_files
            and "对白_主.wav" in u_files
            and "对白_主_1.wav" in u_files
            and u_recon_diff <= 1e-3
            and len(u_manifest["stems"]) == 4  # type: ignore[arg-type]
        )
        # 二次导出仅保留新分轨，验证旧 manifest 中的过期分轨已清理
        export_audio_stems(unicode_dir, {"旁白": amb_bus[:4800], "音乐": music_bus[:4800]}, ceiling_db=-1.0)
        u_files_after = set(os.listdir(unicode_dir))
        stale_cleaned_ok = (
            "旁白.wav" in u_files_after
            and "音乐.wav" in u_files_after
            and "master_mix.wav" in u_files_after
            and "对白.wav" not in u_files_after
            and "对白_主.wav" not in u_files_after
            and "对白_主_1.wav" not in u_files_after
        )
        # 删除 master_mix.wav 后 reconstruct_master_from_stems 必须抛 FileNotFoundError
        os.remove(os.path.join(unicode_dir, "master_mix.wav"))
        missing_master_blocked = False
        try:
            reconstruct_master_from_stems(unicode_dir)
        except FileNotFoundError:
            missing_master_blocked = True

        stems_ok = (
            os.path.exists(os.path.join(stems_dir, "ambience.wav"))
            and os.path.exists(os.path.join(stems_dir, "music.wav"))
            and os.path.exists(os.path.join(stems_dir, "foley.wav"))
            and os.path.exists(os.path.join(stems_dir, "master_mix.wav"))
            and float(manifest["master"]["truePeakDbtp"]) <= -0.95  # type: ignore[index]
            and stems_parity_ok
            and unicode_ok
            and stale_cleaned_ok
            and missing_master_blocked
        )

        # 9. 验证 v3.26.0 原曲保真电影强化 DSP 套件（大厅声场、亚低音重击、频段定点陷波与远山回声）
        thump = make_sub_impact_thump(duration_sec=0.5, start_hz=66.0, end_hz=32.0, amp=0.35, sr=SAMPLE_RATE)
        thump_ok = abs(float(np.max(np.abs(thump))) - 0.35) < 0.05

        t_p = np.arange(SAMPLE_RATE, dtype=np.float64) / SAMPLE_RATE
        env_p = 0.5 + 0.5 * np.sin(2.0 * math.pi * 2.5 * t_p)
        mono_probe = (
            np.sin(2.0 * math.pi * 100.0 * t_p) * 0.14
            + (np.sin(2.0 * math.pi * 392.0 * t_p) + 0.7 * np.sin(2.0 * math.pi * 659.0 * t_p) + 0.5 * np.sin(2.0 * math.pi * 987.0 * t_p)) * env_p * 0.20
        )
        narrow_in = np.stack([mono_probe, mono_probe], axis=1)
        enh_out = enhance_bgm_stem_cinema(narrow_in, sr=SAMPLE_RATE, hall_wet=0.24, stereo_width=1.40)
        mid_e = 0.5 * (enh_out[:, 0] + enh_out[:, 1])
        side_e = 0.5 * (enh_out[:, 0] - enh_out[:, 1])
        enh_width = float(np.sqrt(np.mean(side_e ** 2) + 1e-12) / np.sqrt(np.mean(mid_e ** 2) + 1e-12))
        lo_in = float(np.sqrt(np.mean(_stereo_band_filter(narrow_in, SAMPLE_RATE, 40.0, 150.0) ** 2)))
        lo_out = float(np.sqrt(np.mean(_stereo_band_filter(enh_out, SAMPLE_RATE, 40.0, 150.0) ** 2)))
        enh_ok = np.all(np.isfinite(enh_out)) and enh_width > 0.015 and (lo_out > lo_in * 1.20)

        t_notch = np.arange(SAMPLE_RATE * 2, dtype=np.float64) / SAMPLE_RATE
        sig_dual = np.sin(2.0 * math.pi * 240.0 * t_notch) * 0.25 + np.sin(2.0 * math.pi * 2400.0 * t_notch) * 0.25
        dual_st = np.stack([sig_dual, sig_dual], axis=1)
        tamed = tame_spectral_band_windows(
            dual_st,
            windows_db=[(0.8, 1.8, -18.0)],
            band_hz=(1500.0, 3600.0),
            sr=SAMPLE_RATE,
            fade_sec=0.06,
            echo_source_window=(0.1, 0.5),
        )
        hi_before = float(np.sqrt(np.mean(_stereo_band_filter(dual_st[int(1.0 * SAMPLE_RATE) : int(1.6 * SAMPLE_RATE)], SAMPLE_RATE, 1500.0, 3600.0) ** 2)))
        hi_after = float(np.sqrt(np.mean(_stereo_band_filter(tamed[int(1.0 * SAMPLE_RATE) : int(1.6 * SAMPLE_RATE)], SAMPLE_RATE, 1500.0, 3600.0) ** 2)))
        lo_before = float(np.sqrt(np.mean(_stereo_band_filter(dual_st[int(1.0 * SAMPLE_RATE) : int(1.6 * SAMPLE_RATE)], SAMPLE_RATE, 120.0, 420.0) ** 2)))
        lo_after = float(np.sqrt(np.mean(_stereo_band_filter(tamed[int(1.0 * SAMPLE_RATE) : int(1.6 * SAMPLE_RATE)], SAMPLE_RATE, 120.0, 420.0) ** 2)))
        notch_ok = (hi_after < hi_before * 0.28) and (abs(lin_to_db(lo_after / max(lo_before, 1e-12))) < 1.2)
        cinema_dsp_ok = thump_ok and enh_ok and notch_ok
        print(f"CINEMA_ENHANCE_DSP_PASS={1 if cinema_dsp_ok else 0} (width={enh_width:.3f}, hiCutDb={lin_to_db(hi_after / max(hi_before, 1e-12)):.1f})")

        # 10. 验证 v3.27.0 抗抽吸与实录底噪净化（短停顿去泵 + 裸露留白切低频闷轰 + 中后段隐藏撞击扫描）
        dp_dur = 14.0
        dp_n = int(dp_dur * SAMPLE_RATE)
        dp_t = np.arange(dp_n, dtype=np.float64) / SAMPLE_RATE
        dp_bed = np.sin(2.0 * math.pi * 220.0 * dp_t) * 0.032 + np.sin(2.0 * math.pi * 330.0 * dp_t) * 0.024
        dp_stereo = np.stack([dp_bed, dp_bed], axis=1)
        dp_wins = [(0.5, 3.0), (4.6, 7.0), (8.8, 11.5)]
        # 在两处短停顿 (3.0-4.6s 与 7.0-8.8s) 注入 +12 dB 模拟旧混音抽吸冒头
        pump_env = np.ones(dp_n, dtype=np.float64) + 3.0 * (
            _cosine_mask_on_grid(dp_t, 3.10, 4.50, 0.14) + _cosine_mask_on_grid(dp_t, 7.10, 8.70, 0.14)
        )
        pumped_bgm = dp_stereo * pump_env[:, None]
        raw_pumps = audit_bgm_pumping(pumped_bgm, dp_wins, sr=SAMPLE_RATE, threshold_db=5.0)
        smoothed_bgm = depump_bgm_short_gaps(pumped_bgm, dp_wins, sr=SAMPLE_RATE, bridge_gap_sec=3.2)
        after_pumps = audit_bgm_pumping(smoothed_bgm, dp_wins, sr=SAMPLE_RATE, threshold_db=4.0)
        spk_delta_max = max(
            abs(
                lin_to_db(float(np.sqrt(np.mean(smoothed_bgm[int((s + 0.2) * SAMPLE_RATE) : int((e - 0.2) * SAMPLE_RATE)] ** 2))))
                - lin_to_db(float(np.sqrt(np.mean(pumped_bgm[int((s + 0.2) * SAMPLE_RATE) : int((e - 0.2) * SAMPLE_RATE)] ** 2))))
            )
            for s, e in dp_wins
        )
        depump_ok = (len(raw_pumps) >= 2 and float(raw_pumps[0]["swingDb"]) >= 8.0 and len(after_pumps) == 0 and spk_delta_max <= 1.5)

        amb_dur = 12.0
        amb_n = int(amb_dur * SAMPLE_RATE)
        amb_rng = np.random.default_rng(19341128)
        amb_t = np.arange(amb_n, dtype=np.float64) / SAMPLE_RATE
        # 注入严重 60Hz 机舱式低频轰鸣 (>80% 能量集中在 20-120Hz) + t=3.0s 突发碰麦重击
        amb_sig = np.stack([
            amb_rng.standard_normal(amb_n) * 0.060 + np.sin(2.0 * math.pi * 60.0 * amb_t) * 0.18,
            amb_rng.standard_normal(amb_n) * 0.060 + np.sin(2.0 * math.pi * 60.0 * amb_t) * 0.18,
        ], axis=1)
        th_0, th_1 = int(2.95 * SAMPLE_RATE), int(3.18 * SAMPLE_RATE)
        amb_sig[th_0:th_1, :] += 0.85 * np.sin(2.0 * math.pi * 140.0 * amb_t[th_0:th_1])[:, None]
        amb_scan = scan_ambient_anomalies(amb_sig, sr=SAMPLE_RATE, window_sec=2.0, need_sec=4.0, skip_edge_sec=1.0)
        amb_scan_loose = scan_ambient_anomalies(
            amb_sig,
            sr=SAMPLE_RATE,
            window_sec=2.0,
            need_sec=4.0,
            skip_edge_sec=1.0,
            peak_spike_db=40.0,
            high_band_max_ratio=0.99,
        )
        best_s0 = int(float(amb_scan["bestStartSec"]) * SAMPLE_RATE)
        best_seg = amb_sig[best_s0 : best_s0 + int(4.0 * SAMPLE_RATE)]
        shaped_amb = shape_real_ambient_bed(best_seg, sr=SAMPLE_RATE, hp_hz=180.0, lp_hz=3800.0, target_rms_db=-39.5)
        sp_amb = np.abs(np.fft.rfft(shaped_amb[:, 0])) ** 2
        fr_amb = np.fft.rfftfreq(len(shaped_amb), 1.0 / SAMPLE_RATE)
        rumble_pct = float(np.sum(sp_amb[(fr_amb >= 20.0) & (fr_amb < 120.0)]) / (np.sum(sp_amb) + 1e-12)) * 100.0
        shaped_rms_db = lin_to_db(float(np.sqrt(np.mean(shaped_amb ** 2))))
        ambient_ok = (
            any(2.0 <= float(b["startSec"]) < 4.0 for b in amb_scan["flaggedBins"])  # type: ignore[index]
            and len(amb_scan_loose["flaggedBins"]) == 0
            and float(amb_scan["bestStartSec"]) >= 4.0
            and rumble_pct < 3.0
            and -40.5 <= shaped_rms_db <= -38.5
        )
        depump_ambient_ok = depump_ok and ambient_ok
        print(
            f"AUDIO_DEPUMP_AND_AMBIENT_PASS={1 if depump_ambient_ok else 0} "
            f"(rawPumps={len(raw_pumps)}, afterPumps={len(after_pumps)}, spkDelta={spk_delta_max:.2f}dB, "
            f"bestStart={amb_scan['bestStartSec']}s, rumblePct={rumble_pct:.2f}%, shapedRms={shaped_rms_db:.2f}dBFS)"
        )

        # 11. 验证 v3.28.0 裸露静默防松风沙沙声与低音独奏器乐去弓毛嘶声审计与净化
        hr_dur = 4.0
        hr_n = int(hr_dur * SAMPLE_RATE)
        hr_rng = np.random.default_rng(20261206)
        rustle_raw = np.stack([hr_rng.standard_normal(hr_n), hr_rng.standard_normal(hr_n)], axis=1)
        rustle_bed = _stereo_band_filter(rustle_raw, SAMPLE_RATE, lo_hz=800.0, hi_hz=3800.0, order=3)
        rustle_rms = math.sqrt(float(np.mean(rustle_bed ** 2)) + 1e-12)
        rustle_bed = rustle_bed * (db_to_lin(-39.5) / max(rustle_rms, 1e-12))
        audit_rustle_bad = audit_hiss_and_rustle(rustle_bed, sr=SAMPLE_RATE, silent_windows=[(0.5, 3.5)])
        pure_zero = np.zeros((hr_n, 2), dtype=np.float64)
        audit_zero_ok = audit_hiss_and_rustle(pure_zero, sr=SAMPLE_RATE, silent_windows=[(0.5, 3.5)])

        hr_t = np.arange(hr_n, dtype=np.float64) / SAMPLE_RATE
        cello_core = (
            np.sin(2.0 * math.pi * 146.83 * hr_t) * 0.022
            + np.sin(2.0 * math.pi * 293.66 * hr_t) * 0.011
            + np.sin(2.0 * math.pi * 440.00 * hr_t) * 0.006
            + np.sin(2.0 * math.pi * 587.33 * hr_t) * 0.003
        )
        bow_hiss_raw = np.stack([hr_rng.standard_normal(hr_n), hr_rng.standard_normal(hr_n)], axis=1)
        bow_hiss = _stereo_band_filter(bow_hiss_raw, SAMPLE_RATE, lo_hz=2500.0, hi_hz=8000.0, order=2)
        bow_hiss = bow_hiss * (db_to_lin(-44.0) / max(math.sqrt(float(np.mean(bow_hiss ** 2)) + 1e-12), 1e-12))
        raw_solo = np.stack([cello_core, cello_core], axis=1) + bow_hiss
        audit_solo_bad = audit_hiss_and_rustle(raw_solo, sr=SAMPLE_RATE, solo_windows=[(0.4, 3.6)])
        clean_solo = shape_clean_solo_bed(
            raw_solo,
            sr=SAMPLE_RATE,
            hp_hz=48.0,
            lp_hz=2100.0,
            lp_order=4,
            target_rms_db=-31.2,
            ref_window_sec=(0.5, 3.5),
        )
        audit_solo_ok = audit_hiss_and_rustle(clean_solo, sr=SAMPLE_RATE, solo_windows=[(0.4, 3.6)])
        solo_rep = audit_solo_ok["soloReports"][0]  # type: ignore[index]
        clean_solo_rms = lin_to_db(float(np.sqrt(np.mean(clean_solo[int(0.5 * SAMPLE_RATE) : int(3.5 * SAMPLE_RATE)] ** 2))))
        hiss_solo_ok = (
            (not bool(audit_rustle_bad["passed"]))
            and ("EXPOSED_RUSTLE_HISS" in audit_rustle_bad["issues"])  # type: ignore[operator]
            and bool(audit_zero_ok["passed"])
            and (not bool(audit_solo_bad["passed"]))
            and ("BOW_AIR_HISS" in audit_solo_bad["issues"])  # type: ignore[operator]
            and bool(audit_solo_ok["passed"])
            and float(solo_rep["bowHissDb"]) < -58.0  # type: ignore[arg-type]
            and float(solo_rep["ultraHissDb"]) < -75.0  # type: ignore[arg-type]
            and -32.0 <= clean_solo_rms <= -30.4
        )
        print(
            f"AUDIO_HISS_AND_SOLO_CLEAN_PASS={1 if hiss_solo_ok else 0} "
            f"(rustleFlag={audit_rustle_bad['issues']}, bowBefore={audit_solo_bad['soloReports'][0]['bowHissDb']}dB, "  # type: ignore[index]
            f"bowAfter={solo_rep['bowHissDb']}dB, ultraAfter={solo_rep['ultraHissDb']}dB, soloRms={clean_solo_rms:.2f}dBFS)"
        )

        # 12. 验证 v3.28.1 边界回归：静音参考窗防爆音、尾部嘶声覆盖、越界/部分越界拦截、NaN拦截、尾段与反相环境声扫描
        solo_sil_in = np.concatenate([
            np.zeros((2 * SAMPLE_RATE, 2), dtype=np.float64),
            np.stack([np.sin(2.0 * math.pi * 220.0 * np.arange(SAMPLE_RATE) / SAMPLE_RATE) * 0.1] * 2, axis=1),
        ], axis=0)
        solo_sil_safe = shape_clean_solo_bed(solo_sil_in, sr=SAMPLE_RATE, ref_window_sec=(0.0, 1.0))
        solo_zero_only = shape_clean_solo_bed(np.zeros((SAMPLE_RATE, 2), dtype=np.float64), sr=SAMPLE_RATE)
        amb_zero_only = shape_real_ambient_bed(np.zeros((SAMPLE_RATE, 2), dtype=np.float64), sr=SAMPLE_RATE)
        norm_silence_safe_ok = (
            float(np.max(np.abs(solo_sil_safe))) < 0.2
            and float(np.max(np.abs(solo_zero_only))) == 0.0
            and float(np.max(np.abs(amb_zero_only))) == 0.0
        )

        tail_hiss = np.zeros((SAMPLE_RATE, 2), dtype=np.float64)
        h_pulse = np.sin(2.0 * math.pi * 3000.0 * np.arange(480) / SAMPLE_RATE) * 0.1 * np.hanning(480)
        tail_hiss[47400:47880] = np.stack([h_pulse, h_pulse], axis=1)
        mid_hiss = np.zeros((SAMPLE_RATE, 2), dtype=np.float64)
        mid_hiss[24000:24480] = np.stack([h_pulse, h_pulse], axis=1)
        tail_rep = audit_hiss_and_rustle(tail_hiss, sr=SAMPLE_RATE, solo_windows=[(0.0, 1.0)])
        mid_rep = audit_hiss_and_rustle(mid_hiss, sr=SAMPLE_RATE, solo_windows=[(0.0, 1.0)])
        tail_bow_db = float(tail_rep["soloReports"][0]["bowHissDb"])  # type: ignore[index]
        mid_bow_db = float(mid_rep["soloReports"][0]["bowHissDb"])  # type: ignore[index]
        tail_hiss_ok = (
            (not bool(tail_rep["passed"]))
            and ("BOW_AIR_HISS" in tail_rep["issues"])  # type: ignore[operator]
            and abs(tail_bow_db - mid_bow_db) < 1.0
        )

        oob_rep = audit_hiss_and_rustle(np.zeros((SAMPLE_RATE, 2)), sr=SAMPLE_RATE, silent_windows=[(1.0, 2.0)], solo_windows=[(2.0, 3.0)])
        part_rep = audit_hiss_and_rustle(np.zeros((SAMPLE_RATE, 2)), sr=SAMPLE_RATE, solo_windows=[(0.9, 3.0)])
        nan_sig = np.stack([np.sin(2.0 * math.pi * 3000.0 * np.arange(SAMPLE_RATE) / SAMPLE_RATE) * 0.05] * 2, axis=1)
        nan_sig[13000, 1] = float("nan")
        nan_rep = audit_hiss_and_rustle(nan_sig, sr=SAMPLE_RATE, silent_windows=[(0.0, 1.0)], solo_windows=[(0.0, 1.0)])
        nan_json_ok = bool(json.dumps({"oob": oob_rep, "part": part_rep, "nan": nan_rep}, allow_nan=False))
        oob_nan_ok = (
            (not bool(oob_rep["passed"]))
            and ("WINDOW_OUT_OF_RANGE" in oob_rep["issues"])  # type: ignore[operator]
            and (not bool(part_rep["passed"]))
            and ("WINDOW_PARTIALLY_OUT_OF_RANGE" in part_rep["issues"])  # type: ignore[operator]
            and part_rep["soloReports"][0]["coveredEndSec"] == 1.0  # type: ignore[index]
            and (not bool(nan_rep["passed"]))
            and ("NON_FINITE_SAMPLES" in nan_rep["issues"])  # type: ignore[operator]
            and nan_json_ok
        )

        tail_amb_t = np.arange(int(4.5 * SAMPLE_RATE), dtype=np.float64) / SAMPLE_RATE
        tail_amb = np.stack([np.sin(2.0 * math.pi * 300.0 * tail_amb_t) * 0.02] * 2, axis=1)
        tail_amb[4 * SAMPLE_RATE : 4 * SAMPLE_RATE + 24000] += np.stack([np.sin(2.0 * math.pi * 3000.0 * np.arange(24000) / SAMPLE_RATE) * 0.2] * 2, axis=1)
        tail_amb_scan = scan_ambient_anomalies(tail_amb, sr=SAMPLE_RATE, need_sec=2.0, skip_edge_sec=0.0)
        short_amb = np.stack([np.sin(2.0 * math.pi * 3000.0 * np.arange(int(1.2 * SAMPLE_RATE)) / SAMPLE_RATE) * 0.1] * 2, axis=1)
        short_amb_scan = scan_ambient_anomalies(short_amb, sr=SAMPLE_RATE, window_sec=2.0, need_sec=2.0, skip_edge_sec=0.0)
        inv_sig = np.sin(2.0 * math.pi * 3000.0 * np.arange(2 * SAMPLE_RATE) / SAMPLE_RATE) * 0.1
        inv_stereo = np.stack([inv_sig, -inv_sig], axis=1)
        inv_scan = scan_ambient_anomalies(inv_stereo, sr=SAMPLE_RATE, window_sec=2.0, need_sec=2.0, skip_edge_sec=0.0)
        amb_edge_ok = (
            any(float(b["startSec"]) == 4.0 and float(b["endSec"]) == 4.5 for b in tail_amb_scan["flaggedBins"])  # type: ignore[index]
            and float(tail_amb_scan["bestStartSec"]) <= 2.5
            and len(short_amb_scan["flaggedBins"]) == 1  # type: ignore[arg-type]
            and len(inv_scan["flaggedBins"]) == 1  # type: ignore[arg-type]
            and float(inv_scan["flaggedBins"][0]["highBandPct"]) >= 99.0  # type: ignore[index]
        )
        # 12–14 (#11/#12/#13 audio regressions): 55Hz chunk-edge true peak accuracy, failed re-audit report overwrite, and 4ch dwChannelMask=0x107 downmix
        dur_55 = 6.0
        n_55 = int(dur_55 * SAMPLE_RATE)
        t_55 = np.arange(n_55, dtype=np.float64) / SAMPLE_RATE
        base_55 = np.sin(2.0 * math.pi * 55.0 * t_55 + 1.2)
        env_55 = np.ones(n_55, dtype=np.float64)
        fade_len = int(0.05 * SAMPLE_RATE)
        env_55[:fade_len] = np.linspace(0.0, 1.0, fade_len)
        env_55[-fade_len:] = np.linspace(1.0, 0.0, fade_len)
        sig_55 = (base_55 * env_55) * db_to_lin(-1.3)
        stereo_55 = np.stack([sig_55, sig_55], axis=1)
        chunked_tp_db = lin_to_db(estimate_true_peak_linear(stereo_55, oversample=8))
        full_tp_db = lin_to_db(_oversample_true_peak_block(stereo_55, oversample=8))
        chunk_tp_ok = abs(chunked_tp_db - full_tp_db) < 0.02 and chunked_tp_db < -1.0

        overwrite_rep_path = os.path.join(td, "gate3_overwrite_check.json")
        good_rep_wav = os.path.join(td, "good_rep.wav")
        write_wav_16bit(good_rep_wav, stereo_55 * 0.5)
        first_ok = run_gate3_audit(None, sr=SAMPLE_RATE, report_path=overwrite_rep_path, wav_path=good_rep_wav)
        with open(overwrite_rep_path, "r", encoding="utf-8") as rf:
            rep_after_pass = json.load(rf)
        bad_trunc_wav = os.path.join(td, "bad_trunc_rep.wav")
        with open(good_rep_wav, "rb") as gf:
            good_raw = gf.read()
        with open(bad_trunc_wav, "wb") as bf:
            bf.write(good_raw[:-13])
        second_ok = run_gate3_audit(None, sr=SAMPLE_RATE, report_path=overwrite_rep_path, wav_path=bad_trunc_wav)
        with open(overwrite_rep_path, "r", encoding="utf-8") as rf:
            rep_after_fail = json.load(rf)
        fail_report_overwrite_ok = (
            first_ok
            and rep_after_pass.get("pass") is True
            and (not second_ok)
            and rep_after_fail.get("pass") is False
            and isinstance(rep_after_fail.get("error"), str)
            and len(rep_after_fail["error"]) > 0
        )

        # 4ch WAVE_FORMAT_EXTENSIBLE with dwChannelMask=0x107 (FL=0, FR=1, FC=2, BC=3): center-only 0.5 must downmix equally (~0.35355 L/R)
        ext4_wav = os.path.join(td, "ext_4ch_0x107.wav")
        n_ext4 = 4096
        ext4_frames = np.zeros((n_ext4, 4), dtype=np.float32)
        ext4_frames[:, 2] = 0.5
        ext4_pcm = np.clip(np.round(ext4_frames * 32767.0), -32768, 32767).astype("<i2").tobytes()
        guid_pcm = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
        fmt_ext4 = struct.pack("<HHIIHHHHI16s", 0xFFFE, 4, SAMPLE_RATE, SAMPLE_RATE * 8, 8, 16, 22, 16, 0x107, guid_pcm)
        data_hdr = b"data" + struct.pack("<I", len(ext4_pcm))
        fmt_hdr = b"fmt " + struct.pack("<I", len(fmt_ext4))
        riff_body = b"WAVE" + fmt_hdr + fmt_ext4 + data_hdr + ext4_pcm
        with open(ext4_wav, "wb") as wf:
            wf.write(b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body)
        ext4_stereo = load_wav_stereo(ext4_wav, target_sr=SAMPLE_RATE)
        ext4_l = float(np.mean(ext4_stereo[:, 0]))
        ext4_r = float(np.mean(ext4_stereo[:, 1]))
        ext4_mask_ok = abs(ext4_l - 0.5 * 0.70710678) < 2e-4 and abs(ext4_r - 0.5 * 0.70710678) < 2e-4

        # Non-zero edge 55Hz cosine at -1.30 dBTP (2s & 6s): SciPy & NumPy fallback must not false-reject or over-limit
        _mod_globals = globals()
        edge_cos_ok = True
        for dur_edge_s in (2.0, 6.0):
            n_ed = int(dur_edge_s * SAMPLE_RATE)
            t_ed = np.arange(n_ed, dtype=np.float64) / SAMPLE_RATE
            sig_ed = np.cos(2.0 * math.pi * 55.0 * t_ed) * db_to_lin(-1.30)
            st_ed = np.stack([sig_ed, sig_ed], axis=1)
            tp_sp_ed = lin_to_db(estimate_true_peak_linear(st_ed, oversample=8))
            saved_sp = _mod_globals["sp_signal"]
            _mod_globals["sp_signal"] = None
            try:
                tp_np_ed = lin_to_db(estimate_true_peak_linear(st_ed, oversample=8))
            finally:
                _mod_globals["sp_signal"] = saved_sp
            lim_ed = master_soft_limit(st_ed, ceiling_db=-1.0)
            lim_ed_pk = lin_to_db(float(np.max(np.abs(lim_ed))))
            unity_ed = master_soft_limit(st_ed * db_to_lin(-0.30), ceiling_db=-1.0, knee_ratio=0.95)
            unity_diff_ed = float(np.max(np.abs(unity_ed - st_ed * db_to_lin(-0.30))))
            g3_ed = run_gate3_audit(st_ed, sr=SAMPLE_RATE, max_peak_db=-1.0)
            if not (tp_sp_ed <= -1.25 and tp_np_ed <= -1.25 and lim_ed_pk > -1.75 and unity_diff_ed < 1e-12 and g3_ed):
                edge_cos_ok = False

        # Trailing ID3v1 / metadata bytes past declared RIFF size must still parse cleanly
        trailing_id3_wav = os.path.join(td, "trailing_id3.wav")
        with open(trailing_id3_wav, "wb") as tf:
            tf.write(good_raw)
            tf.write(b"TAG" + b"X" * 125)
        try:
            trail_buf = load_wav_stereo(trailing_id3_wav, target_sr=SAMPLE_RATE)
            trailing_id3_ok = len(trail_buf) == len(stereo_55)
        except Exception:
            trailing_id3_ok = False

        # Mismatched blockAlign != ch*(bits//8) must be rejected before frame reshaping
        bad_ba_wav = os.path.join(td, "bad_blockalign.wav")
        bad_ba_data = b"\x00" * 10
        bad_ba_fmt = struct.pack("<HHIIHH", 1, 2, SAMPLE_RATE, SAMPLE_RATE * 4, 10, 16)
        bad_ba_body = b"WAVEfmt " + struct.pack("<I", len(bad_ba_fmt)) + bad_ba_fmt + b"data" + struct.pack("<I", len(bad_ba_data)) + bad_ba_data
        with open(bad_ba_wav, "wb") as bf:
            bf.write(b"RIFF" + struct.pack("<I", len(bad_ba_body)) + bad_ba_body)
        bad_blockalign_rejected = False
        try:
            inspect_wav_file(bad_ba_wav)
        except ValueError:
            bad_blockalign_rejected = True

        # NaN scene marker bounds must fail cleanly and overwrite prior pass=True report
        nan_marker_rep_path = os.path.join(td, "nan_marker_rep.json")
        nan_pre_ok = run_gate3_audit(None, sr=SAMPLE_RATE, report_path=nan_marker_rep_path, wav_path=good_rep_wav)
        nan_post_ok = run_gate3_audit(
            None,
            sr=SAMPLE_RATE,
            report_path=nan_marker_rep_path,
            wav_path=good_rep_wav,
            scene_markers=[("NaNScene", float("nan"), 0.5)],
            silent_windows=[(0.0, float("inf"))],
        )
        with open(nan_marker_rep_path, "r", encoding="utf-8") as nf:
            nan_rep_after = json.load(nf)
        nan_marker_report_ok = nan_pre_ok and (not nan_post_ok) and (nan_rep_after.get("pass") is False)

        empty_lim_ok = len(master_soft_limit(np.zeros((0, 2), dtype=np.float64))) == 0
        short_solo_out = shape_clean_solo_bed(np.zeros((12, 2), dtype=np.float64), SAMPLE_RATE)
        short_solo_ok = short_solo_out.shape == (12, 2) and bool(np.all(np.isfinite(short_solo_out)))
        ov_bg = np.full((10 * SAMPLE_RATE, 2), 0.05, dtype=np.float64)
        ov_bg[int(2.5 * SAMPLE_RATE) : int(4.5 * SAMPLE_RATE)] = 0.35
        ov_events = audit_bgm_pumping(ov_bg, [(0.0, 5.0), (1.0, 2.0), (6.0, 9.0)], sr=SAMPLE_RATE, threshold_db=5.0)
        overlap_win_ok = len(ov_events) == 0

        # 0-frame WAV / stems reconstruction / low-sr DSP / in-memory NaN beats guards
        zero_wav_p = os.path.join(td, "zero_frames.wav")
        write_wav_16bit(zero_wav_p, np.zeros((0, 2), dtype=np.float64))
        zero_loaded = load_wav_stereo(zero_wav_p)
        zero_beats = extract_audio_beats(zero_loaded, sr=SAMPLE_RATE, fps=30)
        zero_stem_dir = os.path.join(td, "zero_stems")
        export_audio_stems(zero_stem_dir, {"music": np.zeros((0, 2), dtype=np.float64)})
        _, _, zero_recon_diff = reconstruct_master_from_stems(zero_stem_dir)
        low_sr_arr = np.ones((8000, 2), dtype=np.float64) * 0.1
        low_sr_duck = apply_voice_ducking(low_sr_arr, [(0.1, 0.8)], sr=6000)
        low_sr_imp = synth_dry_micro_impact(sr=1600, hp_hz=900.0)
        nan_beats_arr = np.zeros((4800, 2), dtype=np.float64)
        nan_beats_arr[10, 0] = float("nan")
        nan_beats_rejected = False
        try:
            extract_audio_beats(nan_beats_arr, sr=SAMPLE_RATE, fps=30)
        except ValueError:
            nan_beats_rejected = True
        zero_low_nan_ok = (
            zero_loaded.shape == (0, 2)
            and zero_beats["totalFrames"] == 0
            and zero_recon_diff == 0.0
            and bool(np.all(np.isfinite(low_sr_duck)))
            and bool(np.all(np.isfinite(low_sr_imp)))
            and nan_beats_rejected
        )

        # High-frequency hot sine + quiet tail limiter step/continuity regression, sub-knee AM true-peak THD, 0-frame Gate 3 report overwrite, & _stereo_band_rms_per_frame empty return type
        k_hf = np.arange(8192, dtype=np.float64)
        hf_hot = np.sin(2.0 * math.pi * 11117.0 * k_hf / SAMPLE_RATE + 0.13) * 1.25
        hf_quiet = np.sin(2.0 * math.pi * 220.0 * k_hf / SAMPLE_RATE) * 0.05
        hf_combo = np.stack([np.concatenate([hf_hot, hf_quiet]), np.concatenate([hf_hot, hf_quiet])], axis=1)
        lim_combo = master_soft_limit(hf_combo, ceiling_db=-1.0)
        g_combo = compute_master_limiter_gain(hf_combo, ceiling_db=-1.0)
        tp_hf_lim = lin_to_db(estimate_true_peak_linear(lim_combo, oversample=8))
        lim_hf_seg = lim_combo[:8192, 0]
        hf_knee = db_to_lin(-1.0) * 0.75
        hf_thresh = min(hf_knee * 0.65, db_to_lin(-1.0) * 0.45) * 0.5
        in_hf_mag = np.abs(hf_hot)
        out_hf_mag = np.abs(lim_hf_seg)
        below_hf = (in_hf_mag > hf_thresh * 0.90) & (in_hf_mag <= hf_thresh)
        above_hf = (in_hf_mag > hf_thresh) & (in_hf_mag < hf_thresh * 1.10)
        step_drop_ok = (not np.any(below_hf)) or (not np.any(above_hf)) or (float(np.max(out_hf_mag[below_hf])) <= float(np.min(out_hf_mag[above_hf])) + 1e-6)
        sub_knee_mask = (np.abs(hf_hot[:8000]) <= hf_knee * 0.95)
        sub_knee_gain_flat = float(np.ptp(g_combo[:8000][sub_knee_mask])) < 1e-6
        am12_sig = (np.sin(2.0 * math.pi * 12000.0 * k_hf / SAMPLE_RATE + math.pi * 0.25) * 0.94) * (0.5 - 0.5 * np.cos(2.0 * math.pi * k_hf / 8192.0))
        am12_st = np.stack([am12_sig, am12_sig], axis=1)
        am12_lim = master_soft_limit(am12_st, ceiling_db=-1.0)
        am12_tp = lin_to_db(estimate_true_peak_linear(am12_lim, oversample=8))
        sp_am12 = np.abs(np.fft.rfft(am12_lim[:, 0] * np.hanning(len(am12_lim))))
        fr_am12 = np.fft.rfftfreq(len(am12_lim), 1.0 / SAMPLE_RATE)
        fd_am12 = np.abs(fr_am12 - 12000.0) < 200.0
        thd_am12 = float(np.sqrt(np.sum(sp_am12[~fd_am12] ** 2)) / max(float(np.sqrt(np.sum(sp_am12[fd_am12] ** 2))), 1e-12))
        quiet_tail_unity_ok = (
            float(np.max(np.abs(lim_combo[8300:, :] - hf_combo[8300:, :]))) < 1e-12
            and float(np.max(np.abs(g_combo[8300:] - 1.0))) < 1e-12
        )
        hf_limiter_smooth_ok = (tp_hf_lim <= -0.95) and step_drop_ok and sub_knee_gain_flat and (am12_tp <= -0.95) and (thd_am12 < 0.02) and quiet_tail_unity_ok

        zero_g3_rep = os.path.join(td, "zero_g3_rep.json")
        zero_g3_pre = run_gate3_audit(None, sr=SAMPLE_RATE, report_path=zero_g3_rep, wav_path=good_rep_wav)
        zero_g3_post = run_gate3_audit(np.zeros((0, 2), dtype=np.float64), sr=SAMPLE_RATE, report_path=zero_g3_rep, wav_path=zero_wav_p)
        with open(zero_g3_rep, "r", encoding="utf-8") as zf:
            zero_rep_after = json.load(zf)
        zero_g3_pair_ok = zero_g3_pre and (not zero_g3_post) and (zero_rep_after.get("pass") is False)

        empty_band_arr, empty_band_backend = _stereo_band_rms_per_frame(np.zeros((0, 2), dtype=np.float64), SAMPLE_RATE, 30.0, None, None)
        empty_band_ok = isinstance(empty_band_arr, np.ndarray) and len(empty_band_arr) == 0 and empty_band_backend == "none"

        nonfinite_win_rejected = True
        probe_bus = np.ones((4800, 2), dtype=np.float64) * 0.1
        empty_bus = np.zeros((0, 2), dtype=np.float64)
        for win_fn, bad_arg in (
            (apply_voice_ducking, [(0.01, float("inf"))]),
            (apply_voice_ducking, [(float("nan"), 0.05)]),
            (apply_impact_ducking, [float("inf")]),
            (apply_silent_windows, [(0.01, float("inf"))]),
        ):
            raised = False
            try:
                win_fn(probe_bus, bad_arg, sr=SAMPLE_RATE)
            except ValueError:
                raised = True
            if not raised:
                nonfinite_win_rejected = False
        for empty_fn, ev_arg, bus_arg, off_val in (
            (apply_voice_ducking, [], probe_bus, float("nan")),
            (apply_voice_ducking, [], probe_bus, float("inf")),
            (apply_voice_ducking, [], probe_bus, float("-inf")),
            (apply_voice_ducking, [], empty_bus, float("nan")),
            (apply_voice_ducking, [(float("nan"), 0.05)], empty_bus, 0.0),
            (apply_impact_ducking, [], probe_bus, float("nan")),
            (apply_impact_ducking, [], probe_bus, float("inf")),
            (apply_impact_ducking, [], probe_bus, float("-inf")),
            (apply_impact_ducking, [], empty_bus, float("nan")),
            (apply_impact_ducking, [float("nan")], empty_bus, 0.0),
            (apply_silent_windows, [], probe_bus, float("nan")),
            (apply_silent_windows, [], probe_bus, float("inf")),
        ):
            raised_empty = False
            try:
                empty_fn(bus_arg, ev_arg, sr=SAMPLE_RATE, timeline_offset_sec=off_val)
            except ValueError:
                raised_empty = True
            if not raised_empty:
                nonfinite_win_rejected = False

        # #05 in-memory channel checks (no NumPy broadcast masking) & #06 WAVE_FORMAT_EXTENSIBLE wValidBitsPerSample
        mem_1d = np.sin(2.0 * math.pi * 440.0 * np.arange(SAMPLE_RATE) / SAMPLE_RATE) * 0.25
        mem_1ch = mem_1d[:, None]
        mem_6ch = np.tile(mem_1ch, (1, 6))
        mem_2ch = np.tile(mem_1ch, (1, 2))
        rep_1d_p = os.path.join(td, "rep_mem_1d.json")
        rep_1ch_p = os.path.join(td, "rep_mem_1ch.json")
        rep_6ch_p = os.path.join(td, "rep_mem_6ch.json")
        rep_bcast_p = os.path.join(td, "rep_bcast.json")
        wav_2ch_1s = os.path.join(td, "wav_2ch_1s.wav")
        write_wav_16bit(wav_2ch_1s, mem_2ch, sr=SAMPLE_RATE)
        ch_mem_ok = True
        if run_gate3_audit(mem_1d, sr=SAMPLE_RATE, report_path=rep_1d_p) is not False:
            ch_mem_ok = False
        if run_gate3_audit(mem_1ch, sr=SAMPLE_RATE, report_path=rep_1ch_p) is not False:
            ch_mem_ok = False
        if run_gate3_audit(mem_6ch, sr=SAMPLE_RATE, report_path=rep_6ch_p) is not False:
            ch_mem_ok = False
        if run_gate3_audit(mem_1ch, sr=SAMPLE_RATE, wav_path=wav_2ch_1s, report_path=rep_bcast_p) is not False:
            ch_mem_ok = False
        with open(rep_1d_p, "r", encoding="utf-8") as rf1d, open(rep_1ch_p, "r", encoding="utf-8") as rf1, open(rep_6ch_p, "r", encoding="utf-8") as rf6, open(rep_bcast_p, "r", encoding="utf-8") as rfb:
            r1d = json.load(rf1d)
            r1 = json.load(rf1)
            r6 = json.load(rf6)
            rb = json.load(rfb)
        if not (
            r1d.get("channels") == 1 and r1d.get("pass") is False
            and r1.get("channels") == 1 and r1.get("pass") is False
            and r6.get("channels") == 6 and r6.get("pass") is False
            and rb.get("inMemoryConsistent") is False and rb.get("pass") is False
        ):
            ch_mem_ok = False

        def _write_extensible_pcm_wav(out_p: str, st: np.ndarray, sr_val: int, container_bits: int, valid_bits_val: int, cb_size_val: int = 22) -> None:
            ch_cnt = st.shape[1]
            pcm32 = np.clip(np.round(st * 2147483647.0), -2147483648, 2147483647).astype("<i4").tobytes()
            ext_fmt = struct.pack(
                "<HHIIHHHHI16s",
                0xFFFE,
                ch_cnt,
                sr_val,
                sr_val * ch_cnt * (container_bits // 8),
                ch_cnt * (container_bits // 8),
                container_bits,
                cb_size_val,
                valid_bits_val,
                0x3,
                b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71",
            )
            fmt_chunk = b"fmt " + struct.pack("<I", len(ext_fmt)) + ext_fmt
            data_chunk = b"data" + struct.pack("<I", len(pcm32)) + pcm32
            riff_body = b"WAVE" + fmt_chunk + data_chunk
            with open(out_p, "wb") as wf:
                wf.write(b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body)

        ext_valid16_p = os.path.join(td, "ext_valid16_in_32.wav")
        ext_valid24_p = os.path.join(td, "ext_valid24_in_32.wav")
        ext_valid0_p = os.path.join(td, "ext_valid0_in_32.wav")
        ext_bad_cb40_p = os.path.join(td, "ext_bad_cb40.wav")
        ext_bad_cb20_p = os.path.join(td, "ext_bad_cb20.wav")
        _write_extensible_pcm_wav(ext_valid16_p, mem_2ch, SAMPLE_RATE, 32, 16)
        _write_extensible_pcm_wav(ext_valid24_p, mem_2ch, SAMPLE_RATE, 32, 24)
        _write_extensible_pcm_wav(ext_valid0_p, mem_2ch, SAMPLE_RATE, 32, 0)
        _write_extensible_pcm_wav(ext_bad_cb40_p, mem_2ch, SAMPLE_RATE, 32, 24, cb_size_val=40)
        _write_extensible_pcm_wav(ext_bad_cb20_p, mem_2ch, SAMPLE_RATE, 32, 24, cb_size_val=20)
        rep_v16_p = os.path.join(td, "rep_v16.json")
        rep_v24_p = os.path.join(td, "rep_v24.json")
        rep_v0_p = os.path.join(td, "rep_v0.json")
        rep_v0_allow_p = os.path.join(td, "rep_v0_allow.json")
        v16_fail = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_valid16_p, expected_bits=24, report_path=rep_v16_p) is False
        v24_pass = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_valid24_p, expected_bits=24, report_path=rep_v24_p) is True
        v0_fail = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_valid0_p, expected_bits=24, report_path=rep_v0_p) is False
        v0_allow_pass = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_valid0_p, expected_bits=24, report_path=rep_v0_allow_p, allow_unspecified_valid_bits=True) is True
        cb40_fail = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_bad_cb40_p, expected_bits=24) is False
        cb20_fail = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_bad_cb20_p, expected_bits=24) is False
        with open(rep_v16_p, "r", encoding="utf-8") as rv16, open(rep_v24_p, "r", encoding="utf-8") as rv24, open(rep_v0_p, "r", encoding="utf-8") as rv0, open(rep_v0_allow_p, "r", encoding="utf-8") as rv0a:
            jv16 = json.load(rv16)
            jv24 = json.load(rv24)
            jv0 = json.load(rv0)
            jv0a = json.load(rv0a)
        cb_early_fail_rep = os.path.join(td, "ext_cb40_early.json")
        cb_early_ok = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=ext_bad_cb40_p, expected_bits=24, report_path=cb_early_fail_rep)
        with open(cb_early_fail_rep, "r", encoding="utf-8") as ref:
            jcb = json.load(ref)
        fmt17_wav = os.path.join(td, "fmt_size17.wav")
        _pcm17 = bytes(4800 * 4)
        _fmt17 = struct.pack("<HHIIHH", 1, 2, SAMPLE_RATE, SAMPLE_RATE * 4, 4, 16) + b"\x00"
        _raw17 = b"RIFF" + struct.pack("<I", 4 + 8 + 18 + 8 + len(_pcm17)) + b"WAVEfmt " + struct.pack("<I", 17) + _fmt17 + b"\x00data" + struct.pack("<I", len(_pcm17)) + _pcm17
        with open(fmt17_wav, "wb") as f17:
            f17.write(_raw17)
        fmt17_rejected = False
        try:
            inspect_wav_file(fmt17_wav)
        except ValueError:
            fmt17_rejected = True
        os0_rejected = run_gate3_audit(mem_2ch, sr=SAMPLE_RATE, oversample=0) is False
        ext_valid_bits_ok = (
            v16_fail and v24_pass and v0_fail and v0_allow_pass and cb40_fail and cb20_fail
            and (not cb_early_ok) and jcb.get("bitsPerSample") is None and jcb.get("validBitsPerSample") is None and jcb.get("validBitsDeclared") is False
            and fmt17_rejected and os0_rejected
            and jv16.get("bitsPerSample") == 32 and jv16.get("validBitsPerSample") == 16 and jv16.get("pass") is False
            and jv24.get("bitsPerSample") == 32 and jv24.get("validBitsPerSample") == 24 and jv24.get("pass") is True
            and jv0.get("bitsPerSample") == 32 and jv0.get("validBitsPerSample") == 0 and jv0.get("validBitsDeclared") is False and jv0.get("pass") is False
            and jv0a.get("bitsPerSample") == 32 and jv0a.get("validBitsPerSample") == 0 and jv0a.get("pass") is True
        )

        # #5 & #6 regressions: mono wav + (N, 1) mem consistency, NaN hiss thresholds, and beats/ceiling bounds
        mono_1ch_wav = os.path.join(td, "mono_1ch_1s.wav")
        pcm_mono = np.round(np.clip(mem_1ch[:, 0], -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
        with wave.open(mono_1ch_wav, "wb") as mwf:
            mwf.setnchannels(1)
            mwf.setsampwidth(2)
            mwf.setframerate(SAMPLE_RATE)
            mwf.writeframes(pcm_mono)
        mono_ok_pair = (
            run_gate3_audit(mem_1ch, sr=SAMPLE_RATE, wav_path=mono_1ch_wav, expected_channels=1) is True
            and run_gate3_audit(mem_1ch * 0.2, sr=SAMPLE_RATE, wav_path=mono_1ch_wav, expected_channels=1) is False
        )
        hiss_nan_blocked = audit_hiss_and_rustle(
            np.tile(mem_1ch, (1, 2)),
            SAMPLE_RATE,
            silent_windows=[(0.0, 0.2)],
            max_silent_rms_db=float("nan"),
        ).get("passed") is False
        bad_param_raises = True
        for fn_chk in (
            lambda: extract_audio_beats(mem_2ch, sr=SAMPLE_RATE, min_beat_gap_sec=-1.0),
            lambda: extract_audio_beats(mem_2ch, sr=SAMPLE_RATE, threshold_ratio=float("nan")),
            lambda: export_audio_stems(os.path.join(td, "bad_ceil_stems"), {"music": mem_2ch}, ceiling_db=5.0),
            lambda: export_audio_stems(os.path.join(td, "bad_ceil_inf"), {"music": mem_2ch}, ceiling_db=float("inf")),
        ):
            raised = False
            try:
                fn_chk()
            except ValueError:
                raised = True
            if not raised:
                bad_param_raises = False

        # P1-03 + P2-04: 5.1 multi-channel LFE clipping & LFE silent-window noise, bool/NaN guards, and reconstruct_master_from_stems hardening
        lfe_wav = os.path.join(td, "lfe_51.wav")
        lfe_frames = int(0.5 * SAMPLE_RATE)
        lfe_arr = np.zeros((lfe_frames, 6), dtype=np.float64)
        lfe_arr[: lfe_frames // 2, 3] = 0.999  # LFE clipping (ch 3) while L/R/C/Ls/Rs remain silent
        lfe_pcm = np.round(np.clip(lfe_arr, -1.0, 1.0) * 32767.0).astype(np.int16)
        with wave.open(lfe_wav, "wb") as lwf:
            lwf.setnchannels(6)
            lwf.setsampwidth(2)
            lwf.setframerate(SAMPLE_RATE)
            lwf.writeframes(lfe_pcm.tobytes())
        lfe_clip_blocked = not run_gate3_audit(
            wav_path=lfe_wav,
            silent_windows=[],
            expected_sr=SAMPLE_RATE,
            expected_channels=6,
            expected_bits=16,
            oversample=4,
        )
        lfe_noise_wav = os.path.join(td, "lfe_noise_51.wav")
        lfe_noise = np.zeros((lfe_frames, 6), dtype=np.float64)
        t_n = np.arange(lfe_frames // 2, dtype=np.float64) / SAMPLE_RATE
        lfe_noise[lfe_frames // 2 :, 3] = 0.00025 * np.sin(2.0 * math.pi * 60.0 * t_n)  # -75dBFS LFE hum (< -70/-80 across 6ch if diluted)
        with wave.open(lfe_noise_wav, "wb") as lnwf:
            lnwf.setnchannels(6)
            lnwf.setsampwidth(2)
            lnwf.setframerate(SAMPLE_RATE)
            lnwf.writeframes(np.round(np.clip(lfe_noise, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes())
        lfe_silent_blocked = not run_gate3_audit(
            wav_path=lfe_noise_wav,
            silent_windows=[(0.25, 0.50)],
            max_silent_rms_db=-80.0,
            expected_sr=SAMPLE_RATE,
            expected_channels=6,
            expected_bits=16,
            oversample=4,
        )

        nan_write_rejected = False
        try:
            nan_buf = np.zeros((128, 2), dtype=np.float64)
            nan_buf[10, 0] = float("nan")
            write_wav_16bit(os.path.join(td, "nan_fail.wav"), nan_buf, sr=SAMPLE_RATE)
        except ValueError:
            nan_write_rejected = True

        bool_thresh_blocked = (
            not run_gate3_audit(stereo=mem_2ch, sr=SAMPLE_RATE, silent_windows=[], max_peak_db=True, oversample=4)
            and not run_gate3_audit(stereo=mem_2ch, sr=SAMPLE_RATE, silent_windows=[(0.0, 0.1)], max_silent_rms_db=True, oversample=4)
            and not run_gate3_audit(stereo=mem_2ch, sr=SAMPLE_RATE, silent_windows=[], min_duration_sec=True, oversample=4)
        )

        recon_hardened_ok = True
        bad_recon_dir = os.path.join(td, "bad_recon")
        os.makedirs(bad_recon_dir, exist_ok=True)
        write_wav_16bit(os.path.join(bad_recon_dir, "master_mix.wav"), np.full((1024, 2), 0.25, dtype=np.float64), sr=SAMPLE_RATE)
        write_wav_16bit(os.path.join(bad_recon_dir, "music.wav"), np.full((1024, 2), 0.5, dtype=np.float64), sr=SAMPLE_RATE)
        with open(os.path.join(bad_recon_dir, "stems_manifest.json"), "w", encoding="utf-8") as rmf:
            rmf.write("null\n")
        try:
            reconstruct_master_from_stems(bad_recon_dir)
            recon_hardened_ok = False
        except ValueError:
            pass
        with open(os.path.join(bad_recon_dir, "stems_manifest.json"), "w", encoding="utf-8") as rmf:
            json.dump({"sampleRate": SAMPLE_RATE, "stems": {"esc": {"file": "../master.wav"}}, "master": {"file": "master_mix.wav"}}, rmf)
        try:
            reconstruct_master_from_stems(bad_recon_dir)
            recon_hardened_ok = False
        except ValueError:
            pass
        with open(os.path.join(bad_recon_dir, "stems_manifest.json"), "w", encoding="utf-8") as rmf:
            json.dump({"sampleRate": SAMPLE_RATE, "remixLinearGain": 1.0, "stems": {"music": {"file": "music.wav", "gainDb": -6.0206}}, "master": {"file": "master_mix.wav"}}, rmf)
        _, _, recon_gain_diff = reconstruct_master_from_stems(bad_recon_dir)
        if recon_gain_diff > 1e-3:
            recon_hardened_ok = False

        # #01 report_path == wav_path collision guard (pass / fail / early-exit / exception paths)
        coll_good_wav = os.path.join(td, "coll_good.wav")
        write_wav_16bit(coll_good_wav, mem_2ch * 0.5, sr=SAMPLE_RATE)
        coll_good_sha = _sha256_file(coll_good_wav)
        coll_hot_wav = os.path.join(td, "coll_hot.wav")
        write_wav_16bit(coll_hot_wav, np.full((2400, 2), 0.99, dtype=np.float64), sr=SAMPLE_RATE)
        coll_hot_sha = _sha256_file(coll_hot_wav)
        coll_bad_wav = os.path.join(td, "coll_bad_trunc.wav")
        with open(coll_good_wav, "rb") as cgf, open(coll_bad_wav, "wb") as cbf:
            cbf.write(cgf.read()[:-13])
        coll_bad_sha = _sha256_file(coll_bad_wav)
        rel_coll_good = os.path.join(td, "sub_nonexist", "..", "coll_good.wav")
        report_collision_guarded_ok = (
            run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, report_path=coll_good_wav) is False
            and run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, report_path=rel_coll_good) is False
            and run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, expected_bits="24", report_path=coll_good_wav) is False
            and run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_hot_wav, max_peak_db=-1.0, report_path=coll_hot_wav) is False
            and run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_bad_wav, report_path=coll_bad_wav) is False
            and _sha256_file(coll_good_wav) == coll_good_sha
            and _sha256_file(coll_hot_wav) == coll_hot_sha
            and _sha256_file(coll_bad_wav) == coll_bad_sha
            and inspect_wav_file(coll_good_wav).get("frames") == len(mem_2ch)
        )

        # #15 write_wav_16bit strict (N, 2) stereo shape guard
        wav16_shape_ok = True
        for bad_shape_arr in (
            np.zeros(1000, dtype=np.float64),
            np.zeros((1000, 1), dtype=np.float64),
            np.zeros((1000, 6), dtype=np.float64),
            np.zeros((4, 2, 2), dtype=np.float64),
        ):
            shape_rejected = False
            try:
                write_wav_16bit(os.path.join(td, "bad_shape.wav"), bad_shape_arr, sr=SAMPLE_RATE)
            except ValueError:
                shape_rejected = True
            if not shape_rejected:
                wav16_shape_ok = False
        good_1000_wav = os.path.join(td, "good_1000_2ch.wav")
        write_wav_16bit(good_1000_wav, np.zeros((1000, 2), dtype=np.float64), sr=SAMPLE_RATE)
        good_1000_hdr = inspect_wav_file(good_1000_wav)
        if good_1000_hdr.get("channels") != 2 or good_1000_hdr.get("frames") != 1000:
            wav16_shape_ok = False

        # #32 Gate 3 invalid parameter types stop early with parameter error instead of WAV header error
        rep_str_bits = os.path.join(td, "rep_str_bits.json")
        rep_bool_bits = os.path.join(td, "rep_bool_bits.json")
        rep_int16_bits = os.path.join(td, "rep_int16_bits.json")
        rep_int24_bits = os.path.join(td, "rep_int24_bits.json")
        str_bits_res = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, expected_bits="24", report_path=rep_str_bits)
        bool_bits_res = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, expected_bits=True, report_path=rep_bool_bits)
        int16_bits_res = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, expected_bits=16, report_path=rep_int16_bits)
        int24_bits_res = run_gate3_audit(None, sr=SAMPLE_RATE, wav_path=coll_good_wav, expected_bits=24, report_path=rep_int24_bits)
        with open(rep_str_bits, "r", encoding="utf-8") as rsb, open(rep_bool_bits, "r", encoding="utf-8") as rbb, open(rep_int24_bits, "r", encoding="utf-8") as r24:
            jsb = json.load(rsb)
            jbb = json.load(rbb)
            j24 = json.load(r24)
        param_type_diag_ok = (
            str_bits_res is False
            and bool_bits_res is False
            and int16_bits_res is True
            and int24_bits_res is False
            and "expected_bits" in str(jsb.get("error", ""))
            and "header" not in str(jsb.get("error", "")).lower()
            and "expected_bits" in str(jbb.get("error", ""))
            and "error" not in j24
        )

        # #7: export_audio_stems preserves 5.1 center channel and accepts 1D mono without crashing
        stems_mc_dir = os.path.join(td, "stems_mc_51")
        t_mc = np.arange(SAMPLE_RATE // 4, dtype=np.float64) / SAMPLE_RATE
        mc_51 = np.zeros((len(t_mc), 6), dtype=np.float64)
        mc_51[:, 2] = 0.4 * np.sin(2 * np.pi * 440.0 * t_mc)
        mono_1d = 0.25 * np.sin(2 * np.pi * 660.0 * t_mc)
        export_audio_stems(stems_mc_dir, {"dialogue": mc_51, "foley": mono_1d}, sr=SAMPLE_RATE)
        mc_out = load_wav_stereo(os.path.join(stems_mc_dir, "dialogue.wav"), target_sr=SAMPLE_RATE)
        mono_out = load_wav_stereo(os.path.join(stems_mc_dir, "foley.wav"), target_sr=SAMPLE_RATE)
        stems_mc_ok = (float(np.max(np.abs(mc_out))) > 0.25) and (float(np.max(np.abs(mono_out))) > 0.20)

        # #15: WAV byteRate mismatch, duplicate data/fmt chunk, and truncated RIFF-internal trailing chunk header
        def _make_raw_wav(fmt_bytes: bytes, data_bytes: bytes, extra_chunks: bytes = b"") -> bytes:
            body = b"WAVEfmt " + struct.pack("<I", len(fmt_bytes)) + fmt_bytes + b"data" + struct.pack("<I", len(data_bytes)) + data_bytes + extra_chunks
            return b"RIFF" + struct.pack("<I", len(body)) + body

        pcm_tiny = b"\x00" * 64
        good_fmt16 = struct.pack("<HHIIHH", 1, 2, SAMPLE_RATE, SAMPLE_RATE * 4, 4, 16)
        bad_br_fmt = struct.pack("<HHIIHH", 1, 2, SAMPLE_RATE, 1, 4, 16)
        wav_hard_cases = [
            ("bad_byterate.wav", _make_raw_wav(bad_br_fmt, pcm_tiny)),
            ("dup_data.wav", _make_raw_wav(good_fmt16, pcm_tiny, b"data" + struct.pack("<I", 4) + b"\x00\x00\x00\x00")),
            ("dup_fmt.wav", _make_raw_wav(good_fmt16, pcm_tiny, b"fmt " + struct.pack("<I", len(good_fmt16)) + good_fmt16)),
            ("trunc_junk4.wav", _make_raw_wav(good_fmt16, pcm_tiny, b"JUNK")),
        ]
        wav_hard_ok = True
        for wname, wraw in wav_hard_cases:
            wp = os.path.join(td, wname)
            with open(wp, "wb") as wf:
                wf.write(wraw)
            w_rej = False
            try:
                inspect_wav_file(wp)
            except ValueError:
                w_rej = True
            if not w_rej:
                wav_hard_ok = False

        # #17 & N16: upfront non-bool/finite/non-negative checks even on empty event/window lists & knee_ratio
        dummy_st = np.zeros((4800, 2), dtype=np.float64)
        upfront_params_ok = True
        for bad_call in (
            lambda: apply_voice_ducking(dummy_st, [], SAMPLE_RATE, duck_db=float("nan")),
            lambda: apply_voice_ducking(dummy_st, [], SAMPLE_RATE, attack_sec=True),
            lambda: apply_impact_ducking(dummy_st, [], SAMPLE_RATE, hold_sec=-0.1),
            lambda: apply_impact_ducking(dummy_st, [], SAMPLE_RATE, duck_db=True),
            lambda: apply_silent_windows(dummy_st, [], SAMPLE_RATE, fade_sec=float("inf")),
            lambda: apply_silent_windows(dummy_st, [], SAMPLE_RATE, fade_sec=False),
            lambda: compute_master_limiter_gain(dummy_st, knee_ratio=float("nan")),
            lambda: compute_master_limiter_gain(dummy_st, knee_ratio=True),
            lambda: master_soft_limit(dummy_st, knee_ratio=float("nan")),
            lambda: master_soft_limit(dummy_st, knee_ratio=True),
        ):
            raised = False
            try:
                bad_call()
            except ValueError:
                raised = True
            if not raised:
                upfront_params_ok = False

        # N4: --extract-beats --out same path as input WAV must refuse and keep WAV untouched
        beats_coll_wav = os.path.join(td, "beats_coll.wav")
        write_wav_16bit(beats_coll_wav, np.zeros((4800, 2), dtype=np.float64), SAMPLE_RATE)
        beats_orig = open(beats_coll_wav, "rb").read()
        beats_coll_proc = subprocess.run(
            [sys.executable, os.path.abspath(__file__), "--extract-beats", beats_coll_wav, "--out", beats_coll_wav],
            capture_output=True,
            text=True,
        )
        beats_coll_ok = (beats_coll_proc.returncode != 0) and (open(beats_coll_wav, "rb").read() == beats_orig)

        # N5: int16(30000) / float32(1e20) overflow in run_gate3_audit must not crash JSON and must overwrite stale pass:true
        ovf_rep = os.path.join(td, "ovf_report.json")
        with open(ovf_rep, "w", encoding="utf-8") as of:
            json.dump({"pass": True}, of)
        i16_res = run_gate3_audit(np.full((4800, 2), 30000, dtype=np.int16), sr=SAMPLE_RATE, report_path=ovf_rep)
        i16_rep = json.load(open(ovf_rep, "r", encoding="utf-8"))
        with open(ovf_rep, "w", encoding="utf-8") as of:
            json.dump({"pass": True}, of)
        f32_ovf_res = run_gate3_audit(np.full((4800, 2), 1e20, dtype=np.float32), sr=SAMPLE_RATE, report_path=ovf_rep)
        f32_rep = json.load(open(ovf_rep, "r", encoding="utf-8"))
        overflow_g3_ok = (i16_res is False) and (i16_rep.get("pass") is False) and (f32_ovf_res is False) and (f32_rep.get("pass") is False)

        # N10: reconstruct_master_from_stems must reject invalid/conflicting remixGainDb alongside remixLinearGain
        conflict_stems_dir = os.path.join(td, "stems_conflict_gain")
        export_audio_stems(conflict_stems_dir, {"music": np.zeros((4800, 2), dtype=np.float64)}, sr=SAMPLE_RATE)
        c_mf_path = os.path.join(conflict_stems_dir, "stems_manifest.json")
        c_mf = json.load(open(c_mf_path, "r", encoding="utf-8"))
        c_mf["remixLinearGain"] = 1.0
        c_mf["remixGainDb"] = -6.0
        with open(c_mf_path, "w", encoding="utf-8") as cf:
            json.dump(c_mf, cf)
        conflict_gain_rejected = False
        try:
            reconstruct_master_from_stems(conflict_stems_dir)
        except ValueError:
            conflict_gain_rejected = True

        # H1: --export-stems must refuse to overwrite any source WAV input (direct name or alias)
        h1_dir = os.path.join(td, "h1_stems")
        os.makedirs(h1_dir, exist_ok=True)
        h1_src = os.path.join(h1_dir, "music.wav")
        t_h1 = np.arange(SAMPLE_RATE // 5, dtype=np.float64) / SAMPLE_RATE
        write_wav_16bit(h1_src, np.column_stack([0.95 * np.sin(2 * math.pi * 440.0 * t_h1)] * 2), SAMPLE_RATE)
        h1_orig_sha = _sha256_file(h1_src)
        h1_proc = subprocess.run(
            [sys.executable, os.path.abspath(__file__), "--export-stems", h1_dir, "--music", h1_src],
            capture_output=True,
            text=True,
        )
        h1_ok = (h1_proc.returncode != 0) and (_sha256_file(h1_src) == h1_orig_sha)

        # H2: run_gate3_audit Path/str mixed combinations must refuse same-file overwrite and keep RIFF header
        from pathlib import Path as _Path
        h2_wav = os.path.join(td, "h2_src.wav")
        write_wav_16bit(h2_wav, np.zeros((4800, 2), dtype=np.float64), SAMPLE_RATE)
        h2_orig = open(h2_wav, "rb").read()
        h2_ok = True
        for wp_arg, rp_arg in (
            (_Path(h2_wav), h2_wav),
            (h2_wav, _Path(h2_wav)),
            (_Path(h2_wav), _Path(h2_wav)),
            (h2_wav, h2_wav),
        ):
            r_h2 = run_gate3_audit(wav_path=wp_arg, report_path=rp_arg)
            if r_h2 is not False or open(h2_wav, "rb").read() != h2_orig:
                h2_ok = False

        # M3: boolean in-memory audio must not throw UnboundLocalError and must overwrite stale pass:true report
        m3_rep = os.path.join(td, "m3_report.json")
        m3_first = run_gate3_audit(np.zeros((4800, 2), dtype=np.float64), sr=SAMPLE_RATE, report_path=m3_rep)
        m3_second = run_gate3_audit(np.zeros((4800, 2), dtype=np.bool_), sr=SAMPLE_RATE, report_path=m3_rep)
        m3_doc = json.load(open(m3_rep, "r", encoding="utf-8"))
        m3_ok = (m3_first is True) and (m3_second is False) and (m3_doc.get("pass") is False)

        # M4: dual disk+memory audit must catch silent window violations present in memory waveform
        m4_wav = os.path.join(td, "m4_disk_silent.wav")
        write_wav_16bit(m4_wav, np.zeros((9600, 2), dtype=np.float64), SAMPLE_RATE)
        m4_mem = np.full((9600, 2), 0.004, dtype=np.float64)
        m4_rep = os.path.join(td, "m4_report.json")
        m4_mem_only = run_gate3_audit(m4_mem, sr=SAMPLE_RATE, silent_windows=[(0.0, 0.1)], max_silent_rms_db=-80.0)
        m4_both = run_gate3_audit(m4_mem, sr=SAMPLE_RATE, wav_path=m4_wav, silent_windows=[(0.0, 0.1)], max_silent_rms_db=-80.0, report_path=m4_rep)
        m4_doc = json.load(open(m4_rep, "r", encoding="utf-8"))
        m4_ok = (
            (m4_mem_only is False)
            and (m4_both is False)
            and (m4_doc.get("pass") is False)
            and bool(m4_doc.get("silentWindows"))
            and m4_doc["silentWindows"][0].get("source") == "memory"
            and m4_doc["silentWindows"][0].get("pass") is False
        )

        # R1: chunked pure-NumPy resampler must match monolithic Sinc reference within 1e-12 across chunk boundary
        global sp_signal
        _saved_sp = sp_signal
        try:
            sp_signal = None
            r1_in = np.column_stack([
                np.sin(2 * math.pi * 220.0 * np.arange(40000, dtype=np.float64) / 24000.0),
                np.cos(2 * math.pi * 330.0 * np.arange(40000, dtype=np.float64) / 24000.0),
            ])
            r1_chunked = _resample_audio(r1_in, 24000, 48000)
            ratio_r1 = 24000.0 / 48000.0
            x_ref = np.arange(len(r1_chunked), dtype=np.float64) * ratio_r1
            ctr_ref = np.floor(x_ref).astype(np.int64)
            off_ref = np.arange(-11, 13, dtype=np.int64)
            idx_ref = np.clip(ctr_ref[:, None] + off_ref[None, :], 0, len(r1_in) - 1)
            dt_ref = x_ref[:, None] - (ctr_ref[:, None] + off_ref[None, :])
            w_ref = np.sinc(dt_ref * 0.92) * 0.92 * np.blackman(24)[None, :]
            w_ref = w_ref / np.where(np.abs(np.sum(w_ref, axis=1, keepdims=True)) > 1e-12, np.sum(w_ref, axis=1, keepdims=True), 1.0)
            r1_ref = np.column_stack([np.sum(r1_in[idx_ref, c] * w_ref, axis=1) for c in range(2)])
            r1_ok = (r1_chunked.shape == r1_ref.shape) and (float(np.max(np.abs(r1_chunked - r1_ref))) < 1e-12)
        finally:
            sp_signal = _saved_sp

        audio_v3281_ok = (
            norm_silence_safe_ok and tail_hiss_ok and oob_nan_ok and amb_edge_ok and chunk_tp_ok
            and fail_report_overwrite_ok and ext4_mask_ok and edge_cos_ok and trailing_id3_ok
            and bad_blockalign_rejected and nan_marker_report_ok
            and empty_lim_ok and short_solo_ok and overlap_win_ok and zero_low_nan_ok
            and hf_limiter_smooth_ok and zero_g3_pair_ok and empty_band_ok and nonfinite_win_rejected
            and ch_mem_ok and ext_valid_bits_ok
            and mono_ok_pair and hiss_nan_blocked and bad_param_raises
            and lfe_clip_blocked and lfe_silent_blocked and nan_write_rejected and bool_thresh_blocked and recon_hardened_ok
            and report_collision_guarded_ok and wav16_shape_ok and param_type_diag_ok
            and stems_mc_ok and wav_hard_ok and upfront_params_ok and beats_coll_ok and overflow_g3_ok and conflict_gain_rejected
            and h1_ok and h2_ok and m3_ok and m4_ok and r1_ok
        )
        print(
            f"AUDIO_V3281_EDGE_GUARDS_PASS={1 if audio_v3281_ok else 0} "
            f"(normSafe={norm_silence_safe_ok}, tailBow={tail_bow_db:.2f}dB, oobNan={oob_nan_ok}, ambEdge={amb_edge_ok}, chunkTp={chunked_tp_db:.2f}dBTP, failRep={fail_report_overwrite_ok}, mask0x107={ext4_mask_ok}, edgeCos={edge_cos_ok}, id3={trailing_id3_ok}, badBa={bad_blockalign_rejected}, nanRep={nan_marker_report_ok}, emptyLim={empty_lim_ok}, shortSolo={short_solo_ok}, overlapWin={overlap_win_ok}, mc={stems_mc_ok}, wavH={wav_hard_ok}, upf={upfront_params_ok}, beatC={beats_coll_ok}, ovf={overflow_g3_ok}, confG={conflict_gain_rejected}, h1={h1_ok}, h2={h2_ok}, m3={m3_ok}, m4={m4_ok}, r1={r1_ok})"
        )

        all_ok = (
            g3_ok
            and report_ok
            and impulse_preserved
            and limiter_ok
            and true_peak_ok
            and neg_8k_blocked
            and neg_1ms_blocked
            and trunc_rejected
            and surround_ok
            and corr_loop_ok
            and pan_ok
            and offset_ok
            and beat_ok
            and impact_duck_ok
            and stems_ok
            and cinema_dsp_ok
            and depump_ambient_ok
            and hiss_solo_ok
            and audio_v3281_ok
        )
        if not all_ok:
            print(
                f"[FAIL] Flags: g3={g3_ok}, rep={report_ok}, imp={impulse_preserved}, lim={limiter_ok}, tp={true_peak_ok}, "
                f"n8k={neg_8k_blocked}, n1ms={neg_1ms_blocked}, trunc={trunc_rejected}, surr={surround_ok}, "
                f"corr={corr_loop_ok}, pan={pan_ok}, off={offset_ok}, beat={beat_ok}, duck={impact_duck_ok}, stems={stems_ok}, dsp={cinema_dsp_ok}, depump={depump_ambient_ok}, hissSolo={hiss_solo_ok}, v3281={audio_v3281_ok}",
                file=sys.stderr,
            )
            return 1
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="纯码影业离线 48kHz 音频母带、SRT 同步、节拍提取与分轨导出引擎 (v4.0.0)")
    parser.add_argument("--self-test", action="store_true", help="运行端到端混音、真峰值、多声道、负例与分轨自测")
    parser.add_argument("--audit-wav", type=str, help="对已写盘的 48 kHz 立体声 WAV 执行 8 倍真峰值检查，报告由 --out 指定")
    parser.add_argument("--extract-beats", type=str, help="输入 WAV 路径，离线提取逐帧双声道功率包络与重拍 JSON")
    parser.add_argument("--out", type=str, default="beats.json", help="节拍 JSON 输出路径（配合 --extract-beats）")
    parser.add_argument("--fps", type=float, default=30.0, help="目标视频帧率（支持小数帧率如 23.976 / 29.97，默认 30.0）")
    parser.add_argument("--min-beat-gap", type=float, default=0.26, help="相邻重拍最小间隔秒数（默认 0.26）")
    parser.add_argument("--threshold", type=float, default=1.38, help="重拍检测自适应阈值倍率（默认 1.38）")
    parser.add_argument("--export-stems", type=str, help="输出可继续编辑的分轨目录（需配合 --music / --foley / --ambience / --dialogue 等 WAV 参数）")
    parser.add_argument("--music", type=str, help="配乐分轨输入 WAV")
    parser.add_argument("--foley", type=str, help="拟音分轨输入 WAV")
    parser.add_argument("--ambience", type=str, help="环境底噪分轨输入 WAV")
    parser.add_argument("--dialogue", type=str, help="人声对白分轨输入 WAV")
    parser.add_argument("--ceiling-db", type=float, default=-1.0, help="True-Peak 峰值上限（默认 -1.0 dBTP）")
    args = parser.parse_args()

    if args.audit_wav:
        if args.self_test or args.extract_beats or args.export_stems:
            parser.error("--audit-wav 不能与其他模式同时使用")
        if args.out == "beats.json" or not args.out.lower().endswith(".json") or os.path.lexists(args.out):
            parser.error("请用 --out 指定新的 JSON 报告路径")
        return 0 if run_gate3_audit(wav_path=args.audit_wav, report_path=args.out, oversample=8) else 1
    if args.self_test:
        return run_self_test()
    if args.extract_beats:
        if not math.isfinite(args.fps) or args.fps <= 0.0:
            parser.error("--fps must be a positive finite number")
        if not math.isfinite(args.min_beat_gap) or args.min_beat_gap <= 0.0:
            parser.error("--min-beat-gap must be a positive finite number")
        if not math.isfinite(args.threshold) or args.threshold <= 0.0:
            parser.error("--threshold must be a positive finite number")
        if not args.out or not str(args.out).strip():
            parser.error("--out must be a non-empty file path")
        out_abs = os.path.abspath(args.out)
        if os.path.isdir(out_abs):
            print(f"[FAIL] --out points to a directory: {args.out!r}", file=sys.stderr)
            return 1
        if _paths_refer_to_same_file(args.extract_beats, out_abs):
            print(f"[FAIL] Refusing to overwrite input WAV ({args.extract_beats!r}) with --out ({args.out!r}).", file=sys.stderr)
            return 1
        stereo = load_wav_stereo(args.extract_beats)
        data = extract_audio_beats(stereo, fps=args.fps, min_beat_gap_sec=args.min_beat_gap, threshold_ratio=args.threshold)
        os.makedirs(os.path.dirname(out_abs), exist_ok=True)
        tmp_out = f"{out_abs}.{os.getpid()}.tmp"
        if _paths_refer_to_same_file(args.extract_beats, tmp_out):
            print(f"[FAIL] Temp output path collides with input WAV: {tmp_out!r}", file=sys.stderr)
            return 1
        try:
            with open(tmp_out, "w", encoding="utf-8", newline="\n") as f:
                json.dump(data, f, ensure_ascii=False, allow_nan=False)
                f.write("\n")
            os.replace(tmp_out, out_abs)
        finally:
            if os.path.exists(tmp_out):
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass
        print(f"BEAT_JSON_WRITTEN={args.out} (frames={data['totalFrames']}, beats={len(data['beatsSec'])}, bpm={data['bpmEstimate']}, backend={data['filterBackend']})")
        return 0
    if args.export_stems:
        if not math.isfinite(args.ceiling_db) or args.ceiling_db < -60.0 or args.ceiling_db > 0.0:
            parser.error("--ceiling-db must be a finite number in [-60.0, 0.0]")
        raw_stem_inputs = [("dialogue", args.dialogue), ("music", args.music), ("foley", args.foley), ("ambience", args.ambience)]
        protected_inputs = [wav_p for _, wav_p in raw_stem_inputs if wav_p]
        if not protected_inputs:
            print("[FAIL] --export-stems requires at least one stem input (--dialogue / --music / --foley / --ambience).", file=sys.stderr)
            return 1
        stems: Dict[str, np.ndarray] = {}
        for name, wav_p in raw_stem_inputs:
            if wav_p:
                stems[name] = load_wav_stereo(wav_p)
        try:
            manifest = export_audio_stems(
                args.export_stems,
                stems,
                ceiling_db=args.ceiling_db,
                protected_input_paths=protected_inputs,
            )
        except ValueError as exc:
            print(f"[FAIL] {exc}", file=sys.stderr)
            return 1
        print(f"STEMS_EXPORTED={args.export_stems} ({len(stems)} stems, masterTP={manifest['master']['truePeakDbtp']} dBTP)")
        return 0

    print("纯码影业离线 48kHz 音频母带与节拍提取引擎 (v4.0.0)")
    print("  自测环境与全链路：python audio-mastering-template.py --self-test")
    print("  提取音频节拍包络：python audio-mastering-template.py --extract-beats score.wav --out src/beats.json --fps 30")
    print("  导出可编辑音频分轨：python audio-mastering-template.py --export-stems out/stems --dialogue voice.wav --music score.wav --foley sfx.wav")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
