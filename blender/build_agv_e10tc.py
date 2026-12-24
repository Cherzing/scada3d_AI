"""AGV rebuild pass 4 — E10TC ultra-low comb-fork AGV.

Reference basis
---------------
`AGV图块.dwg`, E10TC block (three views + 伸叉视图 + DIMENSION_LINEAR):

    envelope        1283.55 x 1095 x 178.5 mm (bumpers included)
    chassis         1250 x 1069 x 170 mm, cobalt-blue shell
    comb deck       rear plate 632 wide x 309 long, three tines:
                      two outer tines 1229.5 x 222 mm (full length)
                      centre tine     942 x 255 mm, stopping 287 mm short
                      two slots       ~186 mm wide, open through the tips
    fork arms       "叉臂外宽636 / 叉臂内宽250" (rear base 636 wide, centre tine 250)
    cams            both flanks of the outer tines carry roller cams
    rotating Ø      Ø1592.3 (fork envelope)
    wheels          concealed under the deck, only contact patches visible
    body height     170 mm; deck top at 170, deck 66 mm thick

`AGV1_E10TC.webp`, `AGV_E10TC.webp` and `AGV_E10TC.mp4` supply the finish:
satin cobalt body, gunmetal comb deck with a large rear service hatch and a
domed round cover on the right rear block, green corner light pipes, red
e-stops, aluminium load floors inside the slots, TUSK fork badge.

Conventions: metres, Z-up, +X forward (fork tips at +X), origin at ground centre.
"""
from __future__ import annotations

import math

import bpy
from mathutils import Vector

import build_lib as L
import agv_geo as G

PI = math.pi

# --- DWG envelope ----------------------------------------------------------
BODY_L = 1.250
BODY_HL = BODY_L / 2
BODY_W = 1.069
BODY_HW = BODY_W / 2
BUMPER_L = 1.28355
TOP = 0.1785
DECK_TOP = 0.1700
DECK_Z0 = 0.1250          # deck is 45 mm thick (DWG elevation)

# comb deck footprint (from the DWG plan, metre coordinates about the centre)
TIP_X = 0.5420          # fork tip plane  (outer tines)
REAR_X = -0.6227        # rear plate face
REAR_PLATE_L = 0.3091
REAR_PLATE_W = 0.632
OUTER_TINE_W = 0.222
CENTRE_TINE_W = 0.255
OUTER_TINE_Y = 0.4079   # centre of each outer tine
SLOT_W = 0.1855
CENTRE_TINE_TIP = 0.3193
SLOT_END_X = -0.3225

# body shell (8 sections)
SECTIONS = [
    (0.0150, 0.560, 0.480),
    (0.0220, 0.596, 0.510),
    (0.0320, 0.612, 0.522),
    (0.0450, 0.618, 0.528),
    (0.0600, 0.625, 0.5345),
    (0.0850, 0.625, 0.5345),
    (0.0980, 0.620, 0.5295),
    (0.1080, 0.610, 0.5170),
]
CORNER_FX = 0.42
CORNER_FY = 0.60
PROFILE = None


def _profile():
    global PROFILE
    if PROFILE is None:
        PROFILE = G.unit_profile(CORNER_FX, CORNER_FY, seg=9)
    return PROFILE


def build_e10tc():
    L.clear_scene()
    _materials()
    root = L.make_empty("Root")
    body_mb = L.MeshBuilder("Body")
    beacon_mb = L.MeshBuilder("Beacon")

    body = G.Solid("e10tc")
    _shell(body)
    _comb_deck(body)
    _underbody(body)
    _corner_lamps(body, beacon_mb)
    _flank_details(body)
    _slot_floors(body)
    _front_details(body, beacon_mb)
    _rear_details(body)
    _cams(body)
    body.to_builder(body_mb)
    _decals(body_mb)
    _finish("agv_e10tc", root, body_mb, beacon_mb, (BUMPER_L, BODY_W, TOP))
    return L.MODELS / "agv_e10tc.glb"


# ---------------------------------------------------------------------------
def _shell(body: G.Solid):
    rings = []
    for z, hl, hw in SECTIONS:
        rings.append([(x * hl, y * hw, z) for x, y in _profile()])
    G.loft(body, rings, "AGVBlue", smooth=True)


def _comb_deck(body: G.Solid):
    """Gunmetal comb deck: one real outline with two through slots."""
    outline = _comb_outline()
    deck = G.Solid("deck")
    G.extrude_xy(deck, outline, DECK_Z0, DECK_TOP, "AGVDeck", bevel=0.004,
                 bevel_segs=2)
    body.join(deck)
    # dark deck side band (the deck sits proud of the cobalt body)
    band = G.Solid("deckband")
    G.extrude_xy(band, outline, 0.1000, DECK_Z0 + 0.001, "AGVBlueDeep",
                 bevel=0.002, bevel_segs=1)
    body.join(band)


def _comb_outline():
    """CCW outline of the comb deck: rear plate + two slots opening to +X."""
    top = BODY_HW * 0.979          # 0.5234 -> deck is inset 11 mm from the body
    y_out = OUTER_TINE_Y + OUTER_TINE_W / 2
    y_in = OUTER_TINE_Y - OUTER_TINE_W / 2
    yc = CENTRE_TINE_W / 2
    xs = SLOT_END_X
    r_tip = 0.018
    r_rear = 0.070
    pts = []
    # start at the rear-top corner, run forward along the top outer tine
    pts += G.arc_pts(REAR_X + r_rear, y_out - r_rear, r_rear, PI / 2, 0.0, 6)[::-1]
    pts += [(TIP_X - r_tip, y_out)]
    pts += G.arc_pts(TIP_X - r_tip, y_out - r_tip, r_tip, PI / 2, 0.0, 5)
    # top slot: rearwards along the slot wall, round the end, forwards again
    pts += [(TIP_X, y_in + 0.001)]
    pts += [(xs, y_in + 0.001)]
    pts += G.arc_pts(xs, y_in - (SLOT_W - OUTER_TINE_W) / 2, 0.001, PI / 2, 1.5 * PI, 4)
    pts += [(xs, yc + 0.001)]
    # centre tine tip (shorter than the outer tines)
    pts += [(CENTRE_TINE_TIP - 0.006, yc + 0.001)]
    pts += G.arc_pts(CENTRE_TINE_TIP - 0.006, yc - 0.006, 0.006, PI / 2, 0.0, 3)
    pts += [(CENTRE_TINE_TIP, -yc + 0.006)]
    pts += G.arc_pts(CENTRE_TINE_TIP - 0.006, -yc + 0.006, 0.006, 0.0, -PI / 2, 3)
    pts += [(xs, -yc - 0.001)]
    pts += G.arc_pts(xs, -y_in + (SLOT_W - OUTER_TINE_W) / 2, 0.001, PI / 2, -PI / 2, 4)
    pts += [(TIP_X, -y_in - 0.001)]
    # bottom outer tine
    pts += [(TIP_X, -y_out + r_tip)]
    pts += G.arc_pts(TIP_X - r_tip, -y_out + r_tip, r_tip, 0.0, -PI / 2, 5)
    pts += [(REAR_X + r_rear, -y_out)]
    pts += G.arc_pts(REAR_X + r_rear, -y_out + r_rear, r_rear, -PI / 2, -PI, 6)
    pts += [(REAR_X, y_out - r_rear)]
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
    # dark chassis pan and rubber skirt
    G.extrude_xy(body, G.squircle(BODY_L - 0.030, BODY_W - 0.014, 0.262, 0.320,
                                  seg=9), 0.006, 0.020, "AGVGraphite", bevel=0.004,
                 bevel_segs=2)
    skirt = G.squircle(BODY_L - 0.010, BODY_W - 0.006, 0.258, 0.316, seg=9)
    skirt.append(skirt[0])
    G.tube(body, [(x, y, 0.012) for x, y in skirt], 0.0072, "AGVRubber",
           sides=8, smooth=True, closed=True)


def _corner_lamps(body: G.Solid, leds: L.MeshBuilder):
    """Green wrap-around light pipes in the four body corners."""
    glow_solid = G.Solid("glow")
    hl, hw = 0.625, 0.5345
    r = 0.105
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx = sx * (hl - r)
            cy = sy * (hw - r)
            a0, a1 = {(-1, -1): (PI, 1.5 * PI), (-1, 1): (PI / 2, PI),
                      (1, -1): (1.5 * PI, 2 * PI), (1, 1): (0.0, PI / 2)}[(sx, sy)]
            pts = G.arc_pts(cx, cy, r, a0, a1, 9)
            G.tube(body, [(x, y, 0.0700) for x, y in pts], 0.0075, "AGVGraphite",
                   sides=7, smooth=True)
            glow = [(x + (x - cx) * 0.008, y + (y - cy) * 0.008, 0.0712)
                    for x, y in pts]
            G.tube(glow_solid, glow, 0.0044, "AGVLedGreen", sides=7, smooth=True)
    glow_solid.to_builder(leds)


def _hw(x, z):
    hl, hw = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
    w = G.profile_halfwidth(_profile(), x, hl, hw)
    return 0.0 if w is None else w


def _flank_details(body: G.Solid):
    for side in (-1, 1):
        # black rocker strip
        G.surface_patch(body, -0.500, 0.240, 0.0275, 0.0455, "AGVGraphite", _hw,
                        side=side, offset=0.0002, nu=14, nv=2)
        # jacking pads
        for xx in (-0.470, -0.250, 0.180):
            G.surface_patch(body, xx - 0.014, xx + 0.014, 0.0300, 0.0420,
                            "AGVRim", _hw, side=side, offset=0.0004, nu=3, nv=2)
        # rear-quarter cooling slots
        for k in range(3):
            G.surface_patch(body, -0.548, -0.494, 0.0620 + k * 0.0090,
                            0.0660 + k * 0.0090, "AGVPocket", _hw, side=side,
                            offset=0.0002, nu=4, nv=1)
        # side brand band (dark blue recess)
        G.surface_patch(body, -0.455, -0.250, 0.0740, 0.0980, "AGVBlueDeep", _hw,
                        side=side, offset=0.0002, nu=10, nv=4)
        # front corner repeater
        xr = 0.315
        yr = side * _hw(xr, 0.1000)
        G.panel(body, (xr, yr, 0.1000), (0.0, side, 0.0), 0.062, 0.0055, 0.0016,
                "AGVLedGreen", bevel=0.0012)


def _slot_floors(body: G.Solid):
    """Brushed aluminium load floor + guide rails + stop blocks in each slot."""
    for sy in (-1, 1):
        y = sy * (OUTER_TINE_Y - OUTER_TINE_W / 2 - SLOT_W / 2)
        G.box(body, (0.120, y, 0.1075), (0.860, SLOT_W - 0.016, 0.0070),
              "AGVAluminum", bevel=0.0025, segs=2)
        G.box(body, (0.120, y, 0.1118), (0.760, 0.030, 0.0028), "AGVRim",
              bevel=0.0012)
        for k in range(5):
            G.screw_z(body, -0.220 + k * 0.150, y, 0.1135, r=0.0050, h=0.0020,
                      mat="AGVAluminum")
        # stop block near the tip, kept inside the slot
        G.box(body, (0.492, y, 0.1160), (0.044, SLOT_W - 0.026, 0.0130),
              "AGVAluminum", bevel=0.0035)
        G.box(body, (-0.290, y, 0.1160), (0.030, SLOT_W - 0.026, 0.0120),
              "AGVAluminum", bevel=0.0030)


def _cams(body: G.Solid):
    """Roller cams on both sides of each outer tine (DWG note)."""
    for sy in (-1, 1):
        for sx in (-0.470, 0.470):
            y = sy * (OUTER_TINE_Y + OUTER_TINE_W / 2 - 0.004)
            G.cylinder(body, (sx, y, 0.1360), 0.0165, 0.0130, "AGVGraphite",
                       axis="Y", segs=20, bevel=0.0016)
            G.cylinder(body, (sx, y + sy * 0.0075, 0.1360), 0.0105, 0.0075,
                       "AGVRim", axis="Y", segs=18, bevel=0.0012)
            G.cylinder(body, (sx, y + sy * 0.0125, 0.1360), 0.0045, 0.0035,
                       "AGVAluminum", axis="Y", segs=12)


def _front_details(body: G.Solid, leds: L.MeshBuilder):
    """Cobalt tip caps with green light bars, e-stops and the TUSK badge.

    The references show the fork tips wrapped in a cobalt-blue end cap with a
    bright green bar across it, while a dark corner boot carries the e-stop.
    """
    for sy in (-1, 1):
        y = sy * OUTER_TINE_Y
        # blue end cap wrapping the tine tip (matches AGV1_E10TC.webp)
        G.box(body, (TIP_X - 0.0135, y, 0.1445), (0.0270, OUTER_TINE_W - 0.006,
                                                  0.0510), "AGVBlue",
              bevel=0.006, segs=3)
        G.box(body, (TIP_X - 0.0125, y, 0.1470), (0.0250, OUTER_TINE_W - 0.052,
                                                  0.0290), "AGVBlueDeep",
              bevel=0.004, segs=2)
        # green light bar in a recess across the cap
        G.box(body, (TIP_X + 0.0010, y, 0.1500), (0.0026, 0.156, 0.0135),
              "AGVPocket", bevel=0.0016)
        _led_bar(leds, (TIP_X + 0.0026, y, 0.1500), 0.140, 0.0092)
        # black corner boot + rubber bumper below
        G.box(body, (TIP_X - 0.0175, y, 0.1180), (0.0350, OUTER_TINE_W - 0.004,
                                                  0.0150), "AGVGraphite",
              bevel=0.005, segs=2)
        G.box(body, (TIP_X - 0.0145, y, 0.1105), (0.0320, OUTER_TINE_W - 0.010,
                                                  0.0090), "AGVRubber",
              bevel=0.0035, segs=2)
        # amber warning triangle low on the corner boot
        G.box(body, (TIP_X - 0.0345, y - sy * 0.075, 0.1180), (0.0012, 0.019,
                                                               0.017), "AGVWarn",
              bevel=0.0008)
        # e-stop on the tip cap
        _estop(body, (TIP_X + 0.0005, sy * (OUTER_TINE_Y + 0.062), 0.1330),
               (1, 0, 0))
    # centre tine cap: graphite wedge with the TUSK wordmark
    G.box(body, (CENTRE_TINE_TIP - 0.0180, 0.0, 0.1425), (0.0360, CENTRE_TINE_W - 0.010,
                                                          0.0440), "AGVGraphite",
          bevel=0.007, segs=3)
    G.box(body, (CENTRE_TINE_TIP + 0.0008, 0.0, 0.1450), (0.0020, 0.130, 0.0240),
          "AGVTusk", bevel=0.0010)
    # sensor window on the centre cap top
    G.box(body, (CENTRE_TINE_TIP - 0.0180, 0.0, 0.1650), (0.0230, 0.070, 0.0030),
          "AGVGlass", bevel=0.0012)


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


def _rear_details(body: G.Solid):
    """Rear plate: battery/controller hatch and a domed round cover."""
    x = REAR_X
    G.panel(body, (x, 0.0, 0.1350), (-1, 0, 0), 0.250, 0.062, 0.0020,
            "AGVBlueDeep", bevel=0.005, seg=8)
    for yy in (-0.150, 0.150):
        G.disc(body, (x, yy, 0.1350), (-1, 0, 0), 0.0165, 0.0040, "AGVGraphite",
               seg=20, bevel=0.0012)
        G.disc(body, (x, yy, 0.1350), (-1, 0, 0), 0.0105, 0.0022, "AGVRim", seg=18,
               inset=0.0038)
    # domed round cover on the rear-right block
    dcx, dcy = -0.430, 0.352
    G.cylinder(body, (dcx, dcy, 0.1480), 0.0760, 0.0100, "AGVGraphite", axis="Z",
               segs=35, bevel=0.0030)
    G.cylinder(body, (dcx, dcy, 0.1590), 0.0700, 0.0120, "AGVGraphite", axis="Z",
               segs=35, r_top=0.0560, bevel=0.0040)
    G.cylinder(body, (dcx, dcy, 0.1670), 0.0520, 0.0050, "AGVRubber", axis="Z",
               segs=30, r_top=0.0450, bevel=0.0020)
    # rear sensor windows
    for yy in (-0.250, 0.250):
        G.panel(body, (x, yy, 0.0850), (-1, 0, 0), 0.060, 0.024, 0.0018,
                "AGVGraphite", bevel=0.003, seg=6)
        G.panel(body, (x - 0.0018, yy, 0.0850), (-1, 0, 0), 0.044, 0.011, 0.0008,
                "AGVGlass", bevel=0.001)


def _decals(mb: L.MeshBuilder):
    # TUSK model decal on both flanks (blue body, white artwork)
    for side in (-1, 1):
        u, n, v = G._frame((0.0, side, 0.0))
        c = Vector((-0.352, side * 0.5345, 0.0860)) + n * 0.0008
        w, h = 0.205, 0.028
        corners = [c - u * (w / 2) - v * (h / 2), c + u * (w / 2) - v * (h / 2),
                   c + u * (w / 2) + v * (h / 2), c - u * (w / 2) + v * (h / 2)]
        base = len(mb.verts)
        mb.verts.extend(tuple(p) for p in corners)
        mb.faces.append(tuple(base + i for i in range(4)))
        mb.face_mats.append(mb._mi("AGVE10TCDecal"))
        mb.uvs.append([(1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (1.0, 1.0)])
        mb.smooths.append(False)
    # front hardware plate
    G.Solid  # noqa: B018


def _estop(body: G.Solid, pos, normal):
    G.disc(body, pos, normal, 0.0175, 0.0028, "AGVGraphite", seg=24, bevel=0.0010)
    G.disc(body, pos, normal, 0.0145, 0.0052, "AGVRed", seg=24, r_top=0.0126,
           bevel=0.0012, inset=0.0024)
    G.disc(body, pos, normal, 0.0086, 0.0024, "AGVRed", seg=18, inset=0.0072)
    G.disc(body, pos, normal, 0.0032, 0.0012, "AGVRim", seg=12, inset=0.0094)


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
