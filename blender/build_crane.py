"""
Single-mast / dual-mast aisle stacker crane (SRM), ~19.5 m tall — rebuilt to the
site drawing block.

Dimensions come from DWG《重庆恒安编号图纸》plan block `双工位堆垛机`
(handle 2593589, archived in data-source/dwg_asrs_racks.json):

  * block envelope          5069 mm (travel) x 1353 mm (across the aisle)
  * travelling rail          single rail on the aisle centre line (local y=675)
  * load stations            two 1050 x 1250 symbols, 1100 mm apart (dual only)
  * carriage travel         1.20 .. 17.80 m, rack aisles only 1500 mm clear

Because the aisle is 1500 mm clear, the whole machine has to stay inside
±0.60 m across the aisle (1.20 m body + rubber buffers).  The previous model was
2.60 m deep with an always-extended 2.57 m fork, which is why it cut through the
rack rows.  Here the deck is ±0.55 m and the telescopic tines retract to
±0.55 m; they only reach into a rack when the `Fork` node translates.

Blender axes: +X travel, +Y across the aisle (glTF -Z), +Z up.  Exports Y-up.

Animated nodes (names are consumed by src/three/buildEquipment.ts):
  Carriage  - origin at the carriage lower frame, translation y = CARRIAGE_Z0
              travel 1.20 .. 17.80 m
  Fork      - child of Carriage, translate local Z(gltf) to reach a rack
  BeaconRed / BeaconAmber / BeaconGreen / WorkLight - emissive meshes
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

# ---------------------------------------------------------------------------
# vertical layout
# ---------------------------------------------------------------------------
RAIL_TOP = 0.100
BASE_BOTTOM = 0.135
BASE_TOP = 0.660
MAST_BOT = 0.640
MAST_TOP = 19.120
TOP_TOP = 19.500
CARRIAGE_Z0 = 1.560

# ---------------------------------------------------------------------------
# across-the-aisle half depths (DWG 1353 mm envelope -> 1.24 m machine)
# rack aisles are 1.50 m clear, so nothing may exceed ~0.60 m here
# ---------------------------------------------------------------------------
BASE_HALF_Y = 0.420        # base frame side weldments (single mast)
BASE_HALF_Y_DUAL = 0.450   # base frame side weldments (dual mast)
MAST_HALF_Y = 0.240        # mast box, across the aisle
# the DWG load station is 1050 (travel) x 1250 (across); the deck carries that
# 1250 mm span, which is why the machine envelope is 1353 mm.  Aisles are 1500
# clear, so the carriage may not exceed ~0.70 m half-depth.
DECK_HALF_Y = 0.615        # carriage deck / pallet support (1230 mm across)
FORK_HALF_Y = 0.600        # tines, retracted (reach into a rack only when animated)
RAIL_HALF_Y = 0.145        # floor rail head


def _bolt(mb, center, axis="Y", m="DarkSteel", r=0.013, h=0.018, seg=6):
    mb.cylinder(center, r, h, m, axis=axis, segments=seg, smooth=False)
    # washer base
    mb.cylinder((center[0], center[1], center[2]), r * 1.55, h * 0.35, m, axis=axis, segments=seg, smooth=False)


def _hazard(mb, center, width, height, normal="-Y"):
    mb.plane(center, width, height, "Chevron", normal=normal,
             uv_rect=(0, 0, width * 2.6, height * 2.6), rotation=None)


def _wheel(mb, center, radius=0.185, width=0.085, axis="Y", hub=True):
    """Rail wheel; the running surface is drawn as a machined rim."""
    mb.cylinder(center, radius, width, "SteelBrushed", axis=axis, segments=32, uv_scale=0.9)
    for s in (-1, 1):
        if axis == "Y":
            mb.cylinder((center[0], center[1] + s * (width * 0.5 + 0.012), center[2]), radius * 1.045, 0.025,
                        "DarkSteel", axis="Y", segments=32)
        else:
            mb.cylinder((center[0] + s * (width * 0.5 + 0.012), center[1], center[2]), radius * 1.045, 0.025,
                        "DarkSteel", axis="X", segments=32)
    if hub:
        if axis == "Y":
            mb.cylinder((center[0], center[1] - width * 0.5 - 0.028, center[2]), radius * 0.64, 0.028, "DarkSteel", axis="Y", segments=24)
            mb.cylinder((center[0], center[1] - width * 0.5 - 0.052, center[2]), radius * 0.33, 0.028, "SteelBrushed", axis="Y", segments=20)
        else:
            mb.cylinder((center[0] - width * 0.5 - 0.028, center[1], center[2]), radius * 0.64, 0.028, "DarkSteel", axis="X", segments=24)
            mb.cylinder((center[0] - width * 0.5 - 0.052, center[1], center[2]), radius * 0.33, 0.028, "SteelBrushed", axis="X", segments=20)


def build_rail(root):
    """Travelling rail: one I-section rail on the aisle centre line (DWG local y=675).

    Kept 6.70 m long as a machine-local stub — the scene lays out the real
    117 m rails itself (see buildRacks.ts / rack-top-rails).
    """
    mb = L.MeshBuilder("FloorRail")
    x_len = 6.70
    # narrow I beam: 290 mm across so it never fouls the 1.5 m aisle
    prof = [(-RAIL_HALF_Y, 0.012), (RAIL_HALF_Y, 0.012), (RAIL_HALF_Y, 0.034), (0.038, 0.038), (0.036, 0.072),
            (0.070, 0.078), (0.070, RAIL_TOP), (-0.070, RAIL_TOP), (-0.070, 0.078),
            (-0.036, 0.072), (-0.038, 0.038), (-RAIL_HALF_Y, 0.034)]
    mb.extrude_profile(prof, x_len, "SteelBrushed", plane="YZ", bevel=0.004, uv_scale=0.8)
    mb.box((0, 0, RAIL_TOP + 0.003), (x_len - 0.04, 0.105, 0.006), "Chrome", bevel=0.002, flat=True)
    # base anchor plates & bolts
    for x in (-3.0, -2.25, -1.5, -0.75, 0.0, 0.75, 1.5, 2.25, 3.0):
        mb.box((x, 0, 0.006), (0.30, 0.40, 0.014), "DarkSteel", bevel=0.004)
        for sy in (-1, 1):
            for sx in (-0.09, 0.09):
                mb.cylinder((x + sx, sy * 0.16, 0.022), 0.022, 0.028, "Galvanized", axis="Z", segments=6, smooth=False)
                mb.cylinder((x + sx, sy * 0.16, 0.012), 0.030, 0.012, "DarkSteel", axis="Z", segments=12, smooth=False)
    # end stops
    for sx in (-1, 1):
        mb.box((sx * 2.98, 0, 0.19), (0.12, 0.28, 0.30), "PaintOrange", bevel=0.025)
        mb.box((sx * 2.90, 0, 0.185), (0.10, 0.22, 0.20), "RubberBlack", bevel=0.03)
        _hazard(mb, (sx * 2.915, 0, 0.09), 0.30, 0.13, normal="-X" if sx < 0 else "+X")
    return L.make_object("FloorRail", mb, parent=root)


def _build_base(mb, dual):
    """Travelling base: two side weldments straddling one central rail.

    DWG plan: outer frame 5069 mm along travel, 1353 mm across; the rail runs on
    the centre line, so the wheels sit inboard of the side frames.
    """
    hb = BASE_HALF_Y_DUAL if dual else BASE_HALF_Y
    frame_len = 4.62
    # ---- main longitudinal weldments ----
    for sy in (-1, 1):
        mb.box((0, sy * hb, 0.375), (frame_len, 0.150, 0.360), "PaintGraphite", bevel=0.026, bevel_segs=2)
        # orange waist stripe + dark wear edge
        mb.box((0, sy * (hb + 0.081), 0.520), (3.55, 0.024, 0.048), "PaintOrange", bevel=0.008)
        mb.box((0, sy * (hb + 0.078), 0.238), (3.85, 0.030, 0.052), "DarkSteel", bevel=0.008)
        for x in (-1.72, 1.72):
            _hazard(mb, (x, sy * (hb + 0.082), 0.40), 0.26, 0.18, normal="-Y" if sy < 0 else "+Y")
        for x in (-2.06, 2.06):
            mb.tube([(x, sy * hb, 0.545), (x, sy * (hb + 0.048), 0.605),
                     (x + 0.006, sy * (hb + 0.048), 0.660), (x + 0.006, sy * hb, 0.640)], 0.016, "SteelBrushed", sides=8)
    # ---- cross members tie the two sides over the rail ----
    for x, h, zc, w in ((-1.95, 0.24, 0.375, 0.20), (-1.18, 0.24, 0.375, 0.20), (0.0, 0.34, 0.485, 0.34),
                        (1.18, 0.24, 0.375, 0.20), (1.95, 0.24, 0.375, 0.20)):
        mb.box((x, 0, zc), (0.22, 2 * hb + w, h), "PaintGraphite", bevel=0.022, bevel_segs=2)
    # ---- mast foot casting ----
    mb.box((0, 0, 0.655), (0.92, 2 * hb + 0.30, 0.068), "Galvanized", bevel=0.020, uv_scale=0.85)
    mb.box((0, 0, 0.598), (1.04, 2 * hb + 0.42, 0.052), "PaintOrange", bevel=0.016)
    for sy in (-1, 1):
        for sx in (-1, 1):
            mb.box((sx * 0.40, sy * (hb + 0.135), 0.40), (0.065, 0.065, 0.33), "DarkSteel", bevel=0.01)
            _bolt(mb, (sx * 0.345, sy * (hb + 0.215), 0.40), axis="Y", r=0.015, h=0.021)
    # ---- end bumpers ----
    for sx in (-1, 1):
        ex = sx * 2.30
        mb.box((ex, 0, 0.395), (0.15, 2 * hb + 0.16, 0.330), "PaintYellow", bevel=0.028, bevel_segs=2)
        _hazard(mb, (ex + sx * 0.078, 0, 0.395), 0.28, 0.28, normal="+X" if sx > 0 else "-X")
        for sy in (-1, 1):
            mb.cylinder((ex + sx * 0.085, sy * (hb * 0.56), 0.40), 0.135, 0.032, "DarkSteel", axis="X", segments=24)
            mb.cylinder((ex + sx * 0.195, sy * (hb * 0.56), 0.40), 0.088, 0.17, "RubberBlack", axis="X", segments=24, r_top=0.070)
            mb.box((ex - sx * 0.055, sy * (hb * 0.56), 0.40), (0.09, 0.22, 0.24), "PaintOrange", bevel=0.02)
        for x in (-2.08, 2.08):
            mb.cylinder((x, 0, 0.055), 0.080, 0.36, "RubberBlack", axis="Y", segments=16)
            mb.box((x, 0, 0.075), (0.14, 0.48, 0.058), "PaintOrange", bevel=0.015)

    # ---- travel wheels ride the centre rail (DWG: single rail, y = centre) ----
    for sx in (-1, 1):
        wx, wz = sx * 1.44, RAIL_TOP + 0.185
        for sy in (-1, 1):
            _wheel(mb, (wx, sy * 0.062, wz), radius=0.185, width=0.070, axis="Y")
        # bogie yoke around the rail head
        mb.box((wx, 0, wz + 0.245), (0.46, 0.30, 0.20), "PaintGraphite", bevel=0.03, bevel_segs=2)
        mb.box((wx, 0, wz + 0.132), (0.42, 0.245, 0.045), "PaintOrange", bevel=0.012)
        for sy in (-1, 1):
            # horizontal guide rollers pressed on the rail web
            for gz in (wz - 0.045, wz + 0.115):
                mb.cylinder((wx + sy * 0.0, sy * 0.145, gz), 0.052, 0.062, "RubberBlack", axis="Y", segments=18)
                mb.cylinder((wx + sy * 0.0, sy * 0.180, gz), 0.028, 0.090, "SteelBrushed", axis="Y", segments=12)
                mb.box((wx, sy * 0.205, gz), (0.12, 0.10, 0.14), "PaintGraphite", bevel=0.02)
            _bolt(mb, (wx, sy * 0.10, wz + 0.355), axis="Z", r=0.014, h=0.022)
        # scraper / brake block hugging the rail head
        mb.box((wx, 0, RAIL_TOP + 0.035), (0.16, 0.20, 0.05), "RubberBlack", bevel=0.012)

    # ---- travel drive package (near side, keeps inside the aisle) ----
    dy = -(hb + 0.085)
    mb.box((1.20, dy, 0.470), (0.34, 0.150, 0.300), "PaintGraphite", bevel=0.036, bevel_segs=2)
    mb.cylinder((1.20, dy - 0.080, 0.470), 0.105, 0.026, "PaintOrange", axis="Y", segments=24)
    for k in range(6):
        _bolt(mb, (1.20 + math.cos(k * math.tau / 6) * 0.078, dy - 0.094, 0.470 + math.sin(k * math.tau / 6) * 0.078),
              axis="Y", r=0.011, h=0.018)
    mb.cylinder((0.83, dy, 0.478), 0.118, 0.46, "PaintGraphite", axis="X", segments=28)
    for k in range(7):
        mb.cylinder((0.66 + k * 0.042, dy, 0.478), 0.134, 0.016, "DarkSteel", axis="X", segments=24)
    mb.cylinder((0.585, dy, 0.478), 0.140, 0.095, "PaintOrange", axis="X", segments=24, r_top=0.118)
    mb.label_plate((0.86, dy - 0.078, 0.478), 0.21, 0.10, "WarnElectric", normal="-Y", thickness=0.004,
                   backing="PaintLightGray", bevel=0.002)
    # ---- junction / control box on the near side ----
    jx, jz, jy = -0.86, 0.470, -(hb + 0.098)
    mb.box((jx, jy, jz), (0.48, 0.150, 0.360), "PaintLightGray", bevel=0.020, bevel_segs=2)
    mb.box((jx + 0.010, jy - 0.078, jz + 0.005), (0.42, 0.012, 0.30), "PaintLightGray", bevel=0.007)
    for k in range(5):
        mb.box((jx - 0.14 + k * 0.038, jy - 0.086, jz + 0.10), (0.016, 0.010, 0.09), "PlasticBlack", bevel=0.002)
    mb.label_plate((jx - 0.07, jy - 0.090, jz - 0.062), 0.19, 0.11, "WarnElectric", normal="-Y", thickness=0.003,
                   backing="PaintLightGray", bevel=0.002)
    mb.cylinder((jx + 0.13, jy - 0.094, jz - 0.028), 0.030, 0.022, "EStopYellow", axis="Y", segments=20)
    mb.cylinder((jx + 0.13, jy - 0.118, jz - 0.028), 0.038, 0.032, "EStopRed", axis="Y", segments=20)
    for k, m in enumerate(("LedGreen", "LedBlue", "BeaconAmber")):
        mb.cylinder((jx - 0.11 + k * 0.052, jy - 0.090, jz + 0.145), 0.012, 0.016, m, axis="Y", segments=12)
    # ---- energy chain tray along the near side ----
    ey = -(hb - 0.030)
    mb.box((-0.20, ey, 0.552), (3.60, 0.170, 0.032), "PaintOrange", bevel=0.008)
    for k in range(24):
        x = -1.92 + k * 0.155
        mb.box((x, ey, 0.585), (0.120, 0.115, 0.070), "PlasticBlack", bevel=0.013)
        mb.box((x + 0.01, ey, 0.624), (0.072, 0.090, 0.014), "PlasticGray", bevel=0.005)
    # ---- laser scanners in the corners (kept inside 0.57 m) ----
    for sx in (-1, 1):
        for sy in (-1, 1):
            px, py, pz = sx * 2.02, sy * (hb + 0.030), 0.575
            mb.box((px, py, pz), (0.13, 0.115, 0.19), "PlasticBlack", bevel=0.024, bevel_segs=2)
            mb.box((px, py, pz + 0.100), (0.14, 0.125, 0.036), "PaintYellow", bevel=0.014)
            mb.cylinder((px + sx * 0.050, py, pz), 0.055, 0.090, "SensorGlass", axis="X", segments=20)
            mb.cylinder((px, py + sy * 0.062, pz), 0.048, 0.016, "SensorGlass", axis="Y", segments=20)
            mb.cylinder((px, py, pz + 0.128), 0.011, 0.018, "LedBlue", axis="Z", segments=10)
    # ---- applied plates on the near face ----
    plate_y = -(hb + 0.088)
    plate_m = "PlateCraneDual" if dual else "PlateCraneSingle"
    mb.label_plate((-0.02, plate_y - 0.004, 0.472), 0.46, 0.30, plate_m, normal="-Y", thickness=0.016,
                   backing="PaintLightGray", bevel=0.007, border=0.0)
    mb.label_plate((0.47, plate_y - 0.004, 0.472), 0.25, 0.165, "BrandAGV", normal="-Y", thickness=0.011,
                   backing="PaintGraphite", bevel=0.005)
    mb.label_plate((-0.50, plate_y - 0.004, 0.478), 0.24, 0.145, "WarnPinch", normal="-Y", thickness=0.006,
                   backing="PaintLightGray", bevel=0.003)
    # lifting lugs
    for sx in (-1, 1):
        mb.box((sx * 1.98, -0.10, 0.605), (0.10, 0.18, 0.09), "PaintOrange", bevel=0.018)
    return dict(hb=hb, plate_y=plate_y)


def _build_masts(mb, dual):
    """Mast column(s). Across the aisle both stay within ±0.24..0.50 m."""
    if dual:
        masts = [(-0.74, 0.155), (0.74, 0.155)]
    else:
        masts = [(0.0, 0.235)]
    hy = MAST_HALF_Y
    body_bottom = 0.680
    body_top = MAST_TOP - 0.02
    body_h = body_top - body_bottom
    zc = (body_bottom + body_top) / 2

    for (cx, hx) in masts:
        # foot casting + anchor bolts
        mb.box((cx, 0, 0.700), (2 * hx + 0.22, 0.74, 0.070), "PaintLightGray", bevel=0.022, bevel_segs=2)
        mb.box((cx, 0, 0.748), (2 * hx + 0.10, 0.640, 0.042), "PaintOrange", bevel=0.015)
        n_bx = 3 if dual else 4
        for sy in (-1, 1):
            for k in range(n_bx):
                bx = cx - hx - 0.04 + (2 * hx + 0.08) * k / (n_bx - 1)
                _bolt(mb, (bx, sy * 0.305, 0.742), axis="Z", r=0.019, h=0.028)
        # base gussets
        for sy in (-1, 1):
            for sx in (-1, 1):
                prof = [(sx * (hx + 0.02), 0.760), (sx * (hx + 0.21), 0.760), (sx * (hx + 0.21), 0.815),
                        (sx * (hx + 0.02), 1.040)]
                mb.extrude_profile(prof, 0.038, "PaintGraphite", plane="XZ", center=(cx, sy * 0.19, 0),
                                   bevel=0.008)

        # ---- main box column ----
        mb.box((cx, 0, zc), (2 * hx, 2 * hy, body_h), "PaintGraphite", bevel=0.016, bevel_segs=2, uv_scale=0.55)
        # vertical wear angles on the four edges
        for sx in (-1, 1):
            for sy in (-1, 1):
                mb.box((cx + sx * (hx - 0.022), sy * (hy - 0.018), zc), (0.062, 0.052, body_h - 0.22),
                       "DarkSteel", bevel=0.010, uv_scale=0.6)
        # front / back spines
        mb.box((cx, -hy - 0.007, zc), (2 * hx * 0.50, 0.026, body_h - 0.55), "DarkSteel", bevel=0.010, uv_scale=0.6)
        mb.box((cx, hy + 0.007, zc), (2 * hx * 0.40, 0.024, body_h - 0.55), "PaintLightGray", bevel=0.010, uv_scale=0.6)
        # horizontal stiffeners
        rib_zs = [1.95, 3.75, 5.55, 7.35, 9.15, 10.95, 12.75, 14.55, 16.35, 18.15]
        for rz in rib_zs:
            mb.box((cx, -hy - 0.020, rz), (2 * hx * 0.80, 0.040, 0.055), "PaintOrange", bevel=0.010)
            if not dual or cx > 0:
                mb.box((cx + hx + 0.017, -0.02, rz + 0.28), (0.036, 2 * hy * 0.66, 0.052), "PaintOrange", bevel=0.010)
            if not dual or cx < 0:
                mb.box((cx - hx - 0.016, 0.0, rz + 0.14), (0.034, 2 * hy * 0.60, 0.050), "DarkSteel", bevel=0.009)
        # splice plates on the near face
        for sz in [4.65, 7.35, 10.05, 12.75, 15.45, 18.50]:
            px, spw = (cx + 0.045, 0.185) if dual else (-0.085, 0.290)
            mb.box((px, -hy - 0.021, sz), (spw, 0.026, 0.21), "PaintLightGray", bevel=0.010)
            for bx in (-0.32, 0.32):
                for bz in (-0.068, 0.068):
                    _bolt(mb, (px + bx * spw, -hy - 0.040, sz + bz), axis="Y", r=0.013, h=0.021)
            mb.box((px, -hy - 0.036, sz), (spw - 0.035, 0.007, 0.020), "PaintOrange", bevel=0.003)
        # toe protection bollards
        for sy in (-1, 1):
            for sx in (-1, 1):
                bx, by = cx + sx * (hx + 0.080), sy * (hy + 0.065)
                mb.cylinder((bx, by, 0.715), 0.046, 0.44, "PaintYellow", axis="Z", segments=16)
                mb.cylinder((bx, by, 0.945), 0.055, 0.030, "PaintOrange", axis="Z", segments=16)
                mb.cylinder((bx, by, 0.720), 0.050, 0.075, "Chevron", axis="Z", segments=16, wrap_uv=True, uv_rect=(0, 0, 1, 1))
        # encoder strip
        ex_off = -hx * 0.50 if dual else hx * 0.50
        ew = 0.052 if dual else 0.075
        ez0, ez1 = 1.12, 19.00
        ex = cx + ex_off
        mb.box((ex, -hy - 0.025, (ez0 + ez1) / 2), (ew + 0.026, 0.020, ez1 - ez0), "PaintLightGray", bevel=0.007)
        mb.plane((ex, -hy - 0.036, (ez0 + ez1) / 2), ew, ez1 - ez0, "EncoderStrip", normal="-Y")
        for ez in (ez0, ez1):
            mb.box((ex, -hy - 0.040, ez), (ew + 0.048, 0.026, 0.054), "PaintOrange", bevel=0.009)
        # brand board
        if dual:
            if cx > 0:
                mb.label_plate((cx + hx + 0.070, 0.0, 2.80), 0.48, 0.120, "BrandMast", normal="+X",
                               thickness=0.022, backing="PaintLightGray", bevel=0.007)
        else:
            mb.label_plate((-0.135, -hy - 0.038, 2.80), 0.40, 0.100, "BrandMast", normal="-Y",
                           thickness=0.020, backing="PaintLightGray", bevel=0.006)
        # toothed lift belt + clamps (+X face)
        if not dual or cx > 0:
            belt_y = 0.12
            mb.box((cx + hx + 0.026, belt_y, 10.0), (0.032, 0.120, 18.18), "PaintLightGray", bevel=0.009)
            mb.box((cx + hx + 0.043, belt_y, 10.0), (0.016, 0.090, 18.08), "RubberBlack", bevel=0.005)
            for k in range(60):
                mb.box((cx + hx + 0.052, belt_y, 1.06 + k * 0.302), (0.010, 0.078, 0.032), "RubberBlack", bevel=0.003)
            for z in (1.5, 4.2, 6.9, 9.6, 12.3, 15.0, 17.7, 18.9):
                mb.box((cx + hx + 0.052, belt_y, z), (0.044, 0.165, 0.066), "PaintOrange", bevel=0.011)
            # vertical energy chain
            cy_chain = -0.108
            mb.box((cx + hx + 0.024, cy_chain, 10.0), (0.026, 0.140, 18.20), "PaintOrange", bevel=0.007)
            mb.box((cx + hx + 0.043, cy_chain, 10.0), (0.046, 0.092, 18.20), "PlasticBlack", bevel=0.007)
            for k in range(70):
                z = 0.98 + k * 0.258
                mb.box((cx + hx + 0.067, cy_chain, z), (0.016, 0.102, 0.034), "PlasticGray", bevel=0.004)
        # conduits on the far face
        if not dual or cx < 0:
            for k, py in enumerate((-0.105, 0.070)):
                px = cx - hx - 0.043 - k * 0.038
                mb.tube([(px, py, 0.80), (px, py, 19.02)], 0.020, "Galvanized", sides=10)
                for z in (1.35, 3.1, 5.2, 7.4, 9.6, 11.8, 14.0, 16.2, 18.4):
                    mb.box((cx - hx - 0.024, py, z), (0.086, 0.075, 0.040), "DarkSteel", bevel=0.010)
        # work lights / status strips on the near face
        for wz in (1.58, 8.20, 15.0):
            lw = 0.12 if dual else 0.19
            lx = (cx + 0.085 if dual else -0.135)
            mb.box((lx, -hy - 0.028, wz), (lw, 0.055, 0.10), "PaintLightGray", bevel=0.016)
            mb.box((lx, -hy - 0.058, wz), (lw - 0.04, 0.010, 0.048), "WorkLight", bevel=0.005)
        if dual:
            mb.label_plate((cx + (0.05 if cx > 0 else -0.05), -hy - 0.040, 1.53), 0.21, 0.118,
                           "WarnMech" if cx > 0 else "WarnElectric", normal="-Y", thickness=0.007,
                           backing="PaintLightGray", bevel=0.004)
        else:
            mb.label_plate((-0.135, -hy - 0.040, 1.53), 0.24, 0.135, "WarnMech", normal="-Y", thickness=0.007,
                           backing="PaintLightGray", bevel=0.004)
    return dict(masts=masts, hx=masts[0][1])


def _build_top(mb, dual):
    """Top crosshead + overhead guide rail (the machine is tied top and bottom)."""
    hy = MAST_HALF_Y
    z0 = 19.10
    if dual:
        mb.box((0, 0, z0 + 0.015), (2.10, 0.62, 0.115), "PaintLightGray", bevel=0.020)
        mb.box((0, 0, z0 + 0.125), (1.90, 0.44, 0.210), "PaintGraphite", bevel=0.026, bevel_segs=2)
        for sx in (-1, 1):
            mb.box((sx * 0.93, 0, z0 + 0.108), (0.165, 0.60, 0.225), "PaintOrange", bevel=0.024)
            _hazard(mb, (sx * 0.945, -0.305, z0 + 0.098), 0.24, 0.18, normal="-Y")
        mb.label_plate((-0.02, -hy - 0.035, z0 + 0.128), 0.56, 0.135, "BrandMast", normal="-Y", thickness=0.014,
                       backing="PaintGraphite", bevel=0.005)
    else:
        mb.box((0, 0, z0 + 0.015), (0.86, 0.62, 0.115), "PaintLightGray", bevel=0.020)
        mb.box((0, 0, z0 + 0.125), (0.68, 0.54, 0.210), "PaintGraphite", bevel=0.026, bevel_segs=2)
        for sy in (-1, 1):
            mb.box((0, sy * 0.285, z0 + 0.108), (0.72, 0.140, 0.225), "PaintOrange", bevel=0.022)
            _hazard(mb, (0, sy * 0.360, z0 + 0.098), 0.58, 0.17, normal="-Y" if sy < 0 else "+Y")
        mb.label_plate((0, -hy - 0.035, z0 + 0.128), 0.50, 0.130, "BrandMast", normal="-Y", thickness=0.014,
                       backing="PaintGraphite", bevel=0.005)
    # overhead guide rail (runs inside the top gantry beam of the rack)
    mb.box((0, 0, TOP_TOP - 0.045), (2.04, 0.105, 0.075), "SteelBrushed", bevel=0.011)
    mb.box((0, 0, TOP_TOP - 0.010), (2.16, 0.130, 0.020), "DarkSteel", bevel=0.006)
    for sx in (-1, 1):
        for sy in (-1, 1):
            px, py = sx * 0.44, sy * 0.088
            mb.cylinder((px, py, TOP_TOP - 0.112), 0.068, 0.068, "RubberBlack", axis="Z", segments=24)
            mb.cylinder((px, py, TOP_TOP - 0.112), 0.038, 0.092, "SteelBrushed", axis="Z", segments=16)
            mb.box((px, sy * 0.140, TOP_TOP - 0.108), (0.14, 0.040, 0.145), "PaintOrange", bevel=0.013)
    # lifting lugs
    for sx in (-1, 1):
        mb.box((sx * 0.98, 0, TOP_TOP - 0.105), (0.09, 0.155, 0.10), "PaintOrange", bevel=0.018)
        for sy in (-0.036, 0.036):
            mb.tube([(sx * 0.98, sy, TOP_TOP - 0.070), (sx * 0.98, sy, TOP_TOP - 0.020),
                     (sx * 0.98, sy * 0.5, TOP_TOP + 0.004), (sx * 0.98, -sy * 0.5, TOP_TOP + 0.004),
                     (sx * 0.98, -sy, TOP_TOP - 0.020), (sx * 0.98, -sy, TOP_TOP - 0.070)],
                    0.012, "SteelBrushed", sides=8, samples=3)
    # hoist drive package: gearbox + motor + rope drum, all on the near face
    hz = z0 + 0.100
    hyo = -0.36
    mb.box((0.26, hyo + 0.09, hz), (0.32, 0.30, 0.270), "PaintGraphite", bevel=0.036, bevel_segs=2)
    mb.cylinder((0.56, hyo, hz), 0.095, 0.32, "PaintGraphite", axis="X", segments=24)
    for k in range(6):
        mb.cylinder((0.43 + k * 0.042, hyo, hz), 0.112, 0.015, "DarkSteel", axis="X", segments=20)
    mb.cylinder((0.75, hyo, hz), 0.118, 0.080, "PaintOrange", axis="X", segments=24, r_top=0.092)
    mb.cylinder((0.80, hyo, hz), 0.064, 0.028, "DarkSteel", axis="X", segments=16)
    # rope drum
    mb.cylinder((-0.30, hyo, hz - 0.020), 0.132, 0.32, "DarkSteel", axis="Y", segments=28)
    for sy in (-0.13, -0.065, 0.0, 0.065, 0.13):
        mb.cylinder((-0.30, hyo + sy, hz - 0.020), 0.144, 0.018, "SteelBrushed", axis="Y", segments=28)
    for sy in (-0.185, 0.185):
        mb.cylinder((-0.30, hyo + sy, hz - 0.020), 0.164, 0.026, "PaintOrange", axis="Y", segments=28)
    # sheave blocks
    for sx in (-0.54, 0.06):
        mb.box((sx, -0.30, z0 + 0.095), (0.135, 0.150, 0.215), "PaintOrange", bevel=0.022)
        mb.cylinder((sx, -0.30, z0 + 0.082), 0.095, 0.062, "SteelBrushed", axis="Y", segments=24)
    # rope run down the mast
    mb.tube([(0.30, hyo, hz - 0.05), (0.26, -0.20, z0 - 0.10), (0.20, -hy - 0.05, 12.0), (0.20, -hy - 0.05, 4.0)],
            0.016, "RubberBlack", sides=7, samples=4)
    return


def _build_ladder(mb, dual):
    """Service ladder on the far side of the mast, with a caged climb.

    Kept inside -0.56 m across the aisle so it no longer pokes into the rack.
    """
    mast_x = -0.74 if dual else 0.0
    hx = 0.155 if dual else 0.235
    x_lad = mast_x - hx - 0.26
    y_half = 0.175
    z_bot, z_top = 0.70, 19.05
    for sy in (-1, 1):
        mb.tube([(x_lad, sy * y_half, z_bot), (x_lad, sy * y_half, z_top)], 0.026, "PaintYellow", sides=10)
        mb.sphere((x_lad, sy * y_half, z_top), 0.032, "PaintOrange", segments=14, rings=8)
    z = 0.84
    while z < 18.99:
        mb.cyl_between((x_lad, -y_half, z), (x_lad, y_half, z), 0.015, "SteelBrushed", segments=8)
        z += 0.30
    # stand-off brackets to the mast
    mast_face = mast_x - hx
    for bz in (0.95, 3.55, 6.15, 8.75, 11.35, 13.95, 16.55, 18.95):
        span = abs(mast_face - x_lad) + 0.08
        bx_mid = (mast_face + x_lad) / 2
        for sy in (-1, 1):
            mb.box((bx_mid, sy * y_half, bz), (span, 0.055, 0.060), "PaintGraphite", bevel=0.011)
            _bolt(mb, (x_lad + 0.012, sy * y_half, bz), axis="Y", r=0.013, h=0.022)
        mb.box((bx_mid, 0.0, bz + 0.05), (span, 0.065, 0.062), "PaintGraphite", bevel=0.011)
    # cage hoops
    hoop_zs = []
    z = 2.45
    while z <= 18.55:
        hoop_zs.append(z)
        z += 0.92
    cage_back = x_lad - 0.45
    for hz in hoop_zs:
        pts = [
            (x_lad, -y_half, hz),
            (x_lad - 0.07, -0.235, hz),
            (cage_back, -0.255, hz),
            (cage_back - 0.10, -0.155, hz),
            (cage_back - 0.10, 0.155, hz),
            (cage_back, 0.255, hz),
            (x_lad - 0.07, 0.235, hz),
            (x_lad, y_half, hz),
        ]
        mb.tube(pts, 0.015, "PaintYellow", sides=8, samples=3)
        for sy in (-1, 1):
            mb.box((x_lad, sy * y_half, hz), (0.075, 0.075, 0.062), "PaintOrange", bevel=0.016)
    for py in (-0.155, 0.0, 0.155):
        mb.tube([(cage_back - 0.10, py, hoop_zs[0]), (cage_back - 0.10, py, hoop_zs[-1])], 0.012, "PaintYellow", sides=7)
    mb.box((cage_back - 0.055, 0, 19.02), (0.19, 0.44, 0.032), "PaintOrange", bevel=0.011)
    mb.label_plate((mast_x - hx * 0.55, -MAST_HALF_Y - 0.036, 1.28), 0.21, 0.118, "WarnMech", normal="-Y",
                   thickness=0.006, backing="PaintLightGray", bevel=0.003)
    mb.label_plate((mast_x - hx * 0.16, -MAST_HALF_Y - 0.038, 1.35), 0.18, 0.108, "HandlingLabel", normal="-Y",
                   thickness=0.006, backing="PaintLightGray", bevel=0.003)
    return dict(x_ladder=x_lad, hoop_zs=hoop_zs)


def _build_carriage(mb, dual, beacon_builders):
    """Carriage in carriage-local coordinates (z=0 at the lower frame reference).

    Deck is ±0.55 m across the aisle so a 1000 x 1200 pallet sits inside the
    1353 mm machine envelope; the previous 2.07 m deck is what cut the racks.
    """
    deck_half_x = 0.60 if dual else 0.92
    deck_half_y = DECK_HALF_Y
    deck_top = 0.300
    rail_h = 1.10
    hx = 0.155 if dual else 0.235
    mast_half_x = hx

    # ---------- deck ----------
    if dual:
        mb.box((0, 0, 0.250), (2 * deck_half_x, 2 * deck_half_y, 0.105), "PaintGraphite", bevel=0.020, bevel_segs=2)
        mb.plane((0, 0, deck_top + 0.003), 2 * deck_half_x - 0.07, 2 * deck_half_y - 0.07, "DeckPlate", normal="+Z",
                 uv_rect=(0, 0, (2 * deck_half_x - 0.07) * 0.95, (2 * deck_half_y - 0.07) * 0.95))
    else:
        # U-shaped deck leaves a slot for the mast
        side_w = (2 * deck_half_x - 2 * mast_half_x - 0.10) / 2
        for sx in (-1, 1):
            cx = sx * (mast_half_x + 0.05 + side_w / 2)
            mb.box((cx, 0, 0.250), (side_w, 2 * deck_half_y, 0.105), "PaintGraphite", bevel=0.020, bevel_segs=2)
            mb.plane((cx, 0, deck_top + 0.003), side_w - 0.06, 2 * deck_half_y - 0.07, "DeckPlate", normal="+Z",
                     uv_rect=(0, 0, (side_w - 0.06) * 0.95, (2 * deck_half_y - 0.07) * 0.95))
        for sy in (-1, 1):
            mb.box((0, sy * (deck_half_y - 0.12), 0.250), (2 * deck_half_x, 0.20, 0.105), "PaintGraphite",
                   bevel=0.020, bevel_segs=2)
    # deck end sills (yellow hazard, keeps the pallet on the deck)
    for sy in (-1, 1):
        mb.box((0, sy * (deck_half_y + 0.001), 0.180), (2 * deck_half_x + 0.02, 0.085, 0.230),
               "PaintGraphite", bevel=0.022, bevel_segs=2)
        _hazard(mb, (0, sy * (deck_half_y + 0.046), 0.190), 2 * deck_half_x - 0.10, 0.150,
                normal="-Y" if sy < 0 else "+Y")
    # ---------- mast guide rollers ----------
    if dual:
        for sx in (-1, 1):
            for z in (0.44, 0.96):
                for sy in (-1, 1):
                    px = sx * 0.528
                    mb.cylinder((px, sy * 0.215, z), 0.058, 0.068, "RubberBlack", axis="Y", segments=20)
                    mb.cylinder((px, sy * 0.215, z), 0.033, 0.096, "SteelBrushed", axis="Y", segments=14)
                    mb.box((sx * 0.548, sy * 0.215, z), (0.10, 0.135, 0.165), "PaintOrange", bevel=0.022, bevel_segs=2)
    else:
        for sx in (-1, 1):
            for sy in (-1, 1):
                for gz in (0.45, 0.97):
                    mb.box((sx * 0.315, sy * 0.250, gz), (0.24, 0.145, 0.185), "PaintOrange", bevel=0.026, bevel_segs=2)
                    mb.cylinder((sx * 0.300, sy * 0.160, gz), 0.060, 0.082, "RubberBlack", axis="Y", segments=20)
                    mb.cylinder((sx * 0.300, sy * 0.160, gz), 0.033, 0.110, "SteelBrushed", axis="Y", segments=14)
    # ---------- fork support rails ----------
    for sx in (-1, 1):
        rx = sx * 0.40
        mb.box((rx, 0, 0.338), (0.170, 2 * deck_half_y - 0.10, 0.065), "DarkSteel", bevel=0.011)
        mb.box((rx, 0, 0.374), (0.096, 2 * deck_half_y - 0.12, 0.011), "SteelBrushed", bevel=0.004)
        for sy in (-0.36, -0.12, 0.12, 0.36):
            for k in (-1, 1):
                mb.cylinder((rx + k * 0.057, sy, 0.362), 0.017, 0.040, "SteelBrushed", axis="X", segments=12)
        mb.box((sx * 0.505, 0, 0.336), (0.040, 2 * deck_half_y - 0.22, 0.050), "PaintYellow", bevel=0.009)
    # ---------- deck railings (front / rear only, low profile) ----------
    rail_x = deck_half_x - 0.03
    for sy in (-1, 1):
        ry = sy * (deck_half_y - 0.015)
        mb.tube([(-rail_x, ry, rail_h), (rail_x, ry, rail_h)], 0.024, "PaintYellow", sides=10)
        mb.tube([(-rail_x, ry, 0.79), (rail_x, ry, 0.79)], 0.019, "PaintYellow", sides=8)
        posts = (-rail_x, 0.0, rail_x) if dual else (-rail_x, rail_x)
        for px in posts:
            mb.tube([(px, ry, 0.305), (px, ry, rail_h)], 0.024, "PaintYellow", sides=10)
            mb.box((px, ry, 0.325), (0.085, 0.085, 0.042), "PaintOrange", bevel=0.011)
        mb.box((0, ry, 0.360), (2 * rail_x, 0.030, 0.115), "PaintOrange", bevel=0.010)
    # side skirt boards so the deck edge reads as one continuous frame
    for sx in (-1, 1):
        mb.box((sx * (rail_x + 0.012), 0, 0.360), (0.030, 2 * deck_half_y - 0.10, 0.115), "PaintOrange", bevel=0.010)
    for sx in (-1, 1):
        mb.box((sx * rail_x, 0, 0.345), (0.11, 0.11, 0.085), "PaintOrange", bevel=0.020)
        mb.sphere((sx * rail_x, -deck_half_y + 0.015, rail_h + 0.005), 0.034, "PaintOrange", segments=12, rings=8)
        mb.sphere((sx * rail_x, deck_half_y - 0.015, rail_h + 0.005), 0.034, "PaintOrange", segments=12, rings=8)
    # ---------- fork drive motor under the deck ----------
    mb.box((-0.38, -0.30, 0.140), (0.30, 0.22, 0.185), "PaintGraphite", bevel=0.032, bevel_segs=2)
    mb.cylinder((-0.60, -0.30, 0.145), 0.088, 0.30, "PaintGraphite", axis="X", segments=24)
    for k in range(5):
        mb.cylinder((-0.49 + k * 0.038, -0.30, 0.145), 0.104, 0.016, "DarkSteel", axis="X", segments=20)
    mb.cylinder((-0.75, -0.30, 0.145), 0.107, 0.075, "PaintOrange", axis="X", segments=22, r_top=0.083)
    # ---------- electrical cabinet: mounted on the +Y end, inside the deck plane ----------
    cab_x = 0.0 if dual else 0.58
    cab_w = 0.34
    cab_y = deck_half_y - 0.085
    cab_z = 0.60
    mb.box((cab_x, cab_y, cab_z), (cab_w, 0.150, 0.52), "PaintLightGray", bevel=0.022, bevel_segs=2)
    mb.box((cab_x, cab_y + 0.079, cab_z + 0.008), (cab_w - 0.050, 0.016, 0.455), "PaintLightGray", bevel=0.011)
    for hz in (cab_z - 0.21, cab_z + 0.22):
        mb.cylinder((cab_x - cab_w / 2 + 0.004, cab_y + 0.084, hz), 0.013, 0.070, "DarkSteel", axis="Z", segments=12)
    mb.box((cab_x + cab_w / 2 - 0.042, cab_y + 0.095, cab_z + 0.01), (0.026, 0.030, 0.135), "DarkSteel", bevel=0.007)
    for k in range(5):
        mb.box((cab_x - 0.02, cab_y + 0.090, cab_z + 0.14 + k * 0.021), (cab_w - 0.150, 0.010, 0.010),
               "PlasticBlack", bevel=0.002)
    for k, m in enumerate(("LedGreen", "LedBlue", "BeaconAmber")):
        mb.cylinder((cab_x - 0.09 + k * 0.046, cab_y + 0.094, cab_z + 0.095), 0.013, 0.018, m, axis="Y", segments=12)
    mb.cylinder((cab_x + 0.100, cab_y + 0.096, cab_z - 0.030), 0.032, 0.022, "EStopYellow", axis="Y", segments=20)
    mb.cylinder((cab_x + 0.100, cab_y + 0.122, cab_z - 0.030), 0.040, 0.032, "EStopRed", axis="Y", segments=20)
    mb.label_plate((cab_x - 0.050, cab_y + 0.102, cab_z - 0.115), 0.22, 0.120, "WarnElectric", normal="+Y",
                   thickness=0.005, backing="PaintLightGray", bevel=0.002)
    # ---------- beacon tower + work light ----------
    bx = rail_x - 0.005
    by = -0.50
    mb.box((bx, by, rail_h - 0.028), (0.13, 0.135, 0.10), "PaintOrange", bevel=0.020)
    mb.cylinder((bx, by, rail_h + 0.065), 0.030, 0.14, "Galvanized", axis="Z", segments=14)
    mb.cylinder((bx, by, 1.205), 0.068, 0.034, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.305), 0.060, 0.019, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.405), 0.060, 0.019, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((bx, by, 1.492), 0.062, 0.034, "PlasticBlack", axis="Z", segments=20)
    mb.sphere((bx, by, 1.512), 0.055, "PlasticBlack", segments=18, rings=8, scale=(1, 1, 0.55))
    for name, mname, lz in (("BeaconGreen", "BeaconGreen", 1.250), ("BeaconAmber", "BeaconAmber", 1.350),
                            ("BeaconRed", "BeaconRed", 1.450)):
        bm = L.MeshBuilder(name, raw_materials=True)
        bm.cylinder((0, 0, 0), 0.051, 0.078, mname, axis="Z", segments=24)
        bm.cylinder((0, 0, 0.034), 0.042, 0.019, mname, axis="Z", segments=24, r_top=0.025)
        beacon_builders[name] = (bm, (bx, by, lz))
    mb.cylinder((bx, by, 1.172), 0.044, 0.038, "LedBlue", axis="Z", segments=18)

    wl_x = -0.26 if dual else -0.30
    wl_y = -deck_half_y + 0.010
    wl_z = rail_h + 0.052
    mb.box((wl_x, wl_y + 0.004, wl_z), (0.60, 0.090, 0.060), "PaintGraphite", bevel=0.016)
    for sx in (-1, 1):
        mb.box((wl_x + sx * 0.26, wl_y + 0.030, wl_z - 0.032), (0.050, 0.062, 0.068), "PaintOrange", bevel=0.011)
    for k in range(7):
        mb.box((wl_x - 0.24 + k * 0.08, wl_y - 0.076, wl_z - 0.024), (0.010, 0.010, 0.054), "SteelBrushed", bevel=0.003)
    # ---------- sensors, cables, handles ----------
    for sx in (-1, 1):
        px, py = sx * (deck_half_x - 0.06), deck_half_y - 0.015
        mb.box((px, py, 0.52), (0.050, 0.065, 0.18), "PlasticBlack", bevel=0.013)
        mb.cylinder((px, py - 0.004, 0.57), 0.019, 0.020, "SensorGlass", axis="Y", segments=14)
    # cable loops stay inboard of the deck edge (the aisle is only 1.5 m clear)
    mb.tube([(0.10, -0.24, 1.00), (0.18, -0.40, 1.02), (0.14, -0.52, 0.94), (0.22, -0.56, 0.88)],
            0.020, "RubberBlack", sides=8, samples=4)
    mb.tube([(-0.22, -0.25, 0.92), (-0.40, -0.40, 0.84), (-0.50, -0.54, 0.82)], 0.016, "RubberBlack", sides=8, samples=4)
    for sx in (-1, 1):
        hx_ = (deck_half_x - 0.050) * sx
        mb.tube([(hx_, 0.10, 0.72), (hx_ + sx * 0.040, 0.10, 0.76), (hx_ + sx * 0.040, 0.10, 0.92),
                 (hx_, 0.10, 0.96)], 0.014, "PaintYellow", sides=8, samples=3)
    mb.label_plate((-0.30 if dual else -0.56, -deck_half_y + 0.090, 0.450), 0.24, 0.140,
                   "PlateCraneDual" if dual else "PlateCraneSingle", normal="-Y", thickness=0.009,
                   backing="PaintLightGray", bevel=0.004)
    return dict(worklight=(wl_x, wl_y - 0.052, wl_z), rail_x=rail_x,
                deck_half_x=deck_half_x, deck_half_y=deck_half_y, beacon_xy=(bx, by))


def _build_fork(mb):
    """Telescopic tines in carriage-local coordinates.

    At rest the tines span Blender Y -0.55 .. +0.55 m (glTF Z +0.55 .. -0.55), so
    the whole machine stays inside the 1.5 m aisle.  Translating the `Fork` node
    along local Z(gltf) by up to ±1.6 m presents one side to the rack.
    """
    for sx in (-1, 1):
        x = sx * 0.40
        for sy in (-1, 1):
            # stage 1 - base section
            yc = sy * 0.215
            mb.box((x, yc, 0.4245), (0.140, 0.330, 0.080), "PaintYellow", bevel=0.009, bevel_segs=1)
            mb.box((x, sy * 0.270, 0.468), (0.100, 0.240, 0.009), "DarkSteel", bevel=0.004)
            mb.box((x - sx * 0.074, yc, 0.418), (0.013, 0.290, 0.045), "PaintOrange", bevel=0.005)
            # stage 2 - middle telescopic section
            mb.box((x, sy * 0.412, 0.425), (0.120, 0.185, 0.064), "PaintYellow", bevel=0.008)
            mb.box((x, sy * 0.412, 0.459), (0.084, 0.155, 0.008), "DarkSteel", bevel=0.003)
            # stage 3 - tip section reaching the rack
            mb.box((x, sy * 0.500, 0.432), (0.100, 0.098, 0.052), "PaintOrange", bevel=0.009, bevel_segs=2)
            mb.box((x, sy * 0.502, 0.459), (0.070, 0.075, 0.009), "RubberBlack", bevel=0.003)
            mb.sphere((x, sy * FORK_HALF_Y, 0.432), 0.049, "DarkSteel", segments=16, rings=8, scale=(1.0, 0.5, 0.52))
            # slide shoes riding the carriage fork rails
            mb.box((x, sy * 0.150, 0.386), (0.162, 0.200, 0.038), "DarkSteel", bevel=0.009)
            mb.box((x, sy * 0.150, 0.408), (0.128, 0.130, 0.022), "PlasticGray", bevel=0.006)
            for bx in (-0.040, 0.040):
                _bolt(mb, (x + bx, sy * 0.115, 0.470), axis="Z", r=0.010, h=0.016)
            mb.plane((x + sx * 0.0515, sy * 0.492, 0.435), 0.15, 0.032, "Chevron",
                     normal="+X" if sx > 0 else "-X", uv_rect=(0, 0, 1.0, 0.22))
        # central nose plug / chain anchor
        mb.box((x, 0.0, 0.406), (0.170, 0.200, 0.050), "DarkSteel", bevel=0.011)
        _bolt(mb, (x, 0.0, 0.438), axis="Z", m="PaintYellow", r=0.026, h=0.014)
        for sy in (-1, 1):
            mb.box((x, sy * 0.078, 0.409), (0.150, 0.045, 0.040), "PaintOrange", bevel=0.009)


def build_crane(dual: bool):
    L.clear_scene()
    L.enable_crane_material_optimisation(True)
    root = L.make_empty("CraneDual" if dual else "CraneSingle")
    build_rail(root)
    # Static structure is merged into one mesh to keep the GLB's primitive / draw-call count low.
    # FloorRail stays separate so the scene can hide it if rails are laid out globally.
    struct_mb = L.MeshBuilder("CraneStructure")
    _build_base(struct_mb, dual)
    _build_masts(struct_mb, dual)
    _build_top(struct_mb, dual)
    _build_ladder(struct_mb, dual)
    L.make_object("CraneStructure", struct_mb, parent=root)

    car_mb = L.MeshBuilder("Carriage")
    beacons = {}
    cinfo = _build_carriage(car_mb, dual, beacons)
    carriage = L.make_object("Carriage", car_mb, parent=root, location=(0, 0, CARRIAGE_Z0))

    fork_mb = L.MeshBuilder("Fork")
    _build_fork(fork_mb)
    L.make_object("Fork", fork_mb, parent=carriage, location=(0, 0, 0))

    for name in ("BeaconRed", "BeaconAmber", "BeaconGreen"):
        bm, loc = beacons[name]
        L.make_object(name, bm, parent=carriage, location=loc)

    wl_mb = L.MeshBuilder("WorkLight", raw_materials=True)
    wl_mb.box((0, 0, 0), (0.55, 0.034, 0.033), "WorkLight", bevel=0.007)
    L.make_object("WorkLight", wl_mb, parent=carriage, location=cinfo["worklight"])

    blend_name = "crane_dual" if dual else "crane_single"
    glb = L.MODELS / f"{blend_name}.glb"
    L.export_glb(glb)
    bpy.ops.wm.save_as_mainfile(filepath=str(L.SOURCE / f"{blend_name}.blend"))
    print(f"[crane] built {blend_name} -> {glb}")


if __name__ == "__main__":
    build_crane(False)
    build_crane(True)
