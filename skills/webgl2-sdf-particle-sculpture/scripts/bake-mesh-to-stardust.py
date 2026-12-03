#!/usr/bin/env python3
"""
纯码影业 · 真 3D 网格（.glb / .obj）与 4 视图全分辨率双线性高清体素雕刻星尘烘焙工具（v3.21.0）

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


def _load_obj(path: str):
    verts = []
    faces = []
    with open(path, 'r', encoding='utf-8', errors='ignore') as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            parts = line.split()
            tag = parts[0]
            if tag == 'v' and len(parts) >= 4:
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            elif tag == 'f' and len(parts) >= 4:
                idxs = []
                for tok in parts[1:]:
                    v_idx = int(tok.split('/')[0])
                    if v_idx < 0:
                        v_idx = len(verts) + v_idx
                    else:
                        v_idx -= 1
                    idxs.append(v_idx)
                for k in range(1, len(idxs) - 1):
                    faces.append((idxs[0], idxs[k], idxs[k + 1]))
    if not verts or not faces:
        raise ValueError(f'OBJ mesh contains no triangles: {path}')
    return np.asarray(verts, dtype=np.float32), np.asarray(faces, dtype=np.int32)


def _quat_to_mat4(q):
    x, y, z, w = q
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


def _node_local_matrix(node: dict) -> np.ndarray:
    if 'matrix' in node and len(node['matrix']) == 16:
        return np.asarray(node['matrix'], dtype=np.float64).reshape((4, 4), order='F')
    m = np.eye(4, dtype=np.float64)
    if 'translation' in node:
        t = node['translation']
        m[0, 3], m[1, 3], m[2, 3] = float(t[0]), float(t[1]), float(t[2])
    if 'rotation' in node:
        m = m @ _quat_to_mat4([float(c) for c in node['rotation']])
    if 'scale' in node:
        s = node['scale']
        sm = np.diag([float(s[0]), float(s[1]), float(s[2]), 1.0])
        m = m @ sm
    return m


def _read_gltf_accessor(gltf: dict, bin_blob: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf['accessors'][acc_idx]
    bv = gltf['bufferViews'][acc['bufferView']]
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
    count = int(acc['count'])
    offset = int(bv.get('byteOffset', 0)) + int(acc.get('byteOffset', 0))
    stride = int(bv.get('byteStride', 0)) or (n_comp * comp_bytes)
    elem_bytes = n_comp * comp_bytes
    if stride == elem_bytes:
        arr = np.frombuffer(bin_blob, dtype=dtype, count=count * n_comp, offset=offset)
        return arr.reshape((count, n_comp)) if n_comp > 1 else arr.copy()
    out = np.empty((count, n_comp), dtype=dtype)
    for i in range(count):
        base = offset + i * stride
        out[i] = np.frombuffer(bin_blob, dtype=dtype, count=n_comp, offset=base)
    return out if n_comp > 1 else out[:, 0]


def _decode_glb_textures_luma(gltf_json: dict, bin_chunk: bytes) -> dict:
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
        raw_bytes = None
        if 'bufferView' in im_def:
            bv = bvs[int(im_def['bufferView'])]
            off = int(bv.get('byteOffset', 0))
            ln = int(bv.get('byteLength', 0))
            raw_bytes = bin_chunk[off : off + ln]
        elif isinstance(im_def.get('uri'), str) and im_def['uri'].startswith('data:'):
            comma = im_def['uri'].find(',')
            if comma > 0:
                raw_bytes = base64.b64decode(im_def['uri'][comma + 1 :])
        if raw_bytes:
            try:
                pil_im = Image.open(io.BytesIO(raw_bytes)).convert('RGB')
                rgb = np.asarray(pil_im, dtype=np.float32) / 255.0
                decoded_imgs[img_idx] = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]).astype(np.float32)
            except Exception:
                pass

    tex_lumas = {}
    for t_idx, t_def in enumerate(textures):
        src_i = t_def.get('source')
        if src_i is not None and int(src_i) in decoded_imgs:
            tex_lumas[t_idx] = decoded_imgs[int(src_i)]
    return tex_lumas


def _load_glb_full(path: str, scene_index: int | None = None):
    with open(path, 'rb') as f:
        blob = f.read()
    if len(blob) < 20 or blob[:4] != b'glTF':
        raise ValueError(f'Not a valid binary glTF (.glb) file: {path}')
    _ver, _total_len = struct.unpack_from('<II', blob, 4)
    pos = 12
    gltf_json = None
    bin_chunk = b''
    while pos + 8 <= len(blob):
        chunk_len, chunk_type = struct.unpack_from('<II', blob, pos)
        pos += 8
        chunk_data = blob[pos : pos + chunk_len]
        pos += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            gltf_json = json.loads(chunk_data.decode('utf-8'))
        elif chunk_type == 0x004E4942:  # BIN
            bin_chunk = chunk_data
    if gltf_json is None:
        raise ValueError(f'GLB missing JSON chunk: {path}')

    nodes = gltf_json.get('nodes', [])
    meshes = gltf_json.get('meshes', [])
    materials = gltf_json.get('materials', [])
    tex_lumas = _decode_glb_textures_luma(gltf_json, bin_chunk)
    world_mats = [np.eye(4, dtype=np.float64) for _ in range(len(nodes))]
    visited_nodes = set()

    def walk_node(idx: int, parent_mat: np.ndarray):
        if idx < 0 or idx >= len(nodes) or idx in visited_nodes:
            return
        visited_nodes.add(idx)
        cur = parent_mat @ _node_local_matrix(nodes[idx])
        world_mats[idx] = cur
        for child in nodes[idx].get('children', []):
            walk_node(int(child), cur)

    scenes = gltf_json.get('scenes', [])
    if scenes:
        s_idx = int(gltf_json.get('scene', 0)) if scene_index is None else int(scene_index)
        if s_idx < 0 or s_idx >= len(scenes):
            raise ValueError(f'GLB scene index {s_idx} out of range (0..{len(scenes) - 1}) in {path}')
        roots = scenes[s_idx].get('nodes', [])
        for r in roots:
            walk_node(int(r), np.eye(4, dtype=np.float64))
    else:
        child_set = {int(c) for n in nodes for c in n.get('children', [])}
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
        acc = gltf_json['accessors'][acc_idx]
        raw_c = _read_gltf_accessor(gltf_json, bin_chunk, acc_idx).astype(np.float32)
        if len(raw_c) != n_verts:
            return None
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
        mesh = meshes[mesh_idx]
        lin3 = mat[:3, :3]
        det3 = float(np.linalg.det(lin3))
        flip_winding = det3 < 0.0
        try:
            norm_mat = np.linalg.inv(lin3).T
        except np.linalg.LinAlgError:
            norm_mat = lin3

        for prim in mesh.get('primitives', []):
            mode = int(prim.get('mode', 4))
            if mode != 4:
                continue
            attrs = prim.get('attributes', {})
            if 'POSITION' not in attrs:
                continue
            pos_arr = _read_gltf_accessor(gltf_json, bin_chunk, int(attrs['POSITION'])).astype(np.float64)
            n_v = len(pos_arr)
            hom = np.concatenate([pos_arr, np.ones((n_v, 1), dtype=np.float64)], axis=1)
            xf = (hom @ mat.T)[:, :3].astype(np.float32)
            if 'indices' in prim:
                idx_arr = _read_gltf_accessor(gltf_json, bin_chunk, int(prim['indices'])).astype(np.int32).reshape(-1)
            else:
                idx_arr = np.arange(n_v, dtype=np.int32)
            n_tri = len(idx_arr) // 3
            if n_tri <= 0:
                continue
            tris = idx_arr[: n_tri * 3].reshape((n_tri, 3))
            if flip_winding:
                tris = tris[:, [0, 2, 1]]
            tris = tris + v_offset

            # Material baseColorFactor & baseColorTexture
            mat_factor_luma = 1.0
            tex_id = -1
            if 'material' in prim and 0 <= int(prim['material']) < len(materials):
                pbr = materials[int(prim['material'])].get('pbrMetallicRoughness', {})
                bcf = pbr.get('baseColorFactor')
                if isinstance(bcf, list) and len(bcf) >= 3:
                    mat_factor_luma = float(0.299 * bcf[0] + 0.587 * bcf[1] + 0.114 * bcf[2])
                    if abs(mat_factor_luma - 1.0) > 0.02:
                        has_any_albedo = True
                bct = pbr.get('baseColorTexture')
                if isinstance(bct, dict) and int(bct.get('texCoord', 0)) == 0:
                    cand_tid = int(bct.get('index', -1))
                    if cand_tid in tex_lumas:
                        tex_id = cand_tid
                        has_any_albedo = True

            v_lum = np.full(n_v, mat_factor_luma, dtype=np.float32)
            if 'COLOR_0' in attrs:
                c_lum = read_normalized_color_luma(int(attrs['COLOR_0']), n_v)
                if c_lum is not None:
                    v_lum = v_lum * c_lum

            if 'TEXCOORD_0' in attrs and tex_id >= 0:
                uv_arr = _read_gltf_accessor(gltf_json, bin_chunk, int(attrs['TEXCOORD_0'])).astype(np.float32)
                if uv_arr.ndim == 2 and uv_arr.shape[1] >= 2 and len(uv_arr) == n_v:
                    v_uv = np.mod(uv_arr[:, :2], 1.0).astype(np.float32)
                else:
                    v_uv = np.zeros((n_v, 2), dtype=np.float32)
                    tex_id = -1
            else:
                v_uv = np.zeros((n_v, 2), dtype=np.float32)
                tex_id = -1

            if 'NORMAL' in attrs:
                n_raw = _read_gltf_accessor(gltf_json, bin_chunk, int(attrs['NORMAL'])).astype(np.float64)
                if n_raw.ndim == 2 and n_raw.shape[1] >= 3 and len(n_raw) == n_v:
                    n_xf = _normalize_rows((n_raw[:, :3] @ norm_mat.T)).astype(np.float32)
                    has_vn = np.ones(n_v, dtype=bool)
                else:
                    n_xf = np.zeros((n_v, 3), dtype=np.float32)
                    has_vn = np.zeros(n_v, dtype=bool)
            else:
                n_xf = np.zeros((n_v, 3), dtype=np.float32)
                has_vn = np.zeros(n_v, dtype=bool)

            all_verts.append(xf)
            all_faces.append(tris)
            all_v_luma.append(v_lum)
            all_v_uv.append(v_uv)
            all_v_norm.append(n_xf)
            all_has_vnorm.append(has_vn)
            all_tri_tex.append(np.full(n_tri, tex_id, dtype=np.int32))
            v_offset += n_v

    used_node_mesh = False
    if visited_nodes:
        for ni in sorted(visited_nodes):
            node = nodes[ni]
            if 'mesh' in node:
                used_node_mesh = True
                append_mesh(int(node['mesh']), world_mats[ni])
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
    }
    return np.concatenate(all_verts, axis=0), np.concatenate(all_faces, axis=0), extras


def _load_glb(path: str, scene_index: int | None = None):
    verts, faces, _extras = _load_glb_full(path, scene_index=scene_index)
    return verts, faces


def _normalize_mesh_coords(verts: np.ndarray, target_height: float, foot_y: float, yaw_deg: float, mirror_x: bool):
    v = verts.astype(np.float64).copy()
    if mirror_x:
        v[:, 0] *= -1.0
    if abs(yaw_deg) > 1e-6:
        rad = math.radians(yaw_deg)
        c, s = math.cos(rad), math.sin(rad)
        x_new = v[:, 0] * c + v[:, 2] * s
        z_new = -v[:, 0] * s + v[:, 2] * c
        v[:, 0], v[:, 2] = x_new, z_new

    vmin = v.min(axis=0)
    vmax = v.max(axis=0)
    span_y = max(1e-6, float(vmax[1] - vmin[1]))
    scale = target_height / span_y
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
    seed: int = 20260319,
):
    ext = os.path.splitext(mesh_path)[1].lower()
    extras = None
    if ext == '.glb':
        verts, faces, extras = _load_glb_full(mesh_path, scene_index=scene_index)
    elif ext == '.obj':
        verts, faces = _load_obj(mesh_path)
    else:
        raise ValueError(f'Unsupported mesh format "{ext}" (use .glb or .obj)')

    verts = _normalize_mesh_coords(verts, target_height, foot_y, yaw_deg, mirror_x)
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
            for tid, tex_map in extras['tex_lumas'].items():
                m_tid = t_ids == tid
                if not np.any(m_tid):
                    continue
                u_q = uv_s[m_tid, 0]
                v_q = uv_s[m_tid, 1]
                t_val = _bilinear_sample(tex_map, u_q, v_q)
                du = 1.0 / max(16.0, float(tex_map.shape[1]))
                dv = 1.0 / max(16.0, float(tex_map.shape[0]))
                tx_dx = _bilinear_sample(tex_map, np.clip(u_q + du, 0.0, 1.0), v_q) - t_val
                tx_dy = _bilinear_sample(tex_map, u_q, np.clip(v_q + dv, 0.0, 1.0)) - t_val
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

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    buf.tofile(out_path)
    return {
        'count': count,
        'bytes': int(buf.nbytes),
        'xRange': (float(pts[:, 0].min()), float(pts[:, 0].max())),
        'yRange': (float(pts[:, 1].min()), float(pts[:, 1].max())),
        'zRange': (float(pts[:, 2].min()), float(pts[:, 2].max())),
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
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]

    # Auto-detect transparent PNG vs opaque dark/charcoal studio backdrop
    if float(alpha.min()) < 0.95:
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
    from PIL import Image

    img = Image.open(path)
    return _extract_view_dict(img, bg_threshold, strip_plinth, trim_bottom_frac=trim_bottom_frac)


def _split_sheet4_views(sheet_path: str, bg_threshold: float, strip_plinth: bool, trim_bottom_frac: float = 0.0):
    """Auto-slice a 4-panel orthographic turnaround sheet: [Front 0°, Left-Side facing +Z right, Back 180°, Right-Side facing +Z left]."""
    from PIL import Image

    im = Image.open(sheet_path).convert('RGBA')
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
    os.makedirs(os.path.dirname(os.path.abspath(diag_path)), exist_ok=True)
    strip.save(diag_path)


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
    True 3D Multi-View HD Bilinear Visual Hull (v3.21.0):
    1. Carves a high-resolution 3D occupancy volume across Front (+Z), Right (+X), Back (-Z), Left (-X) views;
    2. Optionally disambiguates striding legs so 2x2 silhouette intersection never spawns phantom legs;
    3. Keeps strictly the single largest 3D connected component (zero floating shards);
    4. Extracts a watertight 6-connected zero-crossing shell with Newton projection onto exact isosurface;
    5. Projects full-resolution unsharp-masked view textures directly via continuous bilinear UV sampling (zero voxel pixelation/striping!).
    """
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

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    buf.tofile(out_path)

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


def run_self_test() -> int:
    with tempfile.TemporaryDirectory(prefix='bake_mesh_stardust_') as td:
        # 1. Synthetic OBJ test
        obj_path = os.path.join(td, 'octa.obj')
        with open(obj_path, 'w', encoding='utf-8') as f:
            f.write(
                'v 0 1 0\nv 0 -1 0\nv 0.5 0 0\nv -0.5 0 0\nv 0 0 0.5\nv 0 0 -0.5\n'
                'f 1 5 3\nf 1 3 6\nf 1 6 4\nf 1 4 5\nf 2 3 5\nf 2 6 3\nf 2 4 6\nf 2 5 4\n'
            )
        obj_bin = os.path.join(td, 'octa_obj.bin')
        res_obj = bake_mesh_to_stardust(obj_path, obj_bin, count=2048, target_height=2.0, foot_y=-1.0)
        arr_obj = np.fromfile(obj_bin, dtype=np.float32).reshape((-1, 8))
        assert arr_obj.shape == (2048, 8) and np.all(np.isfinite(arr_obj))
        assert abs(res_obj['yRange'][0] - (-1.0)) < 0.05
        assert (res_obj['zRange'][1] - res_obj['zRange'][0]) > 0.75

        # 2. Synthetic GLB test + dual-scene isolation test
        glb_path = os.path.join(td, 'octa.glb')
        _write_synthetic_glb(glb_path)
        glb_bin = os.path.join(td, 'octa_glb.bin')
        res_glb = bake_mesh_to_stardust(glb_path, glb_bin, count=2048, target_height=2.0, foot_y=-1.0)
        arr_glb = np.fromfile(glb_bin, dtype=np.float32).reshape((-1, 8))
        assert arr_glb.shape == (2048, 8) and np.all(np.isfinite(arr_glb))
        assert (res_glb['zRange'][1] - res_glb['zRange'][0]) > 0.90

        glb_two_path = os.path.join(td, 'octa_two_scenes.glb')
        _write_synthetic_glb(glb_two_path, two_scenes=True)
        glb_two_bin = os.path.join(td, 'octa_two_scenes.bin')
        res_two = bake_mesh_to_stardust(glb_two_path, glb_two_bin, count=2048, target_height=2.0, foot_y=-1.0)
        assert (res_two['xRange'][1] - res_two['xRange'][0]) < 1.5, f'Alternate scene bled into GLB bake: {res_two}'

        # 2b. Mirrored winding preservation (--mirror-x must NOT invert outward front normals dark)
        glb_mir_bin = os.path.join(td, 'octa_mir.bin')
        bake_mesh_to_stardust(glb_path, glb_mir_bin, count=2048, target_height=2.0, foot_y=-1.0, mirror_x=True)
        arr_mir = np.fromfile(glb_mir_bin, dtype=np.float32).reshape((-1, 8))
        front_lum = float(arr_mir[arr_mir[:, 2] > 0.15, 4].mean())
        back_lum = float(arr_mir[arr_mir[:, 2] < -0.15, 4].mean())
        assert front_lum > back_lum + 0.08, f'mirror_x inverted face normals inward: front={front_lum:.3f}, back={back_lum:.3f}'

        # 3. Synthetic 4-view Visual Hull + --sheet4 HD Bilinear test (if Pillow available)
        try:
            from PIL import Image, ImageDraw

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
            assert arr_vh.shape == (4096, 8) and np.all(np.isfinite(arr_vh))
            assert (res_vh['zRange'][1] - res_vh['zRange'][0]) > 0.55
            assert (res_vh['xRange'][1] - res_vh['xRange'][0]) > 0.55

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
            assert arr_s4.shape == (4096, 8) and np.all(np.isfinite(arr_s4))
            assert os.path.exists(diag_png) and os.path.getsize(diag_png) > 1000
            assert (res_s4['zRange'][1] - res_s4['zRange'][0]) > 0.55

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
            assert res_prop['yRange'][1] > 0.70 and upper_prop_pts > 120, (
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
                assert res_single['yRange'][1] < 0.45, f'Expected min_component_ratio=1.0 to keep largest only: {res_single}'
            except ImportError:
                pass
        except ImportError:
            pass

    print('BAKE_MESH_SELF_TEST_OK=1')
    return 0


def main():
    p = argparse.ArgumentParser(description='True 3D Mesh (.glb/.obj) & 4-View HD Bilinear Stardust Baker (v3.21.0)')
    p.add_argument('--self-test', action='store_true', help='Run built-in OBJ, GLB, multiview & sheet4 self-test')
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
        sys.exit(run_self_test())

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
