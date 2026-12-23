"""
AGV-L03 latent lifting AGV and AGV-M07 roller pallet mover.
Blender axes: +X forward, +Y left, +Z up.  Export to glTF Y-up:
  Root (empty, ground center) -> Body, LiftPlate / RollerDeck, Beacon
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

RAD = math.radians


def _bolt(mb, center, axis="Z", m="DarkSteel", r=0.012, h=0.020, seg=6):
    mb.cylinder(center, r, h, m, axis=axis, segments=seg, smooth=False)
    mb.cylinder(center, r * 1.6, h * 0.32, "SteelBrushed", axis=axis, segments=12, smooth=False)


def _wheel(mb, center, radius, width, axis="Y", tire="RubberBlack", hub="SteelBrushed", lugs=6, both=True):
    cx, cy, cz = center
    mb.cylinder(center, radius, width, tire, axis=axis, segments=32)
    sides = (-1, 1) if both else (-1,)
    for s in sides:
        if axis == "Y":
            face = cy + s * width * 0.5
            mb.cylinder((cx, face + s * 0.004, cz), radius * 0.80, 0.022, "Rubber", axis="Y", segments=28)
            mb.cylinder((cx, face + s * 0.012, cz), radius * 0.52, 0.030, hub, axis="Y", segments=24)
            mb.cylinder((cx, face + s * 0.028, cz), radius * 0.24, 0.022, "DarkSteel", axis="Y", segments=18)
            for k in range(lugs):
                a = k * math.tau / lugs + 0.26
                _bolt(mb, (cx + math.cos(a) * radius * 0.41, face + s * 0.028, cz + math.sin(a) * radius * 0.41),
                      axis="Y", m="DarkSteel", r=max(radius * 0.075, 0.007), h=0.018)
            # tread grooves
            for gy in (-0.27, 0.0, 0.27):
                mb.cylinder((cx, cy + gy * width, cz), radius * 1.003, width * 0.075, "Rubber", axis="Y", segments=32)
        else:
            face = cx + s * width * 0.5
            mb.cylinder((face + s * 0.004, cy, cz), radius * 0.80, 0.022, "Rubber", axis="X", segments=28)
            mb.cylinder((face + s * 0.012, cy, cz), radius * 0.52, 0.030, hub, axis="X", segments=24)
            mb.cylinder((face + s * 0.028, cy, cz), radius * 0.24, 0.022, "DarkSteel", axis="X", segments=18)
            for k in range(lugs):
                a = k * math.tau / lugs + 0.26
                _bolt(mb, (face + s * 0.028, cy + math.cos(a) * radius * 0.41, cz + math.sin(a) * radius * 0.41),
                      axis="X", m="DarkSteel", r=max(radius * 0.075, 0.007), h=0.018)


def _estop_top(mb, x, y, z, label=True):
    """Emergency stop mushroom button pointing up, with yellow guard ring."""
    mb.cylinder((x, y, z + 0.012), 0.060, 0.024, "EStopYellow", axis="Z", segments=24)
    mb.cylinder((x, y, z + 0.030), 0.048, 0.018, "PlasticBlack", axis="Z", segments=20)
    mb.cylinder((x, y, z + 0.048), 0.054, 0.026, "EStopRed", axis="Z", segments=24)
    mb.cylinder((x, y, z + 0.066), 0.038, 0.016, "EStopRed", axis="Z", segments=24)
    # little white arrows on the yellow ring
    for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2):
        mb.box((x + math.cos(a) * 0.069, y + math.sin(a) * 0.069, z + 0.026), (0.018, 0.006, 0.006),
               "PlasticWhite", rotation=(0, 0, a + math.pi / 2), bevel=0.001)
    if label:
        mb.plane((x - 0.09, y, z + 0.004), 0.10, 0.046, "WarnPinch", normal="+Z",
                 uv_rect=(0.02, 0.55, 0.98, 0.98)) if False else None


def _lidar(mb, x, y, z_base, h=0.085, r=0.060, color_ring="LedBlue"):
    """Small 2D/3D lidar puck (static part of Body)."""
    mb.cylinder((x, y, z_base + 0.022), r * 1.25, 0.044, "PaintGraphite", axis="Z", segments=28)
    mb.cylinder((x, y, z_base + 0.050), r * 1.08, 0.016, color_ring, axis="Z", segments=24)
    mb.cylinder((x, y, z_base + 0.028 + h * 0.58), r, h * 0.72, "SensorGlass", axis="Z", segments=28)
    mb.cylinder((x, y, z_base + 0.040 + h), r * 0.94, 0.018, "PaintGraphite", axis="Z", segments=28)
    mb.cylinder((x, y, z_base + 0.050 + h), r * 0.55, 0.012, "DarkSteel", axis="Z", segments=20)
    for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2):
        _bolt(mb, (x + math.cos(a) * r * 1.35, y + math.sin(a) * r * 1.35, z_base + 0.020), axis="Z",
              r=0.008, h=0.014)


def _vent_side(mb, x, y, z, nx, ny, nz, width, height, slats=6):
    """Recessed louver panel on a side face.  nx/ny/nz = outward normal."""
    if abs(ny) > 0.5:
        s = 1 if ny > 0 else -1
        mb.box((x, y, z), (width + 0.035, 0.018, height + 0.035), "DarkSteel", bevel=0.010)
        mb.box((x, y + s * 0.010, z), (width, 0.012, height), "PlasticBlack", bevel=0.004)
        for k in range(slats):
            zz = z - height * 0.5 + (k + 0.5) * height / slats
            mb.box((x, y + s * 0.018, zz), (width * 0.92, 0.010, height / slats * 0.42), "PlasticGray",
                   bevel=0.003, rotation=(s * 0.32, 0, 0))
    else:
        s = 1 if nx > 0 else -1
        mb.box((x, y, z), (0.018, width + 0.035, height + 0.035), "DarkSteel", bevel=0.010)
        mb.box((x + s * 0.010, y, z), (0.012, width, height), "PlasticBlack", bevel=0.004)
        for k in range(slats):
            zz = z - height * 0.5 + (k + 0.5) * height / slats
            mb.box((x + s * 0.018, y, zz), (0.010, width * 0.92, height / slats * 0.42), "PlasticGray",
                   bevel=0.003, rotation=(0, -s * 0.32, 0))


def _fender(mb, cx, cz, cy, r_in, r_out, thick, arc=(0.28, math.pi - 0.28), m="PaintOrange", seg=12):
    pts = []
    for i in range(seg + 1):
        a = arc[0] + (arc[1] - arc[0]) * i / seg
        pts.append((cx + math.cos(a) * r_out, cz + math.sin(a) * r_out))
    for i in range(seg, -1, -1):
        a = arc[0] + (arc[1] - arc[0]) * i / seg
        pts.append((cx + math.cos(a) * r_in, cz + math.sin(a) * r_in))
    mb.extrude_profile(pts, thick, m, plane="XZ", center=(0, cy, 0), bevel=0.010, bevel_segs=1)


# ===========================================================================
# AGV-L03  LATENT LIFTING AGV
# ===========================================================================
LIFT_PLATE_XY = (-0.02, 0.0)
LIFT_PLATE_Y0 = 0.500


def _lift_body(mb):
    # main upper shell
    mb.box((0, 0, 0.283), (1.275, 0.870, 0.195), "PaintGraphite", bevel=0.065, bevel_segs=3)
    # safety-orange waist belt
    mb.box((0, 0, 0.342), (1.298, 0.890, 0.050), "PaintOrange", bevel=0.043, bevel_segs=3)
    # top deck
    mb.box((0, 0, 0.392), (1.205, 0.800, 0.040), "PaintGraphite", bevel=0.040, bevel_segs=2)
    mb.box((0, 0, 0.415), (1.08, 0.68, 0.012), "DeckPlate", bevel=0.012, uv_scale=1.0)
    # underbody + segmented skirt (leaves wheel arches open)
    mb.box((0, 0, 0.105), (1.20, 0.78, 0.085), "PaintGraphite", bevel=0.030, bevel_segs=2)
    mb.box((0.0, 0, 0.150), (0.38, 0.855, 0.110), "PaintGraphite", bevel=0.032, bevel_segs=2)
    mb.box((0.0, 0, 0.094), (0.36, 0.845, 0.028), "DarkSteel", bevel=0.012)
    for sx in (-1, 1):
        mb.box((sx * 0.593, 0, 0.150), (0.125, 0.855, 0.110), "PaintGraphite", bevel=0.030, bevel_segs=2)
        mb.box((sx * 0.593, 0, 0.094), (0.120, 0.845, 0.028), "DarkSteel", bevel=0.012)
    # axle housings in the wheel arches
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.36, sy * 0.345, 0.160), (0.30, 0.17, 0.13), "PaintGraphite", bevel=0.03, bevel_segs=2)
            mb.cylinder((sx * 0.36, sy * 0.39, 0.105), 0.033, 0.18, "DarkSteel", axis="Y", segments=16)
            mb.cylinder((sx * 0.36, sy * 0.445, 0.105), 0.06, 0.025, "DarkSteel", axis="Y", segments=20)
            _wheel(mb, (sx * 0.36, sy * 0.428, 0.105), 0.105, 0.085, axis="Y")
            # orange wheel-arch lip
            mb.box((sx * 0.36, sy * 0.447, 0.190), (0.26, 0.024, 0.038), "PaintOrange", bevel=0.015)
            mb.box((sx * 0.36, sy * 0.452, 0.152), (0.035, 0.022, 0.115), "PaintOrange", bevel=0.012)
    # small rear casters
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy, cz = sx * 0.47, sy * 0.29, 0.054
            _wheel(mb, (cx, cy, cz), 0.054, 0.040, axis="Y", lugs=4, both=False)
            mb.box((cx, cy, cz + 0.055), (0.085, 0.06, 0.055), "DarkSteel", bevel=0.012)
            mb.box((cx, cy, cz + 0.083), (0.14, 0.09, 0.022), "PaintLightGray", bevel=0.008)
    # rubber front / rear bumpers
    for sx in (-1, 1):
        mb.box((sx * 0.646, 0, 0.165), (0.045, 0.70, 0.082), "RubberBlack", bevel=0.020, bevel_segs=2)
        for sy in (-1, 1):
            mb.box((sx * 0.640, sy * 0.391, 0.165), (0.060, 0.085, 0.096), "PaintOrange", bevel=0.024)
            mb.cylinder((sx * 0.672, sy * 0.31, 0.242), 0.036, 0.018, "SensorGlass", axis="X", segments=20)
            mb.cylinder((sx * 0.678, sy * 0.31, 0.242), 0.026, 0.010, "LedBlue", axis="X", segments=20)
    # rounded corner protectors
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.605, sy * 0.402, 0.272), (0.105, 0.095, 0.145), "PaintOrange", bevel=0.032, bevel_segs=2)
            _bolt(mb, (sx * 0.625, sy * 0.448, 0.280), axis="Y", r=0.012, h=0.020)
    # seam line around main shell
    for sy in (-1, 1):
        mb.box((0.0, sy * 0.4365, 0.222), (0.92, 0.008, 0.012), "DarkSteel", bevel=0.004)
        mb.box((0.0, sy * 0.4370, 0.310), (0.92, 0.006, 0.010), "DarkSteel", bevel=0.003)
    # ---- front face details ----
    mb.box((0.636, 0.0, 0.264), (0.018, 0.305, 0.118), "DarkSteel", bevel=0.014, bevel_segs=2)
    mb.plane((0.6465, 0.0, 0.264), 0.262, 0.098, "AGVDisplay", normal="+X")
    for k, m in enumerate(("LedGreen", "LedBlue")):
        mb.cylinder((0.648, -0.11 + k * 0.05, 0.20), 0.011, 0.012, m, axis="X", segments=12)
    mb.label_plate((0.652, 0.345, 0.272), 0.13, 0.074, "WarnPinch", normal="+X", thickness=0.006,
                   backing="PaintYellow", bevel=0.002)
    mb.box((0.642, 0.335, 0.272), (0.02, 0.14, 0.084), "PaintOrange", bevel=0.010)
    # ---- local brand plates on both sides ----
    for sy in (-1, 1):
        yface = sy * 0.438
        mb.label_plate((-0.20, yface + sy * 0.006, 0.263), 0.49, 0.1225, "BrandAGV",
                       normal="-Y" if sy < 0 else "+Y", thickness=0.012, backing="PaintGraphite", bevel=0.004)
        mb.label_plate((0.36, yface + sy * 0.006, 0.263), 0.165, 0.11, "PlateAGVLift",
                       normal="-Y" if sy < 0 else "+Y", thickness=0.010, backing="PaintLightGray", bevel=0.004)
        # small side vent near the front
        _vent_side(mb, 0.52, sy * 0.438, 0.262, 0, sy, 0, 0.095, 0.082, slats=4)
        for bxp in (-0.58, -0.44, 0.21, 0.60):
            _bolt(mb, (bxp, yface + sy * 0.002, 0.204), axis="Y", r=0.010, h=0.018)
    # ---- rear face: grille, charging contacts, service labels ----
    mb.box((-0.641, 0.0, 0.268), (0.020, 0.43, 0.128), "DarkSteel", bevel=0.014, bevel_segs=2)
    for k in range(6):
        mb.box((-0.653, 0.0, 0.219 + k * 0.019), (0.012, 0.36, 0.009), "PlasticBlack", bevel=0.003)
    mb.box((-0.649, 0.0, 0.268), (0.010, 0.34, 0.009), "PlasticGray", bevel=0.003)
    for sy in (-1, 1):
        # charging contact strips in dark insulating frames
        mb.box((-0.650, sy * 0.295, 0.245), (0.026, 0.105, 0.165), "PlasticBlack", bevel=0.018, bevel_segs=2)
        for k in (-1, 1):
            mb.box((-0.668, sy * 0.295 + k * 0.028, 0.245), (0.016, 0.034, 0.115), "Chrome", bevel=0.008)
        mb.label_plate((-0.667, sy * 0.295, 0.157), 0.085, 0.05, "HandlingLabel", normal="-X", thickness=0.003,
                       backing="PaintYellow", bevel=0.0015)
    mb.label_plate((-0.654, -0.155, 0.348), 0.16, 0.085, "BrandAGV", normal="-X", thickness=0.006,
                   backing="PaintOrange", bevel=0.002)
    # ---- top deck: lift collar, guide posts, lidars, e-stops, tie-downs ----
    cx, cy = LIFT_PLATE_XY
    mb.cylinder((cx, cy, 0.414), 0.365, 0.030, "PaintGraphite", axis="Z", segments=40)
    mb.cylinder((cx, cy, 0.436), 0.330, 0.026, "Galvanized", axis="Z", segments=40)
    mb.cylinder((cx, cy, 0.441), 0.345, 0.012, "PaintOrange", axis="Z", segments=40)
    for k, (zz, rr) in enumerate(((0.455, 0.300), (0.474, 0.305), (0.492, 0.300), (0.505, 0.312))):
        mb.cylinder((cx, cy, zz), rr, 0.020, "RubberBlack" if k % 2 == 0 else "Rubber", axis="Z", segments=36)
    mb.cylinder((cx, cy, 0.512), 0.324, 0.016, "DarkSteel", axis="Z", segments=40)
    for k in range(12):
        a = k * math.tau / 12 + 0.1
        _bolt(mb, (cx + math.cos(a) * 0.344, cy + math.sin(a) * 0.344, 0.430), axis="Z", r=0.012, h=0.020)
    # four guide posts around the lift
    for sx in (-1, 1):
        for sy in (-1, 1):
            px, py = cx + sx * 0.255, cy + sy * 0.285
            mb.cylinder((px, py, 0.462), 0.024, 0.09, "SteelBrushed", axis="Z", segments=16)
            mb.cylinder((px, py, 0.510), 0.034, 0.020, "PaintOrange", axis="Z", segments=16)
            mb.cylinder((px, py, 0.435), 0.042, 0.028, "DarkSteel", axis="Z", segments=16)
    # lidars: front main + rear
    _lidar(mb, 0.485, 0.0, 0.413, h=0.070, r=0.060)
    _lidar(mb, -0.500, 0.0, 0.413, h=0.066, r=0.055)
    # emergency stops: two rear-top corners, one front side
    _estop_top(mb, -0.555, 0.335, 0.410)
    _estop_top(mb, -0.555, -0.335, 0.410)
    _estop_top(mb, 0.555, -0.335, 0.410)
    # tie-down rings on the deck corners
    for sx, sy in ((-1, 1), (1, 1), (-1, -1)):
        bx, by = sx * 0.565, sy * 0.335
        mb.box((bx, by, 0.410), (0.09, 0.07, 0.020), "DarkSteel", bevel=0.008)
        mb.tube([(bx - 0.03, by, 0.422), (bx - 0.035, by, 0.462), (bx + 0.035, by, 0.462),
                 (bx + 0.03, by, 0.422)], 0.013, "SteelBrushed", sides=8, samples=4)
    # top decals & lidar bracket, sensor blocks
    mb.label_plate((0.49, -0.265, 0.415), 0.165, 0.093, "WarnMech", normal="+Z", thickness=0.005,
                   backing="PaintLightGray", bevel=0.002)
    mb.label_plate((-0.47, 0.265, 0.415), 0.16, 0.09, "WarnPinch", normal="+Z", thickness=0.005,
                   backing="PaintYellow", bevel=0.002)
    for sx in (-1, 1):
        for sy in (-1, 1):
            _bolt(mb, (sx * 0.58, sy * 0.385, 0.410), axis="Z", r=0.012, h=0.020)
            _bolt(mb, (sx * 0.40, sy * 0.375, 0.410), axis="Z", r=0.010, h=0.018)
    # small LED corner markers on the top deck
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.35, sy * 0.392, 0.414), (0.11, 0.024, 0.016), "PlasticBlack", bevel=0.005)
            mb.box((sx * 0.35, sy * 0.392, 0.423), (0.075, 0.012, 0.008), "LedBlue", bevel=0.002)
    # small badge "03" on top front edge
    mb.box((0.61, 0.0, 0.407), (0.07, 0.13, 0.018), "PaintOrange", bevel=0.008)
    # front column guard / bumper pad on deck
    mb.box((0.612, 0.0, 0.365), (0.038, 0.52, 0.050), "RubberBlack", bevel=0.015)


def _lift_plate(mb):
    """Geometry local to LiftPlate origin (plate centre, world y=0.500 initially)."""
    mb.cylinder((0, 0, -0.016), 0.340, 0.026, "PaintOrange", axis="Z", segments=44)
    mb.cylinder((0, 0, -0.024), 0.318, 0.018, "DarkSteel", axis="Z", segments=40)
    mb.cylinder((0, 0, 0.002), 0.332, 0.034, "PaintGraphite", axis="Z", segments=44)
    mb.cylinder((0, 0, 0.009), 0.300, 0.022, "PaintLightGray", axis="Z", segments=44)
    mb.cylinder((0, 0, 0.019), 0.296, 0.016, "RubberBlack", axis="Z", segments=44)
    # anti-slip pad: concentric grooves + radial grip lugs
    for rr, ww in ((0.235, 0.010), (0.175, 0.010)):
        mb.cylinder((0, 0, 0.029), rr, 0.008, "Rubber", axis="Z", segments=40)
        mb.cylinder((0, 0, 0.031), rr - 0.012, 0.008, "RubberBlack", axis="Z", segments=40)
    for k in range(12):
        a = k * math.tau / 12 + 0.13
        rr = 0.235
        mb.box((math.cos(a) * rr, math.sin(a) * rr, 0.030), (0.070, 0.016, 0.010), "Rubber",
               bevel=0.004, rotation=(0, 0, a + math.pi / 2))
    # rim bolts
    for k in range(12):
        a = k * math.tau / 12
        _bolt(mb, (math.cos(a) * 0.314, math.sin(a) * 0.314, 0.024), axis="Z", r=0.011, h=0.016)
    # central locating hub / turntable crown
    mb.cylinder((0, 0, 0.030), 0.108, 0.020, "PaintOrange", axis="Z", segments=32)
    mb.cylinder((0, 0, 0.036), 0.086, 0.020, "SteelBrushed", axis="Z", segments=32)
    mb.cylinder((0, 0, 0.048), 0.060, 0.010, "PaintLightGray", axis="Z", segments=28)
    mb.cylinder((0, 0, 0.054), 0.034, 0.008, "PaintOrange", axis="Z", segments=24)
    for k in range(6):
        a = k * math.tau / 6
        _bolt(mb, (math.cos(a) * 0.066, math.sin(a) * 0.066, 0.046), axis="Z", r=0.010, h=0.012)
    for k in range(2):
        a = math.pi / 2 + k * math.pi
        mb.cylinder((math.cos(a) * 0.108, math.sin(a) * 0.108, 0.042), 0.014, 0.028, "Chrome", axis="Z", segments=14)
    # underside locating ring (hides lift posts)
    mb.cylinder((0, 0, -0.038), 0.312, 0.020, "DarkSteel", axis="Z", segments=40)
    mb.cylinder((0, 0, -0.050), 0.255, 0.016, "PaintGraphite", axis="Z", segments=36)


def _lift_beacon(mb):
    """Beacon strips: front, rear and upper side light bars (single emissive material)."""
    mb.box((0.6565, 0.0, 0.340), (0.014, 0.50, 0.025), "AGVBeacon", bevel=0.006)
    mb.box((-0.6565, 0.0, 0.340), (0.014, 0.46, 0.025), "AGVBeacon", bevel=0.006)
    for sy in (-1, 1):
        mb.box((0.375, sy * 0.4515, 0.340), (0.17, 0.014, 0.022), "AGVBeacon", bevel=0.006)
        mb.box((-0.34, sy * 0.4515, 0.340), (0.14, 0.014, 0.022), "AGVBeacon", bevel=0.006)


def build_agv_lift():
    L.clear_scene()
    root = L.make_empty("Root")
    body = L.MeshBuilder("Body")
    _lift_body(body)
    # black bezels behind the Beacon strips (part of Body)
    body.box((0.651, 0.0, 0.340), (0.018, 0.54, 0.042), "PlasticBlack", bevel=0.010)
    body.box((-0.651, 0.0, 0.340), (0.018, 0.50, 0.042), "PlasticBlack", bevel=0.010)
    for sy in (-1, 1):
        body.box((0.375, sy * 0.446, 0.340), (0.21, 0.022, 0.040), "PlasticBlack", bevel=0.009)
        body.box((-0.34, sy * 0.446, 0.340), (0.18, 0.022, 0.040), "PlasticBlack", bevel=0.009)
    body_obj = L.make_object("Body", body, parent=root)
    plate_mb = L.MeshBuilder("LiftPlate")
    _lift_plate(plate_mb)
    plate = L.make_object("LiftPlate", plate_mb, parent=root,
                          location=(LIFT_PLATE_XY[0], LIFT_PLATE_XY[1], LIFT_PLATE_Y0))
    beacon_mb = L.MeshBuilder("Beacon")
    _lift_beacon(beacon_mb)
    beacon = L.make_object("Beacon", beacon_mb, parent=root, location=(0, 0, 0))
    glb = L.MODELS / "agv_lift.glb"
    L.export_glb(glb)
    L.save_blend("agv_lift")
    print("AGV_LIFT STATS", {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == "MESH"})
    return glb


# ===========================================================================
# AGV-M07  ROLLER PALLET MOVER
# ===========================================================================
def _mover_body(mb):
    # main wide shell
    mb.box((0, 0, 0.300), (1.760, 1.090, 0.240), "PaintGraphite", bevel=0.075, bevel_segs=3)
    mb.box((0, 0, 0.372), (1.790, 1.140, 0.056), "PaintOrange", bevel=0.055, bevel_segs=3)
    mb.box((0, 0, 0.414), (1.64, 0.98, 0.038), "PaintGraphite", bevel=0.035, bevel_segs=2)
    # lower underbody + skirts with a central wheel arch for the two big drive wheels
    mb.box((0, 0, 0.115), (1.62, 0.90, 0.085), "PaintGraphite", bevel=0.030, bevel_segs=2)
    # skirt segments forward/rear of drive wheels (wheel centres at x=+0.08)
    mb.box((0.545, 0, 0.150), (0.71, 1.075, 0.115), "PaintGraphite", bevel=0.038, bevel_segs=2)
    mb.box((-0.535, 0, 0.150), (0.72, 1.075, 0.115), "PaintGraphite", bevel=0.038, bevel_segs=2)
    mb.box((0.545, 0, 0.086), (0.66, 1.04, 0.026), "DarkSteel", bevel=0.010)
    mb.box((-0.535, 0, 0.086), (0.67, 1.04, 0.026), "DarkSteel", bevel=0.010)
    # orange sill accents
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.875, sy * 0.535, 0.177), (0.115, 0.060, 0.085), "PaintOrange", bevel=0.024)
    # drive wheels (large, at x=+0.08) + fenders
    for sy in (-1, 1):
        _wheel(mb, (0.08, sy * 0.515, 0.128), 0.128, 0.100, axis="Y")
        mb.box((0.08, sy * 0.44, 0.195), (0.36, 0.14, 0.12), "PaintGraphite", bevel=0.03, bevel_segs=2)
        _fender(mb, 0.08, 0.128, sy * 0.566, 0.150, 0.186, 0.060, arc=(0.20, math.pi - 0.20), m="PaintOrange")
        mb.box((0.08, sy * 0.560, 0.297), (0.22, 0.028, 0.045), "RubberBlack", bevel=0.012)
        # small arch liner dark strip
        _fender(mb, 0.08, 0.128, sy * 0.548, 0.136, 0.150, 0.028, arc=(0.15, math.pi - 0.15), m="DarkSteel")
    # casters
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy, cz = sx * 0.62, sy * 0.37, 0.064
            _wheel(mb, (cx, cy, cz), 0.064, 0.048, axis="Y", lugs=4, both=False)
            mb.box((cx, cy, cz + 0.058), (0.095, 0.07, 0.060), "DarkSteel", bevel=0.014)
            mb.box((cx, cy, cz + 0.088), (0.16, 0.11, 0.026), "PaintLightGray", bevel=0.010)
    # front / rear rubber bumpers
    for sx in (-1, 1):
        mb.box((sx * 0.900, 0, 0.178), (0.065, 0.88, 0.110), "RubberBlack", bevel=0.028, bevel_segs=2)
        for sy in (-1, 1):
            mb.box((sx * 0.880, sy * 0.500, 0.178), (0.080, 0.105, 0.126), "PaintOrange", bevel=0.032, bevel_segs=2)
            mb.cylinder((sx * 0.936, sy * 0.37, 0.250), 0.038, 0.018, "SensorGlass", axis="X", segments=20)
            mb.cylinder((sx * 0.944, sy * 0.37, 0.250), 0.026, 0.010, "LedBlue", axis="X", segments=20)
        # front/rear corner marker blocks on the shell top
        for sy in (-1, 1):
            mb.box((sx * 0.840, sy * 0.500, 0.330), (0.12, 0.10, 0.13), "PaintOrange", bevel=0.034, bevel_segs=2)
            _bolt(mb, (sx * 0.872, sy * 0.552, 0.335), axis="Y", r=0.012, h=0.020)
    # front display
    mb.box((0.886, 0.0, 0.300), (0.020, 0.36, 0.125), "DarkSteel", bevel=0.016, bevel_segs=2)
    mb.plane((0.8975, 0.0, 0.300), 0.30, 0.104, "AGVDisplay", normal="+X")
    for k, m in enumerate(("LedGreen", "LedBlue")):
        mb.cylinder((0.901, -0.12 + k * 0.055, 0.229), 0.011, 0.014, m, axis="X", segments=12)
    # side panel seams
    for sy in (-1, 1):
        mb.box((0.0, sy * 0.547, 0.222), (1.45, 0.010, 0.012), "DarkSteel", bevel=0.004)
        mb.box((0.0, sy * 0.548, 0.328), (1.52, 0.008, 0.010), "DarkSteel", bevel=0.003)
        # brand, nameplate, vents and warning marks
        yf = sy * 0.548
        mb.label_plate((-0.37, yf + sy * 0.008, 0.280), 0.55, 0.1375, "BrandAGV",
                       normal="-Y" if sy < 0 else "+Y", thickness=0.014, backing="PaintGraphite", bevel=0.004)
        mb.label_plate((0.085, yf + sy * 0.008, 0.280), 0.238, 0.159, "PlateAGVMover",
                       normal="-Y" if sy < 0 else "+Y", thickness=0.012, backing="PaintLightGray", bevel=0.004)
        _vent_side(mb, 0.355, yf + sy * 0.004, 0.280, 0, sy, 0, 0.135, 0.105, slats=5)
        mb.box((0.560, yf + sy * 0.012, 0.280), (0.15, 0.020, 0.10), "Chevron", bevel=0.012, uv_scale=2.0, grain=0)
        for bxp in (-0.69, -0.06, 0.48, 0.70):
            _bolt(mb, (bxp, yf + sy * 0.004, 0.220), axis="Y", r=0.010, h=0.018)
    # rear face: charging contacts + vent + label
    mb.box((-0.892, 0.0, 0.286), (0.022, 0.46, 0.115), "DarkSteel", bevel=0.016, bevel_segs=2)
    for k in range(5):
        mb.box((-0.907, 0.0, 0.244 + k * 0.021), (0.012, 0.39, 0.010), "PlasticBlack", bevel=0.003)
    for sy in (-1, 1):
        mb.box((-0.915, sy * 0.310, 0.285), (0.028, 0.11, 0.150), "PlasticBlack", bevel=0.020, bevel_segs=2)
        for k in (-1, 1):
            mb.box((-0.935, sy * 0.310 + k * 0.028, 0.285), (0.018, 0.032, 0.105), "Chrome", bevel=0.008)
        mb.label_plate((-0.929, sy * 0.310, 0.200), 0.085, 0.05, "HandlingLabel", normal="-X", thickness=0.003,
                       backing="PaintYellow", bevel=0.0015)
    mb.label_plate((-0.910, -0.15, 0.365), 0.15, 0.08, "WarnElectric", normal="-X", thickness=0.005,
                   backing="PaintYellow", bevel=0.002)
    # ---- top apron details: lidar pods, e-stops, warning labels ----
    # front corner lidars on the apron beyond the roller deck
    for sy in (-1, 1):
        _lidar(mb, 0.835, sy * 0.505, 0.430, h=0.070, r=0.055)
    _lidar(mb, -0.845, 0.0, 0.430, h=0.072, r=0.058)
    _estop_top(mb, -0.80, -0.43, 0.430)
    _estop_top(mb, 0.815, 0.44, 0.610) if False else None
    # corner hazard / tie downs on top apron
    for sx in (-1, 1):
        for sy in (-1, 1):
            _bolt(mb, (sx * 0.79, sy * 0.50, 0.430), axis="Z", r=0.014, h=0.024)
    mb.label_plate((-0.80, 0.30, 0.432), 0.15, 0.085, "WarnPinch", normal="+Z", thickness=0.005,
                   backing="PaintLightGray", bevel=0.002)
    # small brand badge on the front deck apron
    mb.box((0.795, 0.0, 0.452), (0.12, 0.20, 0.035), "PaintOrange", bevel=0.014, bevel_segs=2)
    # black bezel recesses behind Beacon strips
    for sx in (-1, 1):
        mb.box((sx * 0.909, 0.0, 0.372), (0.022, 0.62, 0.046), "PlasticBlack", bevel=0.010)
        for sy in (-1, 1):
            mb.box((sx * 0.35, sy * 0.578, 0.372), (0.45, 0.022, 0.042), "PlasticBlack", bevel=0.010)


def _mover_deck(mb):
    """Roller conveyor bed; geometry in Root coords, node origin at root origin."""
    # bed plate
    mb.box((0, 0, 0.442), (1.50, 0.90, 0.040), "DarkSteel", bevel=0.018, bevel_segs=2)
    # side frames
    for sy in (-1, 1):
        mb.box((0, sy * 0.452, 0.482), (1.62, 0.075, 0.125), "PaintGraphite", bevel=0.022, bevel_segs=2)
        mb.box((0, sy * 0.452, 0.552), (1.64, 0.085, 0.024), "PaintOrange", bevel=0.010)
        for bx in (-0.75, -0.38, 0.0, 0.38, 0.75):
            _bolt(mb, (bx, sy * 0.453, 0.565), axis="Z", r=0.011, h=0.016)
    # end caps of the frame
    for sx in (-1, 1):
        mb.box((sx * 0.812, 0, 0.490), (0.045, 0.965, 0.120), "PaintOrange", bevel=0.018, bevel_segs=2)
    # 17 stainless rollers along Y
    roller_xs = [-0.72 + i * 0.09 for i in range(17)]
    for i, rx in enumerate(roller_xs):
        mb.cylinder((rx, 0.0, 0.480), 0.052, 0.84, "SteelBrushed", axis="Y", segments=18)
        # polished high-wear bands
        for gy in (-0.25, 0.25):
            mb.cylinder((rx, gy, 0.480), 0.0535, 0.028, "Chrome", axis="Y", segments=16)
        for sy in (-1, 1):
            mb.cylinder((rx, sy * 0.416, 0.480), 0.060, 0.046, "DarkSteel", axis="Y", segments=16)
            mb.cylinder((rx, sy * 0.443, 0.480), 0.030, 0.024, "SteelBrushed", axis="Y", segments=12)
        # bearing mounts on the side frames (every second roller to keep the GLB light)
        if i % 2 == 0:
            for sy in (-1, 1):
                mb.box((rx, sy * 0.405, 0.480), (0.042, 0.045, 0.088), "PaintGraphite", bevel=0.010)
    # chain guard / drive housing along the +Y side of the deck
    mb.box((0.0, 0.505, 0.438), (1.20, 0.065, 0.070), "PaintOrange", bevel=0.018, bevel_segs=2)
    mb.box((-0.27, 0.505, 0.438), (0.27, 0.078, 0.092), "PaintGraphite", bevel=0.022, bevel_segs=2)
    for bx in (-0.56, -0.30, 0.0, 0.30, 0.56):
        _bolt(mb, (bx, 0.506, 0.478), axis="Z", r=0.011, h=0.018)
    # drive motor tucked on the -Y shoulder
    mb.cylinder((-0.34, -0.505, 0.438), 0.062, 0.30, "PaintGraphite", axis="X", segments=24)
    for k in range(4):
        mb.cylinder((-0.46 + k * 0.045, -0.505, 0.438), 0.073, 0.016, "DarkSteel", axis="X", segments=20)
    mb.cylinder((-0.505, -0.505, 0.438), 0.074, 0.06, "PaintOrange", axis="X", segments=22, r_top=0.058)
    # pallet stops at both ends
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.765, sy * 0.235, 0.492), (0.075, 0.24, 0.112), "PaintOrange", bevel=0.024, bevel_segs=2)
            mb.box((sx * 0.723, sy * 0.235, 0.488), (0.024, 0.19, 0.070), "RubberBlack", bevel=0.012)
            _bolt(mb, (sx * 0.765, sy * 0.235, 0.552), axis="Z", r=0.012, h=0.018)
        # side pallet guide plates
        for sy in (-1, 1):
            mb.box((sx * 0.62, sy * 0.356, 0.535), (0.14, 0.030, 0.070), "SteelBrushed", bevel=0.012)
    # photo-eye sensors beside the roller bed
    for sx, sy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        px, py = sx * 0.685, sy * 0.405
        mb.box((px, py, 0.455), (0.055, 0.050, 0.075), "PlasticBlack", bevel=0.012)
        mb.cylinder((px, py + sy * 0.028, 0.465), 0.016, 0.014, "SensorGlass", axis="Y", segments=14)
        mb.box((px - 0.0, py - sy * 0.02, 0.462), (0.022, 0.012, 0.018), "LedBlue", bevel=0.003)
    # labels on side frame
    mb.label_plate((-0.35, -0.491, 0.472), 0.17, 0.095, "WarnMech", normal="-Y", thickness=0.005,
                   backing="PaintLightGray", bevel=0.002)
    mb.label_plate((0.35, -0.491, 0.480), 0.13, 0.07, "HandlingLabel", normal="-Y", thickness=0.005,
                   backing="PaintLightGray", bevel=0.002)
    return roller_xs


def _mover_beacon(mb):
    for sx in (-1, 1):
        mb.box((sx * 0.917, 0.0, 0.372), (0.014, 0.58, 0.024), "AGVBeacon", bevel=0.006)
        for sy in (-1, 1):
            mb.box((sx * 0.35, sy * 0.587, 0.372), (0.42, 0.014, 0.024), "AGVBeacon", bevel=0.006)


def build_agv_mover():
    L.clear_scene()
    root = L.make_empty("Root")
    body_mb = L.MeshBuilder("Body")
    _mover_body(body_mb)
    body_obj = L.make_object("Body", body_mb, parent=root)
    deck_mb = L.MeshBuilder("RollerDeck")
    roller_xs = _mover_deck(deck_mb)
    deck_obj = L.make_object("RollerDeck", deck_mb, parent=root)
    beacon_mb = L.MeshBuilder("Beacon")
    _mover_beacon(beacon_mb)
    beacon = L.make_object("Beacon", beacon_mb, parent=root, location=(0, 0, 0))
    glb = L.MODELS / "agv_mover.glb"
    L.export_glb(glb)
    L.save_blend("agv_mover")
    print("AGV_MOVER STATS", {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == "MESH"},
          "roller_xs", roller_xs)
    return glb


if __name__ == "__main__":
    build_agv_lift()
    build_agv_mover()
