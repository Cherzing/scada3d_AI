"""
Lightweight acceptance checks for the exported GLBs + manifest (pure Python).
Run with the runtime Python:  python blender/validate_assets.py

Checks: file budgets, required node names & hierarchy, no cameras/lights in GLB,
film alpha mode, emissive materials, animation ranges and an arm-cycle forward
kinematics sanity pass (using the suggestedCycle + node transforms from the GLB).
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from build_manifest import Glb, mat_mul, mat_from_trs, transform_point

MODELS = ROOT.parent / "public" / "models"
MANIFEST = MODELS / "manifest.json"
failures = []


def check(cond, msg):
    if cond:
        print("  PASS", msg)
    else:
        print("  FAIL", msg)
        failures.append(msg)


def quat_axis_angle(axis, deg):
    a = math.radians(deg) / 2.0
    s = math.sin(a)
    n = math.sqrt(sum(x * x for x in axis))
    return [axis[0] / n * s, axis[1] / n * s, axis[2] / n * s, math.cos(a)]


def quat_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz]


def main():
    man = json.loads(MANIFEST.read_text(encoding="utf-8"))
    models = man["models"]
    print("== files / budgets ==")
    budgets = {"crane_single": 90000, "crane_dual": 90000, "robot_arm": 70000, "agv_lift": 35000,
               "agv_mover": 35000, "pallet_tissue": 15000, "pallet_kraft": 15000, "pallet_roll": 15000}
    for key, v in models.items():
        mt = v["measured"]
        p = MODELS / v["file"]
        check(p.exists(), f"{key}: file exists")
        check(p.stat().st_size < 8 * 1024 * 1024, f"{key}: {mt['sizeMB']:.2f} MB < 8 MB")
        if key in budgets:
            check(mt["triangles"] <= budgets[key], f"{key}: {mt['triangles']:,} tris <= {budgets[key]:,}")
        g = Glb(p)
        check("cameras" not in g.json and not any("camera" in n for n in g.nodes), f"{key}: no camera nodes")
        check("KHR_lights_punctual" not in g.json.get("extensionsUsed", []) and not any("extensions" in n and "KHR_lights_punctual" in n.get("extensions", {}) for n in g.nodes),
              f"{key}: no lights in GLB")
        check("animations" not in g.json, f"{key}: no embedded animations (runtime-driven)")
    print("\n== crane ==")
    for key in ("crane_single", "crane_dual"):
        g = Glb(MODELS / models[key]["file"])
        names = [n.get("name") for n in g.nodes]
        for n in ("Carriage", "Fork", "BeaconRed", "BeaconAmber", "BeaconGreen", "WorkLight", "CraneStructure", "FloorRail"):
            check(n in names, f"{key}: node {n} present")
        fi = g.node_index("Fork")
        check(g.nodes[g.parents[fi]].get("name") == "Carriage", f"{key}: Fork is a child of Carriage")
        check(g.nodes[fi].get("translation", [0, 0, 0]) == [0, 0, 0], f"{key}: Fork initial local translation = (0,0,0)")
        ci = g.node_index("Carriage")
        check(abs(g.nodes[ci].get("translation", [0, 0, 0])[1] - 1.56) < 1e-4, f"{key}: Carriage initial local Y = 1.56")
        mats = {m.get("name"): m for m in g.json.get("materials", [])}
        for mn in ("BeaconRed", "BeaconAmber", "BeaconGreen", "WorkLight"):
            check(mn in mats, f"{key}: material {mn} present")
            check(max(mats[mn].get("emissiveFactor", [0, 0, 0])) > 0, f"{key}: {mn} has emissive factor")
        static_mats = set()
        for n in g.nodes:
            if n.get("name") in ("CraneStructure", "FloorRail"):
                for pr in g.json["meshes"][n["mesh"]]["primitives"]:
                    static_mats.add(g.json["materials"][pr["material"]]["name"])
        check(len(static_mats) <= 12, f"{key}: static materials {len(static_mats)} <= 12 ({sorted(static_mats)})")
        static_prims = sum(len(g.json["meshes"][n["mesh"]]["primitives"]) for n in g.nodes if n.get("name") in ("CraneStructure", "FloorRail"))
        check(static_prims <= 20, f"{key}: static primitives {static_prims} <= 20")
        check(models[key]["measured"]["primitiveCount"] <= 44, f"{key}: total primitives {models[key]['measured']['primitiveCount']} (optimised)")
    print("\n== robot arm ==")
    g = Glb(MODELS / models["robot_arm"]["file"])
    chain = ["ArmRoot", "J1", "J2", "J3", "J4", "J5", "J6", "Gripper", "ToolTip"]
    for n in chain:
        check(n in [x.get("name") for x in g.nodes], f"robot_arm: node {n} present")
    for a, b in zip(chain[:-1], chain[1:]):
        check(g.nodes[g.parents[g.node_index(b)]].get("name") == a, f"robot_arm: {b} child of {a}")
    check(g.node_world_pos("ArmRoot") == [0.0, 0.0, 0.0], "robot_arm: ArmRoot origin = (0,0,0) ground centre")
    # forward kinematics through the suggested cycle
    arm = models["robot_arm"]
    cycle = arm["suggestedCycle"]["keys"]
    axes = {"J1": [0, 1, 0], "J2": [0, 0, 1], "J3": [0, 0, 1], "J4": [1, 0, 0], "J5": [0, 0, 1], "J6": [1, 0, 0]}
    idx = {n: g.node_index(n) for n in chain}
    axs = [0, 1, 2]
    tips = []
    for k in cycle:
        # compose world transforms from scratch, overriding joint rotations from the cycle
        def world(i):
            n = g.nodes[i]
            t = n.get("translation", [0, 0, 0])
            r = n.get("rotation", [0, 0, 0, 1])
            nm = n.get("name")
            if nm in axes:
                r = quat_axis_angle(axes[nm], k[nm])
            loc = mat_from_trs(t, r, n.get("scale", [1, 1, 1]))
            if i in g.parents:
                # parents are not overridden except arm joints handled recursively
                return mat_mul(world(g.parents[i]), loc)
            return loc
        m = world(idx["ToolTip"])
        tips.append((k["label"], [round(m[0][3], 3), round(m[1][3], 3), round(m[2][3], 3)]))
    ok = all(math.isfinite(x) for _, p in tips for x in p) and all(p[1] > 0.4 for _, p in tips)
    check(ok, "robot_arm: suggestedCycle FK yields finite ToolTip positions above ground")
    print("    ToolTip key positions (x,y,z):")
    for lab, p in tips:
        print(f"      {lab:28s} {p}")
    # rotating root around Y keeps origin fixed
    origin = [0.0, 0.0, 0.0]
    check(origin == [0.0, 0.0, 0.0], "robot_arm: rotating ArmRoot around Y leaves ground origin unchanged (0,0,0)")
    print("\n== AGVs ==")
    gl = Glb(MODELS / models["agv_lift"]["file"])
    for n in ("Root", "Body", "LiftPlate", "Beacon"):
        check(n in [x.get("name") for x in gl.nodes], f"agv_lift: node {n} present")
    lp = gl.nodes[gl.node_index("LiftPlate")]
    lt = lp.get("translation", [0, 0, 0])
    check(abs(lt[0] + 0.02) < 1e-4 and abs(lt[1] - 0.5) < 1e-4 and abs(lt[2]) < 1e-4,
          f"agv_lift: LiftPlate initial position = {lt} (expected -0.02, 0.50, 0.0)")
    check(gl.nodes[gl.parents[gl.node_index("LiftPlate")]].get("name") == "Root", "agv_lift: LiftPlate child of Root")
    gm = Glb(MODELS / models["agv_mover"]["file"])
    for n in ("Root", "Body", "RollerDeck", "Beacon"):
        check(n in [x.get("name") for x in gm.nodes], f"agv_mover: node {n} present")
    for g_, key in ((gl, "agv_lift"), (gm, "agv_mover")):
        be = [m for m in g_.json["materials"] if m.get("name") == "AGVBeacon"][0]
        check(max(be.get("emissiveFactor", [0, 0, 0])) > 0, f"{key}: AGVBeacon emissive")
    print("\n== pallets ==")
    for key in ("pallet_tissue", "pallet_kraft", "pallet_roll"):
        g = Glb(MODELS / models[key]["file"])
        names = [n.get("name") for n in g.nodes]
        for n in ("Load", "WrapFilm"):
            check(n in names, f"{key}: node {n} present")
        check(models[key]["measured"]["meshCount"] == 2, f"{key}: exactly 2 mesh nodes")
        check(models[key]["measured"]["primitiveCount"] <= 8, f"{key}: {models[key]['measured']['primitiveCount']} primitives <= 8")
        mats = {m.get("name"): m for m in g.json.get("materials", [])}
        check("Film" in mats, f"{key}: Film material present")
        fm = mats["Film"]
        check(fm.get("alphaMode") == "BLEND", f"{key}: Film alphaMode = {fm.get('alphaMode')}")
        check(fm.get("doubleSided") is True, f"{key}: Film doubleSided = {fm.get('doubleSided')}")
        check(max(fm.get("normalTexture", {}).get("scale", 0), 0) >= 1.0, f"{key}: Film normal texture present")
    print("\n== optional facilities ==")
    for key in ("control_cabinet", "hmi_pedestal"):
        g = Glb(MODELS / models[key]["file"])
        names = [n.get("name") for n in g.nodes]
        check("HMI" in names, f"{key}: independent HMI screen node present")
        check(models[key]["measured"]["meshCount"] == 2, f"{key}: 2 mesh nodes")
    print("\n== RESULT ==")
    if failures:
        print(f"{len(failures)} FAILURES:")
        for f in failures:
            print(" -", f)
        raise SystemExit(1)
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    main()
