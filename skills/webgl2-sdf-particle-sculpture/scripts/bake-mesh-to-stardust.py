#!/usr/bin/env python3
"""
纯码影业 · 真 3D 网格（.glb / .obj）与 4 视图全分辨率双线性高清体素雕刻星尘烘焙工具（v3.29.2）

彻底突破单图 2.5D 浮雕偏航扭曲限制，输出可直接被 StardustSculptureCanvas 360° 零扭曲大环绕运镜渲染的
标准 8-float 交错微米星尘二进制点云（[x, y, z, size, lum, edge, seed, auraFlag]）：

模式一（真 3D 网格表面采样，360° 最高精 · 默认首选推荐）：
  python bake-mesh-to-stardust.py --mesh statue.glb --out public/particles/statue.bin --count 260000 --foot-y -0.98
  python bake-mesh-to-stardust.py --mesh statue.obj --out public/particles/statue.bin --count 260000 --yaw-deg 180

模式二（可选兼容：单张 4 视图正交拼接图切片雕刻，仅当用户主动提供多视图底图时使用）：
  python bake-mesh-to-stardust.py --sheet4 turnaround_4view.jpg --out public/particles/statue_3d.bin \
      --count 280000 --voxel-res 280 --yaw-deg 35 --diag-turntable scratch/turntable.png

模式三（可选兼容：2~4 张独立正交视图 Visual Hull 雕刻，仅当用户主动供图时使用）：
  python bake-mesh-to-stardust.py --multiview --front f.png --side r.png [--back b.png] [--left l.png] \
      --out public/particles/statue_3d.bin --count 260000 --voxel-res 260 --foot-y -0.98

自检模式：
  python bake-mesh-to-stardust.py --self-test
"""
import argparse
import json
import math
import os
import struct
import sys
import tempfile

import numpy as np

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        try:
            _stream.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass


def _normalize_rows(v: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.maximum(n, 1e-8)


def _bilinear_sample(img_2d: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Full-resolution bilinear texture lookup at continuous normalized UV in [0, 1]."""
    h, w = img_2d.shape
    fx = np.clip(u, 0.0, 1.0) * (w - 1)
    fy = np.clip(v, 0.0, 1.0) * (h - 1)
    x0 = np.floor(fx).astype(np.int32)
    y0 = np.floor(fy).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    wx = fx - x0
    wy = fy - y0
    c00 = img_2d[y0, x0]
    c10 = img_2d[y0, x1]
    c01 = img_2d[y1, x0]
    c11 = img_2d[y1, x1]
    return (c00 * (1.0 - wx) + c10 * wx) * (1.0 - wy) + (c01 * (1.0 - wx) + c11 * wx) * wy


def _point_in_triangle_2d(p, a, b, c, eps: float = 1e-11) -> bool:
    """判断 2D 点 p 是否落在逆时针三角形 (a, b, c) 内或边上。"""
    c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0])
    c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0])
    return c1 >= -eps and c2 >= -eps and c3 >= -eps


def _triangulate_polygon_3d(v_arr: np.ndarray, poly: list[int], path: str) -> list[tuple[int, int, int]]:
    """
    使用 Newell 平面投影 + 耳切法将简单多边形（含凹多边形）三角剖分；
    若遇到自交或无法剖分的非简单多边形，显式报错提示先三角化。
    """
    ring: list[int] = []
    for idx in poly:
        if not ring or ring[-1] != idx:
            ring.append(idx)
    while len(ring) >= 2 and ring[0] == ring[-1]:
        ring.pop()
    if len(ring) < 3:
        return []
    if len(ring) == 3:
        return [(ring[0], ring[1], ring[2])]

    pts3 = v_arr[ring].astype(np.float64)
    # Newell 法计算平面法向量，挑选投影面积最大的坐标平面
    nxt3 = np.roll(pts3, -1, axis=0)
    nx = float(np.sum((pts3[:, 1] - nxt3[:, 1]) * (pts3[:, 2] + nxt3[:, 2])))
    ny = float(np.sum((pts3[:, 2] - nxt3[:, 2]) * (pts3[:, 0] + nxt3[:, 0])))
    nz = float(np.sum((pts3[:, 0] - nxt3[:, 0]) * (pts3[:, 1] + nxt3[:, 1])))
    ax = int(np.argmax([abs(nx), abs(ny), abs(nz)]))
    if ax == 0:
        pts2 = pts3[:, [1, 2]]
    elif ax == 1:
        pts2 = pts3[:, [2, 0]]
    else:
        pts2 = pts3[:, [0, 1]]

    # 统一为 2D CCW 方向做耳切，并记录是否翻转以恢复原面绕序
    signed_area2 = float(np.sum(pts2[:, 0] * np.roll(pts2[:, 1], -1) - np.roll(pts2[:, 0], -1) * pts2[:, 1]))
    flipped = signed_area2 < 0.0
    if flipped:
        ring = list(reversed(ring))
        pts2 = pts2[::-1]

    work_idx = list(range(len(ring)))
    tris: list[tuple[int, int, int]] = []
    bbox_span = float(max(np.ptp(pts2[:, 0]), np.ptp(pts2[:, 1]), 1.0))
    eps_area = 1e-12 * bbox_span * bbox_span
    eps_pt = 1e-10 * bbox_span

    guard = len(work_idx) * len(work_idx) + 16
    iters = 0
    while len(work_idx) > 3:
        iters += 1
        if iters > guard:
            raise ValueError(
                f'OBJ contains self-intersecting or non-triangulable polygon in {path}; please triangulate the mesh before baking'
            )
        m = len(work_idx)
        ear_found = False
        # 先剪除退化共线耳尖，避免凹点共线阻塞耳切
        for k in range(m):
            i_prev = work_idx[(k - 1) % m]
            i_curr = work_idx[k]
            i_next = work_idx[(k + 1) % m]
            a, b, c = pts2[i_prev], pts2[i_curr], pts2[i_next]
            cross = float((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
            if abs(cross) <= eps_area:
                work_idx.pop(k)
                ear_found = True
                break
        if ear_found:
            continue

        for k in range(m):
            i_prev = work_idx[(k - 1) % m]
            i_curr = work_idx[k]
            i_next = work_idx[(k + 1) % m]
            a, b, c = pts2[i_prev], pts2[i_curr], pts2[i_next]
            cross = float((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
            if cross <= eps_area:
                continue
            blocked = False
            for j in range(m):
                i_test = work_idx[j]
                if i_test in (i_prev, i_curr, i_next):
                    continue
                if _point_in_triangle_2d(pts2[i_test], a, b, c, eps=eps_pt):
                    blocked = True
                    break
            if not blocked:
                tri = (ring[i_prev], ring[i_curr], ring[i_next])
                tris.append((tri[0], tri[2], tri[1]) if flipped else tri)
                work_idx.pop(k)
                ear_found = True
                break
        if not ear_found:
            raise ValueError(
                f'OBJ contains self-intersecting or non-triangulable polygon in {path}; please triangulate the mesh before baking'
            )

    if len(work_idx) == 3:
        i0, i1, i2 = work_idx
        tri = (ring[i0], ring[i1], ring[i2])
        tris.append((tri[0], tri[2], tri[1]) if flipped else tri)
    return tris


def _load_obj(path: str):
    verts = []
    faces = []
    raw_polygons = []
    with open(path, 'r', encoding='utf-8', errors='ignore') as f:
        for raw in f:
            line = raw.split('#', 1)[0].strip()
            if not line:
                continue
            parts = line.split()
            tag = parts[0]
            if tag == 'v' and len(parts) >= 4:
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            elif tag == 'f' and len(parts) >= 4:
                idxs = []
                for tok in parts[1:]:
                    v_str = tok.split('/')[0]
                    if not v_str:
                        raise ValueError(f'OBJ face has missing vertex index "{tok}": {path}')
                    v_idx = int(v_str)
                    if v_idx == 0:
                        raise ValueError(f'OBJ face contains invalid 0 vertex index: {path}')
                    if v_idx < 0:
                        v_idx = len(verts) + v_idx
                        if v_idx < 0 or v_idx >= len(verts):
                            raise ValueError(f'OBJ face relative vertex index out of range ({tok}): {path}')
                        idxs.append((v_idx, True))
                    else:
                        idxs.append((v_idx - 1, False))
                raw_polygons.append(idxs)
    if not verts or not raw_polygons:
        raise ValueError(f'OBJ mesh contains no triangles: {path}')
    v_arr = np.asarray(verts, dtype=np.float32)
    if not np.all(np.isfinite(v_arr)):
        raise ValueError(f'OBJ contains non-finite vertex coordinates (NaN/Inf): {path}')
    n_verts = len(verts)
    for poly_tokens in raw_polygons:
        resolved = []
        for idx, resolved_flag in poly_tokens:
            if not resolved_flag and (idx < 0 or idx >= n_verts):
                raise ValueError(f'OBJ face vertex index {idx + 1} out of range (num_verts={n_verts}): {path}')
            resolved.append(idx)
        faces.extend(_triangulate_polygon_3d(v_arr, resolved, path))
    if not faces:
        raise ValueError(f'OBJ mesh contains no triangles: {path}')
    return v_arr, np.asarray(faces, dtype=np.int32)


def _quat_to_mat4(q):
    x, y, z, w = (float(c) for c in q)
    if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z) and math.isfinite(w)):
        raise ValueError(f'GLB node rotation quaternion contains non-finite component: {q!r}')
    norm = math.sqrt(x * x + y * y + z * z + w * w)
    if norm <= 1e-12:
        raise ValueError(f'GLB node rotation quaternion has zero norm: {q!r}')
    inv_n = 1.0 / norm
    x, y, z, w = x * inv_n, y * inv_n, z * inv_n, w * inv_n
    m = np.eye(4, dtype=np.float64)
    m[0, 0] = 1 - 2 * (y * y + z * z)
    m[0, 1] = 2 * (x * y - z * w)
    m[0, 2] = 2 * (x * z + y * w)
    m[1, 0] = 2 * (x * y + z * w)
    m[1, 1] = 1 - 2 * (x * x + z * z)
    m[1, 2] = 2 * (y * z - x * w)
    m[2, 0] = 2 * (x * z - y * w)
    m[2, 1] = 2 * (y * z + x * w)
    m[2, 2] = 1 - 2 * (x * x + y * y)
    return m


def _resolve_gltf_buffers(gltf: dict, bin_chunk: bytes) -> list[bytes]:
    """Resolve glTF 2.0 buffers (buffer 0 BIN chunk and embedded data: URIs)."""
    import base64

    buf_defs = gltf.get('buffers')
    if not isinstance(buf_defs, list) or len(buf_defs) == 0:
        return [bin_chunk]
    resolved: list[bytes] = []
    for idx, bdef in enumerate(buf_defs):
        if not isinstance(bdef, dict):
            resolved.append(b'')
            continue
        uri = bdef.get('uri')
        if uri is None:
            resolved.append(bin_chunk if idx == 0 else b'')
        elif isinstance(uri, str) and uri.startswith('data:'):
            comma = uri.find(',')
            if comma <= 0:
                raise ValueError(f'Invalid data URI in glTF buffer[{idx}]')
            resolved.append(base64.b64decode(uri[comma + 1 :]))
        elif idx == 0 and bin_chunk:
            resolved.append(bin_chunk)
        else:
            raise ValueError(f"Unsupported external glTF buffer[{idx}] URI '{uri}'; embed binary or data URI in GLB")
    return resolved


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


def _assert_safe_distinct_outputs(input_paths: list[str], output_specs: list[tuple[str, str | None]]) -> None:
    valid_inputs = [p for p in input_paths if isinstance(p, str) and p.strip()]
    resolved_outputs: list[tuple[str, str]] = []
    for label, out_p in output_specs:
        if out_p is None:
            continue
        if not isinstance(out_p, str) or not out_p.strip():
            raise ValueError(f'{label} must be a non-empty file path, got {out_p!r}')
        if os.path.isdir(os.path.abspath(out_p)):
            raise ValueError(f'{label} points to an existing directory: {out_p!r}')
        for in_p in valid_inputs:
            if _paths_refer_to_same_file(in_p, out_p):
                raise ValueError(f'Refusing to overwrite input asset ({in_p!r}) with {label} ({out_p!r})')
        for prev_label, prev_out in resolved_outputs:
            if _paths_refer_to_same_file(prev_out, out_p):
                raise ValueError(f'{label} ({out_p!r}) collides with {prev_label} ({prev_out!r})')
        resolved_outputs.append((label, out_p))


def _atomic_write_buffer(buf: np.ndarray, out_path: str) -> None:
    out_abs = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_abs), exist_ok=True)
    tmp_out = f'{out_abs}.{os.getpid()}.tmp'
    try:
        buf.tofile(tmp_out)
        os.replace(tmp_out, out_abs)
    finally:
        if os.path.exists(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass


def _require_nonneg_int(val: object, label: str, upper: int | None = None) -> int:
    if isinstance(val, bool) or not isinstance(val, (int, np.integer)):
        raise ValueError(f'Invalid {label}: expected non-negative integer, got {val!r}')
    iv = int(val)
    if iv < 0 or (upper is not None and iv >= upper):
        bound_hint = f'0..{upper - 1}' if upper is not None else '>= 0'
        raise ValueError(f'{label} index {iv} out of range ({bound_hint})')
    return iv


def _select_bv_blob(bv: dict, buffers) -> bytes:
    raw_b_idx = bv.get('buffer', 0)
    if isinstance(buffers, (bytes, bytearray, memoryview)):
        b_idx = _require_nonneg_int(raw_b_idx, 'bufferView.buffer', 1)
        return bytes(buffers) if b_idx == 0 else b''
    b_idx = _require_nonneg_int(raw_b_idx, 'bufferView.buffer', len(buffers))
    return buffers[b_idx]


def _node_local_matrix(node: dict) -> np.ndarray:
    def _is_finite_real_num(val: object) -> bool:
        return not isinstance(val, bool) and isinstance(val, (int, float, np.number)) and math.isfinite(float(val))

    if 'matrix' in node:
        mat_raw = node['matrix']
        if not isinstance(mat_raw, (list, tuple)) or len(mat_raw) != 16:
            raise ValueError(f'GLB node matrix must have 16 components, got {mat_raw!r}')
        if not all(_is_finite_real_num(c) for c in mat_raw):
            raise ValueError(f'GLB node matrix contains non-finite component: {mat_raw!r}')
        return np.asarray(mat_raw, dtype=np.float64).reshape((4, 4), order='F')
    m = np.eye(4, dtype=np.float64)
    if 'translation' in node:
        t = node['translation']
        if not isinstance(t, (list, tuple)) or len(t) != 3 or not all(_is_finite_real_num(c) for c in t):
            raise ValueError(f'GLB node translation must have 3 finite components, got {t!r}')
        m[0, 3], m[1, 3], m[2, 3] = float(t[0]), float(t[1]), float(t[2])
    if 'rotation' in node:
        r = node['rotation']
        if not isinstance(r, (list, tuple)) or len(r) != 4 or not all(_is_finite_real_num(c) for c in r):
            raise ValueError(f'GLB node rotation must have 4 finite components, got {r!r}')
        m = m @ _quat_to_mat4([float(c) for c in r])
    if 'scale' in node:
        s = node['scale']
        if not isinstance(s, (list, tuple)) or len(s) != 3 or not all(_is_finite_real_num(c) for c in s):
            raise ValueError(f'GLB node scale must have 3 finite components, got {s!r}')
        sm = np.diag([float(s[0]), float(s[1]), float(s[2]), 1.0])
        m = m @ sm
    return m


def _validate_bv_slice(
    bv: dict,
    blob: bytes,
    extra_offset: int,
    item_count: int,
    item_stride: int,
    item_bytes: int,
    label: str,
) -> tuple[int, int]:
    raw_bv_off = bv.get('byteOffset', 0)
    if isinstance(raw_bv_off, bool) or not isinstance(raw_bv_off, int) or raw_bv_off < 0:
        raise ValueError(f'Invalid {label} bufferView.byteOffset: {raw_bv_off!r}')
    if 'byteLength' not in bv or bv.get('byteLength') is None:
        raise ValueError(f'Missing {label} bufferView.byteLength')
    raw_bv_len = bv['byteLength']
    if isinstance(raw_bv_len, bool) or not isinstance(raw_bv_len, int) or raw_bv_len < 0:
        raise ValueError(f'Invalid {label} bufferView.byteLength: {raw_bv_len!r}')
    if raw_bv_off + raw_bv_len > len(blob):
        raise ValueError(
            f'{label} bufferView bounds [{raw_bv_off}, {raw_bv_off + raw_bv_len}) exceed buffer size {len(blob)}'
        )
    if isinstance(extra_offset, bool) or not isinstance(extra_offset, int) or extra_offset < 0:
        raise ValueError(f'Invalid {label} accessor byteOffset: {extra_offset!r}')
    if item_stride < item_bytes:
        raise ValueError(f'Invalid {label} bufferView.byteStride {item_stride} < element size {item_bytes}')
    if item_count > 0:
        needed_end = extra_offset + (item_count - 1) * item_stride + item_bytes
        if needed_end > raw_bv_len:
            raise ValueError(
                f'{label} accessor slice [0..{needed_end}) exceeds bufferView.byteLength {raw_bv_len}'
            )
    elif extra_offset > raw_bv_len:
        raise ValueError(
            f'{label} accessor byteOffset {extra_offset} exceeds bufferView.byteLength {raw_bv_len}'
        )
    return raw_bv_off + extra_offset, item_stride


def _read_gltf_accessor(gltf: dict, bin_blob: bytes | list[bytes], acc_idx: int) -> np.ndarray:
    accessors = gltf.get('accessors', [])
    bvs = gltf.get('bufferViews', [])
    acc_idx = _require_nonneg_int(acc_idx, 'accessor', len(accessors))
    acc = accessors[acc_idx]
    comp_map = {
        5120: (np.int8, 1),
        5121: (np.uint8, 1),
        5122: (np.int16, 2),
        5123: (np.uint16, 2),
        5125: (np.uint32, 4),
        5126: (np.float32, 4),
    }
    type_counts = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
    dtype, comp_bytes = comp_map[acc['componentType']]
    n_comp = type_counts[acc['type']]
    raw_count = acc['count']
    if isinstance(raw_count, bool) or not isinstance(raw_count, int) or raw_count < 0:
        raise ValueError(f'Invalid glTF accessor count: {raw_count!r}')
    count = raw_count
    sparse = acc.get('sparse') if isinstance(acc.get('sparse'), dict) else None

    if 'bufferView' not in acc:
        if sparse is None:
            raise ValueError(
                "glTF/GLB accessor missing 'bufferView' (likely Draco-compressed via KHR_draco_mesh_compression); "
                "decompress first via: npx @gltf-transform/cli copy input.glb output.glb"
            )
        out = np.zeros((count, n_comp), dtype=dtype) if n_comp > 1 else np.zeros((count,), dtype=dtype)
    else:
        bv_idx = _require_nonneg_int(acc['bufferView'], f'accessor[{acc_idx}].bufferView', len(bvs))
        bv = bvs[bv_idx]
        bv_blob = _select_bv_blob(bv, bin_blob)
        acc_offset = acc.get('byteOffset', 0)
        raw_stride = bv.get('byteStride', 0)
        if isinstance(raw_stride, bool) or not isinstance(raw_stride, int):
            raise ValueError(f'Invalid glTF bufferView.byteStride: {raw_stride!r}')
        elem_bytes = n_comp * comp_bytes
        stride = elem_bytes if raw_stride == 0 else raw_stride
        offset, stride = _validate_bv_slice(bv, bv_blob, acc_offset, count, stride, elem_bytes, f'accessor[{acc_idx}]')
        if stride == elem_bytes:
            arr = np.frombuffer(bv_blob, dtype=dtype, count=count * n_comp, offset=offset)
            out = arr.reshape((count, n_comp)).copy() if n_comp > 1 else arr.copy()
        else:
            buf = np.empty((count, n_comp), dtype=dtype)
            for i in range(count):
                base = offset + i * stride
                buf[i] = np.frombuffer(bv_blob, dtype=dtype, count=n_comp, offset=base)
            out = buf if n_comp > 1 else buf[:, 0]

    if sparse is not None:
        raw_s_count = sparse.get('count', 0)
        if isinstance(raw_s_count, bool) or not isinstance(raw_s_count, int) or raw_s_count < 0 or raw_s_count > count:
            raise ValueError(f"Invalid glTF sparse accessor count {raw_s_count!r} for base count {count}")
        s_count = raw_s_count
        if s_count > 0:
            s_idx_spec = sparse.get('indices')
            s_val_spec = sparse.get('values')
            if not isinstance(s_idx_spec, dict) or not isinstance(s_val_spec, dict):
                raise ValueError('glTF sparse accessor missing indices or values descriptor')
            idx_ctype = _require_nonneg_int(s_idx_spec.get('componentType'), f'accessor[{acc_idx}].sparse.indices.componentType')
            if idx_ctype not in (5121, 5123, 5125):
                raise ValueError(f'Unsupported glTF sparse index componentType {idx_ctype}')
            idx_dtype, idx_cbytes = comp_map[idx_ctype]
            idx_bv_i = _require_nonneg_int(s_idx_spec.get('bufferView'), f'accessor[{acc_idx}].sparse.indices.bufferView', len(bvs))
            idx_bv = bvs[idx_bv_i]
            idx_blob = _select_bv_blob(idx_bv, bin_blob)
            raw_idx_stride = idx_bv.get('byteStride', 0)
            if isinstance(raw_idx_stride, bool) or not isinstance(raw_idx_stride, int):
                raise ValueError(f'Invalid sparse.indices byteStride: {raw_idx_stride!r}')
            idx_stride = idx_cbytes if raw_idx_stride == 0 else raw_idx_stride
            idx_off, idx_stride = _validate_bv_slice(
                idx_bv, idx_blob, s_idx_spec.get('byteOffset', 0), s_count, idx_stride, idx_cbytes, f'accessor[{acc_idx}].sparse.indices'
            )
            if idx_stride == idx_cbytes:
                s_indices = np.frombuffer(idx_blob, dtype=idx_dtype, count=s_count, offset=idx_off).astype(np.int64, copy=False)
            else:
                s_indices = np.empty(s_count, dtype=np.int64)
                for i in range(s_count):
                    s_indices[i] = int(np.frombuffer(idx_blob, dtype=idx_dtype, count=1, offset=idx_off + i * idx_stride)[0])
            if np.any(s_indices < 0) or np.any(s_indices >= count):
                raise ValueError('glTF sparse accessor index out of bounds')

            val_bv_i = _require_nonneg_int(s_val_spec.get('bufferView'), f'accessor[{acc_idx}].sparse.values.bufferView', len(bvs))
            val_bv = bvs[val_bv_i]
            val_blob = _select_bv_blob(val_bv, bin_blob)
            val_elem_bytes = n_comp * comp_bytes
            raw_val_stride = val_bv.get('byteStride', 0)
            if isinstance(raw_val_stride, bool) or not isinstance(raw_val_stride, int):
                raise ValueError(f'Invalid sparse.values byteStride: {raw_val_stride!r}')
            val_stride = val_elem_bytes if raw_val_stride == 0 else raw_val_stride
            val_off, val_stride = _validate_bv_slice(
                val_bv, val_blob, s_val_spec.get('byteOffset', 0), s_count, val_stride, val_elem_bytes, f'accessor[{acc_idx}].sparse.values'
            )
            if val_stride == val_elem_bytes:
                val_raw = np.frombuffer(val_blob, dtype=dtype, count=s_count * n_comp, offset=val_off)
                s_values = val_raw.reshape((s_count, n_comp)) if n_comp > 1 else val_raw
            else:
                s_buf = np.empty((s_count, n_comp), dtype=dtype)
                for i in range(s_count):
                    s_buf[i] = np.frombuffer(val_blob, dtype=dtype, count=n_comp, offset=val_off + i * val_stride)
                s_values = s_buf if n_comp > 1 else s_buf[:, 0]
            out[s_indices] = s_values
    if bool(acc.get('normalized', False)):
        ctype_norm = int(acc['componentType'])
        if ctype_norm == 5120:
            out = np.maximum(out.astype(np.float32) / 127.0, -1.0)
        elif ctype_norm == 5121:
            out = out.astype(np.float32) / 255.0
        elif ctype_norm == 5122:
            out = np.maximum(out.astype(np.float32) / 32767.0, -1.0)
        elif ctype_norm == 5123:
            out = out.astype(np.float32) / 65535.0
    return out


def _pil_image_to_luma_float32(pil_im) -> np.ndarray:
    """Decode any PIL mode (including 16-bit/32-bit/float grayscale) to normalized float32 luminance in [0, 1]."""
    mode = getattr(pil_im, 'mode', '')
    if mode in ('I;16', 'I;16L', 'I;16B', 'I;16N'):
        return np.clip(np.asarray(pil_im, dtype=np.float32) / 65535.0, 0.0, 1.0).astype(np.float32)
    if mode == 'I':
        arr_i = np.asarray(pil_im, dtype=np.float32)
        if arr_i.size == 0:
            return np.zeros(arr_i.shape, dtype=np.float32)
        max_i = float(arr_i.max())
        min_i = float(arr_i.min())
        scale_div = 65535.0 if (0.0 <= min_i and 255.0 < max_i <= 65535.0) else max(255.0, max_i)
        return np.clip(arr_i / scale_div, 0.0, 1.0).astype(np.float32)
    if mode == 'F':
        arr_f = np.asarray(pil_im, dtype=np.float32)
        finite_mask = np.isfinite(arr_f)
        max_f = float(arr_f[finite_mask].max()) if np.any(finite_mask) else 1.0
        clean_f = np.nan_to_num(arr_f, nan=0.0, posinf=max(1.0, max_f), neginf=0.0)
        if max_f > 1.0 + 1e-3:
            clean_f = clean_f / max_f
        return np.clip(clean_f, 0.0, 1.0).astype(np.float32)
    rgb = np.asarray(pil_im.convert('RGB'), dtype=np.float32) / 255.0
    return (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]).astype(np.float32)


def _decode_glb_textures_luma(gltf_json: dict, bin_chunk: bytes | list[bytes]) -> dict:
    """Decode embedded glTF baseColorTexture images to float32 luminance maps (graceful no-op if Pillow absent)."""
    import base64
    import io

    try:
        from PIL import Image
    except ImportError:
        return {}

    images = gltf_json.get('images', [])
    textures = gltf_json.get('textures', [])
    bvs = gltf_json.get('bufferViews', [])
    decoded_imgs = {}
    for img_idx, im_def in enumerate(images):
        if not isinstance(im_def, dict):
            raise ValueError(f'Invalid GLB image[{img_idx}] descriptor: expected object')
        raw_bytes = None
        if 'bufferView' in im_def:
            bv_i = _require_nonneg_int(im_def['bufferView'], f'images[{img_idx}].bufferView', len(bvs))
            bv = bvs[bv_i]
            bv_blob = _select_bv_blob(bv, bin_chunk)
            off = _require_nonneg_int(bv.get('byteOffset', 0), f'images[{img_idx}].bufferView.byteOffset')
            ln = _require_nonneg_int(bv.get('byteLength'), f'images[{img_idx}].bufferView.byteLength')
            if off + ln > len(bv_blob) or ln == 0:
                raise ValueError(f'GLB images[{img_idx}] bufferView bounds [{off}, {off + ln}) invalid for buffer size {len(bv_blob)}')
            raw_bytes = bv_blob[off : off + ln]
        elif isinstance(im_def.get('uri'), str) and im_def['uri'].startswith('data:'):
            comma = im_def['uri'].find(',')
            if comma <= 0:
                raise ValueError(f'Invalid data URI in GLB images[{img_idx}]')
            try:
                raw_bytes = base64.b64decode(im_def['uri'][comma + 1 :], validate=True)
            except Exception as exc:
                raise ValueError(f'Corrupt base64 data URI in GLB images[{img_idx}]: {exc}') from exc
        if raw_bytes is not None:
            try:
                with Image.open(io.BytesIO(raw_bytes)) as pil_im:
                    pil_im.load()
                    decoded_imgs[img_idx] = _pil_image_to_luma_float32(pil_im)
            except Exception as exc:
                raise ValueError(f'Failed to decode embedded GLB image[{img_idx}]: {exc}') from exc

    tex_lumas = {}
    for t_idx, t_def in enumerate(textures):
        if not isinstance(t_def, dict):
            raise ValueError(f'Invalid GLB texture[{t_idx}] descriptor: expected object')
        src_i = t_def.get('source')
        if src_i is None and isinstance(t_def.get('extensions'), dict):
            webp_ext = t_def['extensions'].get('EXT_texture_webp')
            if isinstance(webp_ext, dict):
                src_i = webp_ext.get('source')
        if src_i is not None:
            src_idx = _require_nonneg_int(src_i, f'textures[{t_idx}].source', len(images))
            if src_idx in decoded_imgs:
                tex_lumas[t_idx] = decoded_imgs[src_idx]
    return tex_lumas


def _decode_glb_texture_samplers(gltf_json: dict) -> dict:
    """Return per-texture (wrapS, wrapT) glTF sampler modes (defaults to REPEAT=10497)."""
    samplers = gltf_json.get('samplers', [])
    textures = gltf_json.get('textures', [])
    tex_samplers = {}
    for t_idx, t_def in enumerate(textures):
        s_idx = t_def.get('sampler')
        wrap_s, wrap_t = 10497, 10497
        if s_idx is not None:
            s_i = _require_nonneg_int(s_idx, f'textures[{t_idx}].sampler', len(samplers))
            smp = samplers[s_i]
            wrap_s = int(smp.get('wrapS', 10497))
            wrap_t = int(smp.get('wrapT', 10497))
        tex_samplers[t_idx] = (wrap_s, wrap_t)
    return tex_samplers


def _wrap_uv_coord(coord: np.ndarray, wrap_mode: int) -> np.ndarray:
    """Apply glTF texture wrap mode periodically (REPEAT=10497 maps integer boundaries identically)."""
    c = np.nan_to_num(np.asarray(coord, dtype=np.float64), nan=0.0, posinf=1.0, neginf=0.0)
    if wrap_mode == 33071:  # CLAMP_TO_EDGE
        return np.clip(c, 0.0, 1.0).astype(np.float32, copy=False)
    if wrap_mode == 33648:  # MIRRORED_REPEAT
        t = np.mod(c, 2.0)
        return np.where(t > 1.0, 2.0 - t, t).astype(np.float32, copy=False)
    # REPEAT (10497)
    r = np.mod(c, 1.0)
    return np.where(r >= 1.0, 0.0, r).astype(np.float32, copy=False)


def _axis_bilinear_indices(coord: np.ndarray, size: int, wrap_mode: int):
    """Compute texel-center bilinear indices (i0, i1) and interpolation weight along one axis."""
    c = np.nan_to_num(np.asarray(coord, dtype=np.float64), nan=0.0, posinf=1.0, neginf=0.0)
    if size <= 1:
        zeros = np.zeros(c.shape, dtype=np.int64)
        return zeros, zeros, np.zeros(c.shape, dtype=np.float32)
    if wrap_mode == 33071:  # CLAMP_TO_EDGE
        u = np.clip(c, 0.0, 1.0)
        fx = np.clip(u * float(size) - 0.5, 0.0, float(size - 1))
        i0 = np.clip(np.floor(fx).astype(np.int64), 0, size - 1)
        w = (fx - i0).astype(np.float32)
        i1 = np.minimum(i0 + 1, size - 1)
        return i0, i1, w
    if wrap_mode == 33648:  # MIRRORED_REPEAT
        t = np.mod(c, 2.0)
        u = np.where(t > 1.0, 2.0 - t, t)
        fx = np.clip(u * float(size) - 0.5, 0.0, float(size - 1))
        i0 = np.clip(np.floor(fx).astype(np.int64), 0, size - 1)
        w = (fx - i0).astype(np.float32)
        i1 = np.minimum(i0 + 1, size - 1)
        return i0, i1, w
    # REPEAT (10497): periodic wrap across texel (size-1) -> 0
    u = np.mod(c, 1.0)
    fx = u * float(size) - 0.5
    f0 = np.floor(fx)
    w = (fx - f0).astype(np.float32)
    i0 = np.mod(f0.astype(np.int64), size)
    i1 = (i0 + 1) % size
    return i0, i1, w


def _sample_gltf_texture_bilinear(img_2d: np.ndarray, u: np.ndarray, v: np.ndarray, wrap_s: int = 10497, wrap_t: int = 10497) -> np.ndarray:
    """Bilinear glTF texture lookup using texel centers and exact periodic REPEAT seam wrapping."""
    h, w = img_2d.shape
    x0, x1, wx = _axis_bilinear_indices(u, w, wrap_s)
    y0, y1, wy = _axis_bilinear_indices(v, h, wrap_t)
    c00 = img_2d[y0, x0]
    c10 = img_2d[y0, x1]
    c01 = img_2d[y1, x0]
    c11 = img_2d[y1, x1]
    return ((c00 * (1.0 - wx) + c10 * wx) * (1.0 - wy) + (c01 * (1.0 - wx) + c11 * wx) * wy).astype(np.float32)


def _load_glb_full(path: str, scene_index: int | None = None):
    with open(path, 'rb') as f:
        blob = f.read()
    if len(blob) < 20 or blob[:4] != b'glTF':
        raise ValueError(f'Not a valid binary glTF (.glb) file: {path}')
    _ver, declared_total_len = struct.unpack_from('<II', blob, 4)
    if _ver != 2:
        raise ValueError(f'Unsupported GLB version {_ver} (expected 2): {path}')
    if declared_total_len < 20:
        raise ValueError(f'Invalid GLB header length ({declared_total_len} < 20): {path}')
    if declared_total_len > len(blob):
        raise ValueError(f'Truncated GLB container (declared {declared_total_len} bytes > actual {len(blob)} bytes): {path}')
    effective_len = min(len(blob), declared_total_len)
    pos = 12
    gltf_json = None
    bin_chunk = b''
    while pos + 8 <= effective_len:
        chunk_len, chunk_type = struct.unpack_from('<II', blob, pos)
        pos += 8
        if pos + chunk_len > effective_len:
            raise ValueError(f'Truncated GLB chunk 0x{chunk_type:08x} (need {chunk_len} bytes at offset {pos}, limit {effective_len}): {path}')
        chunk_data = blob[pos : pos + chunk_len]
        pos += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            gltf_json = json.loads(chunk_data.decode('utf-8'))
        elif chunk_type == 0x004E4942:  # BIN
            bin_chunk = chunk_data
    if pos < effective_len:
        raise ValueError(f'Truncated GLB trailing chunk header at offset {pos}/{effective_len}: {path}')
    if gltf_json is None:
        raise ValueError(f'GLB missing JSON chunk: {path}')
    if not isinstance(gltf_json, dict):
        raise ValueError(f'GLB JSON chunk must be an object: {path}')

    used_exts = set(gltf_json.get('extensionsUsed', []) or []) | set(gltf_json.get('extensionsRequired', []) or [])
    if 'KHR_draco_mesh_compression' in used_exts:
        raise ValueError(
            f"Draco-compressed glTF/GLB ('KHR_draco_mesh_compression') is not directly supported by offline NumPy baker ({path}); "
            "decompress first via: npx @gltf-transform/cli copy input.glb output.glb"
        )

    nodes = gltf_json.get('nodes', [])
    meshes = gltf_json.get('meshes', [])
    materials = gltf_json.get('materials', [])
    buffers = _resolve_gltf_buffers(gltf_json, bin_chunk)
    tex_lumas = _decode_glb_textures_luma(gltf_json, buffers)
    tex_samplers = _decode_glb_texture_samplers(gltf_json)
    world_mats = [np.eye(4, dtype=np.float64) for _ in range(len(nodes))]
    visited_nodes = set()

    def walk_node(idx: int, parent_mat: np.ndarray):
        idx = _require_nonneg_int(idx, 'node', len(nodes))
        if idx in visited_nodes:
            return
        visited_nodes.add(idx)
        cur = parent_mat @ _node_local_matrix(nodes[idx])
        world_mats[idx] = cur
        for child in nodes[idx].get('children', []):
            walk_node(_require_nonneg_int(child, f'nodes[{idx}].children', len(nodes)), cur)

    scenes = gltf_json.get('scenes', [])
    if scene_index is not None:
        if isinstance(scene_index, bool) or not isinstance(scene_index, (int, np.integer)):
            raise ValueError(f'scene_index (--scene) must be a non-negative integer, got {scene_index!r}')
    if scenes:
        raw_scene = gltf_json.get('scene', 0) if scene_index is None else scene_index
        s_idx = _require_nonneg_int(raw_scene, 'GLB scene', len(scenes))
        roots = scenes[s_idx].get('nodes', [])
        for r in roots:
            walk_node(_require_nonneg_int(r, f'scenes[{s_idx}].nodes', len(nodes)), np.eye(4, dtype=np.float64))
    else:
        if scene_index is not None:
            _require_nonneg_int(scene_index, 'GLB scene')
        child_set = {_require_nonneg_int(c, 'node.children', len(nodes)) for n in nodes for c in n.get('children', [])}
        roots = [i for i in range(len(nodes)) if i not in child_set] or list(range(len(nodes)))
        for r in roots:
            walk_node(r, np.eye(4, dtype=np.float64))

    all_verts = []
    all_faces = []
    all_v_luma = []
    all_v_uv = []
    all_v_norm = []
    all_has_vnorm = []
    all_tri_tex = []
    has_any_albedo = False
    v_offset = 0

    def read_normalized_color_luma(acc_idx: int, n_verts: int) -> np.ndarray | None:
        nonlocal has_any_albedo
        acc_idx = _require_nonneg_int(acc_idx, 'COLOR_0 accessor', len(gltf_json.get('accessors', [])))
        acc = gltf_json['accessors'][acc_idx]
        raw_c = _read_gltf_accessor(gltf_json, buffers, acc_idx).astype(np.float32)
        if len(raw_c) > 0 and not np.all(np.isfinite(raw_c)):
            raise ValueError(f'GLB COLOR_0 accessor contains non-finite values (NaN/Inf): {path}')
        if len(raw_c) != n_verts or raw_c.ndim != 2 or raw_c.shape[1] < 3:
            return None
        if not bool(acc.get('normalized', False)):
            ctype = int(acc['componentType'])
            if ctype == 5121:
                raw_c = raw_c / 255.0
            elif ctype == 5123:
                raw_c = raw_c / 65535.0
        rgb = np.clip(raw_c[:, :3], 0.0, 1.0)
        has_any_albedo = True
        return (0.299 * rgb[:, 0] + 0.587 * rgb[:, 1] + 0.114 * rgb[:, 2]).astype(np.float32)

    def append_mesh(mesh_idx: int, mat: np.ndarray):
        nonlocal v_offset, has_any_albedo
        mesh_idx = _require_nonneg_int(mesh_idx, 'mesh', len(meshes))
        mesh = meshes[mesh_idx]
        lin3 = mat[:3, :3]
        det3 = float(np.linalg.det(lin3))
        flip_winding = det3 < 0.0
        try:
            norm_mat = np.linalg.inv(lin3).T
        except np.linalg.LinAlgError:
            norm_mat = lin3

        for prim in mesh.get('primitives', []):
            if 'KHR_draco_mesh_compression' in (prim.get('extensions', {}) or {}):
                raise ValueError(
                    f"Draco-compressed primitive ('KHR_draco_mesh_compression') is not directly supported by offline NumPy baker ({path}); "
                    "decompress first via: npx @gltf-transform/cli copy input.glb output.glb"
                )
            mode = _require_nonneg_int(prim.get('mode', 4), 'primitive.mode')
            if mode not in (4, 5, 6):
                continue
            attrs = prim.get('attributes', {})
            if 'POSITION' not in attrs:
                continue
            pos_acc_idx = _require_nonneg_int(attrs['POSITION'], 'attributes.POSITION', len(gltf_json.get('accessors', [])))
            pos_arr = _read_gltf_accessor(gltf_json, buffers, pos_acc_idx).astype(np.float64)
            if pos_arr.ndim != 2 or pos_arr.shape[1] < 3:
                raise ValueError(f'GLB POSITION accessor must be VEC3, got shape {pos_arr.shape!r}: {path}')
            if len(pos_arr) > 0 and not np.all(np.isfinite(pos_arr)):
                raise ValueError(f'GLB POSITION accessor contains non-finite coordinates (NaN/Inf): {path}')
            n_v = len(pos_arr)
            hom = np.concatenate([pos_arr[:, :3], np.ones((n_v, 1), dtype=np.float64)], axis=1)
            xf64 = (hom @ mat.T)[:, :3]
            if len(xf64) > 0 and not np.all(np.isfinite(xf64)):
                raise ValueError(f'GLB vertex coordinates became non-finite (NaN/Inf) after node transform: {path}')
            with np.errstate(over='ignore', invalid='ignore'):
                xf = xf64.astype(np.float32)
            if len(xf) > 0 and not np.all(np.isfinite(xf)):
                raise ValueError(f'GLB vertex coordinates became non-finite (NaN/Inf) after node transform: {path}')
            if 'indices' in prim:
                idx_acc_i = _require_nonneg_int(prim['indices'], 'primitive.indices', len(gltf_json.get('accessors', [])))
                raw_idx = _read_gltf_accessor(gltf_json, buffers, idx_acc_i).reshape(-1)
                idx64 = raw_idx.astype(np.int64)
                if len(idx64) > 0:
                    min_idx = int(np.min(idx64))
                    max_idx = int(np.max(idx64))
                    if min_idx < 0 or max_idx >= n_v:
                        raise ValueError(
                            f'GLB primitive index out of bounds ([{min_idx}, {max_idx}] for num_verts={n_v}): {path}'
                        )
                idx_arr = idx64.astype(np.int32)
            else:
                idx_arr = np.arange(n_v, dtype=np.int32)
            if mode == 4:
                n_tri = len(idx_arr) // 3
                if n_tri <= 0:
                    continue
                tris = idx_arr[: n_tri * 3].reshape((n_tri, 3))
            elif mode == 5:
                if len(idx_arr) < 3:
                    continue
                k = np.arange(len(idx_arr) - 2)
                i0 = np.where((k & 1) == 0, idx_arr[:-2], idx_arr[1:-1])
                i1 = np.where((k & 1) == 0, idx_arr[1:-1], idx_arr[:-2])
                tris = np.stack([i0, i1, idx_arr[2:]], axis=1)
                tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
                n_tri = len(tris)
                if n_tri <= 0:
                    continue
            else:
                if len(idx_arr) < 3:
                    continue
                i0 = np.full(len(idx_arr) - 2, idx_arr[0], dtype=np.int32)
                tris = np.stack([i0, idx_arr[1:-1], idx_arr[2:]], axis=1)
                tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 0] != tris[:, 2])]
                n_tri = len(tris)
                if n_tri <= 0:
                    continue
            if flip_winding:
                tris = tris[:, [0, 2, 1]]

            # Material baseColorFactor & baseColorTexture
            mat_factor_luma = 1.0
            tex_id = -1
            tex_coord_idx = 0
            khr_tex_xform = None
            if 'material' in prim:
                mat_i = _require_nonneg_int(prim['material'], 'primitive.material', len(materials))
                pbr = materials[mat_i].get('pbrMetallicRoughness', {})
                bcf = pbr.get('baseColorFactor')
                if bcf is not None:
                    if (
                        not isinstance(bcf, (list, tuple))
                        or len(bcf) < 3
                        or not all(
                            not isinstance(c, bool) and isinstance(c, (int, float)) and math.isfinite(float(c))
                            for c in bcf[:4]
                        )
                    ):
                        raise ValueError(f'GLB material baseColorFactor contains non-finite or invalid component: {bcf!r} in {path}')
                    r_b = max(0.0, min(1.0, float(bcf[0])))
                    g_b = max(0.0, min(1.0, float(bcf[1])))
                    b_b = max(0.0, min(1.0, float(bcf[2])))
                    mat_factor_luma = float(0.299 * r_b + 0.587 * g_b + 0.114 * b_b)
                    if abs(mat_factor_luma - 1.0) > 0.02:
                        has_any_albedo = True
                bct = pbr.get('baseColorTexture')
                if isinstance(bct, dict):
                    cand_tc = _require_nonneg_int(bct.get('texCoord', 0), 'baseColorTexture.texCoord')
                    bct_exts = bct.get('extensions') if isinstance(bct.get('extensions'), dict) else {}
                    tt = bct_exts.get('KHR_texture_transform') if isinstance(bct_exts.get('KHR_texture_transform'), dict) else None
                    if tt is not None:
                        khr_tex_xform = tt
                        if 'texCoord' in tt and tt['texCoord'] is not None:
                            cand_tc = _require_nonneg_int(tt['texCoord'], 'KHR_texture_transform.texCoord')
                    cand_tid = _require_nonneg_int(bct.get('index'), 'baseColorTexture.index', len(gltf_json.get('textures', [])))
                    if cand_tid in tex_lumas:
                        tex_id = cand_tid
                        tex_coord_idx = cand_tc
                        has_any_albedo = True

            v_lum = np.full(n_v, mat_factor_luma, dtype=np.float32)
            if 'COLOR_0' in attrs:
                c_lum = read_normalized_color_luma(attrs['COLOR_0'], n_v)
                if c_lum is not None:
                    v_lum = v_lum * c_lum

            for attr_k, attr_acc in attrs.items():
                if attr_k.startswith('TEXCOORD_'):
                    tc_acc_i = _require_nonneg_int(attr_acc, f'attributes.{attr_k}', len(gltf_json.get('accessors', [])))
                    tc_chk = _read_gltf_accessor(gltf_json, buffers, tc_acc_i).astype(np.float32)
                    if len(tc_chk) > 0 and not np.all(np.isfinite(tc_chk)):
                        raise ValueError(f'GLB {attr_k} accessor contains non-finite values (NaN/Inf): {path}')

            uv_attr_name = f'TEXCOORD_{tex_coord_idx}'
            if uv_attr_name in attrs and tex_id >= 0:
                uv_acc_idx = _require_nonneg_int(attrs[uv_attr_name], f'attributes.{uv_attr_name}', len(gltf_json.get('accessors', [])))
                uv_arr = _read_gltf_accessor(gltf_json, buffers, uv_acc_idx).astype(np.float32)
                if uv_arr.ndim == 2 and uv_arr.shape[1] >= 2 and len(uv_arr) == n_v:
                    v_uv = uv_arr[:, :2].astype(np.float32)
                    if khr_tex_xform is not None:
                        raw_sc = khr_tex_xform.get('scale', [1.0, 1.0])
                        raw_off = khr_tex_xform.get('offset', [0.0, 0.0])
                        raw_rot = khr_tex_xform.get('rotation', 0.0)
                        sx = float(raw_sc[0]) if isinstance(raw_sc, (list, tuple)) and len(raw_sc) >= 2 and not isinstance(raw_sc[0], bool) else float('nan')
                        sy = float(raw_sc[1]) if isinstance(raw_sc, (list, tuple)) and len(raw_sc) >= 2 and not isinstance(raw_sc[1], bool) else float('nan')
                        ox = float(raw_off[0]) if isinstance(raw_off, (list, tuple)) and len(raw_off) >= 2 and not isinstance(raw_off[0], bool) else float('nan')
                        oy = float(raw_off[1]) if isinstance(raw_off, (list, tuple)) and len(raw_off) >= 2 and not isinstance(raw_off[1], bool) else float('nan')
                        rot = 0.0 if raw_rot is None else (float(raw_rot) if not isinstance(raw_rot, bool) else float('nan'))
                        if not (math.isfinite(sx) and math.isfinite(sy) and math.isfinite(ox) and math.isfinite(oy) and math.isfinite(rot)):
                            raise ValueError(f'GLB KHR_texture_transform contains non-finite parameters in {path}')
                        uv64 = v_uv.astype(np.float64)
                        su = uv64[:, 0] * sx
                        sv = uv64[:, 1] * sy
                        if rot != 0.0:
                            cr = math.cos(rot)
                            sr = math.sin(rot)
                            u_tx = su * cr + sv * sr + ox
                            v_tx = -su * sr + sv * cr + oy
                        else:
                            u_tx = su + ox
                            v_tx = sv + oy
                        v_uv = np.stack([u_tx, v_tx], axis=1).astype(np.float32)
                        if len(v_uv) > 0 and not np.all(np.isfinite(v_uv)):
                            raise ValueError(f'GLB {uv_attr_name} became non-finite after KHR_texture_transform: {path}')
                else:
                    v_uv = np.zeros((n_v, 2), dtype=np.float32)
                    tex_id = -1
            else:
                v_uv = np.zeros((n_v, 2), dtype=np.float32)
                tex_id = -1

            if 'NORMAL' in attrs:
                norm_acc_i = _require_nonneg_int(attrs['NORMAL'], 'attributes.NORMAL', len(gltf_json.get('accessors', [])))
                n_raw = _read_gltf_accessor(gltf_json, buffers, norm_acc_i).astype(np.float64)
                if len(n_raw) > 0 and not np.all(np.isfinite(n_raw)):
                    raise ValueError(f'GLB NORMAL accessor contains non-finite values (NaN/Inf): {path}')
                if n_raw.ndim == 2 and n_raw.shape[1] >= 3 and len(n_raw) == n_v:
                    n_prod = n_raw[:, :3] @ norm_mat.T
                    if len(n_prod) > 0 and not np.all(np.isfinite(n_prod)):
                        raise ValueError(f'GLB NORMAL became non-finite after node transform: {path}')
                    n_xf = _normalize_rows(n_prod).astype(np.float32)
                    if len(n_xf) > 0 and not np.all(np.isfinite(n_xf)):
                        raise ValueError(f'GLB normalized NORMAL contains non-finite values: {path}')
                    has_vn = np.ones(n_v, dtype=bool)
                else:
                    n_xf = np.zeros((n_v, 3), dtype=np.float32)
                    has_vn = np.zeros(n_v, dtype=bool)
            else:
                n_xf = np.zeros((n_v, 3), dtype=np.float32)
                has_vn = np.zeros(n_v, dtype=bool)

            # Compact away unreferenced vertices (e.g. shared POSITION accessor across scenes/primitives)
            used_local, inv = np.unique(tris, return_inverse=True)
            tris_remapped = inv.reshape(tris.shape).astype(np.int32) + v_offset
            all_verts.append(xf[used_local])
            all_faces.append(tris_remapped)
            all_v_luma.append(v_lum[used_local])
            all_v_uv.append(v_uv[used_local])
            all_v_norm.append(n_xf[used_local])
            all_has_vnorm.append(has_vn[used_local])
            all_tri_tex.append(np.full(n_tri, tex_id, dtype=np.int32))
            v_offset += len(used_local)

    used_node_mesh = False
    if visited_nodes:
        for ni in sorted(visited_nodes):
            node = nodes[ni]
            if 'mesh' in node:
                used_node_mesh = True
                append_mesh(_require_nonneg_int(node['mesh'], f'nodes[{ni}].mesh', len(meshes)), world_mats[ni])
    if not used_node_mesh and not scenes:
        for mi in range(len(meshes)):
            append_mesh(mi, np.eye(4, dtype=np.float64))

    if not all_verts or not all_faces:
        raise ValueError(f'GLB contains no triangle primitives: {path}')
    extras = {
        'has_albedo': has_any_albedo,
        'v_luma': np.concatenate(all_v_luma, axis=0),
        'v_uv': np.concatenate(all_v_uv, axis=0),
        'v_norm': np.concatenate(all_v_norm, axis=0),
        'has_vnorm': np.concatenate(all_has_vnorm, axis=0),
        'tri_tex': np.concatenate(all_tri_tex, axis=0),
        'tex_lumas': tex_lumas,
        'tex_samplers': tex_samplers,
    }
    return np.concatenate(all_verts, axis=0), np.concatenate(all_faces, axis=0), extras


def _load_glb(path: str, scene_index: int | None = None):
    verts, faces, _extras = _load_glb_full(path, scene_index=scene_index)
    return verts, faces


def _normalize_mesh_coords(
    verts: np.ndarray,
    target_height: float,
    foot_y: float,
    yaw_deg: float,
    mirror_x: bool,
    faces: np.ndarray | None = None,
):
    if not (math.isfinite(target_height) and target_height > 0.0):
        raise ValueError(f'target_height (--height) must be finite and > 0, got {target_height!r}')
    if not math.isfinite(foot_y):
        raise ValueError(f'foot_y (--foot-y) must be finite, got {foot_y!r}')
    if not math.isfinite(yaw_deg):
        raise ValueError(f'yaw_deg (--yaw-deg) must be finite, got {yaw_deg!r}')
    v = verts.astype(np.float64).copy()
    if mirror_x:
        v[:, 0] *= -1.0
    if abs(yaw_deg) > 1e-6:
        rad = math.radians(yaw_deg)
        c, s = math.cos(rad), math.sin(rad)
        x_new = v[:, 0] * c + v[:, 2] * s
        z_new = -v[:, 0] * s + v[:, 2] * c
        v[:, 0], v[:, 2] = x_new, z_new

    bounds_v = v[np.unique(faces)] if (faces is not None and len(faces) > 0) else v
    vmin = bounds_v.min(axis=0)
    vmax = bounds_v.max(axis=0)
    span_x = float(vmax[0] - vmin[0])
    span_y = float(vmax[1] - vmin[1])
    span_z = float(vmax[2] - vmin[2])
    span_ref = span_y if span_y > 1e-4 else max(span_x, span_z)
    if not math.isfinite(span_ref) or span_ref <= 1e-6:
        raise ValueError(f'Degenerate mesh bounds (span=({span_x:.6g}, {span_y:.6g}, {span_z:.6g}))')
    scale = target_height / span_ref
    cx = 0.5 * (vmin[0] + vmax[0])
    cz = 0.5 * (vmin[2] + vmax[2])
    v[:, 0] = (v[:, 0] - cx) * scale
    v[:, 1] = (v[:, 1] - vmin[1]) * scale + foot_y
    v[:, 2] = (v[:, 2] - cz) * scale
    return v.astype(np.float32)


def bake_mesh_to_stardust(
    mesh_path: str,
    out_path: str,
    count: int = 240000,
    target_height: float = 1.95,
    foot_y: float = -0.98,
    yaw_deg: float = 0.0,
    mirror_x: bool = False,
    scene_index: int | None = None,
    diag_turntable: str | None = None,
    seed: int = 20260319,
):
    if not isinstance(count, (int, np.integer)) or isinstance(count, bool) or int(count) <= 0:
        raise ValueError(f'count (--count) must be a positive integer, got {count}')
    if isinstance(target_height, bool) or not isinstance(target_height, (int, float, np.number)) or not (math.isfinite(target_height) and target_height > 0.0):
        raise ValueError(f'target_height (--height) must be finite and > 0, got {target_height}')
    if isinstance(foot_y, bool) or not isinstance(foot_y, (int, float, np.number)) or not math.isfinite(foot_y):
        raise ValueError(f'foot_y (--foot-y) must be finite, got {foot_y}')
    if isinstance(yaw_deg, bool) or not isinstance(yaw_deg, (int, float, np.number)) or not math.isfinite(yaw_deg):
        raise ValueError(f'yaw_deg (--yaw-deg) must be finite, got {yaw_deg}')
    if isinstance(seed, bool) or not isinstance(seed, (int, np.integer)) or int(seed) < 0:
        raise ValueError(f'seed (--seed) must be a non-negative integer, got {seed!r}')
    if scene_index is not None and (isinstance(scene_index, bool) or not isinstance(scene_index, (int, np.integer)) or int(scene_index) < 0):
        raise ValueError(f'scene_index (--scene) must be a non-negative integer, got {scene_index!r}')
    _assert_safe_distinct_outputs([mesh_path], [('out_path', out_path), ('diag_turntable', diag_turntable)])
    count = int(count)
    seed = int(seed)
    ext = os.path.splitext(mesh_path)[1].lower()
    extras = None
    if ext == '.glb':
        verts, faces, extras = _load_glb_full(mesh_path, scene_index=scene_index)
    elif ext == '.obj':
        verts, faces = _load_obj(mesh_path)
    else:
        raise ValueError(f'Unsupported mesh format "{ext}" (use .glb or .obj)')

    verts = _normalize_mesh_coords(verts, target_height, foot_y, yaw_deg, mirror_x, faces=faces)
    if mirror_x:
        faces = faces[:, [0, 2, 1]]
    v0 = verts[faces[:, 0]]
    v1 = verts[faces[:, 1]]
    v2 = verts[faces[:, 2]]
    e1 = v1 - v0
    e2 = v2 - v0
    cross = np.cross(e1, e2)
    areas = 0.5 * np.linalg.norm(cross, axis=1)
    valid = areas > 1e-10
    if not np.any(valid):
        raise ValueError(f'Mesh contains no non-degenerate triangles after normalization: {mesh_path}')
    faces = faces[valid]
    v0, v1, v2 = v0[valid], v1[valid], v2[valid]
    cross = cross[valid]
    areas = areas[valid]
    face_normals = _normalize_rows(cross)
    valid_tri_tex = extras['tri_tex'][valid] if extras is not None else None

    # Smooth vertex normals via area-weighted accumulation (blended with authored GLB normals when present)
    v_normals = np.zeros_like(verts, dtype=np.float64)
    np.add.at(v_normals, faces[:, 0], cross)
    np.add.at(v_normals, faces[:, 1], cross)
    np.add.at(v_normals, faces[:, 2], cross)
    v_normals = _normalize_rows(v_normals).astype(np.float32)
    if extras is not None and np.any(extras['has_vnorm']):
        auth_n = extras['v_norm'].copy()
        if mirror_x:
            auth_n[:, 0] *= -1.0
        if abs(yaw_deg) > 1e-6:
            rad = math.radians(yaw_deg)
            c, s = math.cos(rad), math.sin(rad)
            nx = auth_n[:, 0] * c + auth_n[:, 2] * s
            nz = -auth_n[:, 0] * s + auth_n[:, 2] * c
            auth_n[:, 0], auth_n[:, 2] = nx, nz
        mask_vn = extras['has_vnorm']
        v_normals[mask_vn] = _normalize_rows(0.65 * auth_n[mask_vn] + 0.35 * v_normals[mask_vn]).astype(np.float32)

    probs = areas.astype(np.float64) / float(np.sum(areas, dtype=np.float64))
    rng = np.random.default_rng(seed)
    tri_idx = rng.choice(len(faces), size=count, p=probs)

    r1 = np.sqrt(rng.random(count, dtype=np.float32))
    r2 = rng.random(count, dtype=np.float32)
    w0 = 1.0 - r1
    w1 = r1 * (1.0 - r2)
    w2 = r1 * r2

    f_sel = faces[tri_idx]
    p0 = v0[tri_idx]
    p1 = v1[tri_idx]
    p2 = v2[tri_idx]
    pts = p0 * w0[:, None] + p1 * w1[:, None] + p2 * w2[:, None]

    n0 = v_normals[f_sel[:, 0]]
    n1 = v_normals[f_sel[:, 1]]
    n2 = v_normals[f_sel[:, 2]]
    snorm = _normalize_rows(n0 * w0[:, None] + n1 * w1[:, None] + n2 * w2[:, None])
    fnorm = face_normals[tri_idx]

    # True 3D sculptural key/rim shading + geometric crease/curvature highlight + optional GLB albedo modulation
    key_dir = _normalize_rows(np.array([[-0.42, 0.72, 0.55]], dtype=np.float32))[0]
    fill_dir = _normalize_rows(np.array([[0.58, 0.25, 0.78]], dtype=np.float32))[0]
    ndotl_key = np.clip(snorm @ key_dir, 0.0, 1.0)
    ndotl_fill = np.clip(snorm @ fill_dir, 0.0, 1.0)
    hemi_ao = np.clip(0.55 + 0.45 * snorm[:, 1], 0.22, 1.0)
    crease = np.clip(1.0 - np.abs(np.sum(snorm * fnorm, axis=1)), 0.0, 1.0)
    rim = np.clip(1.0 - np.abs(snorm[:, 2]), 0.0, 1.0) ** 1.45

    shade_lum = 0.18 + 0.58 * ndotl_key + 0.16 * ndotl_fill + 0.14 * hemi_ao + 0.22 * np.sqrt(crease)
    albedo_edge = np.zeros(count, dtype=np.float32)
    if extras is not None and extras['has_albedo']:
        vl = extras['v_luma']
        albedo = vl[f_sel[:, 0]] * w0 + vl[f_sel[:, 1]] * w1 + vl[f_sel[:, 2]] * w2
        if valid_tri_tex is not None and extras['tex_lumas']:
            t_ids = valid_tri_tex[tri_idx]
            v_uv = extras['v_uv']
            uv_s = v_uv[f_sel[:, 0]] * w0[:, None] + v_uv[f_sel[:, 1]] * w1[:, None] + v_uv[f_sel[:, 2]] * w2[:, None]
            tex_samplers = extras.get('tex_samplers', {})
            for tid, tex_map in extras['tex_lumas'].items():
                m_tid = t_ids == tid
                if not np.any(m_tid):
                    continue
                wrap_s, wrap_t = tex_samplers.get(tid, (10497, 10497))
                u_raw = uv_s[m_tid, 0]
                v_raw = uv_s[m_tid, 1]
                t_val = _sample_gltf_texture_bilinear(tex_map, u_raw, v_raw, wrap_s, wrap_t)
                du = 1.0 / max(16.0, float(tex_map.shape[1]))
                dv = 1.0 / max(16.0, float(tex_map.shape[0]))
                tx_dx = _sample_gltf_texture_bilinear(tex_map, u_raw + du, v_raw, wrap_s, wrap_t) - t_val
                tx_dy = _sample_gltf_texture_bilinear(tex_map, u_raw, v_raw + dv, wrap_s, wrap_t) - t_val
                albedo[m_tid] *= t_val
                albedo_edge[m_tid] = np.clip(np.hypot(tx_dx, tx_dy) * 4.5, 0.0, 1.0)
        p95 = max(0.15, float(np.percentile(albedo, 95)))
        alb_norm = np.clip(albedo / p95, 0.18, 1.18)
        shade_lum = shade_lum * (0.42 + 0.72 * alb_norm)

    lum = np.clip(shade_lum, 0.14, 1.0)
    edge = np.clip(0.55 * np.sqrt(crease) + 0.45 * rim * (0.45 + 0.55 * ndotl_key) + 0.35 * albedo_edge, 0.0, 1.0)
    p_seed = rng.random(count, dtype=np.float32)
    size = (0.86 + 0.48 * np.power(p_seed, 1.55) + 0.26 * edge).astype(np.float32)
    aura_flag = np.where((edge > 0.78) & (p_seed > 0.96), 0.18, 0.0).astype(np.float32)

    buf = np.empty((count, 8), dtype=np.float32)
    buf[:, 0:3] = pts
    buf[:, 3] = size
    buf[:, 4] = lum
    buf[:, 5] = edge
    buf[:, 6] = p_seed
    buf[:, 7] = aura_flag

    buf = np.ascontiguousarray(buf, dtype='<f4')
    if buf.size == 0 or not np.all(np.isfinite(buf)):
        raise ValueError(f'Refusing to write non-finite or empty stardust buffer to {out_path}')
    _atomic_write_buffer(buf, out_path)
    if diag_turntable:
        _save_turntable_diag(pts, lum, diag_turntable)
    return {
        'count': count,
        'bytes': int(buf.nbytes),
        'xRange': (float(pts[:, 0].min()), float(pts[:, 0].max())),
        'yRange': (float(pts[:, 1].min()), float(pts[:, 1].max())),
        'zRange': (float(pts[:, 2].min()), float(pts[:, 2].max())),
        **({'diagTurntable': diag_turntable} if diag_turntable else {}),
    }


def _estimate_corner_bg_rgb(rgb: np.ndarray) -> np.ndarray:
    """Estimate studio background RGB from image corners (handles both #000000 and dark charcoal backdrops)."""
    h, w, _ = rgb.shape
    m = max(4, min(18, h // 20, w // 20))
    samples = np.concatenate(
        [
            rgb[:m, :m].reshape(-1, 3),
            rgb[:m, -m:].reshape(-1, 3),
            rgb[-m:, :m].reshape(-1, 3),
            rgb[-m:, -m:].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(samples, axis=0).astype(np.float32)


def _extract_view_dict(img_rgba, bg_threshold: float, strip_plinth: bool, bg_rgb=None, trim_bottom_frac: float = 0.0):
    from PIL import Image, ImageFilter

    arr = np.asarray(img_rgba.convert('RGBA'), dtype=np.float32) / 255.0
    rgb = arr[:, :, :3]
    alpha = arr[:, :, 3]
    has_alpha = float(alpha.min()) < 0.95
    rgb_eff = (rgb * alpha[:, :, None]) if has_alpha else rgb
    luma = 0.299 * rgb_eff[:, :, 0] + 0.587 * rgb_eff[:, :, 1] + 0.114 * rgb_eff[:, :, 2]

    # Auto-detect transparent PNG vs opaque dark/charcoal studio backdrop
    if has_alpha:
        mask = alpha > 0.18
    else:
        ref_bg = _estimate_corner_bg_rgb(rgb) if bg_rgb is None else bg_rgb
        bg_luma = float(0.299 * ref_bg[0] + 0.587 * ref_bg[1] + 0.114 * ref_bg[2])
        diff = np.linalg.norm(rgb - ref_bg[None, None, :], axis=2)
        # Keep deep bronze shadow crevices without letting charcoal studio noise bleed in
        thr = max(bg_threshold, 0.032)
        mask = (diff > thr * 1.15) | ((luma - bg_luma) > thr)
        try:
            from scipy.ndimage import binary_closing, binary_opening

            # Close 1px deep-shadow creases WITHOUT binary_fill_holes (never fill cutouts between legs/arms!)
            mask = binary_closing(mask, iterations=1)
            mask = binary_opening(mask, iterations=1)
        except Exception:
            pass

    if strip_plinth:
        h, w = mask.shape
        row_widths = mask.sum(axis=1)
        valid_rows = np.where(row_widths > max(6, int(w * 0.02)))[0]
        if len(valid_rows) > 20:
            y_top, y_bot = int(valid_rows[0]), int(valid_rows[-1])
            mid_span = y_bot - y_top
            ref_slice = row_widths[y_top + int(mid_span * 0.55) : y_top + int(mid_span * 0.80)]
            ref_w = float(np.median(ref_slice)) if len(ref_slice) > 0 else float(row_widths.max())
            cut_y = y_bot
            for y in range(y_bot, y_top + int(mid_span * 0.84), -1):
                if row_widths[y] > ref_w * 1.38:
                    cut_y = y
                else:
                    break
            if cut_y < y_bot:
                mask[cut_y:, :] = False

    ys, xs = np.where(mask)
    if len(ys) < 20:
        raise ValueError('Empty silhouette mask in view image; check --bg-threshold or background contrast.')
    y0, y1 = int(ys.min()), int(ys.max())
    if trim_bottom_frac > 0.0:
        y1_trim = y1 - int(round((y1 - y0) * min(0.25, float(trim_bottom_frac))))
        if y1_trim > y0 + 20:
            mask[y1_trim + 1 :, :] = False
            ys, xs = np.where(mask)
            y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())

    # Full-resolution unsharp luminance for crisp eyes, cheekbones, buttons & cloth folds
    gray_img = Image.fromarray(np.clip(luma * 255.0, 0, 255).astype(np.uint8))
    sharp_img = gray_img.filter(ImageFilter.UnsharpMask(radius=1.5, percent=175, threshold=2))
    luma_sharp = np.asarray(sharp_img, dtype=np.float32) / 255.0

    gx = np.abs(np.diff(luma_sharp, axis=1, prepend=luma_sharp[:, :1]))
    gy = np.abs(np.diff(luma_sharp, axis=0, prepend=luma_sharp[:1, :]))
    edge_map = np.clip(np.sqrt(gx * gx + gy * gy) * 5.2, 0.0, 1.0)

    return {
        'mask': mask[y0 : y1 + 1, x0 : x1 + 1],
        'luma': luma_sharp[y0 : y1 + 1, x0 : x1 + 1],
        'edge': edge_map[y0 : y1 + 1, x0 : x1 + 1],
    }


def _load_view_image(path: str, bg_threshold: float, strip_plinth: bool, trim_bottom_frac: float = 0.0):
    from PIL import Image, ImageOps

    with Image.open(path) as raw_im:
        img = ImageOps.exif_transpose(raw_im).copy()
    return _extract_view_dict(img, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac)


def _split_sheet4_views(sheet_path: str, bg_threshold: float, strip_plinth: bool, trim_bottom_frac: float = 0.0):
    """Auto-slice a 4-panel orthographic turnaround sheet: [Front 0°, Left-Side facing +Z right, Back 180°, Right-Side facing +Z left]."""
    from PIL import Image, ImageOps

    with Image.open(sheet_path) as raw_im:
        im = ImageOps.exif_transpose(raw_im).convert('RGBA')
    arr = np.asarray(im, dtype=np.float32) / 255.0
    rgb = arr[:, :, :3]
    alpha = arr[:, :, 3]
    h, w = rgb.shape[:2]
    ref_bg = _estimate_corner_bg_rgb(rgb)
    if float(alpha.min()) < 0.95:
        active = alpha > 0.18
    else:
        diff = np.linalg.norm(rgb - ref_bg[None, None, :], axis=2)
        bg_luma = float(0.299 * ref_bg[0] + 0.587 * ref_bg[1] + 0.114 * ref_bg[2])
        luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
        thr = max(bg_threshold, 0.036)
        active = (diff > thr * 1.25) | ((luma - bg_luma) > thr)

    col_active = active.sum(axis=0) > max(8, int(h * 0.015))
    segments = []
    in_seg = False
    start = 0
    min_panel_w = max(20, int(w * 0.05))
    for x in range(w):
        if col_active[x] and not in_seg:
            start = x
            in_seg = True
        elif not col_active[x] and in_seg:
            if x - start >= min_panel_w:
                segments.append((start, x))
            in_seg = False
    if in_seg and w - start >= min_panel_w:
        segments.append((start, w))

    if len(segments) != 4:
        # Fallback to equal quarter split if panels touch marginally
        q = w // 4
        segments = [(0, q), (q, q * 2), (q * 2, q * 3), (q * 3, w)]

    row_active = active.sum(axis=1) > max(8, int(w * 0.01))
    ys = np.where(row_active)[0]
    y0 = max(0, int(ys[0]) - 4) if len(ys) else 0
    y1 = min(h, int(ys[-1]) + 5) if len(ys) else h

    # Panel order: 0=front, 1=left (-X camera -> front +Z on right), 2=back, 3=right (+X camera -> front +Z on left)
    names = ('front', 'left', 'back', 'right')
    out = {}
    for name, (x0, x1) in zip(names, segments):
        crop = im.crop((max(0, x0 - 6), y0, min(w, x1 + 6), y1))
        out[name] = _extract_view_dict(crop, bg_threshold, strip_plinth, bg_rgb=ref_bg, trim_bottom_frac=trim_bottom_frac)
    return out


def _resample_mask_bilinear(mask: np.ndarray, out_h: int, out_w: int) -> np.ndarray:
    from PIL import Image

    im_m = Image.fromarray((mask.astype(np.uint8) * 255)).resize((out_w, out_h), Image.Resampling.BILINEAR)
    return (np.asarray(im_m, dtype=np.float32) / 255.0) > 0.45


def _smooth_3d_field(vol: np.ndarray, sigma: float = 1.25) -> np.ndarray:
    try:
        from scipy.ndimage import gaussian_filter

        return gaussian_filter(vol, sigma=sigma).astype(np.float32)
    except Exception:
        out = vol.astype(np.float32).copy()
        for _ in range(2):
            out = (
                out
                + np.roll(out, 1, 0)
                + np.roll(out, -1, 0)
                + np.roll(out, 1, 1)
                + np.roll(out, -1, 1)
                + np.roll(out, 1, 2)
                + np.roll(out, -1, 2)
            ) / 7.0
        return out


def _save_turntable_diag(pts: np.ndarray, lum: np.ndarray, diag_path: str):
    from PIL import Image

    angles = [-45, -24, 0, 24, 45, 90]
    pw, ph = 360, 540
    strip = Image.new('RGB', (pw * len(angles), ph), (6, 7, 10))
    for idx, deg in enumerate(angles):
        rad = np.deg2rad(deg)
        c, s = np.cos(rad), np.sin(rad)
        vx = pts[:, 0] * c - pts[:, 2] * s
        vy = pts[:, 1]
        vz = pts[:, 0] * s + pts[:, 2] * c
        z_cam = 2.65 - vz
        valid = z_cam > 0.3
        px_s = (vx[valid] / z_cam[valid]) * 520.0 + pw * 0.5
        py_s = (-vy[valid] / z_cam[valid]) * 520.0 + ph * 0.52
        xi = np.round(px_s).astype(np.int32)
        yi = np.round(py_s).astype(np.int32)
        in_b = (xi >= 0) & (xi < pw) & (yi >= 0) & (yi < ph)
        xi, yi = xi[in_b], yi[in_b]
        zc = z_cam[valid][in_b]
        lv = lum[valid][in_b]
        order = np.argsort(-zc)
        canvas = np.zeros((ph, pw, 3), dtype=np.float32)
        canvas[:, :, 0] = 6.0
        canvas[:, :, 1] = 7.0
        canvas[:, :, 2] = 10.0
        canvas[yi[order], xi[order], 0] = np.clip(lv[order] * 255.0 * 1.05, 0, 255)
        canvas[yi[order], xi[order], 1] = np.clip(lv[order] * 222.0, 0, 255)
        canvas[yi[order], xi[order], 2] = np.clip(lv[order] * 145.0 * 0.92, 0, 255)
        strip.paste(Image.fromarray(canvas.astype(np.uint8)), (idx * pw, 0))
    diag_abs = os.path.abspath(diag_path)
    os.makedirs(os.path.dirname(diag_abs), exist_ok=True)
    tmp_diag = f'{diag_abs}.{os.getpid()}.tmp.png'
    try:
        strip.save(tmp_diag, format='PNG')
        with Image.open(tmp_diag) as check_im:
            check_im.verify()
        os.replace(tmp_diag, diag_abs)
    finally:
        if os.path.exists(tmp_diag):
            try:
                os.remove(tmp_diag)
            except OSError:
                pass


def _bake_views_hd_3d(
    v_front: dict,
    v_right: dict,
    out_path: str,
    v_back: dict = None,
    v_left: dict = None,
    count: int = 260000,
    voxel_res: int = 260,
    target_height: float = 1.98,
    foot_y: float = -0.98,
    yaw_deg: float = 0.0,
    mirror_x: bool = False,
    leg_disambig: str = 'none',
    head_boost: float = 2.0,
    min_component_ratio: float = 0.005,
    diag_turntable: str = None,
    seed: int = 20260319,
):
    """
    True 3D Multi-View HD Bilinear Visual Hull (v3.29.2):
    1. Carves a high-resolution 3D occupancy volume across Front (+Z), Right (+X), Back (-Z), Left (-X) views;
    2. Optionally disambiguates striding legs so 2x2 silhouette intersection never spawns phantom legs;
    3. Keeps strictly the single largest 3D connected component (zero floating shards);
    4. Extracts a watertight 6-connected zero-crossing shell with Newton projection onto exact isosurface;
    5. Projects full-resolution unsharp-masked view textures directly via continuous bilinear UV sampling (zero voxel pixelation/striping!).
    """
    if not isinstance(count, (int, np.integer)) or isinstance(count, bool) or int(count) <= 0:
        raise ValueError(f'count (--count) must be a positive integer, got {count}')
    if isinstance(voxel_res, bool) or not isinstance(voxel_res, (int, np.integer)) or int(voxel_res) < 1:
        raise ValueError(f'voxel_res (--voxel-res) must be an integer >= 1, got {voxel_res}')
    if isinstance(target_height, bool) or not isinstance(target_height, (int, float, np.number)) or not (math.isfinite(target_height) and target_height > 0.0):
        raise ValueError(f'target_height (--height) must be finite and > 0, got {target_height}')
    if isinstance(foot_y, bool) or not isinstance(foot_y, (int, float, np.number)) or not math.isfinite(foot_y):
        raise ValueError(f'foot_y (--foot-y) must be finite, got {foot_y}')
    if isinstance(yaw_deg, bool) or not isinstance(yaw_deg, (int, float, np.number)) or not math.isfinite(yaw_deg):
        raise ValueError(f'yaw_deg (--yaw-deg) must be finite, got {yaw_deg}')
    if isinstance(head_boost, bool) or not isinstance(head_boost, (int, float, np.number)) or not (math.isfinite(head_boost) and head_boost >= 0.0):
        raise ValueError(f'head_boost (--head-boost) must be finite and >= 0, got {head_boost}')
    if isinstance(min_component_ratio, bool) or not isinstance(min_component_ratio, (int, float, np.number)) or not (math.isfinite(min_component_ratio) and 0.0 <= min_component_ratio <= 1.0):
        raise ValueError(f'min_component_ratio (--min-component-ratio) must be finite in [0.0, 1.0], got {min_component_ratio}')
    count = int(count)
    ny = max(64, int(voxel_res))
    aspect_x = v_front['mask'].shape[1] / max(1.0, float(v_front['mask'].shape[0]))
    aspect_z = v_right['mask'].shape[1] / max(1.0, float(v_right['mask'].shape[0]))
    nx = max(32, int(round(ny * aspect_x)))
    nz = max(32, int(round(ny * aspect_z)))

    pad = 6
    grid_x, grid_y, grid_z = nx + pad * 2, ny + pad * 2, nz + pad * 2

    fm = _resample_mask_bilinear(v_front['mask'], ny, nx)
    rm = _resample_mask_bilinear(v_right['mask'][:, ::-1], ny, nz)

    try:
        from scipy.ndimage import binary_dilation, label as cc_label
    except Exception:
        binary_dilation = None
        cc_label = None

    if v_back is not None:
        bm = _resample_mask_bilinear(v_back['mask'][:, ::-1], ny, nx)
        if binary_dilation is not None:
            fb = (fm & binary_dilation(bm, iterations=1)) | (bm & binary_dilation(fm, iterations=1))
        else:
            fb = fm & bm
    else:
        fb = fm

    if v_left is not None:
        lm = _resample_mask_bilinear(v_left['mask'], ny, nz)
        if binary_dilation is not None:
            rl_m = (rm & binary_dilation(lm, iterations=1)) | (lm & binary_dilation(rm, iterations=1))
        else:
            rl_m = rm & lm
    else:
        rl_m = rm

    def _compute_span_maps(mask_2d: np.ndarray):
        h_rows, w_cols = mask_2d.shape
        c_map = np.zeros((h_rows, w_cols), dtype=np.float32)
        r_map = np.ones((h_rows, w_cols), dtype=np.float32)
        for ry in range(h_rows):
            row = mask_2d[ry]
            if not np.any(row):
                continue
            padded = np.concatenate(([False], row, [False]))
            diffs = np.flatnonzero(padded[1:] != padded[:-1])
            for k in range(0, len(diffs), 2):
                s_idx = int(diffs[k])
                e_idx = int(diffs[k + 1]) - 1
                c_map[ry, s_idx : e_idx + 1] = 0.5 * (s_idx + e_idx)
                r_map[ry, s_idx : e_idx + 1] = 0.5 * (e_idx - s_idx + 1)
        return c_map, r_map

    cx_map, rx_map = _compute_span_maps(fb)
    cz_map, rz_map = _compute_span_maps(rl_m)
    xs_idx = np.arange(nx, dtype=np.float32)[None, :, None]
    zs_idx = np.arange(nz, dtype=np.float32)[None, None, :]
    ellip_x = (xs_idx - cx_map[:, :, None]) / np.maximum(1.5, rx_map[:, :, None])
    ellip_z = (zs_idx - cz_map[:, None, :]) / np.maximum(1.5, rz_map[:, None, :])
    core = (fb[:, :, None] & rl_m[:, None, :]) & ((ellip_x * ellip_x + ellip_z * ellip_z) <= 1.05)

    # Optional striding-leg quadrant disambiguation for wide lunges (eliminates 2 visual-hull phantom legs)
    if leg_disambig in ('fwd-right', 'fwd-left'):
        yy = np.linspace(0.0, 1.0, ny)[:, None, None]
        xx = np.linspace(-1.0, 1.0, nx)[None, :, None]
        zz = np.linspace(-1.0, 1.0, nz)[None, None, :]
        leg_zone = (yy > 0.615) & (yy < 0.945)
        if leg_disambig == 'fwd-right':
            # Front leg at (+X, +Z), rear leg at (-X, -Z)
            core[leg_zone & (((xx < -0.05) & (zz > 0.06)) | ((xx > 0.05) & (zz < -0.06)))] = False
        else:
            # Front leg at (-X, +Z), rear leg at (+X, -Z)
            core[leg_zone & (((xx > 0.05) & (zz > 0.06)) | ((xx < -0.05) & (zz < -0.06)))] = False

    # Retain main sculpture plus valid detached 4-view props/sub-subjects above min_component_ratio (filtering noise)
    if cc_label is not None and min_component_ratio > 0.0:
        labeled, n_comp = cc_label(core)
        if n_comp > 1:
            sizes = np.bincount(labeled.ravel())
            sizes[0] = 0
            max_sz = int(sizes.max())
            if min_component_ratio >= 1.0:
                core = labeled == int(sizes.argmax())
            else:
                min_sz = max(8, int(round(max_sz * float(min_component_ratio))))
                keep_ids = sizes >= min_sz
                keep_ids[0] = False
                keep_ids[int(sizes.argmax())] = True
                core = keep_ids[labeled]

    occ = np.zeros((grid_y, grid_x, grid_z), dtype=np.float32)
    occ[pad : pad + ny, pad : pad + nx, pad : pad + nz] = core.astype(np.float32)
    smooth = _smooth_3d_field(occ, sigma=1.25)

    gy_f = -(np.roll(smooth, -1, 0) - np.roll(smooth, 1, 0)) * 0.5
    gx_f = -(np.roll(smooth, -1, 1) - np.roll(smooth, 1, 1)) * 0.5
    gz_f = -(np.roll(smooth, -1, 2) - np.roll(smooth, 1, 2)) * 0.5
    grad_mag = np.sqrt(gx_f * gx_f + gy_f * gy_f + gz_f * gz_f)

    # Watertight 6-connected zero-crossing shell (eliminates hollow stripes on thin Z slices!)
    iso = 0.45
    inside = smooth >= iso
    surf_mask = inside & (
        (~np.roll(inside, 1, 0))
        | (~np.roll(inside, -1, 0))
        | (~np.roll(inside, 1, 1))
        | (~np.roll(inside, -1, 1))
        | (~np.roll(inside, 1, 2))
        | (~np.roll(inside, -1, 2))
    )
    sy, sx, sz = np.where(surf_mask)
    if len(sy) < 80:
        raise ValueError('Multi-view visual hull produced too few surface voxels; check view alignment.')

    rng = np.random.default_rng(seed)
    if head_boost > 1.01:
        vy_norm = (sy.astype(np.float32) - pad) / float(ny)
        surf_w = np.ones(len(sy), dtype=np.float64)
        surf_w[(vy_norm >= 0.04) & (vy_norm <= 0.34)] *= float(head_boost)
        surf_w /= surf_w.sum()
        pick = rng.choice(len(sy), size=count, replace=True, p=surf_w)
    else:
        pick = rng.integers(0, len(sy), size=count)

    py = sy[pick].astype(np.float32) + (rng.random(count, dtype=np.float32) - 0.5) * 0.90
    px = sx[pick].astype(np.float32) + (rng.random(count, dtype=np.float32) - 0.5) * 0.90
    pz = sz[pick].astype(np.float32) + (rng.random(count, dtype=np.float32) - 0.5) * 0.90

    iy = np.clip(np.round(py).astype(np.int32), 0, grid_y - 1)
    ix = np.clip(np.round(px).astype(np.int32), 0, grid_x - 1)
    iz = np.clip(np.round(pz).astype(np.int32), 0, grid_z - 1)
    s_val = smooth[iy, ix, iz]
    normals = _normalize_rows(np.stack([gx_f[iy, ix, iz], -gy_f[iy, ix, iz], gz_f[iy, ix, iz]], axis=1))

    g_raw = np.maximum(grad_mag[iy, ix, iz], 0.15)
    step = np.clip((s_val - iso) / g_raw, -0.65, 0.65)
    px = px + (gx_f[iy, ix, iz] / g_raw) * step
    py = py + (gy_f[iy, ix, iz] / g_raw) * step
    pz = pz + (gz_f[iy, ix, iz] / g_raw) * step

    # Continuous normalized [0, 1] UV coordinates directly into FULL-RES source views
    u_x = np.clip((px - pad) / max(1.0, float(nx - 1)), 0.0, 1.0)
    u_y = np.clip((py - pad) / max(1.0, float(ny - 1)), 0.0, 1.0)
    u_z = np.clip((pz - pad) / max(1.0, float(nz - 1)), 0.0, 1.0)

    fl_hd = _bilinear_sample(v_front['luma'], u_x, u_y)
    fe_hd = _bilinear_sample(v_front['edge'], u_x, u_y)
    if v_back is not None:
        bl_hd = _bilinear_sample(v_back['luma'][:, ::-1], u_x, u_y)
        be_hd = _bilinear_sample(v_back['edge'][:, ::-1], u_x, u_y)
    else:
        bl_hd, be_hd = fl_hd * 0.55, fe_hd * 0.35

    rl_hd = _bilinear_sample(v_right['luma'][:, ::-1], u_z, u_y)
    re_hd = _bilinear_sample(v_right['edge'][:, ::-1], u_z, u_y)
    if v_left is not None:
        ll_hd = _bilinear_sample(v_left['luma'], u_z, u_y)
        le_hd = _bilinear_sample(v_left['edge'], u_z, u_y)
    else:
        ll_hd, le_hd = rl_hd * 0.88, re_hd * 0.82

    w_f = np.clip(normals[:, 2], 0.0, 1.0) ** 2.0 + 1e-4
    w_b = np.clip(-normals[:, 2], 0.0, 1.0) ** 2.0 + 1e-4
    w_r = np.clip(normals[:, 0], 0.0, 1.0) ** 2.0 + 1e-4
    w_l = np.clip(-normals[:, 0], 0.0, 1.0) ** 2.0 + 1e-4
    w_sum = w_f + w_b + w_r + w_l

    proj_luma = (w_f * fl_hd + w_b * bl_hd + w_r * rl_hd + w_l * ll_hd) / w_sum
    proj_edge = (w_f * fe_hd + w_b * be_hd + w_r * re_hd + w_l * le_hd) / w_sum

    scale = target_height / float(ny)
    wx = (px - pad - nx * 0.5) * scale
    wy = (ny - (py - pad)) * scale + foot_y
    wz = (pz - pad - nz * 0.5) * scale
    r_normals = normals.copy()

    if mirror_x:
        wx = -wx
        r_normals[:, 0] = -r_normals[:, 0]

    if abs(yaw_deg) > 1e-6:
        rad = math.radians(yaw_deg)
        cr, sr = math.cos(rad), math.sin(rad)
        nwx = wx * cr + wz * sr
        nwz = -wx * sr + wz * cr
        nnx = r_normals[:, 0] * cr + r_normals[:, 2] * sr
        nnz = -r_normals[:, 0] * sr + r_normals[:, 2] * cr
        wx, wz = nwx, nwz
        r_normals[:, 0], r_normals[:, 2] = nnx, nnz

    wx = wx - float(wx.mean())
    wy = wy - float(wy.min()) + foot_y
    pts = np.stack([wx, wy, wz], axis=1).astype(np.float32)

    key_dir = _normalize_rows(np.array([[-0.35, 0.70, 0.62]], dtype=np.float32))[0]
    ndotl = np.clip(r_normals @ key_dir, 0.0, 1.0)
    lum = np.clip(0.14 + 0.68 * np.power(np.clip(proj_luma, 0.0, 1.0), 0.92) + 0.24 * ndotl, 0.12, 1.0).astype(np.float32)
    edge = np.clip(0.78 * proj_edge + 0.22 * (1.0 - np.abs(r_normals[:, 2])) * ndotl, 0.0, 1.0).astype(np.float32)
    p_seed = rng.random(count, dtype=np.float32)
    size = (0.80 + 0.38 * np.power(p_seed, 1.6) + 0.20 * edge).astype(np.float32)
    aura_flag = np.where((edge > 0.82) & (p_seed > 0.97), 0.14, 0.0).astype(np.float32)

    buf = np.empty((count, 8), dtype=np.float32)
    buf[:, 0:3] = pts
    buf[:, 3] = size
    buf[:, 4] = lum
    buf[:, 5] = edge
    buf[:, 6] = p_seed
    buf[:, 7] = aura_flag

    buf = np.ascontiguousarray(buf, dtype='<f4')
    if buf.size == 0 or not np.all(np.isfinite(buf)):
        raise ValueError(f'Refusing to write non-finite or empty stardust buffer to {out_path}')
    _atomic_write_buffer(buf, out_path)

    if diag_turntable:
        _save_turntable_diag(pts, lum, diag_turntable)

    return {
        'count': count,
        'bytes': int(buf.nbytes),
        'grid': (nx, ny, nz),
        'xRange': (float(pts[:, 0].min()), float(pts[:, 0].max())),
        'yRange': (float(pts[:, 1].min()), float(pts[:, 1].max())),
        'zRange': (float(pts[:, 2].min()), float(pts[:, 2].max())),
    }


def bake_multiview_visual_hull(
    front_path: str,
    side_path: str,
    out_path: str,
    back_path: str = None,
    left_path: str = None,
    count: int = 260000,
    voxel_res: int = 260,
    target_height: float = 1.98,
    foot_y: float = -0.98,
    bg_threshold: float = 0.04,
    strip_plinth: bool = False,
    trim_bottom_frac: float = 0.0,
    yaw_deg: float = 0.0,
    mirror_x: bool = False,
    leg_disambig: str = 'none',
    head_boost: float = 2.0,
    min_component_ratio: float = 0.005,
    diag_turntable: str = None,
    seed: int = 20260319,
):
    if isinstance(seed, bool) or not isinstance(seed, (int, np.integer)) or int(seed) < 0:
        raise ValueError(f'seed (--seed) must be a non-negative integer, got {seed!r}')
    _assert_safe_distinct_outputs(
        [p for p in [front_path, side_path, back_path, left_path] if p],
        [('out_path', out_path), ('diag_turntable', diag_turntable)],
    )
    v_front = _load_view_image(front_path, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac)
    v_right = _load_view_image(side_path, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac)
    v_back = _load_view_image(back_path, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac) if back_path else None
    v_left = _load_view_image(left_path, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac) if left_path else None
    return _bake_views_hd_3d(
        v_front=v_front,
        v_right=v_right,
        out_path=out_path,
        v_back=v_back,
        v_left=v_left,
        count=count,
        voxel_res=voxel_res,
        target_height=target_height,
        foot_y=foot_y,
        yaw_deg=yaw_deg,
        mirror_x=mirror_x,
        leg_disambig=leg_disambig,
        head_boost=head_boost,
        min_component_ratio=min_component_ratio,
        diag_turntable=diag_turntable,
        seed=seed,
    )


def bake_sheet4_to_stardust(
    sheet_path: str,
    out_path: str,
    count: int = 260000,
    voxel_res: int = 260,
    target_height: float = 1.98,
    foot_y: float = -0.98,
    bg_threshold: float = 0.04,
    strip_plinth: bool = False,
    trim_bottom_frac: float = 0.0,
    yaw_deg: float = 0.0,
    mirror_x: bool = False,
    leg_disambig: str = 'none',
    head_boost: float = 2.0,
    min_component_ratio: float = 0.005,
    diag_turntable: str = None,
    seed: int = 20260319,
):
    if isinstance(seed, bool) or not isinstance(seed, (int, np.integer)) or int(seed) < 0:
        raise ValueError(f'seed (--seed) must be a non-negative integer, got {seed!r}')
    _assert_safe_distinct_outputs([sheet_path], [('out_path', out_path), ('diag_turntable', diag_turntable)])
    views = _split_sheet4_views(sheet_path, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac)
    return _bake_views_hd_3d(
        v_front=views['front'],
        v_right=views['right'],
        out_path=out_path,
        v_back=views['back'],
        v_left=views['left'],
        count=count,
        voxel_res=voxel_res,
        target_height=target_height,
        foot_y=foot_y,
        yaw_deg=yaw_deg,
        mirror_x=mirror_x,
        leg_disambig=leg_disambig,
        head_boost=head_boost,
        min_component_ratio=min_component_ratio,
        diag_turntable=diag_turntable,
        seed=seed,
    )


def _write_synthetic_glb(path: str, two_scenes: bool = False):
    verts = np.array(
        [
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.6, 0.0, 0.0],
            [-0.6, 0.0, 0.0],
            [0.0, 0.0, 0.6],
            [0.0, 0.0, -0.6],
        ],
        dtype=np.float32,
    )
    idxs = np.array(
        [
            0, 4, 2, 0, 2, 5, 0, 5, 3, 0, 3, 4,
            1, 2, 4, 1, 5, 2, 1, 3, 5, 1, 4, 3,
        ],
        dtype=np.uint16,
    )
    v_bytes = verts.tobytes()
    i_bytes = idxs.tobytes()
    bin_raw = v_bytes + i_bytes
    while len(bin_raw) % 4 != 0:
        bin_raw += b'\x00'

    gltf = {
        'asset': {'version': '2.0'},
        'scene': 0,
        'scenes': [{'nodes': [0]}, {'nodes': [1]}] if two_scenes else [{'nodes': [0]}],
        'nodes': (
            [{'mesh': 0}, {'mesh': 0, 'translation': [10.0, 0.0, 0.0]}]
            if two_scenes
            else [{'mesh': 0}]
        ),
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
        'buffers': [{'byteLength': len(bin_raw)}],
        'bufferViews': [
            {'buffer': 0, 'byteOffset': 0, 'byteLength': len(v_bytes)},
            {'buffer': 0, 'byteOffset': len(v_bytes), 'byteLength': len(i_bytes)},
        ],
        'accessors': [
            {'bufferView': 0, 'componentType': 5126, 'count': 6, 'type': 'VEC3'},
            {'bufferView': 1, 'componentType': 5123, 'count': 24, 'type': 'SCALAR'},
        ],
    }
    json_raw = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    while len(json_raw) % 4 != 0:
        json_raw += b' '

    total_len = 12 + 8 + len(json_raw) + 8 + len(bin_raw)
    with open(path, 'wb') as f:
        f.write(b'glTF')
        f.write(struct.pack('<II', 2, total_len))
        f.write(struct.pack('<II', len(json_raw), 0x4E4F534A))
        f.write(json_raw)
        f.write(struct.pack('<II', len(bin_raw), 0x004E4942))
        f.write(bin_raw)


def run_self_test(require_full: bool = False) -> int:
    with tempfile.TemporaryDirectory(prefix='bake_mesh_stardust_') as td:
        # 1. Synthetic OBJ test
        def _self_check(cond: bool, msg: str = 'self-test check failed') -> None:
            if not cond:
                raise RuntimeError(msg)

        obj_path = os.path.join(td, 'octa.obj')
        with open(obj_path, 'w', encoding='utf-8') as f:
            f.write(
                'v 0 1 0\nv 0 -1 0\nv 0.5 0 0\nv -0.5 0 0\nv 0 0 0.5\nv 0 0 -0.5\n'
                'f 1 5 3\nf 1 3 6\nf 1 6 4\nf 1 4 5\nf 2 3 5\nf 2 6 3\nf 2 4 6\nf 2 5 4\n'
            )
        obj_bin = os.path.join(td, 'octa_obj.bin')
        res_obj = bake_mesh_to_stardust(obj_path, obj_bin, count=2048, target_height=2.0, foot_y=-1.0)
        arr_obj = np.fromfile(obj_bin, dtype=np.float32).reshape((-1, 8))
        _self_check(arr_obj.shape == (2048, 8) and bool(np.all(np.isfinite(arr_obj))))
        _self_check(abs(res_obj['yRange'][0] - (-1.0)) < 0.05)
        _self_check((res_obj['zRange'][1] - res_obj['zRange'][0]) > 0.75)

        # 2. Synthetic GLB test + dual-scene isolation test
        glb_path = os.path.join(td, 'octa.glb')
        _write_synthetic_glb(glb_path)
        glb_bin = os.path.join(td, 'octa_glb.bin')
        res_glb = bake_mesh_to_stardust(glb_path, glb_bin, count=2048, target_height=2.0, foot_y=-1.0)
        arr_glb = np.fromfile(glb_bin, dtype=np.float32).reshape((-1, 8))
        _self_check(arr_glb.shape == (2048, 8) and bool(np.all(np.isfinite(arr_glb))))
        _self_check((res_glb['zRange'][1] - res_glb['zRange'][0]) > 0.90)

        glb_two_path = os.path.join(td, 'octa_two_scenes.glb')
        _write_synthetic_glb(glb_two_path, two_scenes=True)
        glb_two_bin = os.path.join(td, 'octa_two_scenes.bin')
        res_two = bake_mesh_to_stardust(glb_two_path, glb_two_bin, count=2048, target_height=2.0, foot_y=-1.0)
        _self_check((res_two['xRange'][1] - res_two['xRange'][0]) < 1.5, f'Alternate scene bled into GLB bake: {res_two}')

        # 2b. Mirrored winding preservation (--mirror-x must NOT invert outward front normals dark)
        glb_mir_bin = os.path.join(td, 'octa_mir.bin')
        bake_mesh_to_stardust(glb_path, glb_mir_bin, count=2048, target_height=2.0, foot_y=-1.0, mirror_x=True)
        arr_mir = np.fromfile(glb_mir_bin, dtype=np.float32).reshape((-1, 8))
        front_lum = float(arr_mir[arr_mir[:, 2] > 0.15, 4].mean())
        back_lum = float(arr_mir[arr_mir[:, 2] < -0.15, 4].mean())
        _self_check(front_lum > back_lum + 0.08, f'mirror_x inverted face normals inward: front={front_lum:.3f}, back={back_lum:.3f}')

        # 2c. Draco-compressed GLB must fail loudly with explicit KHR_draco_mesh_compression guidance (not raw KeyError)
        draco_glb = os.path.join(td, 'draco_fake.glb')
        draco_json = json.dumps({
            'asset': {'version': '2.0'},
            'extensionsUsed': ['KHR_draco_mesh_compression'],
            'extensionsRequired': ['KHR_draco_mesh_compression'],
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'extensions': {'KHR_draco_mesh_compression': {'bufferView': 0, 'attributes': {'POSITION': 0}}}}]}],
            'accessors': [{'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
            'bufferViews': [],
        }).encode('utf-8')
        draco_pad = (-len(draco_json)) % 4
        draco_json_padded = draco_json + b' ' * draco_pad
        with open(draco_glb, 'wb') as df:
            df.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(draco_json_padded)))
            df.write(struct.pack('<II', len(draco_json_padded), 0x4E4F534A))
            df.write(draco_json_padded)
        draco_err = None
        try:
            _load_glb_full(draco_glb)
        except ValueError as exc:
            draco_err = str(exc)
        _self_check(bool(draco_err and 'KHR_draco_mesh_compression' in draco_err), f'Expected explicit Draco ValueError, got {draco_err!r}')

        # 3. Synthetic 4-view Visual Hull + --sheet4 HD Bilinear test (if Pillow available)
        multiview_status = 'pass'
        cc_filter_status = 'pass'
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            Image = None  # type: ignore[assignment]
            ImageDraw = None  # type: ignore[assignment]

        if Image is None or ImageDraw is None:
            if require_full:
                print('[FAIL] Pillow (PIL) is required for multiview/--sheet4 self-test under --require-full', file=sys.stderr)
                return 1
            print('[SKIP] Pillow (PIL) unavailable; skipped multiview & --sheet4 self-test (install Pillow or pass --require-full to enforce)')
            multiview_status = 'skipped(no-pillow)'
            cc_filter_status = 'skipped(no-pillow)'
        else:
            views = {}
            sheet = Image.new('RGB', (480, 140), (14, 14, 16))
            sdraw = ImageDraw.Draw(sheet)
            for idx, name in enumerate(('front', 'left', 'back', 'right')):
                im = Image.new('RGBA', (96, 128), (0, 0, 0, 0))
                dr = ImageDraw.Draw(im)
                dr.ellipse([28, 12, 68, 46], fill=(220, 200, 160, 255))
                dr.rounded_rectangle([24, 42, 72, 114], radius=14, fill=(195, 175, 138, 255))
                vp = os.path.join(td, f'{name}.png')
                im.save(vp)
                views[name] = vp
                ox = idx * 120 + 12
                sdraw.ellipse([ox + 28, 18, ox + 68, 52], fill=(220, 200, 160))
                sdraw.rounded_rectangle([ox + 24, 48, ox + 72, 120], radius=14, fill=(195, 175, 138))

            vh_bin = os.path.join(td, 'vh.bin')
            res_vh = bake_multiview_visual_hull(
                views['front'],
                views['right'],
                vh_bin,
                back_path=views['back'],
                left_path=views['left'],
                count=4096,
                voxel_res=72,
                target_height=1.9,
                foot_y=-0.95,
            )
            arr_vh = np.fromfile(vh_bin, dtype=np.float32).reshape((-1, 8))
            _self_check(arr_vh.shape == (4096, 8) and bool(np.all(np.isfinite(arr_vh))))
            _self_check((res_vh['zRange'][1] - res_vh['zRange'][0]) > 0.55)
            _self_check((res_vh['xRange'][1] - res_vh['xRange'][0]) > 0.55)

            sheet_path = os.path.join(td, 'sheet4.png')
            sheet.save(sheet_path)
            s4_bin = os.path.join(td, 's4.bin')
            diag_png = os.path.join(td, 'diag.png')
            res_s4 = bake_sheet4_to_stardust(
                sheet_path,
                s4_bin,
                count=4096,
                voxel_res=72,
                target_height=1.9,
                foot_y=-0.95,
                yaw_deg=25.0,
                diag_turntable=diag_png,
            )
            arr_s4 = np.fromfile(s4_bin, dtype=np.float32).reshape((-1, 8))
            _self_check(arr_s4.shape == (4096, 8) and bool(np.all(np.isfinite(arr_s4))))
            _self_check(os.path.exists(diag_png) and os.path.getsize(diag_png) > 1000)
            _self_check((res_s4['zRange'][1] - res_s4['zRange'][0]) > 0.55)

            # 4. Detached 4-view floating prop retention vs single-largest cutoff
            prop_sheet = Image.new('RGB', (480, 140), (14, 14, 16))
            pdraw = ImageDraw.Draw(prop_sheet)
            for idx in range(4):
                ox = idx * 120 + 12
                pdraw.ellipse([ox + 34, 6, ox + 62, 26], fill=(230, 210, 170))
                pdraw.rounded_rectangle([ox + 22, 48, ox + 74, 118], radius=12, fill=(195, 175, 138))
            prop_sheet_path = os.path.join(td, 'sheet4_prop.png')
            prop_sheet.save(prop_sheet_path)
            prop_bin = os.path.join(td, 'prop_keep.bin')
            res_prop = bake_sheet4_to_stardust(
                prop_sheet_path,
                prop_bin,
                count=4096,
                voxel_res=84,
                target_height=1.9,
                foot_y=-0.95,
                min_component_ratio=0.005,
            )
            arr_prop = np.fromfile(prop_bin, dtype=np.float32).reshape((-1, 8))
            upper_prop_pts = int(np.count_nonzero(arr_prop[:, 1] > 0.55))
            _self_check(
                res_prop['yRange'][1] > 0.70 and upper_prop_pts > 120,
                f'Expected detached 4-view prop retained by default: yRange={res_prop["yRange"]}, upperPts={upper_prop_pts}'
            )
            single_bin = os.path.join(td, 'prop_drop.bin')
            res_single = bake_sheet4_to_stardust(
                prop_sheet_path,
                single_bin,
                count=4096,
                voxel_res=84,
                target_height=1.9,
                foot_y=-0.95,
                min_component_ratio=1.0,
            )
            try:
                from scipy.ndimage import label as _chk_cc  # noqa: F401
            except ImportError:
                _chk_cc = None  # type: ignore[assignment]
            if _chk_cc is None:
                if require_full:
                    print('[FAIL] scipy is required for connected-component filter self-test under --require-full', file=sys.stderr)
                    return 1
                print('[SKIP] scipy unavailable; skipped min_component_ratio=1.0 connected-component self-test')
                cc_filter_status = 'skipped(no-scipy)'
            else:
                _self_check(res_single['yRange'][1] < 0.45, f'Expected min_component_ratio=1.0 to keep largest only: {res_single}')

            # 5. GLB exact boundary UV (0,0)/(1,0)/(0,1)/(1,1) gradient texture regression (#10)
            import io as _io
            uv_wrap_chk = _wrap_uv_coord(np.array([0.0, 1.0, 1.25, -0.25], dtype=np.float32), 10497)
            _self_check(
                abs(float(uv_wrap_chk[0])) < 1e-6 and abs(float(uv_wrap_chk[1])) < 1e-6 and abs(float(uv_wrap_chk[2]) - 0.25) < 1e-6 and abs(float(uv_wrap_chk[3]) - 0.75) < 1e-6,
                f'Unexpected REPEAT UV wrap: {uv_wrap_chk.tolist()}'
            )
            uv_clamp_chk = _wrap_uv_coord(np.array([-0.2, 1.4], dtype=np.float32), 33071)
            _self_check(abs(float(uv_clamp_chk[0])) < 1e-6 and abs(float(uv_clamp_chk[1]) - 1.0) < 1e-6)
            uv_mir_chk = _wrap_uv_coord(np.array([0.5, 1.25], dtype=np.float32), 33648)
            _self_check(abs(float(uv_mir_chk[0]) - 0.5) < 1e-6 and abs(float(uv_mir_chk[1]) - 0.75) < 1e-6)

            grad_img = Image.new('RGB', (32, 32))
            for py in range(32):
                for px in range(32):
                    grad_img.putpixel((px, py), (int(px * 8), int(py * 8), 128))
            png_buf = _io.BytesIO()
            grad_img.save(png_buf, format='PNG')
            png_bytes = png_buf.getvalue()

            uv_verts = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)
            uv_coords = np.array([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=np.float32)
            uv_idxs = np.array([0, 1, 2, 0, 2, 3], dtype=np.uint16)
            vb, ub, ib = uv_verts.tobytes(), uv_coords.tobytes(), uv_idxs.tobytes()
            bin_tex = vb + ub + ib + png_bytes
            while len(bin_tex) % 4 != 0:
                bin_tex += b'\x00'
            tex_gltf = {
                'asset': {'version': '2.0'},
                'scene': 0,
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'texCoord': 0}}}],
                'textures': [{'source': 0, 'sampler': 0}],
                'samplers': [{'wrapS': 10497, 'wrapT': 10497}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'buffers': [{'byteLength': len(bin_tex)}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(vb)},
                    {'buffer': 0, 'byteOffset': len(vb), 'byteLength': len(ub)},
                    {'buffer': 0, 'byteOffset': len(vb) + len(ub), 'byteLength': len(ib)},
                    {'buffer': 0, 'byteOffset': len(vb) + len(ub) + len(ib), 'byteLength': len(png_bytes)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 4, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 6, 'type': 'SCALAR'},
                ],
            }
            tj = json.dumps(tex_gltf, separators=(',', ':')).encode('utf-8')
            while len(tj) % 4 != 0:
                tj += b' '
            uv_glb_path = os.path.join(td, 'uv_boundary_1.glb')
            with open(uv_glb_path, 'wb') as gf:
                gf.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(tj) + 8 + len(bin_tex)))
                gf.write(struct.pack('<II', len(tj), 0x4E4F534A))
                gf.write(tj)
                gf.write(struct.pack('<II', len(bin_tex), 0x004E4942))
                gf.write(bin_tex)
            uv_bin_path = os.path.join(td, 'uv_boundary_1.bin')
            bake_mesh_to_stardust(uv_glb_path, uv_bin_path, count=4096, target_height=2.0, foot_y=-1.0)
            uv_arr_out = np.fromfile(uv_bin_path, dtype=np.float32).reshape((-1, 8))
            unique_lums = len(np.unique(np.round(uv_arr_out[:, 4], 5)))
            _self_check(unique_lums > 200, f'GLB boundary UV (1.0) collapsed texture detail (unique lums={unique_lums})')

            # 6. GLB integer-offset REPEAT UV periodic invariance regression (U=0 vs U=1 vs U=2)
            stripe_img = Image.new('RGB', (2, 2))
            for py in range(2):
                stripe_img.putpixel((0, py), (0, 0, 0))
                stripe_img.putpixel((1, py), (255, 255, 255))
            s_buf = _io.BytesIO()
            stripe_img.save(s_buf, format='PNG')
            stripe_png = s_buf.getvalue()
            tri_pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32).tobytes()
            repeat_lums = []
            for u_off in (0.0, 1.0, 2.0):
                tri_uv = np.array([[u_off, 0.0], [u_off, 0.2], [u_off, 0.7]], dtype=np.float32).tobytes()
                r_bin = tri_pos + tri_uv + stripe_png
                while len(r_bin) % 4 != 0:
                    r_bin += b'\x00'
                r_gltf = {
                    'asset': {'version': '2.0'},
                    'scene': 0,
                    'scenes': [{'nodes': [0]}],
                    'nodes': [{'mesh': 0}],
                    'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'material': 0}]}],
                    'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'texCoord': 0}}}],
                    'textures': [{'source': 0}],
                    'images': [{'bufferView': 2, 'mimeType': 'image/png'}],
                    'buffers': [{'byteLength': len(r_bin)}],
                    'bufferViews': [
                        {'buffer': 0, 'byteOffset': 0, 'byteLength': len(tri_pos)},
                        {'buffer': 0, 'byteOffset': len(tri_pos), 'byteLength': len(tri_uv)},
                        {'buffer': 0, 'byteOffset': len(tri_pos) + len(tri_uv), 'byteLength': len(stripe_png)},
                    ],
                    'accessors': [
                        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                        {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    ],
                }
                rj = json.dumps(r_gltf, separators=(',', ':')).encode('utf-8')
                while len(rj) % 4 != 0:
                    rj += b' '
                r_glb = os.path.join(td, f'repeat_u_{int(u_off)}.glb')
                r_out = os.path.join(td, f'repeat_u_{int(u_off)}.bin')
                with open(r_glb, 'wb') as gf:
                    gf.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(rj) + 8 + len(r_bin)))
                    gf.write(struct.pack('<II', len(rj), 0x4E4F534A))
                    gf.write(rj)
                    gf.write(struct.pack('<II', len(r_bin), 0x004E4942))
                    gf.write(r_bin)
                bake_mesh_to_stardust(r_glb, r_out, count=4096, target_height=2.0, foot_y=-1.0, seed=20260319)
                r_arr = np.fromfile(r_out, dtype=np.float32).reshape((-1, 8))
                repeat_lums.append(r_arr[:, 4])
            mean_diff_01 = float(np.abs(repeat_lums[0].mean() - repeat_lums[1].mean()))
            mean_diff_02 = float(np.abs(repeat_lums[0].mean() - repeat_lums[2].mean()))
            max_diff_01 = float(np.max(np.abs(repeat_lums[0] - repeat_lums[1])))
            max_diff_02 = float(np.max(np.abs(repeat_lums[0] - repeat_lums[2])))
            _self_check(
                max(mean_diff_01, mean_diff_02, max_diff_01, max_diff_02) < 1e-4,
                f'REPEAT integer UV boundary drift: mean01={mean_diff_01}, mean02={mean_diff_02}, max01={max_diff_01}, max02={max_diff_02}'
            )

            # 7. TEXCOORD_1 baseColorTexture binding regression
            tc1_gltf = {
                'asset': {'version': '2.0'},
                'scene': 0,
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1, 'TEXCOORD_1': 2}, 'indices': 3, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'texCoord': 1}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 4, 'mimeType': 'image/png'}],
                'buffers': [{'byteLength': len(vb + ub + ub + ib + png_bytes) + ((4 - (len(vb + ub + ub + ib + png_bytes) % 4)) % 4)}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(vb)},
                    {'buffer': 0, 'byteOffset': len(vb), 'byteLength': len(ub)},
                    {'buffer': 0, 'byteOffset': len(vb) + len(ub), 'byteLength': len(ub)},
                    {'buffer': 0, 'byteOffset': len(vb) + 2 * len(ub), 'byteLength': len(ib)},
                    {'buffer': 0, 'byteOffset': len(vb) + 2 * len(ub) + len(ib), 'byteLength': len(png_bytes)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 4, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5126, 'count': 4, 'type': 'VEC2'},
                    {'bufferView': 3, 'componentType': 5123, 'count': 6, 'type': 'SCALAR'},
                ],
            }
            tc1_bin = vb + np.zeros_like(uv_coords).tobytes() + ub + ib + png_bytes
            while len(tc1_bin) % 4 != 0:
                tc1_bin += b'\x00'
            tc1_gltf['buffers'][0]['byteLength'] = len(tc1_bin)
            tc1_j = json.dumps(tc1_gltf, separators=(',', ':')).encode('utf-8')
            while len(tc1_j) % 4 != 0:
                tc1_j += b' '
            tc1_glb = os.path.join(td, 'texcoord_1.glb')
            with open(tc1_glb, 'wb') as gf:
                gf.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(tc1_j) + 8 + len(tc1_bin)))
                gf.write(struct.pack('<II', len(tc1_j), 0x4E4F534A))
                gf.write(tc1_j)
                gf.write(struct.pack('<II', len(tc1_bin), 0x004E4942))
                gf.write(tc1_bin)
            tc1_out = os.path.join(td, 'texcoord_1.bin')
            bake_mesh_to_stardust(tc1_glb, tc1_out, count=4096, target_height=2.0, foot_y=-1.0)
            tc1_arr = np.fromfile(tc1_out, dtype=np.float32).reshape((-1, 8))
            _self_check(len(np.unique(np.round(tc1_arr[:, 4], 5))) > 200, 'GLB TEXCOORD_1 baseColorTexture must not be silently skipped')

        # 8. Non-finite UV sanitization (no RuntimeWarning, 100% finite outputs)
        nan_img = np.array([[0.1, 0.9], [0.3, 0.7]], dtype=np.float32)
        for wm in (10497, 33071, 33648):
            uv_san = _wrap_uv_coord(np.array([np.nan, np.inf, -np.inf, 0.25], dtype=np.float64), wm)
            samp_san = _sample_gltf_texture_bilinear(nan_img, np.array([np.nan, np.inf, -np.inf]), np.array([0.5, np.nan, np.inf]), wm, wm)
            _self_check(bool(np.all(np.isfinite(uv_san))) and bool(np.all(np.isfinite(samp_san))), f'Non-finite UV output leaked for wrapMode={wm}')

        # 9 (#16). glTF accessor.sparse (both with base bufferView and sparse-only without bufferView)
        base_pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0]], dtype=np.float32)
        dense_pos = base_pos.copy()
        dense_pos[1] = [2.0, 0.0, 0.0]
        sp_idx = np.array([1], dtype=np.uint16)
        sp_val = np.array([[2.0, 0.0, 0.0]], dtype=np.float32)
        tri_idx = np.array([0, 1, 2], dtype=np.uint16)

        def _write_glb_custom(glb_file, gltf_obj, bin_data):
            while len(bin_data) % 4 != 0:
                bin_data += b'\x00'
            gltf_obj['buffers'] = [{'byteLength': len(bin_data)}]
            j_bytes = json.dumps(gltf_obj, separators=(',', ':')).encode('utf-8')
            while len(j_bytes) % 4 != 0:
                j_bytes += b' '
            with open(glb_file, 'wb') as gf:
                gf.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(j_bytes) + 8 + len(bin_data)))
                gf.write(struct.pack('<II', len(j_bytes), 0x4E4F534A))
                gf.write(j_bytes)
                gf.write(struct.pack('<II', len(bin_data), 0x004E4942))
                gf.write(bin_data)

        dense_b0, dense_b1 = dense_pos.tobytes(), tri_idx.tobytes()
        dense_glb = os.path.join(td, 'sparse_dense_ref.glb')
        _write_glb_custom(dense_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(dense_b0)},
                {'buffer': 0, 'byteOffset': len(dense_b0), 'byteLength': len(dense_b1)},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, dense_b0 + dense_b1)
        sb0, sb1, sb2, sb3 = base_pos.tobytes(), tri_idx.tobytes(), sp_idx.tobytes(), sp_val.tobytes()
        sparse_glb = os.path.join(td, 'sparse_with_base.glb')
        _write_glb_custom(sparse_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(sb0)},
                {'buffer': 0, 'byteOffset': len(sb0), 'byteLength': len(sb1)},
                {'buffer': 0, 'byteOffset': len(sb0) + len(sb1), 'byteLength': len(sb2)},
                {'buffer': 0, 'byteOffset': len(sb0) + len(sb1) + len(sb2), 'byteLength': len(sb3)},
            ],
            'accessors': [
                {
                    'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3',
                    'sparse': {
                        'count': 1,
                        'indices': {'bufferView': 2, 'componentType': 5123},
                        'values': {'bufferView': 3},
                    },
                },
                {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, sb0 + sb1 + sb2 + sb3)
        dense_out = os.path.join(td, 'dense_ref.bin')
        sparse_out = os.path.join(td, 'sparse_ref.bin')
        bake_mesh_to_stardust(dense_glb, dense_out, count=4096, target_height=2.0, foot_y=-1.0)
        bake_mesh_to_stardust(sparse_glb, sparse_out, count=4096, target_height=2.0, foot_y=-1.0)
        dense_pts = np.fromfile(dense_out, dtype=np.float32).reshape((-1, 8))
        sparse_pts = np.fromfile(sparse_out, dtype=np.float32).reshape((-1, 8))
        _self_check(bool(np.allclose(dense_pts[:, :3], sparse_pts[:, :3], atol=1e-5)), 'GLB sparse accessor with base bufferView must match equivalent dense mesh')

        # Sparse-only accessor (no base bufferView -> zeros + sparse entries)
        so_idx = np.array([1, 2], dtype=np.uint16).tobytes()
        so_val = np.array([[2.0, 0.0, 0.0], [0.0, 2.0, 0.0]], dtype=np.float32).tobytes()
        so_bin = tri_idx.tobytes() + so_idx + so_val
        so_glb = os.path.join(td, 'sparse_only.glb')
        _write_glb_custom(so_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(tri_idx.tobytes())},
                {'buffer': 0, 'byteOffset': len(tri_idx.tobytes()), 'byteLength': len(so_idx)},
                {'buffer': 0, 'byteOffset': len(tri_idx.tobytes()) + len(so_idx), 'byteLength': len(so_val)},
            ],
            'accessors': [
                {
                    'componentType': 5126, 'count': 3, 'type': 'VEC3',
                    'sparse': {
                        'count': 2,
                        'indices': {'bufferView': 1, 'componentType': 5123},
                        'values': {'bufferView': 2},
                    },
                },
                {'bufferView': 0, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, so_bin)
        so_out = os.path.join(td, 'sparse_only.bin')
        bake_mesh_to_stardust(so_glb, so_out, count=4096, target_height=2.0, foot_y=-1.0)
        so_pts = np.fromfile(so_out, dtype=np.float32).reshape((-1, 8))
        _self_check(bool(np.allclose(dense_pts[:, :3], so_pts[:, :3], atol=1e-5)), 'GLB sparse-only accessor without base bufferView must initialize zeros + apply sparse overrides')

        # 10 (#15). KHR_texture_transform offset/scale/rotation + texCoord override parity against pre-baked UVs
        _has_pil_tt = False
        try:
            from PIL import Image
            import io as _io_tt
            _has_pil_tt = True
        except ImportError:
            _has_pil_tt = False
        if _has_pil_tt:
            buf_tt = _io_tt.BytesIO()
            grad_px = np.zeros((8, 8, 3), dtype=np.uint8)
            for yy in range(8):
                for xx in range(8):
                    grad_px[yy, xx] = [min(255, 20 + xx * 30), min(255, 25 + yy * 28), 110]
            Image.fromarray(grad_px).save(buf_tt, format='PNG')
            png_tt = buf_tt.getvalue()
            uv_base = np.array([[0.05, 0.5], [0.45, 0.5], [0.25, 0.9]], dtype=np.float32)
            uv_prebaked = uv_base + np.array([0.5, 0.0], dtype=np.float32)
            tt_bin_ext = base_pos.tobytes() + uv_base.tobytes() + tri_idx.tobytes() + png_tt
            tt_bin_pre = base_pos.tobytes() + uv_prebaked.tobytes() + tri_idx.tobytes() + png_tt
            tt_glb_ext = os.path.join(td, 'khr_tt_ext.glb')
            tt_glb_pre = os.path.join(td, 'khr_tt_pre.glb')
            bvs_tt = [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(base_pos.tobytes())},
                {'buffer': 0, 'byteOffset': len(base_pos.tobytes()), 'byteLength': len(uv_base.tobytes())},
                {'buffer': 0, 'byteOffset': len(base_pos.tobytes()) + len(uv_base.tobytes()), 'byteLength': len(tri_idx.tobytes())},
                {'buffer': 0, 'byteOffset': len(base_pos.tobytes()) + len(uv_base.tobytes()) + len(tri_idx.tobytes()), 'byteLength': len(png_tt)},
            ]
            accs_tt = [
                {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ]
            _write_glb_custom(tt_glb_ext, {
                'asset': {'version': '2.0'},
                'extensionsUsed': ['KHR_texture_transform'],
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'extensions': {'KHR_texture_transform': {'offset': [0.5, 0.0]}}}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': bvs_tt,
                'accessors': accs_tt,
            }, tt_bin_ext)
            _write_glb_custom(tt_glb_pre, {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': bvs_tt,
                'accessors': accs_tt,
            }, tt_bin_pre)
            tt_out_ext = os.path.join(td, 'tt_ext.bin')
            tt_out_pre = os.path.join(td, 'tt_pre.bin')
            bake_mesh_to_stardust(tt_glb_ext, tt_out_ext, count=4096, target_height=2.0, foot_y=-1.0)
            bake_mesh_to_stardust(tt_glb_pre, tt_out_pre, count=4096, target_height=2.0, foot_y=-1.0)
            tt_ext_arr = np.fromfile(tt_out_ext, dtype=np.float32).reshape((-1, 8))
            tt_pre_arr = np.fromfile(tt_out_pre, dtype=np.float32).reshape((-1, 8))
            _self_check(bool(np.allclose(tt_ext_arr[:, 4], tt_pre_arr[:, 4], atol=1e-4)), 'KHR_texture_transform offset must match pre-baked UV particle luminance')

            # Combined scale + rotation + offset + texCoord: 1 override parity
            uv_dummy = np.zeros((3, 2), dtype=np.float32)
            uv_tc1 = np.array([[0.12, 0.18], [0.42, 0.24], [0.22, 0.56]], dtype=np.float32)
            sx_t, sy_t, rot_t, ox_t, oy_t = 0.5, 2.0, 0.4, 0.1, 0.2
            cos_r, sin_r = float(np.cos(rot_t)), float(np.sin(rot_t))
            su_t = uv_tc1[:, 0:1] * sx_t
            sv_t = uv_tc1[:, 1:2] * sy_t
            uv_combo_pre = np.concatenate([
                su_t * cos_r + sv_t * sin_r + ox_t,
                -su_t * sin_r + sv_t * cos_r + oy_t,
            ], axis=1).astype(np.float32)
            tri_b = tri_idx.tobytes()
            tri_pad = b'\x00' * ((4 - (len(tri_b) % 4)) % 4)
            pos_b = base_pos.tobytes()
            uvd_b = uv_dummy.tobytes()
            uv1_b = uv_tc1.tobytes()
            uvp_b = uv_combo_pre.tobytes()
            combo_bin_ext = pos_b + uvd_b + uv1_b + tri_b + tri_pad + png_tt
            bvs_combo_ext = [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos_b)},
                {'buffer': 0, 'byteOffset': len(pos_b), 'byteLength': len(uvd_b)},
                {'buffer': 0, 'byteOffset': len(pos_b) + len(uvd_b), 'byteLength': len(uv1_b)},
                {'buffer': 0, 'byteOffset': len(pos_b) + len(uvd_b) + len(uv1_b), 'byteLength': len(tri_b)},
                {'buffer': 0, 'byteOffset': len(pos_b) + len(uvd_b) + len(uv1_b) + len(tri_b) + len(tri_pad), 'byteLength': len(png_tt)},
            ]
            combo_bin_pre = pos_b + uvp_b + tri_b + tri_pad + png_tt
            bvs_combo_pre = [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos_b)},
                {'buffer': 0, 'byteOffset': len(pos_b), 'byteLength': len(uvp_b)},
                {'buffer': 0, 'byteOffset': len(pos_b) + len(uvp_b), 'byteLength': len(tri_b)},
                {'buffer': 0, 'byteOffset': len(pos_b) + len(uvp_b) + len(tri_b) + len(tri_pad), 'byteLength': len(png_tt)},
            ]
            combo_glb_ext = os.path.join(td, 'khr_tt_combo_ext.glb')
            combo_glb_pre = os.path.join(td, 'khr_tt_combo_pre.glb')
            _write_glb_custom(combo_glb_ext, {
                'asset': {'version': '2.0'},
                'extensionsUsed': ['KHR_texture_transform'],
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1, 'TEXCOORD_1': 2}, 'indices': 3, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'extensions': {'KHR_texture_transform': {'texCoord': 1, 'scale': [sx_t, sy_t], 'rotation': rot_t, 'offset': [ox_t, oy_t]}}}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 4, 'mimeType': 'image/png'}],
                'bufferViews': bvs_combo_ext,
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 3, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                ],
            }, combo_bin_ext)
            _write_glb_custom(combo_glb_pre, {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': bvs_combo_pre,
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                ],
            }, combo_bin_pre)
            combo_out_ext = os.path.join(td, 'tt_combo_ext.bin')
            combo_out_pre = os.path.join(td, 'tt_combo_pre.bin')
            bake_mesh_to_stardust(combo_glb_ext, combo_out_ext, count=4096, target_height=2.0, foot_y=-1.0)
            bake_mesh_to_stardust(combo_glb_pre, combo_out_pre, count=4096, target_height=2.0, foot_y=-1.0)
            combo_ext_arr = np.fromfile(combo_out_ext, dtype=np.float32).reshape((-1, 8))
            combo_pre_arr = np.fromfile(combo_out_pre, dtype=np.float32).reshape((-1, 8))
            _self_check(bool(np.allclose(combo_ext_arr[:, 4], combo_pre_arr[:, 4], atol=1e-4)), 'KHR_texture_transform scale+rotation+offset+texCoord=1 must match pre-baked UV particle luminance')
            _self_check(bool(np.std(combo_ext_arr[:, 4]) > 1e-3), 'KHR_texture_transform texCoord=1 must not degenerate to dummy TEXCOORD_0 single texel')

            # 11a. Quantized UNSIGNED_SHORT UV with normalized=False + KHR_texture_transform scale
            uv_q_u16 = np.array([[100, 500], [900, 500], [500, 800]], dtype=np.uint16)
            uv_q_f32 = (uv_q_u16.astype(np.float32) * 0.001).astype(np.float32)
            tri_b_q = tri_idx.tobytes()
            tri_pad_q = b'\x00' * ((4 - (len(tri_b_q) % 4)) % 4)
            q_u16_b = uv_q_u16.tobytes()
            q_f32_b = uv_q_f32.tobytes()
            q_bin_u16 = pos_b + q_u16_b + tri_b_q + tri_pad_q + png_tt
            q_bin_f32 = pos_b + q_f32_b + tri_b_q + tri_pad_q + png_tt
            q_glb_u16 = os.path.join(td, 'quant_uv_u16.glb')
            q_glb_f32 = os.path.join(td, 'quant_uv_f32.glb')
            _write_glb_custom(q_glb_u16, {
                'asset': {'version': '2.0'},
                'extensionsUsed': ['KHR_mesh_quantization', 'KHR_texture_transform'],
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0, 'extensions': {'KHR_texture_transform': {'scale': [0.001, 0.001]}}}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b), 'byteLength': len(q_u16_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(q_u16_b), 'byteLength': len(tri_b_q)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(q_u16_b) + len(tri_b_q) + len(tri_pad_q), 'byteLength': len(png_tt)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5123, 'normalized': False, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                ],
            }, q_bin_u16)
            _write_glb_custom(q_glb_f32, {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b), 'byteLength': len(q_f32_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(q_f32_b), 'byteLength': len(tri_b_q)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(q_f32_b) + len(tri_b_q) + len(tri_pad_q), 'byteLength': len(png_tt)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                ],
            }, q_bin_f32)
            q_out_u16 = os.path.join(td, 'q_u16.bin')
            q_out_f32 = os.path.join(td, 'q_f32.bin')
            bake_mesh_to_stardust(q_glb_u16, q_out_u16, count=2048, target_height=2.0, foot_y=-1.0)
            bake_mesh_to_stardust(q_glb_f32, q_out_f32, count=2048, target_height=2.0, foot_y=-1.0)
            q_arr_u16 = np.fromfile(q_out_u16, dtype=np.float32).reshape((-1, 8))
            q_arr_f32 = np.fromfile(q_out_f32, dtype=np.float32).reshape((-1, 8))
            _self_check(bool(np.allclose(q_arr_u16[:, 4], q_arr_f32[:, 4], atol=1e-4)) and float(np.std(q_arr_u16[:, 4])) > 0.01, 'Unnormalized UNSIGNED_SHORT TEXCOORD with scale must match float32 reference')

            # 11b. EXT_texture_webp extension without top-level texture.source
            buf_wp = _io_tt.BytesIO()
            Image.fromarray(grad_px).save(buf_wp, format='WEBP', lossless=True)
            webp_tt = buf_wp.getvalue()
            wp_uv_b = uv_q_f32.tobytes()
            wp_bin = pos_b + wp_uv_b + tri_b_q + tri_pad_q + webp_tt
            wp_glb = os.path.join(td, 'ext_webp.glb')
            _write_glb_custom(wp_glb, {
                'asset': {'version': '2.0'},
                'extensionsUsed': ['EXT_texture_webp'],
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                'textures': [{'extensions': {'EXT_texture_webp': {'source': 0}}}],
                'images': [{'bufferView': 3, 'mimeType': 'image/webp'}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pos_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b), 'byteLength': len(wp_uv_b)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(wp_uv_b), 'byteLength': len(tri_b_q)},
                    {'buffer': 0, 'byteOffset': len(pos_b) + len(wp_uv_b) + len(tri_b_q) + len(tri_pad_q), 'byteLength': len(webp_tt)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                ],
            }, wp_bin)
            _, _, wp_extras = _load_glb_full(wp_glb)
            _self_check(len(wp_extras['tex_lumas']) == 1 and bool(wp_extras['has_albedo']), 'EXT_texture_webp texture.extensions source must load luminance')

            # 11d. Multiview transparent white-background premultiplication & EXIF Orientation=6 transpose
            mv_white_bg = np.zeros((200, 200, 4), dtype=np.uint8)
            mv_white_bg[:, :, :3] = 255
            mv_white_bg[:, :, 3] = 0
            mv_white_bg[40:160, 40:160] = [30, 30, 30, 255]
            mv_black_bg = mv_white_bg.copy()
            mv_black_bg[mv_black_bg[:, :, 3] == 0, :3] = 0
            vd_white_bg = _extract_view_dict(Image.fromarray(mv_white_bg), bg_threshold=0.05, strip_plinth=False)
            vd_black_bg = _extract_view_dict(Image.fromarray(mv_black_bg), bg_threshold=0.05, strip_plinth=False)
            _self_check(
                float(np.max(np.abs(vd_white_bg['luma'] - vd_black_bg['luma']))) < 1e-4,
                'Multiview alpha premultiply must eliminate transparent white-halo fringe',
            )
            exif_arr = np.zeros((100, 200, 3), dtype=np.uint8)
            exif_arr[20:80, 40:160] = [210, 170, 120]
            exif_im = Image.fromarray(exif_arr)
            ex_tags = exif_im.getexif()
            ex_tags[274] = 6
            exif_path = os.path.join(td, 'mv_exif6.jpg')
            exif_im.save(exif_path, exif=ex_tags.tobytes())
            vd_exif = _load_view_image(exif_path, bg_threshold=0.05, strip_plinth=False)
            _self_check(
                vd_exif['mask'].shape[0] > vd_exif['mask'].shape[1],
                f'Multiview loader must apply EXIF transpose, got shape={vd_exif["mask"].shape}',
            )

        # 11c. Normalized INT16 POSITION + TRIANGLE_STRIP (mode=5) & TRIANGLE_FAN (mode=6)
        norm_i16_pos = np.array([[0, 0, 0], [32767, 0, 0], [0, 32767, 0]], dtype=np.int16)
        norm_i16_b = norm_i16_pos.tobytes() + b'\x00\x00'
        tri_b_n = tri_idx.tobytes() + b'\x00\x00'
        norm_glb = os.path.join(td, 'norm_i16_pos.glb')
        _write_glb_custom(norm_glb, {
            'asset': {'version': '2.0'},
            'extensionsUsed': ['KHR_mesh_quantization'],
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [
                {'attributes': {'POSITION': 0}, 'indices': 2},
                {'attributes': {'POSITION': 1}, 'indices': 2},
            ]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': 18},
                {'buffer': 0, 'byteOffset': len(norm_i16_b), 'byteLength': len(base_pos.tobytes())},
                {'buffer': 0, 'byteOffset': len(norm_i16_b) + len(base_pos.tobytes()), 'byteLength': len(tri_idx.tobytes())},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5122, 'normalized': True, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, norm_i16_b + base_pos.tobytes() + tri_b_n)
        norm_v, _, _ = _load_glb_full(norm_glb)
        _self_check(abs(float(norm_v[:3].max()) - 1.0) < 1e-4, 'Normalized INT16 POSITION must decode to [0..1] scale')

        quad_pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], dtype=np.float32)
        for p_mode, p_name in ((5, 'strip'), (6, 'fan')):
            mode_glb = os.path.join(td, f'mode_{p_name}.glb')
            _write_glb_custom(mode_glb, {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'mode': p_mode, 'attributes': {'POSITION': 0}}]}],
                'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(quad_pos.tobytes())}],
                'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3'}],
            }, quad_pos.tobytes())
            mode_v, mode_f, _ = _load_glb_full(mode_glb)
            _self_check(len(mode_v) == 4 and len(mode_f) == 2, f'GLB mode={p_mode} ({p_name}) must triangulate to 2 triangles')

        cmt_obj = os.path.join(td, 'inline_comment_flat_xz.obj')
        with open(cmt_obj, 'w', encoding='utf-8') as f:
            f.write('v 0 0 0 # c0\nv 2 0 0\nv 2 0 1\nv 0 0 1\nf 1 2 3 # tri1\nf 1 3 4\n')
        cv, cf = _load_obj(cmt_obj)
        _self_check(len(cv) == 4 and len(cf) == 2, 'OBJ inline # comment on v/f lines must parse cleanly')
        flat_bin = os.path.join(td, 'flat_xz.bin')
        bake_mesh_to_stardust(cmt_obj, flat_bin, count=256)
        flat_arr = np.fromfile(flat_bin, dtype=np.float32).reshape(-1, 8)
        _self_check(bool(np.all(np.isfinite(flat_arr[:, :3]))) and float(np.max(np.abs(flat_arr[:, :3]))) < 5.0, 'Flat XZ OBJ normalization must stay bounded')

        for bad_name, bad_body in (('zero_idx.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 0 2 3\n'), ('oob_idx.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n')):
            bad_p = os.path.join(td, bad_name)
            with open(bad_p, 'w', encoding='utf-8') as f:
                f.write(bad_body)
            bad_raised = False
            try:
                _load_obj(bad_p)
            except ValueError:
                bad_raised = True
            _self_check(bad_raised, f'{bad_name} must raise ValueError instead of wrapping/indexing out of bounds')

        # 11d. GLB bounds & truncation guards: uint32 0xFFFFFFFF wrap, cross-primitive OOB index, truncated BIN chunk
        wrap_pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [10, 10, 10]], dtype=np.float32)
        wrap_idx = np.array([0, 1, 0xFFFFFFFF], dtype='<u4')
        wrap_glb = os.path.join(td, 'bad_uint32_wrap.glb')
        _write_glb_custom(wrap_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(wrap_pos.tobytes())},
                {'buffer': 0, 'byteOffset': len(wrap_pos.tobytes()), 'byteLength': len(wrap_idx.tobytes())},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5125, 'count': 3, 'type': 'SCALAR'},
            ],
        }, wrap_pos.tobytes() + wrap_idx.tobytes())

        oob_p0 = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32)
        oob_p1 = np.array([[5, 5, 5], [6, 5, 5], [5, 6, 5]], dtype=np.float32)
        oob_i0 = np.array([0, 1, 5], dtype='<u2')
        oob_i0_b = oob_i0.tobytes() + b'\x00\x00'
        oob_glb = os.path.join(td, 'bad_cross_prim_oob.glb')
        _write_glb_custom(oob_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [
                {'attributes': {'POSITION': 0}, 'indices': 2},
                {'attributes': {'POSITION': 1}, 'indices': 2},
            ]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(oob_p0.tobytes())},
                {'buffer': 0, 'byteOffset': len(oob_p0.tobytes()), 'byteLength': len(oob_p1.tobytes())},
                {'buffer': 0, 'byteOffset': len(oob_p0.tobytes()) + len(oob_p1.tobytes()), 'byteLength': len(oob_i0.tobytes())},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, oob_p0.tobytes() + oob_p1.tobytes() + oob_i0_b)

        trunc_glb = os.path.join(td, 'bad_trunc_chunk.glb')
        _write_glb_custom(trunc_glb, {
            'asset': {'version': '2.0'},
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
            'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(oob_p0.tobytes())}],
            'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
        }, oob_p0.tobytes() + b'\x00' * 16)
        with open(trunc_glb, 'rb') as tf:
            trunc_bytes = bytearray(tf.read())
        trunc_bytes = bytes(trunc_bytes[:-16])
        with open(trunc_glb, 'wb') as tf:
            tf.write(trunc_bytes)

        for bad_glb, desc in (
            (wrap_glb, 'GLB uint32 0xFFFFFFFF index wrap'),
            (oob_glb, 'GLB cross-primitive out-of-bounds index'),
            (trunc_glb, 'GLB truncated BIN chunk'),
        ):
            glb_raised = False
            try:
                _load_glb_full(bad_glb)
            except ValueError:
                glb_raised = True
            _self_check(glb_raised, f'{desc} must raise ValueError instead of corrupting geometry')

        # 11e. Preflight validation on count <= 0 / target_height <= 0 / non-finite yaw_deg + non-unit quaternion + multi-buffer data URI + 16-bit GLB texture
        bad_mesh_out = os.path.join(td, 'bad_params_should_not_exist.bin')
        for bad_kw in (
            {'count': 0},
            {'count': -5},
            {'target_height': 0.0},
            {'target_height': -1.0},
            {'yaw_deg': float('nan')},
            {'foot_y': float('inf')},
        ):
            param_raised = False
            try:
                bake_mesh_to_stardust(obj_path, bad_mesh_out, **bad_kw)
            except ValueError:
                param_raised = True
            _self_check(param_raised, f'bake_mesh_to_stardust must raise ValueError for {bad_kw}')
            _self_check(not os.path.exists(bad_mesh_out), f'Invalid bake_mesh_to_stardust left dangling output file: {bad_mesh_out}')

        q_mat = _quat_to_mat4([0.0, 1.0, 0.0, 1.0])
        _self_check(abs(float(np.linalg.det(q_mat[:3, :3])) - 1.0) < 1e-6, f'Non-unit quaternion must normalize to det=1, got {np.linalg.det(q_mat[:3, :3])}')

        import base64 as _b64
        mb_pos = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32).tobytes()
        mb_uri = 'data:application/octet-stream;base64,' + _b64.b64encode(mb_pos).decode('ascii')
        mb_glb = os.path.join(td, 'multi_buf_data_uri.glb')
        mb_gltf = {
            'asset': {'version': '2.0'},
            'buffers': [{'byteLength': 0}, {'byteLength': len(mb_pos), 'uri': mb_uri}],
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
            'bufferViews': [{'buffer': 1, 'byteOffset': 0, 'byteLength': len(mb_pos)}],
            'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
        }
        mb_j = json.dumps(mb_gltf, separators=(',', ':')).encode('utf-8')
        while len(mb_j) % 4 != 0:
            mb_j += b' '
        with open(mb_glb, 'wb') as gf:
            gf.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(mb_j) + 8))
            gf.write(struct.pack('<II', len(mb_j), 0x4E4F534A))
            gf.write(mb_j)
            gf.write(struct.pack('<II', 0, 0x004E4942))
        mb_v, _, _ = _load_glb_full(mb_glb)
        _self_check(len(mb_v) == 3, 'glTF bufferView.buffer=1 data URI must decode cleanly')

        try:
            import io as _io
            from PIL import Image as _PilImg
            _has_pil = True
        except ImportError:
            _has_pil = False
        if _has_pil:
            arr16 = np.zeros((16, 16), dtype=np.uint16)
            arr16[:, :8] = 8192
            arr16[:, 8:] = 57344
            buf16 = _io.BytesIO()
            _PilImg.fromarray(arr16).save(buf16, format='PNG')
            png16_b = buf16.getvalue()
            p16_pos = np.array([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], dtype=np.float32).tobytes()
            p16_uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], dtype=np.float32).tobytes()
            p16_idx = np.array([0, 1, 2, 0, 2, 3], dtype='<u2').tobytes()
            glb16 = os.path.join(td, 'tex16.glb')
            _write_glb_custom(glb16, {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                'textures': [{'source': 0}],
                'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                'bufferViews': [
                    {'buffer': 0, 'byteOffset': 0, 'byteLength': len(p16_pos)},
                    {'buffer': 0, 'byteOffset': len(p16_pos), 'byteLength': len(p16_uv)},
                    {'buffer': 0, 'byteOffset': len(p16_pos) + len(p16_uv), 'byteLength': len(p16_idx)},
                    {'buffer': 0, 'byteOffset': len(p16_pos) + len(p16_uv) + len(p16_idx), 'byteLength': len(png16_b)},
                ],
                'accessors': [
                    {'bufferView': 0, 'componentType': 5126, 'count': 4, 'type': 'VEC3'},
                    {'bufferView': 1, 'componentType': 5126, 'count': 4, 'type': 'VEC2'},
                    {'bufferView': 2, 'componentType': 5123, 'count': 6, 'type': 'SCALAR'},
                ],
            }, p16_pos + p16_uv + p16_idx + png16_b)
            bin16 = os.path.join(td, 'tex16.bin')
            bake_mesh_to_stardust(glb16, bin16, count=2048, seed=71)
            pts16 = np.fromfile(bin16, dtype='<f4').reshape(-1, 8)
            lum16_l = float(pts16[pts16[:, 0] < -0.2, 4].mean())
            lum16_r = float(pts16[pts16[:, 0] > 0.2, 4].mean())
            _self_check(lum16_r - lum16_l > 0.35, f'16-bit GLB texture luma must NOT collapse to uniform white: left={lum16_l:.3f}, right={lum16_r:.3f}')

        # Malformed GLB container headers / non-object JSON chunk must raise ValueError cleanly
        for tag, ver, decl_len, jbytes in (
            ('arr', 2, None, b'[]  '),
            ('ver99', 99, None, b'{}  '),
            ('decl0', 2, 0, b'{}  '),
        ):
            bad_glb_p = os.path.join(td, f'bad_{tag}.glb')
            tot_len = (12 + 8 + len(jbytes)) if decl_len is None else decl_len
            with open(bad_glb_p, 'wb') as bgf:
                bgf.write(struct.pack('<4sII', b'glTF', ver, tot_len))
                bgf.write(struct.pack('<II', len(jbytes), 0x4E4F534A))
                bgf.write(jbytes)
            bad_glb_rejected = False
            try:
                _load_glb_full(bad_glb_p)
            except ValueError:
                bad_glb_rejected = True
            _self_check(bad_glb_rejected, f'Malformed GLB ({tag}) must raise ValueError')

        # P2-05 regression: accessor exceeding bufferView.byteLength must raise ValueError
        over_bv_gltf = {
            'buffers': [{'byteLength': 64}],
            'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': 12}],
            'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
        }
        bv_oob_rejected = False
        try:
            _read_gltf_accessor(over_bv_gltf, b'\x00' * 64, 0)
        except ValueError:
            bv_oob_rejected = True
        _self_check(bv_oob_rejected, 'Accessor exceeding bufferView.byteLength must raise ValueError')

        # P2-05 regression: GLB node matrix producing NaN/Inf vertices must raise ValueError
        nan_pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype='<f4').tobytes()
        nan_mat = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1e39, 0.0, 0.0, 1.0]
        nan_gltf_bytes = json.dumps({
            'asset': {'version': '2.0'},
            'scene': 0,
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0, 'matrix': nan_mat}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}}]}],
            'buffers': [{'byteLength': len(nan_pos)}],
            'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(nan_pos)}],
            'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}],
        }).encode('utf-8')
        nan_gltf_pad = nan_gltf_bytes + b' ' * ((4 - (len(nan_gltf_bytes) % 4)) % 4)
        nan_bin_pad = nan_pos + b'\x00' * ((4 - (len(nan_pos) % 4)) % 4)
        nan_glb_p = os.path.join(td, 'nan_transform.glb')
        with open(nan_glb_p, 'wb') as ngf:
            ngf.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(nan_gltf_pad) + 8 + len(nan_bin_pad)))
            ngf.write(struct.pack('<II', len(nan_gltf_pad), 0x4E4F534A))
            ngf.write(nan_gltf_pad)
            ngf.write(struct.pack('<II', len(nan_bin_pad), 0x004E4942))
            ngf.write(nan_bin_pad)
        nan_xf_rejected = False
        try:
            _load_glb_full(nan_glb_p)
        except ValueError:
            nan_xf_rejected = True
        _self_check(nan_xf_rejected, 'GLB node transform overflow to Inf/NaN must raise ValueError')

        # P2-05 regression: _bake_views_hd_3d must preflight yaw_deg, head_boost, min_component_ratio, voxel_res
        dummy_view = {'mask': np.ones((8, 8), dtype=bool)}
        for bad_kw in (
            {'yaw_deg': float('nan')},
            {'head_boost': -0.5},
            {'min_component_ratio': 1.5},
            {'voxel_res': 0},
            {'voxel_res': True},
        ):
            preflight_err = False
            try:
                _bake_views_hd_3d(dummy_view, dummy_view, os.path.join(td, 'unused.bin'), count=64, **bad_kw)
            except ValueError:
                preflight_err = True
            _self_check(preflight_err, f'_bake_views_hd_3d must reject invalid parameter {bad_kw}')

        # #07 regression: reject non-finite GLB COLOR_0, NORMAL, baseColorFactor (with/without COLOR_0), and TEXCOORD_0
        nan_tri_pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0]], dtype='<f4')
        nan_tri_idx = np.array([0, 1, 2], dtype='<u2')
        good_nrm = np.array([[0.0, 0.0, 1.0], [0.0, 0.0, 1.0], [0.0, 0.0, 1.0]], dtype='<f4')
        bad_nrm = good_nrm.copy()
        bad_nrm[1, 0] = np.nan
        bad_col = np.array([[1.0, 1.0, 1.0, 1.0], [np.nan, 0.5, 0.5, 1.0], [1.0, 1.0, 1.0, 1.0]], dtype='<f4')
        bad_uv = np.array([[0.0, 0.0], [np.nan, 0.5], [1.0, 1.0]], dtype='<f4')

        def _make_nan_attr_glb(fname: str, *, use_bad_nrm=False, use_bad_col=False, use_good_col=False, use_bad_uv=False, bad_bcf=False):
            p_b = nan_tri_pos.tobytes()
            extra_b = b''
            bvs = [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(p_b)}]
            accs = [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}]
            attrs = {'POSITION': 0}
            off = len(p_b)
            if use_bad_nrm:
                nb = bad_nrm.tobytes()
                bvs.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(nb)})
                accs.append({'bufferView': len(bvs) - 1, 'componentType': 5126, 'count': 3, 'type': 'VEC3'})
                attrs['NORMAL'] = len(accs) - 1
                extra_b += nb
                off += len(nb)
            if use_bad_col or use_good_col:
                col_arr = bad_col if use_bad_col else np.ones((3, 4), dtype='<f4')
                cb = col_arr.tobytes()
                bvs.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(cb)})
                accs.append({'bufferView': len(bvs) - 1, 'componentType': 5126, 'count': 3, 'type': 'VEC4'})
                attrs['COLOR_0'] = len(accs) - 1
                extra_b += cb
                off += len(cb)
            if use_bad_uv:
                ub = bad_uv.tobytes()
                bvs.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(ub)})
                accs.append({'bufferView': len(bvs) - 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'})
                attrs['TEXCOORD_0'] = len(accs) - 1
                extra_b += ub
                off += len(ub)
            ib = nan_tri_idx.tobytes() + b'\x00\x00'
            bvs.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(nan_tri_idx.tobytes())})
            accs.append({'bufferView': len(bvs) - 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'})
            prim = {'attributes': attrs, 'indices': len(accs) - 1}
            gltf_d = {
                'asset': {'version': '2.0'},
                'scenes': [{'nodes': [0]}],
                'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [prim]}],
                'bufferViews': bvs,
                'accessors': accs,
            }
            if bad_bcf:
                prim['material'] = 0
                gltf_d['materials'] = [{'pbrMetallicRoughness': {'baseColorFactor': [float('nan'), 1.0, 1.0, 1.0]}}]
            out_glb = os.path.join(td, fname)
            _write_glb_custom(out_glb, gltf_d, p_b + extra_b + ib)
            return out_glb

        for g_name, g_kw in (
            ('nan_nrm.glb', {'use_bad_nrm': True}),
            ('nan_col.glb', {'use_bad_col': True}),
            ('nan_uv.glb', {'use_bad_uv': True}),
            ('nan_bcf_only.glb', {'bad_bcf': True}),
            ('nan_bcf_with_col.glb', {'bad_bcf': True, 'use_good_col': True}),
        ):
            g_p = _make_nan_attr_glb(g_name, **g_kw)
            b_p = os.path.join(td, f'{g_name}.bin')
            nan_rejected = False
            try:
                bake_mesh_to_stardust(g_p, b_p, count=256)
            except ValueError:
                nan_rejected = True
            _self_check(nan_rejected and not os.path.exists(b_p), f'GLB {g_name} must raise ValueError and not write {b_p}')

        # #23 regression: unreferenced vertices in shared POSITION accessor must not shrink/shift selected scene cloud
        shared_pos = np.array([
            [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0],
            [100.0, 100.0, 100.0], [101.0, 100.0, 100.0], [100.0, 102.0, 100.0],
        ], dtype='<f4')
        iso_pos = shared_pos[:3].copy()
        idx_s0 = np.array([0, 1, 2], dtype='<u2')
        idx_s1 = np.array([3, 4, 5], dtype='<u2')
        shared_glb = os.path.join(td, 'shared_pos_scenes.glb')
        iso_glb = os.path.join(td, 'iso_pos_scene.glb')
        _write_glb_custom(shared_glb, {
            'asset': {'version': '2.0'},
            'scene': 0,
            'scenes': [{'nodes': [0]}, {'nodes': [1]}],
            'nodes': [{'mesh': 0}, {'mesh': 1}],
            'meshes': [
                {'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]},
                {'primitives': [{'attributes': {'POSITION': 0}, 'indices': 2}]},
            ],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(shared_pos.tobytes())},
                {'buffer': 0, 'byteOffset': len(shared_pos.tobytes()), 'byteLength': len(idx_s0.tobytes())},
                {'buffer': 0, 'byteOffset': len(shared_pos.tobytes()) + len(idx_s0.tobytes()) + 2, 'byteLength': len(idx_s1.tobytes())},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5126, 'count': 6, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, shared_pos.tobytes() + idx_s0.tobytes() + b'\x00\x00' + idx_s1.tobytes() + b'\x00\x00')
        _write_glb_custom(iso_glb, {
            'asset': {'version': '2.0'},
            'scene': 0,
            'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0}],
            'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
            'bufferViews': [
                {'buffer': 0, 'byteOffset': 0, 'byteLength': len(iso_pos.tobytes())},
                {'buffer': 0, 'byteOffset': len(iso_pos.tobytes()), 'byteLength': len(idx_s0.tobytes())},
            ],
            'accessors': [
                {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
            ],
        }, iso_pos.tobytes() + idx_s0.tobytes() + b'\x00\x00')
        shared_bin = os.path.join(td, 'shared_s0.bin')
        iso_bin = os.path.join(td, 'iso_s0.bin')
        bake_mesh_to_stardust(shared_glb, shared_bin, count=1024, target_height=1.9, foot_y=-0.95, scene_index=0, seed=99)
        bake_mesh_to_stardust(iso_glb, iso_bin, count=1024, target_height=1.9, foot_y=-0.95, scene_index=0, seed=99)
        sh_arr = np.fromfile(shared_bin, dtype='<f4').reshape(-1, 8)
        iso_arr = np.fromfile(iso_bin, dtype='<f4').reshape(-1, 8)
        _self_check(bool(np.allclose(sh_arr, iso_arr, atol=1e-6)), f'Shared POSITION accessor distorted scene 0 bounds/center: maxDiff={float(np.max(np.abs(sh_arr - iso_arr)))}')

        # #6 / N6: refuse in-place overwrite of input mesh or sheet4 image via --out / --diag-turntable
        iso_orig_bytes = open(iso_glb, 'rb').read()
        mesh_inplace_rejected = False
        try:
            bake_mesh_to_stardust(iso_glb, iso_glb, count=256)
        except ValueError:
            mesh_inplace_rejected = True
        _self_check(mesh_inplace_rejected and open(iso_glb, 'rb').read() == iso_orig_bytes, 'bake_mesh_to_stardust must refuse out_path == mesh_path')

        if _has_pil:
            coll_s4 = os.path.join(td, 'coll_sheet4.png')
            _PilImg.fromarray(np.full((64, 256, 3), 240, dtype=np.uint8)).save(coll_s4)
            s4_orig_bytes = open(coll_s4, 'rb').read()
            diag_inplace_rejected = False
            try:
                bake_sheet4_to_stardust(coll_s4, os.path.join(td, 'coll_s4.bin'), count=256, voxel_res=24, diag_turntable=coll_s4)
            except ValueError:
                diag_inplace_rejected = True
            _self_check(diag_inplace_rejected and open(coll_s4, 'rb').read() == s4_orig_bytes, 'bake_sheet4_to_stardust must refuse diag_turntable == sheet4_path')

        # #16: reject negative GLB indices, bool seed/scene_index, malformed node.matrix, and corrupt embedded texture
        for bad_kw_16 in ({'seed': True}, {'scene_index': True}):
            b16_rej = False
            try:
                bake_mesh_to_stardust(iso_glb, os.path.join(td, 'bool_param_16.bin'), count=256, **bad_kw_16)
            except ValueError:
                b16_rej = True
            _self_check(b16_rej, f'bake_mesh_to_stardust must reject bool arg {bad_kw_16}')

        neg_pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype='<f4').tobytes()
        neg_idx = np.array([0, 1, 2], dtype='<u2').tobytes()
        bad_glb_cases = [
            ('neg_mesh_idx', {
                'asset': {'version': '2.0'}, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': -1}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
                'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(neg_pos)}, {'buffer': 0, 'byteOffset': len(neg_pos), 'byteLength': len(neg_idx)}],
                'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}, {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'}],
            }, neg_pos + neg_idx + b'\x00\x00'),
            ('neg_pos_idx', {
                'asset': {'version': '2.0'}, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': -1}, 'indices': 1}]}],
                'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(neg_pos)}, {'buffer': 0, 'byteOffset': len(neg_pos), 'byteLength': len(neg_idx)}],
                'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}, {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'}],
            }, neg_pos + neg_idx + b'\x00\x00'),
            ('bad_matrix_len', {
                'asset': {'version': '2.0'}, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0, 'matrix': [1.0, 0.0, 0.0]}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1}]}],
                'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(neg_pos)}, {'buffer': 0, 'byteOffset': len(neg_pos), 'byteLength': len(neg_idx)}],
                'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'}, {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'}],
            }, neg_pos + neg_idx + b'\x00\x00'),
        ]
        if _has_pil:
            bad_png_b = b'\x89PNG\r\n\x1a\nCORRUPT'
            neg_uv = np.array([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]], dtype='<f4').tobytes()
            bad_glb_cases.append((
                'corrupt_embedded_tex',
                {
                    'asset': {'version': '2.0'}, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
                    'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'TEXCOORD_0': 1}, 'indices': 2, 'material': 0}]}],
                    'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}}}],
                    'textures': [{'source': 0}],
                    'images': [{'bufferView': 3, 'mimeType': 'image/png'}],
                    'bufferViews': [
                        {'buffer': 0, 'byteOffset': 0, 'byteLength': len(neg_pos)},
                        {'buffer': 0, 'byteOffset': len(neg_pos), 'byteLength': len(neg_uv)},
                        {'buffer': 0, 'byteOffset': len(neg_pos) + len(neg_uv), 'byteLength': len(neg_idx)},
                        {'buffer': 0, 'byteOffset': len(neg_pos) + len(neg_uv) + len(neg_idx), 'byteLength': len(bad_png_b)},
                    ],
                    'accessors': [
                        {'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3'},
                        {'bufferView': 1, 'componentType': 5126, 'count': 3, 'type': 'VEC2'},
                        {'bufferView': 2, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'},
                    ],
                },
                neg_pos + neg_uv + neg_idx + bad_png_b,
            ))
        for b_tag, b_gltf, b_bin in bad_glb_cases:
            b_glb = os.path.join(td, f'bad16_{b_tag}.glb')
            _write_glb_custom(b_glb, b_gltf, b_bin)
            b_rej = False
            try:
                bake_mesh_to_stardust(b_glb, os.path.join(td, f'bad16_{b_tag}.bin'), count=256)
            except ValueError:
                b_rej = True
            _self_check(b_rej, f'GLB {b_tag} must raise ValueError')

        # M8: concave U-shaped OBJ polygon must ear-clip accurately (area=7.0, zero samples in cutout x in (1,2), y in (1,3))
        concave_obj = os.path.join(td, 'concave_u.obj')
        concave_bin = os.path.join(td, 'concave_u.bin')
        with open(concave_obj, 'w', encoding='utf-8') as cf:
            cf.write(
                'v 0 0 0\nv 3 0 0\nv 3 3 0\nv 2 3 0\n'
                'v 2 1 0\nv 1 1 0\nv 1 3 0\nv 0 3 0\n'
                'f 1 2 3 4 5 6 7 8\n'
            )
        cv, cf_arr = _load_obj(concave_obj)
        c_areas = 0.5 * np.linalg.norm(np.cross(cv[cf_arr[:, 1]] - cv[cf_arr[:, 0]], cv[cf_arr[:, 2]] - cv[cf_arr[:, 0]]), axis=1)
        _self_check(abs(float(np.sum(c_areas)) - 7.0) < 1e-5, f'Concave U-polygon area must be 7.0, got {float(np.sum(c_areas))}')
        bake_mesh_to_stardust(concave_obj, concave_bin, count=10000, target_height=3.0, foot_y=0.0, seed=42)
        c_pts = np.fromfile(concave_bin, dtype='<f4').reshape(-1, 8)[:, 0:3]
        in_cutout = int(np.sum((c_pts[:, 0] > -0.49) & (c_pts[:, 0] < 0.49) & (c_pts[:, 1] > 1.01)))
        _self_check(in_cutout == 0, f'Concave U-polygon cutout must have 0 samples, got {in_cutout}')

        # M7: mesh mode must honor --diag-turntable and reject colliding diagnostic output path
        if _has_pil:
            m7_diag = os.path.join(td, 'mesh_diag_turntable.png')
            bake_mesh_to_stardust(concave_obj, concave_bin, count=2048, target_height=3.0, foot_y=0.0, diag_turntable=m7_diag, seed=7)
            _self_check(os.path.isfile(m7_diag), 'Mesh mode --diag-turntable must write PNG')
            from PIL import Image as _PILCheck
            with _PILCheck.open(m7_diag) as _im:
                _im.verify()
            m7_collide = False
            try:
                bake_mesh_to_stardust(concave_obj, concave_bin, count=512, diag_turntable=concave_bin)
            except ValueError:
                m7_collide = True
            _self_check(m7_collide, 'Mesh mode --diag-turntable must refuse colliding with out_path')

    print(f'BAKE_MESH_SELF_TEST_OK=1 (mesh=pass, multiview={multiview_status}, ccFilter={cc_filter_status})')
    return 0


def main():
    p = argparse.ArgumentParser(description='True 3D Mesh (.glb/.obj) & 4-View HD Bilinear Stardust Baker (v3.29.2)')
    p.add_argument('--self-test', action='store_true', help='Run built-in OBJ, GLB, multiview & sheet4 self-test')
    p.add_argument('--require-full', action='store_true', help='Fail --self-test instead of skipping when Pillow or SciPy is unavailable')
    p.add_argument('--mesh', type=str, help='Path to true 3D .glb or .obj mesh file')
    p.add_argument('--sheet4', type=str, help='Single 4-view orthographic turnaround sheet (Front|Left|Back|Right)')
    p.add_argument('--multiview', action='store_true', help='Sculpt true 3D volume from 2-4 separate orthographic views')
    p.add_argument('--front', type=str, help='Front (+Z) orthographic view image')
    p.add_argument('--side', type=str, help='Right/Side (+X) orthographic view image')
    p.add_argument('--back', type=str, default=None, help='Optional Back (-Z) orthographic view image')
    p.add_argument('--left', type=str, default=None, help='Optional Left (-X) orthographic view image')
    p.add_argument('--out', type=str, help='Output 8-float .bin path')
    p.add_argument('--count', type=int, default=260000, help='Number of sampled 3D surface stardust particles')
    p.add_argument('--height', type=float, default=1.98, help='Normalized 3D sculpture height')
    p.add_argument('--foot-y', type=float, default=-0.98, help='Ground-locked minimum Y coordinate')
    p.add_argument('--yaw-deg', type=float, default=0.0, help='Pre-rotation yaw angle (degrees) around Y axis')
    p.add_argument('--mirror-x', action='store_true', help='Mirror sculpture along X axis')
    p.add_argument('--voxel-res', type=int, default=260, help='Voxel height resolution for 4-view carving')
    p.add_argument('--bg-threshold', type=float, default=0.04, help='Adaptive backdrop separation threshold')
    p.add_argument('--strip-plinth', action='store_true', help='Auto-strip wide bottom pedestal in multiview/sheet4')
    p.add_argument('--trim-bottom-frac', type=float, default=0.0, help='Trim bottom fraction (0..0.25) to remove thin flat plinth slabs')
    p.add_argument(
        '--leg-disambig',
        type=str,
        default='none',
        choices=['none', 'fwd-right', 'fwd-left'],
        help='Eliminate visual-hull phantom legs for wide striding poses',
    )
    p.add_argument('--head-boost', type=float, default=2.0, help='Sampling density multiplier for upper head/face region')
    p.add_argument('--scene', type=int, default=None, help='Explicit glTF/GLB scene index (defaults to GLB default scene)')
    p.add_argument(
        '--min-component-ratio',
        type=float,
        default=0.005,
        help='Keep 4-view connected components >= ratio of largest body (0.005 keeps valid props; 1.0 keeps largest only; 0 keeps all)',
    )
    p.add_argument('--diag-turntable', type=str, default=None, help='Optional output path for 6-angle 3D turntable QA PNG')
    p.add_argument('--seed', type=int, default=20260319, help='Deterministic RNG seed')
    args = p.parse_args()

    if args.self_test:
        sys.exit(run_self_test(require_full=args.require_full))

    if not args.out:
        p.error('--out is required')

    if args.mesh:
        info = bake_mesh_to_stardust(
            args.mesh,
            args.out,
            count=args.count,
            target_height=args.height,
            foot_y=args.foot_y,
            yaw_deg=args.yaw_deg,
            mirror_x=args.mirror_x,
            scene_index=args.scene,
            diag_turntable=args.diag_turntable,
            seed=args.seed,
        )
        print(f'BAKE_MESH_OK=1 count={info["count"]} bytes={info["bytes"]} zRange={info["zRange"]}')
    elif args.sheet4:
        info = bake_sheet4_to_stardust(
            args.sheet4,
            args.out,
            count=args.count,
            voxel_res=args.voxel_res,
            target_height=args.height,
            foot_y=args.foot_y,
            bg_threshold=args.bg_threshold,
            strip_plinth=args.strip_plinth,
            trim_bottom_frac=args.trim_bottom_frac,
            yaw_deg=args.yaw_deg,
            mirror_x=args.mirror_x,
            leg_disambig=args.leg_disambig,
            head_boost=args.head_boost,
            min_component_ratio=args.min_component_ratio,
            diag_turntable=args.diag_turntable,
            seed=args.seed,
        )
        print(f'BAKE_SHEET4_OK=1 count={info["count"]} bytes={info["bytes"]} grid={info["grid"]} zRange={info["zRange"]}')
    elif args.multiview:
        if not args.front or not args.side:
            p.error('--multiview requires --front and --side')
        info = bake_multiview_visual_hull(
            args.front,
            args.side,
            args.out,
            back_path=args.back,
            left_path=args.left,
            count=args.count,
            voxel_res=args.voxel_res,
            target_height=args.height,
            foot_y=args.foot_y,
            bg_threshold=args.bg_threshold,
            strip_plinth=args.strip_plinth,
            trim_bottom_frac=args.trim_bottom_frac,
            yaw_deg=args.yaw_deg,
            mirror_x=args.mirror_x,
            leg_disambig=args.leg_disambig,
            head_boost=args.head_boost,
            min_component_ratio=args.min_component_ratio,
            diag_turntable=args.diag_turntable,
            seed=args.seed,
        )
        print(f'BAKE_MULTIVIEW_OK=1 count={info["count"]} bytes={info["bytes"]} grid={info["grid"]} zRange={info["zRange"]}')
    else:
        p.error('Specify --mesh <file.glb|obj>, --sheet4 <4view.jpg>, or --multiview --front <img1> --side <img2>')


if __name__ == '__main__':
    main()
