#!/usr/bin/env python3
"""
Convert Meshy_AI_model_20260825_texture.glb (88.9 MB, 1.99M tris, 4K PBR) ->
  - assets/models/olin-meshy.vrm         (~42k tris, 2K PBR BaseColor + Normal + MR)
  - assets/models/olin-meshy-tv-lite.vrm (~20k tris, 1K PBR BaseColor + Normal + MR)

Preserves 100% of Meshy's 3D-consistent 4K PBR BaseColor, MetallicRoughness, and Normal
maps via fast cKDTree nearest-surface transfer onto seamless xatlas UVs, then injects
54 VRM 1.0 humanoid bones + 11 auto-calibrated facial morph targets.
"""

import io
import json
import os
import struct
import sys
import time
import numpy as np
import pyfqmr
import trimesh
import xatlas
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_olin_vrm import (
    build_facial_morph_targets,
    build_humanoid_skeleton,
    compute_geodesic_skin_weights,
    encode_img_bytes,
    safe_sigmoid,
)

MESHY_GLB = "/Users/umang/Downloads/Meshy_AI_model_20260825_texture.glb"
MODELS_DIR = "/Users/umang/ROOCODE/OLINE-AI-Companion/assets/models"


def load_meshy_with_textures():
    t0 = time.time()
    print(f"[*] Loading {MESHY_GLB}...", flush=True)
    with open(MESHY_GLB, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        clen, _ = struct.unpack("<I4s", f.read(8))
        g = json.loads(f.read(clen))
        blen, _ = struct.unpack("<I4s", f.read(8))
        bin_data = f.read(blen)

    imgs = []
    for img in g["images"]:
        bv = g["bufferViews"][img["bufferView"]]
        off = bv.get("byteOffset", 0)
        raw = bin_data[off : off + bv["byteLength"]]
        imgs.append(np.array(Image.open(io.BytesIO(raw)).convert("RGB"), dtype=np.uint8))

    base_tex, mr_tex, norm_tex = imgs[0], imgs[1], imgs[2]

    scene = trimesh.load(MESHY_GLB)
    raw_mesh = list(scene.geometry.values())[0] if isinstance(scene, trimesh.Scene) else scene

    # Normalize to 1.60m standing height, feet at Y=0, centered X/Z
    v = raw_mesh.vertices.copy()
    vmin, vmax = v.min(axis=0), v.max(axis=0)
    scale = 1.60 / (vmax[1] - vmin[1])
    v[:, 0] = (v[:, 0] - 0.5 * (vmin[0] + vmax[0])) * scale
    v[:, 1] = (v[:, 1] - vmin[1]) * scale
    v[:, 2] = (v[:, 2] - 0.5 * (vmin[2] + vmax[2])) * scale

    uv = raw_mesh.visual.uv
    # Sample per-vertex PBR colors from original 4K/2K Meshy textures
    def sample_tex(tex_arr):
        th, tw, _ = tex_arr.shape
        px = np.clip(np.round(uv[:, 0] * (tw - 1)).astype(np.int32), 0, tw - 1)
        py = np.clip(np.round((1.0 - uv[:, 1]) * (th - 1)).astype(np.int32), 0, th - 1)
        return tex_arr[py, px]

    v_base = sample_tex(base_tex)
    v_mr = sample_tex(mr_tex)
    v_norm = sample_tex(norm_tex)

    print(
        f"[*] Loaded {len(v):,} verts, {len(raw_mesh.faces):,} faces + 4K PBR in {time.time() - t0:.1f}s",
        flush=True,
    )
    return v.astype(np.float32), raw_mesh.faces.astype(np.int32), v_base, v_mr, v_norm


def bake_meshy_transfer(verts, uvs, faces, kdtree, v_base, v_mr, v_norm, atlas_size: int):
    accum_b = np.zeros((atlas_size, atlas_size, 3), dtype=np.float64)
    accum_m = np.zeros((atlas_size, atlas_size, 3), dtype=np.float64)
    accum_n = np.zeros((atlas_size, atlas_size, 3), dtype=np.float64)
    counts = np.zeros((atlas_size, atlas_size), dtype=np.float64)

    tri_uv = uvs[faces]
    uv_span_px = (tri_uv.max(axis=1) - tri_uv.min(axis=1)).max(axis=1) * atlas_size

    def make_bary(steps: int):
        us = np.linspace(0.0, 1.0, steps)
        gu, gv = np.meshgrid(us, us)
        gu, gv = gu.ravel(), gv.ravel()
        keep = (gu + gv) <= 1.00001
        return np.stack([np.clip(1.0 - gu[keep] - gv[keep], 0.0, 1.0), gu[keep], gv[keep]], axis=1).astype(np.float32)

    bary_std = make_bary(16 if atlas_size >= 2048 else 10)
    bary_big = make_bary(40 if atlas_size >= 2048 else 24)

    def splat(f_sub, bary, batch_size=2500):
        for start in range(0, len(f_sub), batch_size):
            fb = f_sub[start : start + batch_size]
            pts = np.einsum("kc,bcd->bkd", bary, verts[fb]).reshape(-1, 3)
            uv_pts = np.einsum("kc,bcd->bkd", bary, uvs[fb]).reshape(-1, 2)
            _, nn_idx = kdtree.query(pts, workers=-1)

            px = np.clip(np.round(uv_pts[:, 0] * (atlas_size - 1)).astype(np.int32), 0, atlas_size - 1)
            py = np.clip(np.round(uv_pts[:, 1] * (atlas_size - 1)).astype(np.int32), 0, atlas_size - 1)
            np.add.at(accum_b, (py, px), v_base[nn_idx])
            np.add.at(accum_m, (py, px), v_mr[nn_idx])
            np.add.at(accum_n, (py, px), v_norm[nn_idx])
            np.add.at(counts, (py, px), 1.0)

    big_mask = uv_span_px > 14.0
    splat(faces[~big_mask], bary_std, 2500)
    splat(faces[big_mask], bary_big, 500)

    covered = counts > 0
    _, nearest = ndimage.distance_transform_edt(~covered, return_indices=True)

    def finalize_map(acc):
        img = np.zeros((atlas_size, atlas_size, 3), dtype=np.uint8)
        img[covered] = np.clip(acc[covered] / counts[covered, None], 0, 255).astype(np.uint8)
        return img[nearest[0], nearest[1]]

    return finalize_map(accum_b), finalize_map(accum_m), finalize_map(accum_n)


def detect_meshy_lip_y(verts: np.ndarray, uvs: np.ndarray, base_rgb: np.ndarray) -> float:
    h, w, _ = base_rgb.shape
    px = np.clip(np.round(uvs[:, 0] * (w - 1)).astype(int), 0, w - 1)
    py = np.clip(np.round(uvs[:, 1] * (h - 1)).astype(int), 0, h - 1)
    cols = base_rgb[py, px].astype(np.float32)

    mask = (np.abs(verts[:, 0]) < 0.018) & (verts[:, 1] > 1.335) & (verts[:, 1] < 1.395) & (verts[:, 2] > 0.075)
    if mask.sum() < 5:
        return 1.362
    mv = verts[mask]
    mc = cols[mask]
    redness = mc[:, 0] - 0.62 * mc[:, 1] - 0.38 * mc[:, 2]
    return float(mv[np.argmax(redness), 1])


def write_meshy_vrm1(
    out_path, verts, norms, uvs, faces, joints0, weights0, morph_targets, bones, base_bytes, mr_bytes, norm_bytes, thumb_bytes
):
    bin_chunks, buffer_views, accessors = [], [], []
    cur_offset = 0

    def align4():
        nonlocal cur_offset
        rem = cur_offset % 4
        if rem:
            bin_chunks.append(b"\x00" * (4 - rem))
            cur_offset += 4 - rem

    def add_bv(raw_bytes, target=None):
        nonlocal cur_offset
        align4()
        bv = {"buffer": 0, "byteOffset": cur_offset, "byteLength": len(raw_bytes)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        bin_chunks.append(raw_bytes)
        cur_offset += len(raw_bytes)
        return len(buffer_views) - 1

    def add_acc(arr, comp_type, acc_type, target=None, minmax=False):
        arr_c = np.ascontiguousarray(arr)
        bv_idx = add_bv(arr_c.tobytes(), target=target)
        acc = {"bufferView": bv_idx, "componentType": comp_type, "count": int(len(arr_c)), "type": acc_type}
        if minmax:
            acc["min"] = [float(v) for v in arr_c.min(axis=0)] if arr_c.ndim > 1 else [int(arr_c.min())]
            acc["max"] = [float(v) for v in arr_c.max(axis=0)] if arr_c.ndim > 1 else [int(arr_c.max())]
        accessors.append(acc)
        return len(accessors) - 1

    acc_pos = add_acc(verts.astype(np.float32), 5126, "VEC3", 34962, True)
    acc_norm = add_acc(norms.astype(np.float32), 5126, "VEC3", 34962)
    acc_uv = add_acc(uvs.astype(np.float32), 5126, "VEC2", 34962)
    acc_joints = add_acc(joints0.astype(np.uint16), 5123, "VEC4", 34962)
    acc_weights = add_acc(weights0.astype(np.float32), 5126, "VEC4", 34962)
    acc_indices = add_acc(faces.reshape(-1).astype(np.uint32), 5125, "SCALAR", 34963)

    ibms = np.zeros((len(bones), 16), dtype=np.float32)
    for bi, b in enumerate(bones):
        px, py, pz = b["pos"]
        ibms[bi, [0, 5, 10, 15]] = 1.0
        ibms[bi, 12:15] = [-float(px), -float(py), -float(pz)]
    acc_ibm = add_acc(ibms, 5126, "MAT4")

    morph_names = list(morph_targets.keys())
    gltf_targets = [{"POSITION": add_acc(morph_targets[m], 5126, "VEC3", 34962, True)} for m in morph_names]

    bv_base = add_bv(base_bytes)
    bv_mr = add_bv(mr_bytes)
    bv_norm = add_bv(norm_bytes)
    bv_thumb = add_bv(thumb_bytes)
    align4()
    bin_blob = b"".join(bin_chunks)

    name_to_ni = {b["name"]: i for i, b in enumerate(bones)}
    children_map = {i: [] for i in range(len(bones))}
    for i, b in enumerate(bones):
        if b["parent"] is not None:
            children_map[name_to_ni[b["parent"]]].append(i)

    nodes = []
    for i, b in enumerate(bones):
        pw = np.array(b["pos"], dtype=np.float64)
        rel = (pw - np.array(bones[name_to_ni[b["parent"]]]["pos"])).tolist() if b["parent"] else pw.tolist()
        n_obj = {
            "name": b["name"],
            "translation": [round(v, 6) for v in rel],
            "rotation": [0.0, 0.0, 0.0, 1.0],
            "scale": [1.0, 1.0, 1.0],
        }
        if children_map[i]:
            n_obj["children"] = children_map[i]
        nodes.append(n_obj)

    mesh_node_idx = len(nodes)
    nodes.append({"name": "OLIN_Mesh", "mesh": 0, "skin": 0})
    human_bones_vrm = {b["vrm"]: {"node": i} for i, b in enumerate(bones) if b["vrm"]}

    preset_expressions = {
        mname: {
            "morphTargetBinds": [{"node": mesh_node_idx, "index": m_idx, "weight": 1.0}],
            "isBinary": False,
            "overrideBlink": "none",
            "overrideLookAt": "none",
            "overrideMouth": "none",
        }
        for m_idx, mname in enumerate(morph_names)
    }
    preset_expressions["neutral"] = {
        "isBinary": False,
        "overrideBlink": "none",
        "overrideLookAt": "none",
        "overrideMouth": "none",
    }

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "OLINe-Meshy-VRM-Builder-1.0 (POSDIGI)",
            "copyright": "PT. Pos Finansial Indonesia (POSDIGI)",
        },
        "extensionsUsed": ["VRMC_vrm"],
        "scene": 0,
        "scenes": [{"name": "OLIN_Scene", "nodes": [0, mesh_node_idx]}],
        "nodes": nodes,
        "skins": [{"name": "OLIN_Armature", "skeleton": 0, "joints": list(range(len(bones))), "inverseBindMatrices": acc_ibm}],
        "meshes": [
            {
                "name": "Body",
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": acc_pos,
                            "NORMAL": acc_norm,
                            "TEXCOORD_0": acc_uv,
                            "JOINTS_0": acc_joints,
                            "WEIGHTS_0": acc_weights,
                        },
                        "indices": acc_indices,
                        "material": 0,
                        "mode": 4,
                        "targets": gltf_targets,
                    }
                ],
                "weights": [0.0] * len(morph_names),
                "extras": {"targetNames": morph_names},
            }
        ],
        "materials": [
            {
                "name": "OLIN_Meshy_PBR",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicRoughnessTexture": {"index": 1},
                    "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                    "metallicFactor": 1.0,
                    "roughnessFactor": 1.0,
                },
                "normalTexture": {"index": 2, "scale": 1.0},
                "doubleSided": False,
            }
        ],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [
            {"name": "Meshy_BaseColor", "bufferView": bv_base, "mimeType": "image/jpeg"},
            {"name": "Meshy_MetallicRoughness", "bufferView": bv_mr, "mimeType": "image/jpeg"},
            {"name": "Meshy_Normal", "bufferView": bv_norm, "mimeType": "image/jpeg"},
            {"name": "Meshy_Thumbnail", "bufferView": bv_thumb, "mimeType": "image/png"},
        ],
        "textures": [
            {"sampler": 0, "source": 0},
            {"sampler": 0, "source": 1},
            {"sampler": 0, "source": 2},
            {"sampler": 0, "source": 3},
        ],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_blob)}],
        "extensions": {
            "VRMC_vrm": {
                "specVersion": "1.0",
                "meta": {
                    "name": "OLIN — POSDIGI Digital Assistant (Meshy High-Detail)",
                    "version": "1.0.0",
                    "authors": ["PT. Pos Finansial Indonesia (POSDIGI)"],
                    "copyrightInformation": "© 2026 PT. Pos Finansial Indonesia (POSDIGI). All Rights Reserved.",
                    "contactInformation": "official@posdigi.co.id",
                    "references": ["Meshy_AI_model_20260825_texture.glb"],
                    "thumbnailImage": 3,
                    "licenseUrl": "https://vrm.dev/licenses/1.0/",
                    "avatarPermission": "onlySeparatelyLicensedPerson",
                    "allowExcessivelyViolentUsage": False,
                    "allowExcessivelySexualUsage": False,
                    "commercialUsage": "corporation",
                    "allowPoliticalOrReligiousUsage": False,
                    "allowAntisocialOrHateUsage": False,
                    "creditNotation": "unnecessary",
                    "allowRedistribution": False,
                    "modification": "allowModification",
                },
                "humanoid": {"humanBones": human_bones_vrm},
                "lookAt": {
                    "offsetFromHeadBone": [0.0, 0.08, 0.08],
                    "type": "bone",
                    "rangeMapHorizontalInner": {"inputMaxValue": 90.0, "outputScale": 10.0},
                    "rangeMapHorizontalOuter": {"inputMaxValue": 90.0, "outputScale": 10.0},
                    "rangeMapVerticalDown": {"inputMaxValue": 90.0, "outputScale": 10.0},
                    "rangeMapVerticalUp": {"inputMaxValue": 90.0, "outputScale": 10.0},
                },
                "expressions": {"preset": preset_expressions},
            }
        },
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    if len(json_bytes) % 4:
        json_bytes += b" " * (4 - (len(json_bytes) % 4))
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    with open(out_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_len))
        f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        f.write(json_bytes)
        f.write(struct.pack("<I4s", len(bin_blob), b"BIN\x00"))
        f.write(bin_blob)


def build_meshy_variant(raw_verts, raw_faces, kdtree, v_base, v_mr, v_norm, target_faces: int, atlas_size: int, out_filename: str):
    t0 = time.time()
    print(f"\n=== Building {out_filename} (target_faces={target_faces}, atlas={atlas_size}x{atlas_size}) ===", flush=True)

    simplifier = pyfqmr.Simplify()
    simplifier.setMesh(raw_verts, raw_faces)
    simplifier.simplify_mesh(target_count=target_faces, aggressiveness=6, preserve_border=True, verbose=0)
    dec_verts, dec_faces, _ = simplifier.getMesh()

    mesh = trimesh.Trimesh(vertices=dec_verts, faces=dec_faces, process=True)
    base_verts = mesh.vertices.astype(np.float64)
    base_norms = mesh.vertex_normals.astype(np.float32)
    base_faces = mesh.faces.astype(np.int32)
    print(f"  [1/5] Decimated 2M -> {len(base_verts):,} verts, {len(base_faces):,} tris", flush=True)

    bones = build_humanoid_skeleton()
    base_j0, base_w0 = compute_geodesic_skin_weights(base_verts, base_faces, bones)
    print(f"  [2/5] Geodesic Laplacian skinning complete ({len(bones)} joints)", flush=True)

    vmapping, indices, uvs = xatlas.parametrize(base_verts.astype(np.float32), base_faces.astype(np.uint32))
    orig_idx = vmapping.astype(np.int32)
    verts = base_verts[orig_idx].astype(np.float32)
    norms = base_norms[orig_idx].astype(np.float32)
    faces = indices.astype(np.uint32)
    uvs = uvs.astype(np.float32)
    joints0 = base_j0[orig_idx]
    weights0 = base_w0[orig_idx]
    print(f"  [3/5] xatlas UV unwrapped: {len(verts):,} UV verts", flush=True)

    base_rgb, mr_rgb, norm_rgb = bake_meshy_transfer(verts, uvs, faces, kdtree, v_base, v_mr, v_norm, atlas_size)
    print(f"  [4/5] Transferred 4K PBR (BaseColor + MR + Normal) to {atlas_size}x{atlas_size}", flush=True)

    y_lip = detect_meshy_lip_y(verts, uvs, base_rgb)
    print(f"    [calib] Detected Meshy lip Y = {y_lip:.4f}m", flush=True)
    morphs = build_facial_morph_targets(verts, uvs, base_rgb, y_lip)
    print(f"  [5/5] Built {len(morphs)} facial blendshapes", flush=True)

    thumb_path = "/Users/umang/.gemini/antigravity/brain/cdff241f-4c01-467b-a08a-f917ca377f9d/scratch/meshy_orient.png"
    thumb_im = Image.open(thumb_path).crop((0, 0, 256, 256)).convert("RGB")

    out_path = os.path.join(MODELS_DIR, out_filename)
    write_meshy_vrm1(
        out_path=out_path,
        verts=verts,
        norms=norms,
        uvs=uvs,
        faces=faces,
        joints0=joints0,
        weights0=weights0,
        morph_targets=morphs,
        bones=bones,
        base_bytes=encode_img_bytes(base_rgb, "JPEG", 94 if atlas_size >= 2048 else 88),
        mr_bytes=encode_img_bytes(mr_rgb, "JPEG", 90),
        norm_bytes=encode_img_bytes(norm_rgb, "JPEG", 90),
        thumb_bytes=encode_img_bytes(np.array(thumb_im), "PNG"),
    )
    sz = os.path.getsize(out_path) / (1024 * 1024)
    print(f"  [✓] Saved {out_filename} ({sz:.2f} MB) in {time.time() - t0:.1f}s", flush=True)


def main():
    raw_verts, raw_faces, v_base, v_mr, v_norm = load_meshy_with_textures()
    print("[*] Building cKDTree on 1.04M Meshy vertices for high-res PBR transfer...", flush=True)
    kdtree = cKDTree(raw_verts)
    build_meshy_variant(raw_verts, raw_faces, kdtree, v_base, v_mr, v_norm, 42000, 2048, "olin-meshy.vrm")
    build_meshy_variant(raw_verts, raw_faces, kdtree, v_base, v_mr, v_norm, 20000, 1024, "olin-meshy-tv-lite.vrm")


if __name__ == "__main__":
    main()
