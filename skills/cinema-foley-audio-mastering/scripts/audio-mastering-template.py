#!/usr/bin/env python3
"""
纯码影业 · 离线 48kHz 电影音频母带混音、SRT 避让同步、节拍包络提取、可编辑分轨与 Gate 3 自动质检引擎（v3.16.0）

核心能力（仅依赖 numpy + 标准库，scipy 可选增强）：
1. 纯二进制 RIFF/WAVE 解析与高兼容读取（支持 PCM 8/16/24/32-bit、IEEE Float 32/64-bit、WAVE_FORMAT_EXTENSIBLE、
   保留中置对白的 ITU 5.1/多声道下混与截断损坏检测；推荐 CC0 1.0 实录或自有素材，不强制）；
2. 相关性自适应无缝循环（防同相过冲与反相抵消）+ 真立体声跨声道摆位（默认 fade_in=0 保留 13ms 超干瞬态）；
3. 支持 timeline_offset_sec 的绝对时间人声/瞬态闪避与静默抽空（分帧切片与全片增益严格一致）+ 分块流式滤波；
4. 8× 多相过采样真峰值限幅（含无 SciPy 纯 NumPy 窗函数 Sinc 回退），强制实盘 WAV 与内存一致核验（阻断混传绕过）并输出可复验 JSON 报告；
5. 双声道均方功率节拍包络（energy / bass / mid / high，含无 SciPy 的 NumPy rfft 分频回退与首末帧鼓点捕捉）；
6. 新增可编辑分轨导出（export_audio_stems / --export-stems）：一键导出 dialogue / music / foley / ambience 独立 48kHz WAV。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import sys
import tempfile
import wave
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np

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

    pos = 12
    fmt_info: Optional[Dict[str, object]] = None
    data_bytes: Optional[bytes] = None

    while pos + 8 <= len(raw):
        chunk_id = raw[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", raw, pos + 4)[0]
        payload_start = pos + 8
        payload_end = payload_start + chunk_size
        if payload_end > len(raw):
            cid_label = chunk_id.decode("latin1", errors="replace")
            raise ValueError(
                f"Truncated '{cid_label}' chunk in {path}: declared {chunk_size} bytes, available {len(raw) - payload_start}"
            )
        if chunk_id == b"fmt ":
            if chunk_size < 16:
                raise ValueError(f"Invalid fmt chunk size ({chunk_size}) in {path}")
            audio_fmt, ch, sr, byte_rate, block_align, bits = struct.unpack_from("<HHIIHH", raw, payload_start)
            eff_fmt = audio_fmt
            if audio_fmt == 0xFFFE:
                if chunk_size < 40:
                    raise ValueError(f"Invalid WAVE_FORMAT_EXTENSIBLE fmt chunk size ({chunk_size}) in {path}")
                eff_fmt = struct.unpack_from("<H", raw, payload_start + 24)[0]
            fmt_info = {
                "audioFormat": int(eff_fmt),
                "rawFormat": int(audio_fmt),
                "channels": int(ch),
                "sampleRate": int(sr),
                "byteRate": int(byte_rate),
                "blockAlign": int(block_align),
                "bitsPerSample": int(bits),
            }
        elif chunk_id == b"data":
            data_bytes = raw[payload_start:payload_end]

        pos = payload_end + (chunk_size & 1)

    if fmt_info is None or data_bytes is None:
        raise ValueError(f"Missing required fmt or data chunk in {path}")

    ch = int(fmt_info["channels"])
    sr = int(fmt_info["sampleRate"])
    bits = int(fmt_info["bitsPerSample"])
    block_align = max(int(fmt_info["blockAlign"]), ch * max(1, bits // 8))
    if ch <= 0 or sr <= 0 or block_align <= 0:
        raise ValueError(f"Invalid WAV stream metadata in {path}: ch={ch}, sr={sr}, blockAlign={block_align}")
    if len(data_bytes) % block_align != 0:
        raise ValueError(f"Corrupt/truncated PCM frame alignment in {path}: {len(data_bytes)} % {block_align} != 0")

    n_frames = len(data_bytes) // block_align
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

    # 纯 NumPy 多相带限 Sinc 重采样回退
    new_len = max(1, int(round(len(audio) * target_sr / float(orig_sr))))
    ratio = orig_sr / float(target_sr)
    half_taps = 12
    cutoff = min(1.0, target_sr / float(orig_sr)) * 0.92
    x_new = np.arange(new_len, dtype=np.float64) * ratio
    center = np.floor(x_new).astype(np.int64)
    offsets = np.arange(-half_taps + 1, half_taps + 1, dtype=np.int64)
    idx = np.clip(center[:, None] + offsets[None, :], 0, len(audio) - 1)
    dt = (x_new[:, None] - (center[:, None] + offsets[None, :])).astype(np.float64)
    sinc_arg = dt * cutoff
    win = np.blackman(2 * half_taps)[None, :]
    w = np.sinc(sinc_arg) * cutoff * win
    w_sum = np.sum(w, axis=1, keepdims=True)
    w = w / np.where(np.abs(w_sum) > 1e-12, w_sum, 1.0)
    out = np.zeros((new_len, audio.shape[1]), dtype=np.float64)
    for c in range(audio.shape[1]):
        out[:, c] = np.sum(audio[idx, c] * w, axis=1)
    return out


def load_wav_stereo(path: str, target_sr: int = SAMPLE_RATE) -> np.ndarray:
    """
    高兼容 WAV 读取并归一化至 float64 立体声 [-1, 1]：
    - 支持 8/16/24/32-bit PCM、32/64-bit IEEE Float 及 WAVE_FORMAT_EXTENSIBLE；
    - 多声道（3/4/5.1+）按 ITU 系数混入 0.7071*Center 与环绕声道，绝不丢弃中置对白；
    - 损坏截断块直接抛 ValueError，采样率不同时自动带限重采样至 target_sr。
    """
    info = inspect_wav_file(path)
    eff_fmt = int(info["audioFormat"])
    ch = int(info["channels"])
    sr = int(info["sampleRate"])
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

    frames = arr.reshape(-1, ch)
    if ch == 1:
        stereo = np.stack([frames[:, 0], frames[:, 0]], axis=1)
    elif ch == 2:
        stereo = frames[:, :2].copy()
    elif ch == 3:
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
    """直接读取与 <CinemaSubtitles> 共用的 .srt / .vtt 字幕文件，自动合并为平滑人声避让区间 voice_windows。"""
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
    if sp_signal is not None:
        sos = sp_signal.butter(4, hp_hz / (sr * 0.5), btype="highpass", output="sos")
        raw = sp_signal.sosfilt(sos, raw)
    peak = float(np.max(np.abs(raw))) + 1e-12
    raw = (raw / peak) * 0.85
    return np.stack([raw, raw], axis=1)


def _chunked_sosfiltfilt(sos: np.ndarray, audio: np.ndarray, chunk_frames: int = FILTER_CHUNK_FRAMES) -> np.ndarray:
    """流式分块零相位双向 IIR 滤波（控制长片峰值内存占用）。"""
    assert sp_signal is not None
    n = len(audio)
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


def apply_voice_ducking(
    music_bus: np.ndarray,
    voice_windows: Sequence[Tuple[float, float]],
    sr: int = SAMPLE_RATE,
    duck_db: float = -4.5,
    mid_carve_db: float = -3.0,
    attack_sec: float = 0.35,
    release_sec: float = 0.65,
    timeline_offset_sec: float = 0.0,
) -> np.ndarray:
    """
    旁白净空保护：按绝对时间码（支持 timeline_offset_sec 局部片段预览与全片严格一致）
    平滑压低配乐总电平并削减 800Hz–3.5kHz 人声核心频段。
    """
    if not voice_windows or len(music_bus) == 0:
        return music_bus

    n = len(music_bus)
    offset_samp = int(round(timeline_offset_sec * sr))
    mask = np.zeros(n, dtype=np.float64)
    a_samp = max(1, int(round(attack_sec * sr)))
    r_samp = max(1, int(round(release_sec * sr)))

    for s_sec, e_sec in voice_windows:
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
            ramp = (np.arange(a0, a1, dtype=np.float64) - pre_abs) / denom
            mask[a0:a1] = np.maximum(mask[a0:a1], ramp)

        h0 = max(0, s_abs)
        h1 = min(n, e_abs)
        if h1 > h0:
            mask[h0:h1] = 1.0

        r0 = max(0, e_abs)
        r1 = min(n, post_abs)
        if r1 > r0:
            denom = float(max(1, post_abs - e_abs))
            ramp = 1.0 - (np.arange(r0, r1, dtype=np.float64) - e_abs) / denom
            mask[r0:r1] = np.maximum(mask[r0:r1], ramp)

    gain_env = 1.0 + (db_to_lin(duck_db) - 1.0) * mask
    out = music_bus * gain_env[:, None]

    if sp_signal is not None and mid_carve_db < -0.1:
        sos = sp_signal.butter(2, [800.0 / (sr * 0.5), 3500.0 / (sr * 0.5)], btype="bandpass", output="sos")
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
    if not impact_times_sec or len(music_bus) == 0:
        return music_bus

    n = len(music_bus)
    offset_samp = int(round(timeline_offset_sec * sr))
    gain_min = min(1.0, db_to_lin(duck_db))
    duck = np.ones(n, dtype=np.float64)

    for t_hit in impact_times_sec:
        a_abs = int(round((t_hit - pre_attack_sec) * sr)) - offset_samp
        t_abs = int(round(t_hit * sr)) - offset_samp
        h_abs = int(round((t_hit + hold_sec) * sr)) - offset_samp
        r_abs = int(round((t_hit + hold_sec + release_sec) * sr)) - offset_samp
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
    out = bus.copy()
    n = len(out)
    offset_samp = int(round(timeline_offset_sec * sr))
    f_samp = max(1, int(round(fade_sec * sr)))
    for s_sec, e_sec in silent_windows:
        s_abs = int(round(s_sec * sr)) - offset_samp
        e_abs = int(round(e_sec * sr)) - offset_samp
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


def _oversample_true_peak_block(block: np.ndarray, oversample: int) -> float:
    if len(block) == 0:
        return 0.0
    if oversample <= 1:
        return float(np.max(np.abs(block)))
    if sp_signal is not None:
        up = sp_signal.resample_poly(block, oversample, 1, axis=0)
        return max(float(np.max(np.abs(block))), float(np.max(np.abs(up))))

    # 纯 NumPy 多相窗函数 Sinc FIR 8x 内插（零 SciPy 依赖亦精确测得采样间过冲）
    taps = 16
    half = taps // 2
    grid = np.arange(-half + 1, half + 1, dtype=np.float64)
    win = np.blackman(taps)
    peak = float(np.max(np.abs(block)))
    for phase in range(1, oversample):
        frac = phase / float(oversample)
        kernel = np.sinc(frac - grid) * win
        kernel /= float(np.sum(kernel))
        for ch in range(block.shape[1]):
            interp_ch = np.convolve(block[:, ch], kernel, mode="same")
            peak = max(peak, float(np.max(np.abs(interp_ch))))
    return peak


def estimate_true_peak_linear(stereo: np.ndarray, oversample: int = 8) -> float:
    """分块估算 8× 过采样真峰值（dBTP 线性值），兼顾高精度与长片低内存开销。"""
    if len(stereo) == 0:
        return 0.0
    if not np.all(np.isfinite(stereo)):
        raise ValueError("Cannot compute true peak: audio contains NaN or Inf")
    n = len(stereo)
    if n <= FILTER_CHUNK_FRAMES:
        return _oversample_true_peak_block(stereo, oversample)
    pad = 32
    peak = 0.0
    for start in range(0, n, FILTER_CHUNK_FRAMES):
        end = min(n, start + FILTER_CHUNK_FRAMES)
        s0 = max(0, start - pad)
        e0 = min(n, end + pad)
        peak = max(peak, _oversample_true_peak_block(stereo[s0:e0], oversample))
    return peak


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
        if n <= 64 or float(np.min(cur_mag)) > low_guard:
            iter_gain = np.where(cur_mag <= low_guard * 0.5, 1.0, trim_ratio)
        else:
            hot_thresh = max(low_guard, float(np.max(cur_mag)) * 0.52)
            hot_flag = (cur_mag > hot_thresh).astype(np.float64)
            core_k = np.ones(49, dtype=np.float64)
            dilated = np.clip(np.convolve(hot_flag, core_k, mode="same"), 0.0, 1.0)
            hann_k = np.hanning(33)
            hann_k /= max(1e-9, float(np.sum(hann_k)))
            smooth_env = np.clip(np.maximum(dilated, np.convolve(dilated, hann_k, mode="same")), 0.0, 1.0)
            iter_gain = np.where(cur_mag <= low_guard * 0.5, 1.0, 1.0 - smooth_env * (1.0 - trim_ratio))
        gain = gain * iter_gain
        out = stereo * gain[:, None]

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
    if not np.all(np.isfinite(stereo)):
        raise ValueError("master_soft_limit rejected non-finite audio samples (NaN/Inf)")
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
        if len(out) <= 64 or float(np.min(row_mag)) > low_guard:
            # 全部样点均处于活跃高电平区间，按统一安全比例衰减并在下一轮瞬时收敛
            gain = np.where(row_mag <= low_guard * 0.5, 1.0, trim_ratio)
            out = out * gain[:, None]
        else:
            hot_thresh = max(low_guard, float(np.max(row_mag)) * 0.52)
            hot_flag = (row_mag > hot_thresh).astype(np.float64)
            # 先膨胀热区内核覆盖完整瞬态峰，再平滑过渡裙边，低电平区间保持严格 1:1
            core_k = np.ones(49, dtype=np.float64)
            dilated = np.clip(np.convolve(hot_flag, core_k, mode="same"), 0.0, 1.0)
            hann_k = np.hanning(33)
            hann_k /= max(1e-9, float(np.sum(hann_k)))
            smooth_env = np.clip(np.maximum(dilated, np.convolve(dilated, hann_k, mode="same")), 0.0, 1.0)
            gain = np.where(row_mag <= low_guard * 0.5, 1.0, 1.0 - smooth_env * (1.0 - trim_ratio))
            out = out * gain[:, None]
    return np.clip(out, -ceiling, ceiling)


def write_wav_16bit(path: str, stereo: np.ndarray, sr: int = SAMPLE_RATE) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    pcm = np.round(np.clip(stereo, -1.0, 1.0) * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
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


def _stereo_band_rms_per_frame(
    stereo: np.ndarray,
    sr: int,
    fps: float,
    lo_hz: Optional[float],
    hi_hz: Optional[float],
) -> Tuple[np.ndarray, str]:
    """按双声道均方功率 sqrt(0.5*(L^2+R^2)) 提取逐帧包络，彻底避免反相声道直接相加归零。"""
    fps_val = float(fps)
    if not math.isfinite(fps_val) or fps_val <= 0.0:
        raise ValueError(f"fps must be a positive finite number, got {fps!r}")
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
    fps_val = float(fps)
    if not math.isfinite(fps_val) or fps_val <= 0.0:
        raise ValueError(f"fps must be a positive finite number, got {fps!r}")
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
    stem_dir: str,
    stems: Mapping[str, np.ndarray],
    sr: int = SAMPLE_RATE,
    silent_windows: Sequence[Tuple[float, float]] = (),
    ceiling_db: float = -1.0,
    knee_ratio: float = 0.75,
) -> Dict[str, object]:
    """
    导出可继续编辑的独立分轨 WAV（如 dialogue / music / foley / ambience 或 Unicode 分轨名）与混音总轨：
    - 先清洗静默窗得到纯净分轨并累加总轨，再基于总轨计算共享立体声联动母带动态包络 g[n]；
    - 同步将该共享包络（必要时含防反相单轨削波保护常数余量）乘到每条分轨，使磁盘分轨叠加后严格重建 master_mix.wav。
    """
    os.makedirs(stem_dir, exist_ok=True)
    if not stems:
        raise ValueError("stems dict cannot be empty")
    manifest_path = os.path.join(stem_dir, "stems_manifest.json")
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
        safe_name = candidate

        buf = np.zeros((max_len, 2), dtype=np.float64)
        if len(arr) > 0:
            buf[: len(arr)] = arr[:, :2]
        cleaned = apply_silent_windows(buf, silent_windows=silent_windows, sr=sr, fade_sec=0.15)
        cleaned_stems[safe_name] = cleaned
        master_sum += cleaned

    bus_gain = compute_master_limiter_gain(master_sum, ceiling_db=ceiling_db, knee_ratio=knee_ratio, oversample=8)
    master_limited = np.clip(master_sum * bus_gain[:, None], -ceiling, ceiling)
    master_path = os.path.join(stem_dir, "master_mix.wav")
    write_wav_16bit(master_path, master_limited, sr=sr)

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
    for safe_name, post in post_stems.items():
        scaled_stem = np.clip(post * headroom_scale, -ceiling, ceiling)
        out_path = os.path.join(stem_dir, f"{safe_name}.wav")
        write_wav_16bit(out_path, scaled_stem, sr=sr)
        disk_buf = load_wav_stereo(out_path, target_sr=sr)
        disk_sum += disk_buf
        tp_db = lin_to_db(estimate_true_peak_linear(disk_buf, oversample=8))
        rms_db = lin_to_db(float(np.sqrt(np.mean(disk_buf ** 2)))) if len(disk_buf) > 0 else -120.0
        stem_reports[safe_name] = {
            "file": f"{safe_name}.wav",
            "gainDb": 0.0,
            "truePeakDbtp": round(tp_db, 3),
            "rmsDbfs": round(rms_db, 3),
        }

    master_disk = load_wav_stereo(master_path, target_sr=sr)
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
    manifest_path = os.path.join(stem_dir, "stems_manifest.json")
    with open(manifest_path, "w", encoding="utf-8", newline="\n") as mf:
        json.dump(manifest, mf, ensure_ascii=False, indent=2)
        mf.write("\n")

    new_norm_files = {os.path.normcase(f"{name}.wav") for name in cleaned_stems}
    stem_dir_abs = os.path.abspath(stem_dir)
    for old_file in prev_stem_files:
        old_base = os.path.basename(old_file)
        if not old_base.lower().endswith(".wav") or old_base.lower() == "master_mix.wav":
            continue
        if os.path.normcase(old_base) in new_norm_files:
            continue
        old_path = os.path.abspath(os.path.join(stem_dir_abs, old_base))
        if os.path.dirname(old_path) == stem_dir_abs and os.path.isfile(old_path):
            os.remove(old_path)

    return manifest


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
    sr = int(manifest.get("sampleRate", SAMPLE_RATE))
    remix_gain = float(manifest.get("remixLinearGain", 1.0))
    stems_meta = manifest.get("stems", {})
    if not isinstance(stems_meta, dict) or len(stems_meta) == 0:
        raise ValueError("stems_manifest.json contains no stems entries")

    acc: Optional[np.ndarray] = None
    for info in stems_meta.values():
        stem_file = os.path.join(stem_dir, str(info["file"]))
        buf = load_wav_stereo(stem_file, target_sr=sr)
        if acc is None:
            acc = np.zeros_like(buf)
        elif len(buf) > len(acc):
            padded = np.zeros_like(buf)
            padded[: len(acc)] = acc
            acc = padded
        acc[: len(buf)] += buf
    assert acc is not None
    reconstructed = np.clip(acc * remix_gain, -1.0, 1.0)

    master_file = os.path.join(stem_dir, str(manifest.get("master", {}).get("file", "master_mix.wav")))
    if not os.path.isfile(master_file):
        raise FileNotFoundError(f"Missing master mix WAV: {master_file}")
    master_wav = load_wav_stereo(master_file, target_sr=sr)
    max_diff = float(np.max(np.abs(reconstructed - master_wav))) if len(master_wav) == len(reconstructed) else 1.0
    return reconstructed, sr, max_diff


def _sanitize_report_wav_path(wav_path: Optional[str], report_path: str) -> Optional[str]:
    if wav_path is None:
        return None
    rep_dir = os.path.dirname(os.path.abspath(report_path))
    abs_wav = os.path.abspath(wav_path)
    try:
        rel = os.path.relpath(abs_wav, rep_dir)
    except ValueError:
        return os.path.basename(abs_wav)
    posix_rel = rel.replace("\\", "/")
    if posix_rel == ".." or posix_rel.startswith("../") or os.path.isabs(posix_rel):
        return os.path.basename(abs_wav)
    return posix_rel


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
    wav_path: Optional[str] = None,
    expected_sr: int = SAMPLE_RATE,
    expected_channels: int = 2,
    expected_bits: int = 16,
    min_duration_sec: Optional[float] = None,
    oversample: int = 8,
    report_path: Optional[str] = None,
) -> bool:
    """
    Gate 3 音频母带硬门禁核验（零误放行）：
    - 校验原始 WAV 头参数（采样率/声道/位深/截断），并强制加载磁盘 WAV 实测波形（禁止内存数组覆盖磁盘超峰 WAV）；
    - 同时传入 wav_path 与 stereo 时校验长度与波形一致性，任一超限均阻断；
    - 拦截 NaN/Inf、过短时长或未覆盖到的 scene_markers / silent_windows，并支持导出可复验 JSON 审计报告。
    """
    ok = True
    wav_sha256: Optional[str] = None
    in_memory_consistent: Optional[bool] = None
    hdr: Optional[Dict[str, int]] = None
    audit_buf = stereo

    if wav_path is not None:
        try:
            hdr = inspect_wav_file(wav_path)
            wav_sha256 = _sha256_file(wav_path)
            raw_ch = int(hdr["channels"])
            raw_sr = int(hdr["sampleRate"])
            raw_bits = int(hdr["bitsPerSample"])
            if raw_sr != expected_sr:
                print(f"  [FAIL] Source WAV sampleRate {raw_sr}Hz != expected {expected_sr}Hz", file=sys.stderr)
                ok = False
            if raw_ch != expected_channels:
                print(f"  [FAIL] Source WAV channels {raw_ch} != expected {expected_channels}", file=sys.stderr)
                ok = False
            if raw_bits < expected_bits:
                print(f"  [FAIL] Source WAV bits {raw_bits} < expected {expected_bits}", file=sys.stderr)
                ok = False
            disk_stereo = load_wav_stereo(wav_path, target_sr=raw_sr)
        except Exception as exc:
            print(f"  [FAIL] Failed to inspect/load WAV header: {exc}", file=sys.stderr)
            print("GATE3_AUDIO_PASS=0")
            return False

        if stereo is not None:
            in_memory_consistent = True
            if sr != raw_sr or len(stereo) != len(disk_stereo):
                in_memory_consistent = False
                ok = False
                print(
                    f"  [FAIL] In-memory stereo (sr={sr}, len={len(stereo)}) does not match wav_path (sr={raw_sr}, len={len(disk_stereo)})!",
                    file=sys.stderr,
                )
            elif not np.all(np.isfinite(stereo)):
                in_memory_consistent = False
                ok = False
                print("  [FAIL] In-memory stereo contains NaN/Inf alongside wav_path!", file=sys.stderr)
            else:
                wave_diff = float(np.max(np.abs(stereo - disk_stereo)))
                if wave_diff > 0.005:
                    in_memory_consistent = False
                    ok = False
                    print(
                        f"  [FAIL] In-memory stereo diverges from wav_path waveform (maxDiff={wave_diff:.4f} > 0.005)!",
                        file=sys.stderr,
                    )
        sr = raw_sr
        audit_buf = disk_stereo

    if audit_buf is None or len(audit_buf) == 0:
        print("  [FAIL] Empty audio buffer.", file=sys.stderr)
        print("GATE3_AUDIO_PASS=0")
        return False

    if sr != expected_sr:
        print(f"  [FAIL] Effective sampleRate {sr}Hz != expected {expected_sr}Hz", file=sys.stderr)
        ok = False

    if not np.all(np.isfinite(audit_buf)):
        print("  [FAIL] Audio buffer contains NaN or Inf values!", file=sys.stderr)
        print("GATE3_AUDIO_PASS=0")
        return False

    total_dur = len(audit_buf) / float(sr)
    if min_duration_sec is not None and total_dur + 1e-4 < min_duration_sec:
        print(f"  [FAIL] Audio duration {total_dur:.3f}s < required {min_duration_sec:.3f}s", file=sys.stderr)
        ok = False

    sample_peak_lin = float(np.max(np.abs(audit_buf)))
    true_peak_lin = estimate_true_peak_linear(audit_buf, oversample=oversample)
    if wav_path is not None and stereo is not None and len(stereo) > 0 and np.all(np.isfinite(stereo)):
        mem_tp_lin = estimate_true_peak_linear(stereo, oversample=oversample)
        true_peak_lin = max(true_peak_lin, mem_tp_lin)
        sample_peak_lin = max(sample_peak_lin, float(np.max(np.abs(stereo))))
    total_peak = lin_to_db(sample_peak_lin)
    total_tp = lin_to_db(true_peak_lin)
    total_rms = lin_to_db(float(np.sqrt(np.mean(audit_buf ** 2))))
    print(
        f"[Gate 3] Master Summary: sr={sr}Hz, dur={total_dur:.2f}s, "
        f"RMS={total_rms:.2f} dBFS, SamplePeak={total_peak:.2f} dBFS, TruePeak({oversample}x)={total_tp:.2f} dBTP"
    )

    if total_peak > max_peak_db + 0.05 or total_tp > max_peak_db + 0.05:
        print(
            f"  [FAIL] Master Peak (sample={total_peak:.2f} dBFS, true={total_tp:.2f} dBTP) "
            f"exceeds ceiling {max_peak_db:.2f}!",
            file=sys.stderr,
        )
        ok = False

    for name, s_sec, e_sec in scene_markers:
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
        seg_rms = lin_to_db(float(np.sqrt(np.mean(seg ** 2))))
        seg_peak = lin_to_db(float(np.max(np.abs(seg))))
        print(f"  Scene '{name}' ({s_sec:.1f}s-{e_sec:.1f}s): RMS={seg_rms:.2f} dBFS, Peak={seg_peak:.2f} dBFS")

    for idx, (s_sec, e_sec) in enumerate(silent_windows):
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
        s_rms = lin_to_db(float(np.sqrt(np.mean(seg ** 2))))
        status = "PASS" if s_rms <= max_silent_rms_db else "FAIL"
        print(f"  Silent Window #{idx+1} ({s_sec:.2f}s-{e_sec:.2f}s): RMS={s_rms:.2f} dBFS [{status}]")
        if s_rms > max_silent_rms_db:
            ok = False

    if report_path is not None:
        os.makedirs(os.path.dirname(os.path.abspath(report_path)), exist_ok=True)
        rep = {
            "version": "3.16.0",
            "wavPath": _sanitize_report_wav_path(wav_path, report_path),
            "wavSha256": wav_sha256,
            "sampleRate": sr,
            "channels": int(hdr["channels"]) if hdr is not None else expected_channels,
            "bitsPerSample": int(hdr["bitsPerSample"]) if hdr is not None else expected_bits,
            "durationSec": round(total_dur, 4),
            "rmsDbfs": round(total_rms, 3),
            "samplePeakDbfs": round(total_peak, 3),
            "truePeakDbtp": round(total_tp, 3),
            "oversample": oversample,
            "inMemoryConsistent": in_memory_consistent,
            "pass": ok,
        }
        with open(report_path, "w", encoding="utf-8", newline="\n") as rf:
            json.dump(rep, rf, ensure_ascii=False, indent=2)
            rf.write("\n")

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
        )
        if not all_ok:
            print(
                f"[FAIL] Flags: g3={g3_ok}, rep={report_ok}, imp={impulse_preserved}, lim={limiter_ok}, tp={true_peak_ok}, "
                f"n8k={neg_8k_blocked}, n1ms={neg_1ms_blocked}, trunc={trunc_rejected}, surr={surround_ok}, "
                f"corr={corr_loop_ok}, pan={pan_ok}, off={offset_ok}, beat={beat_ok}, duck={impact_duck_ok}, stems={stems_ok}",
                file=sys.stderr,
            )
            return 1
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="纯码影业离线 48kHz 音频母带、SRT 同步、节拍提取与分轨导出引擎 (v3.16.0)")
    parser.add_argument("--self-test", action="store_true", help="运行端到端混音、真峰值、多声道、负例与分轨自测")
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

    if args.self_test:
        return run_self_test()
    if args.extract_beats:
        if not math.isfinite(args.fps) or args.fps <= 0.0:
            parser.error("--fps must be a positive finite number")
        stereo = load_wav_stereo(args.extract_beats)
        data = extract_audio_beats(stereo, fps=args.fps, min_beat_gap_sec=args.min_beat_gap, threshold_ratio=args.threshold)
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False)
            f.write("\n")
        print(f"BEAT_JSON_WRITTEN={args.out} (frames={data['totalFrames']}, beats={len(data['beatsSec'])}, bpm={data['bpmEstimate']}, backend={data['filterBackend']})")
        return 0
    if args.export_stems:
        stems: Dict[str, np.ndarray] = {}
        for name, wav_p in [("dialogue", args.dialogue), ("music", args.music), ("foley", args.foley), ("ambience", args.ambience)]:
            if wav_p:
                stems[name] = load_wav_stereo(wav_p)
        if not stems:
            print("[FAIL] --export-stems requires at least one stem input (--dialogue / --music / --foley / --ambience).", file=sys.stderr)
            return 1
        manifest = export_audio_stems(args.export_stems, stems, ceiling_db=args.ceiling_db)
        print(f"STEMS_EXPORTED={args.export_stems} ({len(stems)} stems, masterTP={manifest['master']['truePeakDbtp']} dBTP)")
        return 0

    print("纯码影业离线 48kHz 音频母带与节拍提取引擎 (v3.16.0)")
    print("  自测环境与全链路：python audio-mastering-template.py --self-test")
    print("  提取音频节拍包络：python audio-mastering-template.py --extract-beats score.wav --out src/beats.json --fps 30")
    print("  导出可编辑音频分轨：python audio-mastering-template.py --export-stems out/stems --dialogue voice.wav --music score.wav --foley sfx.wav")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
