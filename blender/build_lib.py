"""
Shared procedural geometry + PBR material helpers for the HENGAN asset forge.
Imports bpy, bmesh and mathutils; runs inside Blender only.
"""
from __future__ import annotations

import math
import os
import random
import zlib
from pathlib import Path

import bpy
import bmesh
from mathutils import Euler, Matrix, Quaternion, Vector

ROOT = Path(__file__).resolve().parent
TEX = ROOT / "textures"
SOURCE = ROOT / "source"
MODELS = ROOT.parent / "public" / "models"
for _p in (TEX, SOURCE, MODELS):
    _p.mkdir(parents=True, exist_ok=True)


# ----------------------------------------------------------------------------
# material library
# ----------------------------------------------------------------------------
MATERIAL_DEFS = {
    # name: (base texture, roughness tex, normal tex, normal strength, metallic, roughness, alpha)
    "PaintGraphite": dict(tex="paint_graphite.jpg", rough_tex="metal_roughness.jpg", metallic=0.28, roughness=0.46, uv=0.62),
    "PaintOrange": dict(tex="paint_orange.jpg", rough_tex="metal_roughness.jpg", metallic=0.22, roughness=0.42, uv=0.7),
    "PaintYellow": dict(tex="paint_yellow.jpg", rough_tex="metal_roughness.jpg", metallic=0.2, roughness=0.42, uv=0.7),
    "PaintArm": dict(tex="paint_arm.jpg", rough_tex="metal_roughness.jpg", metallic=0.2, roughness=0.38, uv=0.68),
    "PaintLightGray": dict(tex="paint_lightgray.jpg", rough_tex="metal_roughness.jpg", metallic=0.25, roughness=0.44, uv=0.68),
    "PaintTeal": dict(tex="paint_teal.jpg", rough_tex="metal_roughness.jpg", metallic=0.25, roughness=0.42, uv=0.68),
    "DarkSteel": dict(tex="metal_dark.jpg", rough_tex="metal_roughness.jpg", metallic=0.82, roughness=0.4, uv=0.8),
    "SteelBrushed": dict(tex="metal_brushed.jpg", rough_tex="metal_roughness.jpg", metallic=1.0, roughness=0.27, uv=0.72),
    "Galvanized": dict(tex="metal_galvanized.jpg", rough_tex="metal_roughness.jpg", metallic=0.9, roughness=0.42, uv=0.8),
    "DeckPlate": dict(tex="deck_plate.jpg", rough_tex="metal_roughness.jpg", normal_tex="deck_plate_normal.jpg", normal_strength=0.9, metallic=0.75, roughness=0.42, uv=0.95),
    "Rubber": dict(tex="rubber.jpg", metallic=0.0, roughness=0.82, uv=1.4),
    "CardboardKraft": dict(tex="cardboard_kraft.jpg", metallic=0.0, roughness=0.82, uv=1.1),
    "CardboardWhite": dict(tex="cardboard_white.jpg", metallic=0.0, roughness=0.78, uv=1.1),
    "TissuePrint": dict(tex="print_tissue_atlas.jpg", metallic=0.0, roughness=0.52, uv=1.0, no_uv_override=True),
    "KraftPrint": dict(tex="print_kraft_atlas.jpg", metallic=0.0, roughness=0.68, uv=1.0, no_uv_override=True),
    "TissueSide": dict(tex="print_side_tissue.jpg", metallic=0.0, roughness=0.54, uv=1.0, no_uv_override=True),
    "KraftSide": dict(tex="print_side_kraft.jpg", metallic=0.0, roughness=0.72, uv=1.0, no_uv_override=True),
    "TissueAtlas": dict(tex="atlas_tissue_2x4.jpg", metallic=0.0, roughness=0.52, uv=1.0, no_uv_override=True),
    "KraftAtlas": dict(tex="atlas_kraft_2x4.jpg", metallic=0.0, roughness=0.68, uv=1.0, no_uv_override=True),
    "RollBand": dict(tex="print_roll_band.jpg", metallic=0.0, roughness=0.34, uv=1.0, no_uv_override=True),
    "KraftWrap": dict(tex="print_kraft_wrap.jpg", metallic=0.0, roughness=0.72, uv=1.0, no_uv_override=True),
    "RollPaper": dict(tex="paper_roll.jpg", normal_tex="paper_roll_normal.jpg", normal_strength=0.6, metallic=0.0, roughness=0.7, uv=1.0),
    "Wood": dict(tex="wood_basecolor.jpg", rough_tex="wood_roughness.jpg", normal_tex="wood_normal.jpg", normal_strength=0.8, metallic=0.0, roughness=0.68, uv=1.2),
    "Chevron": dict(tex="label_chevron.jpg", metallic=0.05, roughness=0.5, uv=2.6),
    "Film": dict(tex="film_basecolor.jpg", rough_tex="film_roughness.jpg", normal_tex="film_normal.jpg", normal_strength=1.55, metallic=0.0, roughness=0.10, alpha=0.125, blend=True, double_sided=True, uv=0.75),
    "RubberBlack": dict(flat=(0.014, 0.015, 0.017), metallic=0.0, roughness=0.62),
    "RubberBlue": dict(flat=(0.035, 0.16, 0.32), metallic=0.0, roughness=0.46),
    "PlasticBlack": dict(flat=(0.028, 0.031, 0.035), metallic=0.0, roughness=0.38),
    "PlasticGray": dict(flat=(0.35, 0.37, 0.39), metallic=0.0, roughness=0.42),
    "PlasticWhite": dict(flat=(0.82, 0.83, 0.82), metallic=0.0, roughness=0.38),
    "SensorGlass": dict(flat=(0.006, 0.012, 0.02), metallic=0.35, roughness=0.055),
    "EStopRed": dict(flat=(0.66, 0.025, 0.02), metallic=0.0, roughness=0.28),
    "EStopYellow": dict(flat=(0.86, 0.58, 0.03), metallic=0.0, roughness=0.36),
    "Tape": dict(flat=(0.66, 0.55, 0.38), metallic=0.0, roughness=0.22),
    "TapeClear": dict(flat=(0.78, 0.68, 0.48), metallic=0.0, roughness=0.16),
    "PaperCore": dict(flat=(0.19, 0.13, 0.075), metallic=0.0, roughness=0.9),
    "CardboardEdge": dict(flat=(0.46, 0.32, 0.19), metallic=0.0, roughness=0.9),
    "NailHead": dict(flat=(0.32, 0.34, 0.35), metallic=0.9, roughness=0.36),
    "Chrome": dict(flat=(0.74, 0.77, 0.8), metallic=1.0, roughness=0.12),
    # emissive / signal materials
    "BeaconRed": dict(flat=(0.55, 0.015, 0.008), metallic=0.0, roughness=0.18, emission=(1.0, 0.045, 0.02), emission_strength=6.0),
    "BeaconAmber": dict(flat=(0.72, 0.2, 0.008), metallic=0.0, roughness=0.18, emission=(1.0, 0.34, 0.02), emission_strength=6.0),
    "BeaconGreen": dict(flat=(0.02, 0.42, 0.12), metallic=0.0, roughness=0.18, emission=(0.05, 1.0, 0.24), emission_strength=5.0),
    "WorkLight": dict(flat=(0.9, 0.86, 0.78), metallic=0.0, roughness=0.22, emission=(1.0, 0.9, 0.75), emission_strength=9.0),
    "AGVBeacon": dict(flat=(0.02, 0.3, 0.55), metallic=0.0, roughness=0.18, emission=(0.04, 0.58, 1.0), emission_strength=5.5),
    "AmberBeacon": dict(flat=(0.7, 0.22, 0.01), metallic=0.0, roughness=0.18, emission=(1.0, 0.42, 0.04), emission_strength=5.5),
    "LedBlue": dict(flat=(0.01, 0.12, 0.25), metallic=0.0, roughness=0.2, emission=(0.04, 0.52, 1.0), emission_strength=4.0),
    "LedGreen": dict(flat=(0.01, 0.22, 0.08), metallic=0.0, roughness=0.2, emission=(0.1, 0.95, 0.42), emission_strength=3.5),
    # printed labels / screens (opaque plates, UV 0..1)
    "BrandMast": dict(tex="brand_mast.jpg", metallic=0.12, roughness=0.44, uv=1.0, no_uv_override=True),
    "BrandAGV": dict(tex="brand_agv.jpg", metallic=0.12, roughness=0.42, uv=1.0, no_uv_override=True),
    "CraneLabels": dict(tex="crane_label_atlas.jpg", metallic=0.18, roughness=0.42, uv=1.0, no_uv_override=True),
    "ArmMark": dict(tex="mark_arm_side.jpg", metallic=0.15, roughness=0.4, uv=1.0, no_uv_override=True),
    "ArmMarkOrange": dict(tex="mark_arm_orange.jpg", metallic=0.15, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateCraneSingle": dict(tex="plate_crane_single.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateCraneDual": dict(tex="plate_crane_dual.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateArm": dict(tex="plate_arm.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateAGVLift": dict(tex="plate_agv_lift.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateAGVMover": dict(tex="plate_agv_mover.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "PlateCabinet": dict(tex="plate_cabinet.jpg", metallic=0.35, roughness=0.4, uv=1.0, no_uv_override=True),
    "WarnMech": dict(tex="label_warning_mech.jpg", metallic=0.0, roughness=0.42, uv=1.0, no_uv_override=True),
    "WarnElectric": dict(tex="label_warning_electric.jpg", metallic=0.0, roughness=0.42, uv=1.0, no_uv_override=True),
    "WarnPinch": dict(tex="label_warning_pinch.jpg", metallic=0.0, roughness=0.42, uv=1.0, no_uv_override=True),
    "EncoderStrip": dict(tex="label_encoder.jpg", metallic=0.05, roughness=0.42, uv=1.0, no_uv_override=True),
    "ShippingTissue": dict(tex="label_shipping_tissue.jpg", metallic=0.0, roughness=0.55, uv=1.0, no_uv_override=True),
    "ShippingKraft": dict(tex="label_shipping_kraft.jpg", metallic=0.0, roughness=0.55, uv=1.0, no_uv_override=True),
    "HandlingLabel": dict(tex="label_handling.jpg", metallic=0.0, roughness=0.52, uv=1.0, no_uv_override=True),
    "HMI": dict(tex="hmi_screen.jpg", metallic=0.0, roughness=0.14, uv=1.0, no_uv_override=True),
    "AGVDisplay": dict(tex="agv_display.jpg", metallic=0.0, roughness=0.15, uv=1.0, no_uv_override=True),
}

UV_SCALE = {k: v.get("uv", 1.0) for k, v in MATERIAL_DEFS.items()}
_image_cache = {}

# --- static-material optimisation used by the crane builders -----------------
# All applied labels share one 2048x2048 atlas; a few soft PVC/rubber colours are
# mapped onto existing PBR materials so the crane's static section stays at
# 12 materials / <= 20 primitives.
CRANE_LABEL_RECTS = {
    # name: (x, y, w, h) in pixels of crane_label_atlas.jpg (2048 x 2048)
    "PlateCraneSingle": (0, 0, 768, 512),
    "PlateCraneDual": (768, 0, 768, 512),
    "BrandMast": (0, 512, 1024, 256),
    "BrandAGV": (1024, 512, 1024, 256),
    "EncoderStrip": (0, 768, 256, 1280),
    "WarnMech": (280, 768, 720, 404),
    "WarnElectric": (280, 1190, 720, 404),
    "WarnPinch": (280, 1612, 720, 404),
    "HandlingLabel": (1024, 768, 512, 256),
}
CRANE_ALIASES = {
    "Chrome": "SteelBrushed",
    "Rubber": "RubberBlack",
    "PlasticBlack": "RubberBlack",
    "PlasticGray": "PaintLightGray",
    "SensorGlass": "DarkSteel",
    "EStopYellow": "PaintYellow",
    "LedGreen": "LedBlue",
    "BeaconAmber": "LedBlue",
    "WorkLight": "LedBlue",
}
_ATLAS_ACTIVE = False


def enable_crane_material_optimisation(on=True):
    """Route label materials through the shared atlas and alias minor materials.
    MeshBuilders created with raw_materials=True bypass this (used by beacon and
    WorkLight nodes, whose individual materials must remain independent)."""
    global _ATLAS_ACTIVE
    _ATLAS_ACTIVE = bool(on)


def _load_image(fname, non_color=False):
    key = (fname, non_color)
    if key in _image_cache:
        return _image_cache[key]
    path = TEX / fname
    img = bpy.data.images.load(str(path), check_existing=True)
    img.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    _image_cache[key] = img
    return img


def _img_node(nt, img, x, y, label=None):
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = img
    n.location = (x, y)
    n.interpolation = "Linear"
    if label:
        n.label = label
    return n


def ensure_materials(force=False):
    """Create every material in MATERIAL_DEFS if it doesn't exist yet."""
    for name, d in MATERIAL_DEFS.items():
        if force and name in bpy.data.materials:
            bpy.data.materials.remove(bpy.data.materials[name])
        if name in bpy.data.materials:
            continue
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nodes, links = nt.nodes, nt.links
        bsdf = nodes.get("Principled BSDF")
        bsdf.location = (120, 60)
        bsdf.inputs["Metallic"].default_value = d.get("metallic", 0.0)
        bsdf.inputs["Roughness"].default_value = d.get("roughness", 0.5)
        flat = d.get("flat")
        if flat is not None:
            bsdf.inputs["Base Color"].default_value = (*flat, 1.0)
        else:
            tex = d.get("tex")
            if tex:
                node = _img_node(nt, _load_image(tex), -520, 220, "Base Color")
                links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
            rough_tex = d.get("rough_tex")
            if rough_tex:
                rnode = _img_node(nt, _load_image(rough_tex, non_color=True), -520, -80, "Roughness")
                links.new(rnode.outputs["Color"], bsdf.inputs["Roughness"])
            normal_tex = d.get("normal_tex")
            if normal_tex:
                nnode = _img_node(nt, _load_image(normal_tex, non_color=True), -620, -380, "Normal")
                nmap = nodes.new("ShaderNodeNormalMap")
                nmap.location = (-220, -360)
                nmap.inputs["Strength"].default_value = d.get("normal_strength", 1.0)
                links.new(nnode.outputs["Color"], nmap.inputs["Color"])
                links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        if "emission" in d:
            bsdf.inputs["Emission Color"].default_value = (*d["emission"], 1.0)
            bsdf.inputs["Emission Strength"].default_value = d.get("emission_strength", 3.0)
        alpha = d.get("alpha", 1.0)
        if alpha < 1.0:
            bsdf.inputs["Alpha"].default_value = alpha
            mat.surface_render_method = "BLENDED"
            mat.use_backface_culling = not d.get("double_sided", False)
            mat.blend_method = "BLEND"
        else:
            mat.use_backface_culling = not d.get("double_sided", False)
        mat.diffuse_color = (0.5, 0.5, 0.5, 1.0)
    return {m.name: m for m in bpy.data.materials}


def mat(name):
    m = bpy.data.materials.get(name)
    if m is None:
        raise KeyError(f"Unknown material {name}; call ensure_materials()")
    return m


# ----------------------------------------------------------------------------
# geometry helpers
# ----------------------------------------------------------------------------
def _rot_matrix(rotation):
    if rotation is None:
        return Matrix.Identity(3)
    if isinstance(rotation, (tuple, list)):
        return Euler(rotation, "XYZ").to_matrix()
    return rotation.to_matrix() if hasattr(rotation, "to_matrix") else rotation


def catmull_rom(points, samples=6, closed=False):
    """Smooth resample a list of Vector/tuples with a Catmull-Rom spline."""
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
        for s in range(samples):
            t = s / samples
            t2, t3 = t * t, t * t * t
            p = 0.5 * (
                (2 * p1)
                + (-p0 + p2) * t
                + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
            )
            out.append(p)
    if not closed:
        out.append(pts[-1])
    return out


def _box_uv(p, n, scale, grain=None, off=(0.0, 0.0)):
    ax = max(range(3), key=lambda i: abs(n[i]))
    if grain is not None and grain != ax:
        u_ax = grain
        v_ax = next(i for i in range(3) if i not in (ax, grain))
    elif ax == 2:
        u_ax, v_ax = 0, 1
    elif ax == 1:
        u_ax, v_ax = 0, 2
    else:
        u_ax, v_ax = 1, 2
    return (p[u_ax] * scale + off[0], p[v_ax] * scale + off[1])


class MeshBuilder:
    """Accumulates primitives into one mesh (multiple PBR materials allowed)."""

    def __init__(self, name="mesh", raw_materials=False):
        self.name = name
        self.raw_materials = raw_materials
        self.verts = []
        self.faces = []
        self.uvs = []
        self.face_mats = []
        self.smooths = []
        self.mat_names = []
        self._mat_idx = {}

    # -- low level ---------------------------------------------------------
    def _mi(self, m):
        if m not in self._mat_idx:
            self._mat_idx[m] = len(self.mat_names)
            self.mat_names.append(m)
        return self._mat_idx[m]

    # -- composition -------------------------------------------------------
    def add_mesh(self, verts, faces, face_mats, uvs, smooths):
        """Append an already-built raw mesh to this builder.

        This is deliberately low level: callers are responsible for consistent
        vertex/face windings, material indices and UV data. It makes it possible
        to build a small component in its own builder (with arbitrary transform
        helpers) and then merge it into the final body mesh at export time.
        """
        if len(faces) != len(face_mats) or len(faces) != len(uvs) or len(faces) != len(smooths):
            raise ValueError("add_mesh: faces/materials/uvs/smooths length mismatch")
        base = len(self.verts)
        self.verts.extend((float(v[0]), float(v[1]), float(v[2])) for v in verts)
        for f, fm, fuv, sm in zip(faces, face_mats, uvs, smooths):
            self.faces.append(tuple(base + int(i) for i in f))
            self.face_mats.append(int(fm))
            self.uvs.append(list(fuv))
            self.smooths.append(bool(sm))

    def append(self, other, matrix=None):
        """Merge another MeshBuilder, optionally through a 4x4 transform."""
        mats = list(self.mat_names)
        remap = []
        for m in other.mat_names:
            if m not in mats:
                mats.append(m)
            remap.append(mats.index(m))
        if matrix is None:
            verts = other.verts
        else:
            verts = [tuple(matrix @ Vector(v)) for v in other.verts]
        face_mats = [remap[i] for i in other.face_mats]
        self.mat_names = mats
        self._mat_idx = {m: i for i, m in enumerate(mats)}
        self.add_mesh(verts, other.faces, face_mats, other.uvs, other.smooths)

    def _append(self, local_verts, faces, uvs, m, smooths, center=(0, 0, 0), rotation=None, offset_uv=(0.0, 0.0)):
        """local_verts: local coordinates; UVs already computed in local frame."""
        if _ATLAS_ACTIVE and not self.raw_materials:
            # labels -> shared atlas
            if m in CRANE_LABEL_RECTS:
                x, y, w, h = CRANE_LABEL_RECTS[m]
                u0, v0 = x / 2048.0, 1.0 - (y + h) / 2048.0
                u1, v1 = (x + w) / 2048.0, 1.0 - y / 2048.0
                uvs = [[(u0 + u * (u1 - u0) + offset_uv[0], v0 + v * (v1 - v0) + offset_uv[1])
                        for (u, v) in fuv] for fuv in uvs]
                offset_uv = (0.0, 0.0)
                m = "CraneLabels"
            else:
                m = CRANE_ALIASES.get(m, m)
        R = _rot_matrix(rotation)
        c = Vector(center)
        base = len(self.verts)
        for v in local_verts:
            w = R @ Vector(v) + c
            self.verts.append((w.x, w.y, w.z))
        mi = self._mi(m)
        for f, fuv, sm in zip(faces, uvs, smooths):
            self.faces.append(tuple(base + i for i in f))
            self.uvs.append([(u + offset_uv[0], v + offset_uv[1]) for u, v in fuv])
            self.face_mats.append(mi)
            self.smooths.append(bool(sm))

    def tri_count(self):
        return sum(len(f) - 2 for f in self.faces)

    def vertex_count(self):
        return len(self.verts)

    # -- primitives --------------------------------------------------------
    def box(self, center, size, m, bevel=0.0, bevel_segs=1, rotation=None,
            uv_scale=None, grain=None, uv_offset=None, flat=False):
        sx, sy, sz = (float(s) for s in size)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        for v in bm.verts:
            v.co.x *= sx
            v.co.y *= sy
            v.co.z *= sz
        if bevel and bevel > 1e-5:
            bmesh.ops.bevel(
                bm, geom=list(bm.edges),
                offset=min(bevel, min(sx, sy, sz) * 0.45),
                offset_type="OFFSET", segments=bevel_segs, profile=0.5,
                affect="EDGES", clamp_overlap=True,
            )
        bm.normal_update()
        bm.verts.index_update()
        lv = [v.co.copy() for v in bm.verts]
        faces = [[v.index for v in f.verts] for f in bm.faces]
        normals = [f.normal.copy() for f in bm.faces]
        areas = [f.calc_area() for f in bm.faces]
        max_area = max(areas) if areas else 1.0
        bm.free()
        sc = UV_SCALE.get(m, 1.0) if uv_scale is None else uv_scale
        rng = random.Random(zlib.crc32(f"{m}|{round(center[0], 3)}|{round(center[2], 3)}".encode("utf-8")) & 0xFFFF)
        off = uv_offset if uv_offset is not None else (rng.uniform(0, 1), rng.uniform(0, 1))
        uvs, smooths = [], []
        for f, n, a in zip(faces, normals, areas):
            uvs.append([_box_uv(lv[i], n, sc, grain, off) for i in f])
            if flat:
                smooths.append(False)
            elif bevel and bevel > 1e-5:
                axis_aligned = max(abs(n.x), abs(n.y), abs(n.z)) > 0.998
                smooths.append(not (axis_aligned and a > 0.25 * max_area))
            else:
                smooths.append(False)
        self._append(lv, faces, uvs, m, smooths, center, rotation)

    def cylinder(self, center, radius, depth, m, axis="Z", r_top=None, segments=24,
                 rotation=None, uv_scale=None, uv_rect=None, wrap_uv=False, bevel=0.0,
                 smooth=True, caps=True, flat=False, uv_offset=None):
        """Cylinder/cone along local Z, then axis-aligned or arbitrary rotation.
        uv_rect=(u0,v0,u1,v1) maps the side wall across the whole rect (for wrap art).
        wrap_uv=True wraps U once around the side for uv_rect; otherwise tiled by uv_scale.
        """
        bm = bmesh.new()
        r1 = radius
        r2 = radius if r_top is None else r_top
        bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=segments,
                              radius1=r1, radius2=r2, depth=float(depth))
        if bevel and bevel > 1e-5:
            # bevel only the circular cap rims, not the side edges
            rim = [e for e in bm.edges if len(e.link_faces) == 2 and
                   abs(e.link_faces[0].normal.z) > 0.7 and abs(e.link_faces[1].normal.z) < 0.4 or
                   (abs(e.link_faces[0].normal.z) < 0.4 and abs(e.link_faces[1].normal.z) > 0.7)]
            try:
                bmesh.ops.bevel(bm, geom=rim, offset=bevel, offset_type="OFFSET",
                                segments=1, profile=0.5, affect="EDGES", clamp_overlap=True)
            except Exception:
                pass
        bm.normal_update()
        bm.verts.index_update()
        lv = [v.co.copy() for v in bm.verts]
        faces = [[v.index for v in f.verts] for f in bm.faces]
        normals = [f.normal.copy() for f in bm.faces]
        areas = [f.calc_area() for f in bm.faces]
        max_area = max(areas) if areas else 1.0
        bm.free()
        sc = UV_SCALE.get(m, 1.0) if uv_scale is None else uv_scale
        rng = random.Random(zlib.crc32(f"{m}|{round(center[0], 3)}|{round(center[2], 3)}".encode("utf-8")) & 0xFFFF)
        off = uv_offset if uv_offset is not None else (0.0, 0.0)
        circumference = 2 * math.pi * max((r1 + r2) * 0.5, 1e-5)
        u_rep = max(1.0, round(circumference * sc)) if not wrap_uv else 1.0
        uvs, smooths = [], []
        for f, n, a in zip(faces, normals, areas):
            is_cap = abs(n.z) > 0.72 and len(f) > 4
            if is_cap or (caps and abs(n.z) > 0.999):
                uvs.append([(lv[i].x * sc + off[0], lv[i].y * sc + off[1]) for i in f])
            else:
                if wrap_uv and uv_rect is not None:
                    u0, v0, u1, v1 = uv_rect
                    angs = []
                    for i in f:
                        a_ = math.atan2(lv[i].y, lv[i].x)
                        # seam placed at +X (angle 0) -> use a mod 2pi
                        t = a_ / (2 * math.pi)
                        if t < 0:
                            t += 1.0
                        angs.append(t)
                    if max(angs) - min(angs) > 0.5:
                        angs = [t + 1.0 if t < 0.5 else t for t in angs]
                    fuv = []
                    for i, t in zip(f, angs):
                        vv = (lv[i].z / depth + 0.5) if depth else 0.5
                        fuv.append((u0 + t * (u1 - u0), v0 + vv * (v1 - v0)))
                    uvs.append(fuv)
                else:
                    angs = [math.atan2(lv[i].y, lv[i].x) for i in f]
                    if max(angs) - min(angs) > math.pi:
                        angs = [a_ + 2 * math.pi if a_ < 0 else a_ for a_ in angs]
                    fuv = []
                    for i, a_ in zip(f, angs):
                        fuv.append((a_ / (2 * math.pi) * u_rep + off[0], lv[i].z * sc + off[1]))
                    uvs.append(fuv)
            if flat:
                smooths.append(False)
            elif smooth:
                smooths.append(not (is_cap or (caps and abs(n.z) > 0.999)))
            else:
                smooths.append(False)
        # resolve axis rotation
        R = _rot_matrix(rotation)
        if axis == "X":
            R = R @ Euler((0, math.pi / 2, 0), "XYZ").to_matrix()
        elif axis == "Y":
            R = R @ Euler((math.pi / 2, 0, 0), "XYZ").to_matrix()
        self._append(lv, faces, uvs, m, smooths, center, R)

    def cyl_between(self, p1, p2, radius, m, segments=16, r_top=None, uv_scale=None, smooth=True, caps=True):
        p1, p2 = Vector(p1), Vector(p2)
        d = p2 - p1
        L = d.length
        if L < 1e-6:
            return
        q = Vector((0, 0, 1)).rotation_difference(d.normalized())
        self.cylinder((p1 + p2) * 0.5, radius, L, m, rotation=q.to_matrix(), r_top=r_top,
                      segments=segments, uv_scale=uv_scale, smooth=smooth, caps=caps)

    def tube(self, points, radius, m, sides=8, closed=False, samples=0, uv_scale=None,
             smooth=True, taper=None, caps=True, ref=(0, 0, 1)):
        if samples and samples > 0:
            pts = catmull_rom(points, samples, closed)
        else:
            pts = [Vector(p) for p in points]
        if closed:
            pts = pts + [pts[0]]
        n = len(pts)
        if n < 2:
            return
        sc = UV_SCALE.get(m, 1.0) if uv_scale is None else uv_scale
        # tangents
        tangents = []
        for i in range(n):
            if closed:
                if i == 0:
                    t = pts[1] - pts[-2]
                elif i == n - 1:
                    t = pts[1] - pts[-2]
                else:
                    t = pts[i + 1] - pts[i - 1]
            else:
                a = pts[max(i - 1, 0)]
                b = pts[min(i + 1, n - 1)]
                t = b - a
            if t.length < 1e-8:
                t = Vector((1, 0, 0))
            tangents.append(t.normalized())
        rings = []
        prev_n1 = None
        for i, (p, t) in enumerate(zip(pts, tangents)):
            r0 = Vector(ref)
            if abs(t.dot(r0)) > 0.92:
                r0 = Vector((1, 0, 0)) if abs(t.x) < 0.8 else Vector((0, 1, 0))
            n1 = t.cross(r0)
            if n1.length < 1e-6:
                n1 = t.cross(Vector((1, 0, 0)))
            n1.normalize()
            n2 = t.cross(n1).normalized()
            rad = radius if taper is None else radius * (1.0 + (taper - 1.0) * i / max(n - 1, 1))
            ring = [p + rad * (math.cos(2 * math.pi * k / sides) * n1 + math.sin(2 * math.pi * k / sides) * n2) for k in range(sides)]
            rings.append(ring)
        lv = [v for ring in rings for v in ring]
        faces, uvs, smooths = [], [], []
        dist = 0.0
        dists = [0.0]
        for i in range(1, n):
            dist += (pts[i] - pts[i - 1]).length
            dists.append(dist)
        rep = max(1, round(2 * math.pi * radius * sc))
        for i in range(n - 1):
            for k in range(sides):
                a0 = i * sides + k
                a1 = i * sides + (k + 1) % sides
                b0 = (i + 1) * sides + k
                b1 = (i + 1) * sides + (k + 1) % sides
                faces.append([a0, a1, b1, b0])
                u0, u1 = k / sides * rep, (k + 1) / sides * rep
                v0, v1 = dists[i] * sc, dists[i + 1] * sc
                uvs.append([(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
                smooths.append(smooth)
        if caps and not closed:
            for end, sign in ((0, -1), (n - 1, 1)):
                c_idx = len(lv)
                c = pts[end].copy()
                lv.append(c)
                for k in range(sides):
                    a = end * sides + k
                    b = end * sides + (k + 1) % sides
                    f = [c_idx, a, b] if sign < 0 else [c_idx, b, a]
                    faces.append(f)
                    uvs.append([(0.0, 0.0), (1.0, 0.0), (0.5, 1.0)])
                    smooths.append(False)
        self._append(lv, faces, uvs, m, smooths, (0, 0, 0), None)

    def sphere(self, center, radius, m, segments=20, rings=12, scale=(1, 1, 1), rotation=None,
               uv_scale=None, smooth=True):
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=1.0)
        bm.normal_update()
        bm.verts.index_update()
        lv = []
        for v in bm.verts:
            lv.append(Vector((v.co.x * radius * scale[0], v.co.y * radius * scale[1], v.co.z * radius * scale[2])))
        faces = [[v.index for v in f.verts] for f in bm.faces]
        normals = [f.normal.copy() for f in bm.faces]
        bm.free()
        sc = UV_SCALE.get(m, 1.0) if uv_scale is None else uv_scale
        uvs = []
        for f, n in zip(faces, normals):
            fuv = []
            for i in f:
                p = lv[i]
                u = 0.5 + math.atan2(p.y, p.x) / (2 * math.pi)
                v = 0.5 + math.asin(max(-1.0, min(1.0, p.z / max(p.length, 1e-6)))) / math.pi
                fuv.append((u * max(1.0, round(2 * math.pi * radius * sc)), v * max(1.0, round(math.pi * radius * sc))))
            uvs.append(fuv)
        self._append(lv, faces, uvs, m, [smooth] * len(faces), center, rotation)

    def extrude_profile(self, profile, depth, m, plane="XZ", center=(0, 0, 0), rotation=None,
                        bevel=0.0, bevel_segs=1, uv_scale=None, grain=None, axis_offset=0.0):
        """Extrude a 2D profile (list of (u,v)) by depth. plane='XZ' means u->x, v->z and depth along Y."""
        pts = list(profile)
        # ensure CCW
        area = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
        if area < 0:
            pts.reverse()
        bm = bmesh.new()
        n = len(pts)
        a_verts, b_verts = [], []
        half = depth * 0.5

        def mk(u, v, w):
            if plane == "XZ":
                return Vector((u, w, v))
            if plane == "XY":
                return Vector((u, v, w))
            return Vector((w, u, v))  # YZ

        for (u, v) in pts:
            a_verts.append(bm.verts.new(mk(u, v, -half)))
            b_verts.append(bm.verts.new(mk(u, v, half)))
        try:
            bm.faces.new(a_verts)
            bm.faces.new(list(reversed(b_verts)))
        except ValueError:
            pass
        for i in range(n):
            j = (i + 1) % n
            try:
                bm.faces.new([a_verts[i], a_verts[j], b_verts[j], b_verts[i]])
            except ValueError:
                pass
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if bevel and bevel > 1e-5:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(bevel, depth * 0.45), offset_type="OFFSET",
                            segments=bevel_segs, profile=0.5, affect="EDGES", clamp_overlap=True)
        bm.normal_update()
        bm.verts.index_update()
        lv = [v.co.copy() for v in bm.verts]
        faces = [[v.index for v in f.verts] for f in bm.faces]
        normals = [f.normal.copy() for f in bm.faces]
        areas = [f.calc_area() for f in bm.faces]
        max_area = max(areas) if areas else 1.0
        bm.free()
        sc = UV_SCALE.get(m, 1.0) if uv_scale is None else uv_scale
        off = (0.13, 0.37)
        uvs, smooths = [], []
        for f, nrm, a in zip(faces, normals, areas):
            uvs.append([_box_uv(lv[i], nrm, sc, grain, off) for i in f])
            if bevel and bevel > 1e-5:
                smooths.append(not (a > 0.35 * max_area))
            else:
                smooths.append(False)
        self._append(lv, faces, uvs, m, smooths, center, rotation)

    def plane(self, center, width, height, m, normal="-Y", uv_rect=(0.0, 0.0, 1.0, 1.0),
              rotation=None, two_sided=False, thickness=0.0):
        """UV-mapped rectangle. normal chooses which way the face points."""
        bases = {
            "-Y": (Vector((1, 0, 0)), Vector((0, 0, 1)), Vector((0, -1, 0))),
            "+Y": (Vector((-1, 0, 0)), Vector((0, 0, 1)), Vector((0, 1, 0))),
            "+X": (Vector((0, 1, 0)), Vector((0, 0, 1)), Vector((1, 0, 0))),
            "-X": (Vector((0, -1, 0)), Vector((0, 0, 1)), Vector((-1, 0, 0))),
            "+Z": (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))),
            "-Z": (Vector((1, 0, 0)), Vector((0, -1, 0)), Vector((0, 0, -1))),
        }
        if isinstance(normal, (tuple, list, Vector)):
            nv = Vector(normal).normalized()
            normal = None
        u, v, n = bases[normal] if normal is not None else (bases["-Y"])
        if normal is None:
            n = nv
            ref = Vector((0, 0, 1)) if abs(n.z) < 0.9 else Vector((1, 0, 0))
            u = ref.cross(n).normalized()
            v = n.cross(u).normalized()
        R = _rot_matrix(rotation)
        c = Vector(center)
        u, v, n = R @ u, R @ v, R @ n
        u0, v0, u1, v1 = uv_rect
        corners = [c - u * width / 2 - v * height / 2, c + u * width / 2 - v * height / 2,
                   c + u * width / 2 + v * height / 2, c - u * width / 2 + v * height / 2]
        lv = [R.transposed() @ (p - c) for p in corners]
        faces = [[0, 1, 2, 3]]
        uvs = [[(u0, v0), (u1, v0), (u1, v1), (u0, v1)]]
        smooths = [False]
        if two_sided:
            faces.append([3, 2, 1, 0])
            uvs.append([(u0, v1), (u1, v1), (u1, v0), (u0, v0)])
            smooths.append(False)
        self._append(lv, faces, uvs, m, smooths, c, R)

    def label_plate(self, center, width, height, m, normal="-Y", thickness=0.008, backing="DarkSteel",
                    uv_rect=(0.0, 0.0, 1.0, 1.0), rotation=None, bevel=0.004, border=0.0):
        """A thin physical plate with a printed face; normal specifies outward direction."""
        nrm = Vector({"-Y": (0, -1, 0), "+Y": (0, 1, 0), "-X": (-1, 0, 0), "+X": (1, 0, 0),
                      "+Z": (0, 0, 1), "-Z": (0, 0, -1)}[normal] if isinstance(normal, str) else normal).normalized()
        bases = {
            "-Y": (Vector((1, 0, 0)), Vector((0, 0, 1))),
            "+Y": (Vector((-1, 0, 0)), Vector((0, 0, 1))),
            "+X": (Vector((0, 1, 0)), Vector((0, 0, 1))),
            "-X": (Vector((0, -1, 0)), Vector((0, 0, 1))),
            "+Z": (Vector((1, 0, 0)), Vector((0, 1, 0))),
            "-Z": (Vector((1, 0, 0)), Vector((0, -1, 0))),
        }
        if isinstance(normal, str) and normal in bases:
            u, v = bases[normal]
        else:
            ref = Vector((0, 0, 1)) if abs(nrm.z) < 0.9 else Vector((1, 0, 0))
            u = ref.cross(nrm).normalized()
            v = nrm.cross(u).normalized()
        if rotation is not None:
            RR = _rot_matrix(rotation)
            u, v, nrm = RR @ u, RR @ v, RR @ nrm
        R = Matrix((u, v, nrm)).transposed()
        c = Vector(center)
        # build backing box aligned with the plane basis (local X=u, Y=v, Z=n)
        self.box(c, (width, height, thickness), backing or m, bevel=bevel, rotation=R)
        if border > 0:
            for sign in (-1, 1):
                self.box(c + u * sign * (width / 2 - border * 0.5) + nrm * (thickness * 0.55),
                         (border * 2, height, thickness * 0.5), backing or m, rotation=R, bevel=bevel * 0.6)
                self.box(c + v * sign * (height / 2 - border * 0.5) + nrm * (thickness * 0.55),
                         (width, border * 2, thickness * 0.5), backing or m, rotation=R, bevel=bevel * 0.6)
        self.plane(c + nrm * (thickness * 0.5 + 0.0015), width, height, m, normal=nrm, uv_rect=uv_rect)


# ----------------------------------------------------------------------------
# objects, hierarchy, export
# ----------------------------------------------------------------------------
def clear_scene():
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in list(bpy.data.meshes):
        if block.users == 0:
            bpy.data.meshes.remove(block)
    for block in list(bpy.data.curves):
        if block.users == 0:
            bpy.data.curves.remove(block)
    # purge orphan images? keep loaded textures for reuse
    for col in list(bpy.data.collections):
        if col.users == 0:
            bpy.data.collections.remove(col)
    _image_cache.clear()
    ensure_materials()


def make_empty(name, parent=None, location=(0, 0, 0), rotation=None, scale=(1, 1, 1)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.empty_display_size = 0.3
    if parent is not None:
        obj.parent = parent
        obj.matrix_parent_inverse = Matrix.Identity(4)
    obj.location = location
    if rotation is not None:
        if isinstance(rotation, Quaternion):
            obj.rotation_mode = "QUATERNION"
            obj.rotation_quaternion = rotation
        else:
            obj.rotation_euler = rotation
    obj.scale = scale
    return obj


def make_object(name, mb, parent=None, location=(0, 0, 0), rotation=None, add_bevel_mod=False):
    """Turn a MeshBuilder into a Blender mesh object. rotation may be Euler or Quaternion."""
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(mb.verts, [], mb.faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    for mname in mb.mat_names:
        mesh.materials.append(mat(mname))
    for poly, mi, sm, fuv in zip(mesh.polygons, mb.face_mats, mb.smooths, mb.uvs):
        poly.material_index = mi
        poly.use_smooth = sm
        for li, (u, v) in zip(poly.loop_indices, fuv):
            uv.data[li].uv = (u, v)
    mesh.validate(verbose=False)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
        obj.matrix_parent_inverse = Matrix.Identity(4)
    obj.location = location
    if rotation is not None:
        if isinstance(rotation, Quaternion):
            obj.rotation_mode = "QUATERNION"
            obj.rotation_quaternion = rotation
        else:
            obj.rotation_euler = rotation
    return obj


def export_glb(filepath, embed_metadata=None):
    """Export the whole current scene as a binary glTF (Y-up, embedded textures)."""
    filepath = str(filepath)
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        use_selection=False,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_keep_originals=False,
        export_cameras=False,
        export_lights=False,
        export_extras=True,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        export_vertex_color="NONE",
        export_attributes=False,
        export_draco_mesh_compression_enable=False,
    )
    print("EXPORTED", filepath, os.path.getsize(filepath))


def save_blend(name):
    path = SOURCE / f"{name}.blend"
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    print("SAVED BLEND", path)
    return path


def setup_cycles(samples=96, width=1600, height=1000, transparent=False):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.025
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 3
    scene.cycles.transmission_bounces = 4
    scene.cycles.transparent_max_bounces = 8
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = transparent
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 25
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.0
    scene.render.threads_mode = "AUTO"
    scene.render.use_persistent_data = False
    return scene
