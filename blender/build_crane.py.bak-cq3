"""
Single-mast / dual-mast aisle stacker crane (SC-01 / SC-03), ~19.5 m tall.
Blender axes: +X travel, +Y fork-depth (glTF -Z), +Z up.  Exports Y-up.

Animated nodes:
  Carriage  - origin at carriage lower frame reference, initial world Y(gltf)=1.56 m
              recommended travel 1.20 .. 17.90 m
  Fork      - child of Carriage, local origin = Carriage origin; translate local Z(gltf)
              within -1.60 .. +1.60 m (symmetric double-ended telescopic tines)
  BeaconRed / BeaconAmber / BeaconGreen / WorkLight - independent emissive meshes
              parented to Carriage, each with its own single material.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

# global vertical layout ------------------------------------------------------
RAIL_TOP = 0.100
BASE_BOTTOM = 0.135
BASE_TOP = 0.680
MAST_BOT = 0.640
MAST_TOP = 19.120
TOP_TOP = 19.500
MAST_HALF_Y = 0.300
CARRIAGE_Z0 = 1.560
CARRIAGE_TRAVEL = (1.20, 17.80)
FORK_TRAVEL = 1.60


def _bolt(mb, center, axis="Y", m="DarkSteel", r=0.013, h=0.018, seg=6):
    mb.cylinder(center, r, h, m, axis=axis, segments=seg, smooth=False)
    # washer base
    mb.cylinder(center, r * 1.55, h * 0.35, "SteelBrushed", axis=axis, segments=12, smooth=False)


def _hazard(mb, center, width, height, normal="-Y", rot=None):
    mb.plane(center, width, height, "Chevron", normal=normal,
             uv_rect=(0, 0, width * 2.6, height * 2.6), rotation=rot)


def _wheel(mb, center, radius=0.185, width=0.09, axis="Y", hub=True, rim_mat="SteelBrushed"):
    cx, cy, cz = center
    mb.cylinder(center, radius, width, rim_mat, axis=axis, segments=32, uv_scale=0.9)
    # tyre-ish dark outer band / flange rim
    if axis == "Y":
        for s in (-1, 1):
            mb.cylinder((cx, cy + s * (width * 0.5 + 0.012), cz), radius * 1.045, 0.025, "DarkSteel", axis="Y", segments=32)
        mb.cylinder((cx, cy - width * 0.5 - 0.028, cz), radius * 0.64, 0.028, "DarkSteel", axis="Y", segments=24)
        mb.cylinder((cx, cy - width * 0.5 - 0.052, cz), radius * 0.33, 0.028, "SteelBrushed", axis="Y", segments=20)
        for k in range(6):
            a = k * math.tau / 6 + 0.2
            _bolt(mb, (cx + math.cos(a) * radius * 0.46, cy - width * 0.5 - 0.042, cz + math.sin(a) * radius * 0.46),
                  axis="Y", m="DarkSteel", r=0.017, h=0.025)
    else:
        for s in (-1, 1):
            mb.cylinder((cx + s * (width * 0.5 + 0.012), cy, cz), radius * 1.045, 0.025, "DarkSteel", axis="X", segments=32)
        mb.cylinder((cx - width * 0.5 - 0.028, cy, cz), radius * 0.64, 0.028, "DarkSteel", axis="X", segments=24)
        mb.cylinder((cx - width * 0.5 - 0.052, cy, cz), radius * 0.33, 0.028, "SteelBrushed", axis="X", segments=20)
        for k in range(6):
            a = k * math.tau / 6 + 0.2
            _bolt(mb, (cx - width * 0.5 - 0.042, cy + math.cos(a) * radius * 0.46, cz + math.sin(a) * radius * 0.46),
                  axis="X", m="DarkSteel", r=0.017, h=0.025)


def _wheel_guard(mb, cx, cy, cz, radius=0.255, thick=0.045, color="PaintYellow", arc=(0.2, math.pi - 0.2)):
    """Curved fender over a wheel, lying in XZ plane, extruded along Y."""
    n = 10
    outer = [(cx + math.cos(arc[0] + (arc[1] - arc[0]) * i / n) * (radius + 0.012),
              cz + math.sin(arc[0] + (arc[1] - arc[0]) * i / n) * (radius + 0.012)) for i in range(n + 1)]
    inner = [(cx + math.cos(arc[1] + (arc[0] - arc[1]) * i / n) * radius,
              cz + math.sin(arc[1] + (arc[0] - arc[1]) * i / n) * radius) for i in range(n + 1)]
    mb.extrude_profile(outer + inner, thick, color, plane="XZ", center=(0, cy, 0), bevel=0.009, bevel_segs=1)
    # little orange end brackets
    for s in (-1, 1):
        a = arc[0] if s > 0 else arc[1]
        px = cx + math.cos(a) * (radius - 0.025)
        pz = cz + math.sin(a) * (radius - 0.025)
        mb.box((px, cy, pz), (0.10, thick + 0.04, 0.055), "PaintOrange", bevel=0.012,
               rotation=(0, (a - math.pi / 2) * s * 0.65, 0))


def build_rail(root):
    mb = L.MeshBuilder("FloorRail")
    x_len = 6.70
    # I / A-profile rail in YZ, extruded along X
    prof = [(-0.145, 0.012), (0.145, 0.012), (0.145, 0.034), (0.038, 0.038), (0.036, 0.072),
            (0.070, 0.078), (0.070, RAIL_TOP), (-0.070, RAIL_TOP), (-0.070, 0.078),
            (-0.036, 0.072), (-0.038, 0.038), (-0.145, 0.034)]
    mb.extrude_profile(prof, x_len, "SteelBrushed", plane="YZ", bevel=0.004, uv_scale=0.8)
    # polished running strip
    mb.box((0, 0, RAIL_TOP + 0.003), (x_len - 0.04, 0.105, 0.006), "Chrome", bevel=0.002, flat=True)
    # base anchor plates & bolts
    for x in (-3.0, -2.25, -1.5, -0.75, 0.0, 0.75, 1.5, 2.25, 3.0):
        mb.box((x, 0, 0.006), (0.30, 0.50, 0.014), "DarkSteel", bevel=0.004)
        for sy in (-1, 1):
            for sx in (-0.09, 0.09):
                mb.cylinder((x + sx, sy * 0.20, 0.022), 0.022, 0.028, "Galvanized", axis="Z", segments=6, smooth=False)
                mb.cylinder((x + sx, sy * 0.20, 0.012), 0.030, 0.012, "DarkSteel", axis="Z", segments=12, smooth=False)
    # yellow/black floor marking plates at both ends
    for sx in (-1, 1):
        x = sx * 3.12
        mb.box((x, 0, 0.004), (0.32, 0.72, 0.010), "DarkSteel", bevel=0.003)
        mb.plane((x, 0, 0.010), 0.30, 0.68, "Chevron", normal="+Z", uv_rect=(0, 0, 0.78, 1.76))
        # rail end stop
        mb.box((sx * 2.98, 0, 0.19), (0.12, 0.36, 0.30), "PaintOrange", bevel=0.025)
        mb.box((sx * 2.90, 0, 0.185), (0.10, 0.28, 0.20), "RubberBlack", bevel=0.03)
        _hazard(mb, (sx * 2.915, 0, 0.09), 0.30, 0.13, normal="-X" if sx < 0 else "+X")
        mb.label_plate((sx * 2.985, 0.19, 0.21), 0.22, 0.15, "WarnMech", normal="-Y", thickness=0.006,
                       backing="PaintLightGray", bevel=0.004)
    obj = L.make_object("FloorRail", mb, parent=root)
    return obj


def _build_base(mb, dual):
    base_half_y = 0.72 if dual else 0.50
    wheel_y = base_half_y + 0.115
    frame_len = 4.52
    # main longitudinal weldments
    for sy in (-1, 1):
        mb.box((0, sy * base_half_y, 0.365), (frame_len, 0.165, 0.34), "PaintGraphite", bevel=0.028, bevel_segs=2)
        # orange accent strip and lower wear edge
        mb.box((0, sy * (base_half_y + 0.092), 0.515), (3.6, 0.026, 0.05), "PaintOrange", bevel=0.008)
        mb.box((0, sy * (base_half_y + 0.088), 0.225), (3.9, 0.035, 0.055), "DarkSteel", bevel=0.008)
        for x in (-1.7, 1.7):
            _hazard(mb, (x, sy * (base_half_y + 0.093), 0.39), 0.28, 0.20, normal="-Y" if sy < 0 else "+Y")
        # lifting / tie-down eyes
        for x in (-2.05, 2.05):
            mb.tube([(x, sy * base_half_y, 0.535), (x, sy * (base_half_y + 0.055), 0.60),
                     (x + 0.006, sy * (base_half_y + 0.055), 0.66), (x + 0.006, sy * base_half_y, 0.64)], 0.017, "SteelBrushed", sides=8)
    # cross members
    for x in (-1.92, -1.15, 0.0, 1.15, 1.92):
        h = 0.34 if x == 0.0 else 0.24
        zc = 0.48 if x == 0.0 else 0.37
        w = 2 * base_half_y + (0.36 if x == 0.0 else 0.20)
        mb.box((x, 0, zc), (0.24 if x != 0.0 else 0.90, w, h), "PaintGraphite", bevel=0.024, bevel_segs=2)
    # central mast support casting / top flange
    mb.box((0, 0, 0.665), (0.95, 2 * base_half_y + 0.44, 0.07), "Galvanized", bevel=0.022, uv_scale=0.85)
    mb.box((0, 0, 0.605), (1.08, 2 * base_half_y + 0.58, 0.055), "PaintOrange", bevel=0.018)
    for sy in (-1, 1):
        for sx in (-1, 1):
            mb.box((sx * 0.42, sy * (base_half_y + 0.19), 0.40), (0.07, 0.07, 0.34), "DarkSteel", bevel=0.01)
            _bolt(mb, (sx * 0.36, sy * (base_half_y + 0.285), 0.40), axis="Y", r=0.016, h=0.022)
    # end bumper assemblies (x = +/- 2.33)
    for sx in (-1, 1):
        ex = sx * 2.32
        mb.box((ex, 0, 0.385), (0.16, 2 * base_half_y + 0.22, 0.34), "PaintYellow", bevel=0.03, bevel_segs=2)
        _hazard(mb, (ex + sx * 0.083, 0, 0.385), 0.30, 0.30, normal="+X" if sx > 0 else "-X")
        for sy in (-1, 1):
            # steel backing plate + rubber buffer
            mb.cylinder((ex + sx * 0.09, sy * (base_half_y * 0.58), 0.39), 0.145, 0.035, "DarkSteel", axis="X", segments=24)
            mb.cylinder((ex + sx * 0.205, sy * (base_half_y * 0.58), 0.39), 0.095, 0.18, "RubberBlack", axis="X", segments=24, r_top=0.075)
            for k in range(3):
                mb.cylinder((ex + sx * (0.15 + k * 0.045), sy * (base_half_y * 0.58), 0.39), 0.100 - k * 0.009, 0.022,
                            "Rubber", axis="X", segments=20)
            mb.box((ex - sx * 0.06, sy * (base_half_y * 0.58), 0.39), (0.10, 0.24, 0.26), "PaintOrange", bevel=0.02)
        for x in (-2.10, 2.10):
            mb.cylinder((x, 0, 0.055), 0.085, 0.42, "RubberBlack", axis="Y", segments=16)
            mb.box((x, 0, 0.075), (0.15, 0.56, 0.06), "PaintOrange", bevel=0.015)
    # travel wheels & guards
    for sx in (-1, 1):
        for sy in (-1, 1):
            wx, wy, wz = sx * 1.56, sy * wheel_y, RAIL_TOP + 0.185
            _wheel(mb, (wx, wy, wz), radius=0.185, width=0.085, axis="Y")
            # bogie bracket / side cheek
            mb.box((wx, sy * (base_half_y + 0.02), 0.32), (0.50, 0.13, 0.23), "PaintGraphite", bevel=0.035, bevel_segs=2)
            mb.cylinder((wx, sy * (base_half_y + 0.10), wz), 0.13, 0.06, "DarkSteel", axis="Y", segments=20)
            _wheel_guard(mb, wx, sy * wheel_y, wz, radius=0.235, thick=0.055, color="PaintYellow")
            # cable / hose from bogie to frame
            mb.tube([(wx - 0.16, sy * (base_half_y + 0.07), 0.36), (wx - 0.15, sy * (base_half_y + 0.10), 0.27),
                     (wx - 0.02, sy * (base_half_y + 0.13), 0.22), (wx + 0.15, sy * (base_half_y + 0.10), 0.27)],
                    0.022, "RubberBlack", sides=8, samples=4)
    # travel drive package on camera-facing (-Y) side near +X
    dy = -base_half_y - 0.13
    mb.box((1.28, dy, 0.46), (0.36, 0.25, 0.33), "PaintGraphite", bevel=0.04, bevel_segs=2)  # gearbox
    mb.cylinder((1.28, dy - 0.127, 0.46), 0.115, 0.032, "PaintOrange", axis="Y", segments=24)
    for k in range(6):
        _bolt(mb, (1.28 + math.cos(k * math.tau / 6) * 0.085, dy - 0.145, 0.46 + math.sin(k * math.tau / 6) * 0.085), axis="Y", r=0.012, h=0.02)
    mb.cylinder((0.87, dy, 0.47), 0.132, 0.52, "PaintGraphite", axis="X", segments=28)
    for k in range(8):
        mb.cylinder((0.68 + k * 0.045, dy, 0.47), 0.150, 0.018, "DarkSteel", axis="X", segments=24)
    mb.cylinder((0.585, dy, 0.47), 0.156, 0.105, "PaintOrange", axis="X", segments=24, r_top=0.13)
    mb.cylinder((0.525, dy, 0.47), 0.10, 0.03, "DarkSteel", axis="X", segments=20)
    mb.box((0.88, dy, 0.335), (0.62, 0.23, 0.07), "PaintLightGray", bevel=0.014)
    mb.label_plate((0.89, dy - 0.121, 0.47), 0.22, 0.105, "WarnElectric", normal="-Y", thickness=0.004, backing="PaintLightGray", bevel=0.002)
    mb.cylinder((1.10, dy, 0.61), 0.055, 0.10, "RubberBlack", axis="Z", segments=16)
    mb.tube([(1.28, dy + 0.02, 0.61), (1.35, dy + 0.06, 0.67), (1.44, -base_half_y + 0.02, 0.60), (1.55, -base_half_y - 0.02, 0.38)],
            0.022, "RubberBlack", sides=8, samples=4)
    # brake actuator
    mb.cylinder((1.54, dy + 0.02, 0.55), 0.065, 0.16, "DarkSteel", axis="X", segments=16)
    mb.cylinder((1.44, dy + 0.02, 0.55), 0.075, 0.05, "PaintYellow", axis="X", segments=16)
    # junction / electrical box at -X on near side
    jx, jz = -0.88, 0.47
    jy = -base_half_y - 0.145
    mb.box((jx, jy, jz), (0.52, 0.23, 0.39), "PaintLightGray", bevel=0.022, bevel_segs=2)
    mb.box((jx + 0.012, jy - 0.121, jz + 0.005), (0.45, 0.014, 0.32), "PaintLightGray", bevel=0.008)
    mb.box((jx + 0.225, jy - 0.135, jz), (0.025, 0.03, 0.11), "DarkSteel", bevel=0.008)
    for k in range(5):
        mb.box((jx - 0.16 + k * 0.04, jy - 0.133, jz + 0.11), (0.018, 0.012, 0.10), "PlasticBlack", bevel=0.002)
    mb.label_plate((jx - 0.08, jy - 0.140, jz - 0.065), 0.21, 0.12, "WarnElectric", normal="-Y", thickness=0.003, backing="PaintLightGray", bevel=0.002)
    mb.cylinder((jx + 0.14, jy - 0.15, jz - 0.03), 0.032, 0.025, "EStopYellow", axis="Y", segments=20)
    mb.cylinder((jx + 0.14, jy - 0.18, jz - 0.03), 0.040, 0.035, "EStopRed", axis="Y", segments=20)
    mb.cylinder((jx + 0.14, jy - 0.20, jz - 0.03), 0.024, 0.012, "EStopRed", axis="Y", segments=20)
    for k, m in enumerate(("LedGreen", "LedBlue", "BeaconAmber")):
        mb.cylinder((jx - 0.12 + k * 0.055, jy - 0.145, jz + 0.155), 0.013, 0.018, m, axis="Y", segments=12)
    for k in range(3):
        mb.cylinder((jx - 0.15 + k * 0.11, jy, jz - 0.205), 0.028, 0.05, "DarkSteel", axis="Z", segments=12)
        mb.tube([(jx - 0.15 + k * 0.11, jy, jz - 0.23), (jx - 0.18 + k * 0.10, jy + 0.05, jz - 0.31),
                 (jx - 0.23 + k * 0.10, jy + 0.12, jz - 0.34)], 0.017, "RubberBlack", sides=7, samples=3)
    # energy chain along the top of the base near side
    ey = -base_half_y + 0.035
    mb.box((-0.20, ey, 0.565), (3.70, 0.20, 0.035), "PaintOrange", bevel=0.008)  # guide tray
    for k in range(25):
        x = -1.95 + k * 0.145
        mb.box((x, ey, 0.60), (0.115, 0.135, 0.075), "PlasticBlack", bevel=0.014)
        mb.box((x + 0.01, ey, 0.642), (0.07, 0.105, 0.016), "PlasticGray", bevel=0.005)
    # laser safety scanners at the corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            px, py, pz = sx * 2.10, sy * (base_half_y + 0.045), 0.58
            mb.box((px, py, pz), (0.14, 0.16, 0.20), "PlasticBlack", bevel=0.025, bevel_segs=2)
            mb.box((px, py, pz + 0.105), (0.15, 0.17, 0.04), "PaintYellow", bevel=0.016)
            mb.cylinder((px + sx * 0.055, py - sy * 0.02, pz), 0.062, 0.10, "SensorGlass", axis="X", segments=20)
            mb.cylinder((px, py + sy * 0.086, pz), 0.055, 0.018, "SensorGlass", axis="Y", segments=20)
            mb.cylinder((px, py, pz + 0.135), 0.012, 0.02, "LedBlue", axis="Z", segments=10)
            mb.label_plate((px, sy * (base_half_y + 0.087), pz + 0.045), 0.10, 0.07, "WarnMech", normal="-Y" if sy < 0 else "+Y",
                           thickness=0.004, backing="PaintYellow", bevel=0.002)
    # applied plates on the central front face
    plate_y = -(base_half_y + 0.20)
    plate_m = "PlateCraneDual" if dual else "PlateCraneSingle"
    mb.label_plate((-0.02, plate_y - 0.004, 0.475), 0.50, 0.33, plate_m, normal="-Y", thickness=0.018, backing="PaintLightGray", bevel=0.008, border=0.0)
    mb.label_plate((0.51, plate_y - 0.004, 0.475), 0.28, 0.185, "BrandAGV", normal="-Y", thickness=0.012, backing="PaintGraphite", bevel=0.006)
    # warning label on far cross member
    mb.label_plate((-0.52, plate_y - 0.004, 0.48), 0.27, 0.16, "WarnPinch", normal="-Y", thickness=0.006, backing="PaintLightGray", bevel=0.003)
    # lifting lugs & top cable entry
    for sx in (-1, 1):
        mb.box((sx * 1.95, -0.12, 0.61), (0.11, 0.20, 0.10), "PaintOrange", bevel=0.02)
    return dict(base_half_y=base_half_y, wheel_y=wheel_y, plate_y=plate_y)


def _build_masts(mb, dual):
    """Returns mast centres / half extents."""
    if dual:
        masts = [(-0.80, 0.18), (0.80, 0.18)]
    else:
        masts = [(0.0, 0.29)]
    hy = MAST_HALF_Y
    body_bottom = 0.70
    body_top = MAST_TOP - 0.02
    body_h = body_top - body_bottom
    zc = (body_bottom + body_top) / 2
    for (cx, hx) in masts:
        # base casting & anchor bolts
        mb.box((cx, 0, 0.700), (2 * hx + 0.26, 0.82, 0.075), "PaintLightGray", bevel=0.024, bevel_segs=2)
        mb.box((cx, 0, 0.755), (2 * hx + 0.12, 0.72, 0.045), "PaintOrange", bevel=0.016)
        n_bx = 4 if dual else 5
        for sy in (-1, 1):
            for k in range(n_bx):
                bx = cx - hx - 0.05 + (2 * hx + 0.10) * k / (n_bx - 1)
                _bolt(mb, (bx, sy * 0.345, 0.745), axis="Z", m="DarkSteel", r=0.020, h=0.030)
        for sy in (-1, 1):
            for sx in (-1, 1):
                _bolt(mb, (cx + sx * (hx + 0.07), sy * 0.19, 0.745), axis="Z", r=0.018, h=0.028)
        # base gussets
        for sy in (-1, 1):
            for sx in (-1, 1):
                g = [(hx + 0.02, 0.77), (hx + 0.25, 0.77), (hx + 0.25, 0.83), (hx + 0.02, 1.05)]
                mb.extrude_profile(g, 0.035, "PaintGraphite", plane="XZ", center=(cx + sx * 0, 0, 0),
                                   rotation=(0, 0, 0)) if False else None
                prof = [(sx * (hx + 0.02), 0.77), (sx * (hx + 0.25), 0.77), (sx * (hx + 0.25), 0.83), (sx * (hx + 0.02), 1.06)]
                mb.extrude_profile(prof, 0.04, "PaintGraphite", plane="XZ", center=(cx, sy * 0.22, 0), bevel=0.008)
                _bolt(mb, (cx + sx * (hx + 0.185), sy * 0.22 + (0.026 if sy > 0 else -0.026), 0.81), axis="Y", r=0.014, h=0.022)
        # main box column
        mb.box((cx, 0, zc), (2 * hx, 2 * hy, body_h), "PaintGraphite", bevel=0.018, bevel_segs=2, uv_scale=0.55)
        # corner wear/trim angles (dark steel) - vertical edge strips
        for sx in (-1, 1):
            for sy in (-1, 1):
                mb.box((cx + sx * (hx - 0.025), sy * (hy - 0.022), zc), (0.075, 0.065, body_h - 0.24),
                       "DarkSteel", bevel=0.012, uv_scale=0.6)
        # central front (-Y) inset spine
        mb.box((cx, -hy - 0.008, zc), (2 * hx * 0.52, 0.03, body_h - 0.6), "DarkSteel", bevel=0.012, uv_scale=0.6)
        # back (+Y) spine
        mb.box((cx, hy + 0.008, zc), (2 * hx * 0.42, 0.028, body_h - 0.6), "PaintLightGray", bevel=0.012, uv_scale=0.6)
        # horizontal stiffener ribs (front face, +X face, -X face)
        rib_zs = [1.95, 3.75, 5.55, 7.35, 9.15, 10.95, 12.75, 14.55, 16.35, 18.15]
        for i, rz in enumerate(rib_zs):
            # front face ribs: keep the encoder strip lane clear
            if dual:
                mb.box((cx + 0.105, -hy - 0.024, rz), (0.16, 0.046, 0.060), "PaintOrange", bevel=0.012)
            else:
                mb.box((-0.140, -hy - 0.024, rz), (0.27, 0.046, 0.060), "PaintOrange", bevel=0.012)
                mb.box((0.247, -hy - 0.024, rz), (0.072, 0.038, 0.052), "DarkSteel", bevel=0.009)
            # +X face ribs: skip the inner face of the left dual mast
            if not dual or cx > 0:
                mb.box((cx + hx + 0.020, -0.03, rz + 0.30), (0.042, 2 * hy * 0.68, 0.058), "PaintOrange", bevel=0.011)
            # -X face ribs: skip the inner face of the right dual mast
            if not dual or cx < 0:
                mb.box((cx - hx - 0.018, 0.0, rz + 0.15), (0.038, 2 * hy * 0.62, 0.055), "DarkSteel", bevel=0.010)
        # bolted splice plates on -Y face every ~2.7 m
        for i, sz in enumerate([4.65, 7.35, 10.05, 12.75, 15.45, 18.50]):
            if dual:
                px, spw = cx + 0.060, 0.215
            else:
                px, spw = -0.100, 0.330
            mb.box((px, -hy - 0.025, sz), (spw, 0.030, 0.23), "PaintLightGray", bevel=0.012)
            for bx in (-0.36, 0.36):
                for bz in (-0.075, 0.075):
                    _bolt(mb, (px + bx * spw, -hy - 0.048, sz + bz), axis="Y", r=0.014, h=0.024)
            mb.box((px, -hy - 0.043, sz), (spw - 0.04, 0.008, 0.022), "PaintOrange", bevel=0.003)
        # +X face splice plates at alternating heights (outer face only on dual right mast)
        if not dual or cx > 0:
            for sz in [5.95, 8.65, 11.35, 14.05, 16.75]:
                mb.box((cx + hx + 0.024, 0.03, sz), (0.028, 2 * hy * 0.72, 0.20), "PaintLightGray", bevel=0.01)
                for by in (-0.20, 0.20):
                    for bz in (-0.06, 0.06):
                        _bolt(mb, (cx + hx + 0.045, by, sz + bz), axis="X", r=0.014, h=0.022)
        # toe protection bollards around the base
        for sy in (-1, 1):
            for sx in (-1, 1):
                bx, by = cx + sx * (hx + 0.095), sy * (hy + 0.075)
                mb.cylinder((bx, by, 0.71), 0.052, 0.52, "PaintYellow", axis="Z", segments=16)
                mb.cylinder((bx, by, 0.975), 0.062, 0.035, "PaintOrange", axis="Z", segments=16)
                mb.cylinder((bx, by, 0.54), 0.075, 0.035, "DarkSteel", axis="Z", segments=16)
                mb.cylinder((bx, by, 0.72), 0.055, 0.09, "Chevron", axis="Z", segments=16, wrap_uv=True, uv_rect=(0, 0, 1, 1))
        # encoder barcode strip on -Y face
        if dual:
            ex_off = -hx * 0.52
            ew = 0.060
        else:
            ex_off = hx * 0.52
            ew = 0.085
        ez0, ez1 = 1.12, 19.00
        ex = cx + ex_off
        mb.box((ex, -hy - 0.030, (ez0 + ez1) / 2), (ew + 0.03, 0.022, ez1 - ez0), "PaintLightGray", bevel=0.008)
        mb.plane((ex, -hy - 0.043, (ez0 + ez1) / 2), ew, ez1 - ez0, "EncoderStrip", normal="-Y")
        for ez in (ez0, ez1):
            mb.box((ex, -hy - 0.048, ez), (ew + 0.055, 0.030, 0.06), "PaintOrange", bevel=0.01)
        # brand board: single mast -Y face (left of encoder lane); dual right mast +X face
        if dual:
            if cx > 0:
                mb.label_plate((cx + hx + 0.085, 0.0, 2.80), 0.54, 0.135, "BrandMast", normal="+X",
                               thickness=0.025, backing="PaintLightGray", bevel=0.008)
        else:
            mb.label_plate((-0.165, -hy - 0.045, 2.80), 0.46, 0.115, "BrandMast", normal="-Y",
                           thickness=0.022, backing="PaintLightGray", bevel=0.007)
        # main lift toothed belt on +X face
        if not dual or cx > 0:
            belt_y = 0.16
            mb.box((cx + hx + 0.030, belt_y, 10.0), (0.036, 0.14, 18.18), "PaintLightGray", bevel=0.010)
            mb.box((cx + hx + 0.050, belt_y, 10.0), (0.018, 0.105, 18.08), "RubberBlack", bevel=0.006)
            for k in range(64):
                mb.box((cx + hx + 0.061, belt_y, 1.06 + k * 0.284), (0.012, 0.09, 0.035), "RubberBlack", bevel=0.003)
            # belt clamps every 2.7 m
            for z in (1.5, 4.2, 6.9, 9.6, 12.3, 15.0, 17.7, 18.9):
                mb.box((cx + hx + 0.060, belt_y, z), (0.05, 0.19, 0.075), "PaintOrange", bevel=0.012)
                for by in (-0.07, 0.07):
                    _bolt(mb, (cx + hx + 0.09, belt_y + by, z), axis="X", r=0.012, h=0.018)
            # vertical energy chain / corrugated cable run on +X face
            cy_chain = -0.125
            mb.box((cx + hx + 0.028, cy_chain, 10.0), (0.03, 0.16, 18.2), "PaintOrange", bevel=0.008)
            mb.box((cx + hx + 0.050, cy_chain, 10.0), (0.052, 0.105, 18.2), "PlasticBlack", bevel=0.008)
            for k in range(72):
                z = 0.98 + k * 0.252
                mb.box((cx + hx + 0.078, cy_chain, z), (0.018, 0.118, 0.038), "PlasticGray", bevel=0.005)
                mb.box((cx + hx + 0.074, cy_chain, z + 0.055), (0.023, 0.125, 0.018), "PlasticBlack", bevel=0.004)
        # conduit pipes on -X face (outer face only for dual left mast)
        if not dual or cx < 0:
            for k, py in enumerate((-0.12, 0.08)):
                px = cx - hx - 0.05 - k * 0.045
                mb.tube([(px, py, 0.80), (px, py, 19.02)], 0.023, "Galvanized", sides=10)
                for z in (1.35, 3.1, 5.2, 7.4, 9.6, 11.8, 14.0, 16.2, 18.4):
                    mb.box((cx - hx - 0.028, py, z), (0.10, 0.085, 0.045), "DarkSteel", bevel=0.012)
                    _bolt(mb, (cx - hx - 0.075, py, z), axis="X", r=0.010, h=0.016)
        # small live status / work light fixtures on the -Y face
        for wz in (1.58, 8.20, 15.0):
            lw = 0.14 if dual else 0.22
            lx = (cx + 0.105 if dual else -0.165)
            mb.box((lx, -hy - 0.032, wz), (lw, 0.065, 0.11), "PaintLightGray", bevel=0.018)
            mb.plane((lx, -hy - 0.068, wz), lw - 0.04, 0.07, "PaintYellow", normal="-Y")
            # the "lens" is tiny and uses WorkLight-ish mat for glow, not the animated WorkLight node
            mb.box((lx, -hy - 0.072, wz), (lw - 0.05, 0.012, 0.055), "WorkLight", bevel=0.006)
        # warning labels near base
        if dual:
            lbl_x = cx + (0.06 if cx > 0 else -0.06)
            mb.label_plate((lbl_x, -hy - 0.046, 1.53), 0.235, 0.132, "WarnMech" if cx > 0 else "WarnElectric",
                           normal="-Y", thickness=0.008, backing="PaintLightGray", bevel=0.004)
        else:
            mb.label_plate((-0.165, -hy - 0.046, 1.53), 0.27, 0.152, "WarnMech", normal="-Y", thickness=0.008,
                           backing="PaintLightGray", bevel=0.004)
        # tall service light / status strip on front face edge
        for z in (3.4, 11.7):
            lx = (cx + 0.155 if dual else -0.165)
            mb.box((lx, -hy - 0.036, z), (0.045, 0.04, 0.42), "PaintLightGray", bevel=0.012)
            mb.box((lx, -hy - 0.060, z), (0.022, 0.018, 0.36), "LedBlue", bevel=0.004)
    return dict(masts=masts, hx=masts[0][1])


def _build_top(mb, dual):
    hy = MAST_HALF_Y
    z0 = 19.10
    if dual:
        # top crosshead joining both masts
        mb.box((0, 0, z0 + 0.015), (2.34, 0.72, 0.12), "PaintLightGray", bevel=0.022)
        mb.box((0, 0, z0 + 0.13), (2.10, 0.50, 0.22), "PaintGraphite", bevel=0.028, bevel_segs=2)
        for sx in (-1, 1):
            mb.box((sx * 1.03, 0, z0 + 0.11), (0.18, 0.68, 0.24), "PaintOrange", bevel=0.026)
            _hazard(mb, (sx * 1.045, -0.345, z0 + 0.10), 0.26, 0.20, normal="-Y" if sx < 0 else "-Y")
            for sy in (-1, 1):
                _bolt(mb, (sx * 0.92, sy * 0.22, z0 + 0.245), axis="Z", r=0.018, h=0.028)
        # side brand plates on crosshead
        mb.label_plate((-0.02, -0.257, z0 + 0.135), 0.62, 0.15, "BrandMast", normal="-Y", thickness=0.015,
                       backing="PaintGraphite", bevel=0.005)
    else:
        mb.box((0, 0, z0 + 0.015), (0.94, 0.84, 0.12), "PaintLightGray", bevel=0.022)
        mb.box((0, 0, z0 + 0.13), (0.74, 0.72, 0.22), "PaintGraphite", bevel=0.028, bevel_segs=2)
        for sy in (-1, 1):
            mb.box((0, sy * 0.385, z0 + 0.11), (0.78, 0.16, 0.24), "PaintOrange", bevel=0.024)
            _hazard(mb, (0, sy * 0.472, z0 + 0.10), 0.64, 0.19, normal="-Y" if sy < 0 else "+Y")
            for sx in (-1, 1):
                _bolt(mb, (sx * 0.29, sy * 0.30, z0 + 0.245), axis="Z", r=0.018, h=0.028)
        mb.label_plate((0, -0.369, z0 + 0.135), 0.55, 0.14, "BrandMast", normal="-Y", thickness=0.015,
                       backing="PaintGraphite", bevel=0.005)
    # overhead guide rail + guide rollers
    mb.box((0, 0, TOP_TOP - 0.04), (2.30, 0.115, 0.08), "SteelBrushed", bevel=0.012)
    mb.box((0, 0, TOP_TOP - 0.006), (2.44, 0.145, 0.022), "DarkSteel", bevel=0.006)
    for sx in (-1, 1):
        for sy in (-1, 1):
            px, py = sx * 0.48, sy * 0.10
            mb.cylinder((px, py, TOP_TOP - 0.112), 0.075, 0.075, "RubberBlack", axis="Z", segments=24)
            mb.cylinder((px, py, TOP_TOP - 0.112), 0.042, 0.10, "SteelBrushed", axis="Z", segments=16)
            mb.box((px, sy * 0.155, TOP_TOP - 0.11), (0.16, 0.045, 0.16), "PaintOrange", bevel=0.014)
            _bolt(mb, (px, sy * 0.185, TOP_TOP - 0.11), axis="Y", r=0.013, h=0.022)
    # lifting lugs at both ends of overhead beam
    for sx in (-1, 1):
        mb.box((sx * 1.06, 0, TOP_TOP - 0.11), (0.10, 0.17, 0.11), "PaintOrange", bevel=0.02)
        for sy in (-0.04, 0.04):
            mb.tube([(sx * 1.06, sy, TOP_TOP - 0.075), (sx * 1.06, sy, TOP_TOP - 0.02),
                     (sx * 1.06, sy * 0.5, TOP_TOP + 0.004), (sx * 1.06, -sy * 0.5, TOP_TOP + 0.004),
                     (sx * 1.06, -sy, TOP_TOP - 0.02), (sx * 1.06, -sy, TOP_TOP - 0.075)], 0.013, "SteelBrushed", sides=8, samples=3)
    # hoist drive package mounted on the front (-Y) side of the top head
    hz = z0 + 0.105
    hy0 = -0.42
    mb.box((0.28, hy0 + 0.10, hz), (0.36, 0.36, 0.30), "PaintGraphite", bevel=0.04, bevel_segs=2)  # gearbox
    mb.cylinder((0.62, hy0, hz), 0.105, 0.36, "PaintGraphite", axis="X", segments=24)
    for k in range(6):
        mb.cylinder((0.47 + k * 0.045, hy0, hz), 0.125, 0.016, "DarkSteel", axis="X", segments=20)
    mb.cylinder((0.83, hy0, hz), 0.13, 0.085, "PaintOrange", axis="X", segments=24, r_top=0.10)
    mb.cylinder((0.89, hy0, hz), 0.07, 0.03, "DarkSteel", axis="X", segments=16)
    mb.box((0.62, hy0, hz - 0.16), (0.44, 0.28, 0.055), "PaintOrange", bevel=0.012)
    for bx in (0.46, 0.78):
        _bolt(mb, (bx, hy0, hz - 0.195), axis="Z", r=0.016, h=0.025)
    # rope drum
    mb.cylinder((-0.32, hy0, hz - 0.025), 0.145, 0.38, "DarkSteel", axis="Y", segments=28)
    for sy in (-0.15, -0.075, 0.0, 0.075, 0.15):
        mb.cylinder((-0.32, hy0 + sy, hz - 0.025), 0.158, 0.020, "SteelBrushed", axis="Y", segments=28)
    for k in range(5):
        mb.cylinder((-0.32, hy0 - 0.12 + k * 0.06, hz - 0.025), 0.150, 0.028, "RubberBlack", axis="Y", segments=28)
    for sy in (-0.215, 0.215):
        mb.cylinder((-0.32, hy0 + sy, hz - 0.025), 0.18, 0.03, "PaintOrange", axis="Y", segments=28)
    # sheave blocks
    for sx in (-0.58, 0.08):
        mb.box((sx, -0.34, z0 + 0.10), (0.15, 0.17, 0.24), "PaintOrange", bevel=0.025)
        mb.cylinder((sx, -0.34, z0 + 0.085), 0.105, 0.07, "SteelBrushed", axis="Y", segments=24)
        mb.cylinder((sx, -0.34, z0 + 0.085), 0.045, 0.115, "DarkSteel", axis="Y", segments=16)
    # cable loop from hoist motor
    mb.tube([(0.90, hy0, hz - 0.04), (1.0, hy0 + 0.05, hz - 0.11), (1.02, -0.20, z0 + 0.12),
             (0.92, -0.18, z0 + 0.19), (0.98, -0.34, z0 + 0.20)], 0.025, "RubberBlack", sides=8, samples=4)
    # lifting eyebolt on top
    mb.cylinder((0.0, 0.0, TOP_TOP - 0.002), 0.018, 0.02, "SteelBrushed", axis="Z", segments=12)
    return


def _build_ladder(mb, dual):
    if dual:
        x_lad = -0.80 - 0.18 - 0.17
        mast_x = -0.80
        hx = 0.18
    else:
        # keep the ladder outside the swept envelope of the carriage
        x_lad = -1.12
        mast_x = 0.0
        hx = 0.29
    y_half = 0.235
    z_bot, z_top = 0.68, 19.06
    # side rails
    for sy in (-1, 1):
        mb.tube([(x_lad, sy * y_half, z_bot), (x_lad, sy * y_half, z_top)], 0.030, "PaintYellow", sides=10)
        # top antislip cap
        mb.sphere((x_lad, sy * y_half, z_top), 0.036, "PaintOrange", segments=14, rings=8)
    # rungs
    z = 0.82
    while z < 18.99:
        mb.cyl_between((x_lad, -y_half, z), (x_lad, y_half, z), 0.017, "SteelBrushed", segments=8)
        z += 0.30
    # stand-off brackets from mast to ladder rails
    mast_face = mast_x - hx
    for bz in (0.95, 3.55, 6.15, 8.75, 11.35, 13.95, 16.55, 18.95):
        span = abs(mast_face - x_lad) + 0.10
        bx_mid = (mast_face + x_lad) / 2
        for sy in (-1, 1):
            mb.box((bx_mid, sy * y_half, bz), (span, 0.06, 0.065), "PaintGraphite", bevel=0.012)
            _bolt(mb, (x_lad + 0.015, sy * y_half, bz), axis="Y", r=0.014, h=0.025)
            _bolt(mb, (mast_face - 0.03, sy * y_half, bz), axis="X", r=0.014, h=0.022)
        mb.box((bx_mid, 0.0, bz + 0.06), (span, 0.075, 0.07), "PaintGraphite", bevel=0.012)
        mb.box((bx_mid, 0.0, bz + 0.02), (span * 0.55, 0.038, 0.04), "PaintOrange", bevel=0.009)
    # cage hoops from z=2.45 to 18.55 every 0.92m
    hoop_zs = []
    z = 2.45
    while z <= 18.56:
        hoop_zs.append(z)
        z += 0.92
    for hz in hoop_zs:
        pts = [
            (x_lad, -y_half, hz),
            (x_lad - 0.09, -0.305, hz),
            (x_lad - 0.56, -0.34, hz),
            (x_lad - 0.71, -0.21, hz),
            (x_lad - 0.71, 0.21, hz),
            (x_lad - 0.56, 0.34, hz),
            (x_lad - 0.09, 0.305, hz),
            (x_lad, y_half, hz),
        ]
        mb.tube(pts, 0.017, "PaintYellow", sides=8, samples=3)
        # joint with the rails: small orange clamp
        for sy in (-1, 1):
            mb.box((x_lad, sy * y_half, hz), (0.085, 0.085, 0.07), "PaintOrange", bevel=0.018)
    # three longitudinal back straps
    for k, py in enumerate((-0.20, 0.0, 0.20)):
        mb.tube([(x_lad - 0.71, py, hoop_zs[0]), (x_lad - 0.71, py, hoop_zs[-1])], 0.013, "PaintYellow", sides=7)
    # top cage closure / back plate
    mb.box((x_lad - 0.60, 0, 19.03), (0.21, 0.52, 0.035), "PaintOrange", bevel=0.012, rotation=(0, 0.18, 0))
    # warning signs on the ladder
    for wz in (1.26, 2.1):
        mb.label_plate((x_lad + 0.10, -0.16 if wz < 1.6 else 0.16, wz), 0.00 + 0.015, 0.36, "WarnMech", normal="-Y",
                       thickness=0.0, backing=None, bevel=0.0) if False else None
    # a sign mounted to mast near ladder access
    mb.label_plate((mast_x - hx * 0.55, -MAST_HALF_Y - 0.042, 1.28), 0.23, 0.13, "WarnMech", normal="-Y",
                   thickness=0.006, backing="PaintLightGray", bevel=0.003)
    # ladder identification plate
    mb.label_plate((mast_x - hx * 0.16, -MAST_HALF_Y - 0.045, 1.35), 0.20, 0.12, "HandlingLabel", normal="-Y",
                   thickness=0.006, backing="PaintLightGray", bevel=0.003)
    return dict(x_ladder=x_lad, hoop_zs=hoop_zs)


def _build_carriage(mb, dual, beacon_builders):
    """Carriage-local coordinates: z=0 at lower frame reference, deck top at ~0.31.
    Fills beacon_builders = {'BeaconRed': (MeshBuilder, (x,y,z)), ...} and returns WorkLight position."""
    deck_half_x = 0.61 if dual else 1.00
    deck_half_y = 1.035
    deck_top = 0.310
    rail_h = 1.18
    # ---------- lower frame / deck ----------
    if dual:
        mb.box((0, 0, 0.255), (2 * deck_half_x, 2 * deck_half_y, 0.112), "PaintGraphite", bevel=0.022, bevel_segs=2)
        mb.plane((0, 0, deck_top + 0.003), 2 * deck_half_x - 0.08, 2 * deck_half_y - 0.08, "DeckPlate", normal="+Z",
                 uv_rect=(0, 0, (2 * deck_half_x - 0.08) * 0.95, (2 * deck_half_y - 0.08) * 0.95))
        # guide wheels riding on the inner mast faces (x = +/-0.62)
        for sx in (-1, 1):
            for z in (0.47, 1.01):
                for sy in (-1, 1):
                    px = sx * 0.553
                    mb.cylinder((px, sy * 0.265, z), 0.063, 0.075, "RubberBlack", axis="Y", segments=20)
                    mb.cylinder((px, sy * 0.265, z), 0.036, 0.105, "SteelBrushed", axis="Y", segments=14)
                    mb.box((sx * 0.575, sy * 0.265, z), (0.11, 0.15, 0.18), "PaintOrange", bevel=0.025, bevel_segs=2)
                    _bolt(mb, (sx * 0.545, sy * (0.265 + 0.085), z), axis="Y", r=0.014, h=0.024)
            # side guide rollers running on mast front/back faces
            for sy in (-1, 1):
                for z in (0.55, 0.93):
                    mb.cylinder((sx * 0.54, sy * 0.365, z), 0.055, 0.065, "RubberBlack", axis="X", segments=18)
                    mb.cylinder((sx * 0.54, sy * 0.365, z), 0.03, 0.095, "SteelBrushed", axis="X", segments=12)
                    mb.box((sx * 0.56, sy * 0.37, z), (0.13, 0.13, 0.16), "PaintGraphite", bevel=0.022)
        # corner gusset plates
        for sx in (-1, 1):
            for sy in (-1, 1):
                mb.box((sx * 0.56, sy * 0.97, 0.31), (0.10, 0.12, 0.22), "PaintOrange", bevel=0.02)
    else:
        # single-mast carriage: U/H shaped deck around the mast
        for sx in (-1, 1):
            mb.box((sx * 0.715, 0, 0.255), (0.57, 2 * deck_half_y, 0.112), "PaintGraphite", bevel=0.022, bevel_segs=2)
            mb.plane((sx * 0.715, 0, deck_top + 0.003), 0.54, 2 * deck_half_y - 0.08, "DeckPlate", normal="+Z",
                     uv_rect=(0, 0, 0.54 * 0.95, (2 * deck_half_y - 0.08) * 0.95))
        # cross-members ahead / behind the mast slot
        for sy in (-1, 1):
            mb.box((0, sy * 0.74, 0.255), (2 * deck_half_x, 0.58, 0.112), "PaintGraphite", bevel=0.022, bevel_segs=2)
            mb.plane((0, sy * 0.74, deck_top + 0.003), 2 * deck_half_x - 0.08, 0.55, "DeckPlate", normal="+Z",
                     uv_rect=(0, 0, (2 * deck_half_x - 0.08) * 0.95, 0.55 * 0.95))
        # front/rear end sills
        for sy in (-1, 1):
            mb.box((0, sy * (deck_half_y + 0.002), 0.18), (2 * deck_half_x + 0.04, 0.105, 0.25), "PaintGraphite", bevel=0.024, bevel_segs=2)
            mb.plane((0, sy * (deck_half_y + 0.057), 0.19), 2 * deck_half_x - 0.12, 0.17, "Chevron",
                     normal="-Y" if sy < 0 else "+Y", uv_rect=(0, 0, 3.1, 0.44))
            mb.box((0, sy * (deck_half_y + 0.060), 0.18), (2 * deck_half_x - 0.10, 0.03, 0.28), "PaintOrange", bevel=0.012)
            mb.box((0, sy * (deck_half_y + 0.075), 0.315), (2 * deck_half_x - 0.16, 0.055, 0.06), "RubberBlack", bevel=0.018)
        # mast guide roller brackets + wheels on single mast
        for sx in (-1, 1):
            for sy in (-1, 1):
                for gz in (0.48, 1.02):
                    mb.box((sx * 0.36, sy * 0.30, gz), (0.26, 0.16, 0.20), "PaintOrange", bevel=0.028, bevel_segs=2)
                    mb.cylinder((sx * 0.345, sy * 0.19, gz), 0.065, 0.09, "RubberBlack", axis="Y", segments=20)
                    mb.cylinder((sx * 0.345, sy * 0.19, gz), 0.036, 0.12, "SteelBrushed", axis="Y", segments=14)
                    _bolt(mb, (sx * 0.345, sy * 0.245, gz + 0.10), axis="Y", r=0.013, h=0.022)
                for gz in (0.55, 0.95):
                    mb.box((0.0, sy * 0.40, gz), (0.14, 0.17, 0.16), "PaintGraphite", bevel=0.022)
                    mb.cylinder((sx * 0.17, sy * 0.365, gz), 0.055, 0.09, "RubberBlack", axis="X", segments=18)
        # visible lower guide frame around the mast at the front end
        mb.box((0, 0.36, 0.105), (0.84, 0.22, 0.11), "PaintGraphite", bevel=0.03, bevel_segs=2)
    # ---------- fork support rails (static carriage) ----------
    for sx in (-1, 1):
        mb.box((sx * 0.40, 0, 0.347), (0.185, 2.08, 0.070), "DarkSteel", bevel=0.012)
        mb.box((sx * 0.40, 0, 0.385), (0.105, 2.06, 0.012), "SteelBrushed", bevel=0.004)
        for sy in (-0.82, -0.28, 0.28, 0.82):
            for k in (-1, 1):
                mb.cylinder((sx * 0.40 + k * 0.062, sy, 0.372), 0.019, 0.045, "SteelBrushed", axis="X", segments=12)
        # fork drive chain-guide rail on the outer sides
        mb.box((sx * 0.51, 0, 0.345), (0.045, 1.86, 0.055), "PaintYellow", bevel=0.01)
    # ---------- safety railings ----------
    rail_x = deck_half_x - 0.02
    for sx in (-1, 1):
        # top & mid rails along Y
        mb.tube([(sx * rail_x, -deck_half_y + 0.02, rail_h), (sx * rail_x, deck_half_y - 0.02, rail_h)], 0.026, "PaintYellow", sides=10)
        mb.tube([(sx * rail_x, -deck_half_y + 0.02, 0.81), (sx * rail_x, deck_half_y - 0.02, 0.81)], 0.021, "PaintYellow", sides=8)
        for py in (-0.97, -0.35, 0.35, 0.97):
            mb.tube([(sx * rail_x, py, 0.315), (sx * rail_x, py, rail_h)], 0.027, "PaintYellow", sides=10)
            mb.box((sx * rail_x, py, 0.335), (0.095, 0.095, 0.045), "PaintOrange", bevel=0.012)
            _bolt(mb, (sx * rail_x, py, 0.365), axis="Z", r=0.012, h=0.018)
        # kick plate along X side
        mb.box((sx * rail_x, 0, 0.375), (0.036, 1.94, 0.13), "PaintOrange", bevel=0.012)
        _hazard(mb, (sx * (rail_x + 0.021), 0, 0.375), 0.32, 0.11, normal="+X" if sx > 0 else "-X")
    for sy in (-1, 1):
        ry = sy * (deck_half_y - 0.015)
        mb.tube([(-rail_x, ry, rail_h), (rail_x, ry, rail_h)], 0.026, "PaintYellow", sides=10)
        mb.tube([(-rail_x, ry, 0.82), (rail_x, ry, 0.82)], 0.021, "PaintYellow", sides=8)
        # center post (behind fork lanes) - keep below top of fork tip path
        if dual:
            posts = (-rail_x, 0.0, rail_x)
        else:
            posts = (-rail_x, rail_x)
        for px in posts:
            mb.tube([(px, ry, 0.315), (px, ry, rail_h)], 0.026, "PaintYellow", sides=10)
            mb.box((px, ry, 0.335), (0.09, 0.09, 0.045), "PaintOrange", bevel=0.012)
        # tie-down rings
        for px in (-0.72, 0.72) if dual else (-0.78, 0.78):
            mb.tube([(px, ry, 0.34), (px + 0.04, ry, 0.30), (px, ry, 0.26), (px - 0.04, ry, 0.30), (px, ry, 0.34)],
                    0.013, "SteelBrushed", sides=8, samples=3)
    # corner orange post bases and caps
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * rail_x, sy * (deck_half_y - 0.015), 0.345), (0.12, 0.12, 0.09), "PaintOrange", bevel=0.022)
            mb.sphere((sx * rail_x, sy * (deck_half_y - 0.015), rail_h + 0.005), 0.037, "PaintOrange", segments=12, rings=8)
    # ---------- fork drive motor under -Y side ----------
    mb.box((-0.42, -0.76, 0.145), (0.32, 0.28, 0.20), "PaintGraphite", bevel=0.035, bevel_segs=2)
    mb.cylinder((-0.66, -0.76, 0.15), 0.095, 0.33, "PaintGraphite", axis="X", segments=24)
    for k in range(5):
        mb.cylinder((-0.53 + k * 0.04, -0.76, 0.15), 0.112, 0.017, "DarkSteel", axis="X", segments=20)
    mb.cylinder((-0.83, -0.76, 0.15), 0.115, 0.08, "PaintOrange", axis="X", segments=22, r_top=0.09)
    mb.cylinder((-0.05, -0.76, 0.15), 0.07, 0.14, "SteelBrushed", axis="Y", segments=18)
    mb.tube([(-0.42, -0.76, 0.25), (-0.38, -0.62, 0.37), (-0.45, -0.38, 0.40), (-0.49, -0.34, 0.52)], 0.024, "RubberBlack", sides=8, samples=4)
    # ---------- electrical cabinet mounted on -Y end ----------
    cab_x = 0.00 if dual else 0.72
    cab_w = 0.40
    cab_y = -deck_half_y - 0.095
    cab_z = 0.69
    mb.box((cab_x, cab_y, cab_z), (cab_w, 0.19, 0.70), "PaintLightGray", bevel=0.025, bevel_segs=2)
    mb.box((cab_x, cab_y - 0.099, cab_z + 0.008), (cab_w - 0.055, 0.02, 0.61), "PaintLightGray", bevel=0.012)
    # hinges & handle
    for hz in (cab_z - 0.22, cab_z + 0.23):
        mb.cylinder((cab_x - cab_w / 2 + 0.005, cab_y - 0.105, hz), 0.015, 0.085, "DarkSteel", axis="Z", segments=12)
    mb.box((cab_x + cab_w / 2 - 0.045, cab_y - 0.12, cab_z + 0.01), (0.03, 0.035, 0.15), "DarkSteel", bevel=0.008)
    # vents
    for k in range(6):
        mb.box((cab_x - 0.02, cab_y - 0.113, cab_z + 0.20 + k * 0.023), (cab_w - 0.17, 0.012, 0.011), "PlasticBlack", bevel=0.002)
    mb.box((cab_x, cab_y - 0.113, cab_z + 0.265), (cab_w - 0.11, 0.014, 0.085), "DarkSteel", bevel=0.009)
    # leds / e-stop on door
    for k, m in enumerate(("LedGreen", "LedBlue", "BeaconAmber")):
        mb.cylinder((cab_x - 0.10 + k * 0.05, cab_y - 0.118, cab_z + 0.14), 0.014, 0.02, m, axis="Y", segments=12)
    mb.cylinder((cab_x + 0.115, cab_y - 0.12, cab_z - 0.03), 0.034, 0.025, "EStopYellow", axis="Y", segments=20)
    mb.cylinder((cab_x + 0.115, cab_y - 0.155, cab_z - 0.03), 0.043, 0.036, "EStopRed", axis="Y", segments=20)
    mb.cylinder((cab_x + 0.115, cab_y - 0.18, cab_z - 0.03), 0.025, 0.014, "EStopRed", axis="Y", segments=16)
    mb.label_plate((cab_x - 0.055, cab_y - 0.128, cab_z - 0.155), 0.24, 0.135, "WarnElectric", normal="-Y",
                   thickness=0.005, backing="PaintLightGray", bevel=0.002)
    mb.label_plate((cab_x - 0.03, cab_y - 0.128, cab_z + 0.045), 0.22, 0.075, "BrandAGV", normal="-Y",
                   thickness=0.004, backing="PaintGraphite", bevel=0.002)
    for k in range(3):
        mb.cylinder((cab_x - 0.11 + k * 0.11, cab_y, cab_z - 0.37), 0.02, 0.055, "DarkSteel", axis="Z", segments=10)
        mb.tube([(cab_x - 0.11 + k * 0.11, cab_y, cab_z - 0.40), (cab_x - 0.14 + k * 0.1, cab_y + 0.035, cab_z - 0.46),
                 (cab_x - 0.24 + k * 0.1, cab_y + 0.09, cab_z - 0.48)], 0.016, "RubberBlack", sides=7, samples=3)
    # secondary small terminal box on +X side / camera side
    if dual:
        bx, by = 0.38, -deck_half_y - 0.040
        mb.box((bx, by, 0.88), (0.30, 0.10, 0.16), "PaintGraphite", bevel=0.018)
        mb.label_plate((bx, by - 0.055, 0.88), 0.17, 0.095, "WarnMech", normal="-Y", thickness=0.004, backing="PaintYellow", bevel=0.002)
    else:
        mb.label_plate((-0.56, -deck_half_y - 0.065, 0.355), 0.24, 0.13, "WarnPinch", normal="-Y", thickness=0.006,
                       backing="PaintLightGray", bevel=0.003)
    # ---------- top-mounted light bar, beacon tower, cables, sensors ----------
    # beacon tower: raised on the +X top rail so the three lenses sit clearly above the guard rails
    rail_top_z = rail_h + 0.026
    bx = rail_x - 0.005
    by = -0.735
    mb.box((bx, by, rail_h - 0.03), (0.14, 0.15, 0.11), "PaintOrange", bevel=0.022)
    mb.cylinder((bx, by, rail_h + 0.07), 0.032, 0.15, "Galvanized", axis="Z", segments=14)
    mb.cylinder((bx, by, 1.245), 0.072, 0.036, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.348), 0.063, 0.020, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.448), 0.063, 0.020, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.538), 0.065, 0.036, "PlasticBlack", axis="Z", segments=20)
    mb.sphere((bx, by, 1.560), 0.058, "PlasticBlack", segments=18, rings=8, scale=(1, 1, 0.55))
    for name, mname, lz in (("BeaconGreen", "BeaconGreen", 1.290), ("BeaconAmber", "BeaconAmber", 1.390), ("BeaconRed", "BeaconRed", 1.490)):
        bm = L.MeshBuilder(name, raw_materials=True)
        bm.cylinder((0, 0, 0), 0.054, 0.082, mname, axis="Z", segments=24)
        bm.cylinder((0, 0, 0.036), 0.044, 0.020, mname, axis="Z", segments=24, r_top=0.026)
        beacon_builders[name] = (bm, (bx, by, lz))
    # small all-round blue status ring under the tower
    mb.cylinder((bx, by, 1.212), 0.046, 0.040, "LedBlue", axis="Z", segments=18)
    # work light on the -Y top rail
    wl_x = -0.30 if dual else -0.34
    wl_y = -deck_half_y - 0.055
    wl_z = rail_h + 0.055
    mb.box((wl_x, wl_y + 0.005, wl_z), (0.67, 0.10, 0.065), "PaintGraphite", bevel=0.018)
    for sx in (-1, 1):
        mb.box((wl_x + sx * 0.29, wl_y + 0.035, wl_z - 0.035), (0.055, 0.07, 0.075), "PaintOrange", bevel=0.012)
    wl = L.MeshBuilder("WorkLight", raw_materials=True)
    wl.box((0, 0, 0), (0.58, 0.036, 0.035), "WorkLight", bevel=0.008)
    # small guard wires in front of work light
    for k in range(7):
        mb.box((wl_x - 0.27 + k * 0.09, wl_y - 0.088, wl_z - 0.027), (0.012, 0.012, 0.060), "SteelBrushed", bevel=0.003)
    # sensor / photo-eye blocks on front corners
    for sx in (-1, 1):
        px, py = sx * (deck_half_x - 0.08), deck_half_y - 0.02
        mb.box((px, py, 0.53), (0.055, 0.075, 0.20), "PlasticBlack", bevel=0.014)
        mb.cylinder((px, py - 0.005, 0.58), 0.021, 0.022, "SensorGlass", axis="Y", segments=14)
        mb.box((px, py, 0.44), (0.035, 0.055, 0.055), "PaintOrange", bevel=0.008)
    # cable / hose loops on the carriage
    mb.tube([(0.12, -0.38, 1.04), (0.24, -0.60, 1.06), (0.15, -0.86, 0.98), (0.26, -1.04, 0.94), (0.31, -1.08, 0.82)],
            0.025, "RubberBlack", sides=8, samples=5)
    mb.tube([(0.18, -0.36, 0.98), (0.30, -0.62, 0.96), (0.38, -0.88, 0.90), (0.40, -1.02, 0.80)],
            0.017, "RubberBlack", sides=8, samples=5)
    mb.tube([(-0.24, -0.39, 0.94), (-0.48, -0.60, 0.84), (-0.62, -0.88, 0.84), (-0.66, -1.01, 0.72)],
            0.02, "RubberBlack", sides=8, samples=5)
    # extra details: junction boxes, toe board label, relay box on +Y end (rear)
    mb.box((0.10, deck_half_y + 0.012, 0.60), (0.38, 0.05, 0.36), "PaintLightGray", bevel=0.015)
    for k in range(4):
        mb.box((0.10, deck_half_y + 0.040, 0.50 + k * 0.045), (0.27, 0.012, 0.018), "PlasticBlack", bevel=0.003)
    # laser positioning sensor near mast (single) / near right edge (dual)
    if not dual:
        mb.box((0.14, -0.385, 0.66), (0.085, 0.085, 0.15), "PaintYellow", bevel=0.016)
        mb.cylinder((0.14, -0.337, 0.68), 0.028, 0.04, "SensorGlass", axis="Y", segments=16)
        mb.box((0.14, -0.44, 0.66), (0.035, 0.03, 0.14), "SteelBrushed", bevel=0.008)
    else:
        mb.box((0.56, -0.70, 0.66), (0.085, 0.085, 0.15), "PaintYellow", bevel=0.016)
        mb.cylinder((0.56, -0.70, 0.74), 0.028, 0.03, "SensorGlass", axis="Z", segments=16)
    # grab handles on cabinet side & carriage
    for sx in (-1, 1):
        hx_ = (deck_half_x - 0.055) * sx
        mb.tube([(hx_, 0.14, 0.74), (hx_ + sx * 0.045, 0.14, 0.78), (hx_ + sx * 0.045, 0.14, 0.96),
                 (hx_, 0.14, 1.00)], 0.015, "PaintYellow", sides=8, samples=3)
        # end reflectors
        mb.box((sx * (deck_half_x + 0.0), -0.92, 0.405), (0.022, 0.11, 0.08), "BeaconAmber", bevel=0.006)
    # small carriage ID plate on front-left of deck
    mb.label_plate((-0.74 if not dual else -0.35, -deck_half_y - 0.015, 0.455), 0.26, 0.155, "PlateCraneDual" if dual else "PlateCraneSingle",
                   normal="-Y", thickness=0.010, backing="PaintLightGray", bevel=0.004)
    return dict(worklight=(wl_x, wl_y - 0.060, wl_z),
                rail_x=rail_x, deck_half_x=deck_half_x, deck_half_y=deck_half_y, beacon_xy=(bx, by))


def _build_fork(mb):
    """Fork geometry in Carriage-local coordinates.  At rest the double-ended tines
    span Blender Y -1.25 .. +1.25 m (glTF Z +1.25 .. -1.25).  Translating the node
    along local Z(gltf) up to +/-1.6 m presents the appropriate side to the rack."""
    for sx in (-1, 1):
        x = sx * 0.40
        for sy in (-1, 1):
            # stage 1 - base section (thick, yellow)
            yc = sy * 0.47
            mb.box((x, yc, 0.4325), (0.148, 0.78, 0.085), "PaintYellow", bevel=0.010, bevel_segs=1)
            mb.box((x, sy * 0.56, 0.478), (0.105, 0.48, 0.010), "DarkSteel", bevel=0.004)
            # side guide lip
            mb.box((x - sx * 0.078, yc, 0.425), (0.014, 0.68, 0.048), "PaintOrange", bevel=0.005)
            # stage 2 - middle section (slightly narrower)
            mb.box((x, sy * 0.875, 0.433), (0.126, 0.36, 0.068), "PaintYellow", bevel=0.009)
            mb.box((x, sy * 0.875, 0.468), (0.088, 0.30, 0.008), "DarkSteel", bevel=0.003)
            # stage 3 - tip section (orange, tapered nose)
            mb.box((x, sy * 1.125, 0.440), (0.104, 0.25, 0.054), "PaintOrange", bevel=0.010, bevel_segs=2)
            mb.box((x, sy * 1.128, 0.468), (0.072, 0.19, 0.010), "RubberBlack", bevel=0.003)
            # rounded tip bumper
            mb.sphere((x, sy * 1.255, 0.440), 0.052, "DarkSteel", segments=16, rings=8, scale=(1.0, 0.55, 0.50))
            mb.box((x, sy * 1.225, 0.440), (0.105, 0.045, 0.055), "RubberBlack", bevel=0.012)
            # stage seams / collars
            for yy, ww in ((0.86, 0.17), (1.00, 0.15)):
                mb.box((x, sy * yy, 0.445), (ww, 0.03, 0.078), "DarkSteel", bevel=0.008)
            # slide shoe blocks (rest on carriage fork rails)
            mb.box((x, sy * 0.34, 0.392), (0.172, 0.24, 0.040), "DarkSteel", bevel=0.010)
            mb.box((x, sy * 0.34, 0.414), (0.135, 0.15, 0.024), "PlasticGray", bevel=0.007)
            # top bolts / grease fittings
            for bx in (-0.045, 0.045):
                _bolt(mb, (x + bx, sy * 0.24, 0.485), axis="Z", r=0.011, h=0.018)
            mb.cylinder((x, sy * 0.58, 0.48), 0.013, 0.035, "SteelBrushed", axis="Z", segments=8)
            # hazard marker on outer face of the tip
            mb.plane((x + sx * 0.0535, sy * 1.11, 0.443), 0.17, 0.036, "Chevron",
                     normal="+X" if sx > 0 else "-X", uv_rect=(0, 0, 1.1, 0.24))
        # central fork nose plug / chain anchor between the two stages
        mb.box((x, 0.0, 0.412), (0.18, 0.22, 0.055), "DarkSteel", bevel=0.012)
        _bolt(mb, (x, 0.0, 0.448), axis="Z", m="PaintYellow", r=0.028, h=0.016)
        for sy in (-1, 1):
            mb.box((x, sy * 0.085, 0.415), (0.16, 0.05, 0.042), "PaintOrange", bevel=0.010)


def build_crane(dual: bool):
    L.clear_scene()
    L.enable_crane_material_optimisation(True)
    tag = "Dual" if dual else "Single"
    root = L.make_empty("CraneDual" if dual else "CraneSingle")
    rail_obj = build_rail(root)
    # Static structure is merged into one mesh to keep the GLB's primitive / draw-call count low.
    # FloorRail stays separate so the scene can hide it if rails are laid out globally.
    struct_mb = L.MeshBuilder("CraneStructure")
    _build_base(struct_mb, dual)
    _build_masts(struct_mb, dual)
    _build_top(struct_mb, dual)
    _build_ladder(struct_mb, dual)
    struct_obj = L.make_object("CraneStructure", struct_mb, parent=root)
    car_mb = L.MeshBuilder("Carriage")
    beacons = {}
    cinfo = _build_carriage(car_mb, dual, beacons)
    carriage = L.make_object("Carriage", car_mb, parent=root, location=(0, 0, CARRIAGE_Z0))
    fork_mb = L.MeshBuilder("Fork")
    _build_fork(fork_mb)
    fork = L.make_object("Fork", fork_mb, parent=carriage, location=(0, 0, 0))
    beacon_objs = {}
    for name in ("BeaconRed", "BeaconAmber", "BeaconGreen"):
        bm, loc = beacons[name]
        beacon_objs[name] = L.make_object(name, bm, parent=carriage, location=loc)
    wl_mb = L.MeshBuilder("WorkLight", raw_materials=True)
    wl_mb.box((0, 0, 0), (0.58, 0.036, 0.035), "WorkLight", bevel=0.008)
    wl = L.make_object("WorkLight", wl_mb, parent=carriage, location=cinfo["worklight"])
    blend_name = "crane_dual" if dual else "crane_single"
    glb = L.MODELS / f"{blend_name}.glb"
    L.export_glb(glb)
    L.save_blend(blend_name)
    L.enable_crane_material_optimisation(False)
    stats = {
        "root": root.name,
        "objects": {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == "MESH"},
        "carriage_initial_gltf": [0.0, CARRIAGE_Z0, 0.0],
        "accessories": {k: tuple(v.location) for k, v in beacon_objs.items()},
    }
    print("CRANE STATS", blend_name, stats)
    return glb


if __name__ == "__main__":
    build_crane(False)
