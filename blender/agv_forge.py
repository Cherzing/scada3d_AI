"""Shared geometry helpers for the third-pass AGV rebuild (Blender 5.x).

The helpers here intentionally compose ordinary procedural meshes: no external
assets, no add-ons, no booleans needed at export time. Everything is baked into
the same ``Root -> Body / Beacon`` hierarchy expected by the Three.js runtime.
"""
from __future__ import annotations

import math
from mathutils import Vector, Matrix
from mathutils.geometry import tessellate_polygon

import build_lib as L

PI = math.pi


def rrect(size_x, size_y, r, seg=6, cx=0.0, cy=0.0):
    """CCW rounded rectangle outline (x right, y up)."""
    size_x, size_y = float(size_x), float(size_y)
    r = min(r, min(size_x, size_y) / 2 - 1e-5)
    if r <= 1e-6:
        return [(cx - size_x / 2, cy - size_y / 2), (cx + size_x / 2, cy - size_y / 2),
                (cx + size_x / 2, cy + size_y / 2), (cx - size_x / 2, cy + size_y / 2)]
    pts = []
    for x, y, a0 in ((size_x / 2 - r, size_y / 2 - r, 0.0), (-size_x / 2 + r, size_y / 2 - r, PI / 2),
                     (-size_x / 2 + r, -size_y / 2 + r, PI), (size_x / 2 - r, -size_y / 2 + r, 3 * PI / 2)):
        for i in range(seg + 1):
            a = a0 + (PI / 2) * i / seg
            pts.append((cx + x + r * math.cos(a), cy + y + r * math.sin(a)))
    return pts


def rrect_mod(size_x, size_y, r_front, r_rear, seg=7, cx=0.0, cy=0.0):
    """CCW rounded rectangle with distinct front (+x) and rear (-x) radii."""
    size_x, size_y = float(size_x), float(size_y)
    rf = min(r_front, min(size_x, size_y) / 2 - 1e-5)
    rr = min(r_rear, min(size_x, size_y) / 2 - 1e-5)
    pts = []
    for x, y, rad, a0 in ((size_x / 2 - rf, size_y / 2 - rf, rf, 0.0),
                          (-size_x / 2 + rr, size_y / 2 - rr, rr, PI / 2),
                          (-size_x / 2 + rr, -size_y / 2 + rr, rr, PI),
                          (size_x / 2 - rf, -size_y / 2 + rf, rf, 3 * PI / 2)):
        for i in range(seg + 1):
            a = a0 + (PI / 2) * i / seg
            pts.append((cx + x + rad * math.cos(a), cy + y + rad * math.sin(a)))
    return pts


def circle_pts(r, cx=0.0, cy=0.0, n=28, ccw=True):
    pts = [(cx + r * math.cos(2 * PI * i / n), cy + r * math.sin(2 * PI * i / n)) for i in range(n)]
    return pts if ccw else list(reversed(pts))


def capsule_pts(length, width, cx=0.0, cy=0.0, points=7, vertical=False):
    """CCW rounded capsule, long axis X (or Y when vertical=True)."""
    r = width / 2.0
    h = max(0.0, length / 2.0 - r)
    pts = []
    for i in range(points + 1):
        a = -PI / 2 + PI * i / points
        pts.append((h + r * math.cos(a), r * math.sin(a)))
    for i in range(points + 1):
        a = PI / 2 + PI * i / points
        pts.append((-h + r * math.cos(a), r * math.sin(a)))
    if vertical:
        pts = [(-y, x) for x, y in pts]
    return [(cx + x, cy + y) for x, y in pts]


def offset_polygon(pts, d):
    """Inward offset of a CCW polygon by d, using mitered vertex normals."""
    if abs(d) < 1e-9:
        return list(pts)
    n = len(pts)
    out = []
    for i in range(n):
        p0 = Vector(pts[i - 1])
        p1 = Vector(pts[i])
        p2 = Vector(pts[(i + 1) % n])
        e0 = (p1 - p0)
        e1 = (p2 - p1)
        if e0.length < 1e-10 or e1.length < 1e-10:
            out.append((p1.x, p1.y))
            continue
        e0.normalize()
        e1.normalize()
        n0 = Vector((-e0.y, e0.x))
        n1 = Vector((-e1.y, e1.x))
        denom = max(0.35, 1.0 + n0.dot(n1))
        move = (n0 + n1) / denom
        out.append((p1.x + move.x * d, p1.y + move.y * d))
    return out


def face_frame(origin, normal):
    """Rigid frame for a face canvas: local X=viewer-right, Y=outward, Z=up."""
    n = Vector(normal).normalized()
    up = Vector((0, 0, 1))
    right = up.cross(n)
    if right.length < 1e-6:
        raise ValueError("face_frame requires a non-vertical surface normal")
    right.normalize()
    v = n.cross(right).normalized()
    M = Matrix((right, n, v)).transposed().to_4x4()
    M.translation = Vector(origin)
    return M


class FaceCanvas:
    """Small planar face canvas: (u=viewer right, v=up, w=outward)."""

    def __init__(self, name="face"):
        self.name = name
        self.b = L.MeshBuilder(name)

    def box(self, u, v, w, du, dv, dw, mat, **kw):
        """Box whose *back* sits on w; extends outward by dw."""
        self.b.box((u, w + dw / 2.0, v), (du, dw, dv), mat, **kw)

    def disc(self, u, v, w, r, depth, mat, seg=24, r_top=None, bevel=0.0, smooth=True):
        """Disc/puck with axis +Y, back on w, extending outward by depth."""
        self.b.cylinder((u, w + depth / 2.0, v), r, depth, mat, axis="Y", r_top=r_top,
                        segments=seg, smooth=smooth, bevel=bevel)

    def ring(self, u, v, w, r, minor, mat, seg=28, sides=6):
        pts = [(u + r * math.cos(2 * PI * i / seg), w, v + r * math.sin(2 * PI * i / seg)) for i in range(seg)]
        self.b.tube(pts, minor, mat, sides=sides, closed=True, smooth=True)

    def slot(self, u, v, w, du, dv, depth, mat, bevel=0.0):
        """Horizontal pill slot on the face (extruded along +Y)."""
        prof = capsule_pts(du, dv, points=5)
        self.b.extrude_profile(prof, depth, mat, plane="XZ", center=(u, w + depth / 2.0, v),
                               bevel=bevel, bevel_segs=2, uv_scale=1.0)

    def label(self, u, v, w, width, height, mat):
        # FaceCanvas local X points to viewer-right, but MeshBuilder.plane with
        # normal="+Y" maps U from local +X towards -X. Mirror the U range so the
        # artwork reads correctly from outside on both vehicle flanks.
        self.b.plane((u, w, v), width, height, mat, normal="+Y", uv_rect=(1.0, 0.0, 0.0, 1.0))

    def rounded_panel(self, u, v, w, du, dv, thickness, mat, bevel=0.006, seg=5, rotation=0.0):
        """Raised rounded-corner panel built as a rounded-rectangle extrusion."""
        prof = rrect(du, dv, min(du, dv) * 0.18, seg)
        self.b.extrude_profile(prof, thickness, mat, plane="XZ",
                               center=(u, w + thickness / 2.0, v),
                               rotation=(0, 0, 0), bevel=bevel, bevel_segs=2, uv_scale=1.3)

    def append_to(self, dst, origin, normal):
        dst.append(self.b, face_frame(origin, normal))


def add_loft(mb, rings, m, uv_scale=1.2, L=None, smooth=True, cap_bottom=True, cap_top=True):
    """Closed loft through CCW XY rings; caps are flat, walls smooth."""
    n = len(rings[0])
    verts = [(float(p[0]), float(p[1]), float(p[2])) for ring in rings for p in ring]
    faces, uvs, smooths = [], [], []
    for k in range(len(rings) - 1):
        a = k * n
        b = (k + 1) * n
        for i in range(n):
            j = (i + 1) % n
            f = [a + i, a + j, b + j, b + i]
            p = [Vector(verts[q]) for q in f]
            nrm = (p[1] - p[0]).cross(p[3] - p[0])
            if nrm.length < 1e-12:
                nrm = Vector((0, 0, 1))
            centers = sum(p, Vector()) / 4.0
            if nrm.dot(Vector((centers.x, centers.y, 0))) < 0 and k > 0 and k < len(rings) - 2:
                f.reverse()
                p.reverse()
                nrm = -nrm
            nrm.normalize()
            faces.append(f)
            uvs.append([(p[q].x * uv_scale + (p[q].y * uv_scale) * 0.35,
                         p[q].z * uv_scale + (p[q].y * uv_scale) * 0.73) for q in range(4)])
            smooths.append(smooth)
    if cap_bottom:
        faces.append(list(reversed(range(n))))
        uvs.append([(verts[q][0] * uv_scale, verts[q][1] * uv_scale) for q in reversed(range(n))])
        smooths.append(False)
    if cap_top:
        base = (len(rings) - 1) * n
        faces.append([base + i for i in range(n)])
        uvs.append([(verts[base + q][0] * uv_scale, verts[base + q][1] * uv_scale) for q in range(n)])
        smooths.append(False)
    mi = mb._mi(m)
    base = len(mb.verts)
    mb.verts.extend(verts)
    for f, uv, sm in zip(faces, uvs, smooths):
        mb.faces.append(tuple(base + i for i in f))
        mb.face_mats.append(mi)
        mb.uvs.append(uv)
        mb.smooths.append(sm)


def _add_poly_face(mb, pts2d, z, mat, normal_up=True, uv_scale=1.0, smooth=False):
    """Append a convex/fan polygon at height z with planar UVs."""
    if len(pts2d) < 3:
        return
    n = len(pts2d)
    # simple fan for convex loops; convex decomposition below is used for concave ones
    idx = list(range(n))
    verts = [(float(x), float(y), z) for x, y in pts2d]
    base = len(mb.verts)
    mb.verts.extend(verts)
    mi = mb._mi(mat)
    tris = _triangulate_single(list(reversed(pts2d)) if not normal_up else pts2d)
    for tri in tris:
        f = list(tri)
        if not normal_up:
            # triangulation below already follows polygon winding
            pass
        mb.faces.append(tuple(base + i for i in f))
        mb.face_mats.append(mi)
        mb.uvs.append([(verts[i][0] * uv_scale, verts[i][1] * uv_scale) for i in f])
        mb.smooths.append(smooth)


def _triangulate_single(points):
    """Triangulate a single polygon (convex or concave) -> list of triples."""
    if len(points) <= 3:
        return [tuple(range(len(points)))] if len(points) == 3 else []
    loops = [[Vector((x, y, 0.0)) for x, y in points]]
    tri = tessellate_polygon(loops)
    out = []
    for a, b, c in tri:
        pa, pb, pc = points[a], points[b], points[c]
        cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])
        out.append((a, b, c) if cross >= 0 else (a, c, b))
    return out


def deck_with_holes(mb, outer, holes, z0, z_top, bevel, mat, floor_z, mat_floor,
                    uv_scale=1.4, side_mat=None, bottom=True):
    """Extruded plate with actual pockets/cut-outs and a softly rounded top edge.

    outer: CCW outline; holes: list of CCW outlines (interior loops).
    The top is tessellated with holes (real openings); each hole has walls down
    to floor_z and a floor face (mat_floor). Outer walls extend from z0 to z_top.
    """
    side_mat = side_mat or mat
    n = len(outer)
    bevel = max(0.0, min(bevel, z_top - z0 - 0.001, 0.012))
    top_ring = offset_polygon([(0.0, 0.0)] * n, 0.0)  # placeholder length
    # two-step bevel: rounded-looking highlight and crisp silhouette
    rings = []
    if bevel > 0:
        steps = [(0.0, -bevel), (0.22, -0.42 * bevel), (0.62, -0.08 * bevel), (1.0, 0.0)]
        # (inset fraction, z offset); note: last ring = inset bevel at z_top
        steps = [(0.0, -bevel), (0.28, -0.36 * bevel), (0.66, -0.05 * bevel), (1.0, 0.0)]
        for frac, dz in steps:
            rings.append([(x, y, z_top + dz) for x, y in offset_polygon(outer, bevel * frac)])
        top_ring = [(x, y) for x, y, _ in rings[-1]]
    else:
        rings.append([(x, y, z_top) for x, y in outer])
        top_ring = list(outer)

    # outer side wall: bottom -> first bevel ring (or top)
    base_z = z0
    for i in range(n):
        j = (i + 1) % n
        a = (outer[i][0], outer[i][1], base_z)
        b = (outer[j][0], outer[j][1], base_z)
        c = rings[0][j]
        d = rings[0][i]
        # arclength-ish UV
        la = math.hypot(outer[j][0] - outer[i][0], outer[j][1] - outer[i][1])
        q = mb._mi(side_mat)
        k = len(mb.verts)
        mb.verts.extend([a, b, c, d])
        mb.faces.append((k, k + 1, k + 2, k + 3))
        mb.face_mats.append(q)
        mb.uvs.append([(0.0, base_z * uv_scale), (la * uv_scale, base_z * uv_scale),
                       (la * uv_scale, c[2] * uv_scale), (0.0, c[2] * uv_scale)])
        mb.smooths.append(True)
    for ra, rb in zip(rings[:-1], rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            k = len(mb.verts)
            mb.verts.extend([ra[i], ra[j], rb[j], rb[i]])
            mb.faces.append((k, k + 1, k + 2, k + 3))
            mb.face_mats.append(mb._mi(side_mat))
            mb.uvs.append([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
            mb.smooths.append(True)
    if bottom:
        # bottom cap (simple fan via tessellation)
        pts = [(x, y) for x, y in outer]
        base = len(mb.verts)
        mb.verts.extend([(x, y, z0) for x, y in pts])
        mi = mb._mi(side_mat)
        loops = [[Vector((x, y, 0.0)) for x, y in pts]]
        for tri in tessellate_polygon(loops):
            a, b, c = tri
            pa, pb, pc = pts[a], pts[b], pts[c]
            cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])
            f = (a, c, b) if cross >= 0 else (a, b, c)
            mb.faces.append(tuple(base + i for i in f))
            mb.face_mats.append(mi)
            mb.uvs.append([(pts[i][0] * uv_scale, pts[i][1] * uv_scale) for i in f])
            mb.smooths.append(False)

    # Top surface with holes: tessellate loops of 3D vectors at z_top
    loops3 = [[Vector((x, y, z_top)) for x, y in top_ring]]
    for h in holes:
        loops3.append([Vector((x, y, z_top)) for x, y in h])
    top_base = len(mb.verts)
    offsets = []
    allxy = []
    for loop in loops3:
        offsets.append(len(allxy))
        allxy.extend([(p.x, p.y) for p in loop])
    mb.verts.extend([(x, y, z_top) for x, y in allxy])
    mi_top = mb._mi(mat)
    for a, b, c in tessellate_polygon(loops3):
        pa, pb, pc = allxy[a], allxy[b], allxy[c]
        cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])
        f = (a, b, c) if cross >= 0 else (a, c, b)
        mb.faces.append(tuple(top_base + i for i in f))
        mb.face_mats.append(mi_top)
        mb.uvs.append([(allxy[i][0] * uv_scale, allxy[i][1] * uv_scale) for i in f])
        mb.smooths.append(False)

    # pockets / openings: inward walls + floor
    mi_floor = mb._mi(mat_floor)
    for h in holes:
        m = len(h)
        # perimeter lengths
        dists = [0.0]
        for i in range(m):
            a, b = h[i], h[(i + 1) % m]
            dists.append(dists[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        for i in range(m):
            j = (i + 1) % m
            a, b = h[i], h[j]
            k = len(mb.verts)
            mb.verts.extend([(a[0], a[1], z_top), (b[0], b[1], z_top),
                             (b[0], b[1], floor_z), (a[0], a[1], floor_z)])
            mb.faces.append((k, k + 1, k + 2, k + 3))
            mb.face_mats.append(mi_floor)  # wall material = dark pocket / laminate
            mb.uvs.append([(dists[i] * uv_scale, z_top * uv_scale), (dists[i + 1] * uv_scale, z_top * uv_scale),
                           (dists[i + 1] * uv_scale, floor_z * uv_scale), (dists[i] * uv_scale, floor_z * uv_scale)])
            mb.smooths.append(False)
        # floor
        base = len(mb.verts)
        mb.verts.extend([(x, y, floor_z) for x, y in h])
        floor_mi = mb._mi(mat_floor)
        for tri in _triangulate_single(h):
            mb.faces.append(tuple(base + i for i in tri))
            mb.face_mats.append(floor_mi)
            mb.uvs.append([(h[i][0] * uv_scale, h[i][1] * uv_scale) for i in tri])
            mb.smooths.append(False)


def extrude_xy(mb, pts, z0, z1, mat, bevel=0.0, bevel_segs=2, uv_scale=1.3, center=(0.0, 0.0)):
    if _is_concave(pts):
        # Blender's n-gon triangulation is not reliable for thin, concave comb
        # outlines. Tessellate the cap explicitly and build the side walls by
        # hand, then use the same rounded top-edge treatment as the decks.
        moved = [(x + center[0], y + center[1]) for x, y in pts]
        deck_with_holes(mb, moved, [], z0, z1, bevel, mat, z0, mat, uv_scale=uv_scale,
                        side_mat=mat, bottom=True)
        return
    mb.extrude_profile(pts, z1 - z0, mat, plane="XY", center=(center[0], center[1], (z0 + z1) / 2.0),
                       bevel=bevel, bevel_segs=bevel_segs, uv_scale=uv_scale)


def _is_concave(pts):
    """Return True when a simple polygon has at least one reflex vertex."""
    n = len(pts)
    sign = 0
    for i in range(n):
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % n]
        cx, cy = pts[(i + 2) % n]
        cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx)
        if abs(cross) < 1e-10:
            continue
        s = 1 if cross > 0 else -1
        if sign == 0:
            sign = s
        elif s != sign:
            return True
    return False


def extrude_xz(mb, pts, y0, y1, mat, bevel=0.0, bevel_segs=2, uv_scale=1.3):
    mb.extrude_profile(pts, y1 - y0, mat, plane="XZ", center=(0.0, (y0 + y1) / 2.0, 0.0),
                       bevel=bevel, bevel_segs=bevel_segs, uv_scale=uv_scale)


def torus_y(mb, cx, cy, cz, radius, tube_r, mat, major=40, minor=8):
    """Torus whose axis is Y (lies in XZ plane)."""
    pts = [(cx + radius * math.cos(2 * PI * i / major), cy, cz + radius * math.sin(2 * PI * i / major))
           for i in range(major)]
    mb.tube(pts, tube_r, mat, sides=minor, closed=True, smooth=True)


def torus_z(mb, cx, cy, cz, radius, tube_r, mat, major=40, minor=8):
    pts = [(cx + radius * math.cos(2 * PI * i / major), cy + radius * math.sin(2 * PI * i / major), cz)
           for i in range(major)]
    mb.tube(pts, tube_r, mat, sides=minor, closed=True, smooth=True)


def hex_bolt(mb, x, y, z, r=0.007, h=0.004, mat="AGVAluminum", axis="Z"):
    """Hex head + small circular washer, base at z (or x/y on side axes)."""
    if axis == "Z":
        mb.cylinder((x, y, z + h * 0.5), r * 1.55, h * 0.35, mat, axis="Z", segments=16, smooth=True)
        mb.cylinder((x, y, z + h * 0.72), r, h * 0.72, mat, axis="Z", segments=6, smooth=False)
    elif axis == "Y":
        mb.cylinder((x, y + h * 0.5, z), r * 1.55, h * 0.35, mat, axis="Y", segments=16, smooth=True)
        mb.cylinder((x, y + h * 0.72, z), r, h * 0.72, mat, axis="Y", segments=6, smooth=False)
    else:
        mb.cylinder((x + h * 0.5, y, z), r * 1.55, h * 0.35, mat, axis="X", segments=16, smooth=True)
        mb.cylinder((x + h * 0.72, y, z), r, h * 0.72, mat, axis="X", segments=6, smooth=False)


def screw_z(mb, x, y, z, r=0.006, h=0.003, mat="AGVAluminum", axis="Z"):
    """Low-profile round recessed screw (torus/cylinder stack)."""
    if axis == "Z":
        mb.cylinder((x, y, z + h * 0.35), r * 1.55, h * 0.7, mat, axis="Z", segments=14, smooth=True)
        mb.cylinder((x, y, z + h * 0.86), r * 0.72, h * 0.28, "AGVGraphite", axis="Z", segments=10, smooth=False)
    elif axis == "Y":
        mb.cylinder((x, y + h * 0.35, z), r * 1.55, h * 0.7, mat, axis="Y", segments=14, smooth=True)
        mb.cylinder((x, y + h * 0.86, z), r * 0.72, h * 0.28, "AGVGraphite", axis="Y", segments=10, smooth=False)
    else:
        mb.cylinder((x + h * 0.35, y, z), r * 1.55, h * 0.7, mat, axis="X", segments=14, smooth=True)
        mb.cylinder((x + h * 0.86, y, z), r * 0.72, h * 0.28, "AGVGraphite", axis="X", segments=10, smooth=False)


def sweep_ribbon(mb, pts, width, thickness, mat, axis="Z"):
    """Solid ribbon along a 2D path, extruded vertically by thickness.
    pts: centreline (x,y); width is perpendicular in XY."""
    n = len(pts)
    left, right = [], []
    for i, (x, y) in enumerate(pts):
        a = Vector(pts[max(0, i - 1)])
        b = Vector(pts[min(n - 1, i + 1)])
        t = (b - a)
        if t.length < 1e-9:
            t = Vector((1, 0))
        t.normalize()
        nrm = Vector((-t.y, t.x))
        left.append((x + nrm.x * width / 2, y + nrm.y * width / 2))
        right.append((x - nrm.x * width / 2, y - nrm.y * width / 2))
    poly = left + list(reversed(right))
    extrude_xy(mb, poly, 0.0, thickness, mat, bevel=0.0, uv_scale=1.0)
    # shift the freshly extruded vertices to path z if needed is caller's job (use separate builder)


def sample_arc(cx, cy, r, a0, a1, n=10):
    return [(cx + r * math.cos(a0 + (a1 - a0) * i / n), cy + r * math.sin(a0 + (a1 - a0) * i / n))
            for i in range(n + 1)]


def curved_band(mb, hw_fn, x0, x1, z0, z1, mat, side=1, offset=0.0012, nu=16, nv=5):
    """Decal strip that follows the vertical curvature of a vehicle flank.

    hw_fn(z) returns the shell half-width at height z for the flat side region.
    The strip is offset outward by `offset` so it never z-fights and never
    floats: the far edge follows the shell rather than cutting a chord.
    UV: u runs along the vehicle length (readable from outside), v runs up.
    """
    grid = []
    for j in range(nv + 1):
        v = j / nv
        z = z0 + (z1 - z0) * v
        y = (hw_fn(z) + offset) * side
        row = []
        for i in range(nu + 1):
            t = i / nu
            x = x0 + (x1 - x0) * t
            row.append((x, y, z))
        grid.append(row)
    base = len(mb.verts)
    verts = [p for row in grid for p in row]
    mb.verts.extend(verts)
    mi = mb._mi(mat)
    for j in range(nv):
        for i in range(nu):
            u0 = i / nu
            u1 = (i + 1) / nu
            v0 = j / nv
            v1 = (j + 1) / nv
            a = base + j * (nu + 1) + i
            b = a + 1
            c = a + (nu + 1) + 1
            d = a + (nu + 1)
            # Winding must face outward (+Y on the right flank, -Y on the left);
            # U is reversed on the right flank because a viewer outside +Y sees
            # +X on their left. This keeps the artwork readable on both sides.
            if side > 0:
                f = (a, d, c, b)
                uv = [(1 - u0, v0), (1 - u0, v1), (1 - u1, v1), (1 - u1, v0)]
            else:
                f = (a, b, c, d)
                uv = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            mb.faces.append(f)
            mb.face_mats.append(mi)
            mb.uvs.append(uv)
            mb.smooths.append(True)
