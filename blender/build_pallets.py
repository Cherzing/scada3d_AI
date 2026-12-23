"""
Stretch-wrapped outbound pallet loads for HENGAN Chongqing Phase III:
  pallet_tissue.glb  - white / blue / pale-gold facial-tissue cartons
  pallet_kraft.glb   - kraft cartons + kraft-wrapped paper rolls
  pallet_roll.glb    - 4 upright jumbo tissue rolls with printed wrap bands

Each GLB has exactly 2 mesh nodes (Load + WrapFilm) under an empty root at the
bottom centre of the pallet.  Blender: +X long edge, +Y depth, +Z up -> glTF Y-up.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L

RAD = math.radians
PALLET_TOP = 0.134


# ---------------------------------------------------------------------------
# timber pallet
# ---------------------------------------------------------------------------
def _build_pallet(mb, seed=0):
    # bottom boards (run along Y)
    for x in (-0.51, 0.0, 0.51):
        mb.box((x, 0, 0.0125), (0.115, 0.975, 0.025), "Wood", bevel=0.005, grain=1, uv_scale=1.15,
               uv_offset=(seed * 0.13 + x, x * 0.7))
    # stringer blocks (run along X)
    for y in (-0.38, 0.0, 0.38):
        mb.box((0.0, y, 0.068), (1.115, 0.102, 0.088), "Wood", bevel=0.008, grain=0, uv_scale=1.15,
               uv_offset=(y * 0.9, seed * 0.21 + y))
        # small fork-entry chamfer cheeks
        for sx in (-1, 1):
            mb.box((sx * 0.568, y, 0.068), (0.022, 0.085, 0.070), "Wood", bevel=0.006, grain=1, uv_scale=1.15)
    # top deck boards (7, run along Y)
    xs = (-0.500, -0.333, -0.167, 0.0, 0.167, 0.333, 0.500)
    for i, x in enumerate(xs):
        ly = 0.985 + (0.012 if i % 2 == 0 else 0.0)
        mb.box((x, (0.004 if i % 2 else -0.003), 0.121), (0.137, ly, 0.027), "Wood", bevel=0.0055, grain=1,
               uv_scale=1.15, uv_offset=(seed * 0.17 + i * 0.31, i * 0.19))
    # nail heads
    for i, x in enumerate(xs):
        for y in (-0.38, 0.0, 0.38):
            for dx in (-0.028, 0.028):
                for dy in (-0.030, 0.030):
                    mb.cylinder((x + dx, y + dy, 0.136), 0.0068, 0.006, "SteelBrushed", axis="Z", segments=8, smooth=False)
    return PALLET_TOP


# ---------------------------------------------------------------------------
# cartons
# ---------------------------------------------------------------------------
def _tile_uv(idx, inset=0.008):
    """2 cols x 4 rows of 1024x512 tiles in a 2048x2048 atlas."""
    col, row = idx % 2, idx // 2
    u0 = col * 0.5
    v_top = 1.0 - row * 0.25
    v_bot = v_top - 0.25
    return (u0 + inset, v_bot + inset * 0.5, u0 + 0.5 - inset, v_top - inset * 0.5)


def _side_uv(inset=0.004):
    """Square side print centred in tile 6 (row 3, col 0): x 256..768 px, y 1536..2048 px."""
    return ((256 + inset) / 2048.0, inset / 2048.0, (768 - inset) / 2048.0, (512 - inset) / 2048.0)


def _label_uv(inset=0.003):
    """Shipping label 640x480 centred in tile 7 (row 3, col 1): x 1216..1856, y 1552..2032 px."""
    return ((1216 + 4) / 2048.0, (2048 - 2032 + 4) / 2048.0, (1856 - 4) / 2048.0, (2048 - 1552 - 4) / 2048.0)


def _carton(mb, center, size, atlas, base_mat, front_tile, top_tile, label=False, tape=False,
            bevel=0.011, top_inset=0.009):
    cx, cy, cz = center
    sx, sy, sz = size
    mb.box(center, size, base_mat, bevel=bevel, bevel_segs=1, uv_scale=1.2)
    uvf = _tile_uv(front_tile)
    # front / back printed faces
    mb.plane((cx, cy - sy / 2 - 0.0016, cz), sx - 0.014, sz - 0.014, atlas, normal="-Y", uv_rect=uvf)
    mb.plane((cx, cy + sy / 2 + 0.0016, cz), sx - 0.014, sz - 0.014, atlas, normal="+Y", uv_rect=uvf)
    # top printed face
    if top_tile is not None:
        mb.plane((cx, cy, cz + sz / 2 + 0.0016), sx - 0.018, sy - 0.018, atlas, normal="+Z", uv_rect=_tile_uv(top_tile))
    # side printed faces
    uv_side = _side_uv()
    mb.plane((cx + sx / 2 + 0.0016, cy, cz), sy - 0.016, sz - 0.016, atlas, normal="+X", uv_rect=uv_side)
    mb.plane((cx - sx / 2 - 0.0016, cy, cz), sy - 0.016, sz - 0.016, atlas, normal="-X", uv_rect=uv_side)
    # clear/tan packing tape along the top seam (3D highlight)
    if tape:
        mb.box((cx, cy, cz + sz / 2 + 0.0028), (0.043, sy * 0.945, 0.0042), "Tape", bevel=0.0015,
               uv_scale=1.0)
    # shipping label stuck on the front, under the stretch film
    if label:
        lw, lh = 0.145, 0.108
        mb.plane((cx + sx * 0.22, cy - sy / 2 - 0.0042, cz - sz * 0.04), lw, lh, atlas, normal="-Y",
                 uv_rect=_label_uv())


# ---------------------------------------------------------------------------
# film wrap
# ---------------------------------------------------------------------------
def _rounded_loop(hx, hy, r, n_corner=7):
    """CCW loop around a rounded rectangle (viewed from +Z), starting at front-right."""
    r = min(r, hx * 0.8, hy * 0.8)
    pts = []
    corners = [(hx - r, -hy + r, -math.pi / 2), (hx - r, hy - r, 0.0),
               (-hx + r, hy - r, math.pi / 2), (-hx + r, -hy + r, math.pi)]
    for (cx, cy, a0) in corners:
        for k in range(n_corner + 1):
            a = a0 + (math.pi / 2) * k / n_corner
            pts.append((cx + math.cos(a) * r, cy + math.sin(a) * r))
    return pts


def _loop_perimeter(pts):
    d = [0.0]
    for i in range(1, len(pts) + 1):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i % len(pts)]
        d.append(d[-1] + math.hypot(x1 - x0, y1 - y0))
    return d[:-1], d[-1]


def _film_flat(mb, hx, hy, r, z0, z1, layers, uv_scale=0.72, extra_rings=0, seam_x=-0.17):
    """Stretch-film shell with layer bulges + pillow top.  Geometry in root coords."""
    n_corner = 7
    base = _rounded_loop(hx, hy, r, n_corner)
    perim, total = _loop_perimeter(base)
    n_pts = len(base)
    n_rings = 4 * layers + 1 + extra_rings
    rings = []
    for i in range(n_rings):
        t = i / (n_rings - 1)
        z = z0 + (z1 - z0) * t
        phase = t * layers - 0.5
        bulge = 0.006 + 0.017 * (0.5 + 0.5 * math.cos(2 * math.pi * phase))
        bulge *= 0.62 + 0.38 * min(1.0, t * 7.0, (1.0 - t) * 7.0)
        ring = []
        for j, (px, py) in enumerate(base):
            ang = math.atan2(py, px)
            d = math.hypot(px, py)
            wob = 0.0030 * math.sin(ang * 3.0 + z * 5.3 + 0.7) + 0.0018 * math.sin(ang * 7.0 - z * 9.0)
            off = bulge + wob * (0.6 + 0.4 * math.cos(2 * math.pi * phase))
            dx, dy = (px / d * off, py / d * off) if d > 1e-6 else (0, 0)
            ring.append((px + dx, py + dy, z))
        rings.append(ring)
    verts, faces, uvs = [], [], []
    for ring in rings:
        verts.extend(ring)
    for i in range(n_rings - 1):
        for j in range(n_pts):
            a = i * n_pts + j
            b = i * n_pts + (j + 1) % n_pts
            c = (i + 1) * n_pts + (j + 1) % n_pts
            d = (i + 1) * n_pts + j
            faces.append([a, b, c, d])
            u0, u1 = perim[j] * uv_scale, (perim[j + 1] if j + 1 < n_pts else total) * uv_scale
            v0 = rings[i][0][2] * uv_scale
            v1 = rings[i + 1][0][2] * uv_scale
            uvs.append([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
    # pillow top
    top_ring = rings[-1]
    scales = [0.84, 0.63, 0.39, 0.17]
    prev_start = (n_rings - 1) * n_pts
    prev_ring = top_ring
    for s in scales:
        start = len(verts)
        ring = []
        for j, (px, py, pz) in enumerate(top_ring):
            ang = math.atan2(py, px)
            z = z1 + 0.010 * (1 - s * s) + 0.004 * math.sin(ang * 5 + s * 9.0) + 0.0025 * math.sin(px * 17 + py * 13)
            ring.append((px * s, py * s, z))
        verts.extend(ring)
        for j in range(n_pts):
            a = prev_start + j
            b = prev_start + (j + 1) % n_pts
            c = start + (j + 1) % n_pts
            d = start + j
            faces.append([a, b, c, d])
            uvs.append([(verts[a][0] * uv_scale, verts[a][1] * uv_scale),
                        (verts[b][0] * uv_scale, verts[b][1] * uv_scale),
                        (verts[c][0] * uv_scale, verts[c][1] * uv_scale),
                        (verts[d][0] * uv_scale, verts[d][1] * uv_scale)])
        prev_start = start
        prev_ring = ring
    center_idx = len(verts)
    verts.append((0.0, 0.0, z1 + 0.011))
    for j in range(n_pts):
        a = prev_start + j
        b = prev_start + (j + 1) % n_pts
        faces.append([a, b, center_idx])
        uvs.append([(verts[a][0] * uv_scale, verts[a][1] * uv_scale),
                    (verts[b][0] * uv_scale, verts[b][1] * uv_scale),
                    (0.0, 0.0)])
    mb._append(verts, faces, uvs, "Film", [True] * len(faces), (0, 0, 0), None)
    # overlapped vertical wrap seam on the front face
    zc = (z0 + z1) * 0.5
    hh = (z1 - z0) - 0.035
    yfront = -(hy + 0.034)
    mb.plane((seam_x, yfront, zc), 0.055, hh, "Film", normal="-Y",
             uv_rect=(0.05, 0.04, 0.14, 0.95))


def _film_kraft(mb, hx, hy, r, z0, z1, roll_ys, roll_r, roll_zc, uv_scale=0.72, seam_x=-0.18):
    """Sleeve up to the carton top, then a draped film canopy over three horizontal rolls."""
    n_corner = 7
    base = _rounded_loop(hx, hy, r, n_corner)
    perim, total = _loop_perimeter(base)
    n_pts = len(base)
    layers = 3
    n_rings = 4 * layers + 1
    rings = []
    for i in range(n_rings):
        t = i / (n_rings - 1)
        z = z0 + (z1 - z0) * t
        phase = t * layers - 0.5
        bulge = 0.007 + 0.018 * (0.5 + 0.5 * math.cos(2 * math.pi * phase))
        bulge *= 0.62 + 0.38 * min(1.0, t * 7.0, (1.0 - t) * 7.0)
        ring = []
        for j, (px, py) in enumerate(base):
            ang = math.atan2(py, px)
            d = math.hypot(px, py)
            wob = 0.0032 * math.sin(ang * 3.0 + z * 5.5) + 0.0018 * math.sin(ang * 6.0 - z * 8.0)
            off = bulge + wob
            ring.append((px + px / d * off, py + py / d * off, z))
        rings.append(ring)
    verts, faces, uvs = [], [], []
    for ring in rings:
        verts.extend(ring)
    for i in range(n_rings - 1):
        for j in range(n_pts):
            a = i * n_pts + j
            b = i * n_pts + (j + 1) % n_pts
            c = (i + 1) * n_pts + (j + 1) % n_pts
            d = (i + 1) * n_pts + j
            faces.append([a, b, c, d])
            u0, u1 = perim[j] * uv_scale, (perim[j + 1] if j + 1 < n_pts else total) * uv_scale
            v0, v1 = rings[i][0][2] * uv_scale, rings[i + 1][0][2] * uv_scale
            uvs.append([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
    # top canopy over the rolls
    nx, ny = 10, 46
    x0, x1 = -hx - 0.004, hx + 0.004
    y0, y1 = -hy - 0.006, hy + 0.006

    def topz(x, y):
        h = -1e9
        for yc in roll_ys:
            dy = abs(y - yc)
            if dy < roll_r:
                h = max(h, roll_zc + math.sqrt(roll_r * roll_r - dy * dy))
        z = max(z1 + 0.010, h + 0.020)
        z += 0.0045 * math.sin(y * 19.0 + x * 7.0) + 0.003 * math.sin(x * 23.0 + y * 9.0 + 1.2)
        return z

    grid_seen = {}
    for ix in range(nx + 1):
        x = x0 + (x1 - x0) * ix / nx
        for iy in range(ny + 1):
            y = y0 + (y1 - y0) * iy / ny
            grid_seen[(ix, iy)] = len(verts)
            verts.append((x, y, topz(x, y)))
    for ix in range(nx):
        for iy in range(ny):
            a = grid_seen[(ix, iy)]
            b = grid_seen[(ix + 1, iy)]
            c = grid_seen[(ix + 1, iy + 1)]
            d = grid_seen[(ix, iy + 1)]
            faces.append([a, b, c, d])
            uvs.append([(verts[i][0] * uv_scale, verts[i][1] * uv_scale) for i in (a, b, c, d)])
    # end curtains at x = +/- (hx+0.004) from sleeve top to canopy
    for sx in (-1, 1):
        x = sx * (hx + 0.004)
        prev_a = prev_b = None
        for iy in range(ny + 1):
            y = y0 + (y1 - y0) * iy / ny
            zt = topz(x, y)
            z_bot = z1 - 0.012
            a = len(verts); verts.append((x, y, z_bot))
            b = len(verts); verts.append((x, y, zt))
            if prev_a is not None:
                faces.append([prev_a, prev_b, b, a] if sx > 0 else [prev_a, a, b, prev_b])
                uvs.append([(verts[i][1] * uv_scale, verts[i][2] * uv_scale) for i in
                            ([prev_a, prev_b, b, a] if sx > 0 else [prev_a, a, b, prev_b])])
            prev_a, prev_b = a, b
    mb._append(verts, faces, uvs, "Film", [True] * len(faces), (0, 0, 0), None)
    zc = (z0 + z1) * 0.5
    mb.plane((seam_x, -(hy + 0.036), zc), 0.055, (z1 - z0) - 0.04, "Film", normal="-Y",
             uv_rect=(0.05, 0.04, 0.14, 0.95))


# ---------------------------------------------------------------------------
# kraft paper roll helpers
# ---------------------------------------------------------------------------
def _kraft_roll_horizontal(mb, center, radius, length, band_variant=0):
    """Kraft-wrapped paper roll lying along X, with spiral ends, core and tape bands."""
    cx, cy, cz = center
    mb.cylinder(center, radius, length, "KraftWrap", axis="X", segments=40, caps=False, wrap_uv=True,
                uv_rect=(0.0 if band_variant == 0 else 0.5, 0.0, 0.5 if band_variant == 0 else 1.0, 1.0),
                rotation=(0, 0, 0))
    # end faces
    for sx in (-1, 1):
        xe = cx + sx * (length * 0.5 - 0.002)
        mb.cylinder((xe, cy, cz), radius - 0.003, 0.008, "CardboardKraft", axis="X", segments=40)
        xo = cx + sx * (length * 0.5 + 0.002)
        # spiral-ish concentric grooves
        for rr in (radius * 0.86, radius * 0.62, radius * 0.42):
            mb.cylinder((xo, cy, cz), rr, 0.0035, "CardboardKraft", axis="X", segments=32)
            mb.cylinder((xo + sx * 0.001, cy, cz), rr - 0.008, 0.004, "CardboardKraft", axis="X", segments=32)
        # hollow core
        mb.cylinder((xo + sx * 0.006, cy, cz), 0.052, 0.028, "CardboardKraft", axis="X", segments=24)
        mb.cylinder((xo + sx * 0.018, cy, cz), 0.036, 0.010, "PaperCore", axis="X", segments=24)
        # tape band over the end
        mb.cylinder((cx + sx * (length * 0.5 + 0.001), cy, cz), radius + 0.0015, 0.028, "Tape", axis="X", segments=40)
    # stretch-tape bands around the roll
    for bx in (-length * 0.30, length * 0.30):
        mb.cylinder((cx + bx, cy, cz), radius + 0.002, 0.032, "Tape", axis="X", segments=40, caps=False)


def _tissue_roll_upright(mb, cx, cy, z0, radius, height, band_variant=0):
    """Jumbo tissue roll standing on end: wound paper, printed band, visible spiral top & core."""
    zc = z0 + height * 0.5
    mb.cylinder((cx, cy, zc), radius, height, "RollPaper", axis="Z", segments=40, caps=False)
    # printed belly band (one of two panels in print_roll_band.jpg), rotated so the seam is at the back
    band_h = 0.55
    band_z = z0 + height * 0.58
    mb.cylinder((cx, cy, band_z), radius + 0.0018, band_h, "RollBand", axis="Z", segments=48, caps=False,
                wrap_uv=True, uv_rect=(0.0 if band_variant == 0 else 0.5, 0.0, 0.5 if band_variant == 0 else 1.0, 1.0),
                rotation=(0, 0, math.pi))
    # bottom cap + top cap
    mb.cylinder((cx, cy, z0 + 0.006), radius - 0.002, 0.012, "RollPaper", axis="Z", segments=40)
    top_z = z0 + height
    mb.cylinder((cx, cy, top_z - 0.008), radius - 0.001, 0.016, "RollPaper", axis="Z", segments=40)
    # concentric wound-paper grooves on the top face
    for rr in (radius * 0.84, radius * 0.66, radius * 0.48, radius * 0.32):
        mb.cylinder((cx, cy, top_z + 0.0015), rr, 0.004, "CardboardKraft", axis="Z", segments=36)
        mb.cylinder((cx, cy, top_z + 0.003), rr - 0.009, 0.004, "RollPaper", axis="Z", segments=36)
    # protruding hollow paper core
    mb.cylinder((cx, cy, top_z + 0.012), 0.064, 0.040, "CardboardKraft", axis="Z", segments=28)
    mb.cylinder((cx, cy, top_z + 0.033), 0.054, 0.006, "CardboardKraft", axis="Z", segments=28)
    mb.cylinder((cx, cy, top_z + 0.028), 0.040, 0.014, "PaperCore", axis="Z", segments=24)
    mb.cylinder((cx, cy, top_z + 0.034), 0.034, 0.006, "CardboardKraft", axis="Z", segments=24)
    # thin loose overwrap bands (tape) around the tissue paper above and below the print band
    for bz in (band_z + band_h * 0.5 + 0.028, z0 + 0.08):
        mb.cylinder((cx, cy, bz), radius + 0.0025, 0.028, "Tape", axis="Z", segments=40, caps=False)


# ---------------------------------------------------------------------------
# pallet 1: tissue
# ---------------------------------------------------------------------------
def build_pallet_tissue():
    L.clear_scene()
    root = L.make_empty("PalletTissue")
    mb = L.MeshBuilder("Load")
    _build_pallet(mb, seed=1)
    sx, sy, sz = 0.352, 0.300, 0.250
    xs = (-0.368, 0.0, 0.368)
    ys = (-0.312, 0.0, 0.312)
    sep_z = []
    z = PALLET_TOP + 0.004
    # bottom slip sheet
    mb.box((0, 0, PALLET_TOP + 0.002), (1.085, 0.925, 0.006), "CardboardKraft", bevel=0.002, uv_scale=1.2)
    designs = [
        [0, 0, 1, 0, 0, 1, 0, 1, 1],
        [1, 1, 0, 1, 2, 0, 3, 0, 0],
        [2, 3, 0, 0, 1, 0, 2, 0, 3],
        [0, 1, 2, 3, 0, 1, 0, 2, 1],
        [1, 0, 0, 2, 0, 1, 0, 3, 0],
    ]
    label_cells = {(2, 1, 0), (4, 0, 0), (3, 2, 0)}
    for layer in range(5):
        z0 = z + layer * (sz + 0.006)
        zc = z0 + sz * 0.5
        for iy, y in enumerate(ys):
            for ix, x in enumerate(xs):
                tile = designs[layer][iy * 3 + ix]
                top_tile = 4 if (layer + ix + iy) % 2 == 0 else 5
                jx = 0.004 * math.sin(layer * 1.7 + iy * 2.1 + ix)
                jy = 0.003 * math.cos(layer * 2.3 + ix * 1.3 + iy)
                _carton(mb, (x + jx, y + jy, zc), (sx, sy, sz), "TissueAtlas", "CardboardWhite",
                        front_tile=tile, top_tile=top_tile if layer == 4 else None,
                        label=(layer, iy, ix) in label_cells,
                        tape=(layer == 4 and iy == 2 and ix != 1), bevel=0.011)
        if layer < 4:
            zs = z0 + sz + 0.003
            sep_z.append(zs)
            mb.box((0.0, 0.0, zs), (1.075, 0.910, 0.006), "CardboardKraft", bevel=0.002, uv_scale=1.2)
    top_z = z + 4 * (sz + 0.006) + sz
    # corner protector boards
    for sx_ in (-1, 1):
        for sy_ in (-1, 1):
            mb.box((sx_ * 0.532, sy_ * 0.456, 0.775), (0.060, 0.060, 1.265), "CardboardKraft",
                   bevel=0.008, bevel_segs=2, uv_scale=1.2)
            # embossed double flute lines
            for d in (-0.012, 0.012):
                mb.box((sx_ * 0.532 + d, sy_ * 0.487, 0.775), (0.006, 0.006, 1.24), "Tape" if False else "CardboardKraft",
                       bevel=0.002, uv_scale=1.2)
    load = L.make_object("Load", mb, parent=root)
    film = L.MeshBuilder("WrapFilm")
    _film_flat(film, 0.552, 0.470, 0.035, 0.146, top_z + 0.010, layers=5, uv_scale=0.72, seam_x=-0.152)
    wrap = L.make_object("WrapFilm", film, parent=root)
    glb = L.MODELS / "pallet_tissue.glb"
    L.export_glb(glb)
    L.save_blend("pallet_tissue")
    print("PALLET_TISSUE STATS", {"Load": sum(len(p.vertices) - 2 for p in load.data.polygons),
                                  "WrapFilm": sum(len(p.vertices) - 2 for p in wrap.data.polygons)}, "top", top_z)
    return glb


# ---------------------------------------------------------------------------
# pallet 2: kraft
# ---------------------------------------------------------------------------
def build_pallet_kraft():
    L.clear_scene()
    root = L.make_empty("PalletKraft")
    mb = L.MeshBuilder("Load")
    _build_pallet(mb, seed=2)
    mb.box((0, 0, PALLET_TOP + 0.002), (1.085, 0.925, 0.006), "CardboardKraft", bevel=0.002, uv_scale=1.2)
    cx_, cy_, cz_ = 0.540, 0.445, 0.320
    xcs = (-0.274, 0.274)
    ycs = (-0.232, 0.232)
    z = PALLET_TOP + 0.004
    designs = [
        [(0, 0), (0, 1), (1, 0), (1, 1)],
        [(1, 2), (1, 3), (0, 2), (0, 3)],
        [(0, 3), (1, 0), (1, 2), (0, 1)],
    ]
    label_cells = {(2, 0, 0), (1, 0, 1)}
    for layer in range(3):
        z0 = z + layer * (cz_ + 0.006)
        zc = z0 + cz_ * 0.5
        for iy, y in enumerate(ycs):
            for ix, x in enumerate(xcs):
                ft, tt = designs[layer][iy * 2 + ix]
                _carton(mb, (x, y, zc), (cx_, cy_, cz_), "KraftAtlas", "CardboardKraft",
                        front_tile=ft, top_tile=tt if layer == 2 else None,
                        label=(layer, iy, ix) in label_cells,
                        tape=(layer == 2), bevel=0.013, top_inset=0.010)
        if layer < 2:
            zs = z0 + cz_ + 0.003
            mb.box((0.0, 0.0, zs), (1.070, 0.910, 0.006), "CardboardKraft", bevel=0.002, uv_scale=1.2)
    carton_top = z + 2 * (cz_ + 0.006) + cz_
    # top separator / slip sheet under the rolls
    mb.box((0.0, 0.0, carton_top + 0.006), (1.085, 0.930, 0.008), "CardboardKraft", bevel=0.003, uv_scale=1.2)
    roll_z0 = carton_top + 0.010
    roll_r = 0.175
    roll_len = 1.03
    roll_ys = (-0.335, 0.0, 0.335)
    roll_zc = roll_z0 + roll_r
    for k, ry in enumerate(roll_ys):
        _kraft_roll_horizontal(mb, (0.0, ry, roll_zc), roll_r, roll_len, band_variant=k % 2)
    # corner protectors
    for sx_ in (-1, 1):
        for sy_ in (-1, 1):
            mb.box((sx_ * 0.530, sy_ * 0.450, 0.755), (0.060, 0.060, 1.24), "CardboardKraft",
                   bevel=0.008, bevel_segs=2, uv_scale=1.2)
    load = L.make_object("Load", mb, parent=root)
    film = L.MeshBuilder("WrapFilm")
    _film_kraft(film, 0.555, 0.505, 0.050, 0.148, carton_top + 0.014, roll_ys, roll_r + 0.004, roll_zc, uv_scale=0.72, seam_x=-0.17)
    wrap = L.make_object("WrapFilm", film, parent=root)
    glb = L.MODELS / "pallet_kraft.glb"
    L.export_glb(glb)
    L.save_blend("pallet_kraft")
    print("PALLET_KRAFT STATS", {"Load": sum(len(p.vertices) - 2 for p in load.data.polygons),
                                  "WrapFilm": sum(len(p.vertices) - 2 for p in wrap.data.polygons)},
          "carton_top", carton_top, "roll_top", roll_zc + roll_r)
    return glb


# ---------------------------------------------------------------------------
# pallet 3: rolls
# ---------------------------------------------------------------------------
def build_pallet_roll():
    L.clear_scene()
    root = L.make_empty("PalletRoll")
    mb = L.MeshBuilder("Load")
    _build_pallet(mb, seed=3)
    pad_z = PALLET_TOP + 0.006
    mb.box((0, 0, pad_z), (1.075, 0.925, 0.012), "CardboardKraft", bevel=0.003, uv_scale=1.2)
    z0 = pad_z + 0.006
    radius = 0.213
    height = 1.225
    positions = [(-0.228, -0.222, 0), (0.228, -0.222, 1), (-0.228, 0.222, 1), (0.228, 0.222, 0)]
    for (x, y, variant) in positions:
        _tissue_roll_upright(mb, x, y, z0, radius, height, band_variant=variant)
    top_z = z0 + height
    # cardboard corner protectors around the roll block
    for sx_ in (-1, 1):
        for sy_ in (-1, 1):
            mb.box((sx_ * 0.462, sy_ * 0.452, 0.760), (0.062, 0.062, 1.25), "CardboardKraft",
                   bevel=0.008, bevel_segs=2, uv_scale=1.2)
    load = L.make_object("Load", mb, parent=root)
    film = L.MeshBuilder("WrapFilm")
    _film_flat(film, 0.482, 0.474, 0.070, 0.148, top_z + 0.020, layers=4, uv_scale=0.72, seam_x=-0.12)
    wrap = L.make_object("WrapFilm", film, parent=root)
    glb = L.MODELS / "pallet_roll.glb"
    L.export_glb(glb)
    L.save_blend("pallet_roll")
    print("PALLET_ROLL STATS", {"Load": sum(len(p.vertices) - 2 for p in load.data.polygons),
                                 "WrapFilm": sum(len(p.vertices) - 2 for p in wrap.data.polygons)}, "top", top_z)
    return glb


if __name__ == "__main__":
    build_pallet_tissue()
    build_pallet_kraft()
    build_pallet_roll()
