"""
Blender entry point: rebuilds every GLB and .blend source in a single headless run.

    D:\\Program\\Blender\\blender.exe --background --python blender/build_models.py

For the full one-click pipeline (textures -> models -> manifest -> previews) use
the launcher `blender/build_assets.py` with the DSH runtime Python instead.
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import build_lib as L
import build_crane
import build_arm
import build_agv            # legacy blocky AGVs (kept for the manifest schema)
import build_agv_c10
import build_agv_e10tc
import build_agv_e10th
import build_pallets
import build_facilities


def main():
    t0 = time.time()
    only = None
    for a in sys.argv:
        if a.startswith("--only="):
            only = set(a.split("=", 1)[1].split(","))

    def wanted(name):
        return only is None or name in only

    L.ensure_materials()
    if wanted("crane_single"):
        build_crane.build_crane(False)
    if wanted("crane_dual"):
        build_crane.build_crane(True)
    if wanted("robot_arm"):
        build_arm.build_arm()
    if wanted("agv_c10"):
        build_agv_c10.build_c10()
    if wanted("agv_e10tc"):
        build_agv_e10tc.build_e10tc()
    if wanted("agv_e10th"):
        build_agv_e10th.build_e10th()
    if wanted("pallet_tissue"):
        build_pallets.build_pallet_tissue()
    if wanted("pallet_kraft"):
        build_pallets.build_pallet_kraft()
    if wanted("pallet_roll"):
        build_pallets.build_pallet_roll()
    if wanted("control_cabinet"):
        build_facilities.build_control_cabinet()
    if wanted("hmi_pedestal"):
        build_facilities.build_hmi_pedestal()
    print(f"ALL MODELS BUILT in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
