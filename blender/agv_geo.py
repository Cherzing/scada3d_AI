"""Geometry toolkit for the fourth-pass AGV rebuild (Blender 5.x).

Design rules for this pass
--------------------------
* Bodies are built as *closed lofted shells* driven by the real DWG plan
  outline and then **really cut** with exact booleans (wheel arches, comb
  slots, hatches).  No painted-on fake cut-outs.
* Every moulded edge gets a small chamfer so the silhouette reads as pressed
  sheet metal / moulded industrial plastic instead of a box.
* Shading is angle based (``shade_auto_smooth``): flat panels stay flat, fillets
  read round.
* Units are metres, Blender Z-up, +X forward, origin at ground centre.

The main type is :class:`Solid` — a bmesh plus a per-face material-name tag.
It converts either to a Blender object (for boolean work and export) or into
the project's :class:`build_lib.MeshBuilder` (for the shared Body / Beacon
meshes), computing box-projected UVs on the way.
"""
from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

PI = math.pi


# ---------------------------------------------------------------------------
# Solid: bmesh + per-face material names, with exact-boolean support
# ---------------------------------------------------------------------------
class Solid:
    def __init__(self, name="solid"):
        self.name = name
        self.bm = bmesh.new()
        self.mat_layer = self.bm.faces.layers.int.new("mat")
        self._names: list[str] = []

    # -- materials ---------------------------------------------------------
    def mi(self, mat: str) -> int:
        if mat not in self._names:
            self._names.append(mat)
        return self._names.index(mat)

    # -- tagging -----------------------------------------------------------
    def tag(self, mat, faces=None):
        idx = self.mi(mat)
        for f in (self.bm.faces if faces is None else faces):
            f[self.mat_layer] = idx

    def tag_from(self, face_start: int, mat: str):
        """Tag every face created since ``face_start`` (use len(bm.faces) before)."""
        idx = self.mi(mat)
        self.bm.faces.ensure_lookup_table()
        for f in self.bm.faces[face_start:]:
            f[self.mat_layer] = idx

    def faces_since(self, n: int):
        self.bm.faces.ensure_lookup_table()
        return list(self.bm.faces[n:])

    def __len__(self):
        return len(self.bm.faces)

    # -- boolean -----------------------------------------------------------
    def cut(self, other: "Solid") -> "Solid":
        """self -= other, with an exact boolean that keeps material tags."""
        me_host = self._to_mesh()
        me_cut = other._to_mesh()
        ob_cut = bpy.data.objects.new("_cutter", me_cut)
        bpy.context.scene.collection.objects.link(ob_cut)
        ob_host = bpy.data.objects.new("_host", me_host)
        bpy.context.scene.collection.objects.link(ob_host)
        mod = ob_host.modifiers.new("bool", "BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = ob_cut
        mod.solver = "EXACT"
        bpy.context.view_layer.objects.active = ob_host
        bpy.ops.object.modifier_apply(modifier=mod.name)
        res = Solid(self.name)
        res.bm.free()
        res.bm = bmesh.new()
        res.bm.from_mesh(ob_host.data)
        res.mat_layer = res.bm.faces.layers.int.new("mat")
        # the applied mesh keeps the host slot order, so the polygon material
        # indices index straight into this Solid's own name table
        res._names = list(self._names)
        ob_host.data.update()
        for f, poly in zip(res.bm.faces, ob_host.data.polygons):
            i = poly.material_index
            f[res.mat_layer] = i if i < len(res._names) else 0
        bpy.data.objects.remove(ob_host, do_unlink=True)
        bpy.data.objects.remove(ob_cut, do_unlink=True)
        bpy.data.meshes.remove(me_host)
        bpy.data.meshes.remove(me_cut)
        return res

    def _to_mesh(self):
        """bmesh -> Blender mesh with one material slot per tagged name.

        A *copy* is converted because Blender material indices live on the
        mesh polygons: the face tag layer has to be mapped onto the copy.
        """
        work = self.bm.copy()
        me = bpy.data.meshes.new(self.name + "_m")
        work.to_mesh(me)
        work.free()
        for n in self._names:
            me.materials.append(bpy.data.materials.get(n) or _fallback_mat())
        self.bm.faces.ensure_lookup_table()
        me.polygons.foreach_set("material_index",
                                [f[self.mat_layer] for f in self.bm.faces])
        me.update()
        return me

    def to_object(self, name=None):
        me = self._to_mesh()
        ob = bpy.data.objects.new(name or self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        return ob

    # -- joining -----------------------------------------------------------
    def join(self, other: "Solid") -> "Solid":
        """Append ``other``'s geometry, remapping its material names."""
        remap = [self.mi(n) for n in other._names]
        base = len(self.bm.verts)
        self.bm.verts.ensure_lookup_table()
        other.bm.verts.index_update()
        other.bm.verts.ensure_lookup_table()
        for v in other.bm.verts:
            self.bm.verts.new(v.co.copy())
        self.bm.verts.ensure_lookup_table()
        other.bm.faces.ensure_lookup_table()
        for f in other.bm.faces:
            try:
                nf = self.bm.faces.new([self.bm.verts[base + v.index] for v in f.verts])
                nf.smooth = f.smooth
                nf[self.mat_layer] = remap[f[other.mat_layer]]
            except ValueError:
                pass
        self.bm.normal_update()
        return self

    # -- shading -----------------------------------------------------------
    def auto_smooth(self, angle_deg=32.0):
        ob = self.to_object("_smooth")
        bpy.context.view_layer.objects.active = ob
        ob.select_set(True)
        try:
            bpy.ops.object.shade_auto_smooth(angle=math.radians(angle_deg))
        except Exception:
            try:
                bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle_deg))
            except Exception:
                bpy.ops.object.shade_smooth()
        return ob

    # -- bridge to the shared MeshBuilder ---------------------------------
    def to_builder(self, mb, matrix=None, uv_scale=None):
        """Merge this Solid into ``build_lib.MeshBuilder`` with box-projected UVs."""
        import build_lib as L

        self.bm.verts.index_update()
        self.bm.faces.ensure_lookup_table()
        M = matrix
        verts = [tuple(M @ v.co) if M is not None else tuple(v.co) for v in self.bm.verts]
        names = self._names
        for f in self.bm.faces:
            name = names[f[self.mat_layer]] if f[self.mat_layer] < len(names) else names[0]
            mi = mb._mi(name)
            idx = [v.index for v in f.verts]
            mb.faces.append(tuple(len(mb.verts) + i for i in idx))
            mb.face_mats.append(mi)
            n = f.normal
            sc = (L.UV_SCALE.get(name, 1.0) if uv_scale is None else uv_scale)
            mb.uvs.append([L._box_uv(verts[i], n, sc) for i in idx])
            mb.smooths.append(bool(f.smooth))
        mb.verts.extend(verts)

    def decal(self, mb, origin, normal, width, height, mat, mirrored=None,
              off=0.0012):
        """Add one UV-mapped quad onto ``mb`` (printed artwork, not box UV).

        ``mirrored`` flips the U axis. A viewer outside a face looks along -n,
        so the U axis has to flip on faces where the frame direction disagrees
        with that view; ``None`` picks the correct value automatically.
        """
        u, n, v = _frame(normal)
        c = Vector(origin) + n * off
        half_u, half_v = width / 2, height / 2
        if mirrored is None:
            mirrored = (n.x < -1e-6) or (n.y > 1e-6)
        if mirrored:
            corners = [c + u * half_u - v * half_v, c - u * half_u - v * half_v,
                       c - u * half_u + v * half_v, c + u * half_u + v * half_v]
        else:
            corners = [c - u * half_u - v * half_v, c + u * half_u - v * half_v,
                       c + u * half_u + v * half_v, c - u * half_u + v * half_v]
        uv = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
        base = len(mb.verts)
        mb.verts.extend(tuple(p) for p in corners)
        mb.faces.append(tuple(base + i for i in range(4)))
        mb.face_mats.append(mb._mi(mat))
        mb.uvs.append(uv)
        mb.smooths.append(False)
        return corners

    def decal_rect(self, mb, origin, normal, width, height, mat, uv_rect,
                   mirrored=None, off=0.0012):
        """Decal quad sampling a sub-rectangle of a packed atlas texture."""
        u, n, v = _frame(normal)
        c = Vector(origin) + n * off
        half_u, half_v = width / 2, height / 2
        if mirrored is None:
            mirrored = (n.x < -1e-6) or (n.y > 1e-6)
        if mirrored:
            corners = [c + u * half_u - v * half_v, c - u * half_u - v * half_v,
                       c - u * half_u + v * half_v, c + u * half_u + v * half_v]
        else:
            corners = [c - u * half_u - v * half_v, c + u * half_u - v * half_v,
                       c + u * half_u + v * half_v, c - u * half_u + v * half_v]
        u0, v0, u1, v1 = uv_rect
        uv = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        base = len(mb.verts)
        mb.verts.extend(tuple(p) for p in corners)
        mb.faces.append(tuple(base + i for i in range(4)))
        mb.face_mats.append(mb._mi(mat))
        mb.uvs.append(uv)
        mb.smooths.append(False)

    # -- reporting ---------------------------------------------------------
    def tri_count(self):
        return sum(len(f.verts) - 2 for f in self.bm.faces)

    def bbox(self):
        vs = [v.co for v in self.bm.verts]
        if not vs:
            return None
        mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
        mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
        return mn, mx


_FALLBACK = None


def _fallback_mat():
    global _FALLBACK
    if _FALLBACK is None or _FALLBACK.name not in bpy.data.materials:
        _FALLBACK = bpy.data.materials.new("_agv_fallback")
    return _FALLBACK


def hex_bolt(s: Solid, x, y, z, r=0.007, h=0.004, mat="AGVAluminum", axis="Z"):
    """Hex head + washer, base sitting on z (or x / y on side axes)."""
    if axis == "Z":
        cylinder(s, (x, y, z + h * 0.5), r * 1.55, h * 0.35, mat, axis="Z", segs=18)
        cylinder(s, (x, y, z + h * 0.72), r, h * 0.72, mat, axis="Z", segs=6, caps=True)
    elif axis == "Y":
        cylinder(s, (x, y + h * 0.5, z), r * 1.55, h * 0.35, mat, axis="Y", segs=18)
        cylinder(s, (x, y + h * 0.72, z), r, h * 0.72, mat, axis="Y", segs=6)
    else:
        cylinder(s, (x + h * 0.5, y, z), r * 1.55, h * 0.35, mat, axis="X", segs=18)
        cylinder(s, (x + h * 0.72, y, z), r, h * 0.72, mat, axis="X", segs=6)


def screw_z(s: Solid, x, y, z, r=0.006, h=0.003, mat="AGVAluminum", axis="Z"):
    """Low-profile recessed screw (washer + dark socket)."""
    if axis == "Z":
        cylinder(s, (x, y, z + h * 0.35), r * 1.55, h * 0.7, mat, axis="Z", segs=16)
        cylinder(s, (x, y, z + h * 0.86), r * 0.72, h * 0.28, "AGVGraphite", axis="Z", segs=10)
    elif axis == "Y":
        cylinder(s, (x, y + h * 0.35, z), r * 1.55, h * 0.7, mat, axis="Y", segs=16)
        cylinder(s, (x, y + h * 0.86, z), r * 0.72, h * 0.28, "AGVGraphite", axis="Y", segs=10)
    else:
        cylinder(s, (x + h * 0.35, y, z), r * 1.55, h * 0.7, mat, axis="X", segs=16)
        cylinder(s, (x + h * 0.86, y, z), r * 0.72, h * 0.28, "AGVGraphite", axis="X", segs=10)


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


def _frame(normal, tangent=None):
    """Orthonormal (u, n, v) for a face: u = viewer-right, v = up.

    ``u`` is derived from the world up vector so that panels, labels and vents
    sit upright on every face, whichever way the normal points.
    """
    n = Vector(normal).normalized()
    up = Vector((0, 0, 1))
    u = up.cross(n)
    if u.length < 1e-6:
        u = Vector(tangent) if tangent is not None else Vector((1, 0, 0))
        u = u - n * u.dot(n)
    u.normalize()
    v = u.cross(n).normalized()
    if v.z < 0:
        v = -v
        u = -u
    return u, n, v


def inset_quad(s: Solid, center, normal, du, dv, mat, inset=0.0004):
    """Flat quad sunk just below a face: reads as a recessed slot / vent line."""
    u, n, v = _frame(normal)
    c = Vector(center) - n * inset
    pts = [c + u * (-du / 2) + v * (-dv / 2), c + u * (du / 2) + v * (-dv / 2),
           c + u * (du / 2) + v * (dv / 2), c + u * (-du / 2) + v * (dv / 2)]
    tmp = bmesh.new()
    vs = [tmp.verts.new(p) for p in pts]
    tmp.faces.ensure_lookup_table()
    try:
        tmp.faces.new(vs).smooth = False
    except ValueError:
        pass
    tmp.faces.ensure_lookup_table()
    if len(tmp.faces) and tmp.faces[0].normal.dot(n) < 0:
        bmesh.ops.reverse_faces(tmp, faces=list(tmp.faces))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def panel(s: Solid, center, normal, du, dv, thickness, mat, bevel=0.006, seg=6,
          inset=0.0, tangent=None):
    """Raised rounded-rectangle panel lying on a face, extruded outward."""
    u, n, v = _frame(normal, tangent)
    prof = roundrect(du, dv, min(du, dv) * 0.18, seg)
    tmp = bmesh.new()
    c = Vector(center) + n * inset
    lo = [tmp.verts.new(c + u * x + v * y) for x, y in prof]
    hi = [tmp.verts.new(c + n * thickness + u * x + v * y) for x, y in prof]
    tmp.verts.ensure_lookup_table()
    m = len(prof)
    for i in range(m):
        j = (i + 1) % m
        try:
            tmp.faces.new((lo[i], lo[j], hi[j], hi[i])).smooth = True
        except ValueError:
            pass
    try:
        tmp.faces.new(list(reversed(lo))).smooth = False
    except ValueError:
        pass
    try:
        tmp.faces.new(hi).smooth = False
    except ValueError:
        pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, offset_type="OFFSET",
                        segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def disc(s: Solid, center, normal, r, depth, mat, seg=24, r_top=None, bevel=0.0,
         inset=0.0):
    """Puck/counterbore sitting on a face, axis along the face normal."""
    u, n, v = _frame(normal)
    tmp = bmesh.new()
    bmesh.ops.create_cone(tmp, cap_ends=True, cap_tris=False, segments=seg,
                          radius1=r, radius2=r if r_top is None else r_top, depth=depth)
    if bevel > 1e-6:
        rim = [e for e in tmp.edges
               if len(e.link_faces) == 2 and all(abs(f.normal.z) > 0.6 for f in e.link_faces)]
        if rim:
            bmesh.ops.bevel(tmp, geom=rim, offset=bevel, offset_type="OFFSET",
                            segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    # cone is built along +Z, centred: rotate so local +Z maps onto the face
    # normal, then offset along the normal by half the depth
    R = Matrix((u, v, n)).transposed().to_4x4()
    bmesh.ops.transform(tmp, matrix=R, verts=list(tmp.verts))
    bmesh.ops.translate(tmp, vec=Vector(center) + n * (inset + depth / 2),
                        verts=list(tmp.verts))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def slot(s: Solid, center, normal, du, dv, depth, mat, bevel=0.0, inset=0.0):
    """Horizontal pill slot on a face, extruded outward."""
    u, n, v = _frame(normal)
    prof = _capsule(du, dv, 0.0, 0.0)
    c = Vector(center) + n * inset
    tmp = bmesh.new()
    lo = [tmp.verts.new(c + u * x + v * y) for x, y in prof]
    hi = [tmp.verts.new(c + n * depth + u * x + v * y) for x, y in prof]
    tmp.verts.ensure_lookup_table()
    m = len(prof)
    for i in range(m):
        j = (i + 1) % m
        try:
            tmp.faces.new((lo[i], lo[j], hi[j], hi[i])).smooth = True
        except ValueError:
            pass
    try:
        tmp.faces.new(list(reversed(lo))).smooth = False
    except ValueError:
        pass
    try:
        tmp.faces.new(hi).smooth = False
    except ValueError:
        pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, offset_type="OFFSET",
                        segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def _extrude_canvas(s: Solid, pts, w0, w1, mat, bevel=0.0):
    tmp = bmesh.new()
    n = len(pts)
    lo = [tmp.verts.new((x, w0, y)) for x, y in pts]
    hi = [tmp.verts.new((x, w1, y)) for x, y in pts]
    tmp.verts.ensure_lookup_table()
    for i in range(n):
        j = (i + 1) % n
        try:
            tmp.faces.new((lo[i], lo[j], hi[j], hi[i])).smooth = True
        except ValueError:
            pass
    try:
        tmp.faces.new(list(reversed(lo))).smooth = False
    except ValueError:
        pass
    try:
        tmp.faces.new(hi).smooth = False
    except ValueError:
        pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, offset_type="OFFSET",
                        segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def _box_canvas(s: Solid, center, size, mat, bevel=0.0, segs=2):
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    for v in tmp.verts:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=min(bevel, min(size) * 0.45),
                        offset_type="OFFSET", segments=segs, profile=0.5,
                        affect="EDGES", clamp_overlap=True)
    bmesh.ops.translate(tmp, vec=Vector(center), verts=list(tmp.verts))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def _cyl_canvas(s: Solid, center, r, depth, mat, seg=24, r_top=None, bevel=0.0):
    tmp = bmesh.new()
    bmesh.ops.create_cone(tmp, cap_ends=True, cap_tris=False, segments=seg,
                          radius1=r, radius2=r if r_top is None else r_top, depth=depth)
    if bevel > 1e-6:
        rim = [e for e in tmp.edges
               if len(e.link_faces) == 2 and all(abs(f.normal.z) > 0.6 for f in e.link_faces)]
        if rim:
            bmesh.ops.bevel(tmp, geom=rim, offset=bevel, offset_type="OFFSET",
                            segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
    bmesh.ops.transform(tmp, matrix=Matrix.Rotation(PI / 2, 4, "X"), verts=list(tmp.verts))
    bmesh.ops.translate(tmp, vec=Vector(center), verts=list(tmp.verts))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def _capsule(du, dv, cu=0.0, cv=0.0, n=7):
    r = dv / 2
    h = max(0.0, du / 2 - r)
    pts = []
    for i in range(n + 1):
        a = -PI / 2 + PI * i / n
        pts.append((cu + h + r * math.cos(a), cv + r * math.sin(a)))
    for i in range(n + 1):
        a = PI / 2 + PI * i / n
        pts.append((cu - h + r * math.cos(a), cv + r * math.sin(a)))
    return pts


# ---------------------------------------------------------------------------
# primitive builders (all operate on a Solid)
# ---------------------------------------------------------------------------
def _transform(tmp: bmesh.types.BMesh, center, rotation=None):
    if rotation is not None:
        R = rotation.to_matrix().to_4x4() if hasattr(rotation, "to_matrix") else \
            Euler(rotation, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(tmp, matrix=R, verts=list(tmp.verts))
    bmesh.ops.translate(tmp, vec=Vector(center), verts=list(tmp.verts))


def box(s: Solid, center, size, mat, bevel=0.0, segs=2, rotation=None):
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    for v in tmp.verts:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=min(bevel, min(size) * 0.45),
                        offset_type="OFFSET", segments=segs, profile=0.5,
                        affect="EDGES", clamp_overlap=True)
    _transform(tmp, center, rotation)
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def cylinder(s: Solid, center, radius, depth, mat, axis="Z", r_top=None, segs=32,
             bevel=0.0, bevel_segs=2, rotation=None, caps=True, arc=None):
    """Cylinder along an axis; ``arc`` = (a0, a1) in radians makes a partial shell."""
    tmp = bmesh.new()
    bmesh.ops.create_cone(tmp, cap_ends=caps, cap_tris=False, segments=segs,
                          radius1=radius, radius2=radius if r_top is None else r_top,
                          depth=depth)
    if bevel > 1e-6:
        rim = [e for e in tmp.edges
               if len(e.link_faces) == 2 and all(abs(f.normal.z) > 0.6 for f in e.link_faces)]
        if rim:
            bmesh.ops.bevel(tmp, geom=rim, offset=bevel, offset_type="OFFSET",
                            segments=bevel_segs, profile=0.5, affect="EDGES",
                            clamp_overlap=True)
    R = Matrix.Identity(4)
    if axis == "Y":
        R = Matrix.Rotation(PI / 2, 4, "X")
    elif axis == "X":
        R = Matrix.Rotation(-PI / 2, 4, "Y")
    bmesh.ops.transform(tmp, matrix=R, verts=list(tmp.verts))
    _transform(tmp, center, rotation)
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def loft(s: Solid, rings, mat, cap_bottom=True, cap_top=True, smooth=True):
    tmp = bmesh.new()
    n = len(rings[0])
    for ring in rings:
        for p in ring:
            tmp.verts.new(Vector(p))
    tmp.verts.ensure_lookup_table()
    for k in range(len(rings) - 1):
        a, b = k * n, (k + 1) * n
        for i in range(n):
            j = (i + 1) % n
            try:
                f = tmp.faces.new((tmp.verts[a + i], tmp.verts[a + j],
                                   tmp.verts[b + j], tmp.verts[b + i]))
                f.smooth = smooth
            except ValueError:
                pass
    if cap_bottom:
        try:
            tmp.faces.new([tmp.verts[i] for i in reversed(range(n))]).smooth = False
        except ValueError:
            pass
    if cap_top:
        b = (len(rings) - 1) * n
        try:
            tmp.faces.new([tmp.verts[b + i] for i in range(n)]).smooth = False
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    # recalc_face_normals picks an arbitrary side for a closed shell, so force
    # the winding that yields a positive enclosed volume (outward normals)
    tmp.faces.ensure_lookup_table()
    if tmp.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(tmp, faces=list(tmp.faces))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def extrude_xy(s: Solid, pts, z0, z1, mat, bevel=0.0, bevel_segs=2, smooth_side=True):
    """Extrude a CCW XY outline between z0 and z1."""
    tmp = bmesh.new()
    n = len(pts)
    lo = [tmp.verts.new((x, y, z0)) for x, y in pts]
    hi = [tmp.verts.new((x, y, z1)) for x, y in pts]
    tmp.verts.ensure_lookup_table()
    for i in range(n):
        j = (i + 1) % n
        try:
            f = tmp.faces.new((lo[i], lo[j], hi[j], hi[i]))
            f.smooth = smooth_side
        except ValueError:
            pass
    caps = []
    try:
        caps.append(tmp.faces.new(list(reversed(lo))))
    except ValueError:
        pass
    try:
        caps.append(tmp.faces.new(hi))
    except ValueError:
        pass
    for f in caps:
        f.smooth = False
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    tmp.faces.ensure_lookup_table()
    if tmp.calc_volume(signed=True) < 0:
        bmesh.ops.reverse_faces(tmp, faces=list(tmp.faces))
    if bevel > 1e-6:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=bevel, offset_type="OFFSET",
                        segments=bevel_segs, profile=0.5, affect="EDGES",
                        clamp_overlap=True)
    # Blender's own triangulation of a concave n-gon is unreliable (it can
    # produce overlapping triangles, which show up as missing patches on
    # renders). Ear-clip them explicitly *after* the bevel so the internal
    # diagonals are never beveled.
    tmp.faces.ensure_lookup_table()
    big = [f for f in tmp.faces if len(f.verts) > 4]
    if big:
        bmesh.ops.triangulate(tmp, faces=big, quad_method="BEAUTY",
                              ngon_method="EAR_CLIP")
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def tube(s: Solid, pts, radius, mat, sides=8, closed=False, caps=True, smooth=True,
         samples=0):
    if samples:
        pts = catmull(pts, samples, closed)
    tmp = bmesh.new()
    pts = [Vector(p) for p in pts]
    n = len(pts)
    if closed and n < 3:
        return
    if n < 2:
        return
    rings = []
    for i, p in enumerate(pts):
        if closed:
            t = pts[(i + 1) % n] - pts[(i - 1) % n]
        else:
            t = pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]
        if t.length < 1e-9:
            t = Vector((1, 0, 0))
        t.normalize()
        ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
        n1 = t.cross(ref).normalized()
        n2 = t.cross(n1).normalized()
        rings.append([p + radius * (math.cos(2 * PI * k / sides) * n1 +
                                    math.sin(2 * PI * k / sides) * n2)
                      for k in range(sides)])
    for ring in rings:
        for v in ring:
            tmp.verts.new(v)
    tmp.verts.ensure_lookup_table()
    seg_count = len(rings) if closed else len(rings) - 1
    for i in range(seg_count):
        nxt = (i + 1) % len(rings)
        for k in range(sides):
            a = i * sides + k
            b = i * sides + (k + 1) % sides
            c = nxt * sides + (k + 1) % sides
            d = nxt * sides + k
            try:
                tmp.faces.new((tmp.verts[a], tmp.verts[b], tmp.verts[c],
                               tmp.verts[d])).smooth = smooth
            except ValueError:
                pass
    if caps and not closed:
        for idx, rev in ((0, True), (len(rings) - 1, False)):
            vs = [idx * sides + k for k in range(sides)]
            try:
                tmp.faces.new([tmp.verts[v] for v in (reversed(vs) if rev else vs)]).smooth = False
            except ValueError:
                pass
    # a closed sweep has no boundary, so let Blender settle the winding
    if closed:
        bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    n0 = len(s.bm.faces)
    _merge(s.bm, tmp)
    tmp.free()
    s.tag_from(n0, mat)


def catmull(points, samples=6, closed=False):
    pts = [Vector(p) for p in points]
    if len(pts) < 3:
        return pts
    out = []
    n = len(pts)
    count = n if closed else n - 1
    for i in range(count):
        p0 = pts[(i - 1) % n] if closed else pts[max(i - 1, 0)]
        p1 = pts[i % n]
        p2 = pts[(i + 1) % n]
        p3 = pts[(i + 2) % n] if closed else pts[min(i + 2, n - 1)]
        for sc in range(samples):
            t = sc / samples
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t +
                              (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
                              (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    if not closed:
        out.append(pts[-1])
    return out


def _merge(dst: bmesh.types.BMesh, src: bmesh.types.BMesh):
    base = len(dst.verts)
    src.verts.index_update()
    for v in src.verts:
        dst.verts.new(v.co.copy())
    dst.verts.ensure_lookup_table()
    src.faces.ensure_lookup_table()
    for f in src.faces:
        try:
            nf = dst.faces.new([dst.verts[base + v.index] for v in f.verts])
            nf.smooth = f.smooth
        except ValueError:
            pass
    dst.normal_update()


# ---------------------------------------------------------------------------
# profile helpers
# ---------------------------------------------------------------------------
def roundrect(w, h, r, seg=7, cx=0.0, cy=0.0):
    """CCW rounded rectangle, w x h, corner radius r."""
    r = max(0.0, min(r, min(w, h) / 2 - 1e-5))
    if r <= 1e-6:
        return [(cx - w / 2, cy - h / 2), (cx + w / 2, cy - h / 2),
                (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2)]
    pts = []
    for x, y, a0 in ((w / 2 - r, h / 2 - r, 0.0), (-w / 2 + r, h / 2 - r, PI / 2),
                     (-w / 2 + r, -h / 2 + r, PI), (w / 2 - r, -h / 2 + r, 3 * PI / 2)):
        for i in range(seg + 1):
            a = a0 + (PI / 2) * i / seg
            pts.append((cx + x + r * math.cos(a), cy + y + r * math.sin(a)))
    return pts


def squircle(w, h, corner_x, corner_y=None, seg=8, cx=0.0, cy=0.0):
    """CCW flat-sided outline: straight mid-sections with an elliptical corner
    of half-axes ``corner_x`` / ``corner_y`` (one radius if unspecified).

    Traversal starts on the right flank at -by and runs counter-clockwise:
    right edge -> top-right corner -> top edge -> top-left corner -> left edge
    -> bottom-left corner -> bottom edge -> bottom-right corner.
    """
    cy_ = corner_x if corner_y is None else corner_y
    hx, hy = w / 2.0, h / 2.0
    cxr = max(1e-5, min(corner_x, hx - 1e-5))
    cyr = max(1e-5, min(cy_, hy - 1e-5))
    bx, by = hx - cxr, hy - cyr
    pts = []

    def corner(ccx, ccy, a0, a1, n=seg):
        for i in range(n + 1):
            a = a0 + (a1 - a0) * i / n
            pts.append((ccx + cxr * math.cos(a), ccy + cyr * math.sin(a)))

    pts.append((hx, -by))
    pts.append((hx, by))
    corner(bx, by, 0.0, PI / 2)                 # -> (bx, hy)
    pts.append((-bx, hy))
    corner(-bx, by, PI / 2, PI)                 # -> (-hx, by)
    pts.append((-hx, -by))
    corner(-bx, -by, PI, 1.5 * PI)              # -> (-bx, -hy)
    pts.append((bx, -hy))
    corner(bx, -by, 1.5 * PI, 2 * PI)           # -> (hx, -by)
    clean = []
    for p in pts:
        if not clean or abs(p[0] - clean[-1][0]) + abs(p[1] - clean[-1][1]) > 1e-7:
            clean.append(p)
    if abs(clean[0][0] - clean[-1][0]) + abs(clean[0][1] - clean[-1][1]) < 1e-7:
        clean.pop()
    return [(cx + x, cy + y) for x, y in clean]


def arc_pts(cx, cy, r, a0, a1, n=12):
    return [(cx + r * math.cos(a0 + (a1 - a0) * i / n),
            cy + r * math.sin(a0 + (a1 - a0) * i / n)) for i in range(n + 1)]


def unit_profile(corner_x=0.38, corner_y=0.98, seg=10):
    """Normalised CCW outline in [-1, 1]^2 with elliptical corners.

    Every lofted ring of a vehicle shell is this profile scaled by its own
    half-extents, which guarantees vertex-to-vertex correspondence and avoids
    twisted quads between sections with different absolute corner radii.
    """
    bx, by = 1.0 - corner_x, 1.0 - corner_y
    pts = []

    def corner(ccx, ccy, a0, a1):
        for i in range(seg + 1):
            a = a0 + (a1 - a0) * i / seg
            pts.append((ccx + corner_x * math.cos(a), ccy + corner_y * math.sin(a)))

    pts.append((1.0, -by))
    pts.append((1.0, by))
    corner(bx, by, 0.0, PI / 2)
    pts.append((-bx, 1.0))
    corner(-bx, by, PI / 2, PI)
    pts.append((-1.0, -by))
    corner(-bx, -by, PI, 1.5 * PI)
    pts.append((bx, -1.0))
    corner(bx, -by, 1.5 * PI, 2 * PI)
    clean = []
    for p in pts:
        if not clean or abs(p[0] - clean[-1][0]) + abs(p[1] - clean[-1][1]) > 1e-9:
            clean.append(p)
    if abs(clean[0][0] - clean[-1][0]) + abs(clean[0][1] - clean[-1][1]) < 1e-9:
        clean.pop()
    return clean


def profile_halfwidth(profile, x, hl, hw, upper=True):
    """Half-width (in metres) of a scaled profile at position ``x``.

    The profile is expressed in [-1, 1]^2 and scaled by (hl, hw). Returns the
    y of the outline on the requested side, or ``None`` when ``x`` is outside.
    """
    tx = x / hl
    if tx < -1.0 or tx > 1.0:
        return None
    best = None
    n = len(profile)
    for i in range(n):
        a = profile[i]
        b = profile[(i + 1) % n]
        if (a[0] - tx) * (b[0] - tx) > 0:
            continue
        if abs(b[0] - a[0]) < 1e-12:
            y = max(a[1], b[1]) if upper else min(a[1], b[1])
        else:
            t = (tx - a[0]) / (b[0] - a[0])
            y = a[1] + (b[1] - a[1]) * t
        if best is None:
            best = y
        elif upper and y > best:
            best = y
        elif not upper and y < best:
            best = y
    return None if best is None else best * hw


def section_at(z, sections):
    """Linearly interpolate a shell section table at height ``z``.

    Every row starts with (z, half_length, half_width); extra trailing values
    are ignored. Returns ``(half_length, half_width)`` or ``None`` when ``z``
    lies outside the table.
    """
    zs = [s[0] for s in sections]
    # clamp instead of failing: details often sit slightly outside the lofted
    # height range (e.g. the rubber strips below the shell's first section)
    if z < zs[0]:
        return sections[0][1], sections[0][2]
    if z > zs[-1]:
        return sections[-1][1], sections[-1][2]
    for a, b in zip(sections, sections[1:]):
        za, la, wa = a[0], a[1], a[2]
        zb, lb, wb = b[0], b[1], b[2]
        if za - 1e-9 <= z <= zb + 1e-9:
            t = 0.0 if abs(zb - za) < 1e-9 else (z - za) / (zb - za)
            return la + (lb - la) * t, wa + (wb - wa) * t
    return sections[-1][1], sections[-1][2]


def outline_point(profile, hl, hw, angle_deg):
    """Point + outward normal on a scaled CCW outline at a polar direction.

    Returns ``(x, y, nx, ny)`` in metres. Used to anchor lamps and e-stops on
    the rounded corners of a shell instead of guessing a flat plane.
    """
    a = math.radians(angle_deg)
    dx, dy = math.cos(a), math.sin(a)
    best = None
    n = len(profile)
    for i in range(n):
        ax, ay = profile[i][0] * hl, profile[i][1] * hw
        bx, by = profile[(i + 1) % n][0] * hl, profile[(i + 1) % n][1] * hw
        ex, ey = bx - ax, by - ay
        den = dx * ey - dy * ex
        if abs(den) < 1e-12:
            continue
        t = (ax * ey - ay * ex) / den
        s = (ax * dy - ay * dx) / den
        if t > 0 and -1e-9 <= s <= 1 + 1e-9:
            if best is None or t > best[0]:
                best = (t, ex, ey)
    if best is None:
        # fall back to the intersection with the bounding ellipse
        r = 1.0 / math.hypot(dx / hl, dy / hw)
        return dx * r, dy * r, dx, dy
    t, ex, ey = best
    ln = math.hypot(ex, ey)
    # CCW outline -> outward normal is (ey, -ex) normalised
    nx, ny = ey / ln, -ex / ln
    return dx * t, dy * t, nx, ny


def surface_patch(s: Solid, x0, x1, z0, z1, mat, hw_fn, side=1, offset=0.0,
                  nu=10, nv=6, thickness=0.0, drape=True):
    """Rectangular patch laid onto a curved flank.

    ``hw_fn(x, z)`` returns the shell half-width; every vertex is sampled from
    it so the patch follows the body instead of cutting a chord. With
    ``thickness`` the patch is extruded outward along the local normal to form
    a raised panel with side walls.
    """
    n0 = len(s.bm.faces)
    grid = []
    for j in range(nv + 1):
        v = j / nv
        z = z0 + (z1 - z0) * v
        row = []
        for i in range(nu + 1):
            u = i / nu
            x = x0 + (x1 - x0) * u
            row.append((x, side * (hw_fn(x, z) + offset), z))
        grid.append(row)
    base = len(s.bm.verts)
    verts = [p for row in grid for p in row]
    for p in verts:
        s.bm.verts.new(Vector(p))
    if thickness > 1e-6:
        outer = []
        for j in range(nv + 1):
            v = j / nv
            z = z0 + (z1 - z0) * v
            row = []
            for i in range(nu + 1):
                u = i / nu
                x = x0 + (x1 - x0) * u
                row.append((x, side * (hw_fn(x, z) + offset + thickness), z))
            outer.append(row)
        vbase = base + len(verts)
        for row in outer:
            for p in row:
                s.bm.verts.new(Vector(p))
        s.bm.verts.ensure_lookup_table()
        # outer face
        for j in range(nv):
            for i in range(nu):
                a = vbase + j * (nu + 1) + i
                b = a + 1
                c = a + (nu + 1) + 1
                d = a + (nu + 1)
                f = (a, d, c, b) if side > 0 else (a, b, c, d)
                try:
                    s.bm.faces.new([s.bm.verts[q] for q in f]).smooth = True
                except ValueError:
                    pass
        # side walls around the border
        border = ([(0, i) for i in range(nu)] + [(j, nu) for j in range(nv)] +
                  [(nv, i) for i in range(nu - 1, -1, -1)] +
                  [(j, 0) for j in range(nv - 1, -1, -1)])
        for (j1, i1), (j2, i2) in zip(border, border[1:] + border[:1]):
            p1 = base + j1 * (nu + 1) + i1
            p2 = base + j2 * (nu + 1) + i2
            q1 = vbase + j1 * (nu + 1) + i1
            q2 = vbase + j2 * (nu + 1) + i2
            try:
                s.bm.faces.new([s.bm.verts[p1], s.bm.verts[p2],
                                s.bm.verts[q2], s.bm.verts[q1]])
            except ValueError:
                pass
    else:
        s.bm.verts.ensure_lookup_table()
        for j in range(nv):
            for i in range(nu):
                a = base + j * (nu + 1) + i
                b = a + 1
                c = a + (nu + 1) + 1
                d = a + (nu + 1)
                f = (a, d, c, b) if side > 0 else (a, b, c, d)
                try:
                    s.bm.faces.new([s.bm.verts[q] for q in f]).smooth = True
                except ValueError:
                    pass
    s.bm.faces.ensure_lookup_table()
    s.tag_from(n0, mat)
    s.bm.normal_update()


def band(s: Solid, path, z0, z1, out_w, in_w, mat, bevel=0.003, bevel_segs=2,
         close=False):
    """Vertical band swept along a 2-D centreline (rubber bumpers, skirts)."""
    n = len(path)
    if n < 2:
        return
    left, right = [], []
    for i in range(n):
        if close:
            a = path[(i - 1) % n]
            b = path[(i + 1) % n]
        else:
            a = path[max(i - 1, 0)]
            b = path[min(i + 1, n - 1)]
        t = (b[0] - a[0], b[1] - a[1])
        ln = math.hypot(*t)
        if ln < 1e-12:
            t = (1.0, 0.0)
            ln = 1.0
        nx, ny = -t[1] / ln, t[0] / ln
        left.append((path[i][0] + nx * out_w, path[i][1] + ny * out_w))
        right.append((path[i][0] - nx * in_w, path[i][1] - ny * in_w))
    loop = left + list(reversed(right))
    extrude_xy(s, loop, z0, z1, mat, bevel=bevel, bevel_segs=bevel_segs)


def circle_pts(r, cx=0.0, cy=0.0, n=32, ccw=True):
    pts = [(cx + r * math.cos(2 * PI * i / n), cy + r * math.sin(2 * PI * i / n))
           for i in range(n)]
    return pts if ccw else list(reversed(pts))
