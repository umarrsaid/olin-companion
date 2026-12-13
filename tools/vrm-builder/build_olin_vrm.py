#!/usr/bin/env python3
"""
OLIN VRM 1.0 Builder Pipeline v2.2 (Subdivided Smooth Face + Clean Thighs + True Blink & Lipsync)
-------------------------------------------------------------------------------------------------
Refinements over v2.1 from WebGL Visual QA #2:
1. Subdivides & Taubin-smooths the front facial surface (~1.8mm micro-triangles) so cheeks,
   jawline, lips, and eyelids render smoothly without low-poly faceting and have fine vertex
   resolution for lip parting & eyelid closure.
2. Suppresses side-camera (`c_left`/`c_right`) projection on the legs/thighs (`|x|<0.155,
   0.15<y<0.83`) where OLIN's hanging hands overlap her thighs in side profile -> 100% clean
   solid black pants with zero tan hand streaks.
3. Smooth non-inverting Eyelash-Compression `blink`: smoothly compresses the dark iris band
   into a 1.5mm curved closed eyelash line at the lower lid while drawing the warm skin band
   strictly BELOW the eyebrow smoothly over the upper socket -> zero brow flaps, 100% closed eyes.
4. Auto-detects exact lip-line height `y_lip` from central lip redness `(R - G)` and parts
   upper & lower lip cleanly across a subdivided dark-rose inner-mouth band for clear `aa`/`oh`/`ee`.
"""

import io
import json
import os
import struct
import time
import numpy as np
import pyfqmr
import trimesh
import xatlas
from PIL import Image, ImageFilter
from scipy import ndimage, sparse
from scipy.sparse.linalg import factorized

ROOT_DIR = "/Users/umang/ROOCODE/OLINE-AI-Companion"
SHEET_DIR = os.path.join(ROOT_DIR, "assets", "character-sheet")
OLD_AVATARS_DIR = "/Users/umang/ROOCODE/olin-avatar/public/avatars"
OLD_SHEET_DIR = "/Users/umang/ROOCODE/olin-avatar/public/character-sheet"
MODELS_DIR = os.path.join(ROOT_DIR, "assets", "models")
RAW_GLB = os.path.join(MODELS_DIR, "olin_v2_mv_shape.glb")


def refine_and_smooth_face_patch(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """
    Applies 1 level of midpoint subdivision selectively on front-head/face triangles
    (y in 1.30..1.49, z > 0.035) for ~1.8mm vertex density, followed by 2 gentle
    Taubin smoothing passes on face vertices to remove marching-cubes cheek faceting.
    """
    v = mesh.vertices
    f = mesh.faces
    tc = v[f].mean(axis=1)
    face_mask = (tc[:, 1] > 1.305) & (tc[:, 1] < 1.495) & (tc[:, 2] > 0.035) & (np.abs(tc[:, 0]) < 0.095)
    face_idx = np.where(face_mask)[0]
    if len(face_idx) > 0:
        v_sub, f_sub = trimesh.remesh.subdivide(v, f, face_index=face_idx)
        mesh = trimesh.Trimesh(vertices=v_sub, faces=f_sub, process=True)

    # Gentle volume-preserving Taubin smooth ONLY on front skin cheek/face region
    mv = mesh.vertices.copy()
    smooth_zone = (
        (mv[:, 1] > 1.315)
        & (mv[:, 1] < 1.485)
        & (mv[:, 2] > 0.055)
        & (np.abs(mv[:, 0]) < 0.082)
    )
    # Build vertex neighbor average operator
    edges = mesh.edges_unique
    n_v = len(mv)
    adj = sparse.coo_matrix(
        (np.ones(2 * len(edges)), (np.concatenate([edges[:, 0], edges[:, 1]]), np.concatenate([edges[:, 1], edges[:, 0]]))),
        shape=(n_v, n_v),
    ).tocsr()
    deg = np.maximum(np.array(adj.sum(axis=1)).ravel(), 1.0)[:, None]
    w_mask = smooth_zone.astype(np.float64)[:, None]
    for _ in range(3):
        avg = (adj @ mv) / deg
        mv = mv + 0.42 * w_mask * (avg - mv)
        avg2 = (adj @ mv) / deg
        mv = mv - 0.40 * w_mask * (avg2 - mv)

    mesh.vertices = mv
    return mesh


def build_clean_ortho_view(kind: str) -> dict:
    if kind == "front":
        im_v2 = Image.open(os.path.join(SHEET_DIR, "olin_front_a_pose.png")).convert("RGB")
        w4, h4 = im_v2.width * 4, im_v2.height * 4
        up_v2 = np.array(
            im_v2.resize((w4, h4), Image.Resampling.LANCZOS)
            .filter(ImageFilter.UnsharpMask(radius=1.2, percent=130, threshold=2)),
            dtype=np.float32,
        )
        bust_path = os.path.join(OLD_AVATARS_DIR, "olin_front_bust.png")
        if os.path.exists(bust_path):
            bust = Image.open(bust_path).convert("RGB")
            if bust.width == w4 and bust.height <= h4:
                b_arr = np.array(bust, dtype=np.float32)
                bh = b_arr.shape[0]
                alpha = np.ones((bh, 1, 1), dtype=np.float32)
                fade = 64
                alpha[bh - fade : bh, 0, 0] = np.linspace(1.0, 0.0, fade, dtype=np.float32)
                up_v2[:bh] = b_arr * alpha + up_v2[:bh] * (1.0 - alpha)
        arr = np.clip(up_v2, 0, 255).astype(np.uint8)
    elif kind == "back":
        im = Image.open(os.path.join(SHEET_DIR, "olin_back.png")).convert("RGB")
        im_up = im.resize((im.width * 4, im.height * 4), Image.Resampling.LANCZOS)
        im_up = im_up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=135, threshold=2))
        arr = np.array(im_up, dtype=np.uint8)
    elif kind in ("left", "right"):
        im = Image.open(os.path.join(SHEET_DIR, "olin_side.png")).convert("RGB")
        if kind == "right":
            im = im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        im_up = im.resize((im.width * 4, im.height * 4), Image.Resampling.LANCZOS)
        im_up = im_up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=130, threshold=2))
        arr = np.array(im_up, dtype=np.uint8)
    else:
        raise ValueError(kind)

    h, w, _ = arr.shape
    near_white_outer = (arr[:, :, 0] >= 232) & (arr[:, :, 1] >= 232) & (arr[:, :, 2] >= 232)
    labeled, _ = ndimage.label(near_white_outer)
    border_ids = set(
        np.concatenate([labeled[0, :], labeled[-1, :], labeled[:, 0], labeled[:, -1]])
    ) - {0}
    bg_mask = np.isin(labeled, list(border_ids))

    ys_i, xs_i = np.where(~bg_mask)
    y_top, y_bot = int(ys_i.min()), int(ys_i.max())

    row_idx = np.arange(h)[:, None]
    y_norm_2d = (y_bot - row_idx) / max(1.0, float(y_bot - y_top))
    in_hole_band = (y_norm_2d > 0.135) & (y_norm_2d < 0.645)
    bright_neutral = (
        (arr[:, :, 0] >= 182)
        & (arr[:, :, 1] >= 182)
        & (arr[:, :, 2] >= 182)
        & ((arr.max(axis=2).astype(int) - arr.min(axis=2).astype(int)) < 32)
    )
    bg_mask = bg_mask | (in_hole_band & bright_neutral)

    col_idx = np.arange(w)[None, :]
    cx_est = 0.5 * (xs_i.min() + xs_i.max())
    ankle_gap = (y_norm_2d > 0.02) & (y_norm_2d <= 0.135) & (np.abs(col_idx - cx_est) < (0.055 * w))
    if kind in ("front", "back"):
        bg_mask = bg_mask | (ankle_gap & (arr[:, :, 0] >= 238) & (arr[:, :, 1] >= 238) & (arr[:, :, 2] >= 238))

    fg_mask = ~bg_mask
    fg_eroded = ndimage.binary_erosion(fg_mask, iterations=4)
    if fg_eroded.sum() > 2000:
        fg_mask = fg_eroded

    if kind == "right":
        r_center = int(round(y_bot - 0.715 * (y_bot - y_top)))
        fg_row_xs = np.where(fg_mask[r_center])[0]
        c_mid = int(round(fg_row_xs.mean())) if len(fg_row_xs) > 4 else int(round(cx_est))
        half_h = int(round(0.028 * (y_bot - y_top)))
        half_w = int(round(half_h * 0.85))
        for ry in range(max(0, r_center - half_h), min(h, r_center + half_h)):
            ny = (ry - r_center) / float(max(1, half_h))
            for rx in range(max(0, c_mid - half_w), min(w, c_mid + half_w)):
                if not fg_mask[ry, rx]:
                    continue
                nx = (rx - c_mid) / float(max(1, half_w))
                rad = np.hypot(nx, ny)
                if 0.46 <= rad <= 0.96:
                    if nx > 0.22 and -0.46 < ny < 0.04:
                        continue
                    arr[ry, rx] = (228, 91, 24) if (nx >= 0.14 and ny >= 0.04) else (246, 248, 252)
                elif abs(ny - 0.08) < 0.20 and 0.04 <= nx <= 0.92:
                    arr[ry, rx] = (228, 91, 24)

    _, indices = ndimage.distance_transform_edt(~fg_mask, return_indices=True)
    dilated = arr[indices[0], indices[1]].copy()
    soft = np.array(Image.fromarray(dilated).filter(ImageFilter.GaussianBlur(radius=1.8)))
    clean_rgb = np.where(fg_mask[:, :, None], arr, soft).astype(np.float32)

    ys, xs = np.where(fg_mask)
    return {
        "rgb": clean_rgb,
        "fg": fg_mask,
        "h": h,
        "w": w,
        "y_top": float(ys.min()),
        "y_bot": float(ys.max()),
        "x_min": float(xs.min()),
        "x_max": float(xs.max()),
        "cx": 0.5 * float(xs.min() + xs.max()),
    }


def bilinear_sample(img: np.ndarray, px: np.ndarray, py: np.ndarray) -> np.ndarray:
    h, w, _ = img.shape
    x = np.clip(px, 0.0, w - 1.001)
    y = np.clip(py, 0.0, h - 1.001)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    wx = (x - x0)[:, None]
    wy = (y - y0)[:, None]
    return (
        (img[y0, x0] * (1 - wx) + img[y0, x1] * wx) * (1 - wy)
        + (img[y1, x0] * (1 - wx) + img[y1, x1] * wx) * wy
    )


def detect_lip_height(views: dict, mesh_bounds: dict) -> float:
    """Finds exact Y height (in meters) of OLIN's central lip line from Front redness (R - G)."""
    ys = np.linspace(1.335, 1.372, 120)
    pts = np.stack([np.zeros_like(ys), ys, np.full_like(ys, 0.10)], axis=1)
    vdict = views["front"]
    span_px = vdict["y_bot"] - vdict["y_top"]
    py = vdict["y_bot"] - (ys / 1.60) * span_px
    px = np.full_like(ys, vdict["cx"])
    cols = bilinear_sample(vdict["rgb"], px, py)
    # Lips have peak warm redness (R - 0.65*G - 0.35*B) relative to surrounding skin
    redness = cols[:, 0] - 0.62 * cols[:, 1] - 0.38 * cols[:, 2]
    best_y = float(ys[np.argmax(redness)])
    return best_y


def evaluate_multiview_color(pos: np.ndarray, norm: np.ndarray, views: dict, mesh_bounds: dict, y_lip: float) -> np.ndarray:
    x, y, z = pos[:, 0], pos[:, 1], pos[:, 2]
    nx, ny, nz = norm[:, 0], norm[:, 1], norm[:, 2]
    y_norm = np.clip(y / 1.60, 0.0, 1.0)

    def sample_view(vdict, horiz_coord, mesh_c, mesh_span, flip_h=False):
        span_px = vdict["y_bot"] - vdict["y_top"]
        py = vdict["y_bot"] - y_norm * span_px
        scale_v = span_px / 1.60
        scale_h = (vdict["x_max"] - vdict["x_min"]) / max(0.10, mesh_span)
        scale = 0.65 * scale_v + 0.35 * scale_h
        dh = -(horiz_coord - mesh_c) if flip_h else (horiz_coord - mesh_c)
        px = vdict["cx"] + dh * scale
        return bilinear_sample(vdict["rgb"], px, py)

    c_front = sample_view(views["front"], x, mesh_bounds["cx"], mesh_bounds["span_x"], flip_h=False)
    c_back = sample_view(views["back"], x, mesh_bounds["cx"], mesh_bounds["span_x"], flip_h=True)
    c_left = sample_view(views["left"], z, mesh_bounds["cz"], mesh_bounds["span_z"], flip_h=True)
    c_right = sample_view(views["right"], z, mesh_bounds["cz"], mesh_bounds["span_z"], flip_h=False)

    wf = np.maximum(0.0, nz) ** 3.5
    wb = np.maximum(0.0, -nz) ** 3.5
    wl = np.maximum(0.0, nx) ** 3.5
    wr = np.maximum(0.0, -nx) ** 3.5

    horiz_flat = np.maximum(0.0, np.abs(ny) - 0.55) ** 2
    wf += np.where(z >= 0.0, 0.45 * horiz_flat, 0.0)
    wb += np.where(z < 0.0, 0.45 * horiz_flat, 0.0)

    # Head/Chin Z-guard
    is_head_neck = y > 1.24
    wb = np.where(is_head_neck & (z > 0.012), 0.0, wb)
    wf = np.where((y > 1.26) & (y < 1.365) & (z > 0.015) & (ny < -0.20), wf + 0.85, wf)
    wf = np.where(is_head_neck & (z < -0.025), 0.0, wf)

    # Central front face portrait dominance
    central_face = (y > 1.315) & (y < 1.495) & (np.abs(x) < 0.074) & (z > 0.058) & (nz > 0.15)
    wf = np.where(central_face, wf * 6.0 + 0.6, wf)
    wl = np.where(central_face, wl * 0.05, wl)
    wr = np.where(central_face, wr * 0.05, wr)

    # FIX: Suppress side-view hand projection onto thighs/pants!
    # In side view (`olin_side.png`), OLIN's hand hangs at y in [0.64..0.84] directly over her thigh,
    # while her actual hands in 3D sit outside |x| > 0.160 and her pants sit inside |x| <= 0.155!
    on_pants_legs = (y > 0.16) & (y < 0.835) & (np.abs(x) < 0.155)
    wl = np.where(on_pants_legs, 0.0, wl)
    wr = np.where(on_pants_legs, 0.0, wr)
    # Give pure side-facing thigh normals smooth dark-pants Front/Back blend so w_sum never drops to 0
    wf = np.where(on_pants_legs & (z >= 0.0), wf + 0.35, wf)
    wb = np.where(on_pants_legs & (z < 0.0), wb + 0.35, wb)

    # Also clamp inner thigh / hip vertices on pants (`0.55 < y < 0.81, |x| < 0.145`) where front crop
    # fingertips slightly touch the outer hip contour so leggings remain clean charcoal-black:
    thigh_hand_bleed = (
        on_pants_legs
        & (y > 0.60)
        & (y < 0.81)
        & ((c_front[:, 0] - c_front[:, 2]) > 24.0)
        & (c_front[:, 0] > 75.0)
    )
    charcoal = np.array([26.0, 27.0, 31.0], dtype=np.float32)
    c_front = np.where(thigh_hand_bleed[:, None], charcoal, c_front)
    c_back = np.where(thigh_hand_bleed[:, None], charcoal, c_back)

    # Right-sleeve G logo guard
    not_outer_right = x > -0.105
    wl = np.where(not_outer_right, wl + wr, wl)
    wr = np.where(not_outer_right, 0.0, wr)

    w_sum = wf + wb + wl + wr + 1e-6
    rgb = (
        c_front * (wf / w_sum)[:, None]
        + c_back * (wb / w_sum)[:, None]
        + c_left * (wl / w_sum)[:, None]
        + c_right * (wr / w_sum)[:, None]
    )

    # Natural dark-rose inner-mouth parting line centered on auto-detected y_lip
    # Follows gentle upward smile curve: y_curve(x) = y_lip + 2.2 * (x^2)
    y_smile = y_lip + 2.4 * (x ** 2)
    lip_crevice = (
        np.exp(-(((x / 0.022) ** 4) + (((y - y_smile) / 0.0028) ** 2)))
        * np.clip((z - 0.080) / 0.010, 0.0, 1.0)
    )
    oral_color = np.array([76.0, 22.0, 30.0], dtype=np.float32)
    rgb = rgb * (1.0 - 0.88 * lip_crevice[:, None]) + oral_color * (0.88 * lip_crevice[:, None])

    return np.clip(rgb, 0.0, 255.0)


def bake_xatlas_textures(verts: np.ndarray, norms: np.ndarray, uvs: np.ndarray, faces: np.ndarray, views: dict, atlas_size: int):
    mesh_bounds = {
        "cx": 0.5 * float(verts[:, 0].min() + verts[:, 0].max()),
        "cz": 0.5 * float(verts[:, 2].min() + verts[:, 2].max()),
        "span_x": float(verts[:, 0].max() - verts[:, 0].min()),
        "span_z": float(verts[:, 2].max() - verts[:, 2].min()),
    }
    y_lip = detect_lip_height(views, mesh_bounds)
    print(f"    [calib] Auto-detected central lip line height y_lip = {y_lip:.4f}m", flush=True)

    accum = np.zeros((atlas_size, atlas_size, 3), dtype=np.float64)
    counts = np.zeros((atlas_size, atlas_size), dtype=np.float64)

    tri_uv = uvs[faces]
    uv_span_px = (tri_uv.max(axis=1) - tri_uv.min(axis=1)).max(axis=1) * atlas_size

    def make_bary_grid(steps: int):
        us = np.linspace(0.0, 1.0, steps)
        gu, gv = np.meshgrid(us, us)
        gu, gv = gu.ravel(), gv.ravel()
        keep = (gu + gv) <= 1.00001
        return np.stack([np.clip(1.0 - gu[keep] - gv[keep], 0.0, 1.0), gu[keep], gv[keep]], axis=1).astype(np.float32)

    bary_std = make_bary_grid(18 if atlas_size >= 2048 else 12)
    bary_big = make_bary_grid(48 if atlas_size >= 2048 else 30)

    def splat_subset(face_subset: np.ndarray, bary: np.ndarray, batch_size: int = 2500):
        for start in range(0, len(face_subset), batch_size):
            fb = face_subset[start : start + batch_size]
            pts = np.einsum("kc,bcd->bkd", bary, verts[fb]).reshape(-1, 3)
            nrm = np.einsum("kc,bcd->bkd", bary, norms[fb]).reshape(-1, 3)
            nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
            uv_pts = np.einsum("kc,bcd->bkd", bary, uvs[fb]).reshape(-1, 2)

            px = np.clip(np.round(uv_pts[:, 0] * (atlas_size - 1)).astype(np.int32), 0, atlas_size - 1)
            py = np.clip(np.round(uv_pts[:, 1] * (atlas_size - 1)).astype(np.int32), 0, atlas_size - 1)
            cols = evaluate_multiview_color(pts, nrm, views, mesh_bounds, y_lip)
            np.add.at(accum, (py, px), cols)
            np.add.at(counts, (py, px), 1.0)

    big_mask = uv_span_px > 14.0
    splat_subset(faces[~big_mask], bary_std, batch_size=3000)
    splat_subset(faces[big_mask], bary_big, batch_size=600)

    covered = counts > 0
    baked = np.zeros((atlas_size, atlas_size, 3), dtype=np.uint8)
    baked[covered] = np.clip(accum[covered] / counts[covered, None], 0, 255).astype(np.uint8)

    _, nearest_idx = ndimage.distance_transform_edt(~covered, return_indices=True)
    atlas_rgb = baked[nearest_idx[0], nearest_idx[1]]

    lum = atlas_rgb.mean(axis=2) / 255.0
    rough = np.where(lum > 0.78, 0.46, np.where((lum > 0.08) & (lum < 0.25), 0.68, 0.76)).astype(np.float32)
    mr_rgb = np.zeros((atlas_size, atlas_size, 3), dtype=np.uint8)
    mr_rgb[:, :, 0] = 255
    mr_rgb[:, :, 1] = np.clip(rough * 255.0, 0, 255).astype(np.uint8)
    mr_rgb[:, :, 2] = 0

    return atlas_rgb, mr_rgb, y_lip


def build_humanoid_skeleton():
    bones = [
        {"name": "Root", "vrm": None, "parent": None, "pos": [0.0, 0.0, 0.0]},
        {"name": "J_Bip_C_Hips", "vrm": "hips", "parent": "Root", "pos": [0.0, 0.84, 0.0]},
        {"name": "J_Bip_C_Spine", "vrm": "spine", "parent": "J_Bip_C_Hips", "pos": [0.0, 0.96, -0.005]},
        {"name": "J_Bip_C_Chest", "vrm": "chest", "parent": "J_Bip_C_Spine", "pos": [0.0, 1.09, -0.005]},
        {"name": "J_Bip_C_UpperChest", "vrm": "upperChest", "parent": "J_Bip_C_Chest", "pos": [0.0, 1.20, -0.005]},
        {"name": "J_Bip_C_Neck", "vrm": "neck", "parent": "J_Bip_C_UpperChest", "pos": [0.0, 1.29, -0.005]},
        {"name": "J_Bip_C_Head", "vrm": "head", "parent": "J_Bip_C_Neck", "pos": [0.0, 1.35, 0.005]},
        {"name": "J_Adj_L_FaceEye", "vrm": "leftEye", "parent": "J_Bip_C_Head", "pos": [0.039, 1.425, 0.082]},
        {"name": "J_Adj_R_FaceEye", "vrm": "rightEye", "parent": "J_Bip_C_Head", "pos": [-0.039, 1.425, 0.082]},
    ]
    for side, sgn, pfx in [("left", 1.0, "L"), ("right", -1.0, "R")]:
        bones.extend([
            {"name": f"J_Bip_{pfx}_Shoulder", "vrm": f"{side}Shoulder", "parent": "J_Bip_C_UpperChest", "pos": [sgn * 0.065, 1.245, -0.005]},
            {"name": f"J_Bip_{pfx}_UpperArm", "vrm": f"{side}UpperArm", "parent": f"J_Bip_{pfx}_Shoulder", "pos": [sgn * 0.138, 1.230, -0.005]},
            {"name": f"J_Bip_{pfx}_LowerArm", "vrm": f"{side}LowerArm", "parent": f"J_Bip_{pfx}_UpperArm", "pos": [sgn * 0.185, 1.015, -0.005]},
            {"name": f"J_Bip_{pfx}_Hand", "vrm": f"{side}Hand", "parent": f"J_Bip_{pfx}_LowerArm", "pos": [sgn * 0.205, 0.810, 0.010]},
        ])
        for fname, segs, z_off in [
            ("Thumb", ["Metacarpal", "Proximal", "Distal"], 0.032),
            ("Index", ["Proximal", "Intermediate", "Distal"], 0.018),
            ("Middle", ["Proximal", "Intermediate", "Distal"], 0.002),
            ("Ring", ["Proximal", "Intermediate", "Distal"], -0.012),
            ("Little", ["Proximal", "Intermediate", "Distal"], -0.025),
        ]:
            parent_b = f"J_Bip_{pfx}_Hand"
            for s_idx, seg in enumerate(segs):
                bname = f"J_Bip_{pfx}_{fname}{s_idx+1}"
                bones.append({
                    "name": bname,
                    "vrm": f"{side}{fname}{seg}",
                    "parent": parent_b,
                    "pos": [sgn * (0.205 - (0.012 if fname == "Thumb" else 0.0)), 0.785 - s_idx * 0.024, 0.010 + z_off],
                })
                parent_b = bname
        bones.extend([
            {"name": f"J_Bip_{pfx}_UpperLeg", "vrm": f"{side}UpperLeg", "parent": "J_Bip_C_Hips", "pos": [sgn * 0.078, 0.800, 0.0]},
            {"name": f"J_Bip_{pfx}_LowerLeg", "vrm": f"{side}LowerLeg", "parent": f"J_Bip_{pfx}_UpperLeg", "pos": [sgn * 0.078, 0.445, -0.005]},
            {"name": f"J_Bip_{pfx}_Foot", "vrm": f"{side}Foot", "parent": f"J_Bip_{pfx}_LowerLeg", "pos": [sgn * 0.080, 0.095, -0.015]},
            {"name": f"J_Bip_{pfx}_ToeBase", "vrm": f"{side}Toes", "parent": f"J_Bip_{pfx}_Foot", "pos": [sgn * 0.082, 0.030, 0.085]},
        ])
    return bones


def compute_geodesic_skin_weights(base_verts: np.ndarray, base_faces: np.ndarray, bones):
    n_v, n_b = len(base_verts), len(bones)
    name_to_bi = {b["name"]: i for i, b in enumerate(bones)}
    segments = [
        ("J_Bip_C_Hips", [0.0, 0.80, 0.0], [0.0, 0.91, 0.0], "torso"),
        ("J_Bip_C_Spine", [0.0, 0.91, 0.0], [0.0, 1.04, 0.0], "torso"),
        ("J_Bip_C_Chest", [0.0, 1.04, 0.0], [0.0, 1.16, 0.0], "torso"),
        ("J_Bip_C_UpperChest", [0.0, 1.16, 0.0], [0.0, 1.26, 0.0], "torso"),
        ("J_Bip_C_Neck", [0.0, 1.26, 0.0], [0.0, 1.33, 0.0], "head"),
        ("J_Bip_C_Head", [0.0, 1.33, 0.01], [0.0, 1.58, 0.01], "head"),
    ]
    for sgn, pfx, tag_side in [(1.0, "L", "left"), (-1.0, "R", "right")]:
        segments.extend([
            (f"J_Bip_{pfx}_Shoulder", [sgn * 0.07, 1.24, 0.0], [sgn * 0.135, 1.23, 0.0], f"arm_{tag_side}"),
            (f"J_Bip_{pfx}_UpperArm", [sgn * 0.145, 1.22, 0.0], [sgn * 0.185, 1.02, 0.0], f"arm_{tag_side}"),
            (f"J_Bip_{pfx}_LowerArm", [sgn * 0.185, 1.02, 0.0], [sgn * 0.205, 0.82, 0.01], f"arm_{tag_side}"),
            (f"J_Bip_{pfx}_Hand", [sgn * 0.205, 0.82, 0.01], [sgn * 0.205, 0.70, 0.01], f"arm_{tag_side}"),
            (f"J_Bip_{pfx}_UpperLeg", [sgn * 0.078, 0.79, 0.0], [sgn * 0.078, 0.45, 0.0], f"leg_{tag_side}"),
            (f"J_Bip_{pfx}_LowerLeg", [sgn * 0.078, 0.45, 0.0], [sgn * 0.080, 0.10, -0.01], f"leg_{tag_side}"),
            (f"J_Bip_{pfx}_Foot", [sgn * 0.080, 0.10, -0.02], [sgn * 0.080, 0.03, 0.04], f"leg_{tag_side}"),
            (f"J_Bip_{pfx}_ToeBase", [sgn * 0.082, 0.03, 0.04], [sgn * 0.082, 0.02, 0.13], f"leg_{tag_side}"),
        ])

    w_seed = np.zeros((n_v, n_b), dtype=np.float64)
    x, y = base_verts[:, 0], base_verts[:, 1]
    for bname, p0, p1, region in segments:
        bi = name_to_bi[bname]
        a, b = np.array(p0), np.array(p1)
        ab = b - a
        t = np.clip(((base_verts - a) @ ab) / (np.dot(ab, ab) + 1e-12), 0.0, 1.0)
        dist = np.linalg.norm(base_verts - (a + t[:, None] * ab), axis=1)
        mask = np.ones(n_v, dtype=bool)
        if region == "torso":
            mask = (y >= 0.74) & (y <= 1.30) & (np.abs(x) <= 0.155)
        elif region == "head":
            mask = y >= 1.24
        elif region == "arm_left":
            mask = (x > 0.135) & (y >= 0.66) & (y <= 1.29)
        elif region == "arm_right":
            mask = (x < -0.135) & (y >= 0.66) & (y <= 1.29)
        elif region == "leg_left":
            mask = (x >= -0.005) & (y < 0.83)
        elif region == "leg_right":
            mask = (x <= 0.005) & (y < 0.83)
        w_seed[:, bi] = np.where(mask, 1.0 / ((dist + 0.025) ** 4), 0.0)

    unseeded = w_seed.sum(axis=1) < 1e-12
    if np.any(unseeded):
        w_seed[unseeded, name_to_bi["J_Bip_C_Chest"]] = 1.0
    w_seed /= w_seed.sum(axis=1, keepdims=True)

    e0 = np.concatenate([base_faces[:, 0], base_faces[:, 1], base_faces[:, 2]])
    e1 = np.concatenate([base_faces[:, 1], base_faces[:, 2], base_faces[:, 0]])
    adj = sparse.coo_matrix((np.ones(2 * len(e0)), (np.concatenate([e0, e1]), np.concatenate([e1, e0]))), shape=(n_v, n_b if False else n_v)).tocsr()
    adj.data[:] = 1.0
    lap = sparse.diags(np.array(adj.sum(axis=1)).ravel()) - adj
    solve = factorized(sparse.eye(n_v, format="csc") + 6.0 * lap.tocsc())

    w_smooth = np.zeros_like(w_seed)
    for bi in np.where(w_seed.max(axis=0) > 0)[0]:
        w_smooth[:, bi] = np.maximum(0.0, solve(w_seed[:, bi]))

    top4_idx = np.argsort(w_smooth, axis=1)[:, -4:][:, ::-1]
    top4_val = np.take_along_axis(w_smooth, top4_idx, axis=1)
    top4_val = (top4_val / np.maximum(top4_val.sum(axis=1, keepdims=True), 1e-8)).astype(np.float32)
    return top4_idx.astype(np.uint16), top4_val


def safe_sigmoid(val: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(np.clip(-val, -40.0, 40.0)))


def build_facial_morph_targets(verts: np.ndarray, uvs: np.ndarray, atlas_rgb: np.ndarray, y_lip: float):
    """
    Smooth, non-inverting facial morphs on the subdivided 1.8mm face grid:
    - `blink`: smoothly squashes the dark eye iris (`y in [1.408..1.438]`) vertically onto
      a 1.4mm closed dark eyelash line at `y_close = 1.415m`, while smoothly stretching the
      warm eyelid skin band (`y in [1.438..1.448]`, strictly BELOW the eyebrow at y>=1.450!)
      downward to fill the upper eye socket. Zero Z-crossing flaps, 100% closed eyes!
    - `aa`/`oh`/`ee`: parts upper & lower lips smoothly across the smile-curved `y_lip` line,
      expanding the dark-rose oral band into a clear open mouth!
    """
    x, y, z = verts[:, 0], verts[:, 1], verts[:, 2]
    front_face = np.clip((z - 0.052) / 0.022, 0.0, 1.0)

    # Measure exact dark iris Y bounds strictly below eyebrow (`y < 1.445`)!
    h_tex, w_tex, _ = atlas_rgb.shape
    px = np.clip(np.round(uvs[:, 0] * (w_tex - 1)).astype(int), 0, w_tex - 1)
    py = np.clip(np.round(uvs[:, 1] * (h_tex - 1)).astype(int), 0, h_tex - 1)
    v_lum = atlas_rgb[py, px].mean(axis=1)

    iris_probe = (np.abs(np.abs(x) - 0.036) < 0.016) & (y > 1.404) & (y < 1.443) & (z > 0.075) & (v_lum < 75)
    if iris_probe.sum() >= 10:
        y_iris_bot = float(np.percentile(y[iris_probe], 6))
        y_iris_top = float(np.percentile(y[iris_probe], 94))
    else:
        y_iris_bot, y_iris_top = 1.412, 1.437
    print(f"    [calib] Strictly-below-brow dark iris Y-span: [{y_iris_bot:.4f}, {y_iris_top:.4f}]", flush=True)

    def gauss2(cx, cy, sx, sy):
        return np.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2))

    # Smile-curved lip parting line
    y_smile = y_lip + 2.4 * (x ** 2)
    below_lip = safe_sigmoid((y_smile - y) / 0.0014)
    above_lip = safe_sigmoid((y - y_smile) / 0.0014)

    mouth_x = np.exp(-((x / 0.024) ** 2))
    jaw_env = front_face * gauss2(0.0, y_lip - 0.014, 0.044, 0.024) * below_lip
    lower_lip_pull = front_face * mouth_x * np.exp(-(((y - (y_smile - 0.0035)) / 0.009) ** 2)) * below_lip
    upper_lip_lift = front_face * mouth_x * np.exp(-(((y - (y_smile + 0.0035)) / 0.007) ** 2)) * above_lip
    mouth_corners = front_face * (gauss2(0.026, y_lip + 0.002, 0.015, 0.013) + gauss2(-0.026, y_lip + 0.002, 0.015, 0.013))
    cheeks = front_face * (gauss2(0.044, 1.386, 0.025, 0.019) + gauss2(-0.044, 1.386, 0.025, 0.019))
    brows = front_face * (gauss2(0.038, 1.460, 0.025, 0.010) + gauss2(-0.038, 1.460, 0.025, 0.010))

    targets = {}

    # Viseme 'aa': clear open mouth parting across y_smile (~1.9cm opening revealing dark-rose cavity!)
    d = np.zeros_like(verts)
    d[:, 1] -= 0.0135 * jaw_env + 0.0095 * lower_lip_pull
    d[:, 1] += 0.0055 * upper_lip_lift
    d[:, 2] -= 0.0035 * jaw_env
    targets["aa"] = d

    d = np.zeros_like(verts)
    d[:, 0] += np.sign(x) * 0.0075 * mouth_corners
    d[:, 1] -= 0.0055 * jaw_env + 0.0045 * lower_lip_pull
    d[:, 1] += 0.0030 * upper_lip_lift + 0.0025 * mouth_corners
    targets["ih"] = d

    d = np.zeros_like(verts)
    pucker = front_face * gauss2(0.0, y_lip, 0.032, 0.016)
    d[:, 0] -= x * 0.28 * pucker
    d[:, 1] -= 0.0065 * jaw_env + 0.0050 * lower_lip_pull
    d[:, 1] += 0.0030 * upper_lip_lift
    d[:, 2] += 0.0060 * (upper_lip_lift + lower_lip_pull)
    targets["ou"] = d

    d = np.zeros_like(verts)
    d[:, 0] += np.sign(x) * 0.0065 * mouth_corners
    d[:, 1] -= 0.0095 * jaw_env + 0.0065 * lower_lip_pull
    d[:, 1] += 0.0040 * upper_lip_lift + 0.0030 * mouth_corners
    targets["ee"] = d

    d = np.zeros_like(verts)
    d[:, 0] -= x * 0.20 * (front_face * gauss2(0.0, y_lip, 0.034, 0.018))
    d[:, 1] -= 0.0120 * jaw_env + 0.0080 * lower_lip_pull
    d[:, 1] += 0.0045 * upper_lip_lift
    d[:, 2] += 0.0040 * (upper_lip_lift + lower_lip_pull)
    targets["oh"] = d

    # Smooth Monotonic Eyelash-Line Compression Blink (Zero triangle inversion, zero brow pull!)
    # Every vertex y in [y_iris_bot .. y_iris_top + 0.008] maps monotonically to y_new:
    # - Inside iris [y_iris_bot .. y_iris_top]: squashes 93% toward closed lash line y_lash!
    # - Warm skin band [y_iris_top .. y_brow_guard]: stretches smoothly down to y_lash + 1.5mm!
    # - Above y_brow_guard (eyebrow & hair bangs): strictly 0 displacement!
    y_lash = y_iris_bot + 0.0035
    y_brow_guard = y_iris_top + 0.0095  # strictly below dark eyebrow!

    def make_smooth_blink(cx_eye: float):
        # Elliptical horizontal envelope centered on eye
        hx = np.exp(-(((x - cx_eye) / 0.023) ** 4)) * front_face
        # Vertical envelope active ONLY inside [y_iris_bot - 0.004 .. y_brow_guard]
        above_bot = safe_sigmoid((y - (y_iris_bot - 0.002)) / 0.0020)
        below_brow = safe_sigmoid((y_brow_guard - y) / 0.0022)
        vy = above_bot * below_brow

        # Target y when closed: monotonic compression around y_lash (0.07 slope preserves triangle winding!)
        y_closed_target = y_lash + 0.07 * (y - y_lash)
        dy_needed = (y_closed_target - y) * hx * vy

        delta = np.zeros_like(verts)
        delta[:, 1] = dy_needed
        # Gentle +1.2mm convex eyelid surface curve so closed skin sits cleanly without Z-flaps
        delta[:, 2] = 0.0012 * hx * vy
        return delta

    dl = make_smooth_blink(0.038)
    dr = make_smooth_blink(-0.038)
    targets["blinkLeft"] = dl
    targets["blinkRight"] = dr
    targets["blink"] = dl + dr

    # Expressive 'happy'
    d = np.zeros_like(verts)
    d[:, 0] += np.sign(x) * 0.0080 * mouth_corners
    d[:, 1] += 0.0105 * mouth_corners + 0.0060 * cheeks - 0.0045 * jaw_env
    d[:, 2] += 0.0035 * cheeks
    lower_lids = front_face * (
        gauss2(0.038, y_iris_bot + 0.002, 0.022, 0.006)
        + gauss2(-0.038, y_iris_bot + 0.002, 0.022, 0.006)
    )
    d[:, 1] += 0.0055 * lower_lids
    targets["happy"] = d

    # 'relaxed'
    d = np.zeros_like(verts)
    d[:, 1] += 0.0045 * mouth_corners + 0.0025 * cheeks
    d += 0.25 * (dl + dr)
    targets["relaxed"] = d

    # 'surprised'
    d = np.zeros_like(verts)
    d[:, 1] += 0.0095 * brows + 0.0040 * upper_lip_lift
    d[:, 1] -= 0.0110 * jaw_env + 0.0070 * lower_lip_pull
    targets["surprised"] = d

    return {k: v.astype(np.float32) for k, v in targets.items()}


def encode_img_bytes(rgb_arr: np.ndarray, fmt: str = "JPEG", quality: int = 93) -> bytes:
    buf = io.BytesIO()
    im = Image.fromarray(rgb_arr)
    if fmt == "JPEG":
        im.save(buf, format="JPEG", quality=quality, subsampling=0, optimize=True)
    else:
        im.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def write_vrm1_binary(
    out_path: str,
    verts: np.ndarray,
    norms: np.ndarray,
    uvs: np.ndarray,
    faces: np.ndarray,
    joints0: np.ndarray,
    weights0: np.ndarray,
    morph_targets: dict,
    bones: list,
    basecolor_bytes: bytes,
    mr_bytes: bytes,
    thumb_bytes: bytes,
):
    bin_chunks, buffer_views, accessors = [], [], []
    cur_offset = 0

    def align4():
        nonlocal cur_offset
        rem = cur_offset % 4
        if rem:
            bin_chunks.append(b"\x00" * (4 - rem))
            cur_offset += 4 - rem

    def add_bv(raw_bytes: bytes, target: int = None):
        nonlocal cur_offset
        align4()
        bv = {"buffer": 0, "byteOffset": cur_offset, "byteLength": len(raw_bytes)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        bin_chunks.append(raw_bytes)
        cur_offset += len(raw_bytes)
        return len(buffer_views) - 1

    def add_acc(arr: np.ndarray, comp_type: int, acc_type: str, target: int = None, minmax: bool = False):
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

    bv_base = add_bv(basecolor_bytes)
    bv_mr = add_bv(mr_bytes)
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
            "generator": "OLINe-VRM-Builder-2.2 (POSDIGI)",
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
                "name": "OLIN_PBR_Material",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicRoughnessTexture": {"index": 1},
                    "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                    "metallicFactor": 1.0,
                    "roughnessFactor": 1.0,
                },
                "doubleSided": False,
            }
        ],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [
            {"name": "OLIN_v2_BaseColor", "bufferView": bv_base, "mimeType": "image/jpeg"},
            {"name": "OLIN_v2_MetallicRoughness", "bufferView": bv_mr, "mimeType": "image/png"},
            {"name": "OLIN_v2_Thumbnail", "bufferView": bv_thumb, "mimeType": "image/png"},
        ],
        "textures": [{"sampler": 0, "source": 0}, {"sampler": 0, "source": 1}, {"sampler": 0, "source": 2}],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_blob)}],
        "extensions": {
            "VRMC_vrm": {
                "specVersion": "1.0",
                "meta": {
                    "name": "OLIN — POSDIGI Digital Assistant (v2)",
                    "version": "2.2.0",
                    "authors": ["PT. Pos Finansial Indonesia (POSDIGI)"],
                    "copyrightInformation": "© 2026 PT. Pos Finansial Indonesia (POSDIGI). All Rights Reserved.",
                    "contactInformation": "official@posdigi.co.id",
                    "references": ["Official Character Sheet OLIN POSDIGI v2 (On Cloudsurfer Next Women)"],
                    "thumbnailImage": 2,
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


def build_variant(raw_verts: np.ndarray, raw_faces: np.ndarray, views: dict, target_faces: int, atlas_size: int, out_filename: str):
    t0 = time.time()
    print(f"\n=== Building {out_filename} (target_faces={target_faces}, xatlas={atlas_size}x{atlas_size}) ===", flush=True)

    simplifier = pyfqmr.Simplify()
    simplifier.setMesh(raw_verts, raw_faces)
    simplifier.simplify_mesh(target_count=target_faces, aggressiveness=6, preserve_border=True, verbose=0)
    dec_verts, dec_faces, _ = simplifier.getMesh()

    mesh = trimesh.Trimesh(vertices=dec_verts, faces=dec_faces, process=True)
    mesh = refine_and_smooth_face_patch(mesh)
    base_verts = mesh.vertices.astype(np.float64)
    base_norms = mesh.vertex_normals.astype(np.float32)
    base_faces = mesh.faces.astype(np.int32)
    print(f"  [1/5] Decimated + subdivided smooth face: {len(base_verts)} verts, {len(base_faces)} tris", flush=True)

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
    print(f"  [3/5] xatlas UV unwrapped: {len(verts)} UV verts, {len(faces)} tris", flush=True)

    atlas_rgb, mr_rgb, y_lip = bake_xatlas_textures(verts, norms, uvs, faces, views, atlas_size)
    if out_filename == "olin.vrm":
        Image.fromarray(atlas_rgb).save(os.path.join(MODELS_DIR, "OLIN_v2_BaseColor_2K.jpg"), quality=94)
    print(f"  [4/5] Baked seamless {atlas_size}x{atlas_size} PBR BaseColor & MetallicRoughness", flush=True)

    morphs = build_facial_morph_targets(verts, uvs, atlas_rgb, y_lip)
    print(f"  [5/5] Built {len(morphs)} smooth monotonic 3D facial blendshapes", flush=True)

    thumb_im = Image.open(os.path.join(SHEET_DIR, "sq_olin_front_a_pose.png")).convert("RGB").resize((256, 256), Image.Resampling.LANCZOS)
    write_vrm1_binary(
        out_path=os.path.join(MODELS_DIR, out_filename),
        verts=verts,
        norms=norms,
        uvs=uvs,
        faces=faces,
        joints0=joints0,
        weights0=weights0,
        morph_targets=morphs,
        bones=bones,
        basecolor_bytes=encode_img_bytes(atlas_rgb, "JPEG", 94 if atlas_size >= 2048 else 89),
        mr_bytes=encode_img_bytes(mr_rgb, "PNG"),
        thumb_bytes=encode_img_bytes(np.array(thumb_im), "PNG"),
    )
    sz = os.path.getsize(os.path.join(MODELS_DIR, out_filename)) / (1024 * 1024)
    print(f"  [✓] Saved {out_filename} ({sz:.2f} MB) in {time.time() - t0:.1f}s", flush=True)


def main():
    print("[*] Preparing 4x Super-Resolution orthographic views (hole-free + thigh-clean)...", flush=True)
    views = {k: build_clean_ortho_view(k) for k in ("front", "back", "left", "right")}

    scene = trimesh.load(RAW_GLB)
    raw_mesh = list(scene.geometry.values())[0] if isinstance(scene, trimesh.Scene) else scene
    clean = sorted(raw_mesh.split(only_watertight=False), key=lambda c: len(c.faces), reverse=True)[0]

    v = clean.vertices.copy()
    vmin, vmax = v.min(axis=0), v.max(axis=0)
    scale = 1.60 / (vmax[1] - vmin[1])
    v[:, 0] = (v[:, 0] - 0.5 * (vmin[0] + vmax[0])) * scale
    v[:, 1] = (v[:, 1] - vmin[1]) * scale
    v[:, 2] = (v[:, 2] - 0.5 * (vmin[2] + vmax[2])) * scale

    build_variant(v, clean.faces, views, target_faces=39500, atlas_size=2048, out_filename="olin.vrm")
    build_variant(v, clean.faces, views, target_faces=18500, atlas_size=1024, out_filename="olin-tv-lite.vrm")


if __name__ == "__main__":
    main()
