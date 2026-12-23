"""
Optional facility assets for the HENGAN Chongqing Phase III cell:
  control_cabinet.glb  - CP-03 floor-standing local control cabinet
  hmi_pedestal.glb     - HMI-P02 stainless HMI operator pedestal
Both use the same PBR palette and original HENGAN artwork.  Blender: +X is the
front/screen side, +Z up, origin at the floor centre.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

RAD = math.radians


def _bolt(mb, center, axis="X", m="DarkSteel", r=0.014, h=0.024, seg=6, washer=True):
    mb.cylinder(center, r, h, m, axis=axis, segments=seg, smooth=False)
    if washer:
        mb.cylinder(center, r * 1.6, h * 0.32, "SteelBrushed", axis=axis, segments=12, smooth=False)


def _button(mb, center, m, radius=0.036, face="+X", bezel="SteelBrushed", housing="PlasticBlack"):
    """Round pushbutton / pilot lamp protruding along +X."""
    cx, cy, cz = center
    mb.cylinder((cx - 0.010, cy, cz), radius * 1.35, 0.040, housing, axis="X", segments=24)
    mb.cylinder((cx + 0.012, cy, cz), radius * 1.22, 0.020, bezel, axis="X", segments=24)
    mb.cylinder((cx + 0.026, cy, cz), radius, 0.024, m, axis="X", segments=24)
    mb.cylinder((cx + 0.040, cy, cz), radius * 0.80, 0.010, m, axis="X", segments=24, r_top=radius * 0.72)


def _estop(mb, center, base_m="EStopYellow", x=0.0, r=0.048):
    cx, cy, cz = center
    mb.cylinder((cx - 0.018, cy, cz), r * 1.36, 0.036, base_m, axis="X", segments=28)
    mb.cylinder((cx + 0.005, cy, cz), r * 1.20, 0.020, "PlasticBlack", axis="X", segments=24)
    mb.cylinder((cx + 0.022, cy, cz), r * 1.10, 0.030, "EStopRed", axis="X", segments=28)
    mb.cylinder((cx + 0.042, cy, cz), r * 0.82, 0.020, "EStopRed", axis="X", segments=24, r_top=r * 0.68)
    for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2):
        mb.box((cx - 0.002, cy + math.cos(a) * r * 1.55, cz + math.sin(a) * r * 1.55),
               (0.008, 0.022, 0.010), "PlasticWhite", bevel=0.002, rotation=(a, 0, 0))


def _vent_front(mb, cx, y, z, width, height, slats=7):
    mb.box((cx, y, z), (0.018, width + 0.035, height + 0.035), "DarkSteel", bevel=0.010)
    mb.box((cx + 0.010, y, z), (0.012, width, height), "PlasticBlack", bevel=0.004)
    for k in range(slats):
        zz = z - height * 0.5 + (k + 0.5) * height / slats
        mb.box((cx + 0.018, y, zz), (0.012, width * 0.94, height / slats * 0.42), "PlasticGray", bevel=0.003,
               rotation=(0, -0.35, 0))


def _vent_side(mb, x, y, z, nx, ny, width, height, slats=7):
    s = 1 if ny > 0 else -1
    mb.box((x, y, z), (width + 0.035, 0.018, height + 0.035), "DarkSteel", bevel=0.010)
    mb.box((x, y + s * 0.010, z), (width, 0.012, height), "PlasticBlack", bevel=0.004)
    for k in range(slats):
        zz = z - height * 0.5 + (k + 0.5) * height / slats
        mb.box((x, y + s * 0.018, zz), (width * 0.94, 0.012, height / slats * 0.42), "PlasticGray", bevel=0.003,
               rotation=(s * 0.35, 0, 0))


# ===========================================================================
# CONTROL CABINET
# ===========================================================================
def build_control_cabinet():
    L.clear_scene()
    root = L.make_empty("CabinetRoot")
    mb = L.MeshBuilder("CabinetBody")
    # plinth / feet
    mb.box((0, 0, 0.085), (0.56, 1.04, 0.105), "PaintGraphite", bevel=0.022, bevel_segs=2)
    for sx in (-0.24, 0.24):
        for sy in (-0.44, 0.44):
            mb.box((sx, sy * 1.0, 0.045), (0.10, 0.13, 0.09), "DarkSteel", bevel=0.015)
            _bolt(mb, (sx * 1.10, sy, 0.09), axis="X", r=0.018, h=0.030)
    # main enclosure
    mb.box((0, 0, 1.065), (0.50, 0.98, 1.86), "PaintLightGray", bevel=0.032, bevel_segs=2)
    # corner frame posts
    for sx in (-0.235, 0.235):
        for sy in (-0.475, 0.475):
            mb.box((sx, sy, 1.065), (0.055, 0.055, 1.89), "PaintGraphite", bevel=0.014, bevel_segs=2)
    # roof
    mb.box((0, 0, 1.982), (0.545, 1.025, 0.050), "PaintGraphite", bevel=0.020, bevel_segs=2)
    mb.box((0, 0, 2.002), (0.49, 0.95, 0.014), "Galvanized", bevel=0.005)
    # front door frame + door leaf
    mb.box((0.252, 0.0, 1.065), (0.055, 0.93, 1.80), "PaintGraphite", bevel=0.018, bevel_segs=2)
    mb.box((0.282, 0.0, 1.065), (0.028, 0.885, 1.74), "PaintLightGray", bevel=0.020, bevel_segs=2)
    # hinges (left of viewer; front is +X, so -Y is the right side from front? -Y is left)
    for hz in (0.30, 0.67, 1.42, 1.80):
        mb.cylinder((0.300, -0.425, hz), 0.016, 0.105, "DarkSteel", axis="Z", segments=12)
        mb.box((0.301, -0.398, hz), (0.025, 0.05, 0.085), "SteelBrushed", bevel=0.006)
        _bolt(mb, (0.316, -0.398, hz), axis="X", r=0.008, h=0.012)
    # swing handle + lock
    mb.box((0.302, 0.372, 1.07), (0.030, 0.050, 0.185), "PlasticBlack", bevel=0.014, bevel_segs=2)
    mb.box((0.320, 0.372, 1.115), (0.022, 0.070, 0.036), "DarkSteel", bevel=0.012)
    mb.cylinder((0.318, 0.372, 1.005), 0.017, 0.012, "Chrome", axis="X", segments=16)
    # brand strip above HMI
    mb.label_plate((0.300, 0.0, 1.855), 0.76, 0.188, "BrandAGV", normal="+X", thickness=0.012,
                   backing="PaintGraphite", bevel=0.004)
    # HMI bezel assembly
    mb.box((0.300, 0.0, 1.475), (0.060, 0.55, 0.375), "PaintGraphite", bevel=0.026, bevel_segs=2)
    mb.box((0.332, 0.0, 1.475), (0.020, 0.505, 0.325), "PlasticBlack", bevel=0.012)
    # status LEDs above the screen
    for i, (m, yy) in enumerate((("LedGreen", -0.17), ("LedGreen", -0.11), ("BeaconAmber", -0.05), ("LedBlue", 0.01))):
        mb.cylinder((0.342, yy, 1.685), 0.011, 0.014, m, axis="X", segments=12)
        mb.cylinder((0.337, yy, 1.685), 0.018, 0.016, "DarkSteel", axis="X", segments=14)
    mb.box((0.343, 0.28, 1.68), (0.012, 0.13, 0.035), "PlasticBlack", bevel=0.006)
    mb.plane((0.351, 0.28, 1.68), 0.115, 0.022, "WarnElectric", normal="+X",
             uv_rect=(0.08, 0.6, 0.92, 0.98)) if False else None
    # controls row
    mb.box((0.300, 0.0, 1.155), (0.018, 0.70, 0.115), "PaintGraphite", bevel=0.014, bevel_segs=2)
    _button(mb, (0.316, -0.26, 1.155), "LedGreen", radius=0.033)
    _button(mb, (0.316, -0.16, 1.155), "LedBlue", radius=0.033)
    _button(mb, (0.316, -0.06, 1.155), "BeaconAmber", radius=0.033)
    # rotary selector
    mb.cylinder((0.320, 0.06, 1.155), 0.046, 0.020, "PlasticBlack", axis="X", segments=24)
    mb.cylinder((0.334, 0.06, 1.155), 0.038, 0.030, "PlasticBlack", axis="X", segments=24)
    mb.box((0.356, 0.06, 1.175), (0.016, 0.012, 0.050), "PlasticWhite", bevel=0.004)
    # e-stop
    _estop(mb, (0.316, 0.265, 1.155))
    # small key switch + USB port
    mb.cylinder((0.318, 0.155, 1.155), 0.024, 0.022, "Chrome", axis="X", segments=20)
    mb.box((0.336, 0.155, 1.155), (0.015, 0.008, 0.026), "PlasticBlack", bevel=0.002)
    mb.box((0.300, 0.31, 0.955), (0.022, 0.15, 0.06), "PlasticBlack", bevel=0.010)
    mb.box((0.315, 0.31, 0.955), (0.010, 0.080, 0.024), "DarkSteel", bevel=0.003)
    # little engraved legend strips under buttons
    for yy, ww in ((-0.26, 0.105), (-0.16, 0.105), (-0.06, 0.105), (0.06, 0.10), (0.265, 0.115)):
        mb.box((0.302, yy, 1.082), (0.012, ww, 0.026), "PlasticBlack", bevel=0.004)
        mb.box((0.309, yy, 1.082), (0.004, ww * 0.64, 0.007), "PlasticWhite", bevel=0.001)
    # door lower equipment: vent, nameplate, warning labels
    _vent_front(mb, 0.300, -0.12, 0.60, 0.44, 0.40, slats=8)
    mb.label_plate((0.300, 0.26, 0.74), 0.28, 0.187, "PlateCabinet", normal="+X", thickness=0.012,
                   backing="PaintLightGray", bevel=0.005)
    mb.label_plate((0.300, 0.26, 0.92), 0.22, 0.124, "WarnElectric", normal="+X", thickness=0.007,
                   backing="PaintYellow", bevel=0.003)
    mb.label_plate((0.300, -0.27, 0.29), 0.18, 0.10, "WarnMech", normal="+X", thickness=0.006,
                   backing="PaintLightGray", bevel=0.002)
    # document pocket / schematic holder
    mb.box((0.300, 0.10, 0.285), (0.018, 0.34, 0.25), "PlasticBlack", bevel=0.014, bevel_segs=2)
    mb.box((0.311, 0.10, 0.288), (0.010, 0.295, 0.205), "PlasticWhite", bevel=0.006)
    for k in range(5):
        mb.box((0.318, 0.10, 0.225 + k * 0.029), (0.004, 0.24 - (k % 2) * 0.06, 0.006), "DarkSteel", bevel=0.001)
    mb.box((0.310, 0.245, 0.288), (0.012, 0.045, 0.21), "PaintOrange", bevel=0.006)
    # side (-Y) service panel
    mb.box((0.0, -0.497, 1.065), (0.36, 0.024, 1.48), "PaintLightGray", bevel=0.022, bevel_segs=2)
    for bx in (-0.15, 0.15):
        for bz in (0.38, 1.05, 1.74):
            _bolt(mb, (bx, -0.513, bz), axis="Y", r=0.012, h=0.020)
    _vent_side(mb, 0.0, -0.512, 0.53, 0, -1, 0.27, 0.30, slats=7)
    mb.label_plate((0.0, -0.514, 1.72), 0.48, 0.12, "BrandAGV", normal="-Y", thickness=0.008,
                   backing="PaintGraphite", bevel=0.003)
    mb.label_plate((0.0, -0.514, 1.04), 0.27, 0.18, "PlateCabinet", normal="-Y", thickness=0.008,
                   backing="PaintLightGray", bevel=0.004)
    mb.label_plate((0.04, -0.514, 0.84), 0.19, 0.105, "WarnElectric", normal="-Y", thickness=0.006,
                   backing="PaintYellow", bevel=0.003)
    # carry handles on the -Y side
    for hz in (0.77, 1.35):
        mb.box((-0.20, -0.520, hz), (0.09, 0.045, 0.035), "PaintOrange", bevel=0.012, bevel_segs=2)
    # right (+Y) side vents
    mb.box((0.0, 0.497, 1.065), (0.34, 0.022, 1.42), "PaintLightGray", bevel=0.020, bevel_segs=2)
    _vent_side(mb, 0.0, 0.512, 0.62, 0, 1, 0.27, 0.44, slats=9)
    mb.label_plate((0.0, 0.514, 1.45), 0.30, 0.10, "WarnElectric", normal="+Y", thickness=0.007,
                   backing="PaintYellow", bevel=0.003)
    # rear door + cable entry + large cables to floor
    mb.box((-0.252, 0.0, 1.065), (0.035, 0.90, 1.75), "PaintLightGray", bevel=0.020, bevel_segs=2)
    for hz in (0.36, 1.0, 1.62):
        mb.cylinder((-0.274, 0.43, hz), 0.016, 0.10, "DarkSteel", axis="Z", segments=12)
    mb.box((-0.274, -0.30, 1.10), (0.024, 0.045, 0.22), "PlasticBlack", bevel=0.011)
    for k in range(5):
        mb.box((-0.286, 0.03, 0.55 + k * 0.036), (0.016, 0.46, 0.017), "PlasticBlack", bevel=0.005)
    # bottom cable glands / cables
    for k, cy in enumerate((-0.30, -0.10, 0.10, 0.30)):
        mb.cylinder((-0.16, cy, 0.14), 0.045, 0.06, "DarkSteel", axis="Z", segments=16)
        mb.cylinder((-0.16, cy, 0.085), 0.034, 0.055, "RubberBlack", axis="Z", segments=14)
        mb.tube([(-0.16, cy, 0.06), (-0.20, cy * 1.07, 0.03), (-0.30, cy * 1.12, 0.022),
                 (-0.42, cy * 1.16, 0.020), (-0.54, cy * 1.20, 0.022)], 0.026, "RubberBlack", sides=9, samples=4)
    # roof cable glands + lifting eyes
    for k, (gx, gy) in enumerate([(-0.12, -0.28), (-0.12, 0.28), (0.08, -0.33), (0.08, 0.33)]):
        mb.cylinder((gx, gy, 2.035), 0.045, 0.06, "SteelBrushed", axis="Z", segments=18)
        mb.cylinder((gx, gy, 2.070), 0.032, 0.026, "RubberBlack", axis="Z", segments=16)
        mb.tube([(gx, gy, 2.06), (gx - 0.06, gy * 1.08, 2.10), (gx - 0.17, gy * 1.12, 2.07),
                 (gx - 0.26, gy * 1.15, 1.98)], 0.016, "RubberBlack", sides=8, samples=4)
    for sx in (-0.15, 0.15):
        for sy in (-0.36, 0.36):
            mb.tube([(sx, sy, 2.005), (sx, sy, 2.075), (sx + 0.07, sy, 2.075), (sx + 0.07, sy, 2.005)],
                    0.014, "SteelBrushed", sides=8, samples=4)
    body = L.make_object("CabinetBody", mb, parent=root)
    # HMI screen as independent mesh node (so a live CanvasTexture can replace its material)
    hmi_mb = L.MeshBuilder("HMI")
    hmi_mb.plane((0, 0, 0), 0.43, 0.268, "HMI", normal="+X")
    hmi = L.make_object("HMI", hmi_mb, parent=root, location=(0.3455, 0.0, 1.475))
    glb = L.MODELS / "control_cabinet.glb"
    L.export_glb(glb)
    L.save_blend("control_cabinet")
    print("CABINET STATS", {"CabinetBody": sum(len(p.vertices) - 2 for p in body.data.polygons),
                            "HMI": sum(len(p.vertices) - 2 for p in hmi.data.polygons)})
    return glb


# ===========================================================================
# HMI PEDESTAL
# ===========================================================================
def build_hmi_pedestal():
    L.clear_scene()
    root = L.make_empty("HMIRoot")
    mb = L.MeshBuilder("HMIBody")
    # floor plate + anchors
    mb.box((0, 0, 0.022), (0.56, 0.50, 0.044), "DarkSteel", bevel=0.016, bevel_segs=2)
    mb.box((0, 0, 0.052), (0.44, 0.38, 0.026), "PaintGraphite", bevel=0.018, bevel_segs=2)
    for sx in (-0.22, 0.22):
        for sy in (-0.18, 0.18):
            mb.cylinder((sx, sy, 0.074), 0.036, 0.022, "SteelBrushed", axis="Z", segments=16, smooth=False)
            mb.cylinder((sx, sy, 0.097), 0.025, 0.042, "DarkSteel", axis="Z", segments=6, smooth=False)
    # orange corner guards
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.228, sy * 0.19, 0.032), (0.085, 0.085, 0.050), "PaintOrange", bevel=0.020, bevel_segs=2)
    # stainless column root casting + column
    mb.box((0, 0, 0.125), (0.24, 0.26, 0.13), "PaintGraphite", bevel=0.032, bevel_segs=2)
    mb.cylinder((0, 0, 0.20), 0.075, 0.06, "Galvanized", axis="Z", segments=28)
    mb.box((0, 0, 0.59), (0.135, 0.175, 0.92), "SteelBrushed", bevel=0.024, bevel_segs=2)
    # column front inset strip / screws
    mb.box((0.069, 0, 0.57), (0.012, 0.095, 0.66), "PaintGraphite", bevel=0.010)
    for bz in (0.28, 0.56, 0.86):
        mb.cylinder((0.077, 0.0, bz), 0.012, 0.012, "Chrome", axis="X", segments=12)
    # orange collars
    for cz in (0.28, 0.93):
        mb.box((0, 0, cz), (0.153, 0.193, 0.052), "PaintOrange", bevel=0.018, bevel_segs=2)
        for sy in (-0.070, 0.070):
            _bolt(mb, (0.078, sy, cz), axis="X", r=0.010, h=0.018)
    # rear cable conduit from floor to console
    mb.tube([(-0.11, 0.04, 0.075), (-0.15, 0.06, 0.19), (-0.125, 0.075, 0.50), (-0.11, 0.085, 0.86),
             (-0.06, 0.085, 1.02), (-0.015, 0.07, 1.10)], 0.026, "RubberBlack", sides=9, samples=5)
    mb.tube([(-0.13, -0.05, 0.11), (-0.165, -0.04, 0.34), (-0.14, -0.02, 0.68), (-0.095, 0.02, 0.96),
             (-0.04, 0.04, 1.07)], 0.016, "RubberBlack", sides=8, samples=5)
    for bz in (0.24, 0.68, 0.93):
        mb.box((-0.079, 0.0, bz), (0.065, 0.12, 0.038), "PaintGraphite", bevel=0.010)
        _bolt(mb, (-0.112, 0.0, bz), axis="X", r=0.010, h=0.018)
    # ---- tilted console head ----
    ang = -0.34
    C = Vector((0.018, 0.0, 1.225))
    R = Euler((0, ang, 0), "XYZ").to_matrix()

    def W(local):
        return C + R @ Vector(local)

    # neck / tilt joint
    mb.box((0.0, 0, 1.085), (0.19, 0.24, 0.11), "PaintGraphite", bevel=0.030, bevel_segs=2)
    mb.cylinder((0.0, 0, 1.135), 0.078, 0.30, "DarkSteel", axis="Y", segments=28)
    for sy in (-1, 1):
        mb.cylinder((0.0, sy * 0.155, 1.135), 0.092, 0.032, "PaintOrange", axis="Y", segments=28)
        mb.cylinder((0.0, sy * 0.177, 1.135), 0.050, 0.020, "SteelBrushed", axis="Y", segments=20)
        _bolt(mb, (0.0, sy * 0.192, 1.135), axis="Y", r=0.014, h=0.024)
    # supporting bracket up into head
    mb.box(tuple(W((0.0, 0.0, -0.265))), (0.16, 0.22, 0.10), "PaintGraphite", bevel=0.030, bevel_segs=2,
           rotation=(0, ang, 0))
    # console housing (local frame: +X is screen normal, +Y width, +Z up)
    mb.box(tuple(W((0, 0, 0))), (0.155, 0.62, 0.46), "PaintGraphite", bevel=0.040, bevel_segs=2, rotation=(0, ang, 0))
    mb.box(tuple(W((0.058, 0, 0))), (0.050, 0.585, 0.425), "PaintLightGray", bevel=0.032, bevel_segs=2, rotation=(0, ang, 0))
    mb.box(tuple(W((0.083, 0, 0.042))), (0.035, 0.565, 0.360), "PaintGraphite", bevel=0.022, bevel_segs=2, rotation=(0, ang, 0))
    mb.box(tuple(W((0.104, 0, 0.042))), (0.015, 0.515, 0.300), "PlasticBlack", bevel=0.012, rotation=(0, ang, 0))
    # top & bottom bezel lips, orange corner bumpers
    n = R @ Vector((1, 0, 0))
    for sy in (-1, 1):
        for sz in (-1, 1):
            mb.box(tuple(W((0.060, sy * 0.286, sz * 0.205))), (0.075, 0.070, 0.070), "PaintOrange", bevel=0.020, bevel_segs=2,
                   rotation=(0, ang, 0))
    # screen bezel text plate
    mb.label_plate(tuple(W((0.102, 0, 0.235))), 0.27, 0.038, "BrandAGV", normal=n, thickness=0.005,
                   backing="PaintGraphite", bevel=0.002)
    # control buttons on lower bezel strip
    strip = W((0.088, 0.0, -0.175))
    mb.box(tuple(strip), (0.018, 0.52, 0.085), "PaintGraphite", bevel=0.014, bevel_segs=2, rotation=(0, ang, 0))
    btn_specs = [(-0.20, "LedGreen", 0.030), (-0.125, "LedBlue", 0.030), (-0.05, "BeaconAmber", 0.030)]
    for yy, m, rr in btn_specs:
        p = W((0.102, yy, -0.176))
        mb.cylinder(p, rr * 1.35, 0.028, "PlasticBlack", axis="X", rotation=(0, ang, 0), segments=20)
        mb.cylinder(p + n * 0.018, rr * 1.18, 0.016, "SteelBrushed", axis="X", rotation=(0, ang, 0), segments=20)
        mb.cylinder(p + n * 0.030, rr, 0.024, m, axis="X", rotation=(0, ang, 0), segments=20)
    # key switch and emergency stop
    p = W((0.102, 0.085, -0.176))
    mb.cylinder(p, 0.026, 0.016, "SteelBrushed", axis="X", rotation=(0, ang, 0), segments=18)
    mb.cylinder(p + n * 0.014, 0.019, 0.026, "PlasticBlack", axis="X", rotation=(0, ang, 0), segments=18)
    p = W((0.092, 0.205, -0.172))
    mb.box(tuple(W((0.095, 0.205, -0.172))), (0.018, 0.115, 0.115), "EStopYellow", bevel=0.020, bevel_segs=2, rotation=(0, ang, 0))
    mb.cylinder(p + n * 0.012, 0.046, 0.026, "PlasticBlack", axis="X", rotation=(0, ang, 0), segments=24)
    mb.cylinder(p + n * 0.032, 0.049, 0.034, "EStopRed", axis="X", rotation=(0, ang, 0), segments=24)
    mb.cylinder(p + n * 0.054, 0.036, 0.018, "EStopRed", axis="X", rotation=(0, ang, 0), segments=24, r_top=0.028)
    # badge / QR reader under screen on the -Y side
    p = W((0.080, -0.262, -0.10))
    mb.box(tuple(W((0.074, -0.235, -0.105))), (0.042, 0.085, 0.125), "PlasticBlack", bevel=0.016, bevel_segs=2, rotation=(0, ang, 0))
    mb.box(tuple(W((0.098, -0.235, -0.085))), (0.012, 0.055, 0.040), "SensorGlass", bevel=0.006, rotation=(0, ang, 0))
    mb.box(tuple(W((0.098, -0.235, -0.128))), (0.010, 0.045, 0.012), "LedBlue", bevel=0.004, rotation=(0, ang, 0))
    # rear vent & cable gland on console
    for k in range(4):
        mb.box(tuple(W((-0.082, 0.0, -0.10 + k * 0.038))), (0.015, 0.38, 0.020), "PlasticBlack", bevel=0.005, rotation=(0, ang, 0))
    mb.cylinder(tuple(W((-0.093, 0.0, -0.155))), 0.044, 0.045, "SteelBrushed", axis="X", rotation=(0, ang, 0), segments=18)
    mb.tube([tuple(W((-0.09, 0.0, -0.16))), (-0.09, 0.015, 1.07), (-0.075, 0.03, 1.04), (-0.04, 0.04, 1.03)],
            0.023, "RubberBlack", sides=8, samples=4)
    # top status beacon
    p = W((0.0, 0.0, 0.255))
    mb.cylinder(p, 0.036, 0.055, "PlasticBlack", axis="Z", rotation=(0, ang, 0), segments=18)
    mb.cylinder(p + R @ Vector((0, 0, 0.045)), 0.028, 0.055, "LedGreen", axis="Z", rotation=(0, ang, 0), segments=18)
    # push handle across the back (static orange rail)
    mb.tube([(-0.075, -0.255, 1.33), (-0.16, -0.285, 1.335), (-0.17, -0.285, 1.36), (-0.17, -0.285, 1.44),
             (-0.16, -0.285, 1.46), (-0.075, -0.255, 1.46)], 0.018, "PaintOrange", sides=10, samples=4)
    mb.tube([(-0.075, 0.255, 1.33), (-0.16, 0.285, 1.335), (-0.17, 0.285, 1.36), (-0.17, 0.285, 1.44),
             (-0.16, 0.285, 1.46), (-0.075, 0.255, 1.46)], 0.018, "PaintOrange", sides=10, samples=4)
    # column label + base warning
    mb.label_plate((0.073, 0.0, 0.73), 0.30, 0.13, "BrandAGV", normal="+X", thickness=0.008,
                   backing="PaintGraphite", bevel=0.003)
    mb.label_plate((0.0, -0.256, 0.033), 0.20, 0.075, "WarnElectric", normal="-Y", thickness=0.005,
                   backing="PaintLightGray", bevel=0.002)
    # foot rest / cable guard at base front
    mb.box((0.285, 0.0, 0.036), (0.075, 0.34, 0.045), "PaintOrange", bevel=0.016, bevel_segs=2)
    body = L.make_object("HMIBody", mb, parent=root)
    # HMI screen as its own node
    hmi_mb = L.MeshBuilder("HMI")
    hmi_mb.plane((0, 0, 0), 0.475, 0.278, "HMI", normal="+X")
    hmi_center = W((0.113, 0.0, 0.042))
    hmi = L.make_object("HMI", hmi_mb, parent=root, location=tuple(hmi_center), rotation=(0, ang, 0))
    glb = L.MODELS / "hmi_pedestal.glb"
    L.export_glb(glb)
    L.save_blend("hmi_pedestal")
    print("HMI PEDESTAL STATS", {"HMIBody": sum(len(p.vertices) - 2 for p in body.data.polygons),
                                 "HMI": sum(len(p.vertices) - 2 for p in hmi.data.polygons)})
    return glb


if __name__ == "__main__":
    build_control_cabinet()
    build_hmi_pedestal()
