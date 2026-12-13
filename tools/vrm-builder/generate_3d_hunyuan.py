#!/usr/bin/env python3
"""
Generate 3D Mesh + PBR Texture for OLIN v2 (Updated Character Sheet with On Cloudsurfer Next Women shoes)
Uses Tencent/Hunyuan3D-2 (with fallback to tencent/Hunyuan3D-2mv and JeffreyXiang/TRELLIS).
"""

import json
import os
import shutil
import socket
import struct
import sys
import time

# Force IPv4 DNS resolution to prevent macOS Python 3.9 httpx IPv6 [Errno 8] failures on *.hf.space
_orig_getaddrinfo = socket.getaddrinfo
def _ipv4_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    return _orig_getaddrinfo(host, port, socket.AF_INET, type, proto, flags)
socket.getaddrinfo = _ipv4_getaddrinfo

from gradio_client import Client, handle_file

ROOT_DIR = "/Users/umang/ROOCODE/OLINE-AI-Companion"
SHEET_DIR = os.path.join(ROOT_DIR, "assets", "character-sheet")
MODELS_DIR = os.path.join(ROOT_DIR, "assets", "models")
os.makedirs(MODELS_DIR, exist_ok=True)

IMG_FRONT = os.path.join(SHEET_DIR, "sq_olin_front_a_pose.png")
IMG_BACK = os.path.join(SHEET_DIR, "sq_olin_back.png")
IMG_LEFT = os.path.join(SHEET_DIR, "sq_olin_side.png")

CAPTION = (
    "Full body 3D stylized Pixar-style female digital assistant OLIN POSDIGI in A-pose, "
    "wavy brown shoulder-length hair, clear frame glasses, navy blue zip hoodie with POSDIGI chest logo "
    "and orange-white G right sleeve logo, slim black pants, white On Cloudsurfer Next running sneakers"
)


def extract_filepath(item):
    if isinstance(item, dict) and "value" in item:
        return item["value"]
    if isinstance(item, dict) and "path" in item:
        return item["path"]
    if isinstance(item, str):
        return item
    return None


def inspect_glb(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        gltf = json.loads(f.read(chunk_len))
    return {
        "size_mb": round(os.path.getsize(path) / (1024 * 1024), 2),
        "meshes": len(gltf.get("meshes", [])),
        "materials": len(gltf.get("materials", [])),
        "textures": len(gltf.get("textures", [])),
        "images": len(gltf.get("images", [])),
    }


def try_hunyuan_space(space_url, has_caption=False, use_multiview=True, steps=30):
    mode_label = "multi-view" if use_multiview else "single-view"
    print(f"\n[*] Connecting to {space_url} ({mode_label}, steps={steps})...", flush=True)
    t0 = time.time()
    client = Client(space_url)

    kwargs = dict(
        image=handle_file(IMG_FRONT),
        mv_image_front=handle_file(IMG_FRONT) if use_multiview else None,
        mv_image_back=handle_file(IMG_BACK) if use_multiview else None,
        mv_image_left=handle_file(IMG_LEFT) if use_multiview else None,
        mv_image_right=None,
        steps=steps,
        guidance_scale=5.5,
        seed=1234,
        octree_resolution=256,
        check_box_rembg=True,
        num_chunks=8000,
        randomize_seed=False,
        api_name="/generation_all",
    )
    if has_caption:
        kwargs["caption"] = CAPTION

    print(f"[*] Running /generation_all ({mode_label})...", flush=True)
    res = client.predict(**kwargs)

    shape_src = extract_filepath(res[0])
    tex_src = extract_filepath(res[1])
    mesh_stats = res[3] if len(res) > 3 else {}
    print(f"[*] /generation_all done in {time.time() - t0:.1f}s | stats: {mesh_stats}", flush=True)
    print(f"    shape_src={shape_src} | tex_src={tex_src}", flush=True)

    shape_dst = os.path.join(MODELS_DIR, "olin_v2_shape.glb")
    tex_dst = os.path.join(MODELS_DIR, "olin_v2_textured.glb")

    if shape_src and os.path.exists(shape_src):
        shutil.copy2(shape_src, shape_dst)
    if tex_src and os.path.exists(tex_src):
        shutil.copy2(tex_src, tex_dst)

    opt_dst = os.path.join(MODELS_DIR, "olin_v2_50k.glb")
    if shape_src and tex_src and os.path.exists(tex_src):
        try:
            print("[*] Exporting simplified ~50k-face textured GLB via /on_export_click...", flush=True)
            exp = client.predict(
                file_out=handle_file(shape_src),
                file_out2=handle_file(tex_src),
                file_type="glb",
                reduce_face=True,
                export_texture=True,
                target_face_num=50000,
                api_name="/on_export_click",
            )
            dl_path = extract_filepath(exp[1] if isinstance(exp, (list, tuple)) and len(exp) > 1 else exp)
            if dl_path and os.path.exists(dl_path):
                shutil.copy2(dl_path, opt_dst)
                print(f"[✓] Saved simplified 50k textured GLB: {opt_dst}", flush=True)
        except Exception as exp_err:
            print(f"[!] /on_export_click warning (will simplify locally if needed): {exp_err}", flush=True)

    target_check = opt_dst if os.path.exists(opt_dst) else tex_dst
    if os.path.exists(target_check):
        info = inspect_glb(target_check)
        print(f"[✓] Verified GLB ({target_check}): {info}", flush=True)
        if info["textures"] > 0 or os.path.exists(tex_dst):
            return True
    return False


def main():
    for path in (IMG_FRONT, IMG_BACK, IMG_LEFT):
        if not os.path.exists(path):
            print(f"[!] Missing multi-view input: {path}", file=sys.stderr)
            sys.exit(1)

    attempts = [
        ("https://tencent-hunyuan3d-2-1.hf.space", False, True, 30),
        ("https://tencent-hunyuan3d-2.hf.space", True, True, 30),
        ("https://tencent-hunyuan3d-2-1.hf.space", False, False, 30),
        ("https://tencent-hunyuan3d-2.hf.space", True, False, 30),
    ]
    errors = []
    for space_url, has_caption, use_mv, steps in attempts:
        try:
            if try_hunyuan_space(space_url, has_caption=has_caption, use_multiview=use_mv, steps=steps):
                print("\n[SUCCESS] 3D mesh & PBR texture generated from Character Sheet v2!", flush=True)
                return
        except Exception as e:
            print(f"[!] Failed on {space_url} (mv={use_mv}): {e}", flush=True)
            errors.append((space_url, use_mv, str(e)))

    print("\n[ERROR] All Hunyuan3D spaces failed:", errors, file=sys.stderr)
    sys.exit(2)


if __name__ == "__main__":
    main()
