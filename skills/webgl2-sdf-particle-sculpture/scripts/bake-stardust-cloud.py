#!/usr/bin/env python3
"""
纯码影业 · 通用微米星尘雕塑离线烘焙与「零残影闭合双壳 3D 重构」工具（v3.29.2）
输出标准 8-float 小端二进制 .bin（适配 StardustSculptureCanvas.tsx）：
  [x, y, z, size, brightness, edgeWeight, seed, wispMask]

核心特性：
1. 非锐化掩膜局部对比锐化（保住五官、眼神、衣褶、手指与道具微雕肌理，告别模糊棉絮）；
2. 自动底座/白边条检测剥离（--strip-plinth）与脚底基准 Y 锁地（--foot-y），多阶段动作零漂移；
3. 真解剖局部半宽闭合双壳 3D 重构（--double-shell）：
   - 严格保证所有轮廓边缘 R_true(x, y) == 0（正反面在轮廓处无缝闭合为单刃，绝不裂成双层残影）；
   - 四肢按真实局部半宽呈圆柱横截面（绝不按整体最大宽度过度膨大）；
   - 背面与侧面弯曲过渡带采用统一深暗阴影（edge=0，绝不复制正面亮部高光与线条），支持 ±24° 立体环绕零重影！
4. 内置 --self-test 自动化回归自验。
"""

from __future__ import annotations

import argparse
import math
import os
import shutil
import sys
import tempfile
import numpy as np

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _require_imaging_deps():
    try:
        from PIL import Image, ImageOps
        from scipy.ndimage import (
            binary_closing,
            binary_fill_holes,
            distance_transform_edt,
            find_objects,
            gaussian_filter,
            label,
            sobel,
        )
    except ImportError as exc:
        raise RuntimeError(
            "bake-stardust-cloud.py requires Pillow and scipy. Install with: pip install Pillow scipy"
        ) from exc
    return (
        Image,
        ImageOps,
        binary_closing,
        binary_fill_holes,
        distance_transform_edt,
        find_objects,
        gaussian_filter,
        label,
        sobel,
    )


def parse_focus_boxes(spec: str | None) -> list[tuple[float, float, float, float]]:
    if not spec:
        return []
    boxes: list[tuple[float, float, float, float]] = []
    for part in spec.split(";"):
        part = part.strip()
        if not part:
            continue
        vals = [float(v.strip()) for v in part.split(",")]
        if len(vals) != 4 or not all(np.isfinite(vals)):
            raise ValueError(f"Expected 4 finite numbers x0,y0,x1,y1 in focus box, got {part!r}")
        if vals[0] >= vals[2] or vals[1] >= vals[3]:
            raise ValueError(f"Focus box must satisfy x0 < x1 and y0 < y1, got {part!r}")
        boxes.append((vals[0], vals[1], vals[2], vals[3]))
    return boxes


def _paths_refer_to_same_file(path_a: str, path_b: str) -> bool:
    abs_a = os.path.abspath(path_a)
    abs_b = os.path.abspath(path_b)
    if os.path.normcase(abs_a) == os.path.normcase(abs_b):
        return True
    if os.path.normcase(os.path.realpath(abs_a)) == os.path.normcase(os.path.realpath(abs_b)):
        return True
    if os.path.exists(abs_a) and os.path.exists(abs_b):
        try:
            return os.path.samefile(abs_a, abs_b)
        except OSError:
            return False
    return False


def _is_int_not_bool(val: object) -> bool:
    return not isinstance(val, bool) and isinstance(val, (int, np.integer))


def _is_finite_real_not_bool(val: object) -> bool:
    return not isinstance(val, bool) and isinstance(val, (int, float, np.number)) and math.isfinite(float(val))


def bake_stardust_cloud(
    input_path: str,
    output_path: str,
    total_points: int = 180000,
    target_height: float = 2.0,
    center_x: float = 0.0,
    center_y: float = 0.0,
    foot_y: float | None = None,
    depth_scale: float = 0.34,
    double_shell: bool = False,
    max_radius: float = 0.135,
    wisp_ratio: float = 0.0,
    luma_floor: float = 0.035,
    luma_gamma: float = 1.0,
    sharpen: float = 0.55,
    strip_plinth: bool = False,
    plinth_width_frac: float = 0.28,
    plinth_pad_px: int = 8,
    mirror_x: bool = False,
    max_dim: int = 1920,
    seed: int = 202501,
    fill_holes: bool = False,
    stratified_grid: bool = False,
    focus_boxes: list[tuple[float, float, float, float]] | None = None,
) -> dict:
    if not _is_int_not_bool(total_points):
        raise ValueError(f"total_points (--points) must be an integer (not bool), got {total_points!r}")
    if not stratified_grid and int(total_points) <= 0:
        raise ValueError(f"total_points (--points) must be > 0 in --random-sample mode, got {total_points!r}")
    if stratified_grid and int(total_points) < 0:
        raise ValueError(f"total_points (--points) must be >= 0, got {total_points!r}")
    total_points = int(total_points)
    if not _is_finite_real_not_bool(target_height) or float(target_height) <= 0.0:
        raise ValueError(f"target_height (--height) must be finite and > 0, got {target_height!r}")
    target_height = float(target_height)
    if not _is_finite_real_not_bool(luma_gamma) or float(luma_gamma) <= 0.0:
        raise ValueError(f"luma_gamma (--gamma) must be finite and > 0, got {luma_gamma!r}")
    luma_gamma = float(luma_gamma)
    if not _is_finite_real_not_bool(depth_scale) or float(depth_scale) < 0.0:
        raise ValueError(f"depth_scale (--depth) must be finite and >= 0, got {depth_scale!r}")
    depth_scale = float(depth_scale)
    if not _is_finite_real_not_bool(max_radius) or float(max_radius) <= 0.0:
        raise ValueError(f"max_radius (--max-radius) must be finite and > 0, got {max_radius!r}")
    max_radius = float(max_radius)
    if not _is_finite_real_not_bool(wisp_ratio) or not (0.0 <= float(wisp_ratio) <= 1.0):
        raise ValueError(f"wisp_ratio (--wisp) must be finite and in [0, 1], got {wisp_ratio!r}")
    wisp_ratio = float(wisp_ratio)
    if not _is_finite_real_not_bool(center_x) or not _is_finite_real_not_bool(center_y):
        raise ValueError(f"center_x/center_y must be finite non-bool numbers, got ({center_x!r}, {center_y!r})")
    center_x = float(center_x)
    center_y = float(center_y)
    if foot_y is not None:
        if not _is_finite_real_not_bool(foot_y):
            raise ValueError(f"foot_y must be finite non-bool number or None, got {foot_y!r}")
        foot_y = float(foot_y)
    if not _is_finite_real_not_bool(luma_floor) or not (0.0 <= float(luma_floor) <= 1.0):
        raise ValueError(f"luma_floor (--floor) must be finite and in [0.0, 1.0], got {luma_floor!r}")
    luma_floor = float(luma_floor)
    if not _is_finite_real_not_bool(sharpen) or float(sharpen) < 0.0:
        raise ValueError(f"sharpen (--sharpen) must be finite and >= 0.0, got {sharpen!r}")
    sharpen = float(sharpen)
    if not _is_finite_real_not_bool(plinth_width_frac) or not (0.0 <= float(plinth_width_frac) <= 1.0):
        raise ValueError(f"plinth_width_frac must be finite and in [0.0, 1.0], got {plinth_width_frac!r}")
    plinth_width_frac = float(plinth_width_frac)
    if not _is_int_not_bool(plinth_pad_px) or int(plinth_pad_px) < 0:
        raise ValueError(f"plinth_pad_px must be a non-negative integer, got {plinth_pad_px!r}")
    plinth_pad_px = int(plinth_pad_px)
    if focus_boxes:
        for bx in focus_boxes:
            if (
                len(bx) != 4
                or not all(_is_finite_real_not_bool(v) for v in bx)
                or float(bx[0]) >= float(bx[2])
                or float(bx[1]) >= float(bx[3])
            ):
                raise ValueError(f"focus_boxes contains invalid coordinates: {bx!r}")
    if not _is_int_not_bool(max_dim) or int(max_dim) < 16:
        raise ValueError(f"max_dim (--max-dim) must be an integer >= 16, got {max_dim!r}")
    max_dim = int(max_dim)
    if not _is_int_not_bool(seed) or int(seed) < 0:
        raise ValueError(f"seed (--seed) must be a non-negative integer, got {seed!r}")
    seed = int(seed)
    if not isinstance(output_path, str) or not output_path.strip():
        raise ValueError(f"output_path must be a non-empty file path, got {output_path!r}")
    if os.path.isdir(os.path.abspath(output_path)):
        raise ValueError(f"output_path points to an existing directory: {output_path!r}")
    if _paths_refer_to_same_file(input_path, output_path):
        raise ValueError(f"Refusing to overwrite input image ({input_path!r}) with output_path ({output_path!r})")

    (
        Image,
        ImageOps,
        binary_closing,
        binary_fill_holes,
        distance_transform_edt,
        find_objects,
        gaussian_filter,
        label,
        sobel,
    ) = _require_imaging_deps()
    with Image.open(input_path) as raw_img:
        img_t = ImageOps.exif_transpose(raw_img)
        if img_t.mode in ("I;16", "I;16L", "I;16B", "I;16N"):
            arr16 = np.asarray(img_t, dtype=np.float32)
            img = Image.fromarray(np.clip(arr16 / 257.0, 0.0, 255.0).astype(np.uint8)).convert("RGBA")
        elif img_t.mode == "I":
            arr_i = np.asarray(img_t, dtype=np.float32)
            max_i = float(arr_i.max()) if arr_i.size > 0 else 255.0
            scale_div = 65535.0 if (0.0 <= float(arr_i.min()) and 255.0 < max_i <= 65535.0) else max(255.0, max_i)
            img = Image.fromarray(np.clip((arr_i / scale_div) * 255.0, 0.0, 255.0).astype(np.uint8)).convert("RGBA")
        elif img_t.mode == "F":
            arr_f = np.asarray(img_t, dtype=np.float32)
            finite_mask = np.isfinite(arr_f)
            max_f = float(arr_f[finite_mask].max()) if np.any(finite_mask) else 1.0
            clean_f = np.nan_to_num(arr_f, nan=0.0, posinf=max(1.0, max_f), neginf=0.0)
            scaled_f = (clean_f / max(1.0, max_f)) * 255.0 if max_f > 1.0 + 1e-3 else clean_f * 255.0
            img = Image.fromarray(np.clip(scaled_f, 0.0, 255.0).astype(np.uint8)).convert("RGBA")
        else:
            img = img_t.convert("RGBA")
    w0, h0 = img.size
    if max(w0, h0) > max_dim:
        sc = max_dim / max(w0, h0)
        img = img.resize((max(1, int(round(w0 * sc))), max(1, int(round(h0 * sc)))), Image.Resampling.LANCZOS)

    arr_rgba = np.asarray(img, dtype=np.float32) / 255.0
    h, w, _ = arr_rgba.shape
    alpha = np.clip(arr_rgba[:, :, 3], 0.0, 1.0)
    rgb_premul = arr_rgba[:, :, :3] * alpha[:, :, None]

    has_transparency = bool(np.any(alpha <= 0.20) and np.any(alpha > 0.20))
    luma = 0.299 * rgb_premul[:, :, 0] + 0.587 * rgb_premul[:, :, 1] + 0.114 * rgb_premul[:, :, 2]

    if has_transparency:
        alpha_fg = alpha > 0.20
        luma_clean = np.where(alpha > 0.05, luma, 0.0)
        fg_luma_p90 = float(np.percentile(luma_clean[alpha_fg], 90))
        if fg_luma_p90 < 0.20:
            luma_clean = np.where(alpha_fg, np.maximum(luma_clean, 0.55 * alpha), luma_clean)
        else:
            luma_clean = np.where(alpha_fg, np.maximum(luma_clean, 0.08 * alpha), luma_clean)
        mask = alpha_fg | ((luma_clean > luma_floor) & (alpha > 0.08))
    else:
        bh = min(12, max(1, h // 8))
        bw = min(12, max(1, w // 8))
        border_parts = []
        if h > bh * 2:
            border_parts.append(luma[:bh, :].ravel())
        if w > bw * 2:
            border_parts.extend([luma[:, :bw].ravel(), luma[:, -bw:].ravel()])
        border = np.concatenate(border_parts) if border_parts else np.array([0.0], dtype=luma.dtype)
        bg_noise = float(np.percentile(border, 60))
        luma_clean = np.clip((luma - bg_noise * 1.15) / max(1e-4, 1.0 - bg_noise * 1.15), 0.0, 1.0)
        # 双阈值滞后 + 外框泛洪保护：保留与亮部躯干相连的背光深暗衣褶/裤腿/拐杖/岩台，同时排斥画幅边缘连通真黑背景与纯黑镂空负空间
        strong_fg = luma_clean > luma_floor
        shadow_floor = min(luma_floor * 0.22, 0.0075)
        bg_seed = np.zeros((h, w), dtype=bool)
        bg_seed[0, :] = True
        bg_seed[-1, :] = True
        bg_seed[:, 0] = True
        bg_seed[:, -1] = True
        pure_dark = luma_clean <= shadow_floor
        lbl_dark, _ = label(pure_dark)
        outer_lbls = np.unique(lbl_dark[bg_seed & pure_dark])
        outer_bg = np.isin(lbl_dark, outer_lbls[outer_lbls > 0])
        weak_fg = (~outer_bg) & (luma_clean > shadow_floor)
        lbl_weak, _ = label(weak_fg)
        keep_lbls = np.unique(lbl_weak[strong_fg & weak_fg])
        mask = strong_fg | np.isin(lbl_weak, keep_lbls[keep_lbls > 0])
        luma_clean = np.where(mask, np.maximum(luma_clean, 0.065), 0.0)

    plinth_cut_row = None
    if strip_plinth:
        row_cnt = np.count_nonzero(mask, axis=1)
        for r in range(int(h * 0.84), h):
            if row_cnt[r] > w * plinth_width_frac:
                plinth_cut_row = max(0, r - plinth_pad_px)
                mask[plinth_cut_row:, :] = False
                luma_clean[plinth_cut_row:, :] = 0.0
                break

    # 剔除暗底远端微米孤立噪点（避免单个孤立火星拉偏包围盒与 --foot-y），同时保留离体部件/断笔笔画
    lbl_fg, n_fg = label(mask)
    if n_fg > 1:
        counts = np.bincount(lbl_fg.ravel())
        counts[0] = 0
        max_fg_area = int(counts.max())
        noise_area_thresh = min(max(9, int(0.00015 * h * w)), max(1, max_fg_area // 50))
        keep_ids = np.flatnonzero(counts >= noise_area_thresh)
        if len(keep_ids) > 0:
            mask = np.isin(lbl_fg, keep_ids)
            luma_clean = np.where(mask, luma_clean, 0.0)

    ys, xs = np.nonzero(mask)
    if len(xs) < 100:
        raise RuntimeError(f"Foreground mask too small ({len(xs)} px) in {input_path}")

    y0, y1 = max(0, int(ys.min()) - 2), min(h - 1, int(ys.max()) + 2)
    x0, x1 = max(0, int(xs.min()) - 2), min(w - 1, int(xs.max()) + 2)
    luma_crop = luma_clean[y0 : y1 + 1, x0 : x1 + 1]
    alpha_crop = alpha[y0 : y1 + 1, x0 : x1 + 1]
    raw_crop_mask = mask[y0 : y1 + 1, x0 : x1 + 1]
    ch, cw = luma_crop.shape
    if min(ch, cw) >= 3:
        closed = binary_closing(raw_crop_mask, iterations=1)
        if not np.any(closed):
            closed = raw_crop_mask.copy()
    else:
        closed = raw_crop_mask.copy()
    if fill_holes:
        mask_crop = binary_fill_holes(closed)
    else:
        filled = binary_fill_holes(closed)
        holes = filled & (~closed)
        mask_crop = closed.copy()
        if np.any(holes):
            labeled_holes, n_holes = label(holes)
            hole_slices = find_objects(labeled_holes)
            min_hole_area = max(16, int(0.0012 * ch * cw))
            hole_bg_thresh = luma_floor if has_transparency else min(luma_floor * 0.25, 0.008)
            for hid in range(1, n_holes + 1):
                sl = hole_slices[hid - 1]
                if sl is None:
                    continue
                sub_comp = labeled_holes[sl] == hid
                area = int(np.count_nonzero(sub_comp))
                is_bg_luma = float(np.percentile(luma_crop[sl][sub_comp], 90)) <= hole_bg_thresh
                is_low_alpha = has_transparency and float(np.percentile(alpha_crop[sl][sub_comp], 90)) <= 0.20
                if area >= min_hole_area and (is_bg_luma or is_low_alpha):
                    continue
                mask_crop[sl][sub_comp] = True

    p99 = max(0.08, float(np.percentile(luma_crop[mask_crop], 99.2)))
    luma_norm = np.clip(luma_crop / p99, 0.0, 1.0)
    if sharpen > 0.001:
        blur = gaussian_filter(luma_norm, sigma=max(1.2, min(ch, cw) * 0.0042))
        luma_norm = np.clip(luma_norm + (luma_norm - blur) * sharpen, 0.0, 1.0)
    if luma_gamma != 1.0:
        luma_norm = np.power(luma_norm, luma_gamma)
    luma_norm = np.where(mask_crop, luma_norm, 0.0).astype(np.float32)

    world_per_px = target_height / max(1.0, float(ch - 1))
    cx_px = (cw - 1) * 0.5
    cy_px = (ch - 1) * 0.5

    dist_px = distance_transform_edt(mask_crop).astype(np.float32)
    dist_max = max(1.0, float(dist_px.max()))

    luma_soft = gaussian_filter(luma_norm, sigma=0.65)
    gx = sobel(luma_soft, axis=1)
    gy = sobel(luma_soft, axis=0)
    grad = np.hypot(gx, gy)
    grad_p98 = max(1e-4, float(np.percentile(grad[mask_crop], 98.5)))
    grad_norm = np.clip(grad / grad_p98, 0.0, 1.0) * mask_crop
    rim_prox = np.exp(-dist_px / max(3.5, min(ch, cw) * 0.014)) * mask_crop
    ridge_map = np.clip(grad_norm * 0.84 + rim_prox * np.sqrt(np.clip(luma_norm, 0.0, 1.0)) * 0.44, 0.0, 1.0)

    # Depth field: either single-surface relief or zero-ghosting true-anatomy closed double-shell
    if double_shell:
        dist_w = dist_px * world_per_px
        u_r = np.clip(dist_w / max(1e-4, max_radius), 0.0, 1.0)
        hemi = np.sqrt(np.clip(2.0 * u_r - u_r * u_r, 0.0, 1.0))
        edge_taper = np.clip(dist_px / 6.0, 0.0, 1.0)
        relief_local = gaussian_filter(luma_norm, sigma=2.0) * 0.018 * edge_taper
        r_true = np.where(
            mask_crop,
            gaussian_filter(hemi * max_radius, sigma=1.6) * edge_taper + relief_local,
            0.0,
        ).astype(np.float32)
    else:
        dist_smooth = gaussian_filter((dist_px / dist_max) ** 0.58, sigma=max(1.8, min(ch, cw) * 0.012))
        luma_relief = gaussian_filter(luma_norm, sigma=max(1.2, min(ch, cw) * 0.007))
        depth_field = ((dist_smooth * 0.66 + luma_relief * 0.34) * depth_scale - depth_scale * 0.28).astype(np.float32)

    rng = np.random.default_rng(seed)

    def map_xy(px_f: np.ndarray, py_f: np.ndarray):
        dx = -(px_f - cx_px) if mirror_x else (px_f - cx_px)
        wx = dx * world_per_px + center_x
        if foot_y is not None:
            wy = ((ch - 1) - py_f) * world_per_px + foot_y
        else:
            wy = (cy_px - py_f) * world_per_px + center_y
        return wx.astype(np.float32), wy.astype(np.float32)

    def build_front_points(
        py_f: np.ndarray,
        px_f: np.ndarray,
        jx: np.ndarray,
        jy: np.ndarray,
        size_lo: float,
        size_hi: float,
        focus_fine: bool = False,
    ) -> np.ndarray:
        n_pts = len(px_f)
        if n_pts == 0:
            return np.zeros((0, 8), dtype=np.float32)
        wx, wy = map_xy(px_f + jx, py_f + jy)
        piy = np.clip(py_f.astype(np.int32), 0, ch - 1)
        pix = np.clip(px_f.astype(np.int32), 0, cw - 1)
        lum_v = luma_norm[piy, pix].copy()
        edge_v = ridge_map[piy, pix].copy()
        p_seed = rng.uniform(0.0, 1.0, size=n_pts).astype(np.float32)
        if double_shell:
            wz = r_true[piy, pix] + rng.normal(0.0, 0.004, size=n_pts).astype(np.float32)
        else:
            wz = depth_field[piy, pix] + rng.normal(0.0, depth_scale * 0.026, size=n_pts).astype(np.float32)
        base_sz = rng.uniform(size_lo, size_hi, size=n_pts).astype(np.float32)
        if focus_fine:
            sizes = base_sz
        else:
            sizes = base_sz * (0.82 + 0.26 * np.clip(lum_v + edge_v * 0.35, 0.0, 1.0))

        out = np.empty((n_pts, 8), dtype=np.float32)
        out[:, 0] = wx
        out[:, 1] = wy
        out[:, 2] = wz
        out[:, 3] = sizes
        out[:, 4] = lum_v
        out[:, 5] = edge_v
        out[:, 6] = p_seed
        out[:, 7] = 0.0
        return out

    def sample_layer(weight_2d: np.ndarray, n_pts: int, mode: str) -> np.ndarray:
        flat = weight_2d.ravel().astype(np.float64)
        s = flat.sum()
        if s <= 0 or n_pts <= 0:
            return np.zeros((0, 8), dtype=np.float32)
        idx = rng.choice(flat.size, size=n_pts, replace=True, p=flat / s)
        py = (idx // cw).astype(np.float32)
        px = (idx % cw).astype(np.float32)

        jx = rng.uniform(-0.42, 0.42, size=n_pts).astype(np.float32)
        jy = rng.uniform(-0.42, 0.42, size=n_pts).astype(np.float32)
        if mode == "front":
            return build_front_points(py, px, jx, jy, 0.76, 1.34 if not double_shell else 1.32)

        wx, wy = map_xy(px + jx, py + jy)
        piy = np.clip(py.astype(np.int32), 0, ch - 1)
        pix = np.clip(px.astype(np.int32), 0, cw - 1)
        lum_v = luma_norm[piy, pix].copy()
        edge_v = ridge_map[piy, pix].copy()
        p_seed = rng.uniform(0.0, 1.0, size=n_pts).astype(np.float32)

        if double_shell:
            rad = r_true[piy, pix]
            if mode == "back_shadow":
                t_back = rng.uniform(0.0, 1.0, size=n_pts).astype(np.float32)
                wz = -rad * np.power(t_back, 0.65) + rng.normal(0.0, 0.005, size=n_pts).astype(np.float32)
                flank = 1.0 - t_back
                lum_v = np.clip(0.08 + 0.16 * flank * (0.4 + 0.6 * lum_v), 0.0, 0.26).astype(np.float32)
                edge_v = np.zeros(n_pts, dtype=np.float32)
                sizes = rng.uniform(0.84, 1.38, size=n_pts).astype(np.float32)
                wisp_m = np.zeros(n_pts, dtype=np.float32)
            else:
                wz = rng.normal(0.0, 0.025, size=n_pts).astype(np.float32)
                sizes = rng.uniform(0.88, 1.60, size=n_pts).astype(np.float32)
                wisp_m = rng.uniform(0.05, 0.99, size=n_pts).astype(np.float32)
        else:
            base_z = depth_field[piy, pix]
            z_jit = rng.normal(0.0, depth_scale * 0.10, size=n_pts).astype(np.float32)
            wz = base_z + z_jit
            sizes = rng.uniform(0.90, 1.65, size=n_pts).astype(np.float32)
            wisp_m = rng.uniform(0.05, 0.99, size=n_pts).astype(np.float32)

        out = np.empty((n_pts, 8), dtype=np.float32)
        out[:, 0] = wx
        out[:, 1] = wy
        out[:, 2] = wz
        out[:, 3] = sizes
        out[:, 4] = lum_v
        out[:, 5] = edge_v
        out[:, 6] = p_seed
        out[:, 7] = wisp_m
        return out

    w_ridge = (ridge_map ** 1.32) * (0.18 + 0.82 * luma_norm)
    w_body = np.where(mask_crop, 0.24 + 0.76 * np.power(np.clip(luma_norm, 0.01, 1.0), 0.86), 0.0)
    w_wisp = np.where((rim_prox > 0.36) & (luma_norm > 0.18), (rim_prox ** 1.40) * (0.35 + 0.65 * luma_norm), 0.0)

    focus_mask: np.ndarray | None = None
    if focus_boxes:
        focus_mask = np.zeros_like(mask_crop, dtype=bool)
        for bx0, by0, bx1, by1 in focus_boxes:
            ix0 = max(0, min(cw, int(np.floor(min(bx0, bx1) * cw))))
            ix1 = max(0, min(cw, int(np.ceil(max(bx0, bx1) * cw))))
            iy0 = max(0, min(ch, int(np.floor(min(by0, by1) * ch))))
            iy1 = max(0, min(ch, int(np.ceil(max(by0, by1) * ch))))
            focus_mask[iy0:iy1, ix0:ix1] |= mask_crop[iy0:iy1, ix0:ix1]

    if stratified_grid:
        by, bx = np.nonzero(mask_crop)
        by_f = by.astype(np.float32)
        bx_f = bx.astype(np.float32)
        parts = [
            build_front_points(
                by_f,
                bx_f,
                rng.uniform(-0.34, 0.34, size=len(bx_f)).astype(np.float32),
                rng.uniform(-0.34, 0.34, size=len(by_f)).astype(np.float32),
                0.72,
                1.18,
            )
        ]
        if focus_mask is not None:
            fy_i, fx_i = np.nonzero(focus_mask)
            if len(fx_i) > 0:
                fy_f = fy_i.astype(np.float32)
                fx_f = fx_i.astype(np.float32)
                for ox, oy in ((-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)):
                    parts.append(
                        build_front_points(
                            fy_f,
                            fx_f,
                            (ox + rng.uniform(-0.08, 0.08, size=len(fx_f))).astype(np.float32),
                            (oy + rng.uniform(-0.08, 0.08, size=len(fy_f))).astype(np.float32),
                            0.64,
                            0.96,
                            focus_fine=True,
                        )
                    )
        n_front_tot = sum(p.shape[0] for p in parts)
        if double_shell:
            n_back = int(round(n_front_tot * 0.28))
            w_back = np.where(mask_crop & (dist_px > 2.5), 0.35 + 0.65 * (rim_prox ** 0.55), 0.0)
            parts.append(sample_layer(w_back, n_back, "back_shadow"))
        wisp_clamped = max(0.0, min(0.25, wisp_ratio))
        if wisp_clamped > 0.0:
            n_wisp = int(round(n_front_tot * (wisp_clamped / max(1e-4, 1.0 - wisp_clamped))))
            parts.append(sample_layer(w_wisp, n_wisp, "wisp"))
    else:
        if focus_mask is not None and np.any(focus_mask):
            w_ridge = np.where(focus_mask, w_ridge * 3.0, w_ridge)
            w_body = np.where(focus_mask, w_body * 3.0, w_body)

        n_wisp = int(round(total_points * max(0.0, min(0.25, wisp_ratio))))
        n_solid = total_points - n_wisp

        if double_shell:
            n_back = int(round(n_solid * 0.24))
            n_front_tot = n_solid - n_back
            n_ridge = int(round(n_front_tot * 0.48))
            n_body = n_front_tot - n_ridge
            w_back = np.where(mask_crop & (dist_px > 2.5), 0.35 + 0.65 * (rim_prox ** 0.55), 0.0)
            parts = [
                sample_layer(w_ridge, n_ridge, "front"),
                sample_layer(w_body, n_body, "front"),
                sample_layer(w_back, n_back, "back_shadow"),
                sample_layer(w_wisp, n_wisp, "wisp"),
            ]
        else:
            n_ridge = int(round(n_solid * 0.48))
            n_body = n_solid - n_ridge
            parts = [
                sample_layer(w_ridge, n_ridge, "front"),
                sample_layer(w_body, n_body, "front"),
                sample_layer(w_wisp, n_wisp, "wisp"),
            ]

    merged = np.concatenate(parts, axis=0)
    if merged.shape[0] <= 0 or not np.all(np.isfinite(merged)):
        raise RuntimeError(f"Generated invalid point cloud (count={merged.shape[0]}) for {input_path}")
    perm = rng.permutation(merged.shape[0])
    merged = np.ascontiguousarray(merged[perm], dtype="<f4")

    core = merged[merged[:, 7] <= 0.01]
    if core.shape[0] <= 0:
        raise RuntimeError(f"Generated point cloud has zero core points for {input_path}")
    stats = {
        "count": int(merged.shape[0]),
        "core_count": int(core.shape[0]),
        "crop": [int(cw), int(ch)],
        "plinth_cut_row": plinth_cut_row,
        "x_range": [float(core[:, 0].min()), float(core[:, 0].max())],
        "y_range": [float(core[:, 1].min()), float(core[:, 1].max())],
        "z_range": [float(core[:, 2].min()), float(core[:, 2].max())],
        "size_mean": float(core[:, 3].mean()),
    }

    out_abs = os.path.abspath(output_path)
    os.makedirs(os.path.dirname(out_abs), exist_ok=True)
    tmp_out = f"{out_abs}.{os.getpid()}.tmp"
    if _paths_refer_to_same_file(input_path, tmp_out):
        raise ValueError(f"Temp output path collides with input image: {tmp_out!r}")
    try:
        with open(tmp_out, "wb") as f:
            f.write(merged.tobytes())
        os.replace(tmp_out, out_abs)
    finally:
        if os.path.exists(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass
    return stats


def _self_check(cond: bool, msg: str = "self-test check failed") -> None:
    if not cond:
        raise RuntimeError(msg)


def run_self_test() -> None:
    Image, *_ = _require_imaging_deps()
    tmp = tempfile.mkdtemp(prefix="rc_bake_test_")
    try:
        # Synthesize a crisp dark-background bronze figure + bottom horizontal plinth bar
        W, H = 320, 320
        yy, xx = np.mgrid[0:H, 0:W]
        img = np.zeros((H, W, 3), dtype=np.uint8)
        # Torso + head + outstretched arm silhouette
        torso = ((xx - 160) / 36.0) ** 2 + ((yy - 165) / 68.0) ** 2 <= 1.0
        head = ((xx - 160) / 22.0) ** 2 + ((yy - 78) / 24.0) ** 2 <= 1.0
        arm = (xx >= 110) & (xx <= 165) & (yy >= 120) & (yy <= 142)
        plinth = (yy >= 278) & (yy <= 292) & (xx >= 50) & (xx <= 270)
        fig = torso | head | arm
        shade = np.clip(0.35 + 0.65 * np.cos((xx - 150) * 0.03), 0.15, 1.0)
        img[fig, 0] = (shade[fig] * 220).astype(np.uint8)
        img[fig, 1] = (shade[fig] * 175).astype(np.uint8)
        img[fig, 2] = (shade[fig] * 110).astype(np.uint8)
        img[plinth] = [140, 115, 80]

        src_png = os.path.join(tmp, "fixture.png")
        Image.fromarray(img).save(src_png)

        # 1. Single-surface bake with auto plinth strip & foot anchor
        out_single = os.path.join(tmp, "single.bin")
        s1 = bake_stardust_cloud(
            src_png, out_single, total_points=4000, target_height=1.8, foot_y=-0.84,
            strip_plinth=True, wisp_ratio=0.03, seed=42
        )
        _self_check(s1["count"] == 4000, f"Unexpected single count: {s1}")
        _self_check(s1["plinth_cut_row"] is not None and s1["plinth_cut_row"] <= 276, f"Plinth not stripped: {s1}")
        _self_check(abs(s1["y_range"][0] - (-0.84)) < 0.04, f"Foot Y anchor drift: {s1}")

        # 2. Double-shell zero-ghosting bake verification
        out_dbl = os.path.join(tmp, "double.bin")
        s2 = bake_stardust_cloud(
            src_png, out_dbl, total_points=6000, target_height=2.0, double_shell=True,
            max_radius=0.135, strip_plinth=True, wisp_ratio=0.04, seed=43
        )
        arr = np.fromfile(out_dbl, dtype="<f4").reshape(-1, 8)
        _self_check(arr.shape == (6000, 8) and np.all(np.isfinite(arr)), "Non-finite points in double-shell bin")
        back_pts = arr[(arr[:, 7] <= 0.01) & (arr[:, 2] < -0.025)]
        _self_check(len(back_pts) > 300, f"Expected back shadow shell points, got {len(back_pts)}")
        _self_check(float(back_pts[:, 5].max()) == 0.0, "Back shadow shell must have edgeWeight==0 to prevent double-contour ghosting")
        _self_check(float(back_pts[:, 4].max()) <= 0.265, f"Back shadow shell too bright ({back_pts[:,4].max():.3f})")
        _self_check(s2["z_range"][0] >= -0.18 and s2["z_range"][1] <= 0.19, f"Anatomical radius exceeded safe bounds: {s2['z_range']}")

        # 3. Black-background ring: preserve real structural negative space by default; fill only with fill_holes=True
        ring_img = np.zeros((H, W, 3), dtype=np.uint8)
        r_px = np.hypot(xx - 160.0, yy - 160.0)
        ring_mask = (r_px >= 46.0) & (r_px <= 104.0)
        ring_img[ring_mask] = [210, 170, 105]
        # Add a tiny 2x2 pinhole inside the solid ring wall that SHOULD be healed automatically
        ring_img[90:92, 160:162] = [0, 0, 0]
        ring_png = os.path.join(tmp, "ring.png")
        Image.fromarray(ring_img).save(ring_png)

        out_ring_preserve = os.path.join(tmp, "ring_preserve.bin")
        s_ring = bake_stardust_cloud(
            ring_png, out_ring_preserve, total_points=5000, target_height=2.0, double_shell=True,
            wisp_ratio=0.02, seed=44
        )
        ring_pts = np.fromfile(out_ring_preserve, dtype="<f4").reshape(-1, 8)
        ring_r_world = np.hypot(ring_pts[:, 0], ring_pts[:, 1])
        hole_thresh_w = (46.0 * (2.0 / max(1, s_ring["crop"][1] - 1))) * 0.78
        hole_pts_default = int(np.count_nonzero(ring_r_world < hole_thresh_w))
        _self_check(hole_pts_default == 0, f"Expected 0 points in preserved ring negative space, got {hole_pts_default}")

        out_ring_fill = os.path.join(tmp, "ring_fill.bin")
        bake_stardust_cloud(
            ring_png, out_ring_fill, total_points=5000, target_height=2.0, double_shell=True,
            wisp_ratio=0.02, seed=45, fill_holes=True
        )
        fill_pts = np.fromfile(out_ring_fill, dtype="<f4").reshape(-1, 8)
        fill_r_world = np.hypot(fill_pts[:, 0], fill_pts[:, 1])
        hole_pts_filled = int(np.count_nonzero(fill_r_world < hole_thresh_w))
        _self_check(hole_pts_filled > 150, f"Expected fill_holes=True to fill ring interior, got {hole_pts_filled}")

        # 4. Transparent PNG on white RGB background RGBA(255,255,255,0) with dark silhouette & transparent hole
        W2, H2 = 240, 240
        yy2, xx2 = np.mgrid[0:H2, 0:W2]
        rgba_dark = np.zeros((H2, W2, 4), dtype=np.uint8)
        rgba_dark[:, :, :3] = 255  # white RGB transparent background
        rgba_dark[:, :, 3] = 0
        r2_px = np.hypot(xx2 - 120.0, yy2 - 120.0)
        sil_mask = (r2_px >= 32.0) & (r2_px <= 84.0)
        rgba_dark[sil_mask] = [10, 10, 10, 255]  # opaque dark silhouette with hollow center
        rgba_png = os.path.join(tmp, "white_bg_transparent_dark.png")
        Image.fromarray(rgba_dark).save(rgba_png)

        out_rgba = os.path.join(tmp, "rgba_dark.bin")
        s_rgba = bake_stardust_cloud(
            rgba_png, out_rgba, total_points=3600, target_height=2.0, wisp_ratio=0.0, seed=46
        )
        rgba_pts = np.fromfile(out_rgba, dtype="<f4").reshape(-1, 8)
        _self_check(rgba_pts.shape == (3600, 8) and np.all(np.isfinite(rgba_pts)))
        _self_check(float(rgba_pts[:, 4].mean()) > 0.25, f"Dark silhouette on transparent PNG too dim: {rgba_pts[:,4].mean()}")
        rgba_hole_thresh = (32.0 * (2.0 / max(1, s_rgba["crop"][1] - 1))) * 0.75
        rgba_hole_pts = int(np.count_nonzero(np.hypot(rgba_pts[:, 0], rgba_pts[:, 1]) < rgba_hole_thresh))
        _self_check(rgba_hole_pts == 0, f"Transparent PNG hollow center should stay empty, got {rgba_hole_pts}")

        # 5. Stratified zero-hole pixel grid + 2x2 subpixel focus-box oversampling
        out_strat = os.path.join(tmp, "stratified.bin")
        s5 = bake_stardust_cloud(
            src_png, out_strat, target_height=2.0, double_shell=True,
            strip_plinth=True, wisp_ratio=0.02, seed=47,
            stratified_grid=True, focus_boxes=[(0.30, 0.04, 0.70, 0.36)],
        )
        arr_strat = np.fromfile(out_strat, dtype="<f4").reshape(-1, 8)
        _self_check(arr_strat.shape[0] > 8000 and np.all(np.isfinite(arr_strat)), f"Unexpected stratified count: {s5}")
        head_pts = arr_strat[(arr_strat[:, 7] <= 0.01) & (arr_strat[:, 2] >= 0.0) & (arr_strat[:, 1] > 0.35)]
        _self_check(len(head_pts) > 3500, f"Focus box did not densify head/face region: {len(head_pts)}")

        # 6. Deep rim-lit shadow limb retention (RGB ~ 5..8 < luma_floor=0.035 must NOT be chewed out)
        rim_img = np.zeros((240, 240, 3), dtype=np.uint8)
        rim_img[40:130, 90:150] = [195, 155, 98]   # lit upper torso
        rim_img[130:215, 102:138] = [6, 5, 4]      # deep shadowed leg/crutch (luma ~ 0.020 < 0.035)
        rim_png = os.path.join(tmp, "rim_shadow_limb.png")
        Image.fromarray(rim_img).save(rim_png)
        out_rim = os.path.join(tmp, "rim_shadow.bin")
        s_rim = bake_stardust_cloud(rim_png, out_rim, total_points=4000, target_height=2.0, foot_y=-0.95, seed=48)
        rim_pts = np.fromfile(out_rim, dtype="<f4").reshape(-1, 8)
        lower_limb_pts = int(np.count_nonzero(rim_pts[:, 1] < -0.25))
        _self_check(
            s_rim["crop"][1] >= 170 and lower_limb_pts > 200,
            f"Deep shadowed limb chewed out by global floor threshold: stats={s_rim}, lowerPts={lower_limb_pts}",
        )

        # 7. Isolated outlier speck rejection + mirror_x center_x + invalid arg preflight + EXIF transpose
        speck_img = img.copy()
        speck_img[4:6, 4:6] = [255, 220, 120]      # tiny 2x2 corner spark near top-left
        speck_img[312:314, 310:312] = [255, 220, 120]  # tiny 2x2 spark near bottom-right
        speck_png = os.path.join(tmp, "speck_outlier.png")
        Image.fromarray(speck_img).save(speck_png)
        out_speck = os.path.join(tmp, "speck_outlier.bin")
        s_speck = bake_stardust_cloud(
            speck_png, out_speck, total_points=3600, target_height=2.0, strip_plinth=True, seed=49
        )
        _self_check(
            s_speck["crop"][1] <= s2["crop"][1] + 2 and s_speck["crop"][0] <= s2["crop"][0] + 2,
            f"Isolated 2x2 spark distorted crop bbox: speck={s_speck['crop']} vs clean={s2['crop']}",
        )

        out_mirror = os.path.join(tmp, "mirror_cx.bin")
        s_mir = bake_stardust_cloud(
            src_png, out_mirror, total_points=3000, target_height=2.0, center_x=0.45, mirror_x=True, seed=50
        )
        mir_pts = np.fromfile(out_mirror, dtype="<f4").reshape(-1, 8)
        _self_check(abs(float(mir_pts[:, 0].mean()) - 0.45) < 0.08, f"mirror_x inverted center_x: {mir_pts[:, 0].mean()} (stats={s_mir})")

        bad_out = os.path.join(tmp, "should_not_exist.bin")
        for bad_kw in (
            {"total_points": 0, "stratified_grid": False},
            {"total_points": True, "stratified_grid": False},
            {"total_points": True, "stratified_grid": True},
            {"target_height": True},
            {"luma_gamma": -1.0},
            {"luma_gamma": True},
            {"target_height": 0.0},
            {"depth_scale": -0.3},
            {"depth_scale": False},
            {"double_shell": True, "max_radius": -0.1},
            {"max_radius": True},
            {"wisp_ratio": float("nan")},
            {"wisp_ratio": True},
            {"center_x": True},
            {"center_y": False},
            {"foot_y": True},
            {"luma_floor": -0.1},
            {"luma_floor": 1.2},
            {"luma_floor": True},
            {"sharpen": -0.2},
            {"sharpen": True},
            {"plinth_width_frac": float("nan")},
            {"plinth_width_frac": -0.1},
            {"plinth_width_frac": 1.5},
            {"plinth_width_frac": True},
            {"plinth_pad_px": -1},
            {"plinth_pad_px": 1.5},
            {"plinth_pad_px": True},
            {"max_dim": True},
            {"seed": True},
            {"focus_boxes": [(float("nan"), 0.0, 1.0, 1.0)]},
            {"focus_boxes": [(True, 0.0, 1.0, 1.0)]},
        ):
            raised = False
            try:
                bake_stardust_cloud(src_png, bad_out, **bad_kw)
            except ValueError:
                raised = True
            _self_check(raised, f"Expected ValueError for invalid params: {bad_kw}")
            _self_check(not os.path.exists(bad_out), f"Invalid bake left dangling output file: {bad_out}")

        box_nan_raised = False
        try:
            parse_focus_boxes("nan,0,1,1")
        except ValueError:
            box_nan_raised = True
        _self_check(box_nan_raised, "parse_focus_boxes must reject NaN/Inf coordinates")

        f32_arr = np.zeros((160, 160), dtype=np.float32)
        f32_arr[30:130, 30:130] = 0.75
        f32_arr[30, 30] = float("inf")
        f32_tiff = os.path.join(tmp, "inf_pixel.tiff")
        Image.fromarray(f32_arr).save(f32_tiff)
        out_f32 = os.path.join(tmp, "inf_pixel.bin")
        s_f32 = bake_stardust_cloud(f32_tiff, out_f32, total_points=1000, seed=55)
        _self_check(s_f32["count"] > 100, f"32-bit float TIFF +inf pixel wiped foreground: {s_f32}")

        exif_raw = np.zeros((120, 240, 3), dtype=np.uint8)
        exif_raw[30:90, 60:180] = [220, 180, 120]
        exif_pil = Image.fromarray(exif_raw)
        exif_data = exif_pil.getexif()
        exif_data[274] = 6  # Orientation: Rotate 90 CW (landscape 240x120 -> portrait 120x240)
        exif_jpg = os.path.join(tmp, "exif_rot6.jpg")
        exif_pil.save(exif_jpg, exif=exif_data.tobytes())
        out_exif = os.path.join(tmp, "exif_rot6.bin")
        s_exif = bake_stardust_cloud(exif_jpg, out_exif, total_points=2400, target_height=2.0, seed=51)
        _self_check(s_exif["crop"][1] > s_exif["crop"][0], f"EXIF Orientation=6 was not transposed: {s_exif}")

        # 8. Tight-cropped transparent PNG, 16-bit grayscale PNG, and extreme aspect ratio guards
        rgba_tight = np.zeros((200, 200, 4), dtype=np.uint8)
        rgba_tight[2:198, 2:198] = [200, 200, 200, 255]
        rgba_tight[40:160, 40:160] = [140, 140, 140, 255]
        rgba_pad = np.zeros((240, 240, 4), dtype=np.uint8)
        rgba_pad[22:218, 22:218] = [200, 200, 200, 255]
        rgba_pad[60:180, 60:180] = [140, 140, 140, 255]
        tight_png = os.path.join(tmp, "tight_grad.png")
        pad_png = os.path.join(tmp, "pad_grad.png")
        Image.fromarray(rgba_tight).save(tight_png)
        Image.fromarray(rgba_pad).save(pad_png)
        out_tight = os.path.join(tmp, "tight_grad.bin")
        out_pad = os.path.join(tmp, "pad_grad.bin")
        bake_stardust_cloud(tight_png, out_tight, total_points=4000, sharpen=0.0, seed=52)
        bake_stardust_cloud(pad_png, out_pad, total_points=4000, sharpen=0.0, seed=52)
        pts_tight = np.fromfile(out_tight, dtype="<f4").reshape(-1, 8)
        pts_pad = np.fromfile(out_pad, dtype="<f4").reshape(-1, 8)
        c_tight = float(pts_tight[(np.abs(pts_tight[:, 0]) < 0.3) & (np.abs(pts_tight[:, 1]) < 0.3), 4].mean())
        c_pad = float(pts_pad[(np.abs(pts_pad[:, 0]) < 0.3) & (np.abs(pts_pad[:, 1]) < 0.3), 4].mean())
        _self_check(abs(c_tight - c_pad) < 0.05, f"Tight transparent border subtracted foreground luma: {c_tight:.3f} vs {c_pad:.3f}")

        im16_arr = np.zeros((200, 200), dtype=np.uint16)
        im16_arr[20:180, 20:180] = 32768
        im16_arr[60:140, 60:140] = 16384
        im16_png = os.path.join(tmp, "gray16.png")
        Image.fromarray(im16_arr).save(im16_png)
        out_16 = os.path.join(tmp, "gray16.bin")
        bake_stardust_cloud(im16_png, out_16, total_points=4000, sharpen=0.0, seed=53)
        pts_16 = np.fromfile(out_16, dtype="<f4").reshape(-1, 8)
        mid16 = float(pts_16[(np.abs(pts_16[:, 0]) < 0.25) & (np.abs(pts_16[:, 1]) < 0.25), 4].mean())
        ring16 = float(pts_16[(np.abs(pts_16[:, 0]) > 0.6) & (np.abs(pts_16[:, 1]) < 0.6), 4].mean())
        _self_check(ring16 - mid16 > 0.25, f"16-bit grayscale levels collapsed: mid={mid16:.3f}, outer={ring16:.3f}")

        thin_arr = np.zeros((1, 4000, 3), dtype=np.uint8)
        thin_arr[:, 500:3500] = 220
        thin_png = os.path.join(tmp, "thin.png")
        Image.fromarray(thin_arr).save(thin_png)
        out_thin = os.path.join(tmp, "thin.bin")
        s_thin = bake_stardust_cloud(thin_png, out_thin, total_points=500, seed=54)
        _self_check(s_thin["crop"][1] >= 1 and s_thin["count"] > 0, f"Extreme aspect resize failed: {s_thin}")

        inverted_rejected = False
        try:
            parse_focus_boxes("0.5,0.5,0.2,0.2")
        except ValueError:
            inverted_rejected = True
        _self_check(inverted_rejected, "parse_focus_boxes must reject inverted box x0 >= x1")

        # #6: output_path colliding with input_path must raise ValueError and leave input untouched
        src_before = open(src_png, "rb").read()
        in_place_rejected = False
        try:
            bake_stardust_cloud(src_png, src_png, total_points=500, seed=55)
        except ValueError:
            in_place_rejected = True
        _self_check(in_place_rejected, "bake_stardust_cloud must reject output_path == input_path")
        _self_check(open(src_png, "rb").read() == src_before, "Input PNG was clobbered when output_path == input_path")

        print("BAKE_STARDUST_SELF_TEST_OK=1")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser(description="Bake dark-bg sculpture plates to Ultra-HD StardustSculptureCanvas .bin")
    ap.add_argument("--self-test", action="store_true", help="Run deterministic self-test and exit")
    ap.add_argument("--input", help="Input image path")
    ap.add_argument("--output", help="Output .bin path")
    ap.add_argument("--points", type=int, default=180000, help="Target point count when --random-sample is used (ignored in default --stratified-grid mode)")
    ap.add_argument("--height", type=float, default=2.0)
    ap.add_argument("--cx", type=float, default=0.0)
    ap.add_argument("--cy", type=float, default=0.0)
    ap.add_argument("--foot-y", type=float, default=None)
    ap.add_argument("--depth", type=float, default=0.34)
    ap.add_argument("--double-shell", action="store_true", help="Zero-ghosting true-anatomy closed double-shell 3D volume")
    ap.add_argument("--max-radius", type=float, default=0.135)
    ap.add_argument("--wisp", type=float, default=0.0, help="Contour wisp ratio (default 0.0 per v3.22 clean-silhouette rule)")
    ap.add_argument("--floor", type=float, default=0.035)
    ap.add_argument("--gamma", type=float, default=1.0)
    ap.add_argument("--sharpen", type=float, default=0.55)
    ap.add_argument("--strip-plinth", action="store_true")
    ap.add_argument("--mirror-x", action="store_true")
    ap.add_argument("--max-dim", type=int, default=1920)
    ap.add_argument("--seed", type=int, default=202501)
    ap.add_argument(
        "--fill-holes",
        dest="fill_holes",
        action="store_true",
        default=False,
        help="Fill all interior holes instead of preserving true structural negative space",
    )
    ap.add_argument(
        "--preserve-holes",
        dest="fill_holes",
        action="store_false",
        help="Preserve background-level structural negative space holes (default)",
    )
    ap.add_argument(
        "--stratified-grid",
        dest="stratified_grid",
        action="store_true",
        default=True,
        help="Deterministic 1-particle-per-foreground-pixel grid eliminating random-choice holes (default: enabled)",
    )
    ap.add_argument(
        "--random-sample",
        dest="stratified_grid",
        action="store_false",
        help="Opt into legacy fixed-count random choice sampling instead of stratified grid",
    )
    ap.add_argument(
        "--focus-boxes",
        type=str,
        default=None,
        help="Semicolon-separated normalized crop boxes x0,y0,x1,y1 for 2x2 subpixel face/hand oversampling",
    )
    args = ap.parse_args()

    if args.self_test:
        run_self_test()
        return

    if not args.input or not args.output:
        ap.error("--input and --output are required unless --self-test is passed")

    stats = bake_stardust_cloud(
        input_path=args.input,
        output_path=args.output,
        total_points=args.points,
        target_height=args.height,
        center_x=args.cx,
        center_y=args.cy,
        foot_y=args.foot_y,
        depth_scale=args.depth,
        double_shell=args.double_shell,
        max_radius=args.max_radius,
        wisp_ratio=args.wisp,
        luma_floor=args.floor,
        luma_gamma=args.gamma,
        sharpen=args.sharpen,
        strip_plinth=args.strip_plinth,
        mirror_x=args.mirror_x,
        max_dim=args.max_dim,
        seed=args.seed,
        fill_holes=args.fill_holes,
        stratified_grid=args.stratified_grid,
        focus_boxes=parse_focus_boxes(args.focus_boxes),
    )
    print(f"BAKED {os.path.basename(args.output)}: {stats}")


if __name__ == "__main__":
    main()
