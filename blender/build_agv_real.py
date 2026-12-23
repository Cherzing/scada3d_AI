"""
现场 AGV 实机建模（TUSK 图块 + 现场视频 + 参考图片）。

三种现场车型（Excel `设备ID设备类型所属楼层对应表.xlsx`）：
  - C10   : 3F 成品入库；约 1.1475 × 1.035 × 0.2558 m；白色低平台 + 黑色顶板
  - E10TC : 1F 成品出库 / 2F 成品拣选；约 1.2836 × 1.069 × 0.1695 m；超薄叉臂车
  - E10TH : 2F/3F 辅助车间；约 1.394 × 1.102 × 1.8804 m；门架式举升/货叉 AGV

尺寸来源：tutorial/AGV/AGV图块.dwg 中三组 DIMENSION_LINEAR
（E10TC 1283.55×1069×169.5；E10TH 1394×1102×1880.4；C10 1147.5×1035×255.8）。
Blender axes: +X forward, +Y left, +Z up；导出 glTF 后 Three.js Y-up。
Root 原点在地面中心。编号不烘进 GLB；Three.js 按 Excel 编号逐车贴字。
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


def ensure_agv_materials():
    defs = {
        'AGVBlue': ((0.003, 0.016, 0.065, 1), 0.32, 0.34),
        'AGVBlueLight': ((0.006, 0.055, 0.16, 1), 0.22, 0.32),
        'AGVBlueDark': ((0.0015, 0.006, 0.022, 1), 0.35, 0.42),
        'AGVGreen': ((0.015, 0.135, 0.045, 1), 0.18, 0.42),
        'AGVGreenLight': ((0.035, 0.30, 0.10, 1), 0.10, 0.30),
        'AGVWhite': ((0.82, 0.84, 0.84, 1), 0.05, 0.38),
        'AGVBlack': ((0.012, 0.013, 0.016, 1), 0.0, 0.66),
        'AGVSteel': ((0.16, 0.18, 0.20, 1), 0.85, 0.32),
        'AGVRed': ((0.55, 0.025, 0.02, 1), 0.12, 0.38),
        'AGVLedGreen': ((0.02, 0.55, 0.20, 1), 0.0, 0.18, (0.05, 1.0, 0.30), 8.0),
        'AGVLedRed': ((0.55, 0.02, 0.02, 1), 0.0, 0.18, (1.0, 0.04, 0.02), 7.0),
        'AGVLedBlue': ((0.02, 0.20, 0.55, 1), 0.0, 0.18, (0.08, 0.45, 1.0), 6.0),
        'AGVLedCyan': ((0.02, 0.35, 0.55, 1), 0.0, 0.18, (0.05, 0.85, 1.0), 8.0),
    }
    for name, spec in defs.items():
        m = bpy.data.materials.get(name)
        if m:
            bpy.data.materials.remove(m)
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        bsdf.inputs['Base Color'].default_value = spec[0]
        bsdf.inputs['Metallic'].default_value = spec[1]
        bsdf.inputs['Roughness'].default_value = spec[2]
        if len(spec) > 3:
            bsdf.inputs['Emission Color'].default_value = (*spec[3], 1.0)
            bsdf.inputs['Emission Strength'].default_value = spec[4]


def wheel(mb, x, y, z, r=0.055, width=0.055):
    mb.cylinder((x, y, z), r, width, 'AGVBlack', axis='Y', segments=18, smooth=True)
    mb.cylinder((x, y + (0.001 if y >= 0 else -0.001), z), r * 0.45, width + 0.006, 'AGVSteel', axis='Y', segments=14)


def sensor(mb, x, y, z, nx=1):
    mb.cylinder((x, y, z), 0.040, 0.055, 'AGVBlack', axis='X' if nx else 'Z', segments=18)
    mb.cylinder((x + (0.002 if nx > 0 else -0.002), y, z), 0.026, 0.006, 'AGVLedBlue', axis='X' if nx else 'Z', segments=16)


def label_panel(mb, x, y, z, w=0.46, h=0.055):
    """白色编号铭牌；文字由 Three.js 逐车覆盖，型号不写在这里。"""
    s = 1 if y > 0 else -1
    mb.box((x, y, z), (w, 0.006, h), 'AGVWhite', bevel=0.006, bevel_segs=2)
    mb.box((x - w * 0.38, y + s * 0.004, z), (0.045, 0.003, h * 0.70), 'AGVBlueLight', bevel=0.003)
    mb.box((x - w * 0.29, y + s * 0.0045, z), (0.012, 0.003, 0.018), 'AGVGreenLight', bevel=0.002)


def make_root_and_body(name):
    root = L.make_empty('Root')
    body = L.MeshBuilder('Body')
    return root, body


def add_beacon(root, panels):
    """独立灯带节点；每项 (pos, size, material) 由车型自己决定。"""
    beacons = L.MeshBuilder('Beacon')
    for pos, size, mat in panels:
        beacons.box(pos, size, mat, bevel=0.003)
    L.make_object('Beacon', beacons, parent=root)


def build_e10tc():
    """E10TC：1.284×1.069×0.170 m 超薄叉臂 AGV（1F/2F 成品线）。"""
    L.clear_scene(); ensure_agv_materials()
    root = L.make_empty('Root')
    body = L.MeshBuilder('Body')

    # 低矮车体（后部），前方伸出两根叉臂；总长 1.284m
    body.box((-0.19, 0, 0.066), (0.90, 1.055, 0.105), 'AGVBlue', bevel=0.035, bevel_segs=3)
    body.box((-0.19, 0, 0.127), (0.91, 1.069, 0.036), 'AGVBlueLight', bevel=0.020, bevel_segs=2)
    body.box((-0.19, 0, 0.026), (0.86, 1.00, 0.035), 'AGVBlueDark', bevel=0.018)
    # 黑色顶板（参考现场视频：黑色承载面）
    body.box((-0.19, 0, 0.152), (0.80, 0.94, 0.026), 'AGVBlack', bevel=0.018, bevel_segs=2)
    for y in (-0.36, 0.36):
        body.box((-0.19, y, 0.170), (0.72, 0.045, 0.006), 'AGVBlueLight', bevel=0.006)
    # 左右两侧黑胶条与绿色状态灯
    for y in (-0.535, 0.535):
        body.box((-0.19, y, 0.095), (0.82, 0.022, 0.052), 'AGVBlack', bevel=0.010)
        body.box((-0.19, y + (0.006 if y > 0 else -0.006), 0.137), (0.68, 0.009, 0.012), 'AGVLedGreen', bevel=0.003)
        label_panel(body, -0.17, y, 0.112, w=0.46, h=0.050)
    for x in (-0.655, 0.27):
        body.box((x, 0, 0.095), (0.026, 0.96, 0.052), 'AGVBlack', bevel=0.012)
    # 两根前伸叉臂：整体前端约 x=+0.642m
    for y in (-0.28, 0.28):
        body.box((0.425, y, 0.126), (0.435, 0.13, 0.040), 'AGVBlack', bevel=0.010, bevel_segs=2)
        body.box((0.425, y, 0.149), (0.40, 0.105, 0.008), 'AGVSteel', bevel=0.004)
        body.box((0.165, y, 0.132), (0.06, 0.16, 0.07), 'AGVBlueDark', bevel=0.010)
    # 叉根/承载横梁
    body.box((0.12, 0, 0.125), (0.10, 0.82, 0.075), 'AGVBlack', bevel=0.010)
    # 底部脚轮
    for x in (-0.50, 0.10):
        for y in (-0.45, 0.45):
            wheel(body, x, y, 0.048, 0.045, 0.040)
    for x in (-0.63, 0.25):
        for y in (-0.32, 0.32):
            sensor(body, x, y, 0.108, nx=1 if x > 0 else -1)
    L.make_object('Body', body, parent=root)
    add_beacon(root, [
        ((-0.65, 0, 0.135), (0.012, 0.34, 0.016), 'AGVLedGreen'),
        ((0.26, 0, 0.145), (0.012, 0.30, 0.014), 'AGVLedGreen'),
        ((-0.19, -0.541, 0.145), (0.55, 0.009, 0.012), 'AGVLedGreen'),
        ((-0.19, 0.541, 0.145), (0.55, 0.009, 0.012), 'AGVLedGreen'),
    ])
    # 含避障/胶条后的外廓精确对齐 DWG：1283.55 × 1069 × 169.5 mm
    root.scale = (1.28355 / 1.3105, 1.069 / 1.092, 0.1695 / 0.1700)
    glb = L.MODELS / 'agv_e10tc.glb'
    L.export_glb(glb); L.save_blend('agv_e10tc')
    print('AGV_E10TC_STATS', {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == 'MESH'})
    return glb


def build_e10th():
    """E10TH：1.394×1.102×1.880 m 门架举升式 AGV（2F/3F 辅助车间）。"""
    L.clear_scene(); ensure_agv_materials()
    root = L.make_empty('Root')
    body = L.MeshBuilder('Body')

    # 底盘 1.394m 总长；门架位于后部，叉臂前伸
    body.box((-0.17, 0, 0.074), (0.98, 1.055, 0.115), 'AGVBlue', bevel=0.035, bevel_segs=3)
    body.box((-0.17, 0, 0.145), (1.00, 1.07, 0.036), 'AGVBlueLight', bevel=0.020, bevel_segs=2)
    body.box((-0.17, 0, 0.026), (0.92, 1.00, 0.036), 'AGVBlueDark', bevel=0.016)
    for y in (-0.536, 0.536):
        body.box((-0.17, y, 0.100), (0.94, 0.022, 0.055), 'AGVBlack', bevel=0.010)
        body.box((-0.17, y + (0.006 if y > 0 else -0.006), 0.137), (0.78, 0.010, 0.013), 'AGVLedGreen', bevel=0.003)
        label_panel(body, -0.17, y, 0.113, w=0.48, h=0.055)
    for x in (-0.698, 0.31):
        body.box((x, 0, 0.100), (0.026, 0.98, 0.055), 'AGVBlack', bevel=0.012)
    # 四轮
    for x in (-0.52, 0.18):
        for y in (-0.455, 0.455):
            wheel(body, x, y, 0.055, 0.055, 0.050)
    # 后部电控箱 + 门架立柱
    body.box((-0.50, 0, 0.24), (0.28, 0.88, 0.22), 'AGVBlueDark', bevel=0.025)
    for y in (-0.205, 0.205):
        body.box((-0.555, y, 1.00), (0.080, 0.080, 1.72), 'AGVBlueDark', bevel=0.009)
        body.box((-0.520, y, 1.00), (0.050, 0.050, 1.68), 'AGVSteel', bevel=0.005)
        for z in (0.28, 0.68, 1.10, 1.55, 1.80):
            body.box((-0.535, y, z), (0.13, 0.12, 0.035), 'AGVSteel', bevel=0.005)
    # 门架顶部：总高 1.88m，红色/绿色灯
    body.box((-0.545, 0, 1.845), (0.20, 0.50, 0.060), 'AGVBlack', bevel=0.012)
    body.box((-0.545, 0, 1.873), (0.16, 0.32, 0.016), 'AGVRed', bevel=0.006)
    body.box((-0.545, -0.13, 1.878), (0.05, 0.11, 0.012), 'AGVLedGreen', bevel=0.004)
    # 升降滑架 + 双叉臂（前伸至 x=+0.696）
    body.box((-0.30, 0, 0.35), (0.20, 0.68, 0.22), 'AGVBlueDark', bevel=0.015)
    for y in (-0.265, 0.265):
        body.box((0.185, y, 0.245), (1.02, 0.125, 0.046), 'AGVBlack', bevel=0.009, bevel_segs=2)
        body.box((0.185, y, 0.272), (0.98, 0.105, 0.010), 'AGVSteel', bevel=0.004)
        body.box((-0.455, y, 0.245), (0.08, 0.150, 0.080), 'AGVBlueDark', bevel=0.008)
    body.box((-0.23, 0, 0.19), (0.22, 0.74, 0.115), 'AGVBlue', bevel=0.012)
    # 前后避障
    for y in (-0.37, 0.37):
        sensor(body, 0.31, y, 0.125, nx=1)
    L.make_object('Body', body, parent=root)
    add_beacon(root, [
        ((-0.545, -0.13, 1.885), (0.06, 0.11, 0.012), 'AGVLedGreen'),
        ((-0.545, 0.13, 1.885), (0.06, 0.11, 0.012), 'AGVLedRed'),
        ((-0.17, -0.541, 0.143), (0.62, 0.009, 0.012), 'AGVLedGreen'),
        ((-0.17, 0.541, 0.143), (0.62, 0.009, 0.012), 'AGVLedGreen'),
    ])
    # 1891/1406/1094 → DWG：1880.4 × 1394 × 1102 mm（Blender Z/X/Y）
    root.scale = (1.394 / 1.406, 1.102 / 1.094, 1.8804 / 1.891)
    glb = L.MODELS / 'agv_e10th.glb'
    L.export_glb(glb); L.save_blend('agv_e10th')
    print('AGV_E10TH_STATS', {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == 'MESH'})
    return glb


def build_c10():
    """C10：1.1475×1.035×0.256 m 白色低平台 AGV（3F 成品入库）。"""
    L.clear_scene(); ensure_agv_materials()
    root = L.make_empty('Root')
    body = L.MeshBuilder('Body')

    # 白色车壳 + 黑色顶板；整体 L=1.1475, W=1.035, H≈0.256
    body.box((0, 0, 0.084), (1.075, 1.005, 0.160), 'AGVWhite', bevel=0.045, bevel_segs=3)
    body.box((0, 0, 0.030), (1.10, 1.01, 0.052), 'AGVBlack', bevel=0.020, bevel_segs=2)
    body.box((0, 0, 0.174), (1.08, 1.035, 0.050), 'AGVWhite', bevel=0.035, bevel_segs=2)
    # 黑色承载顶板
    body.box((0.04, 0, 0.233), (0.94, 0.82, 0.036), 'AGVBlack', bevel=0.025, bevel_segs=3)
    for y in (-0.25, 0, 0.25):
        body.box((0.04, y, 0.253), (0.80, 0.035, 0.008), 'AGVSteel', bevel=0.005)
    # 前后黑色保险杠
    for x in (-0.572, 0.572):
        body.box((x, 0, 0.085), (0.030, 0.94, 0.072), 'AGVBlack', bevel=0.012)
    # 侧面白壳上的黑色凹槽 / 传感器窗口
    for y in (-0.505, 0.505):
        body.box((-0.22, y, 0.085), (0.30, 0.020, 0.028), 'AGVBlack', bevel=0.008)
        body.box((-0.22, y, 0.122), (0.20, 0.016, 0.016), 'AGVBlack', bevel=0.006)
        label_panel(body, 0.18, y, 0.105, w=0.45, h=0.055)
        # 前/后青色灯条（参考图片）
        for x in (-0.50, 0.50):
            body.box((x, y * 0.985, 0.138), (0.12, 0.010, 0.030), 'AGVLedCyan', bevel=0.004)
    # 侧面可见的大轮
    for x in (-0.31, 0.31):
        for y in (-0.50, 0.50):
            wheel(body, x, y, 0.060, 0.060, 0.055)
        body.box((x, -0.50, 0.145), (0.26, 0.08, 0.04), 'AGVWhite', bevel=0.012)
        body.box((x, 0.50, 0.145), (0.26, 0.08, 0.04), 'AGVWhite', bevel=0.012)
    for x in (-0.59, 0.59):
        for y in (-0.28, 0.28):
            sensor(body, x, y, 0.130, nx=1)
    L.make_object('Body', body, parent=root)
    add_beacon(root, [
        ((-0.578, 0, 0.138), (0.012, 0.28, 0.020), 'AGVLedCyan'),
        ((0.578, 0, 0.138), (0.012, 0.28, 0.020), 'AGVLedCyan'),
    ])
    # 1235/1080/257 → DWG：1147.5 × 1035 × 255.8 mm（Blender X/Y/Z）
    root.scale = (1.1475 / 1.235, 1.035 / 1.080, 0.2558 / 0.257)
    glb = L.MODELS / 'agv_c10.glb'
    L.export_glb(glb); L.save_blend('agv_c10')
    print('AGV_C10_STATS', {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.context.scene.objects if o.type == 'MESH'})
    return glb


if __name__ == '__main__':
    build_e10tc()
    build_e10th()
    build_c10()
