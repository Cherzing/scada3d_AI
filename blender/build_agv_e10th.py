"""AGV rebuild pass 4 — E10TH cobalt comb-fork AGV with a single rear lift mast.

Reference basis
---------------
`AGV图块.dwg`, E10TH block:
    envelope        1394 x 1102 x 1880.4 mm
    base body       1361 x 1069 x 169.5 mm (comb deck architecture shared with
                    E10TC: two 1229.5 x 222 outer tines, a 942 x 255 centre tine
                    and a 324 x 632 drive/steer block at the mast end)
    bumpers         16.5 mm overhang each end (four corner pods)
    mast            centre x = 556.5 mm from the plan centre (i.e. at the end
                    opposite the forks), 325 wide x 60 deep, rails 53 wide at
                    y = +-102.5/+-162.5, rail top 1711 mm
    top             hat/beacon carries the envelope to 1880.4 mm
    drive wheels    2 x D154 at (+620, +-91.6) - the front pair hides under the tines
    rotating Ø      Ø1592.3

`AGV_E10TH.jpg` + `AGV_E10TH.mp4` show the finish: cobalt body and deck, graphite
extruded mast rails with a cobalt U-shaped lower boot, a bright green light
strip across the top hat and down the rail faces, a red reset button low on the
boot, HMI on the rail's -Y side, TUSK badge on the centre tine cap, green
corner light pipes on all four base corners.

Orientation: +X = fork direction (forward). The mast therefore sits at -X, which
also matches the Three.js proxy boxes and the number-plate anchor in
`src/three/buildEquipment.ts`.
"""
from __future__ import annotations

import math

import bpy
from mathutils import Vector

import build_lib as L
import agv_geo as G

PI = math.pi

# --- DWG envelope ----------------------------------------------------------
BODY_L = 1.361
BODY_HL = BODY_L / 2
BODY_W = 1.069
BODY_HW = BODY_W / 2
BUMPER_L = 1.394
TOP = 1.8804
DECK_TOP = 0.1695
DECK_Z0 = 0.1200

# comb deck (mirrored in X so the forks lead at +X)
TIP_X = 0.6803
REAR_X = -0.6803
MAST_BLOCK = (-0.5865, -0.2625)     # DWG x 262.5..586.5 mirrored
DECK_EDGE_Y = 0.5345
OUTER_TINE_W = 0.2220
CENTRE_TINE_W = 0.2550
OUTER_TINE_Y = 0.4235
SLOT_W = 0.1850
SLOT_END_X = -0.2615

# mast
MAST_X = -0.5565
MAST_W = 0.325
MAST_D = 0.060
RAIL_TOP = 1.7110
RAIL_YS = (-0.1325, 0.1325)          # centres of the two 53 mm rails
RAIL_W = 0.053
HAT_TOP = TOP

SECTIONS = [
    (0.0140, 0.6600, 0.5200),
    (0.0210, 0.6790, 0.5330),
    (0.0300, 0.6880, 0.5380),
    (0.0400, 0.6895, 0.5400),
    (0.0550, 0.6895, 0.5400),
    (0.0900, 0.6870, 0.5375),
    (0.1300, 0.6830, 0.5350),
    (0.1150, 0.6820, 0.5345),
    (0.1170, 0.6760, 0.5290),
]
CORNER_FX = 0.40
CORNER_FY = 0.58
PROFILE = None


def _profile():
    global PROFILE
    if PROFILE is None:
        PROFILE = G.unit_profile(CORNER_FX, CORNER_FY, seg=9)
    return PROFILE


def build_e10th():
    L.clear_scene()
    _materials()
    root = L.make_empty("Root")
    body_mb = L.MeshBuilder("Body")
    beacon_mb = L.MeshBuilder("Beacon")

    body = G.Solid("e10th")
    _shell(body)
    _comb_deck(body)
    _underbody(body)
    _corner_lamps(body, beacon_mb)
    _flank_details(body)
    _slot_floors(body)
    _tip_details(body, beacon_mb)
    _drive_block(body)
    _mast(body, beacon_mb)
    body.to_builder(body_mb)
    _decals(body_mb)
    _finish("agv_e10th", root, body_mb, beacon_mb, (BUMPER_L, BODY_W, TOP))
    return L.MODELS / "agv_e10th.glb"


# ---------------------------------------------------------------------------
def _shell(body: G.Solid):
    """Cobalt shell. Its top face sits *below* the deck, and the deck plate
    covers it, so the two never share a surface (which would z-fight)."""
    rings = []
    for z, hl, hw in SECTIONS:
        # taper the last sections in so the deck overhangs the shell
        rings.append([(x * hl, y * hw, z) for x, y in _profile()])
    # The shell stops at DECK_Z0 - 3 mm so that the deck plate (with its real
    # slots) always sits proud of it; the top cap is then invisible.
    G.loft(body, rings, "AGVBlue", smooth=True, cap_top=True)


def _comb_deck(body: G.Solid):
    deck = G.Solid("deck")
    G.extrude_xy(deck, _comb_outline(), DECK_Z0, DECK_TOP, "AGVBlue", bevel=0.004,
                 bevel_segs=2)
    body.join(deck)


def _comb_outline():
    """CCW comb plan: full-length outer tines, centre tine, and a solid drive
    block at the mast end. Fork tips open towards +X."""
    y_top = DECK_EDGE_Y
    y_slot = 0.3125
    y_ct = CENTRE_TINE_W / 2
    r_tip, r_rear, r_slot, r_ct = 0.020, 0.055, 0.012, 0.008
    ys = SLOT_END_X
    yc_slot = (y_slot + y_ct) / 2
    pts = []
    # --- top flank and top outer tine -------------------------------------
    pts += [(REAR_X + r_rear, y_top)]
    pts += G.arc_pts(REAR_X + r_rear, y_top - r_rear, r_rear, PI / 2, 0.0, 5)
    pts += [(TIP_X - r_tip, y_top)]
    pts += G.arc_pts(TIP_X - r_tip, y_top - r_tip, r_tip, PI / 2, 0.0, 5)
    # --- first slot, rearwards along its outer wall -----------------------
    pts += [(TIP_X, y_slot)]
    pts += [(ys, y_slot)]
    pts += G.arc_pts(ys, yc_slot, r_slot, PI / 2, -PI / 2, 9)
    pts += [(ys, y_ct)]
    # --- centre tine, full length ----------------------------------------
    pts += [(TIP_X - r_ct, y_ct)]
    pts += G.arc_pts(TIP_X - r_ct, y_ct - r_ct, r_ct, PI / 2, 0.0, 3)
    pts += [(TIP_X, -y_ct + r_ct)]
    pts += G.arc_pts(TIP_X - r_ct, -y_ct + r_ct, r_ct, 0.0, -PI / 2, 3)
    # --- second slot, mirror of the first --------------------------------
    pts += [(ys, -y_ct)]
    pts += G.arc_pts(ys, -yc_slot, r_slot, -PI / 2, PI / 2, 9)
    pts += [(ys, -y_slot)]
    pts += [(TIP_X, -y_slot)]
    # --- bottom outer tine and rear plate --------------------------------
    pts += [(TIP_X, -y_top + r_tip)]
    pts += G.arc_pts(TIP_X - r_tip, -y_top + r_tip, r_tip, 0.0, -PI / 2, 5)
    pts += [(REAR_X + r_rear, -y_top)]
    pts += G.arc_pts(REAR_X + r_rear, -y_top + r_rear, r_rear, -PI / 2, -PI, 5)
    pts += [(REAR_X, y_top - r_rear)]
    return _clean(pts)


def _clean(pts):
    out = []
    for p in pts:
        if not out or abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1]) > 1e-7:
            out.append(p)
    if abs(out[0][0] - out[-1][0]) + abs(out[0][1] - out[-1][1]) < 1e-7:
        out.pop()
    return out


def _underbody(body: G.Solid):
    G.extrude_xy(body, G.squircle(BODY_L - 0.046, BODY_W - 0.020, 0.272, 0.318,
                                  seg=9), 0.005, 0.018, "AGVGraphite", bevel=0.004,
                 bevel_segs=2)
    skirt = G.squircle(BODY_L - 0.016, BODY_W - 0.008, 0.268, 0.316, seg=9)
    skirt.append(skirt[0])
    G.tube(body, [(x, y, 0.0105) for x, y in skirt], 0.0068, "AGVRubber",
           sides=8, smooth=True, closed=True)
    # four corner bumper pods (DWG: r 74.5 / 67 / 80 arcs at |y| 331..545)
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx = sx * 0.6120
            cy = sy * 0.4380
            G.cylinder(body, (cx, cy, 0.0460), 0.0745, 0.0300, "AGVRubber",
                       axis="Z", segs=26, bevel=0.008)
            G.cylinder(body, (cx, cy, 0.0640), 0.0670, 0.0090, "AGVGraphite",
                       axis="Z", segs=26, bevel=0.0030)


def _corner_lamps(body: G.Solid, leds: L.MeshBuilder):
    glow = G.Solid("glow")
    hl, hw = 0.6895, 0.5400
    ring = [(x * hl, y * hw) for x, y in _profile()]
    for sx in (-1, 1):
        for sy in (-1, 1):
            mid = math.degrees(math.atan2(hw, hl)) if sx * sy > 0 else \
                90.0 - math.degrees(math.atan2(hw, hl))
            sel = []
            for x, y in ring:
                ang = math.degrees(math.atan2(y * sy, x * sx))
                if abs(ang - mid) <= 17.0:
                    sel.append((x * sx, y * sy, 0.0880))
            sel.sort(key=lambda p: math.atan2(p[1] * sy, p[0] * sx))
            if len(sel) < 2:
                continue
            G.tube(body, [(p[0] * 1.001, p[1] * 1.001, 0.0880) for p in sel],
                   0.0076, "AGVGraphite", sides=7, smooth=True, samples=3)
            G.tube(glow, [(p[0] * 1.0135, p[1] * 1.0135, 0.0880) for p in sel],
                   0.0042, "AGVLedGreen", sides=7, smooth=True, samples=3)
    glow.to_builder(leds)


def _hw(x, z):
    hl, hw = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
    w = G.profile_halfwidth(_profile(), x, hl, hw)
    return 0.0 if w is None else w


def _flank_details(body: G.Solid):
    for side in (-1, 1):
        G.surface_patch(body, -0.500, 0.240, 0.0300, 0.0470, "AGVGraphite", _hw,
                        side=side, offset=0.0002, nu=14, nv=2)
        for xx in (-0.470, -0.250, 0.180):
            G.surface_patch(body, xx - 0.014, xx + 0.014, 0.0320, 0.0440,
                            "AGVRim", _hw, side=side, offset=0.0004, nu=3, nv=2)
        # battery / controller hatch on the mast-end flank
        G.surface_patch(body, -0.505, -0.330, 0.0680, 0.1180, "AGVBlueDeep", _hw,
                        side=side, offset=0.0002, nu=8, nv=5)
        for xx in (-0.470, -0.365):
            G.surface_patch(body, xx - 0.011, xx + 0.011, 0.0840, 0.0940,
                            "AGVRim", _hw, side=side, offset=0.0004, nu=2, nv=2)
        # model decal recess on the fork-end flank
        G.surface_patch(body, -0.300, -0.105, 0.0790, 0.1010, "AGVBlueDeep", _hw,
                        side=side, offset=0.0002, nu=8, nv=3)


def _slot_floors(body: G.Solid):
    zf = DECK_Z0 - 0.0030
    for sy in (-1, 1):
        y = sy * ((0.3125 + CENTRE_TINE_W / 2) / 2)
        G.box(body, (0.100, y, zf), (0.860, SLOT_W - 0.010, 0.0065),
              "AGVAluminum", bevel=0.0025, segs=2)
        G.box(body, (0.100, y, zf + 0.0038), (0.780, 0.030, 0.0026), "AGVRim",
              bevel=0.0012)
        for k in range(5):
            G.screw_z(body, -0.240 + k * 0.165, y, zf + 0.0052, r=0.0050,
                      h=0.0020, mat="AGVAluminum")
        G.box(body, (0.238, y, zf + 0.0085), (0.030, SLOT_W - 0.020, 0.0150),
              "AGVAluminum", bevel=0.0030)


def _tip_details(body: G.Solid, leds: L.MeshBuilder):
    for sy in (-1, 1):
        y = sy * OUTER_TINE_Y
        G.box(body, (TIP_X - 0.0140, y, 0.1470), (0.0280, OUTER_TINE_W - 0.004,
                                                  0.0450), "AGVBlue",
              bevel=0.006, segs=3)
        G.box(body, (TIP_X + 0.0006, y, 0.1480), (0.0016, 0.168, 0.0145),
              "AGVPocket", bevel=0.0012)
        _led_bar(leds, (TIP_X + 0.0016, y, 0.1480), 0.150, 0.0100)
        G.box(body, (TIP_X - 0.0195, y, 0.1170), (0.0390, OUTER_TINE_W - 0.004,
                                                  0.0170), "AGVGraphite",
              bevel=0.005, segs=2)
        G.box(body, (TIP_X - 0.0160, y, 0.1085), (0.0320, OUTER_TINE_W - 0.010,
                                                  0.0100), "AGVRubber",
              bevel=0.0035, segs=2)
        _estop(body, (TIP_X + 0.0010, sy * (OUTER_TINE_Y + 0.050), 0.1330),
               (1, 0, 0))
    # centre tine cap with the TUSK badge
    G.box(body, (TIP_X - 0.0160, 0.0, 0.1320), (0.0320, CENTRE_TINE_W - 0.012,
                                                0.0150), "AGVGraphite",
          bevel=0.005, segs=2)
    G.box(body, (TIP_X + 0.0006, 0.0, 0.1420), (0.0018, 0.120, 0.0210),
          "AGVTusk", bevel=0.0010)


def _led_bar(leds: L.MeshBuilder, origin, w, h):
    u, n, v = G._frame((1, 0, 0))
    c = Vector(origin) + n * 0.0004
    corners = [c + u * (w / 2) - v * (h / 2), c - u * (w / 2) - v * (h / 2),
               c - u * (w / 2) + v * (h / 2), c + u * (w / 2) + v * (h / 2)]
    base = len(leds.verts)
    leds.verts.extend(tuple(p) for p in corners)
    leds.faces.append(tuple(base + i for i in range(4)))
    leds.face_mats.append(leds._mi("AGVLedGreen"))
    leds.uvs.append([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    leds.smooths.append(False)


def _drive_block(body: G.Solid):
    """Drive/steer block at the mast end, with its round covers and sensor."""
    cx = (MAST_BLOCK[0] + MAST_BLOCK[1]) / 2
    # raised platform that the mast bolted to
    G.box(body, (cx, 0.0, DECK_TOP + 0.0035), (0.315, 0.615, 0.0070),
          "AGVBlue", bevel=0.005, segs=2)
    # big inspection cover (DWG: D100 concentric rings at x -609.8)
    for yy, r in ((0.0, 0.0500),):
        G.cylinder(body, (cx - 0.020, yy, DECK_TOP + 0.0100), r, 0.0070,
                   "AGVGraphite", axis="Z", segs=32, bevel=0.0025)
        G.cylinder(body, (cx - 0.020, yy, DECK_TOP + 0.0145), r * 0.80, 0.0040,
                   "AGVBlueDeep", axis="Z", segs=30, bevel=0.0016)
    for yy in (-0.1878, 0.1877):
        G.cylinder(body, (cx + 0.0405, yy, DECK_TOP + 0.0095), 0.0470, 0.0060,
                   "AGVGraphite", axis="Z", segs=28, bevel=0.0022)
        G.cylinder(body, (cx + 0.0405, yy, DECK_TOP + 0.0130), 0.0375, 0.0032,
                   "AGVRim", axis="Z", segs=26, bevel=0.0014)
    # four corner fastener groups
    for xx in (-0.130, 0.130):
        for yy in (-0.262, 0.262):
            G.screw_z(body, cx + xx, yy, DECK_TOP + 0.0072, r=0.0062, h=0.0026,
                      mat="AGVRim")
    # rear sensor window
    G.box(body, (MAST_BLOCK[0] + 0.004, 0.0, 0.1300), (0.0060, 0.180, 0.0240),
          "AGVGlass", bevel=0.0018)


def _mast(body: G.Solid, leds: L.MeshBuilder):
    """Single rear mast: cobalt U-boot, graphite rails, top hat with light bars."""
    mz0 = DECK_TOP + 0.0055
    bx, by = MAST_X, 0.0
    # --- cobalt U-shaped lower boot (two uprights + bridge) ---------------
    for sy in (-1, 1):
        y = by + sy * 0.1130
        G.box(body, (bx, y, mz0 + 0.1500), (0.1050, 0.1160, 0.3000), "AGVBlue",
              bevel=0.011, segs=3)
        G.box(body, (bx, y, mz0 + 0.2650), (0.1250, 0.1350, 0.0420), "AGVBlue",
              bevel=0.012, segs=3)
        # inner shadow reveal
        G.box(body, (bx + 0.0420, y, mz0 + 0.1700), (0.0300, 0.0700, 0.2450),
              "AGVBlueDeep", bevel=0.006, segs=2)
    G.box(body, (bx, by, mz0 + 0.2450), (0.1100, 0.3300, 0.0900), "AGVBlue",
          bevel=0.011, segs=3)
    G.box(body, (bx, by, mz0 + 0.0080), (0.2400, 0.3600, 0.0160), "AGVBlueDeep",
          bevel=0.008, segs=2)
    # bolt row on the boot face + red reset button
    for yy in (-0.115, -0.069, -0.023, 0.023, 0.069, 0.115):
        G.hex_bolt(body, bx + 0.0530, yy, mz0 + 0.0170, r=0.0050, h=0.0030,
                   mat="AGVRim", axis="X")
    G.disc(body, (bx + 0.0570, by + 0.1500, mz0 + 0.0720), (1, 0, 0), 0.0135,
           0.0070, "AGVGraphite", seg=20, inset=0.0)
    G.disc(body, (bx + 0.0570, by + 0.1500, mz0 + 0.0720), (1, 0, 0), 0.0100,
           0.0050, "AGVRed", seg=20, r_top=0.0086, inset=0.0030)
    # --- two graphite extruded rails -------------------------------------
    rail_z0 = mz0 + 0.2600
    rail_h = RAIL_TOP - rail_z0
    for y in RAIL_YS:
        y = by + y
        outer = 1.0 if y > 0 else -1.0
        # main C-channel body
        G.box(body, (bx, y, rail_z0 + rail_h / 2), (MAST_D, RAIL_W, rail_h),
              "AGVGraphite", bevel=0.005, segs=2)
        # front (fork-side) machined face with a lighter guide strip
        G.box(body, (bx + MAST_D / 2 + 0.0020, y, rail_z0 + rail_h / 2),
              (0.0060, RAIL_W - 0.012, rail_h - 0.030), "AGVRim", bevel=0.0018)
        G.box(body, (bx + MAST_D / 2 + 0.0055, y, rail_z0 + rail_h / 2),
              (0.0030, 0.020, rail_h - 0.060), "AGVAluminum", bevel=0.0012)
        # green status strip down the rail's outer flank (seen in every
        # reference still: the left rail glows for most of its length)
        yo = y + outer * (RAIL_W / 2 + 0.0008)
        G.box(body, (bx, yo, rail_z0 + rail_h * 0.66), (0.0110, 0.0026,
                                                         rail_h * 0.50),
              "AGVPocket", bevel=0.0010)
        _led_strip(leds, (bx, yo + outer * 0.0018, rail_z0 + rail_h * 0.66),
                   (0, outer, 0), 0.0080, rail_h * 0.48)
        # fixing screws along the rail
        for k in range(9):
            z = rail_z0 + 0.060 + k * (rail_h - 0.120) / 8
            G.screw_z(body, bx + MAST_D / 2 + 0.0060, y, z, r=0.0042, h=0.0020,
                      mat="AGVAluminum", axis="X")
    # --- HMI on the -Y rail ----------------------------------------------
    hy = by - RAIL_YS[1] - 0.0300
    G.box(body, (bx + 0.0060, hy, mz0 + 0.6200), (0.0480, 0.0200, 0.1250),
          "AGVGraphite", bevel=0.006, segs=2)
    G.box(body, (bx + 0.0060, hy - 0.0110, mz0 + 0.6200), (0.0520, 0.0070,
                                                           0.1000), "AGVGraphite",
          bevel=0.004, segs=2)
    G.box(body, (bx + 0.0060, hy - 0.0155, mz0 + 0.6200), (0.0400, 0.0022,
                                                           0.0800), "AGVHMI",
          bevel=0.0016)
    for k in range(4):
        G.disc(body, (bx + 0.0060 - 0.0155 + k * 0.0103, hy - 0.0155,
                      mz0 + 0.5560), (0, -1, 0), 0.0022, 0.0014,
               "AGVLedGreen" if k else "AGVLedRed", seg=10)
    # --- top hat / beacon housing ----------------------------------------
    hat_z = RAIL_TOP
    G.box(body, (bx, by, hat_z + 0.0330), (0.1140, 0.3250, 0.0660), "AGVBlue",
          bevel=0.010, segs=3)
    G.box(body, (bx, by, hat_z + 0.0740), (0.1000, 0.3000, 0.0240), "AGVBlueDeep",
          bevel=0.007, segs=2)
    # green light bars across both hat faces
    for sx in (1, -1):
        G.box(body, (bx + sx * 0.0580, by, hat_z + 0.0330), (0.0026, 0.250,
                                                             0.0130), "AGVPocket",
              bevel=0.0014)
        _led_strip(leds, (bx + sx * 0.0060 + sx * 0.0540, by, hat_z + 0.0330),
                   (sx, 0, 0), 0.230, 0.0090)
    # aluminium neck ring + cap + top sensor (reach the 1880.4 envelope)
    G.cylinder(body, (bx, by, hat_z + 0.0980), 0.0420, 0.0160, "AGVAluminum",
               axis="Z", segs=28, bevel=0.0025)
    G.cylinder(body, (bx, by, hat_z + 0.1180), 0.0560, 0.0260, "AGVGraphite",
               axis="Z", segs=30, r_top=0.0500, bevel=0.0030)
    G.cylinder(body, (bx, by, hat_z + 0.1400), 0.0440, 0.0220, "AGVAluminum",
               axis="Z", segs=28, r_top=0.0400, bevel=0.0025)
    G.cylinder(body, (bx, by, hat_z + 0.1550), 0.0330, 0.0100, "AGVGlass",
               axis="Z", segs=24, bevel=0.0016)
    # side sensor pods on the hat
    for sy in (-1, 1):
        G.box(body, (bx, by + sy * 0.1600, hat_z + 0.0330), (0.0800, 0.0180,
                                                             0.0500), "AGVGraphite",
              bevel=0.005, segs=2)
        G.box(body, (bx, by + sy * 0.1690, hat_z + 0.0330), (0.0560, 0.0040,
                                                             0.0300), "AGVGlass",
              bevel=0.0016)


def _led_strip(leds: L.MeshBuilder, origin, normal, w, h):
    u, n, v = G._frame(normal)
    c = Vector(origin) + n * 0.0004
    corners = [c + u * (w / 2) - v * (h / 2), c - u * (w / 2) - v * (h / 2),
               c - u * (w / 2) + v * (h / 2), c + u * (w / 2) + v * (h / 2)]
    base = len(leds.verts)
    leds.verts.extend(tuple(p) for p in corners)
    leds.faces.append(tuple(base + i for i in range(4)))
    leds.face_mats.append(leds._mi("AGVLedGreen"))
    leds.uvs.append([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    leds.smooths.append(False)


def _estop(body: G.Solid, pos, normal):
    G.disc(body, pos, normal, 0.0175, 0.0028, "AGVGraphite", seg=24, bevel=0.0010)
    G.disc(body, pos, normal, 0.0145, 0.0052, "AGVRed", seg=24, r_top=0.0126,
           bevel=0.0012, inset=0.0024)
    G.disc(body, pos, normal, 0.0086, 0.0024, "AGVRed", seg=18, inset=0.0072)
    G.disc(body, pos, normal, 0.0032, 0.0012, "AGVRim", seg=12, inset=0.0094)


def _decals(mb: L.MeshBuilder):
    """Printed model badges on both flanks (runtime numbers go on separately)."""
    for side in (-1, 1):
        u, n, v = G._frame((0.0, side, 0.0))
        c = Vector((-0.205, side * 0.5335, 0.0900)) + n * 0.0008
        w, h = 0.190, 0.020
        corners = [c - u * (w / 2) - v * (h / 2), c + u * (w / 2) - v * (h / 2),
                   c + u * (w / 2) + v * (h / 2), c - u * (w / 2) + v * (h / 2)]
        base = len(mb.verts)
        mb.verts.extend(tuple(p) for p in corners)
        mb.faces.append(tuple(base + i for i in range(4)))
        mb.face_mats.append(mb._mi("AGVE10THDecal"))
        mb.uvs.append([(1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (1.0, 1.0)])
        mb.smooths.append(False)


# ---------------------------------------------------------------------------
def _finish(name, root, body_mb, beacon_mb, target):
    allv = body_mb.verts + beacon_mb.verts
    mn = [min(v[i] for v in allv) for i in range(3)]
    mx = [max(v[i] for v in allv) for i in range(3)]
    dx, dy = -(mn[0] + mx[0]) / 2, -(mn[1] + mx[1]) / 2
    dz = -mn[2]
    span = (mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])
    for mb in (body_mb, beacon_mb):
        mb.verts = [(v[0] + dx, v[1] + dy, v[2] + dz) for v in mb.verts]
    root.scale = (target[0] / span[0], target[1] / span[1], target[2] / span[2])
    L.make_object("Body", body_mb, parent=root)
    L.make_object("Beacon", beacon_mb, parent=root)
    L.export_glb(L.MODELS / f"{name}.glb")
    L.save_blend(name)
    tris = body_mb.tri_count() + beacon_mb.tri_count()
    print("AGV_STATS", name, "tris", tris,
          "verts", len(body_mb.verts) + len(beacon_mb.verts),
          "span", tuple(round(v, 4) for v in span),
          "scale", tuple(round(v, 5) for v in root.scale),
          "mats", len(set(body_mb.mat_names + beacon_mb.mat_names)))


def _materials():
    from build_agv_real import ensure_agv_materials
    ensure_agv_materials()
