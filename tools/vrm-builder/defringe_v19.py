#!/usr/bin/env python3
"""
Surgical Defringe & G-Logo Repair for `OLIN-2D-v19.vrm` & `OLIN-2D-v19.glb`:
1. Closes the enclosed transparent hole inside the right-sleeve 'G' logo (`right_atlas`).
2. Removes trapped white background pockets between thumb & fingers in both hands
   (`left_atlas` & `right_atlas`, y >= 1620).
3. Removes the trapped white background wedge under the crotch / between upper thighs
   (`body_atlas`, y in 1720..2150, x in 460..690).
4. Applies 6x-scale color-core Voronoi decontamination (8px) + outer matte trim (4px on
   hair/hands/crotch, 3px elsewhere) + `alphaCutoff: 0.55` for a razor-clean silhouette.
"""

import io
import json
import os
import shutil
import struct
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = "/Users/umang/ROOCODE/OLINE-AI-Companion"
SRC_DIR = os.path.join(ROOT, "assets", "olin-v19")
OUT_DIR = os.path.join(ROOT, "assets", "models")

PAIRS = [
    (os.path.join(SRC_DIR, "OLIN-2D-v19.vrm"), os.path.join(OUT_DIR, "OLIN-2D-v19.vrm")),
    (os.path.join(SRC_DIR, "OLIN-2D-v19.glb"), os.path.join(OUT_DIR, "OLIN-2D-v19.glb")),
]
SYNC_DESTS = [
    os.path.join(ROOT, "apps", "web-tv", "public", "models", "OLIN-2D-v19.vrm"),
    os.path.join(ROOT, "apps", "desktop-companion", "public", "models", "OLIN-2D-v19.vrm"),
]


def defringe_atlas(im: Image.Image, atlas_name: str) -> Image.Image:
    arr = np.array(im.convert("RGBA"), dtype=np.uint8)
    h, w, _ = arr.shape
    alpha = arr[:, :, 3].copy()
    rgb = arr[:, :, :3].copy()

    # 1. Repair transparent hole inside right-sleeve 'G' logo (`right_atlas`)
    if atlas_name == "right_atlas":
        holes = ndimage.binary_fill_holes(alpha > 128) & (alpha <= 128)
        g_box = np.zeros((h, w), dtype=bool)
        g_box[1035:1115, 225:295] = True
        g_holes = holes | (g_box & (alpha < 250))
        if g_holes.any():
            valid_src = (alpha >= 245) & (~g_holes)
            _, h_idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
            rgb[g_holes] = rgb[h_idx[0][g_holes], h_idx[1][g_holes]]
            alpha[g_holes] = 255

    # 2. Remove trapped white background pockets in hands (y >= 1620 in left/right_atlas)
    # Use strict neutral-white check (max-min < 22, min >= 185) so warm peach thumb highlights stay intact!
    if atlas_name in ("left_atlas", "right_atlas"):
        hand_zone = np.zeros((h, w), dtype=bool)
        hand_zone[1620:, :] = True
        bright_neutral = (rgb.min(axis=2) >= 185) & ((rgb.max(axis=2).astype(int) - rgb.min(axis=2).astype(int)) < 24)
        pocket = hand_zone & bright_neutral & (alpha > 0)
        pocket_dil = ndimage.binary_dilation(pocket, iterations=2) & hand_zone
        alpha[pocket_dil] = 0

    # 3. Remove trapped white wedge under crotch / between upper thighs (`body_atlas`)
    if atlas_name == "body_atlas":
        crotch_zone = np.zeros((h, w), dtype=bool)
        crotch_zone[1720:2150, 460:690] = True
        bright_neutral = (rgb.min(axis=2) >= 115) & ((rgb.max(axis=2).astype(int) - rgb.min(axis=2).astype(int)) < 38)
        crotch_pocket = crotch_zone & bright_neutral & (alpha > 0)
        crotch_dil = ndimage.binary_dilation(crotch_pocket, iterations=2) & crotch_zone
        alpha[crotch_dil] = 0

    # 4. Remove ALL trapped white background pockets & bright fringe on outer hair (y < 880, outside face/glasses/hinges)
    if atlas_name == "body_atlas":
        near_hair_bg = ndimage.binary_dilation(alpha == 0, iterations=8)
        hair_outer = np.zeros((h, w), dtype=bool)
        hair_outer[:880, :] = True
        # Protect entire face, forehead, eyes, and both glasses hinges (y in 250..880, x in 325..845)
        hair_outer[250:880, 325:845] = False
        light_fringe = (rgb.min(axis=2) >= 105) & ((rgb.max(axis=2).astype(int) - rgb.min(axis=2).astype(int)) < 50)
        bright_fringe = rgb.mean(axis=2) >= 135
        trapped_white = (rgb.min(axis=2) >= 150) & ((rgb.max(axis=2).astype(int) - rgb.min(axis=2).astype(int)) < 40) & (alpha > 0)
        trapped_dil = ndimage.binary_dilation(hair_outer & trapped_white, iterations=2) & hair_outer
        alpha[hair_outer & ((near_hair_bg & (light_fringe | bright_fringe)) | trapped_dil)] = 0

    opaque = alpha >= 250
    if opaque.sum() < 200:
        return im

    # 5. Color-core erosion (8px on 6x upscaled atlas) + Voronoi RGB pull
    solid_core = ndimage.binary_erosion(opaque, iterations=8)
    if solid_core.sum() < 100:
        solid_core = opaque

    _, idx = ndimage.distance_transform_edt(~solid_core, return_indices=True)
    pulled_rgb = rgb[idx[0], idx[1]]

    # On outer hair rim, prefer dark brown/black outline pixels so no light highlight dots appear
    if atlas_name == "body_atlas":
        dark_hair = solid_core & (rgb.max(axis=2) < 95)
        if dark_hair.sum() > 100:
            _, d_idx = ndimage.distance_transform_edt(~dark_hair, return_indices=True)
            hair_rim = np.zeros((h, w), dtype=bool)
            hair_rim[:920, :] = True
            hair_rim[250:880, 325:845] = False
            hair_rim &= ~solid_core
            pulled_rgb[hair_rim] = rgb[d_idx[0][hair_rim], d_idx[1][hair_rim]]

    # 6. Trim outer white-contaminated alpha ramp (3px base, +1px extra on outer hair y < 920)
    fg_base = alpha >= 195
    fg_trim3 = ndimage.binary_erosion(fg_base, iterations=3)
    if atlas_name == "body_atlas":
        fg_trim4 = ndimage.binary_erosion(fg_base, iterations=4)
        hair_mask = np.zeros((h, w), dtype=bool)
        hair_mask[:920, :] = True
        hair_mask[250:880, 325:845] = False
        fg_trimmed = np.where(hair_mask, fg_trim4, fg_trim3)
    else:
        fg_trimmed = fg_trim3

    new_alpha = np.where(fg_trimmed, 255, 0).astype(np.uint8)

    out = np.empty_like(arr)
    out[:, :, :3] = np.where(solid_core[:, :, None], rgb, pulled_rgb)
    out[:, :, 3] = new_alpha
    return Image.fromarray(out)


def process_glb_or_vrm(src_path: str, dst_path: str) -> None:
    with open(src_path, "rb") as f:
        magic, version, _ = struct.unpack("<4sII", f.read(12))
        if magic != b"glTF":
            raise ValueError(f"Not a glTF/VRM file: {src_path}")
        json_len, _ = struct.unpack("<I4s", f.read(8))
        gltf = json.loads(f.read(json_len).decode("utf-8"))
        bin_len, _ = struct.unpack("<I4s", f.read(8))
        bin_data = f.read(bin_len)

    bv_to_atlas_name = {}
    for img in gltf.get("images", []):
        name = str(img.get("name", ""))
        if name in ("right_atlas", "left_atlas", "body_atlas"):
            bv_to_atlas_name[img["bufferView"]] = name

    for mat in gltf.get("materials", []):
        if mat.get("name") in ("right_atlas", "left_atlas", "body_atlas") and mat.get("alphaMode") == "MASK":
            mat["alphaCutoff"] = 0.55

    new_chunks = []
    cur_off = 0
    for bv_idx, bv in enumerate(gltf.get("bufferViews", [])):
        old_off = bv.get("byteOffset", 0)
        old_len = bv["byteLength"]
        raw = bin_data[old_off : old_off + old_len]

        if bv_idx in bv_to_atlas_name:
            aname = bv_to_atlas_name[bv_idx]
            im = Image.open(io.BytesIO(raw))
            defringed = defringe_atlas(im, aname)
            buf = io.BytesIO()
            defringed.save(buf, format="PNG", optimize=True)
            raw = buf.getvalue()
            print(f"  [{os.path.basename(dst_path)}] Defringed {aname}: {old_len//1024}KB -> {len(raw)//1024}KB")

        rem = cur_off % 4
        if rem:
            new_chunks.append(b"\x00" * (4 - rem))
            cur_off += 4 - rem

        bv["byteOffset"] = cur_off
        bv["byteLength"] = len(raw)
        new_chunks.append(raw)
        cur_off += len(raw)

    rem = cur_off % 4
    if rem:
        new_chunks.append(b"\x00" * (4 - rem))
        cur_off += 4 - rem

    new_bin = b"".join(new_chunks)
    gltf["buffers"][0]["byteLength"] = len(new_bin)

    new_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jrem = len(new_json) % 4
    if jrem:
        new_json += b" " * (4 - jrem)

    new_total = 12 + 8 + len(new_json) + 8 + len(new_bin)
    with open(dst_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", version, new_total))
        f.write(struct.pack("<I4s", len(new_json), b"JSON"))
        f.write(new_json)
        f.write(struct.pack("<I4s", len(new_bin), b"BIN\x00"))
        f.write(new_bin)
    print(f"  [✓] Wrote {dst_path} ({new_total/1048576:.2f} MB)")


def main():
    for src, dst in PAIRS:
        if os.path.exists(src):
            process_glb_or_vrm(src, dst)
    vrm_out = PAIRS[0][1]
    for dst in SYNC_DESTS:
        shutil.copy2(vrm_out, dst)
        print(f"  [sync] Copied -> {dst}")


if __name__ == "__main__":
    main()
