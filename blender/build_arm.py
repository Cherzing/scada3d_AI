"""
HA-410 six-axis palletizing robot (original design for HENGAN Chongqing Phase III).
Blender axes: +X forward, +Y left, +Z up (exported Y-up).  Root = ArmRoot (base mesh).
Joint hierarchy (each joint origin on its rotation axis):
    ArmRoot -> J1(+Y yaw) -> J2(pitch) -> J3(pitch) -> J4(roll) -> J5(pitch) -> J6(roll) -> Gripper -> ToolTip
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

RAD = math.radians

J1_Z = 0.450
J2_LOCAL_Z = 1.030
L_UPPER = 1.260
L_FORE = 1.040
J5_LOCAL_X = 0.200
J6_LOCAL_X = 0.140
GRIP_LOCAL_X = 0.075
TOOL_TIP_X = 0.455

J1_ANGLE = 0.0
J2_ANGLE = 60.0
J3_ANGLE = -52.0
J4_ANGLE = 0.0
J5_ANGLE = 8.0
J6_ANGLE = 0.0


def _bolt(mb, center, axis="Y", m="DarkSteel", r=0.013, h=0.022, seg=6, washer=True):
    mb.cylinder(center, r, h, m, axis=axis, segments=seg, smooth=False)
    if washer:
        mb.cylinder(center, r * 1.65, h * 0.34, "SteelBrushed", axis=axis, segments=12, smooth=False)


def _bolt_y(mb, x, z, y_face, side=-1, r=0.013, h=0.022, m="DarkSteel", rc=0.0, n=1, phase=0.0):
    for k in range(n):
        a = phase + k * math.tau / max(n, 1)
        _bolt(mb, (x + math.cos(a) * rc, y_face + side * h * 0.42, z + math.sin(a) * rc), axis="Y", m=m, r=r, h=h)


def _bolt_x(mb, y, z, x_face, side=1, r=0.013, h=0.022, m="DarkSteel", rc=0.0, n=1, phase=0.0):
    for k in range(n):
        a = phase + k * math.tau / max(n, 1)
        _bolt(mb, (x_face + side * h * 0.42, y + math.cos(a) * rc, z + math.sin(a) * rc), axis="X", m=m, r=r, h=h)


def _hex_plate(profile, depth, m, plane, center, bevel=0.03, segs=1, rot=None):
    """helper so verbose profiles stay readable"""
    return dict(profile=profile, depth=depth, m=m, plane=plane, center=center, bevel=bevel, bevel_segs=segs, rotation=rot)


def _hazard_plane(mb, center, width, height, normal="+X", rot=None, txt_scale=2.6):
    uv = (0, 0, width * txt_scale, height * txt_scale)
    mb.plane(center, width, height, "Chevron", normal=normal, uv_rect=uv, rotation=rot)


def _arc_plate(mb, center, r_in, r_out, a0, a1, thickness, m, axis="Y", seg=14, bevel=0.0):
    """Extruded arc band in XZ plane (extruded along Y) or other plane if needed; default axis Y."""
    pts = []
    for i in range(seg + 1):
        a = a0 + (a1 - a0) * i / seg
        pts.append((center[0] + math.cos(a) * r_out, center[2] + math.sin(a) * r_out))
    for i in range(seg, -1, -1):
        a = a0 + (a1 - a0) * i / seg
        pts.append((center[0] + math.cos(a) * r_in, center[2] + math.sin(a) * r_in))
    mb.extrude_profile(pts, thickness, m, plane="XZ", center=(0, center[1], 0), bevel=bevel)


def _build_armroot(mb):
    # ground plate / anchor shim
    oct_outer = [(-.47, -.40), (.47, -.40), (.54, -.33), (.54, .33), (.47, .40), (-.47, .40), (-.54, .33), (-.54, -.33)]
    oct_foot = [(-.44, -.375), (.44, -.375), (.505, -.31), (.505, .31), (.44, .375), (-.44, .375), (-.505, .31), (-.505, -.31)]
    mb.extrude_profile(oct_outer, 0.030, "DarkSteel", plane="XY", center=(0, 0, 0.016), bevel=0.008)
    mb.extrude_profile(oct_foot, 0.085, "PaintGraphite", plane="XY", center=(0, 0, 0.075), bevel=0.028, bevel_segs=2)
    # yellow/orange bevel edge accent around the foot
    _hazard_plane(mb, (0.0, 0.0, 0.120), 0.96, 0.07, normal="+X", rot=(0, 0, 0)) if False else None
    for sx in (-1, 1):
        _hazard_plane(mb, (sx * 0.506, 0, 0.075), 0.26, 0.060, normal="+X" if sx > 0 else "-X", rot=(math.pi / 2, 0, 0))
    # anchor bolts + washers
    for sx in (-1, 1):
        for sy in (-1, 1):
            for (bx, by_) in ((0.405, 0.285), (0.275, 0.335)):
                mb.cylinder((sx * bx, sy * by_, 0.128), 0.048, 0.020, "SteelBrushed", axis="Z", segments=16, smooth=False)
                mb.cylinder((sx * bx, sy * by_, 0.165), 0.031, 0.060, "DarkSteel", axis="Z", segments=6, smooth=False)
                mb.cylinder((sx * bx, sy * by_, 0.198), 0.020, 0.020, "Galvanized", axis="Z", segments=12, smooth=False)
    # corner hazard / lifting guards
    for sx in (-1, 1):
        for sy in (-1, 1):
            mb.box((sx * 0.40, sy * 0.30, 0.128), (0.13, 0.09, 0.014), "PaintOrange", bevel=0.008)
    # cast pedestal
    mb.cylinder((0, 0, 0.215), 0.375, 0.20, "PaintGraphite", axis="Z", segments=36, uv_scale=0.8)
    mb.cylinder((0, 0, 0.148), 0.405, 0.060, "PaintOrange", axis="Z", segments=36)
    mb.cylinder((0, 0, 0.340), 0.365, 0.060, "DarkSteel", axis="Z", segments=36)
    # cast ribs around the pedestal (8 radial gussets)
    for k in range(8):
        a = k * math.tau / 8 + math.tau / 16
        # radial rib boxes placed around drum
        px, py = math.cos(a) * 0.335, math.sin(a) * 0.335
        mb.box((px, py, 0.205), (0.085, 0.20, 0.16), "PaintGraphite", bevel=0.022,
               rotation=(0, 0, a - math.pi / 2))
    # top bearing flange
    mb.cylinder((0, 0, 0.395), 0.385, 0.060, "Galvanized", axis="Z", segments=40)
    _bolt_y(mb, 0, 0, 0, n=0)  # no-op placeholder
    for k in range(16):
        a = k * math.tau / 16
        _bolt(mb, (math.cos(a) * 0.340, math.sin(a) * 0.340, 0.432), axis="Z", r=0.018, h=0.030)
    # pedestal vent panels on -Y and +Y sides
    for sy in (-1, 1):
        for k, vx in enumerate((-0.19, 0.0, 0.19)):
            # panels tangent to the pedestal drum
            mb.box((vx, sy * 0.365, 0.235), (0.13, 0.040, 0.115), "DarkSteel", bevel=0.016,
                   rotation=(0, 0, 0))
            for j in range(4):
                mb.box((vx, sy * 0.388, 0.202 + j * 0.022), (0.095, 0.012, 0.010), "PlasticBlack", bevel=0.003)
    # front nameplate (+X face)
    mb.label_plate((0.384, 0.0, 0.255), 0.30, 0.20, "PlateArm", normal="+X", thickness=0.016,
                   backing="PaintLightGray", bevel=0.006, border=0.0)
    # warning labels
    mb.label_plate((0.155, -0.368, 0.255), 0.18, 0.10, "WarnMech", normal="-Y", thickness=0.006,
                   backing="PaintLightGray", bevel=0.003)
    mb.label_plate((-0.18, -0.368, 0.255), 0.14, 0.08, "WarnElectric", normal="-Y", thickness=0.006,
                   backing="PaintLightGray", bevel=0.003)
    # rear cable entry box + heavy power cables
    mb.box((-0.375, 0.0, 0.235), (0.14, 0.32, 0.22), "PaintLightGray", bevel=0.028, bevel_segs=2)
    mb.box((-0.448, 0.0, 0.235), (0.020, 0.26, 0.17), "DarkSteel", bevel=0.008)
    for k, cy in enumerate((-0.10, 0.0, 0.10)):
        mb.cylinder((-0.462, cy, 0.19), 0.038, 0.065, "SteelBrushed", axis="X", segments=16)
        mb.cylinder((-0.496, cy, 0.19), 0.033, 0.035, "RubberBlack", axis="X", segments=14)
        mb.tube([(-0.505, cy, 0.19), (-0.56, cy * 1.12, 0.13), (-0.655, cy * 1.3, 0.035),
                 (-0.77, cy * 1.45, 0.014), (-0.88, cy * 1.55, 0.015)], 0.025, "RubberBlack", sides=9, samples=5)
    for k, cy in enumerate((-0.07, 0.07)):
        mb.cylinder((-0.462, cy, 0.315), 0.020, 0.05, "Galvanized", axis="X", segments=12)
        mb.tube([(-0.49, cy, 0.315), (-0.55, cy, 0.28), (-0.59, cy * 1.2, 0.10), (-0.67, cy * 1.2, 0.018),
                 (-0.78, cy * 1.25, 0.013)], 0.012, "RubberBlack", sides=7, samples=4)
    # lifting eyebolts at four corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            bx, by_, bz = sx * 0.435, sy * 0.325, 0.127
            mb.tube([(bx, by_ - 0.035, bz), (bx, by_ - 0.035, bz + 0.055), (bx, by_ + 0.035, bz + 0.055),
                     (bx, by_ + 0.035, bz)], 0.012, "SteelBrushed", sides=8, samples=4)
    # service step / kick plate at the front base
    mb.box((0.42, 0.0, 0.055), (0.07, 0.50, 0.055), "PaintOrange", bevel=0.015)
    _hazard_plane(mb, (0.457, 0.0, 0.055), 0.42, 0.045, normal="+X")


def _build_j1(mb):
    """Turntable + tall rotating column with shoulder yoke; local z=0 is world z=0.45."""
    shoulder_z = J2_LOCAL_Z
    # yaw bearing + orange index ring
    mb.cylinder((0, 0, 0.040), 0.395, 0.080, "PaintGraphite", axis="Z", segments=40)
    mb.cylinder((0, 0, 0.010), 0.405, 0.026, "PaintOrange", axis="Z", segments=40)
    mb.cylinder((0, 0, 0.088), 0.365, 0.038, "Galvanized", axis="Z", segments=40)
    for k in range(16):
        a = k * math.tau / 16
        _bolt(mb, (math.cos(a) * 0.335, math.sin(a) * 0.335, 0.122), axis="Z", r=0.017, h=0.028)
    # turntable body
    mb.cylinder((0, 0, 0.150), 0.350, 0.080, "PaintArm", axis="Z", segments=40)
    mb.cylinder((0, 0, 0.196), 0.320, 0.030, "PaintOrange", axis="Z", segments=36)
    # sculpted column (side silhouette extruded across Y)
    col_prof = [(-0.335, 0.205), (-0.325, 0.40), (-0.295, 0.64), (-0.245, 0.86), (-0.175, 0.955),
                (0.10, 0.955), (0.195, 0.90), (0.265, 0.72), (0.320, 0.44), (0.335, 0.205)]
    mb.extrude_profile(col_prof, 0.555, "PaintArm", plane="XZ", center=(0, 0, 0), bevel=0.070, bevel_segs=2)
    # front cast panel (+X) with recess
    front_panel = [(0.300, 0.31), (0.292, 0.50), (0.255, 0.70), (0.195, 0.82), (0.115, 0.855),
                   (0.085, 0.80), (0.175, 0.68), (0.222, 0.48), (0.235, 0.31)]
    mb.extrude_profile(front_panel, 0.036, "PaintGraphite", plane="XZ", center=(0, 0.0, 0), bevel=0.020)
    # side cast covers with dark recess + orange spine + model lettering (both sides)
    side_dark = [(-0.245, 0.30), (-0.225, 0.57), (-0.165, 0.79), (-0.07, 0.855), (0.09, 0.84),
                 (0.175, 0.72), (0.215, 0.54), (0.220, 0.31), (0.12, 0.265), (-0.12, 0.265)]
    side_orange = [(-0.175, 0.34), (-0.155, 0.51), (-0.10, 0.66), (-0.01, 0.70), (0.095, 0.66),
                   (0.145, 0.51), (0.150, 0.35), (0.06, 0.315), (-0.09, 0.315)]
    for sy in (-1, 1):
        mb.extrude_profile(side_dark, 0.034, "PaintGraphite", plane="XZ", center=(0, sy * 0.288, 0),
                           bevel=0.025, bevel_segs=1)
        mb.extrude_profile(side_orange, 0.024, "PaintOrange", plane="XZ", center=(0, sy * 0.311, 0),
                           bevel=0.016, bevel_segs=1)
        # bolts on the dark side cover
        for (bx, bz) in ((-0.21, 0.34), (0.19, 0.34), (-0.14, 0.77), (0.13, 0.755)):
            _bolt(mb, (bx, sy * 0.307, bz), axis="Y", r=0.014, h=0.024)
        # upper arm model mark sits on upper part of dark cover -Y side
    mb.label_plate((0.015, -0.323, 0.735), 0.385, 0.096, "ArmMark", normal="-Y", thickness=0.006,
                   backing="PaintGraphite", bevel=0.002, rotation=(0, -0.11, 0))
    # low hazard band on turret sides
    for sy in (-1, 1):
        mb.box((-0.03, sy * 0.329, 0.265), (0.44, 0.028, 0.070), "Chevron", bevel=0.012,
               uv_scale=2.2, grain=0)
    # status LED window on front of column
    mb.box((0.316, -0.12, 0.42), (0.028, 0.055, 0.16), "PlasticBlack", bevel=0.012)
    mb.box((0.331, -0.12, 0.42), (0.014, 0.028, 0.12), "LedBlue", bevel=0.006)
    # shoulder yoke cheeks
    for sy in (-1, 1):
        mb.cylinder((0, sy * 0.287, shoulder_z), 0.302, 0.112, "PaintArm", axis="Y", segments=36, bevel=0.02)
        mb.cylinder((0, sy * 0.350, shoulder_z), 0.235, 0.038, "PaintGraphite", axis="Y", segments=36)
        mb.cylinder((0, sy * 0.374, shoulder_z), 0.168, 0.036, "DarkSteel", axis="Y", segments=32)
        mb.cylinder((0, sy * 0.397, shoulder_z), 0.110, 0.030, "SteelBrushed", axis="Y", segments=28)
        mb.cylinder((0, sy * 0.419, shoulder_z), 0.070, 0.022, "PaintOrange", axis="Y", segments=24)
        _bolt_y(mb, 0, shoulder_z, sy * 0.421, side=sy, r=0.015, h=0.028, rc=0.135, n=8, phase=0.2)
    # bridging cast around the shoulder rear/top
    mb.box((-0.20, 0.0, shoulder_z - 0.015), (0.24, 0.54, 0.36), "PaintArm", bevel=0.075, bevel_segs=2)
    mb.box((-0.295, 0.0, shoulder_z - 0.02), (0.09, 0.34, 0.25), "PaintGraphite", bevel=0.04, bevel_segs=2)
    mb.label_plate((0.19, -0.20, shoulder_z + 0.31), 0.24, 0.072, "WarnMech", normal="-Y", thickness=0.005,
                   backing="PaintLightGray", bevel=0.003, rotation=(-0.25, 0, 0))
    # orange hard-stop blocks near shoulder
    for sy in (-1, 1):
        mb.box((0.24, sy * 0.24, shoulder_z + 0.235), (0.13, 0.10, 0.075), "PaintOrange", bevel=0.024,
               rotation=(0, -0.5, 0))
    # rear cable conduit from base up the back of the column and into the arm service loop
    mb.tube([(-0.30, 0.16, 0.24), (-0.37, 0.20, 0.34), (-0.38, 0.225, 0.55), (-0.34, 0.235, 0.78),
             (-0.29, 0.235, 0.94), (-0.24, 0.22, 1.07), (-0.20, 0.18, 1.13)], 0.036, "RubberBlack", sides=10, samples=5)
    mb.tube([(-0.28, -0.18, 0.24), (-0.34, -0.21, 0.37), (-0.35, -0.235, 0.59), (-0.31, -0.24, 0.82),
             (-0.24, -0.23, 1.02), (-0.16, -0.20, 1.12)], 0.021, "RubberBlack", sides=8, samples=5)
    for z in (0.45, 0.78, 1.02):
        mb.box((-0.335, 0.235, z), (0.085, 0.12, 0.045), "PaintGraphite", bevel=0.012)
        _bolt(mb, (-0.385, 0.235, z), axis="X", r=0.012, h=0.022)
    # lifting eyes on the turret top sides
    for sy in (-1, 1):
        mb.tube([(-0.17, sy * 0.24, shoulder_z + 0.255), (-0.17, sy * 0.24, shoulder_z + 0.335),
                 (-0.11, sy * 0.24, shoulder_z + 0.335), (-0.11, sy * 0.24, shoulder_z + 0.255)],
                0.014, "SteelBrushed", sides=8, samples=4)
    # front lower model badge
    mb.label_plate((0.300, 0.0, 0.30), 0.20, 0.125, "PlateArm", normal="+X", thickness=0.010,
                   backing="PaintLightGray", bevel=0.004)


def _build_j2(mb):
    """Upper arm, shoulder hub and counterweight; local origin = shoulder axis."""
    # shoulder hub
    mb.cylinder((0, 0, 0), 0.235, 0.425, "PaintGraphite", axis="Y", segments=36)
    for sy in (-1, 1):
        mb.cylinder((0, sy * 0.225, 0), 0.155, 0.030, "DarkSteel", axis="Y", segments=32)
        mb.cylinder((0, sy * 0.243, 0), 0.100, 0.020, "SteelBrushed", axis="Y", segments=28)
        mb.cylinder((0, sy * 0.255, 0), 0.060, 0.018, "PaintOrange", axis="Y", segments=24)
        _bolt_y(mb, 0, 0, sy * 0.254, side=sy, r=0.013, h=0.024, rc=0.135, n=8, phase=0.25)
    # main tapered cast beam
    beam = [(-0.085, -0.20), (0.10, -0.265), (0.40, -0.285), (0.72, -0.255), (0.98, -0.215),
            (1.155, -0.165), (1.285, -0.085), (1.285, 0.085), (1.155, 0.165), (0.98, 0.215),
            (0.72, 0.265), (0.40, 0.285), (0.10, 0.270), (-0.085, 0.205)]
    mb.extrude_profile(beam, 0.380, "PaintArm", plane="XZ", center=(0, 0, 0), bevel=0.062, bevel_segs=2)
    # side cast panels
    dark_panel = [(0.03, -0.135), (0.23, -0.185), (0.50, -0.185), (0.79, -0.150), (1.03, -0.095),
                  (1.11, -0.050), (1.11, 0.055), (1.015, 0.105), (0.79, 0.150), (0.50, 0.175),
                  (0.23, 0.150), (0.03, 0.105)]
    orange_spine = [(0.19, -0.045), (0.52, -0.060), (0.83, -0.045), (0.96, -0.018),
                    (0.96, 0.030), (0.83, 0.058), (0.52, 0.065), (0.19, 0.050)]
    for sy in (-1, 1):
        mb.extrude_profile(dark_panel, 0.036, "PaintGraphite", plane="XZ", center=(0, sy * 0.196, 0),
                           bevel=0.024, bevel_segs=1)
        mb.extrude_profile(orange_spine, 0.022, "PaintOrange", plane="XZ", center=(0, sy * 0.222, 0),
                           bevel=0.012, bevel_segs=1)
        for (bx, bz) in ((0.14, -0.105), (0.14, 0.075), (0.93, -0.075), (0.945, 0.070), (0.56, -0.165), (0.56, 0.155)):
            _bolt(mb, (bx, sy * 0.222, bz), axis="Y", r=0.013, h=0.022)
    # applied model lettering on the camera-facing -Y side
    mb.label_plate((0.525, -0.240, 0.066), 0.50, 0.125, "ArmMark", normal="-Y", thickness=0.006,
                   backing="PaintGraphite", bevel=0.002)
    # small hard-stop / limit switch blocks near the elbow
    for sy in (-1, 1):
        mb.box((1.08, sy * 0.225, -0.13), (0.10, 0.055, 0.085), "PaintOrange", bevel=0.018)
        _bolt(mb, (1.08, sy * 0.258, -0.13), axis="Y", r=0.012, h=0.020)
    # elbow bearing housing (J3 rotates inside it)
    mb.cylinder((1.26, 0, 0), 0.230, 0.420, "PaintGraphite", axis="Y", segments=36)
    for sy in (-1, 1):
        mb.cylinder((1.26, sy * 0.205, 0), 0.268, 0.060, "PaintArm", axis="Y", segments=36)
        mb.cylinder((1.26, sy * 0.240, 0), 0.195, 0.030, "PaintGraphite", axis="Y", segments=32)
        _bolt_y(mb, 1.26, 0, sy * 0.238, side=sy, r=0.013, h=0.024, rc=0.225, n=10, phase=0.1)
    # raised casting on top near elbow
    mb.box((1.04, 0.0, 0.225), (0.27, 0.27, 0.085), "PaintArm", bevel=0.04, bevel_segs=2, rotation=(0, 0.22, 0))
    # counterweight at rear
    cw = (-0.44, 0.0, 0.10)
    mb.box(cw, (0.44, 0.46, 0.36), "PaintGraphite", bevel=0.075, bevel_segs=2)
    for sy in (-1, 1):
        mb.box((-0.46, sy * 0.235, 0.12), (0.31, 0.022, 0.085), "PaintOrange", bevel=0.012)
        mb.box((-0.54, sy * 0.205, 0.12), (0.052, 0.032, 0.20), "PaintOrange", bevel=0.012)
        for bx, bz in ((-0.55, 0.225), (-0.35, 0.225), (-0.55, -0.02), (-0.35, -0.02)):
            _bolt(mb, (bx, sy * 0.228, bz), axis="Y", r=0.015, h=0.026)
    mb.box((-0.44, 0.0, 0.285), (0.35, 0.36, 0.022), "PaintOrange", bevel=0.012)
    # lifting eye on counterweight
    mb.tube([(-0.44, -0.05, 0.30), (-0.44, -0.05, 0.37), (-0.44, 0.05, 0.37), (-0.44, 0.05, 0.30)],
            0.016, "SteelBrushed", sides=8, samples=4)
    mb.label_plate((-0.44, -0.235, 0.23), 0.22, 0.07, "WarnMech", normal="-Y", thickness=0.004,
                   backing="PaintYellow", bevel=0.002)
    # cable / hose run along the top of the arm (corrugated black + blue)
    hose_pts = [(-0.14, 0.115, 0.24), (-0.02, 0.13, 0.315), (0.24, 0.12, 0.345), (0.52, 0.105, 0.35),
                (0.80, 0.085, 0.31), (1.02, 0.065, 0.255), (1.15, 0.055, 0.235), (1.20, 0.05, 0.215)]
    mb.tube(hose_pts, 0.031, "RubberBlack", sides=10, samples=4)
    mb.tube([(p[0], p[1] + 0.062, p[2] - 0.02) for p in hose_pts], 0.017, "RubberBlue", sides=8, samples=4)
    for hx in (0.16, 0.50, 0.86, 1.11):
        mb.box((hx, 0.125, 0.342 - (0.0 if hx < 0.8 else 0.02)), (0.055, 0.18, 0.075), "PaintGraphite", bevel=0.016,
               rotation=(0, 0.02 if hx < 0.8 else -0.18, 0))
        for sy in (-0.072, 0.072):
            _bolt(mb, (hx, 0.125 + sy, 0.385 - (0.0 if hx < 0.8 else 0.02)), axis="Z", r=0.011, h=0.02)
    # service loop near shoulder (dresses the rotating joint)
    loop = [(-0.10, 0.19, -0.20), (-0.27, 0.215, -0.335), (-0.45, 0.225, -0.31), (-0.535, 0.205, -0.15),
            (-0.50, 0.18, 0.07), (-0.35, 0.16, 0.235), (-0.20, 0.135, 0.285), (-0.10, 0.13, 0.27)]
    mb.tube(loop, 0.028, "RubberBlack", sides=10, samples=5)
    mb.tube([(p[0] + 0.04, p[1]-0.07, p[2] - 0.02) for p in loop[:7]], 0.014, "RubberBlue", sides=7, samples=4)
    # handle / step loop near elbow for service
    mb.tube([(0.92, -0.20, -0.15), (0.92, -0.285, -0.19), (0.92, -0.285, 0.04), (0.92, -0.20, 0.07)],
            0.014, "SteelBrushed", sides=8, samples=4)
    # warning label near shoulder
    mb.label_plate((0.19, -0.212, 0.17), 0.17, 0.095, "WarnPinch", normal="-Y", thickness=0.005,
                   backing="PaintYellow", bevel=0.002, rotation=(0, 0.0, 0))


def _build_j3(mb):
    """Forearm + elbow hub; local origin = elbow axis."""
    mb.cylinder((0, 0, 0), 0.205, 0.365, "PaintGraphite", axis="Y", segments=36)
    for sy in (-1, 1):
        mb.cylinder((0, sy * 0.205, 0), 0.145, 0.035, "DarkSteel", axis="Y", segments=30)
        mb.cylinder((0, sy * 0.224, 0), 0.090, 0.022, "SteelBrushed", axis="Y", segments=26)
        mb.cylinder((0, sy * 0.238, 0), 0.052, 0.018, "PaintOrange", axis="Y", segments=22)
        _bolt_y(mb, 0, 0, sy * 0.235, side=sy, r=0.012, h=0.022, rc=0.115, n=7, phase=0.15)
    fore = [(-0.02, -0.15), (0.12, -0.18), (0.34, -0.20), (0.61, -0.185), (0.86, -0.150),
            (1.005, -0.110), (1.065, -0.060), (1.065, 0.065), (1.005, 0.112), (0.86, 0.150),
            (0.61, 0.185), (0.34, 0.196), (0.12, 0.175), (-0.02, 0.145)]
    mb.extrude_profile(fore, 0.315, "PaintArm", plane="XZ", center=(0, 0, 0), bevel=0.048, bevel_segs=2)
    dark_panel = [(0.10, -0.10), (0.30, -0.14), (0.58, -0.135), (0.82, -0.10), (0.933, -0.055),
                  (0.933, 0.050), (0.82, 0.095), (0.58, 0.125), (0.30, 0.125), (0.10, 0.085)]
    orange_spine = [(0.22, -0.035), (0.54, -0.045), (0.76, -0.035), (0.855, -0.012),
                    (0.855, 0.022), (0.76, 0.044), (0.54, 0.048), (0.22, 0.035)]
    for sy in (-1, 1):
        mb.extrude_profile(dark_panel, 0.030, "PaintGraphite", plane="XZ", center=(0, sy * 0.164, 0),
                           bevel=0.020, bevel_segs=1)
        mb.extrude_profile(orange_spine, 0.020, "PaintOrange", plane="XZ", center=(0, sy * 0.185, 0),
                           bevel=0.010, bevel_segs=1)
        for (bx, bz) in ((0.17, -0.075), (0.17, 0.06), (0.86, -0.065), (0.855, 0.055), (0.52, -0.115), (0.52, 0.105)):
            _bolt(mb, (bx, sy * 0.184, bz), axis="Y", r=0.011, h=0.020)
    # small model lettering near elbow side
    mb.label_plate((0.46, -0.204, 0.062), 0.305, 0.076, "ArmMark", normal="-Y", thickness=0.004,
                   backing="PaintGraphite", bevel=0.002)
    # wrist-end cast collar
    mb.cylinder((0.995, 0, 0), 0.128, 0.085, "PaintGraphite", axis="X", segments=28)
    mb.cylinder((1.010, 0, 0), 0.142, 0.028, "PaintOrange", axis="X", segments=28)
    _bolt_x(mb, 0, 0, 1.045, side=1, r=0.012, h=0.022, rc=0.095, n=6)
    # dress pack: black corrugated hose + blue line along the top
    hp = [(-0.13, 0.095, 0.155), (-0.06, 0.09, 0.225), (0.14, 0.085, 0.238), (0.40, 0.075, 0.238),
          (0.68, 0.060, 0.215), (0.88, 0.045, 0.175), (0.985, 0.035, 0.135)]
    mb.tube(hp, 0.026, "RubberBlack", sides=9, samples=4)
    mb.tube([(p[0], p[1] + 0.050, p[2] - 0.022) for p in hp], 0.013, "RubberBlue", sides=7, samples=4)
    for hx in (0.16, 0.48, 0.77, 0.94):
        mb.box((hx, 0.082, 0.235 - max(0, (hx - 0.7)) * 0.35), (0.045, 0.135, 0.058), "PaintGraphite", bevel=0.013,
               rotation=(0, 0.0 if hx < 0.7 else 0.35, 0))
        _bolt(mb, (hx, 0.082, 0.268 - max(0, (hx - 0.7)) * 0.35), axis="Z", r=0.010, h=0.018)
    # cable loop at the elbow (attached to forearm)
    loop = [(-0.15, 0.125, 0.125), (-0.23, 0.155, 0.24), (-0.20, 0.17, 0.355), (-0.06, 0.15, 0.365),
            (0.06, 0.11, 0.285), (0.12, 0.095, 0.235)]
    mb.tube(loop, 0.022, "RubberBlack", sides=8, samples=4)
    # small hose loop under wrist
    loop2 = [(0.89, -0.10, -0.15), (0.95, -0.15, -0.23), (1.03, -0.15, -0.20), (1.065, -0.11, -0.15),
             (1.07, -0.07, -0.11)]
    mb.tube(loop2, 0.018, "RubberBlack", sides=8, samples=4)
    # warning label
    mb.label_plate((0.25, -0.184, 0.01), 0.14, 0.078, "WarnPinch", normal="-Y", thickness=0.004,
                   backing="PaintYellow", bevel=0.002)
    # lifting eye
    mb.tube([(0.44, -0.05, 0.195), (0.44, -0.05, 0.255), (0.44, 0.05, 0.255), (0.44, 0.05, 0.195)],
            0.013, "SteelBrushed", sides=8, samples=4)


def _build_j4(mb):
    """Forearm roll collar + wrist yoke; local origin at start of roll collar."""
    # bearing collar
    mb.cylinder((0.055, 0, 0), 0.148, 0.175, "PaintGraphite", axis="X", segments=32)
    mb.cylinder((0.012, 0, 0), 0.155, 0.026, "PaintOrange", axis="X", segments=32)
    mb.cylinder((0.145, 0, 0), 0.130, 0.035, "SteelBrushed", axis="X", segments=30)
    _bolt_x(mb, 0, 0, 0.163, side=1, r=0.012, h=0.020, rc=0.10, n=8)
    # neck casting to wrist yoke
    mb.extrude_profile([(0.135, -0.075), (0.20, -0.105), (0.25, -0.085), (0.25, 0.085), (0.20, 0.105), (0.135, 0.075)],
                       0.225, "PaintGraphite", plane="XZ", center=(0, 0, 0), bevel=0.028, bevel_segs=2)
    mb.cylinder((0.19, 0, 0), 0.115, 0.035, "PaintOrange", axis="X", segments=28)
    # yoke cheeks holding J5
    for sy in (-1, 1):
        mb.cylinder((J5_LOCAL_X, sy * 0.135, 0), 0.140, 0.065, "PaintGraphite", axis="Y", segments=30)
        mb.cylinder((J5_LOCAL_X, sy * 0.174, 0), 0.078, 0.026, "SteelBrushed", axis="Y", segments=24)
        mb.cylinder((J5_LOCAL_X, sy * 0.191, 0), 0.042, 0.020, "PaintOrange", axis="Y", segments=20)
        _bolt_y(mb, J5_LOCAL_X, 0, sy * 0.185, side=sy, r=0.010, h=0.020, rc=0.095, n=6, phase=0.2)
    # small hose / cable from collar to wrist
    mb.tube([(0.07, -0.10, 0.12), (0.10, -0.15, 0.16), (0.17, -0.155, 0.14), (0.225, -0.12, 0.085)],
            0.015, "RubberBlack", sides=8, samples=4)
    mb.label_plate((0.08, -0.152, -0.035), 0.11, 0.062, "WarnPinch", normal="-Y", thickness=0.004,
                   backing="PaintYellow", bevel=0.002, rotation=(0, 0, 0.1))


def _build_j5(mb):
    """Wrist pitch housing; local origin = J5 axis."""
    mb.cylinder((0, 0, 0), 0.112, 0.225, "PaintGraphite", axis="Y", segments=30)
    for sy in (-1, 1):
        mb.cylinder((0, sy * 0.128, 0), 0.072, 0.028, "SteelBrushed", axis="Y", segments=24)
        mb.cylinder((0, sy * 0.146, 0), 0.038, 0.020, "PaintOrange", axis="Y", segments=20)
    # wrist body
    wp = [(-0.085, -0.095), (-0.03, -0.115), (0.05, -0.112), (0.115, -0.080), (0.145, -0.045),
          (0.145, 0.045), (0.115, 0.080), (0.05, 0.112), (-0.03, 0.115), (-0.085, 0.095)]
    mb.extrude_profile(wp, 0.225, "PaintGraphite", plane="XZ", center=(0, 0, 0), bevel=0.032, bevel_segs=2)
    mb.cylinder((0.072, 0, 0), 0.108, 0.035, "PaintOrange", axis="X", segments=28)
    mb.cylinder((0.128, 0, 0), 0.112, 0.022, "DarkSteel", axis="X", segments=28)
    # side plate detail / brand stripe
    for sy in (-1, 1):
        mb.box((0.025, sy * 0.118, 0.035), (0.13, 0.022, 0.055), "PaintArm", bevel=0.012)
        _bolt(mb, (-0.035, sy * 0.133, 0.045), axis="Y", r=0.010, h=0.020)
        _bolt(mb, (0.075, sy * 0.133, 0.045), axis="Y", r=0.010, h=0.020)
    # tiny LED window on top
    mb.box((0.015, 0, 0.133), (0.055, 0.07, 0.018), "LedGreen", bevel=0.006)
    # hose from wrist to gripper
    mb.tube([(0.055, 0.095, 0.085), (0.10, 0.13, 0.10), (0.165, 0.12, 0.085), (0.205, 0.08, 0.055)],
            0.013, "RubberBlack", sides=8, samples=4)


def _build_j6(mb):
    """Tool flange; local origin = J6 axis, flange face at +X."""
    mb.cylinder((0.018, 0, 0), 0.112, 0.036, "DarkSteel", axis="X", segments=30)
    mb.cylinder((0.048, 0, 0), 0.104, 0.058, "SteelBrushed", axis="X", segments=32)
    mb.cylinder((0.073, 0, 0), 0.116, 0.014, "PaintOrange", axis="X", segments=32)
    mb.cylinder((0.086, 0, 0), 0.060, 0.020, "DarkSteel", axis="X", segments=24)
    mb.cylinder((0.097, 0, 0), 0.025, 0.020, "SteelBrushed", axis="X", segments=16)
    _bolt_x(mb, 0, 0, 0.079, side=1, r=0.011, h=0.022, rc=0.078, n=6)
    # alignment dowel
    mb.cylinder((0.079, 0.092, 0.0), 0.010, 0.018, "Chrome", axis="X", segments=12)
    for sy in (-1, 1):
        mb.cylinder((0.026, sy * 0.098, 0.038), 0.023, 0.026, "Galvanized", axis="Y", segments=14)
        mb.cylinder((0.026, sy * 0.114, 0.038), 0.016, 0.014, "RubberBlack", axis="Y", segments=12)


def _build_gripper(mb):
    """Vacuum + side-clamp hybrid end effector; local origin at quick-change interface."""
    # quick-change adapter
    mb.cylinder((0.012, 0, 0), 0.118, 0.028, "DarkSteel", axis="X", segments=32)
    mb.cylinder((0.048, 0, 0), 0.100, 0.052, "SteelBrushed", axis="X", segments=32)
    mb.cylinder((0.078, 0, 0), 0.094, 0.018, "PaintOrange", axis="X", segments=32)
    _bolt_x(mb, 0, 0, 0.027, side=1, r=0.011, h=0.020, rc=0.085, n=8)
    mb.cylinder((0.095, 0, 0), 0.074, 0.070, "PaintLightGray", axis="X", segments=28)
    # tool frame (YZ plate) + aluminium face plate
    mb.box((0.158, 0, 0), (0.050, 0.700, 0.430), "PaintGraphite", bevel=0.040, bevel_segs=2)
    mb.box((0.196, 0, 0), (0.034, 0.610, 0.335), "SteelBrushed", bevel=0.024, bevel_segs=2)
    mb.box((0.217, 0, 0), (0.012, 0.480, 0.250), "PaintLightGray", bevel=0.012)
    # orange corner bumpers
    for sy in (-1, 1):
        for sz in (-1, 1):
            mb.box((0.163, sy * 0.345, sz * 0.205), (0.085, 0.060, 0.060), "PaintOrange", bevel=0.018, bevel_segs=2)
    # side clamp rails
    for sy in (-1, 1):
        # guide rail
        mb.box((0.255, sy * 0.348, 0.0), (0.23, 0.050, 0.265), "PaintArm", bevel=0.020, bevel_segs=2)
        mb.box((0.365, sy * 0.348, 0.0), (0.065, 0.064, 0.30), "PaintOrange", bevel=0.020, bevel_segs=2)
        # rubber grip pad facing inward
        mb.box((0.365, sy * 0.312, 0.0), (0.050, 0.016, 0.235), "RubberBlack", bevel=0.007)
        for k in range(5):
            mb.box((0.365, sy * 0.302, -0.085 + k * 0.0425), (0.055, 0.010, 0.014), "Rubber", bevel=0.004)
        # clamp actuator cylinder
        mb.cylinder((0.215, sy * 0.410, 0.170), 0.036, 0.135, "SteelBrushed", axis="X", segments=20)
        mb.cylinder((0.145, sy * 0.410, 0.170), 0.040, 0.030, "DarkSteel", axis="X", segments=20)
        mb.cylinder((0.292, sy * 0.410, 0.170), 0.033, 0.025, "PaintOrange", axis="X", segments=20)
        mb.cylinder((0.320, sy * 0.410, 0.170), 0.012, 0.12, "Chrome", axis="X", segments=12)
        mb.cylinder((0.385, sy * 0.410, 0.170), 0.026, 0.025, "DarkSteel", axis="X", segments=16)
        mb.tube([(0.15, sy * 0.41, 0.20), (0.12, sy * 0.40, 0.255), (0.08, sy * 0.33, 0.265),
                 (0.04, sy * 0.22, 0.24)], 0.014, "RubberBlue", sides=8, samples=4)
        mb.cylinder((0.205, sy * 0.445, 0.17), 0.018, 0.028, "Galvanized", axis="Y", segments=12)
    # vacuum cups (3 x 2 grid)
    cup_ys = (-0.21, 0.0, 0.21)
    cup_zs = (-0.112, 0.112)
    for yi, cy in enumerate(cup_ys):
        for zi, cz in enumerate(cup_zs):
            # mounting flange + stem
            mb.cylinder((0.219, cy, cz), 0.046, 0.022, "DarkSteel", axis="X", segments=22)
            mb.cylinder((0.245, cy, cz), 0.036, 0.032, "SteelBrushed", axis="X", segments=20)
            mb.cylinder((0.262, cy, cz), 0.023, 0.038, "Galvanized", axis="X", segments=16)
            # bellows (stack of ribs, slightly flaring) - blue silicone
            for j, (x, rad, dep) in enumerate([(0.290, 0.038, 0.028), (0.316, 0.047, 0.028),
                                                (0.344, 0.057, 0.030), (0.374, 0.065, 0.030),
                                                (0.405, 0.074, 0.032), (0.432, 0.081, 0.020)]):
                mb.cylinder((x, cy, cz), rad, dep, "RubberBlue" if j < 5 else "RubberBlack", axis="X", segments=24)
            mb.cylinder((0.444, cy, cz), 0.055, 0.008, "RubberBlack", axis="X", segments=20)
            mb.cylinder((0.424, cy, cz), 0.048, 0.012, "RubberBlack", axis="X", segments=20)
            # small quick fitting at the base
            mb.cylinder((0.268, cy, cz + 0.045), 0.014, 0.036, "Galvanized", axis="Z", segments=12)
    # manifold block on top of frame
    mb.box((0.135, 0.0, 0.265), (0.13, 0.255, 0.070), "DarkSteel", bevel=0.018, bevel_segs=2)
    mb.box((0.075, 0.0, 0.265), (0.045, 0.20, 0.055), "PaintOrange", bevel=0.014)
    mb.label_plate((0.155, -0.128, 0.265), 0.105, 0.052, "BrandAGV", normal="-Y", thickness=0.004,
                   backing="PaintGraphite", bevel=0.0015)
    # push-in fittings on manifold front + hoses to the cups
    for k, fy in enumerate((-0.085, 0.0, 0.085)):
        mb.cylinder((0.207, fy, 0.265), 0.019, 0.034, "Galvanized", axis="X", segments=14)
        mb.cylinder((0.229, fy, 0.265), 0.012, 0.020, "RubberBlack", axis="X", segments=12)
    for i, (cy, cz) in enumerate([(-0.21, 0.112), (0.0, 0.112), (0.21, 0.112), (-0.21, -0.112), (0.21, -0.112), (0.0, -0.112)]):
        sx = 0.0 if cy == 0 else math.copysign(1, cy)
        fy = 0.06 * sx if cy != 0 else 0.0
        pts = [(0.228, fy, 0.265), (0.27, fy + 0.025 * sx, 0.292), (0.30, cy * 0.6, 0.255 + (0.04 if cz > 0 else -0.03)),
               (0.292, cy, cz + 0.058), (0.284, cy, cz + 0.048)]
        mb.tube(pts, 0.011, "RubberBlue" if i % 2 == 0 else "RubberBlack", sides=8, samples=4)
    # small amber status LED on manifold
    mb.cylinder((0.09, 0.115, 0.303), 0.012, 0.014, "BeaconAmber", axis="Z", segments=12)
    # labels: warning + brand on the side rail (camera-facing -Y)
    mb.label_plate((0.255, -0.376, -0.085), 0.155, 0.088, "WarnPinch", normal="-Y", thickness=0.004,
                   backing="PaintOrange", bevel=0.0015)
    mb.label_plate((0.26, -0.376, 0.09), 0.21, 0.055, "BrandAGV", normal="-Y", thickness=0.004,
                   backing="PaintOrange", bevel=0.0015)
    # little lifting/alignment pin & bolt detail on face plate corners
    for sx in (-1, 1):
        for sz in (-1, 1):
            _bolt(mb, (0.188, sx * 0.265, sz * 0.14), axis="X", r=0.012, h=0.020)
    # top service handle / guard
    mb.tube([(0.06, -0.25, 0.23), (0.06, -0.25, 0.30), (0.06, 0.25, 0.30), (0.06, 0.25, 0.23)],
            0.014, "SteelBrushed", sides=8, samples=4)


def build_arm():
    L.clear_scene()
    armroot_mb = L.MeshBuilder("ArmRoot")
    _build_armroot(armroot_mb)
    arm_root = L.make_object("ArmRoot", armroot_mb)
    j1_mb = L.MeshBuilder("J1")
    _build_j1(j1_mb)
    j1 = L.make_object("J1", j1_mb, parent=arm_root, location=(0, 0, J1_Z))
    j2_mb = L.MeshBuilder("J2")
    _build_j2(j2_mb)
    j2 = L.make_object("J2", j2_mb, parent=j1, location=(0, 0, J2_LOCAL_Z),
                       rotation=Quaternion((0, 1, 0), -RAD(J2_ANGLE)))
    j3_mb = L.MeshBuilder("J3")
    _build_j3(j3_mb)
    j3 = L.make_object("J3", j3_mb, parent=j2, location=(L_UPPER, 0, 0),
                       rotation=Quaternion((0, 1, 0), -RAD(J3_ANGLE)))
    j4_mb = L.MeshBuilder("J4")
    _build_j4(j4_mb)
    j4 = L.make_object("J4", j4_mb, parent=j3, location=(L_FORE, 0, 0),
                       rotation=Quaternion((1, 0, 0), RAD(J4_ANGLE)))
    j5_mb = L.MeshBuilder("J5")
    _build_j5(j5_mb)
    j5 = L.make_object("J5", j5_mb, parent=j4, location=(J5_LOCAL_X, 0, 0),
                       rotation=Quaternion((0, 1, 0), -RAD(J5_ANGLE)))
    j6_mb = L.MeshBuilder("J6")
    _build_j6(j6_mb)
    j6 = L.make_object("J6", j6_mb, parent=j5, location=(J6_LOCAL_X, 0, 0),
                       rotation=Quaternion((1, 0, 0), RAD(J6_ANGLE)))
    grip_mb = L.MeshBuilder("Gripper")
    _build_gripper(grip_mb)
    grip = L.make_object("Gripper", grip_mb, parent=j6, location=(GRIP_LOCAL_X, 0, 0))
    tip = L.make_empty("ToolTip", parent=grip, location=(TOOL_TIP_X, 0, 0))
    glb = L.MODELS / "robot_arm.glb"
    L.export_glb(glb)
    L.save_blend("robot_arm")
    bpy.context.view_layer.update()
    stats = {}
    for o in (arm_root, j1, j2, j3, j4, j5, j6, grip):
        w = o.matrix_world.translation
        stats[o.name] = {"world": [round(w.x, 3), round(w.y, 3), round(w.z, 3)],
                         "tris": sum(len(p.vertices) - 2 for p in o.data.polygons)}
    tw = tip.matrix_world.translation
    stats["ToolTip"] = {"world": [round(tw.x, 3), round(tw.y, 3), round(tw.z, 3)]}
    print("ARM STATS", stats)
    return glb


if __name__ == "__main__":
    build_arm()
