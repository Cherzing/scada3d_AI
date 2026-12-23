"""
Hero preview renders, performed by re-importing the *exported* GLBs into clean
Blender scenes (also validating that Three.js will get the same geometry/materials).

Usage:
    blender --background --python blender/render_previews.py -- --shots=crane_single,crane_dual
    blender --background --python blender/render_previews.py -- --draft --shots=crane_single
"""
from __future__ import annotations

import math
import os
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
MODELS = PROJECT / "public" / "models"
OUT = PROJECT / "deliverables" / "asset-previews"
OUT.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# shot definitions (Blender coordinates, metres)
# ---------------------------------------------------------------------------
SHOTS = {
    "crane_single": dict(
        glb="crane_single.glb", camera=(11.8, -25.8, 8.3), target=(0.0, 0.0, 9.55),
        lens=31, span=20.5, power=0.84, exposure=0.05, bg="studio",
        title="SC-01 单立柱巷道堆垛机", sub="19.5 m · single-mast stacker crane",
    ),
    "crane_dual": dict(
        glb="crane_dual.glb", camera=(12.4, -26.4, 8.5), target=(0.0, 0.0, 9.55),
        lens=31, span=20.5, power=0.84, exposure=0.05, bg="studio",
        title="SC-03 双立柱巷道堆垛机", sub="19.5 m · dual-mast stacker crane",
    ),
    "crane_detail": dict(
        glb="crane_dual.glb", camera=(4.55, -5.45, 3.95), target=(0.0, -0.05, 1.88),
        lens=46, span=6.2, power=0.82, exposure=0.02, bg="studio",
        title="SC-03 载货台 / 伸缩货叉", sub="carriage · double-ended telescopic fork detail",
    ),
    "robot_arm": dict(
        glb="robot_arm.glb", camera=(4.7, -6.2, 3.38), target=(0.62, 0.0, 1.63),
        lens=46, span=4.2, power=0.82, exposure=0.04, bg="studio",
        title="HA-410 六轴码垛机械臂", sub="6-axis palletizing robot · original HENGAN artwork",
    ),
    "robot_arm_detail": dict(
        glb="robot_arm.glb", camera=(3.95, -3.15, 3.55), target=(2.15, 0.0, 2.94),
        lens=52, span=2.4, power=0.82, exposure=0.04, bg="studio",
        title="HA-410 腕部与真空夹具", sub="wrist J4–J6 · quick-change vacuum / clamp gripper",
    ),
    "agv_lift": dict(
        glb="agv_lift.glb", camera=(1.85, -2.15, 1.16), target=(0.02, 0.0, 0.31),
        lens=54, span=1.9, power=0.82, exposure=0.04, bg="studio",
        title="AGV-L03 潜伏顶升式 AGV", sub="latent lifting AGV · 1000 kg · 60 mm lift",
    ),
    "agv_mover": dict(
        glb="agv_mover.glb", camera=(2.55, -2.75, 1.42), target=(0.05, 0.0, 0.34),
        lens=54, span=2.5, power=0.82, exposure=0.04, bg="studio",
        title="AGV-M07 辊筒托盘搬运 AGV", sub="roller pallet mover · 1500 kg",
    ),
    "agv_pair": dict(
        glb=None, camera=(3.55, -4.20, 2.25), target=(0.0, 0.08, 0.31),
        lens=50, span=4.4, power=0.84, exposure=0.04, bg="studio",
        title="AGV 车队  /  LIFT + MOVER", sub="same design language · two distinct logistics functions",
        extra_glbs=[("agv_lift.glb", (-0.85, 0.06, 0.0), 0.06), ("agv_mover.glb", (0.35, 0.25, 0.0), -0.14)],
    ),
    "pallet_tissue": dict(
        glb="pallet_tissue.glb", camera=(2.28, -3.12, 1.95), target=(0.0, 0.0, 0.72),
        lens=54, span=2.25, power=0.82, exposure=-0.05, bg="studio",
        title="纸品托盘 · 云感柔肤 / 茶语", sub="tissue cartons · stretch-wrapped export pallet",
    ),
    "pallet_kraft": dict(
        glb="pallet_kraft.glb", camera=(2.28, -3.12, 1.95), target=(0.0, 0.0, 0.75),
        lens=54, span=2.25, power=0.82, exposure=-0.05, bg="studio",
        title="牛皮纸品托盘 · KRAFT", sub="kraft cartons & wrapped paper rolls · stretch film",
    ),
    "pallet_roll": dict(
        glb="pallet_roll.glb", camera=(2.28, -3.12, 1.95), target=(0.0, 0.0, 0.73),
        lens=54, span=2.25, power=0.82, exposure=-0.05, bg="studio",
        title="卷纸托盘 · 大卷纸 / JUMBO ROLL", sub="upright tissue jumbo rolls on timber pallet",
    ),
    "control_cabinet": dict(
        glb="control_cabinet.glb", camera=(2.55, -4.25, 2.10), target=(0.0, 0.0, 1.04),
        lens=49, span=3.0, power=0.84, exposure=0.04, bg="studio",
        title="CP-03 智能立库现场控制柜", sub="floor-standing local control cabinet · HMI",
    ),
    "hmi_pedestal": dict(
        glb="hmi_pedestal.glb", camera=(1.85, -2.95, 1.68), target=(0.04, 0.0, 0.78),
        lens=46, span=2.3, power=0.84, exposure=0.04, bg="studio",
        title="HMI-P02 工位操作终端", sub="stainless HMI pedestal · E-stop · badge reader",
    ),
}


# ---------------------------------------------------------------------------
def srgb(hex_str):
    h = hex_str.lstrip("#")
    vals = [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in vals)


def make_studio_material():
    m = bpy.data.materials.new("StudioCyc")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*srgb("#A6A5A2"), 1.0)
    b.inputs["Roughness"].default_value = 0.68
    b.inputs["Specular IOR Level"].default_value = 0.28
    return m


def build_cyc(cam_pos, target, span):
    """Seamless studio cove: floor sweeping up into a back wall behind the subject."""
    v = Vector((cam_pos[0] - target[0], cam_pos[1] - target[1], 0.0))
    if v.length < 1e-4:
        v = Vector((0, -1, 0))
    v.normalize()
    right = Vector((0, 0, 1)).cross(v).normalized()
    c = Vector((target[0], target[1], 0.0))
    D = max(11.0, span * 3.4)
    R = max(2.4, span * 0.85)
    H = max(16.0, span * 4.4)
    half_w = max(20.0, span * 12.0)
    prof = []
    front = -max(14.0, span * 5.0)
    prof.append((front, 0.0))
    prof.append((D - R, 0.0))
    n_seg = 18
    for i in range(1, n_seg + 1):
        a = (math.pi / 2) * i / n_seg
        prof.append((D - R + R * math.sin(a), R - R * math.cos(a)))
    prof.append((D, H))
    verts = []
    for (d, z) in prof:
        for s in (-half_w, half_w):
            p = c + (-v) * d + right * s + Vector((0, 0, z))
            verts.append((p.x, p.y, p.z))
    faces = []
    for i in range(len(prof) - 1):
        a, b, c_, d_ = i * 2, i * 2 + 1, (i + 1) * 2, (i + 1) * 2 + 1
        faces.append((a, b, d_, c_))
    mesh = bpy.data.meshes.new("StudioCycMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new("StudioCyc", mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(make_studio_material())
    return obj


def add_area_light(name, loc, target, size, power, color=(1, 1, 1)):
    data = bpy.data.lights.new(name, type="AREA")
    data.shape = "DISK"
    data.size = size
    data.energy = power
    data.color = color
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    obj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return obj


def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def setup_studio(cam_pos, target, span, power=1.0, exposure=0.2, bg="studio"):
    scene = bpy.context.scene
    # world
    world = bpy.data.worlds.new("StudioWorld")
    world.use_nodes = True
    wb = world.node_tree.nodes["Background"]
    wb.inputs["Color"].default_value = (*srgb("#8F9498"), 1.0)
    wb.inputs["Strength"].default_value = 0.38
    scene.world = world
    # cove
    build_cyc(cam_pos, target, span)
    # lighting rig
    t = Vector(target)
    cp = Vector(cam_pos)
    v = cp - t
    v.z = 0
    if v.length < 1e-4:
        v = Vector((0, -1, 0))
    v.normalize()
    right = Vector((0, 0, 1)).cross(v).normalized()
    d = max(2.9, min(15.0, span * 0.82))
    s = d / 3.1
    P = 520.0 * power * s * s
    add_area_light("Key_Softbox", t + v * d * 0.85 - right * d * 0.65 + Vector((0, 0, d * 0.80)),
                   t + Vector((0, 0, span * 0.05)), 2.9 * s, P, (1.0, 0.975, 0.94))
    add_area_light("Fill_Softbox", t + v * d * 0.70 + right * d * 0.95 + Vector((0, 0, d * 0.36)),
                   t, 3.3 * s, P * 0.34, (0.82, 0.89, 1.0))
    add_area_light("Rim_Strip", t - v * d * 0.72 + right * d * 0.62 + Vector((0, 0, d * 0.92)),
                   t + Vector((0, 0, span * 0.08)), 2.2 * s, P * 1.15, (1.0, 0.965, 0.915))
    add_area_light("Top_Softbox", t + v * d * 0.10 + Vector((0, 0, d * 1.45)),
                   t, 3.8 * s, P * 0.42, (0.96, 0.97, 1.0))
    # low front bounce for under-body detail
    add_area_light("Front_Bounce", t + v * d * 1.05 - Vector((0, 0, d * 0.10)),
                   t - Vector((0, 0, span * 0.10)), 3.6 * s, P * 0.18, (0.95, 0.97, 1.0))
    # camera
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = shot_lens
    cam_data.sensor_width = 36.0
    cam_data.sensor_fit = "HORIZONTAL"
    cam = bpy.data.objects.new("HeroCam", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = cam_pos
    look_at(cam, target)
    scene.camera = cam
    scene.view_settings.exposure = exposure
    return cam


def import_glb(path, location=(0, 0, 0), rz=0.0):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    new = [o for o in bpy.context.scene.objects if o not in before]
    roots = [o for o in new if o.parent is None]
    for r in roots:
        # imported glTF may wrap in an empty; rotate/place the root(s)
        r.location = (r.location.x + location[0], r.location.y + location[1], r.location.z + location[2])
        r.rotation_mode = "XYZ"
        r.rotation_euler.z += rz
    return new


def render_shot(name, draft=False, samples_override=None):
    shot = SHOTS[name]
    global shot_lens
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # reload the world/list after factory reset
    w = bpy.context.scene
    w.render.engine = "CYCLES"
    w.cycles.device = "CPU"
    samples = samples_override if samples_override else (24 if draft else 96)
    w.cycles.samples = samples
    w.cycles.use_adaptive_sampling = True
    w.cycles.adaptive_threshold = 0.06 if draft else 0.022
    w.cycles.use_denoising = True
    try:
        w.cycles.denoiser = "OPENIMAGEDENOISE"
        w.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    except Exception:
        pass
    w.cycles.max_bounces = 7
    w.cycles.diffuse_bounces = 3
    w.cycles.glossy_bounces = 4
    w.cycles.transmission_bounces = 4
    w.cycles.transparent_max_bounces = 12
    w.cycles.use_fast_gi = False
    w.render.resolution_x = 1600 if not draft else 800
    w.render.resolution_y = 1000 if not draft else 500
    w.render.resolution_percentage = 100
    w.render.film_transparent = False
    w.render.image_settings.file_format = "PNG"
    w.render.image_settings.color_mode = "RGB"
    w.render.image_settings.color_depth = "8"
    w.render.image_settings.compression = 30
    w.view_settings.view_transform = "AgX"
    try:
        w.view_settings.look = "AgX - Punchy"
    except Exception:
        pass
    w.render.threads_mode = "AUTO"
    # import prop(s)
    shot_lens = shot["lens"]
    if shot.get("extra_glbs"):
        for (g, loc, rz) in shot["extra_glbs"]:
            import_glb(MODELS / g, loc, rz)
    else:
        import_glb(MODELS / shot["glb"])
    setup_studio(shot["camera"], shot["target"], shot["span"], shot.get("power", 1.0),
                 shot.get("exposure", 0.2), shot.get("bg", "studio"))
    outfile = OUT / f"{name}.png"
    bpy.context.scene.render.filepath = str(outfile)
    print(f"=== RENDER {name} samples={samples} res={w.render.resolution_x}x{w.render.resolution_y} -> {outfile}")
    bpy.ops.render.render(write_still=True)
    print(f"=== DONE {name} in {time.time() - t0:.1f}s size={outfile.stat().st_size if outfile.exists() else 0}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    draft = "--draft" in argv
    samples_override = None
    shots_arg = None
    for a in argv:
        if a.startswith("--shots="):
            shots_arg = a.split("=", 1)[1]
        elif a.startswith("--samples="):
            samples_override = int(a.split("=", 1)[1])
    names = [s.strip() for s in shots_arg.split(",")] if shots_arg else list(SHOTS.keys())
    for n in names:
        if n not in SHOTS:
            print("Unknown shot", n)
            continue
        if not (MODELS / SHOTS[n]["glb"]).exists() if SHOTS[n].get("glb") else False:
            print("Skipping (missing GLB):", n)
            continue
        render_shot(n, draft=draft, samples_override=samples_override)


if __name__ == "__main__":
    main()
