"""
One-click reproducible build for the HENGAN asset library.

Run with the DSH runtime Python (needs Pillow + numpy; it launches Blender itself):
    C:\\Users\\31326\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe blender/build_assets.py
Options:
    --skip-textures   keep existing blender/textures/
    --no-render       skip the Cycles preview renders
    --draft           quick 800x500 / 24 spp previews (for iteration)
    --shots=a,b,c     limit which preview shots are rendered
    --no-models       only render previews from the currently exported GLBs
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
BLENDER = os.environ.get("BLENDER_BIN", r"D:\Program\Blender\blender.exe")
PYTHON = sys.executable


def run(cmd, label):
    print("\n" + "=" * 78)
    print(">>", label)
    print("   ", " ".join(str(c) for c in cmd))
    print("=" * 78)
    t0 = time.time()
    r = subprocess.run([str(c) for c in cmd], cwd=str(PROJECT))
    print(f"<< {label} exit={r.returncode} in {time.time() - t0:.1f}s")
    if r.returncode != 0:
        raise SystemExit(r.returncode)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-textures", action="store_true")
    ap.add_argument("--no-models", action="store_true")
    ap.add_argument("--no-render", action="store_true")
    ap.add_argument("--draft", action="store_true")
    ap.add_argument("--shots", default=None)
    args = ap.parse_args()
    t0 = time.time()
    if not args.skip_textures:
        run([PYTHON, ROOT / "generate_textures.py"], "1/4 procedural PBR textures + artwork")
    if not args.no_models:
        run([BLENDER, "--background", "--python", ROOT / "build_models.py"], "2/4 build GLBs + .blend sources in Blender")
        run([PYTHON, ROOT / "build_manifest.py"], "3/4 parse GLBs and write public/models/manifest.json")
    if not args.no_render:
        cmd = [BLENDER, "--background", "--python", ROOT / "render_previews.py", "--"]
        if args.draft:
            cmd.append("--draft")
        if args.shots:
            cmd.append(f"--shots={args.shots}")
        run(cmd, "4/4 Cycles CPU studio preview renders")
        run([PYTHON, ROOT / "make_contact_sheet.py"], "contact sheet + preview README")
    print(f"\nALL DONE in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
