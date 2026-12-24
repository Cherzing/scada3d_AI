"""AGV rebuild pass 4 — C10 pearl-white low-profile transfer platform.

Reference basis
---------------
`tutorial/AGV/AGVShape/AGV图块.dwg`, C10 three-view block (+DIMENSION_LINEAR):

    body            1125 x 820 mm (bumper-less), with collision strips 1147.5
    height          255.8 mm overall, chassis clearance 25 mm
    collision strip 25..48 mm high, 226 mm long at each end, +11.25 mm proud
    body shell      72..235 mm (white), shoulder rolls into a turntable recess
    tool deck       1035 x 770 mm, elliptical corners (202 x 385), 241..255.8 mm
    deck holes      12 x Ø22 + 8 x Ø8.4 + 74x74 lift pocket at x=+385
    turntable       Ø300 plate; Ø250 flange; Ø55 hub; 6 M6 bolts
    wheels          2 x Ø200 drive wheels on the centre axle, 4 casters Ø76
    rotating Ø      body 1198 / deck 1083

`AGV_C10.jpg` + `AGV_C10.mp4` supply the finish: pearl-white moulded shell,
black rubber kerb, black wheel wells, button panel, service hatch, cyan
vertical signature lamps, red e-stops, backlit graphite tool deck.

Conventions: metres, Blender Z-up, +X forward, origin at ground centre; the
build is normalised to the DWG envelope before export.
"""
from __future__ import annotations

import math

import bpy
from mathutils import Euler, Matrix, Vector

import build_lib as L
import agv_geo as G

PI = math.pi

# --- DWG envelope ----------------------------------------------------------
BODY_L = 1.125
BODY_HL = BODY_L / 2
BODY_W = 0.820
BODY_HW = BODY_W / 2
BUMPER_L = 1.1475
TOP = 0.2558
CLEAR = 0.025
BODY_BOTTOM = 0.072
SHOULDER = 0.235

DECK_L = 1.035
DECK_W = 0.770
DECK_Z0 = 0.2410
DECK_CX = 0.202
DECK_CY = DECK_W / 2
DECK_SQ_X = 0.385

WHEEL_X = 0.0
WHEEL_Y = 0.320
WHEEL_R = 0.104
WHEEL_W = 0.090
AXLE_Z = 0.104
ARCH_R = 0.1145          # 10.5 mm shadow gap around the tyre, as on site

CASTER_X = (-0.462, 0.418)
CASTER_Y = 0.300
CASTER_R = 0.038

BIG_HOLES = [(-0.300, -0.200), (-0.300, 0.200), (0.300, -0.200), (0.300, 0.200),
             (-0.149, -0.149), (-0.149, 0.149), (0.149, -0.149), (0.149, 0.149),
             (-0.210, 0.0), (0.210, 0.0), (0.0, -0.210), (0.0, 0.210)]
BIG_HOLE_D = 0.022
SMALL_HOLES = [(-0.086, 0.0), (0.086, 0.0), (0.0, -0.086), (0.0, 0.086),
               (-0.0235, -0.0235), (-0.0235, 0.0235), (0.0235, -0.0235), (0.0235, 0.0235)]
SMALL_HOLE_D = 0.0084
SQ_HOLE = 0.074

# body shell sections: (z, half-length, half-width, corner x, corner y)
SECTIONS = [
    (0.0480, 0.4720, 0.3510, 0.190, 0.300),
    (0.0560, 0.5160, 0.3800, 0.198, 0.352),
    (0.0700, 0.5460, 0.3980, 0.206, 0.392),
    (0.0720, 0.5520, 0.4030, 0.210, 0.400),
    (0.0900, 0.5580, 0.4080, 0.212, 0.407),
    (0.1300, 0.5625, 0.4100, 0.214, 0.410),
    (0.1750, 0.5620, 0.4100, 0.214, 0.410),
    (0.1980, 0.5590, 0.4075, 0.216, 0.409),
    (0.2130, 0.5470, 0.3960, 0.220, 0.404),
    (0.2230, 0.5240, 0.3740, 0.226, 0.396),
    (0.2300, 0.4960, 0.3480, 0.232, 0.386),
    (0.2350, 0.4680, 0.3230, 0.238, 0.378),
]

# The outline corner is a *fraction* of each section's half extents so every
# lofted ring shares one vertex ordering. Fractions follow the DWG body plan
# (corner 220 x 240 mm on a 1125 x 820 mm shell) and are applied uniformly.
CORNER_FX = 0.391
CORNER_FY = 0.585
PROFILE = None


def _profile():
    global PROFILE
    if PROFILE is None:
        PROFILE = G.unit_profile(CORNER_FX, CORNER_FY, seg=10)
    return PROFILE


def build_c10():
    L.clear_scene()
    ensure_c10_materials()
    root = L.make_empty("Root")
    body_mb = L.MeshBuilder("Body")
    beacon_mb = L.MeshBuilder("Beacon")

    body = G.Solid("c10")
    _shell(body)
    body = _cut_wheel_arches(body)
    body = _cut_turntable_recess(body)
    _wheel_wells(body)
    _kerb(body)
    _underbody(body)
    _wheels(body)
    _side_details(body)
    _front_details(body, beacon_mb)
    _rear_details(body, beacon_mb)
    _turntable(body)
    _deck(body)
    body.to_builder(body_mb)
    _decals(body_mb)
    _finish("agv_c10", root, body_mb, beacon_mb, (BUMPER_L, BODY_W, TOP))
    return L.MODELS / "agv_c10.glb"


# ---------------------------------------------------------------------------
def _shell(body: G.Solid):
    rings = []
    for z, hl, hw, cx, cy in SECTIONS:
        rings.append([(x * hl, y * hw, z) for x, y in _profile()])
    G.loft(body, rings, "AGVWhite", smooth=True)


def _kerb(body: G.Solid):
    """Dark rubber split line around the moulding, added after the booleans.

    Kept out of the pre-boolean shell because a swept tube with a tight corner
    radius produces self-intersecting faces that upset the exact solver.
    """
    kerb = G.squircle(BODY_L - 0.004, BODY_W - 0.002, 0.214, 0.408, seg=13)
    kerb = _smoothed_closed(kerb, 4)
    G.tube(body, [(x, y, BODY_BOTTOM + 0.005) for x, y in kerb], 0.0070,
           "AGVRubber", sides=8, smooth=True, closed=True)


def _smoothed_closed(pts, samples=4):
    """Catmull-Rom resample of a closed 2-D polyline (keeps corners rounded)."""
    out = []
    n = len(pts)
    for i in range(n):
        p0 = pts[(i - 1) % n]
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        p3 = pts[(i + 2) % n]
        for k in range(samples):
            t = k / samples
            t2, t3 = t * t, t * t * t
            out.append((
                0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t +
                       (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
                       (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
                0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t +
                       (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
                       (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
            ))
    return out


def _cut_wheel_arches(body: G.Solid) -> G.Solid:
    cutter = G.Solid("arches")
    for sy in (-1, 1):
        G.cylinder(cutter, (WHEEL_X, sy * 0.34, AXLE_Z), ARCH_R, 0.34, "AGVWhite",
                   axis="Y", segs=56)
    return body.cut(cutter)


def _wheel_wells(body: G.Solid):
    """Dark liner inside each arch so the opening reads as a real recess."""
    for sy in (-1, 1):
        y0 = sy * (BODY_HW - 0.030)
        y1 = sy * (BODY_HW - 0.095)
        # only the part of the arch above the ground plane
        a0 = math.asin(max(-1.0, min(1.0, (0.006 - AXLE_Z) / ARCH_R)))
        ring = []
        n = 32
        for i in range(n + 1):
            a = a0 + (PI - 2 * a0) * i / n
            ring.append((WHEEL_X + (ARCH_R - 0.001) * math.cos(a),
                         AXLE_Z + (ARCH_R - 0.001) * math.sin(a)))
        # inner shell of the well (a short tube just inside the cut)
        G.tube(body, [(x, y1, z) for x, z in ring] + [(x, y0, z) for x, z in ring][:1],
               0.0016, "AGVPocket", sides=4, smooth=True)
        # well back-plate
        G.cylinder(body, (WHEEL_X, y1, AXLE_Z), ARCH_R - 0.006, 0.004,
                   "AGVPocket", axis="Y", segs=40)


def _cut_turntable_recess(body: G.Solid) -> G.Solid:
    cutter = G.Solid("recess")
    G.cylinder(cutter, (0.0, 0.0, 0.2700), 0.2760, 0.0900, "AGVWhite", axis="Z", segs=64)
    G.cylinder(cutter, (0.0, 0.0, 0.2260), 0.3020, 0.0140, "AGVWhite", axis="Z",
               segs=64, r_top=0.2760)
    return body.cut(cutter)


def _underbody(body: G.Solid):
    G.extrude_xy(body, G.squircle(BODY_L - 0.060, BODY_W - 0.048, 0.208, 0.386, seg=10),
                 CLEAR, BODY_BOTTOM + 0.002, "AGVGraphite", bevel=0.005, bevel_segs=2)
    for sy in (-1, 1):
        G.box(body, (0.0, sy * 0.352, 0.044), (0.760, 0.026, 0.030), "AGVGraphite",
              bevel=0.006, segs=2)
    for sx in (-1, 1):
        # Collision strip: one moulded rubber bumper per end that runs across the
        # end face and wraps both corners (DWG elevation: 226 mm of x-projection,
        # 25..48 mm high, 11.25 mm proud).
        pts = _strip_arc(sx, 0.0405)
        G.tube(body, [(x, y, 0.0365) for x, y in pts], 0.0128, "AGVRubber",
               sides=9, smooth=True)


def _strip_arc(sx, z):
    """Perimeter arc of the rubber bumper across one vehicle end.

    The strip is centred on the end face and wraps both corners by the DWG's
    226 mm x-projection, so its arc length is the end run plus two corner arcs.
    """
    hl, hw = G.section_at(z, SECTIONS)
    prof = [(x * hl, y * hw) for x, y in _profile()]
    m = len(prof)
    # index of the vertex nearest the end face centreline
    k = min(range(m), key=lambda i: abs(prof[i][1]) + abs(sx * hl - prof[i][0]))
    rot = (prof[k:] + prof[:k]) if sx > 0 else (prof[k::-1] + prof[:k:-1])
    # arc length from the end centreline to the point where |x| leaves the
    # bumper's 226 mm footprint
    x_stop = hl - 0.226
    total = 0.0
    pts = [rot[0]]
    for i in range(1, m):
        seg = math.hypot(rot[i][0] - rot[i - 1][0], rot[i][1] - rot[i - 1][1])
        total += seg
        pts.append(rot[i])
        if abs(rot[i][0]) <= x_stop and total > 0.10:
            break
    return pts


def _walk(pts, distance):
    """Walk ``distance`` (signed, metres) along a closed polyline from index 0."""
    m = len(pts)
    out = []
    total = 0.0
    i = 0
    step = 1 if distance >= 0 else -1
    target = abs(distance)
    while total < target - 1e-9:
        j = (i + step) % m
        a, b = pts[i % m], pts[j]
        seg = math.hypot(b[0] - a[0], b[1] - a[1])
        if seg < 1e-12:
            i = j
            if abs(i) > m * 2:
                break
            continue
        if total + seg >= target:
            t = (target - total) / seg
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            break
        out.append(b)
        total += seg
        i = j
        if len(out) > m:
            break
    return out


def _strip_path(x_end, sx):
    """Round-cornered path for the rubber collision strip at one vehicle end."""
    r = 0.240
    xc = x_end - sx * r
    pts = []
    # straight run across the end (slightly bowed out, as moulded)
    for i in range(9):
        t = -1.0 + 2.0 * i / 8
        y = t * (BODY_HW - r)
        x = x_end - sx * 0.0035 * (1 - t * t)
        pts.append((x, y))
    # corner sweep back to the flank
    for i in range(9):
        a = (PI / 2) * i / 8
        pts.append((xc + sx * r * math.cos(a) * 0 + sx * (r - r * math.sin(a)) * 0 + x_end - sx * r + sx * r * math.cos(a),
                    (BODY_HW - r) + r * math.sin(a)))
    for i in range(1, 9):
        a = (PI / 2) * i / 8
        pts.append((x_end - sx * r + sx * r * math.cos(a),
                    -((BODY_HW - r) + r * math.sin(a))))
    clean = []
    for p in pts:
        if not clean or abs(p[0] - clean[-1][0]) + abs(p[1] - clean[-1][1]) > 1e-6:
            clean.append(p)
    return clean




def _wheels(body: G.Solid):
    for sy in (-1, 1):
        _drive_wheel(body, WHEEL_X, sy * WHEEL_Y, sy)
    for cx in CASTER_X:
        for sy in (-1, 1):
            _caster(body, cx, sy * CASTER_Y, sy)


def _drive_wheel(body: G.Solid, cx, cy, side):
    R = WHEEL_R

    def fy(t):
        return cy + side * t

    G.cylinder(body, (cx, cy, AXLE_Z), R * 0.90, WHEEL_W, "AGVTyre", axis="Y",
               segs=44, bevel=0.008)
    # rounded shoulders
    for sgn in (-1, 1):
        face_y = cy + sgn * (WHEEL_W * 0.5 - 0.008)
        G.cylinder(body, (cx, face_y, AXLE_Z), R * 0.955, 0.016, "AGVTyre", axis="Y",
                   segs=44, r_top=R * 0.86, bevel=0.004)
    # tread blocks
    for i in range(18):
        a = 2 * PI * i / 18
        for k, yy in enumerate((-WHEEL_W * 0.26, WHEEL_W * 0.26)):
            aa = a + (k % 2) * PI / 18
            G.box(body, (cx + R * 0.99 * math.cos(aa), cy + yy,
                         AXLE_Z + R * 0.99 * math.sin(aa)),
                  (0.011, WHEEL_W * 0.34, 0.017), "AGVTyre", bevel=0.002,
                  rotation=(0, aa, 0))
    # outboard rim / hub, pushed to the tyre's outer shoulder so it stays visible
    oy = cy + side * (WHEEL_W * 0.5 + 0.002)
    G.cylinder(body, (cx, oy - side * 0.002, AXLE_Z), R * 0.760, 0.010, "AGVTyre",
               axis="Y", segs=44, bevel=0.003)
    G.cylinder(body, (cx, oy + side * 0.002, AXLE_Z), R * 0.690, 0.008, "AGVRim",
               axis="Y", segs=44, bevel=0.0025)
    G.cylinder(body, (cx, oy + side * 0.006, AXLE_Z), R * 0.560, 0.006, "AGVRim",
               axis="Y", segs=40, r_top=R * 0.590, bevel=0.0025)
    for i in range(5):
        a = 2 * PI * i / 5 + PI / 5
        G.cylinder(body, (cx + R * 0.40 * math.cos(a), oy + side * 0.0095,
                          AXLE_Z + R * 0.40 * math.sin(a)), R * 0.10, 0.005,
                   "AGVPocket", axis="Y", segs=16)
    G.cylinder(body, (cx, oy + side * 0.010, AXLE_Z), R * 0.245, 0.007, "AGVGraphite",
               axis="Y", segs=28, bevel=0.002)
    G.cylinder(body, (cx, oy + side * 0.014, AXLE_Z), R * 0.155, 0.005, "AGVAluminum",
               axis="Y", segs=24, bevel=0.0015)
    for i in range(5):
        a = 2 * PI * i / 5
        G.hex_bolt(body, cx + R * 0.305 * math.cos(a), oy + side * 0.012,
                   AXLE_Z + R * 0.305 * math.sin(a), r=0.0042, h=0.005,
                   mat="AGVRim", axis="Y")


def _caster(body: G.Solid, cx, cy, side):
    G.cylinder(body, (cx, cy, CASTER_R), CASTER_R, 0.026, "AGVTyre", axis="Y",
               segs=24, bevel=0.004)
    G.cylinder(body, (cx, cy + side * 0.015, CASTER_R), CASTER_R * 0.42, 0.005,
               "AGVRim", axis="Y", segs=20)
    G.box(body, (cx, cy, CASTER_R + 0.056), (0.032, 0.026, 0.070), "AGVGraphite",
          bevel=0.004)


def _side_details(body: G.Solid):
    """Flank hardware. Everything is anchored on the measured shell surface."""
    for sy in (-1, 1):
        side = sy
        # service hatch between the wheel and the rear: a shallow raised pad
        G.surface_patch(body, -0.398, -0.262, 0.076, 0.162, "AGVWhite",
                        _hw, side=side, offset=0.0002, nu=8, nv=6, thickness=0.0022)
        G.surface_patch(body, -0.378, -0.330, 0.114, 0.126, "AGVGraphite",
                        _hw, side=side, offset=0.0022, nu=6, nv=2)
        # Diagnostic pad: white backing with a 2 x 3 button grid and a status
        # LED row above it (matches AGV_C10.jpg exactly).
        G.surface_patch(body, 0.352, 0.456, 0.058, 0.168, "AGVWhite",
                        _hw, side=side, offset=0.0002, nu=7, nv=8, thickness=0.0018)
        for uu in (-0.023, 0.023):
            for vv in (-0.034, -0.004, 0.026):
                x = 0.404 + uu
                z = 0.106 + vv
                y = side * (_hw(x, z) + 0.0020)
                G.disc(body, (x, y, z), (0.0, side, 0.0), 0.0092, 0.0040,
                       "AGVWhite", seg=16, r_top=0.0078)
        # status LEDs above the buttons
        for k, mat in enumerate(("AGVLedRed", "AGVLedGreen", "AGVLedGreen",
                                 "AGVLedGreen")):
            x = 0.404 - 0.030 + k * 0.0195
            z = 0.148
            y = side * (_hw(x, z) + 0.0020)
            G.disc(body, (x, y, z), (0.0, side, 0.0), 0.0030, 0.0016, mat,
                   seg=12, inset=0.0)
        # three vent slots pressed into the flank, ahead of the pad
        for k in range(3):
            G.surface_patch(body, 0.462, 0.512, 0.0620 + k * 0.0112,
                            0.0670 + k * 0.0112, "AGVPocket", _hw, side=side,
                            offset=0.0002, nu=5, nv=1)
        # shoulder sightline seam following the real shell cross-section
        G.tube(body, _shoulder_ring(0.2040), 0.0011, "AGVGraphite", sides=5,
               smooth=True, closed=True)


def _hw(x, z):
    """Shell half-width at (x, z) in metres (positive)."""
    hl, hw = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
    w = G.profile_halfwidth(_profile(), x, hl, hw)
    return 0.0 if w is None else w


def _corner_point(z, angle_deg, sy):
    """Point and outward normal at a polar direction on the shell plan."""
    hl, hw = G.section_at(z, SECTIONS)
    x, y, nx, ny = G.outline_point(_profile(), hl, hw, angle_deg)
    return (x, y * sy, nx, ny * sy)


def _halfwidth(x, z):
    """Shell half-width at (x, z) through the lofted sections."""
    hl, hw = G.section_at(z, SECTIONS)
    if hl is None:
        return BODY_HW
    w = G.profile_halfwidth(_profile(), x, hl, hw)
    return BODY_HW if w is None else w


def _shoulder_ring(z):
    """Closed ring of points lying exactly on the shell at height z."""
    hl, hw = G.section_at(z, SECTIONS)
    prof = _profile()
    pts = [(x * hl, y * hw, z) for x, y in prof]
    extra = [(x * hl * 1.0015, y * hw * 1.0015, z) for x, y in prof]
    ring = extra + [extra[0]]
    return ring


def _front_details(body: G.Solid, leds: L.MeshBuilder):
    """Front face (X+) hardware: sensor coves, cyan lamps, e-stops, vent band."""
    normal = (1.0, 0.0, 0.0)
    for sy in (-1, 1):
        side = sy
        # sensor cove on the +X end face: a tall dark recess with a lens pair
        y0, y1 = (0.108, 0.228) if sy > 0 else (-0.228, -0.108)
        _front_patch(body, y0, y1, 0.058, 0.164, "AGVGraphite", 0.0012, nu=6, nv=7)
        for yy, zz, r_, rr_ in ((0.168, 0.132, 0.0112, 0.0145),
                                (0.168, 0.086, 0.0076, 0.0110)):
            xx = _front_x(zz)
            G.disc(body, (xx, sy * yy, zz), normal, rr_, 0.0032, "AGVRim", seg=22,
                   r_top=r_, inset=0.0010)
            G.disc(body, (xx, sy * yy, zz), normal, r_ * 0.76, 0.0016,
                   "AGVGlass" if zz > 0.10 else "AGVGraphite", seg=20, inset=0.0040)
        # cyan vertical signature lamp on the front corner: a black bezel drawn
        # straight down the flank just ahead of the shoulder radius
        lx = 0.500
        ly = side * _hw(lx, 0.132)
        G.panel(body, (lx, ly, 0.132), (0.0, side, 0.0), 0.020, 0.090, 0.0022,
                "AGVGraphite", bevel=0.0035, seg=6)
        _led_strip(leds, (lx, ly + side * 0.0016, 0.132), (0.0, side, 0.0),
                   0.0094, 0.062)
        # e-stop on the front corner shoulder
        ang2 = 62.0 if sy > 0 else -62.0
        ex, ey, enx, eny = _corner_point(0.118, ang2, 1)
        _estop(body, (ex, ey * sy, 0.118), (enx, eny * sy, 0.0), tighten=True)
    # horizontal vent slots pressed into the front face
    for k in range(4):
        _front_patch(body, -0.074, 0.074, 0.0785 + k * 0.0128,
                     0.0835 + k * 0.0128, "AGVPocket", 0.0002, nu=6, nv=1)
    # connector plate on the front-right of the face (as in AGV_C10.jpg)
    _front_patch(body, -0.286, -0.246, 0.128, 0.176, "AGVAluminum", 0.0010, nu=3, nv=4)


def _front_patch(body, y0, y1, z0, z1, mat, offset, nu=6, nv=6):
    """Patch draped over the rounded +X end face."""
    grid = []
    for j in range(nv + 1):
        t = j / nv
        z = z0 + (z1 - z0) * t
        hl, hw = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
        row = []
        for i in range(nu + 1):
            u = i / nu
            y = y0 + (y1 - y0) * u
            ty = min(1.0, abs(y) / hw)
            x = hl * math.sqrt(max(0.0, 1.0 - ty ** 6)) + offset
            row.append((x, y, z))
        grid.append(row)
    _append_grid(body, grid, mat, flip=True)


def _append_grid(body, grid, mat, flip=False):
    nv = len(grid) - 1
    nu = len(grid[0]) - 1
    base = len(body.bm.verts)
    for row in grid:
        for p in row:
            body.bm.verts.new(Vector(p))
    body.bm.verts.ensure_lookup_table()
    n0 = len(body.bm.faces)
    for j in range(nv):
        for i in range(nu):
            a = base + j * (nu + 1) + i
            b = a + 1
            c = a + nu + 2
            d = a + nu + 1
            f = (a, b, c, d) if not flip else (a, d, c, b)
            try:
                body.bm.faces.new([body.bm.verts[q] for q in f]).smooth = True
            except ValueError:
                pass
    body.bm.faces.ensure_lookup_table()
    body.tag_from(n0, mat)


def _face_patch(body, quad, mat, offset):
    _append_grid(body, [quad[:2], quad[2:]], mat)


def _corner_quad(z, angle_deg, sy, w, h):
    """Four corners of a patch centred on a shell corner direction."""
    cx_, cy_, nx_, ny_ = _corner_point(z, angle_deg, 1)
    e1 = (-ny_ * sy, nx_)          # along the wall
    nrm = (nx_, ny_ * sy)
    c = (cx_, cy_ * sy, z)
    half_w, half_h = w / 2, h / 2
    def P(a, b):
        return (c[0] + a * e1[0] + nrm[0] * 0.0012,
                c[1] + a * e1[1] + nrm[1] * 0.0012,
                z + b)
    return [P(-half_w, -half_h), P(half_w, -half_h),
            P(half_w, half_h), P(-half_w, half_h)]


def _front_x(z):
    """X of the shell face on the +X end at height z (rounded in plan)."""
    hl, hw = G.section_at(z, SECTIONS)
    return hl * 1.0


def _rear_details(body: G.Solid, leds: L.MeshBuilder):
    normal = (-1.0, 0.0, 0.0)
    hl, hwr = G.section_at(0.116, SECTIONS)
    x = -hl
    _rear_patch(body, -0.062, 0.062, 0.078, 0.154, "AGVGraphite", 0.0012, nu=7, nv=6)
    for uu, rr, mat in ((-0.030, 0.0170, "AGVAluminum"), (0.016, 0.0100, "AGVRim"),
                        (0.044, 0.0100, "AGVRim")):
        xx = _rear_x(0.116)
        y = uu
        G.disc(body, (xx, y, 0.116), normal, rr, 0.0055, mat, seg=20, inset=0.0010)
        G.disc(body, (xx, y, 0.116), normal, rr * 0.62, 0.0016, "AGVPocket", seg=16,
               inset=0.0058)
    for sy in (-1, 1):
        ang = 140.0 if sy > 0 else -140.0
        cx_, cy_, nx_, ny_ = _corner_point(0.132, ang, 1)
        nrm = (nx_, ny_ * sy, 0.0)
        G.panel(body, (cx_, cy_ * sy, 0.132), nrm, 0.018, 0.082, 0.0024,
                "AGVGraphite", bevel=0.0035, seg=6)
        _led_strip(leds, (cx_ + nx_ * 0.0018, (cy_ + ny_ * 0.0018) * sy, 0.132),
                   nrm, 0.0090, 0.056)
        ang2 = 118.0 if sy > 0 else -118.0
        ex, ey, enx, eny = _corner_point(0.118, ang2, 1)
        _estop(body, (ex, ey * sy, 0.118), (enx, eny * sy, 0.0), tighten=True)
    # rear service hatch on the shoulder
    hls, _ = G.section_at(0.198, SECTIONS)
    G.panel(body, (-hls, 0.0, 0.198), normal, 0.096, 0.040, 0.0018, "AGVWhite",
            bevel=0.005, seg=8)


def _rear_x(z):
    hl, _ = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
    return -hl


def _rear_patch(body, y0, y1, z0, z1, mat, offset, nu=6, nv=6):
    """Patch draped over the rounded -X end face."""
    grid = []
    for j in range(nv + 1):
        t = j / nv
        z = z0 + (z1 - z0) * t
        hl, hw = G.section_at(max(z, SECTIONS[0][0]), SECTIONS)
        row = []
        for i in range(nu + 1):
            u = i / nu
            y = y0 + (y1 - y0) * u
            ty = min(1.0, abs(y) / hw)
            x = -hl * math.sqrt(max(0.0, 1.0 - ty ** 6)) - offset
            row.append((x, y, z))
        grid.append(row)
    _append_grid(body, grid, mat, flip=False)


def _turntable(body: G.Solid):
    G.cylinder(body, (0.0, 0.0, 0.2045), 0.1500, 0.0180, "AGVGraphite", axis="Z",
               segs=64, bevel=0.0040)
    G.cylinder(body, (0.0, 0.0, 0.2140), 0.1420, 0.0060, "AGVRubber", axis="Z",
               segs=64, bevel=0.0020)
    G.cylinder(body, (0.0, 0.0, 0.2190), 0.1250, 0.0110, "AGVRim", axis="Z",
               segs=64, bevel=0.0020)
    G.cylinder(body, (0.0, 0.0, 0.2255), 0.0850, 0.0080, "AGVGraphite", axis="Z",
               segs=48, bevel=0.0015)
    G.cylinder(body, (0.0, 0.0, 0.2300), 0.0278, 0.0040, "AGVAluminum", axis="Z",
               segs=32, bevel=0.0012)
    G.cylinder(body, (0.0, 0.0, 0.2330), 0.0175, 0.0030, "AGVGraphite", axis="Z", segs=24)
    for k in range(6):
        a = 2 * PI * k / 6 + PI / 6
        G.hex_bolt(body, 0.0205 * math.cos(a), 0.0205 * math.sin(a), 0.2340,
                   r=0.0028, h=0.0020, mat="AGVAluminum")
    # brass drive gear peeking out of the gap (front right in the references)
    G.cylinder(body, (0.250, -0.238, 0.2245), 0.0470, 0.0125, "AGVBrass", axis="Z",
               segs=32, bevel=0.0015)
    for k in range(20):
        a = 2 * PI * k / 20
        G.box(body, (0.250 + 0.0480 * math.cos(a), -0.238 + 0.0480 * math.sin(a), 0.2262),
              (0.0085, 0.0068, 0.0110), "AGVBrass", bevel=0.0008, rotation=(0, 0, a))
    G.box(body, (0.258, -0.196, 0.2215), (0.052, 0.030, 0.018), "AGVGraphite", bevel=0.004)
    G.box(body, (0.318, -0.268, 0.2205), (0.012, 0.088, 0.024), "AGVBrass", bevel=0.0025)
    # raised sensor lid on the front-right shoulder
    G.box(body, (0.352, -0.246, SHOULDER + 0.004), (0.150, 0.150, 0.008), "AGVGraphite",
          bevel=0.010, segs=3)
    G.cylinder(body, (0.352, -0.246, SHOULDER + 0.014), 0.050, 0.012, "AGVGraphite",
               axis="Z", segs=32, bevel=0.002)
    G.cylinder(body, (0.352, -0.246, SHOULDER + 0.023), 0.044, 0.010, "AGVGlass",
               axis="Z", segs=32, r_top=0.040)
    G.cylinder(body, (0.352, -0.246, SHOULDER + 0.029), 0.042, 0.005, "AGVRubber",
               axis="Z", segs=32, r_top=0.047, bevel=0.0015)


def _deck(body: G.Solid):
    deck = G.Solid("deck")
    outline = G.squircle(DECK_L, DECK_W, DECK_CX, DECK_CY, seg=13)
    G.extrude_xy(deck, outline, DECK_Z0, TOP, "AGVDeck", bevel=0.0045, bevel_segs=2)
    cut = G.Solid("deckcut")
    for x, y in BIG_HOLES:
        G.cylinder(cut, (x, y, TOP - 0.0055), BIG_HOLE_D / 2, 0.0130, "AGVPocket",
                   axis="Z", segs=22)
    for x, y in SMALL_HOLES:
        G.cylinder(cut, (x, y, TOP - 0.0040), SMALL_HOLE_D / 2, 0.0100, "AGVPocket",
                   axis="Z", segs=12)
    G.box(cut, (DECK_SQ_X, 0.0, TOP - 0.0060), (SQ_HOLE, SQ_HOLE, 0.0300), "AGVPocket",
          bevel=0.006, segs=2)
    deck = deck.cut(cut)
    body.join(deck)

    for x, y in BIG_HOLES:
        G.cylinder(body, (x, y, TOP - 0.0092), BIG_HOLE_D / 2 - 0.0008, 0.0018, "AGVRim",
                   axis="Z", segs=22)
        G.cylinder(body, (x, y, TOP - 0.0074), 0.0036, 0.0012, "AGVPocket", axis="Z",
                   segs=12)
    G.box(body, (DECK_SQ_X, 0.0, TOP - 0.0102), (SQ_HOLE - 0.004, SQ_HOLE - 0.004, 0.0018),
          "AGVRim", bevel=0.0012)
    G.box(body, (DECK_SQ_X, 0.0, TOP - 0.0082), (SQ_HOLE - 0.020, SQ_HOLE - 0.020, 0.0016),
          "AGVAluminum", bevel=0.0010)
    G.box(body, (DECK_SQ_X, 0.0, TOP - 0.0062), (0.030, 0.030, 0.0016), "AGVGraphite",
          bevel=0.001)
    for x, y in ((-0.086, 0.0), (0.086, 0.0), (0.0, -0.086), (0.0, 0.086)):
        G.cylinder(body, (x, y, TOP - 0.0060), 0.0030, 0.0018, "AGVRim", axis="Z", segs=12)
    seam = G.squircle(DECK_L - 0.018, DECK_W - 0.018, DECK_CX - 0.006, DECK_CY - 0.006, seg=12)
    seam.append(seam[0])
    G.tube(body, [(x, y, DECK_Z0 + 0.0016) for x, y in seam], 0.0022, "AGVGraphite",
           sides=5, smooth=True, closed=True)


def _decals(mb: L.MeshBuilder):
    """Printed artwork. U is flipped per face so text reads correctly outside."""
    # product badge low on the front face
    _flat_decal(mb, (_front_x(0.048) + 0.0006, 0.0, 0.048), (1, 0, 0),
                0.280, 0.034, "AGVBadgeC10", mirror_u=True)
    # brand strip on the rear face
    hl, _ = G.section_at(0.176, SECTIONS)
    _flat_decal(mb, (-hl - 0.0006, -0.196, 0.176), (-1, 0, 0), 0.170, 0.030,
                "AGVC10Decal", mirror_u=False)


def _flat_decal(mb, origin, normal, w, h, mat, mirror_u):
    """One UV quad decal with a caller-chosen U direction."""
    u, n, v = G._frame(normal)
    if mirror_u:
        u = -u
    c = Vector(origin) + n * 0.0006
    corners = [c - u * (w / 2) - v * (h / 2), c + u * (w / 2) - v * (h / 2),
               c + u * (w / 2) + v * (h / 2), c - u * (w / 2) + v * (h / 2)]
    base = len(mb.verts)
    mb.verts.extend(tuple(p) for p in corners)
    mb.faces.append(tuple(base + i for i in range(4)))
    mb.face_mats.append(mb._mi(mat))
    mb.uvs.append([(1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (1.0, 1.0)] if mirror_u
                  else [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    mb.smooths.append(False)


def _led_strip(leds: L.MeshBuilder, origin, normal, w, h):
    u, n, v = G._frame(normal)
    c = Vector(origin) + n * 0.0004
    corners = [c + u * (w / 2) - v * (h / 2), c - u * (w / 2) - v * (h / 2),
               c - u * (w / 2) + v * (h / 2), c + u * (w / 2) + v * (h / 2)]
    base = len(leds.verts)
    leds.verts.extend(tuple(p) for p in corners)
    leds.faces.append(tuple(base + i for i in range(4)))
    leds.face_mats.append(leds._mi("AGVLedCyan"))
    leds.uvs.append([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
    leds.smooths.append(False)


def _estop(body: G.Solid, pos, normal, tighten=False):
    """Red mushroom push-button: dark collar, red cap, bright push ring."""
    k = 0.82 if tighten else 1.0
    G.disc(body, pos, normal, 0.0208 * k, 0.0032, "AGVGraphite", seg=26,
           bevel=0.0012, inset=0.0)
    G.disc(body, pos, normal, 0.0170 * k, 0.0060, "AGVRed", seg=26,
           r_top=0.0148 * k, bevel=0.0014, inset=0.0028)
    G.disc(body, pos, normal, 0.0102 * k, 0.0028, "AGVRed", seg=20, inset=0.0084)
    G.disc(body, pos, normal, 0.0038 * k, 0.0014, "AGVRim", seg=12, inset=0.0110)


# ---------------------------------------------------------------------------
def _finish(name, root, body_mb, beacon_mb, target):
    """Normalise the build to the DWG envelope, then export."""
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


def ensure_c10_materials():
    from build_agv_real import ensure_agv_materials
    ensure_agv_materials()
