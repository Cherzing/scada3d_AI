"""Third-pass, photo-referenced models of the three on-site TUSK AGVs.

Vehicle family / envelope (W x L x H, mm) taken from the DIMENSION_LINEAR
entities in tutorial/AGV/AGVShape/AGV图块.dwg and cross-checked with the
supplied site photos and videos:

  C10    1147.5 x 1035 x 255.8   pearl-white low platform, exposed wheels,
                                  turntable + floating graphite tool deck
  E10TC  1283.55 x 1069 x 169.5  ultra-low cobalt comb-fork AGV
  E10TH  1394 x 1102 x 1880.4    cobalt comb-fork base + single tall lift mast

Root = ground centre, +X forward.  Vehicle numbers are added at runtime by the
Three.js number atlas and are therefore intentionally not baked into the GLB.
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector, Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_lib as L
import agv_forge as F

TEX = L.TEX
PI = math.pi

TARGETS = {
    "agv_c10": (1.1475, 1.035, 0.2558),
    "agv_e10tc": (1.28355, 1.069, 0.1695),
    "agv_e10th": (1.394, 1.102, 1.8804),
}


# ---------------------------------------------------------------------------
# materials
# ---------------------------------------------------------------------------
def _agv_image(fname, non_color=False):
    img = bpy.data.images.get(fname) or bpy.data.images.load(str(TEX / fname), check_existing=True)
    try:
        img.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    except Exception:
        pass
    return img


def _node_image(nt, fname, x=-520, y=220, non_color=False):
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = _agv_image(fname, non_color)
    n.location = (x, y)
    n.interpolation = "Linear"
    return n


def _set_input(bsdf, name, value):
    try:
        bsdf.inputs[name].default_value = value
    except Exception:
        pass


def ensure_agv_materials():
    defs = {
        "AGVBlue": dict(tex="agv_blue_paint.jpg", metallic=0.12, roughness=0.40),
        "AGVBlueDeep": dict(tex="agv_blue_deep.jpg", metallic=0.25, roughness=0.38),
        "AGVWhite": dict(tex="agv_pearl_white.jpg", metallic=0.02, roughness=0.28),
        "AGVGraphite": dict(tex="agv_graphite.jpg", metallic=0.18, roughness=0.46),
        "AGVDeck": dict(tex="agv_deck.jpg", normal="agv_deck_normal.jpg", normal_strength=0.38,
                        metallic=0.02, roughness=0.76),
        "AGVAluminum": dict(tex="agv_aluminum.jpg", metallic=0.92, roughness=0.26),
        "AGVRim": dict(tex="agv_aluminum.jpg", metallic=0.28, roughness=0.44),
        "AGVRubber": dict(tex="agv_rubber.jpg", metallic=0.0, roughness=0.82),
        "AGVTyre": dict(tex="agv_rubber.jpg", normal="agv_tyre_normal.jpg", normal_strength=0.6,
                        metallic=0.0, roughness=0.78),
        "AGVPocket": dict(flat=(0.014, 0.015, 0.016), metallic=0.25, roughness=0.58),
        "AGVGlass": dict(flat=(0.004, 0.006, 0.009), metallic=0.3, roughness=0.055),
        "AGVRed": dict(flat=(0.52, 0.011, 0.008), metallic=0.0, roughness=0.24),
        "AGVBrass": dict(flat=(0.52, 0.34, 0.075), metallic=0.95, roughness=0.28),
        "AGVLedGreen": dict(flat=(0.025, 0.45, 0.10), metallic=0.0, roughness=0.16,
                            emission=(0.06, 1.0, 0.20), emission_strength=6.0),
        "AGVLedCyan": dict(flat=(0.01, 0.34, 0.48), metallic=0.0, roughness=0.16,
                          emission=(0.05, 0.82, 1.0), emission_strength=5.2),
        "AGVLedRed": dict(flat=(0.55, 0.012, 0.006), metallic=0.0, roughness=0.16,
                         emission=(1.0, 0.08, 0.02), emission_strength=5.0),
        "AGVLedAmber": dict(flat=(0.55, 0.25, 0.01), metallic=0.0, roughness=0.16,
                           emission=(1.0, 0.42, 0.02), emission_strength=4.5),
        "AGVHMI": dict(tex="agv_hmi.jpg", metallic=0.0, roughness=0.13),
        "AGVHWPlate": dict(tex="agv_e10_front_plate.png", alpha_tex=True, metallic=0.0, roughness=0.36),
        "AGVC10Decal": dict(tex="agv_c10_side.png", alpha_tex=True, metallic=0.0, roughness=0.36),
        "AGVE10TCDecal": dict(tex="agv_e10tc_side.png", alpha_tex=True, metallic=0.0, roughness=0.35),
        "AGVE10THDecal": dict(tex="agv_e10th_side.png", alpha_tex=True, metallic=0.0, roughness=0.35),
        "AGVWarn": dict(tex="agv_warn_triangle.png", alpha_tex=True, metallic=0.0, roughness=0.42),
        "AGVTusk": dict(tex="agv_mark_tusk.jpg", metallic=0.08, roughness=0.42),
        "AGVBadgeC10": dict(tex="agv_badge_c10.jpg", metallic=0.03, roughness=0.4),
    }
    for name, d in defs.items():
        old = bpy.data.materials.get(name)
        if old:
            bpy.data.materials.remove(old)
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        b = nt.nodes.get("Principled BSDF")
        _set_input(b, "Metallic", d.get("metallic", 0.0))
        _set_input(b, "Roughness", d.get("roughness", 0.5))
        if d.get("tex"):
            n = _node_image(nt, d["tex"])
            nt.links.new(n.outputs["Color"], b.inputs["Base Color"])
            if d.get("alpha_tex"):
                nt.links.new(n.outputs["Alpha"], b.inputs["Alpha"])
        else:
            b.inputs["Base Color"].default_value = (*d.get("flat", (0.5, 0.5, 0.5)), 1.0)
        if d.get("normal"):
            n = _node_image(nt, d["normal"], -520, -330, non_color=True)
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.location = (-220, -300)
            nm.inputs["Strength"].default_value = d.get("normal_strength", 1.0)
            nt.links.new(n.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
        if d.get("emission"):
            _set_input(b, "Emission Color", (*d["emission"], 1.0))
            _set_input(b, "Emission Strength", d.get("emission_strength", 3.0))
        if d.get("alpha_tex"):
            m.surface_render_method = "BLENDED"
            m.blend_method = "BLEND"
            m.use_backface_culling = True
        else:
            m.use_backface_culling = False
        m.diffuse_color = (0.3, 0.35, 0.42, 1.0)


# ---------------------------------------------------------------------------
# generic assembly helpers
# ---------------------------------------------------------------------------
def blank():
    return L.make_empty("Root"), L.MeshBuilder("Body"), L.MeshBuilder("Beacon")


def add_face_decal(mb, origin, normal, width, height, mat, u=0.0, v=0.0, w=0.0012):
    f = F.FaceCanvas("decal")
    f.label(u, v, w, width, height, mat)
    f.append_to(mb, origin, normal)


def add_face_panel(mb, origin, normal, u, v, du, dv, thickness, mat, bevel=0.005):
    f = F.FaceCanvas("panel")
    f.rounded_panel(u, v, 0.0, du, dv, thickness, mat, bevel=bevel)
    f.append_to(mb, origin, normal)


def finish(name, root, body, beacon):
    allv = body.verts + beacon.verts
    mn = [min(v[i] for v in allv) for i in range(3)]
    mx = [max(v[i] for v in allv) for i in range(3)]
    dx = -(mn[0] + mx[0]) / 2
    dy = -(mn[1] + mx[1]) / 2
    dz = -mn[2]
    body.verts = [(v[0] + dx, v[1] + dy, v[2] + dz) for v in body.verts]
    beacon.verts = [(v[0] + dx, v[1] + dy, v[2] + dz) for v in beacon.verts]
    span = (mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])
    target = TARGETS[name]
    # The DWG envelope is the contract. Independent correction is tiny (<1%)
    # because every part is already dimensioned off the same envelope.
    root.scale = (target[0] / span[0], target[1] / span[1], target[2] / span[2])
    L.make_object("Body", body, parent=root)
    L.make_object("Beacon", beacon, parent=root)
    glb = L.MODELS / f"{name}.glb"
    L.export_glb(glb)
    L.save_blend(name)
    tris = sum(len(f) - 2 for f in body.faces) + sum(len(f) - 2 for f in beacon.faces)
    print("AGV_STATS", name, "tris", tris, "verts", len(allv),
          "span", tuple(round(x, 4) for x in span),
          "scale", tuple(round(x, 5) for x in root.scale),
          "mats", len(set(body.mat_names + beacon.mat_names)))
    return glb


def lathe_y(mb, rings, mats, smooth=True):
    """Loft rings expressed as lists of (x,y,z), connected around Y."""
    n = len(rings[0])
    verts = [(float(p[0]), float(p[1]), float(p[2])) for ring in rings for p in ring]
    base = len(mb.verts)
    mb.verts.extend(verts)
    mi = mb._mi(mats)
    for k in range(len(rings) - 1):
        a = k * n
        b = (k + 1) * n
        for i in range(n):
            j = (i + 1) % n
            f = (a + i, a + j, b + j, b + i)
            mb.faces.append(tuple(base + q for q in f))
            mb.face_mats.append(mi)
            p = [verts[q] for q in f]
            mb.uvs.append([(p[q][0] * 1.8 + p[q][1] * 0.7, p[q][2] * 1.8) for q in range(4)])
            mb.smooths.append(smooth)
    # side caps of the lathe
    for k, sign in ((0, -1), (len(rings) - 1, 1)):
        cap_base = len(mb.verts)
        mb.verts.extend(verts[k * n:(k + 1) * n])
        for i in range(1, n - 1):
            f = (cap_base, cap_base + i, cap_base + i + 1) if sign > 0 else (cap_base, cap_base + i + 1, cap_base + i)
            mb.faces.append(f)
            mb.face_mats.append(mi)
            mb.uvs.append([(0, 0), (1, 0), (0.5, 1)])
            mb.smooths.append(False)


def add_wheel(mb, cx, cy, cz, R, width, side, detailed=True):
    """Tyre with rounded shoulders, tread sipes, alloy rim and 5 lug bolts."""
    # tyre body: seven rings across the width
    profile = [(-0.5, 0.78), (-0.46, 0.94), (-0.34, 0.995), (0.0, 1.0),
               (0.34, 0.995), (0.46, 0.94), (0.5, 0.78)]
    rings = []
    for t, rf in profile:
        y = cy + t * width
        ring = [(cx + R * rf * math.cos(2 * PI * i / 24), y, cz + R * rf * math.sin(2 * PI * i / 24))
                for i in range(24)]
        rings.append(ring)
    lathe_y(mb, rings, "AGVTyre")
    fy = cy + side * (width * 0.5)
    # Tread detail is carried by the AGVTyre normal map; only alternating
    # shoulder blocks are modelled so the silhouette reads as a chunky
    # pneumatic tyre without spending 6k triangles per vehicle.
    if detailed:
        for i in range(14):
            a = 2 * PI * i / 14
            for k, yy in enumerate((-width * 0.22, width * 0.22)):
                aa = a + (k % 2) * PI / 14
                rr = R * 0.996
                pos = (cx + rr * math.cos(aa), cy + yy, cz + rr * math.sin(aa))
                mb.box(pos, (0.0055, width * 0.30, 0.013), "AGVTyre",
                       bevel=0.0015, bevel_segs=1, rotation=(0, -aa, 0), uv_scale=2.0)
        for i in range(10):
            a = 2 * PI * i / 10
            for sgn in (-1, 1):
                pos = (cx + R * 0.925 * math.cos(a), cy + sgn * width * 0.43, cz + R * 0.925 * math.sin(a))
                mb.box(pos, (0.012, width * 0.10, 0.010), "AGVTyre",
                       bevel=0.002, bevel_segs=1, rotation=(0, -a, 0))
    # visible outer sidewall / bead
    side_y = fy + side * 0.0008
    mb.cylinder((cx, side_y, cz), R * 0.78, 0.004, "AGVTyre", axis="Y", segments=32, bevel=0.003)
    mb.cylinder((cx, side_y + side * 0.002, cz), R * 0.685, 0.006, "AGVRim", axis="Y", segments=32, bevel=0.003)
    mb.cylinder((cx, side_y + side * 0.005, cz), R * 0.61, 0.007, "AGVRim", axis="Y", segments=32, bevel=0.004,
                r_top=R * 0.63)
    # five dark vent holes and five alloy lug bolts
    for i in range(5):
        a = 2 * PI * i / 5 + PI * 0.22
        hx = cx + R * 0.40 * math.cos(a)
        hz = cz + R * 0.40 * math.sin(a)
        mb.cylinder((hx, side_y + side * 0.010, hz), R * 0.10, 0.004, "AGVPocket", axis="Y", segments=12)
        bx = cx + R * 0.19 * math.cos(a + 0.3)
        bz = cz + R * 0.19 * math.sin(a + 0.3)
        F.hex_bolt(mb, bx, side_y + side * 0.006, bz, r=R * 0.065, h=0.007, mat="AGVRim", axis="Y")
    # centre cap
    mb.cylinder((cx, side_y + side * 0.008, cz), R * 0.245, 0.008, "AGVGraphite", axis="Y", segments=24, bevel=0.002)
    mb.cylinder((cx, side_y + side * 0.013, cz), R * 0.145, 0.005, "AGVAluminum", axis="Y", segments=20, bevel=0.001)
    mb.cylinder((cx, side_y + side * 0.017, cz), R * 0.075, 0.004, "AGVGraphite", axis="Y", segments=16)


def arch_lip(mb, cx, cz, y, radius, mat, thickness=0.006, width=0.007, sides=6):
    pts = []
    for i in range(17):
        a = PI * 0.03 + (PI * 0.94) * i / 16.0
        pts.append((cx + radius * math.cos(a), y, cz + radius * math.sin(a)))
    mb.tube(pts, thickness, mat, sides=sides, smooth=True)


# ---------------------------------------------------------------------------
# C10 — pearl-white low platform
# ---------------------------------------------------------------------------
def build_c10():
    L.clear_scene()
    ensure_agv_materials()
    root, b, leds = blank()

    L_HALF = 0.57375
    W_HALF = 0.5175
    TOP = 0.2558

    # black underbody pan and rubber rocker
    F.extrude_xy(b, F.rrect(1.060, 0.930, 0.195, 8), 0.019, 0.060, "AGVGraphite", bevel=0.010, bevel_segs=2)
    F.extrude_xy(b, F.rrect(1.118, 0.992, 0.245, 9), 0.028, 0.054, "AGVRubber", bevel=0.008, bevel_segs=2)
    # closed rubber lower trim ring (the black lip in the reference photo)
    trim_pts = F.rrect(1.120, 0.996, 0.248, seg=8)
    trim_pts.append(trim_pts[0])
    b.tube([(x, y, 0.045) for x, y in trim_pts], 0.0075, "AGVRubber", sides=8, smooth=True)

    # Pearl-white monocoque: wide shoulders, slab sides (the site C10 has a
    # tall, nearly vertical flank with the wheel arches punched through it),
    # and a soft rolled shoulder into the rotating deck.
    rings = []
    for z, LL, WW, rr in [
        (0.048, 1.066, 0.914, 0.185),
        (0.062, 1.100, 0.960, 0.205),
        (0.080, 1.126, 0.990, 0.225),
        (0.100, 1.142, 1.000, 0.238),
        (0.130, 1.1475, 1.000, 0.238),
        (0.155, 1.1475, 1.000, 0.238),
        (0.176, 1.142, 0.996, 0.245),
        (0.188, 1.120, 0.974, 0.252),
        (0.197, 1.080, 0.922, 0.262),
        (0.2035, 1.020, 0.856, 0.270),
    ]:
        rings.append([(x, y, z) for x, y in F.rrect(LL, WW, rr, 14)])
    F.add_loft(b, rings, "AGVWhite", uv_scale=1.35)

    # crisp black shoulder seam just under the rotating deck
    seam = F.rrect(1.038, 0.874, 0.271, seg=10)
    seam.append(seam[0])
    b.tube([(x, y, 0.205) for x, y in seam], 0.0019, "AGVGraphite", sides=5, smooth=True)

    # four wheels: centre ±300 mm, outer faces at ±517.5 mm
    for sx in (-1, 1):
        for sy in (-1, 1):
            # dark wheel well so the wheel reads as a real opening in the body
            disc_y = sy * 0.4980
            b.cylinder((sx * 0.300, disc_y, 0.079), 0.092, 0.003, "AGVGraphite", axis="Y",
                        segments=32, bevel=0.003)
            b.cylinder((sx * 0.300, disc_y + sy * 0.0018, 0.079), 0.086, 0.002, "AGVPocket", axis="Y",
                        segments=32)
            add_wheel(b, sx * 0.300, sy * 0.4875, 0.079, 0.077, 0.060, sy, detailed=True)
            arch_lip(b, sx * 0.300, 0.079, sy * 0.4975, 0.0905, "AGVGraphite", 0.0028, 0.0040, 6)
            arch_lip(b, sx * 0.300, 0.079, sy * 0.4995, 0.0955, "AGVWhite", 0.0042, 0.0075, 7)
            # two exposed alloy bolts on the brow
            for aa in (PI * 0.22, PI * 0.78):
                F.hex_bolt(b, sx * 0.300 + 0.0955 * math.cos(aa), sy * 0.5020, 0.079 + 0.0955 * math.sin(aa),
                           r=0.0040, h=0.0024, mat="AGVRim", axis="Y")

    # rocker panels between wheels with a subtle jacking seam
    for sy in (-1, 1):
        b.box((0.0, sy * 0.4990, 0.100), (0.33, 0.010, 0.045), "AGVWhite", bevel=0.008, bevel_segs=2)
        b.box((0.0, sy * 0.5042, 0.086), (0.30, 0.0018, 0.0018), "AGVGraphite", bevel=0.0008)
        # rear service hatch and latch
        f = F.FaceCanvas("hatch")
        u0 = -sy * (-0.345)
        f.rounded_panel(u0, 0.121, 0.0, 0.128, 0.086, 0.006, "AGVWhite", bevel=0.005, seg=6)
        f.slot(u0 + 0.006, 0.121, 0.006, 0.027, 0.011, 0.003, "AGVGraphite", bevel=0.0015)
        f.append_to(b, (0.0, sy * 0.5010, 0.0), (0, sy, 0))
        # lower cooling louvres near the rear quarter
        f = F.FaceCanvas("louvres")
        for k in range(3):
            f.slot(-sy * -0.445, 0.096 + k * 0.011, 0.0, 0.052, 0.0045, 0.003, "AGVGraphite")
        f.append_to(b, (0.0, sy * 0.4930, 0.0), (0, sy, 0))

    # front / rear vertical cyan signature lamps
    for sx in (-1, 1):
        for sy in (-1, 1):
            f = F.FaceCanvas("lamp")
            f.rounded_panel(0.0, 0.0, 0.0, 0.030, 0.086, 0.006, "AGVGraphite", bevel=0.005, seg=5)
            f.label(0.0, 0.0, 0.0065, 0.012, 0.056, "AGVLedCyan")
            x = sx * 0.5585
            f.append_to(b, (x, sy * 0.292, 0.139), (sx, 0, 0))
            # now put the actual emissive plane into the beacon mesh at the same place
            g = F.FaceCanvas("led")
            g.label(0.0, 0.0, 0.0, 0.0115, 0.054, "AGVLedCyan")
            g.append_to(leds, (x + sx * 0.0078, sy * 0.292, 0.139), (sx, 0, 0))

    # emergency stop mushrooms: front and rear corners, both sides
    for sx in (-1, 1):
        for sy in (-1, 1):
            x = sx * 0.5545
            y = sy * 0.365
            z = 0.111
            b.cylinder((x, y, z), 0.021, 0.010, "AGVGraphite", axis="X", segments=24, bevel=0.002)
            b.cylinder((x + sx * 0.004, y, z), 0.0175, 0.007, "AGVRed", axis="X", segments=24,
                       r_top=0.0155, smooth=True)
            b.cylinder((x + sx * 0.0105, y, z), 0.0115, 0.004, "AGVRed", axis="X", segments=20)
            b.cylinder((x + sx * 0.0125, y, z), 0.0050, 0.002, "AGVRim", axis="X", segments=12)

    # front right navigation LiDAR, under the deck overhang
    px, py = 0.205, -0.352
    b.box((px, py, 0.205), (0.108, 0.108, 0.008), "AGVGraphite", bevel=0.009, bevel_segs=2)
    b.cylinder((px, py, 0.213), 0.050, 0.009, "AGVGraphite", axis="Z", segments=32, bevel=0.002)
    b.cylinder((px, py, 0.221), 0.044, 0.011, "AGVGlass", axis="Z", segments=32, r_top=0.041)
    b.cylinder((px, py, 0.228), 0.043, 0.006, "AGVRubber", axis="Z", segments=32, r_top=0.048,
               bevel=0.0015)
    b.cylinder((px, py, 0.2315), 0.031, 0.005, "AGVGlass", axis="Z", segments=24)
    b.cylinder((px, py, 0.2355), 0.013, 0.003, "AGVRim", axis="Z", segments=16)

    # flat front panel details (diagnostic / connector bank)
    for sy in (-1, 1):
        f = F.FaceCanvas("diag")
        f.rounded_panel(0.0, 0.0, 0.0, 0.112, 0.092, 0.007, "AGVWhite", bevel=0.009, seg=8)
        # 3 x 2 round sensor plugs
        for ix, uu in enumerate((-0.026, 0.0, 0.026)):
            for iy, vv in enumerate((-0.018, 0.014)):
                f.disc(uu, vv, 0.007, 0.0072, 0.0035, "AGVWhite", seg=16)
                f.disc(uu, vv, 0.0105, 0.0042, 0.0012, "AGVRim", seg=12)
        for k, mm in enumerate(("AGVLedRed", "AGVLedGreen", "AGVLedGreen", "AGVLedGreen")):
            f.disc(-0.037 + k * 0.0105, 0.036, 0.007, 0.0026, 0.0020, mm, seg=10)
        f.append_to(b, (0.5545, sy * 0.170, 0.118), (1, 0, 0))
        # black oval service port with metal connector
        g = F.FaceCanvas("port")
        g.rounded_panel(0.0, 0.0, 0.0, 0.060, 0.116, 0.006, "AGVGraphite", bevel=0.011, seg=8)
        g.disc(0.0, 0.030, 0.006, 0.015, 0.004, "AGVRim", seg=20)
        g.disc(0.0, 0.030, 0.010, 0.008, 0.0025, "AGVGlass", seg=16)
        g.disc(0.0, -0.025, 0.006, 0.018, 0.009, "AGVAluminum", seg=20, r_top=0.016)
        g.disc(0.0, -0.025, 0.015, 0.012, 0.004, "AGVGraphite", seg=16)
        g.append_to(b, (0.5545, sy * 0.340, 0.086), (1, 0, 0))

    # side control panel ahead of the front wheel (six white plugs + status LEDs)
    for sy in (-1, 1):
        origin = (0.405, sy * 0.4805, 0.123)
        n = (0.22, sy * 0.975, 0.0)
        f = F.FaceCanvas("sidebuttons")
        f.rounded_panel(0.0, 0.0, 0.0, 0.100, 0.105, 0.006, "AGVWhite", bevel=0.008, seg=8)
        for ix, uu in enumerate((-0.022, 0.022)):
            for iy, vv in enumerate((-0.032, -0.004, 0.024)):
                f.disc(uu, vv, 0.006, 0.0095, 0.006, "AGVWhite", seg=16, r_top=0.008)
        for k, mm in enumerate(("AGVLedRed", "AGVLedGreen", "AGVLedGreen", "AGVLedGreen")):
            f.disc(-0.030 + k * 0.0195, 0.046, 0.006, 0.0028, 0.0020, mm, seg=10)
        f.append_to(b, origin, n)
        # put the four LEDs in the beacon mesh
        T = F.face_frame(origin, n)
        for k, mm in enumerate(("AGVLedRed", "AGVLedGreen", "AGVLedGreen", "AGVLedGreen")):
            p = T @ Vector((-0.030 + k * 0.0195, 0.0072, 0.046))
            g = F.FaceCanvas("sled")
            g.disc(0.0, 0.0, 0.0, 0.0028, 0.0018, mm, seg=10)
            g.append_to(leds, p, n)

    # The site C10 carries only a small product badge; fleet numbers are applied
    # at runtime on the clean slab side, so no large brand decal is baked here.
    add_face_decal(b, (-0.5705, 0.0, 0.181), (-1, 0, 0), 0.115, 0.026, "AGVBadgeC10", w=0.0010)

    # rear power/data bay
    f = F.FaceCanvas("rearbay")
    f.rounded_panel(0.0, 0.0, 0.0, 0.115, 0.076, 0.008, "AGVGraphite", bevel=0.008, seg=8)
    f.disc(-0.026, 0.0, 0.008, 0.019, 0.008, "AGVAluminum", seg=20, r_top=0.016)
    f.disc(-0.026, 0.0, 0.016, 0.012, 0.003, "AGVGraphite", seg=16)
    for uu in (0.012, 0.037):
        f.disc(uu, 0.0, 0.008, 0.010, 0.007, "AGVRim", seg=16)
        f.disc(uu, 0.0, 0.015, 0.0045, 0.0015, "AGVPocket", seg=12)
    f.append_to(b, (-0.5605, 0.0, 0.118), (-1, 0, 0))

    # ---- turntable / lifting mechanism under the floating deck ----
    b.cylinder((0.0, 0.0, 0.202), 0.312, 0.016, "AGVGraphite", axis="Z", segments=48, bevel=0.005)
    b.cylinder((0.0, 0.0, 0.214), 0.292, 0.008, "AGVRubber", axis="Z", segments=48, bevel=0.003)
    b.cylinder((0.0, 0.0, 0.220), 0.262, 0.008, "AGVRim", axis="Z", segments=48, bevel=0.002)
    b.cylinder((0.0, 0.0, 0.224), 0.236, 0.010, "AGVGraphite", axis="Z", segments=48, bevel=0.002)
    # exposed brass drive gear visible in the gap on the front right
    b.cylinder((0.145, -0.255, 0.214), 0.056, 0.012, "AGVBrass", axis="Z", segments=32,
               bevel=0.0015)
    for k in range(18):
        a = 2 * PI * k / 18
        b.box((0.145 + 0.057 * math.cos(a), -0.255 + 0.057 * math.sin(a), 0.216),
              (0.010, 0.008, 0.011), "AGVBrass", bevel=0.001, rotation=(0, 0, a))
    b.box((0.155, -0.210, 0.211), (0.060, 0.036, 0.018), "AGVGraphite", bevel=0.004)
    b.box((0.212, -0.285, 0.210), (0.014, 0.098, 0.026), "AGVBrass", bevel=0.003)

    # ---- graphite tool deck with genuine recesses ----
    z0 = 0.2265
    ztop = TOP
    outer = F.rrect(0.820, 0.770, 0.100, seg=10)
    holes = []
    # 12 lifting/fixture holes from the DWG top view (r11 mm at these coordinates)
    for x, y in ((-0.300, -0.200), (-0.300, 0.200), (0.300, -0.200), (0.300, 0.200),
                 (-0.149, -0.149), (-0.149, 0.149), (0.149, -0.149), (0.149, 0.149),
                 (-0.210, 0.0), (0.210, 0.0), (0.0, -0.210), (0.0, 0.210)):
        holes.append(F.circle_pts(0.011, x, y, 20))
    # small M4/centring holes
    for x, y in ((0.0, -0.086), (0.0, 0.086), (-0.086, 0.0), (0.086, 0.0),
                 (-0.0235, -0.0235), (-0.0235, 0.0235), (0.0235, -0.0235), (0.0235, 0.0235)):
        holes.append(F.circle_pts(0.0042, x, y, 12))
    # central square lift/locating pocket
    holes.append(F.rrect(0.074, 0.074, 0.006, seg=3))
    F.deck_with_holes(b, outer, holes, z0, ztop, 0.0065, "AGVDeck", ztop - 0.0085, "AGVPocket",
                      uv_scale=2.1)
    # metal floor and mechanism inside the centre square
    b.box((0.0, 0.0, ztop - 0.0072), (0.064, 0.064, 0.0030), "AGVRim", bevel=0.002)
    b.box((0.0, 0.0, ztop - 0.0040), (0.040, 0.040, 0.0028), "AGVAluminum", bevel=0.002)
    b.box((0.0, 0.0, ztop - 0.0017), (0.022, 0.022, 0.0020), "AGVGraphite", bevel=0.001)
    b.box((0.0, 0.0, ztop + 0.0002), (0.006, 0.040, 0.0012), "AGVAluminum", bevel=0.0005)
    b.box((0.0, 0.0, ztop + 0.0002), (0.040, 0.006, 0.0012), "AGVAluminum", bevel=0.0005)
    # countersunk metallic floors in the 12 large holes
    for x, y in ((-0.300, -0.200), (-0.300, 0.200), (0.300, -0.200), (0.300, 0.200),
                 (-0.149, -0.149), (-0.149, 0.149), (0.149, -0.149), (0.149, 0.149),
                 (-0.210, 0.0), (0.210, 0.0), (0.0, -0.210), (0.0, 0.210)):
        b.cylinder((x, y, ztop - 0.0060), 0.0078, 0.0018, "AGVRim", axis="Z", segments=16)
        b.cylinder((x, y, ztop - 0.0046), 0.0036, 0.0012, "AGVPocket", axis="Z", segments=12)
    # four tiny fastener heads near the square (DWG r4 holes)
    for x, y in ((-0.086, 0.0), (0.086, 0.0), (0.0, -0.086), (0.0, 0.086)):
        b.cylinder((x, y, ztop - 0.0060), 0.0030, 0.002, "AGVRim", axis="Z", segments=10)

    return finish("agv_c10", root, b, leds)


def _arc(cx, cy, r, a0, a1, n=10):
    return [(cx + r * math.cos(a0 + (a1 - a0) * i / n), cy + r * math.sin(a0 + (a1 - a0) * i / n))
            for i in range(n + 1)]


def comb_outline(x_rear, x_split, x_tip, width, t_outer, gap, r_rear=0.085, r_tip=0.024,
                 x_slot=-0.305):
    """Single CCW-outline comb deck: solid rear plate + three forward tines.

    Two rounded slots start at x_slot and open through the fork tips.
    """
    top = width / 2.0
    yc = top - t_outer - gap / 2.0
    r_slot = gap / 2.0
    pts = []
    # start on the rear top edge, go forward along the top outer tine
    pts += _arc(x_rear + r_rear, top - r_rear, r_rear, PI / 2, 0.0, 8)[::-1]
    pts += [(x_tip - r_tip, top)]
    pts += _arc(x_tip - r_tip, top - r_tip, r_tip, PI / 2, 0.0, 7)
    pts += [(x_tip, yc + r_slot)]
    # upper slot: walk rearwards, around the closed rear end, then forward on centre tine
    pts += [(x_slot, yc + r_slot)]
    pts += _arc(x_slot, yc, r_slot, PI / 2, 3 * PI / 2, 12)
    pts += [(x_split, yc - r_slot)]
    pts += _arc(x_split - 0.006, yc - r_slot - 0.0, 0.006, 0.0, -PI / 2, 3)
    pts += [(x_split - 0.006, -yc + r_slot)]
    pts += _arc(x_split - 0.006, -yc + r_slot, 0.006, PI / 2, PI, 3)
    pts += [(x_slot, -yc + r_slot)]
    pts += _arc(x_slot, -yc, r_slot, PI / 2, -PI / 2, 12)
    pts += [(x_tip, -yc - r_slot)]
    pts += [(x_tip, -top + r_tip)]
    pts += _arc(x_tip - r_tip, -top + r_tip, r_tip, 0.0, -PI / 2, 7)
    pts += [(x_rear + r_rear, -top)]
    pts += _arc(x_rear + r_rear, -top + r_rear, r_rear, -PI / 2, -PI, 8)
    pts += [(x_rear, top - r_rear)]
    # remove duplicated adjacent points
    clean = []
    for p in pts:
        if not clean or (abs(p[0] - clean[-1][0]) + abs(p[1] - clean[-1][1]) > 1e-7):
            clean.append(p)
    if abs(clean[0][0] - clean[-1][0]) + abs(clean[0][1] - clean[-1][1]) < 1e-7:
        clean.pop()
    return clean


def _comb_side_arc(cx, cy, r, quadrant, z, n=9):
    """Quadrant 0=FR, 1=FL, 2=RL, 3=RR."""
    angles = [(0.0, -PI / 2), (PI / 2, 0.0), (PI, PI / 2), (3 * PI / 2, PI)][quadrant]
    return _arc(cx, cy, r, angles[0], angles[1], n)


def build_e10tc():
    L.clear_scene()
    ensure_agv_materials()
    root, b, leds = blank()

    # ---- ultra-low cobalt chassis ----
    base_L = 1.258
    base_W = 1.040
    # underside skid / battery tray
    F.extrude_xy(b, F.rrect(1.246, 1.028, 0.096, 8), 0.012, 0.049, "AGVGraphite",
                 bevel=0.009, bevel_segs=2)
    # wrap-around rubber base trim
    trim = F.rrect_mod(1.252, 1.046, 0.100, 0.116, seg=8)
    trim.append(trim[0])
    b.tube([(x, y, 0.047) for x, y in trim], 0.0065, "AGVRubber", sides=8, smooth=True)
    # sculpted blue tub
    rings = []
    for z, LL, WW, rr in [
        (0.036, 1.196, 0.964, 0.086),
        (0.046, 1.230, 1.000, 0.094),
        (0.060, 1.246, 1.024, 0.102),
        (0.078, base_L, base_W, 0.106),
        (0.096, 1.250, 1.034, 0.108),
        (0.108, 1.244, 1.026, 0.104),
        (0.114, 1.218, 0.998, 0.098),
        (0.118, 1.178, 0.958, 0.090),
    ]:
        rings.append([(x, y, z) for x, y in F.rrect(LL, WW, rr, 12)])
    F.add_loft(b, rings, "AGVBlue", uv_scale=1.55)
    # crisp dark shadow gap beneath the top deck
    seam = F.rrect_mod(1.170, 0.968, 0.088, 0.104, seg=7)
    seam.append(seam[0])
    b.tube([(x, y, 0.1158) for x, y in seam], 0.0030, "AGVBlueDeep", sides=5, smooth=True)

    # four small hidden wheels, only the contact patch peeks below the skirt
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.cylinder((sx * 0.360, sy * 0.307, 0.036), 0.033, 0.026, "AGVRubber", axis="Y",
                       segments=20, bevel=0.003)

    # ---- graphite comb deck ----
    deck_W = 0.986
    outline = comb_outline(-0.625, 0.315, 0.601, deck_W, 0.216, 0.159, r_rear=0.082, r_tip=0.020,
                           x_slot=-0.302)
    F.extrude_xy(b, outline, 0.1185, 0.1645, "AGVDeck", bevel=0.0060, bevel_segs=2, uv_scale=2.2)
    # service / fixture holes on the deck top (shallow, real recesses)
    hole_positions = [
        (-0.505, 0.390), (-0.505, -0.390), (-0.505, 0.195), (-0.505, -0.195),
        (-0.255, 0.390), (-0.255, -0.390), (-0.255, 0.195), (-0.255, -0.195),
        (0.115, 0.390), (0.115, -0.390), (0.500, 0.390), (0.500, -0.390),
        (-0.150, 0.0), (0.180, 0.0), (0.480, 0.0),
    ]
    for x, y in hole_positions:
        b.cylinder((x, y, 0.1628), 0.0070, 0.0040, "AGVPocket", axis="Z", segments=14)
        b.cylinder((x, y, 0.1634), 0.0042, 0.0020, "AGVGraphite", axis="Z", segments=12)
        b.cylinder((x, y, 0.1654), 0.0025, 0.0010, "AGVRim", axis="Z", segments=10)
    # two shallow anchor pockets at the fork roots
    for y in (0.1975, -0.1975):
        b.box((0.130, y, 0.1625), (0.074, 0.036, 0.006), "AGVGraphite", bevel=0.004)
    # thin machined grip lines on the tines
    for yc in (0.379, -0.379, 0.0):
        for xx in (-0.520, -0.470, -0.420, 0.360, 0.410, 0.460, 0.510):
            b.box((xx, yc, 0.1650), (0.013, 0.052, 0.0012), "AGVRim", bevel=0.0005)
    # dark anti-slip / wear plates at the base of each tine
    for yc in (0.379, -0.379, 0.0):
        b.box((-0.500, yc, 0.1646), (0.070, 0.130, 0.0010), "AGVPocket", bevel=0.001)
    # rear deck identification label and small QR service sticker
    b.box((-0.566, 0.405, 0.1655), (0.060, 0.018, 0.0012), "AGVAluminum", bevel=0.001)
    b.box((-0.566, 0.405, 0.1662), (0.048, 0.013, 0.0008), "AGVGlass", bevel=0.0005)
    b.box((-0.305, -0.440, 0.1655), (0.018, 0.018, 0.0010), "AGVAluminum", bevel=0.0005)
    b.box((-0.305, -0.440, 0.1662), (0.013, 0.013, 0.0005), "AGVPocket", bevel=0.0002)

    # exposed aluminium battery / load floor inside the two slots
    for sy in (-1, 1):
        y = sy * 0.1975
        # brushed aluminium trough floor, clearly visible through the open slots
        b.box((0.150, y, 0.1425), (0.880, 0.149, 0.008), "AGVAluminum",
              bevel=0.003, bevel_segs=2, uv_scale=2.4)
        b.box((0.150, y, 0.1470), (0.780, 0.030, 0.0035), "AGVRim", bevel=0.002)
        for k in range(6):
            F.screw_z(b, -0.230 + k * 0.145, y, 0.1490, r=0.0052, h=0.0022, mat="AGVAluminum")
        # silver stop blocks, kept inside the slot (never proud of the fork tip)
        b.box((0.556, y, 0.1360), (0.044, 0.118, 0.020), "AGVAluminum", bevel=0.004, bevel_segs=2)
        b.box((-0.272, y, 0.1360), (0.034, 0.112, 0.018), "AGVAluminum", bevel=0.003)

    # ---- armoured tip caps on the three tines ----
    outer_y = (deck_W / 2 - 0.108)
    for sy in (-1, 1):
        b.box((0.579, sy * outer_y, 0.1462), (0.060, 0.214, 0.040), "AGVGraphite",
              bevel=0.009, bevel_segs=3)
        # light bar recess + emissive tube at the leading edge
        b.box((0.6072, sy * outer_y, 0.1565), (0.005, 0.160, 0.017), "AGVPocket", bevel=0.002)
        leds.box((0.6098, sy * outer_y, 0.1565), (0.0026, 0.146, 0.0105), "AGVLedGreen",
                 bevel=0.0022, bevel_segs=2)
        # tiny outer-corner vertical marker
        leds.box((0.6095, sy * (outer_y + 0.094), 0.148), (0.0024, 0.0045, 0.022),
                 "AGVLedGreen", bevel=0.0015)
        # small fixing screws on the cap face
        for yy in (outer_y - 0.062, outer_y + 0.062):
            F.screw_z(b, 0.600, sy * yy, 0.1400,
                      r=0.0042, h=0.0020, mat="AGVAluminum", axis="X")
        # rubber bumper lip under the tip
        b.box((0.586, sy * outer_y, 0.1235), (0.038, 0.218, 0.010), "AGVRubber",
              bevel=0.005, bevel_segs=2)

    # centre tine cap with TUSK wordmark
    b.box((0.311, 0.0, 0.1458), (0.048, 0.254, 0.040), "AGVGraphite",
          bevel=0.008, bevel_segs=3)
    add_face_decal(b, (0.3355, 0.0, 0.1490), (1, 0, 0), 0.148, 0.037, "AGVTusk", w=0.0008)
    # amber warning triangle low on the nose
    add_face_decal(b, (0.3358, -0.071, 0.136), (1, 0, 0), 0.019, 0.019, "AGVWarn", w=0.0008)

    # ---- front/rear blue-band identity & hardware ----
    add_face_decal(b, (0.6333, 0.215, 0.083), (1, 0, 0), 0.205, 0.042, "AGVHWPlate", w=0.0010)
    for sx in (-1, 1):
        # dark sensor clusters, tucked toward the centre line
        for sy in (-1, 1):
            f = F.FaceCanvas("sensor")
            f.rounded_panel(0.0, 0.0, 0.0, 0.098, 0.046, 0.004, "AGVGraphite", bevel=0.006, seg=6)
            f.label(0.0, 0.0, 0.0045, 0.056, 0.014, "AGVGlass")
            for uu in (-0.027, 0.027):
                f.disc(uu, -0.017, 0.004, 0.0055, 0.0035, "AGVRim", seg=12)
                f.disc(uu, -0.017, 0.007, 0.0028, 0.0012, "AGVPocket", seg=10)
            f.append_to(b, (sx * 0.6358, sy * 0.235, 0.082), (sx, 0, 0))
        # rear charging / data bay on the -X face
        if sx < 0:
            f = F.FaceCanvas("charge")
            f.rounded_panel(0.0, 0.0, 0.0, 0.115, 0.055, 0.004, "AGVGraphite", bevel=0.007, seg=6)
            f.disc(-0.028, 0.0, 0.004, 0.016, 0.010, "AGVAluminum", seg=20, r_top=0.014)
            f.disc(-0.028, 0.0, 0.014, 0.010, 0.002, "AGVPocket", seg=16)
            f.disc(0.018, 0.0, 0.004, 0.010, 0.008, "AGVRim", seg=16)
            f.append_to(b, (-0.6358, -0.175, 0.082), (-1, 0, 0))

    # emergency stop mushrooms on all four corners of the black tip caps
    for sx in (-1, 1):
        for sy in (-1, 1):
            x = sx * 0.6135
            y = sy * 0.445
            z = 0.1435
            b.cylinder((x, y, z), 0.017, 0.008, "AGVGraphite", axis="X", segments=22)
            b.cylinder((x + sx * 0.0035, y, z), 0.0135, 0.006, "AGVRed", axis="X", segments=22,
                       r_top=0.012, smooth=True)
            b.cylinder((x + sx * 0.008, y, z), 0.0085, 0.003, "AGVRed", axis="X", segments=18)
            b.cylinder((x + sx * 0.0095, y, z), 0.0035, 0.0015, "AGVRim", axis="X", segments=10)

    # ---- side branding + mechanisms ----
    def tc_halfwidth(z):
        # matches the cobalt tub rings above (z: 0.036..0.118)
        for (za, wa), (zb, wb) in zip(
            [(0.036, 0.482), (0.046, 0.500), (0.060, 0.512), (0.078, 0.520),
             (0.096, 0.517), (0.108, 0.513), (0.114, 0.499), (0.118, 0.479)],
            [(0.046, 0.500), (0.060, 0.512), (0.078, 0.520), (0.096, 0.517),
             (0.108, 0.513), (0.114, 0.499), (0.118, 0.479), (0.118, 0.479)],
        ):
            if z <= zb:
                t = (z - za) / max(1e-6, zb - za)
                return wa + (wb - wa) * t
        return 0.479

    for sy in (-1, 1):
        F.curved_band(b, tc_halfwidth, -0.455, -0.255, 0.076, 0.116, "AGVE10TCDecal",
                      side=sy, offset=0.0011, nu=12, nv=4)
        # black lower rocker, side jack points
        b.box((-0.030, sy * 0.519, 0.057), (0.660, 0.005, 0.016), "AGVGraphite",
              bevel=0.003, bevel_segs=1)
        for xx in (-0.470, -0.250, 0.180):
            b.box((xx, sy * 0.5215, 0.058), (0.026, 0.003, 0.009), "AGVRim", bevel=0.001)
        # three thin cooling slots on the rear quarter
        for k in range(3):
            b.box((-0.520, sy * 0.5218, 0.085 + k * 0.0065), (0.052, 0.002, 0.0027),
                  "AGVPocket", bevel=0.0008)

    # ---- green wrap-around corner light pipes ----
    light_r = 0.108
    Lc = 1.246
    Wc = 1.034
    for sx in (-1, 1):
        for sy in (-1, 1):
            cxc = sx * (Lc / 2 - light_r)
            cyc = sy * (Wc / 2 - light_r)
            pts = []
            if sx > 0 and sy < 0:
                pts = _arc(cxc, cyc, light_r, -PI / 2, 0.0, 10)
            elif sx > 0 and sy > 0:
                pts = _arc(cxc, cyc, light_r, 0.0, PI / 2, 10)
            elif sx < 0 and sy > 0:
                pts = _arc(cxc, cyc, light_r, PI / 2, PI, 10)
            else:
                pts = _arc(cxc, cyc, light_r, PI, 3 * PI / 2, 10)
            # housing groove then luminous tube
            groove = [(x, y, 0.0945) for x, y in pts]
            b.tube(groove, 0.0072, "AGVGraphite", sides=7, smooth=True)
            glow = [(x + (x - cxc) * 0.006, y + (y - cyc) * 0.006, 0.0955) for x, y in pts]
            leds.tube(glow, 0.0042, "AGVLedGreen", sides=7, smooth=True)

    # slim green side repeaters near the front corners
    for sy in (-1, 1):
        leds.box((0.315, sy * 0.5218, 0.1095), (0.070, 0.0028, 0.005), "AGVLedGreen", bevel=0.0015)

    return finish("agv_e10tc", root, b, leds)


def _comb_boots_and_skirt(b, leds, Lc, Wc, light_z=0.142):
    """Common E10TH base detailing: rubber trim, corner light pipes, wheels."""
    trim = F.rrect_mod(Lc - 0.034, Wc - 0.014, 0.094, 0.108, seg=8)
    trim.append(trim[0])
    b.tube([(x, y, 0.058) for x, y in trim], 0.0068, "AGVRubber", sides=8, smooth=True)
    # hidden wheels, just proud of the dark skirt
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.cylinder((sx * 0.385, sy * 0.315, 0.040), 0.038, 0.030, "AGVRubber", axis="Y",
                       segments=22, bevel=0.003)
    light_r = 0.104
    for sx in (-1, 1):
        for sy in (-1, 1):
            cxc = sx * (Lc / 2 - light_r)
            cyc = sy * (Wc / 2 - light_r)
            if sx > 0 and sy < 0:
                pts = _arc(cxc, cyc, light_r, -PI / 2, 0.0, 10)
            elif sx > 0 and sy > 0:
                pts = _arc(cxc, cyc, light_r, 0.0, PI / 2, 10)
            elif sx < 0 and sy > 0:
                pts = _arc(cxc, cyc, light_r, PI / 2, PI, 10)
            else:
                pts = _arc(cxc, cyc, light_r, PI, 3 * PI / 2, 10)
            b.tube([(x, y, light_z) for x, y in pts], 0.0076, "AGVGraphite", sides=7, smooth=True)
            leds.tube([(x + (x - cxc) * 0.006, y + (y - cyc) * 0.006, light_z + 0.0012) for x, y in pts],
                      0.0044, "AGVLedGreen", sides=7, smooth=True)


def build_e10th():
    L.clear_scene()
    ensure_agv_materials()
    root, b, leds = blank()
    base_L = 1.360
    base_W = 1.052
    deck_W = 1.020
    mx = -0.430

    # ---- lower chassis ----
    F.extrude_xy(b, F.rrect(1.348, 1.040, 0.096, 8), 0.010, 0.052, "AGVGraphite",
                 bevel=0.009, bevel_segs=2)
    # black side skirt + jacking rail
    F.extrude_xy(b, F.rrect_mod(1.360, 1.058, 0.100, 0.112, seg=8), 0.047, 0.075,
                 "AGVGraphite", bevel=0.010, bevel_segs=2)
    rings = []
    for z, LL, WW, rr in [
        (0.064, 1.324, 1.014, 0.086),
        (0.078, 1.348, 1.040, 0.094),
        (0.094, 1.360, 1.052, 0.100),
        (0.124, 1.360, 1.052, 0.102),
        (0.148, 1.354, 1.046, 0.100),
        (0.162, 1.330, 1.018, 0.094),
        (0.170, 1.286, 0.972, 0.086),
    ]:
        rings.append([(x, y, z) for x, y in F.rrect(LL, WW, rr, 12)])
    F.add_loft(b, rings, "AGVBlue", uv_scale=1.55)
    _comb_boots_and_skirt(b, leds, 1.360, 1.052, 0.151)

    # ---- blue comb deck ----
    outline = comb_outline(-0.660, 0.282, 0.618, deck_W, 0.214, 0.156, r_rear=0.078,
                           r_tip=0.020, x_slot=-0.335)
    F.extrude_xy(b, outline, 0.174, 0.205, "AGVBlue", bevel=0.007, bevel_segs=2, uv_scale=2.1)
    # crisp seam along the deck top edge (deeper blue)
    seam = F.rrect_mod(0.984, 0.984, 0.076, 0.094, seg=7, cx=(-0.660 + 0.282) / 2.0)
    seam.append(seam[0])
    b.tube([(x, y, 0.2053) for x, y in seam], 0.0021, "AGVBlueDeep", sides=5, smooth=True)
    # recessed battery / controller hatch in the rear deck: raised rim + lower floor
    rim = F.rrect(0.300, 0.250, 0.020, 5, cx=-0.330)
    rim.append(rim[0])
    b.tube([(x, y, 0.2055) for x, y in rim], 0.0055, "AGVBlue", sides=6, smooth=True)
    inner = F.rrect(0.276, 0.226, 0.014, 5, cx=-0.330)
    b.box((-0.330, 0.0, 0.2005), (0.276, 0.226, 0.0035), "AGVBlueDeep", bevel=0.003, bevel_segs=2)
    b.box((-0.330, 0.0, 0.2028), (0.238, 0.190, 0.0016), "AGVDeck", bevel=0.0012)
    for xx in (-0.430, -0.330, -0.230):
        F.screw_z(b, xx, 0.098, 0.2036, r=0.0045, h=0.0020, mat="AGVRim")
        F.screw_z(b, xx, -0.098, 0.2036, r=0.0045, h=0.0020, mat="AGVRim")
    # shallow anchor pockets and grip lines on tines
    slot_y = 0.218
    tine_y = 0.403
    for y in (slot_y, -slot_y):
        b.box((0.100, y, 0.2052), (0.072, 0.034, 0.002), "AGVBlueDeep", bevel=0.002)
    for yc in (tine_y, -tine_y, 0.0):
        for xx in (-0.545, -0.500, 0.380, 0.430, 0.480):
            b.box((xx, yc, 0.2058), (0.012, 0.048, 0.0008), "AGVBlueDeep", bevel=0.0004)
    # anti-slip wear pads
    for yc in (tine_y, -tine_y, 0.0):
        b.box((-0.520, yc, 0.2055), (0.070, 0.128, 0.0008), "AGVPocket", bevel=0.0008)

    # exposed load / battery floor between tines
    for sy in (-1, 1):
        y = sy * slot_y
        b.box((0.140, y, 0.168), (0.900, 0.140, 0.006), "AGVAluminum",
              bevel=0.004, bevel_segs=2, uv_scale=2.4)
        b.box((0.150, y, 0.172), (0.800, 0.030, 0.003), "AGVRim", bevel=0.002)
        for k in range(5):
            F.screw_z(b, -0.140 + k * 0.155, y, 0.175, r=0.005, h=0.002, mat="AGVAluminum")
        b.box((0.604, y, 0.176), (0.040, 0.112, 0.016), "AGVAluminum", bevel=0.004)

    # ---- armoured corner caps (black) ----
    outer_y = (deck_W / 2 - 0.107)
    for sy in (-1, 1):
        b.box((0.588, sy * outer_y, 0.190), (0.068, 0.214, 0.040), "AGVGraphite",
              bevel=0.010, bevel_segs=3)
        b.box((0.6225, sy * outer_y, 0.200), (0.006, 0.166, 0.014), "AGVPocket", bevel=0.002)
        leds.box((0.6255, sy * outer_y, 0.200), (0.0026, 0.150, 0.008), "AGVLedGreen",
                 bevel=0.0018)
        b.box((0.586, sy * outer_y, 0.163), (0.044, 0.224, 0.010), "AGVRubber",
              bevel=0.004, bevel_segs=2)
        # side vertical marker
        leds.box((0.622, sy * (outer_y + 0.096), 0.190), (0.0024, 0.004, 0.022),
                 "AGVLedGreen", bevel=0.0012)
        # red e-stop on front cap face
        b.cylinder((0.6235, sy * (outer_y - 0.055), 0.186), 0.017, 0.006,
                   "AGVGraphite", axis="X", segments=22)
        b.cylinder((0.6270, sy * (outer_y - 0.055), 0.186), 0.013, 0.005,
                   "AGVRed", axis="X", segments=22, r_top=0.0115)
        b.cylinder((0.6305, sy * (outer_y - 0.055), 0.186), 0.0075, 0.0025,
                   "AGVRed", axis="X", segments=16)
    # central TUSK tip cap
    b.box((0.2865, 0.0, 0.1895), (0.050, 0.252, 0.038), "AGVGraphite",
          bevel=0.009, bevel_segs=3)
    add_face_decal(b, (0.3120, 0.0, 0.1915), (1, 0, 0), 0.145, 0.035, "AGVTusk", w=0.0008)

    # ---- lower blue deck details / labels ----
    add_face_decal(b, (0.6820, 0.215, 0.121), (1, 0, 0), 0.195, 0.040, "AGVHWPlate", w=0.0010)
    add_face_decal(b, (-0.6822, -0.150, 0.121), (-1, 0, 0), 0.195, 0.040, "AGVHWPlate", w=0.0010)
    def th_halfwidth(z):
        for (za, wa), (zb, wb) in zip(
            [(0.064, 0.507), (0.078, 0.520), (0.094, 0.526), (0.124, 0.526),
             (0.148, 0.523), (0.162, 0.509), (0.170, 0.486)],
            [(0.078, 0.520), (0.094, 0.526), (0.124, 0.526), (0.148, 0.523),
             (0.162, 0.509), (0.170, 0.486), (0.170, 0.486)],
        ):
            if z <= zb:
                t = (z - za) / max(1e-6, zb - za)
                return wa + (wb - wa) * t
        return 0.486

    for sy in (-1, 1):
        F.curved_band(b, th_halfwidth, -0.435, -0.185, 0.112, 0.168, "AGVE10THDecal",
                      side=sy, offset=0.0011, nu=14, nv=5)
        b.box((-0.070, sy * 0.525, 0.086), (0.560, 0.005, 0.014), "AGVGraphite",
              bevel=0.0025, bevel_segs=1)
        # battery access hatch on the rear quarter (clear of the brand strip)
        f = F.FaceCanvas("battery")
        f.rounded_panel(0.0, 0.0, 0.0, 0.130, 0.046, 0.003, "AGVBlueDeep", bevel=0.005, seg=6)
        for uu in (-0.048, 0.048):
            f.slot(uu, 0.0, 0.003, 0.022, 0.009, 0.002, "AGVRim", bevel=0.001)
        f.append_to(b, (-0.596, sy * 0.5136, 0.120), (0, sy, 0))

    # front/rear sensor clusters
    for sx in (-1, 1):
        for sy in (-1, 1):
            f = F.FaceCanvas("sensor")
            f.rounded_panel(0.0, 0.0, 0.0, 0.104, 0.050, 0.004, "AGVGraphite", bevel=0.006, seg=6)
            f.label(0.0, 0.0, 0.0045, 0.060, 0.015, "AGVGlass")
            for uu in (-0.030, 0.030):
                f.disc(uu, -0.018, 0.004, 0.0058, 0.0035, "AGVRim", seg=12)
                f.disc(uu, -0.018, 0.007, 0.0028, 0.0012, "AGVPocket", seg=10)
            f.append_to(b, (sx * 0.680, sy * 0.235, 0.118), (sx, 0, 0))

    # ---- mast ----
    rail_y = 0.111
    rail_bottom = 0.192
    rail_top = 1.706
    # graphite mounting plinth and blue silicone gasket
    b.box((mx, 0.0, 0.194), (0.306, 0.432, 0.030), "AGVGraphite", bevel=0.010, bevel_segs=2)
    b.box((mx, 0.0, 0.211), (0.260, 0.384, 0.010), "AGVBlueDeep", bevel=0.006, bevel_segs=2)
    for sx in (-1, 1):
        for sy in (-1, 1):
            F.hex_bolt(b, mx + sx * 0.118, sy * 0.176, 0.208, r=0.010, h=0.006, mat="AGVAluminum")
    # blue lower boots: two cast uprights + bridge, the unmistakable 'U'
    for sy in (-1, 1):
        b.box((mx, sy * 0.111, 0.355), (0.138, 0.108, 0.290), "AGVBlue",
              bevel=0.015, bevel_segs=3)
        b.box((mx, sy * 0.111, 0.255), (0.164, 0.136, 0.078), "AGVBlue",
              bevel=0.016, bevel_segs=3)
        # inner dark shadow reveal
        b.box((mx + 0.050, sy * 0.111, 0.370), (0.050, 0.064, 0.240), "AGVBlueDeep",
              bevel=0.008, bevel_segs=2)
    b.box((mx, 0.0, 0.252), (0.140, 0.318, 0.065), "AGVBlue", bevel=0.014, bevel_segs=3)
    # bolt row and reset button on the blue boot
    for yy in (-0.110, -0.066, -0.022, 0.022, 0.066, 0.110):
        F.hex_bolt(b, mx + 0.071, yy, 0.262, r=0.0052, h=0.0030, mat="AGVRim", axis="X")
    b.cylinder((mx + 0.075, 0.158, 0.310), 0.018, 0.008, "AGVGraphite", axis="X", segments=20)
    b.cylinder((mx + 0.079, 0.158, 0.310), 0.012, 0.006, "AGVRed", axis="X", segments=20,
               r_top=0.0105)
    b.cylinder((mx + 0.084, 0.158, 0.310), 0.005, 0.002, "AGVRim", axis="X", segments=12)

    # rails: deep graphite channels with steel guide faces
    for sy in (-1, 1):
        y = sy * rail_y
        # Main rail is one deep charcoal extrusion (as on the real E10TH), not a
        # cluster of chrome tubes. Two dark side cheeks frame the sheet-metal web.
        for dx in (-0.043, 0.043):
            b.box((mx + dx, y, (rail_bottom + rail_top) / 2.0), (0.020, 0.098, rail_top - rail_bottom),
                  "AGVGraphite", bevel=0.005, bevel_segs=2)
        b.box((mx - 0.050, y, (rail_bottom + rail_top) / 2.0), (0.020, 0.092, rail_top - rail_bottom),
              "AGVGraphite", bevel=0.003, bevel_segs=1)
        b.box((mx, y, (rail_bottom + rail_top) / 2.0), (0.068, 0.062, rail_top - rail_bottom),
              "AGVBlueDeep", bevel=0.003, bevel_segs=1)
        # front face cap + recessed dark centre
        b.box((mx + 0.053, y, (rail_bottom + rail_top) / 2.0), (0.014, 0.080, rail_top - rail_bottom + 0.02),
              "AGVGraphite", bevel=0.004, bevel_segs=2)
        b.box((mx + 0.061, y, (rail_bottom + rail_top) / 2.0 - 0.005), (0.004, 0.050, rail_top - rail_bottom - 0.06),
              "AGVAluminum", bevel=0.002, bevel_segs=1)
        # two vertical machined grooves
        for yy in (-0.025, 0.025):
            b.box((mx + 0.0625, y + yy, 0.93), (0.0018, 0.005, 1.38), "AGVGraphite",
                  bevel=0.0008)
        # linear rail with fixings on the front
        b.box((mx + 0.0655, y, 1.055), (0.006, 0.024, 1.20), "AGVAluminum",
              bevel=0.0025, bevel_segs=2)
        for k in range(12):
            z = 0.492 + k * 0.102
            b.cylinder((mx + 0.0690, y, z), 0.0040, 0.0020, "AGVGraphite", axis="X", segments=8)
        # rear cable channel / cover strip
        b.box((mx - 0.057, y, 0.930), (0.010, 0.052, 1.34), "AGVBlueDeep",
              bevel=0.003, bevel_segs=2)

    # Closed inner column between the rails (the real E10TH has a shrouded mast,
    # not an exposed chain): soft blue-deep panel with a graphite centre strip.
    b.box((mx, 0.0, (rail_bottom + rail_top) / 2.0), (0.050, 0.150, rail_top - rail_bottom - 0.06),
          "AGVBlueDeep", bevel=0.004, bevel_segs=2)
    b.box((mx + 0.024, 0.0, (rail_bottom + rail_top) / 2.0), (0.008, 0.104, rail_top - rail_bottom - 0.12),
          "AGVGraphite", bevel=0.002, bevel_segs=1)
    # Energy chain is routed behind the mast so it never crosses the HMI face
    for k in range(22):
        z = 0.40 + k * 0.056
        b.box((mx - 0.072, 0.0, z), (0.026, 0.052, 0.020), "AGVRubber",
              bevel=0.005, bevel_segs=2)
        b.box((mx - 0.087, 0.0, z), (0.004, 0.040, 0.010), "AGVGraphite",
              bevel=0.0015)
    # two round pneumatic / cable hoses tucked behind the mast
    b.tube([(mx - 0.098, 0.040, 0.25), (mx - 0.101, 0.045, 0.64),
            (mx - 0.102, 0.043, 1.06), (mx - 0.098, 0.038, 1.43),
            (mx - 0.090, 0.030, 1.66)], 0.0075, "AGVRubber", sides=8, smooth=True)
    b.tube([(mx - 0.100, -0.045, 0.25), (mx - 0.104, -0.050, 0.71),
            (mx - 0.103, -0.048, 1.13), (mx - 0.094, -0.040, 1.58),
            (mx - 0.086, -0.032, 1.69)], 0.0052, "AGVGraphite", sides=7, smooth=True)

    # vertical status light on the +Y rail, red E-stop on -Y rail
    leds.box((mx + 0.0712, 0.111, 1.07), (0.0018, 0.0045, 0.420), "AGVLedGreen",
             bevel=0.0012)
    for sy in (-1, 1):
        b.box((mx + 0.064, sy * 0.112, 0.720), (0.006, 0.016, 0.095), "AGVGraphite",
              bevel=0.002)
        b.box((mx + 0.0665, sy * 0.112, 0.720), (0.0018, 0.007, 0.078), "AGVBlueDeep")
    b.cylinder((mx + 0.075, -0.112, 1.16), 0.020, 0.010, "AGVGraphite", axis="X", segments=22)
    b.cylinder((mx + 0.080, -0.112, 1.16), 0.015, 0.007, "AGVRed", axis="X", segments=22,
               r_top=0.0135)
    b.cylinder((mx + 0.086, -0.112, 1.16), 0.007, 0.0025, "AGVRed", axis="X", segments=16)

    # small HMI terminal high on the mast
    hz = 1.385
    b.box((mx + 0.046, -0.111, hz), (0.054, 0.112, 0.156), "AGVGraphite", bevel=0.011, bevel_segs=3)
    b.box((mx + 0.075, -0.111, hz), (0.015, 0.100, 0.134), "AGVGraphite", bevel=0.009, bevel_segs=3)
    b.plane((mx + 0.0835, -0.111, hz + 0.004), 0.086, 0.098, "AGVHMI", normal="+X")
    for i, mm in enumerate(("AGVLedGreen", "AGVLedAmber", "AGVRim", "AGVRim")):
        disc = F.FaceCanvas("hmi_btn")
        disc.disc(0.0, 0.0, 0.0, 0.0032, 0.0018, mm, seg=10)
        disc.append_to(b, (mx + 0.0832, -0.142 + i * 0.021, hz - 0.058), (1, 0, 0))
    # HMI is mounted on the -Y rail (not floating between the rails)
    b.box((mx + 0.026, -0.111, hz), (0.040, 0.062, 0.075), "AGVRim",
          bevel=0.006, bevel_segs=2)

    # ---- head cap / aluminium collar / sensor ----
    b.box((mx, 0.0, 1.715), (0.176, 0.330, 0.032), "AGVAluminum", bevel=0.010, bevel_segs=2)
    b.box((mx, 0.0, 1.742), (0.170, 0.352, 0.022), "AGVGraphite", bevel=0.005, bevel_segs=2)
    # sculpted cobalt top housing
    F.extrude_xy(b, F.rrect(0.196, 0.470, 0.026, 5), 1.754, 1.839, "AGVBlue",
                 bevel=0.016, bevel_segs=3, uv_scale=1.4, center=(mx, 0.0))
    for sx in (-1, 1):
        # front/back recessed panels with bright green bars
        b.box((mx + sx * 0.0915, 0.0, 1.797), (0.012, 0.342, 0.050), "AGVBlueDeep",
              bevel=0.005, bevel_segs=2)
        leds.box((mx + sx * 0.0985, 0.0, 1.800), (0.0030, 0.300, 0.0165), "AGVLedGreen",
                 bevel=0.0022)
        for yy in (-0.185, 0.185):
            b.cylinder((mx + sx * 0.100, yy, 1.787), 0.0060, 0.0025, "AGVRim",
                       axis="X", segments=10)
        # rubber end caps / handles
        b.box((mx, sx * 0.240, 1.797), (0.146, 0.015, 0.062), "AGVGraphite",
              bevel=0.007, bevel_segs=2)
        b.box((mx, sx * 0.247, 1.797), (0.070, 0.006, 0.016), "AGVRim",
              bevel=0.003, bevel_segs=1)
    # top sensor stack to the exact 1880.4 mm envelope
    b.cylinder((mx, 0.0, 1.846), 0.098, 0.010, "AGVGraphite", axis="Z", segments=32, bevel=0.002)
    b.cylinder((mx, 0.0, 1.857), 0.078, 0.016, "AGVGraphite", axis="Z", segments=28, r_top=0.062)
    b.cylinder((mx, 0.0, 1.870), 0.060, 0.009, "AGVGraphite", axis="Z", segments=28, bevel=0.002)
    b.cylinder((mx, 0.0, 1.8775), 0.040, 0.005, "AGVGlass", axis="Z", segments=24, bevel=0.0015)

    # ---- small lift-carriage shoes visible at the rail bottoms ----
    for sy in (-1, 1):
        b.box((mx + 0.006, sy * 0.112, 0.430), (0.108, 0.138, 0.058), "AGVRim",
              bevel=0.008, bevel_segs=2)
        for zz in (0.418, 0.444):
            b.cylinder((mx + 0.050, sy * 0.178, zz), 0.019, 0.015, "AGVGraphite",
                       axis="Y", segments=20)
            b.cylinder((mx + 0.050, sy * 0.188, zz), 0.0075, 0.004, "AGVRim",
                       axis="Y", segments=14)

    return finish("agv_e10th", root, b, leds)


if __name__ == "__main__":
    build_c10()
    build_e10tc()
    build_e10th()
