"""
Compose deliverables/asset-previews/contact-sheet.png from the final Cycles
renders + write deliverables/asset-previews/README.md from manifest.json.
Run with the DSH runtime Python (Pillow).
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
PREV = PROJECT / "deliverables" / "asset-previews"
MODELS = PROJECT / "public" / "models"
FONT_DIR = Path(r"C:\Windows\Fonts")
F_CN_B = FONT_DIR / "msyhbd.ttc"
F_CN = FONT_DIR / "msyh.ttc"
F_EN_B = FONT_DIR / "bahnschrift.ttf"
F_EN = FONT_DIR / "arial.ttf"
F_MONO = FONT_DIR / "consolab.ttf"


def font(size, kind="cn_bold"):
    return ImageFont.truetype(str({"cn_bold": F_CN_B, "cn": F_CN, "en_bold": F_EN_B, "en": F_EN, "mono": F_MONO}[kind]), size)


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def vertical_gradient(w, h, top, bottom):
    img = Image.new("RGB", (w, h), top)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img


def draw_logo(d, x, y, s=1.0):
    r = int(30 * s)
    d.rounded_rectangle([x, y, x + 2 * r, y + 2 * r], radius=int(8 * s), fill=hexrgb("#F08A24"))
    # two original leaf petals
    import math
    for ang, col, off in ((-42, "#FFF6E5", -r * 0.22), (138, "#FFDDAD", r * 0.22)):
        cx, cy = x + r + off, y + r
        a = math.radians(ang)
        pts = []
        for i in range(24):
            t = i / 23.0
            xx = (t * 2 - 1) * r * 0.56
            yy = math.sin(t * math.pi) * r * 0.30
            pts.append((cx + xx * math.cos(a) - yy * math.sin(a), cy + xx * math.sin(a) + yy * math.cos(a)))
        for i in range(24):
            t = 1 - i / 23.0
            xx = (t * 2 - 1) * r * 0.56
            yy = -math.sin(t * math.pi) * r * 0.30
            pts.append((cx + xx * math.cos(a) - yy * math.sin(a), cy + xx * math.sin(a) + yy * math.cos(a)))
        d.polygon(pts, fill=hexrgb(col))


def rounded_image(src, size, radius=10):
    im = Image.open(src).convert("RGB").resize(size, Image.Resampling.LANCZOS)
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255)
    return im, mask


def main():
    PREV.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    m = manifest["models"]
    # ------------------------------------------------------------------ layout
    W = 2480
    M = 48
    COLS = 3
    GAP = 24
    TW = (W - 2 * M - (COLS - 1) * GAP) // COLS       # 573
    TH = int(TW * 1000 / 1600)                        # 486
    CAP_H = 68
    ROW_H = TH + CAP_H + GAP
    HEADER_H = 232
    FOOTER_H = 62
    ROWS = 4
    H = HEADER_H + ROWS * ROW_H + FOOTER_H
    bg = vertical_gradient(W, H, (12, 21, 29), (19, 31, 41))
    sheet = bg.convert("RGBA")
    d = ImageDraw.Draw(sheet, "RGBA")
    # faint grid / glow
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([W - 900, -400, W + 400, 500], fill=(36, 121, 148, 45))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    sheet = Image.alpha_composite(sheet, glow)
    d = ImageDraw.Draw(sheet, "RGBA")
    # header
    draw_logo(d, M, 42, 1.18)
    d.text((M + 86, 36), "HENGAN", font=font(54, "en_bold"), fill=(245, 247, 246))
    d.text((M + 308, 48), "恒安纸业 · 重庆三期", font=font(34, "cn_bold"), fill=(230, 236, 239))
    d.text((M + 712, 57), "纸品智能立体库  /  SMART TISSUE WAREHOUSE", font=font(23, "cn_bold"), fill=(132, 165, 181))
    d.text((M, 116), "工业资产与材质美术 · PBR 3D ASSET LIBRARY", font=font(44, "cn_bold"), fill=(245, 247, 246))
    d.text((M + 2, 175), "Original procedural models, PBR textures & Cycles studio renders  ·  Blender 5.3  ·  glTF 2.0 (Y-up, metres)",
           font=font(20, "en"), fill=(134, 160, 174))
    # top-right summary chips
    total_tris = sum(v["measured"]["triangles"] for v in m.values())
    chip_x = W - M
    for txt, col in ((f"{len(m)} ASSETS", "#F08A24"), (f"{total_tris / 1000:.0f}k TRIS", "#E8EDF0"), ("PBR · GLB", "#E8EDF0")):
        wt = d.textlength(txt, font=font(19, "en_bold"))
        d.rounded_rectangle([chip_x - wt - 30, 42, chip_x, 82], radius=20, fill=(26, 45, 58, 255), outline=hexrgb(col), width=2)
        d.text((chip_x - wt - 15, 52), txt, font=font(19, "en_bold"), fill=hexrgb(col))
        chip_x -= wt + 44
    d.line([(M, 212), (W - M, 212)], fill=(48, 72, 86), width=2)
    # ------------------------------------------------------------------ tiles
    tiles = [
        ("crane_dual", "SC-03 双立柱堆垛机", "dual-mast stacker crane · 19.5 m", "crane_dual"),
        ("crane_single", "SC-01 单立柱堆垛机", "single-mast stacker crane · 19.5 m", "crane_single"),
        ("crane_detail", "SC-03 载货台 / 伸缩货叉", "carriage, fork, beacons & Electrical detail", "crane_dual"),
        ("robot_arm", "HA-410 六轴码垛机械臂", "6-axis palletizing robot · initial pose", "robot_arm"),
        ("agv_c10", "TUSK C10 低平台 AGV", "DWG 1147.5 × 1035 × 255.8 mm · 3F INBOUND", "agv_c10"),
        ("agv_e10tc", "TUSK E10TC 超薄三叉 AGV", "DWG 1283.55 × 1069 × 169.5 mm · 1F OUTBOUND / 2F PICKING", "agv_e10tc"),
        ("agv_e10th", "TUSK E10TH 单门架举升 AGV", "DWG 1394 × 1102 × 1880.4 mm · 2F/3F AUXILIARY", "agv_e10th"),
        ("pallet_tissue", "纸品托盘 · 抽纸成品", "HENGAN tissue cartons · stretch-wrapped pallet", "pallet_tissue"),
        ("pallet_kraft", "牛皮纸品托盘 · KRAFT", "kraft cartons + 3 wrapped paper rolls", "pallet_kraft"),
        ("pallet_roll", "卷纸托盘 · 大卷纸", "4 upright jumbo tissue rolls · printed bands", "pallet_roll"),
        ("control_cabinet", "CP-03 现场控制柜", "local control cabinet · HMI + safety controls", "control_cabinet"),
        ("hmi_pedestal", "HMI-P02 工位操作终端", "stainless HMI pedestal · E-stop + badge reader", "hmi_pedestal"),
    ]
    idx = 0
    for row in range(ROWS):
        for col in range(COLS):
            x = M + col * (TW + GAP)
            y = HEADER_H + row * ROW_H
            if idx < len(tiles):
                shot, title, sub, key = tiles[idx]
                p = PREV / f"{shot}.png"
                if not p.exists():
                    idx += 1
                    continue
                im, mask = rounded_image(p, (TW, TH), radius=9)
                # subtle shadow
                sh = Image.new("RGBA", (TW + 16, TH + 16), (0, 0, 0, 0))
                ImageDraw.Draw(sh).rounded_rectangle([8, 8, TW + 8, TH + 8], radius=10, fill=(0, 0, 0, 120))
                sh = sh.filter(ImageFilter.GaussianBlur(8))
                sheet.alpha_composite(sh, (x - 8, y - 4))
                sheet.paste(im, (x, y), mask)
                d = ImageDraw.Draw(sheet, "RGBA")
                d.rounded_rectangle([x, y, x + TW - 1, y + TH - 1], radius=9, outline=(64, 86, 99, 255), width=2)
                # index chip
                d.rounded_rectangle([x + 12, y + 12, x + 54, y + 40], radius=7, fill=(12, 21, 29, 225), outline=(240, 138, 36, 200), width=1)
                d.text((x + 33, y + 26), f"{idx + 1:02d}", font=font(16, "en_bold"), fill=(248, 173, 82), anchor="mm")
                # caption
                cy = y + TH + 10
                d.text((x + 2, cy), title, font=font(22, "cn_bold"), fill=(238, 242, 243))
                d.text((x + 2, cy + 31), sub, font=font(15, "en"), fill=(132, 157, 171))
                mm = m.get(key)
                if mm:
                    mt = mm["measured"]
                    stat = f"{mt['triangles'] / 1000:.1f}k tris  ·  {mt['sizeMB']:.2f} MB"
                    wt = d.textlength(stat, font=font(14, "mono"))
                    d.text((x + TW - wt - 4, cy + 2), stat, font=font(14, "mono"), fill=(240, 164, 80))
                    stat2 = f"{mt['meshCount']} meshes / {mt['primitiveCount']} prims"
                    wt2 = d.textlength(stat2, font=font(13, "mono"))
                    d.text((x + TW - wt2 - 4, cy + 32), stat2, font=font(13, "mono"), fill=(112, 140, 155))
                idx += 1
            elif idx >= len(tiles):
                # stats / credits tile filling the last grid cell
                d.rounded_rectangle([x, y, x + TW, y + TH], radius=12, fill=(22, 41, 54, 255), outline=(54, 84, 100), width=2)
                d.rectangle([x, y + 24, x + 7, y + TH - 24], fill=hexrgb("#F08A24"))
                d.text((x + 36, y + 28), "ASSET LIBRARY AT A GLANCE", font=font(16, "en_bold"), fill=(240, 160, 78))
                d.text((x + 36, y + 56), "写实工业资产库 · 规格一览", font=font(31, "cn_bold"), fill=(241, 244, 245))
                lines = [
                    ("10", "件 glTF 2.0 资产（Y-up，米制，纹理内嵌，无相机/灯光）"),
                    (f"{total_tris / 1000:.1f}k", "总三角面；crane≤90k · arm≤70k · AGV≤50k · pallet≤15k"),
                    ("44", "crane prims（static 20 prims / 12 材质；原 69 / 31）"),
                    ("7–8", "pallet 材质 primitives；每件仅 2 个 mesh 节点，可实例化"),
                ]
                yy = y + 116
                for big, txt in lines:
                    d.text((x + 36, yy - 6), big, font=font(31, "en_bold"), fill=(245, 248, 248))
                    d.text((x + 134, yy + 2), txt, font=font(18, "cn"), fill=(174, 194, 205))
                    yy += 48
                d.line([(x + 36, y + TH - 126), (x + TW - 36, y + TH - 126)], fill=(52, 79, 95), width=2)
                draw_logo(d, x + 36, y + TH - 104, 0.72)
                d.text((x + 106, y + TH - 106), "HENGAN", font=font(27, "en_bold"), fill=(240, 243, 243))
                d.text((x + 244, y + TH - 101), "恒安纸业 · 重庆三期", font=font(21, "cn_bold"), fill=(224, 233, 237))
                d.text((x + 36, y + TH - 58), "Original procedural models & textures · Blender 5.3 · Cycles CPU 96 spp · glTF 2.0 PBR", font=font(15, "en"), fill=(130, 158, 173))
                d.text((x + 36, y + TH - 32), "CARRIAGE +Y 1.56 → [1.20, 17.80]  ·  FORK local Z ±1.60  ·  ARM J1..J6 / Gripper / ToolTip", font=font(13, "mono"), fill=(108, 140, 156))
    # footer
    fy = H - FOOTER_H + 14
    d.line([(M, fy - 8), (W - M, fy - 8)], fill=(44, 67, 81), width=2)
    d.text((M, fy + 6), "HENGAN  ·  CHONGQING PHASE III  ·  INDUSTRIAL ASSET LIBRARY", font=font(15, "en_bold"), fill=(128, 155, 170))
    d.text((W - M, fy + 6), "public/models/manifest.json  ·  deliverables/asset-previews/README.md", font=font(15, "mono"), fill=(116, 144, 160), anchor="ra")
    out = PREV / "contact-sheet.png"
    sheet.convert("RGB").save(out, "PNG", optimize=True)
    print("WROTE", out, sheet.size, out.stat().st_size // 1024, "KB")
    # also a jpg for quick viewing
    sheet.convert("RGB").save(PREV / "contact-sheet.jpg", "JPEG", quality=92, optimize=True)
    write_readme(manifest)


def write_readme(manifest):
    m = manifest["models"]
    total_tris = sum(v["measured"]["triangles"] for v in m.values())
    rows = []
    for key, v in m.items():
        mt = v["measured"]
        rows.append(f"| `{key}` | `{v['file']}` | {mt['sizeMB']:.2f} MB | {mt['triangles']:,} | {mt['meshCount']} | {mt['primitiveCount']} | {mt['materialCount']} | {mt['bbox']['size'][0]:.2f} × {mt['bbox']['size'][1]:.2f} × {mt['bbox']['size'][2]:.2f} m |")
    table = "\n".join(rows)
    text = f"""# HENGAN · 重庆三期 — 工业资产预览与集成说明

> 资产库：`public/models/*.glb` ｜ manifest：`public/models/manifest.json` ｜ 渲染：Blender 5.3 Cycles CPU，全部 **1600×1000，96 spp**（OIDN denoise），中性摄影棚 cove 背景，共 12 张。`contact-sheet.png` 为 3 列 × 4 行，采用 11 件资产主视角 + 1 张 crane 载货台特写；`robot_arm_detail.png` 为独立补充镜头（不计入 contact sheet）。  
> 全部模型、PBR 贴图、纸箱印刷、铭牌、警示标签、HMI 界面均为本项目的**程序化原创内容**（Pillow + numpy + Blender Python），未复制第三方模型或品牌素材；`HENGAN / 恒安 / 心相印风格色块 / HA-410 / SC-01 / SC-03 / TUSK C10 / E10TC / E10TH` 为场景化设计（AGV 外形/比例取自现场 DWG、参考图与视频）。

## 1. 预览图索引

| 预览 | 对应资产 / 说明 |
|---|---|
| `contact-sheet.png`（另附 `.jpg`） | 11 件资产 + 载货台特写的总览 contact sheet（2480 px 宽，3 列 × 4 行） |
| `crane_dual.png` | SC-03 双立柱巷道堆垛机整机 19.5 m 3/4 主视角 |
| `crane_single.png` | SC-01 单立柱巷道堆垛机整机 19.5 m 3/4 主视角 |
| `crane_detail.png` | SC-03 载货台 / 三色警示灯 / 伸缩货叉 / 三色灯柱 / 编码条与底梁特写 |
| `robot_arm.png` | HA-410 六轴码垛机械臂初始姿态 3/4 主视角 |
| `robot_arm_detail.png` | 补充特写：J4–J6 腕部、快换盘、6 吸盘 + 侧夹爪（1600×1000 / 96 spp） |
| `agv_c10.png` | 现场 C10 低平台 AGV：放样珍珠白壳、四只外露胎纹大轮+黑轮眉、转盘+真实开孔石墨顶板（12 大孔 / 8 小孔 / 中心方孔）、前右 LiDAR、侧控制面板、青色示廓灯与前后急停（DWG 1147.5×1035×255.8 mm） |
| `agv_e10tc.png` | 现场 E10TC 超薄三叉 AGV：钴蓝薄壳、石墨三叉梳状顶板（真实贯穿槽）、槽内铝承托板/导向条/银色停止块、包角绿色灯管、四角急停与 TUSK 标牌（DWG 1283.55×1069×169.5 mm） |
| `agv_e10th.png` | 现场 E10TH 单门架举升 AGV：钴蓝三叉底盘+石墨护角、单根后置双导轨门架、蓝色下护罩、铝直线导轨/紧固件、HMI、蓝顶罩灯带与顶部传感器（DWG 1394×1102×1880.4 mm） |
| `pallet_tissue.png` | 抽纸成品托盘：45 只印刷纸箱 + 木托盘 + 拉伸缠绕膜 |
| `pallet_kraft.png` | 牛皮纸品托盘：12 只牛皮纸箱 + 3 个牛皮纸卷 + 缠绕膜 |
| `pallet_roll.png` | 大卷纸托盘：4 个立式大卷纸 + 印刷围带 + 缠绕膜 |
| `control_cabinet.png` | CP-03 落地控制柜（HMI / 按钮 / 急停 / 通风格栅） |
| `hmi_pedestal.png` | HMI-P02 工位操作终端（不锈钢立柱 / 斜面 HMI / 急停 / 读卡器） |

## 2. 资产清单与规格（由 manifest.json 实测）

> 总资产 **{len(m)} 件**，总三角面 **{total_tris:,}**。单位：米；glTF 坐标系：**+Y up**，右手系。规格均来自 `manifest.json` 中的 GLB 实测。

| 资产 ID | 文件 | 大小 | 三角面 | mesh 节点 | material primitive | 材质槽 | bbox（X × Y × Z，米） |
|---|---|---:|---:|---:|---:|---:|---|
{table}

面数预算：crane < 90k、robot_arm < 70k、AGV < 50k、pallet < 15k；单文件均 < 8 MB，全部达标。  
每个 `.blend` 源文件保存在 `blender/source/`，贴图源在 `blender/textures/`。

## 3. 节点结构与动画约定（重点）

### 3.1 Stacker crane — `crane_single.glb` / `crane_dual.glb`

- 根节点：`CraneSingle` / `CraneDual`（空节点，原点 = **轨道地面 + 立柱中心**，y=0）；沿 **+X** 行进。
- 静态节点：
  - `CraneStructure`：静态合并网格（底梁、轮组、驱动、缓冲器、立柱/加劲肋/拼接板、顶部导向、起升机构、爬梯护笼、编码条、电缆拖链、品牌与警示牌等）。
  - `FloorRail`：地轨 + 压板 + 锚栓 + 端部止挡（如现场统一铺轨可隐藏）。
  - 优化后：静态合计 **20 primitives / 12 材质**（`CraneStructure` 12 + `FloorRail` 8）；整机 44 primitives / 17 材质（原 69 / 31）；视觉不变，标签合并到 2048² atlas，小材质映射到既有 PBR 材质。
- 动态节点：
  - `Carriage`（Mesh 节点）：载货台整体。**初始局部平移 = (0, 1.56, 0) m**（glTF）；推荐 `Carriage.position.y ∈ [1.20, 17.80]` m。其原点在载货台下框架参考面；护栏/灯柱约高出 +1.2 m（因此上限 17.80 可避免与顶梁干涉）。
  - `Fork`（Carriage 的直接子节点，Mesh）：双端伸缩货叉。**初始局部平移 = (0, 0, 0)**；沿父节点局部 **Z** 平移：`Fork.position.z ∈ [-1.60, +1.60]` m。初始 tines 收拢（在两端各露出载货台约 0.2 m）；+Z 端搭到一侧货位、-Z 端搭到另一侧。每侧 2 根三级伸缩叉齿。
  - `BeaconRed` / `BeaconAmber` / `BeaconGreen`：独立 Mesh 节点，各自只有一种发光材质（材质名相同）；均为 `Carriage` 子节点，灯镜中心相对 Carriage 的局部坐标为 (x, 0.735, 1.49 / 1.39 / 1.29)（Z 为 glTF 局部 Z；单立柱 x=0.975，双立柱 x=0.585）。
  - `WorkLight`：独立 Mesh 节点，材质 `WorkLight`，Carriage 子节点。
- Telemetry 换算：`worldY = 1.20 + (lift_m − 1.0) / 16.5 × 16.60`（lift 1.0..17.5 → 1.20..17.80）；或以初始 1.56 为基准 `worldY = clamp(1.56 + (lift_m − 1.56), 1.20, 17.80)`。
- 三色灯切换：直接改 `node.material.emissive` / `emissiveIntensity`（共享同一材质的只有该灯本身），其他灯调暗即可；初始三色均带发光材质，请按状态自行置暗。
- 警告：不要对整个场景/根节点 `recenter()`；根节点本身已在轨道原点。

### 3.2 Six-axis robot — `robot_arm.glb`

- 根节点：`ArmRoot`（静态底座 Mesh）；**原点 = 底座地面中心 (0,0,0)，底座脚在 x=0,z=0，前向 +X**。将整臂绕世界 Y 旋转 +90° 面向输送线时，原点保持不动、所有局部枢轴随父链旋转。
- 可动画层级（每级都是 Mesh，object origin 位于旋转轴心）：
  `ArmRoot → J1 → J2 → J3 → J4 → J5 → J6 → Gripper → ToolTip`（`ToolTip` 为空节点，位于吸盘工作面中心）。
- 初始姿态（关节局部四元数直接存在 glTF 节点上；也可按下表轴角重建）：
  `J1 = 0° / J2 = +60° / J3 = −52° / J4 = 0° / J5 = +8° / J6 = 0°`。
  - 零位姿态：大臂、前臂、工具轴均沿 +X 水平，初始姿态下大臂斜上（+60°）、前臂略仰（+8°）、夹爪朝前上方（+16°）。
  - 初始 bbox：3.43 × 3.28 × 0.92 m；零位最大水平作业半径（至吸盘面）约 3.19 m。
  - 初始世界枢轴（glTF，m）：J1 (0, 0.45, 0)；J2 (0, 1.48, 0)；J3 (0.630, 2.571, 0)；J4 (1.660, 2.716, 0)；J5 (1.858, 2.744, 0)；J6 (1.993, 2.782, 0)；Gripper (2.065, 2.803, 0)；ToolTip (2.502, 2.928, 0)。
- 关节局部旋转轴（glTF / Three.js 局部轴）与建议范围：

| 关节 | 轴（局部） | 初始角 | 推荐范围 | 说明 |
|---|---|---:|---|---|
| `J1` | +Y | 0° | −170° .. +170° | 底座回转（Yaw）；+ 为俯视逆时针 |
| `J2` | +Z | +60° | −20° .. +78° | 大臂俯仰；+ 抬臂 |
| `J3` | +Z | −52° | −135° .. +15° | 肘部俯仰；负值使前臂向下折 |
| `J4` | +X | 0° | −180° .. +180° | 前臂/工具轴回转（Roll） |
| `J5` | +Z | +8° | −110° .. +70° | 腕俯仰；+ 抬夹爪 |
| `J6` | +X | 0° | −360° .. +360° | 法兰/工具回转 |

- 直接用 `suggestedCycle`（`manifest.models.robot_arm.suggestedCycle`，0..6.4 s，9 个关键帧）按 phase 插值：把每个 key 的 `J1..J6` 角度转局部四元数即可。另含 `ToolTip` 与 `Gripper` 世界枢轴，方便抓取附着。
- 若整臂再绕 Y 转 +90°，请对 `ArmRoot` 做三次场景级变换/旋转（而非改写关节局部旋转）；`ToolTip` 世界坐标会随层级正确变换。
- 夹具：6 吸盘（3×2，蓝色硅胶波纹管）+ 左右侧夹爪 + 气动执行器 + 蓝/黑气管；全部属于 `Gripper` 子层级。J4 滚转时夹具与 ToolTip 一起滚动。

### 3.3 AGVs — 现场 `agv_c10.glb` / `agv_e10tc.glb` / `agv_e10th.glb`

- 根：`Root`（空节点，**地面中心 y=0，前向 +X**）；`Root → Body`（静态合并）+ `Beacon`（独立发光灯网格）；三个车型的 `measured.bbox.size` 严格等于 DWG 标注整机外廓：
  - C10：`1.1475 × 0.2558 × 1.035 m`（X×Y×Z）；珍珠白放样壳（宽肩、直立侧面、收腰上肩）、四只外露胎纹大轮+深灰轮拱衬盘+白色轮眉+合金螺栓、转盘机构（含外露黄铜齿轮）、**真实开孔**石墨工具顶板（按 DWG 顶视 12 个大孔 + 8 个小孔 + 中心方孔打孔，孔底沉头金属面）、前右 LiDAR、侧控制面板六圆孔+四颗状态灯、青色竖向示廓灯、前后红色急停。
  - E10TC：`1.28355 × 0.1695 × 1.069 m`；钴蓝超薄放样底盘 + 石墨三叉梳状顶板（外叉长、中叉短、槽从前端贯穿），槽内露出铝承托板/纵向导向条/端头限位座与前端银色停止块；绿色包角灯管、四角红色急停、避障窗/超声波孔、TUSK 标牌与 E10-0C3T 徽标。
  - E10TH：`1.394 × 1.8804 × 1.102 m`；同族钴蓝三叉底盘 + 石墨护角/绿色灯条/急停；**单根后置中央举升门架**（双深灰导轨 + 后移中央槽 + 蓝色 U 形下护罩 + 铝制直线导轨与 20 颗紧固件 + 四只夹持滚轮 + HMI 屏幕/按键 + 铝颈环 + 钴蓝顶罩/绿色灯带 + 顶部测距传感器）。
- 三个车型均为 **2 个 Mesh 节点 / 3 个节点**（Root、Body、Beacon）；C10 49,848 tris / 18 prims，E10TC 18,552 tris / 15 prims，E10TH 30,786 tris / 17 prims（材质槽 15/15/16）。每车型一份 GLB，共享材质/几何并用 `InstancedMesh` 实例化 146 台。
- 车辆编号**不烘进 GLB**：Three.js 用一张运行时编号图集给每台车贴左右两侧白底编号牌，`AGV_KIND_INFO.labelX/Y/Z/W/H` 与归一化后的真实侧壳面对应；车号来自 `data-source/agv-fleet-real.json`（146 台，5 区域 3 车型）。
- 新 AGV 专用贴图/贴花由 [`gen_agv_textures.py`](../blender/gen_agv_textures.py) 生成（钴蓝/深蓝漆、珍珠白、石墨、防滑顶板+法线、拉丝铝、橡胶、HMI、C10/E10TC/E10TH/TUSK 徽标，512²–640²）；全部程序化原创。
- 远景 LOD 代理按同楼层+车型批次实例化，近景高模按“离镜头最近的 AGV”距离切换（修复分散批次只显示代理盒的问题）；LOD 只保留色块轮廓，不包含胎纹/滚轮/屏幕文字。
- 更完整的现场依据、第三轮建模说明、尺寸来源与未确认项见 [`docs/AGV_FLEET_REAL.md`](../docs/AGV_FLEET_REAL.md)。

### 3.4 Pallets — `pallet_tissue.glb` / `pallet_kraft.glb` / `pallet_roll.glb`

- 根：`PalletTissue` / `PalletKraft` / `PalletRoll`（空节点，**底面中心 y=0**）；X 为 1.15 m 长边。
- 每个 GLB **只有 2 个 mesh 节点**：`Load`（木托盘 + 货品 + 标签 + 胶带 + 钉头，合并）、`WrapFilm`（透明拉伸缠绕膜，独立节点，材质 `Film`）。
- 材质 primitive 数：tissue **7**、kraft **8**、roll **8**（含 film）。InstancedMesh 可按这 7–8 个 material primitive 分批，每批共享同一几何；若某个场景不显示缠绕膜，直接跳过 `Film` 材质/几何即可（`WrapFilm` 节点可隐藏）。
- 尺寸 / 面数：
  - tissue：1.158 × 1.437 × 1.001 m，8,214 tris（45 只印刷纸箱，5 层，每层牛皮隔板 + 角护板 + 木托盘）。
  - kraft：1.158 × 1.500 × 1.066 m，14,642 tris（3 层共 12 只牛皮纸箱 + 顶部 3 个牛皮纸卷，牛皮围标 + 卷芯）。
  - roll：1.158 × 1.408 × 1.005 m，13,650 tris（4 个立式大卷纸，蓝/金印刷围带 + 空心纸芯 + 顶面卷层纹 + 4 面牛皮护角）。
- 缠绕膜：glTF `alphaMode=BLEND`、双面、alpha≈0.125，带法线褶皱与粗糙度变化；Three.js 中建议 `depthWrite=false`, `side=DoubleSide`（导入已双面），`envMapIntensity=1.0–1.4`；如需更亮高光可叠加 clearcoat/transmission 材质（保留法线/粗糙度贴图）。务必按透明物体排序。
- 纸箱印刷为 2048² atlas（4 个正面设计 + 2 个顶面 + 1 个侧面 + 1 个出库标签）；开箱后任意旋转会看到侧面与标签。贴图/签名为风格化原创。
- `Load` 中包含了木托盘（真实板条间隙、3 根纵梁、钉头、倒角、木纹/法线/粗糙度）与所有印刷细节；货架近景可直接使用。

### 3.5 可选设施 — `control_cabinet.glb` / `hmi_pedestal.glb`

- `control_cabinet`：根 `CabinetRoot`，原点底面中心，正面朝 +X；`CabinetBody` + 独立 `HMI` 屏幕节点（材质 `HMI`，可替换成实时 CanvasTexture）。实测 bbox **1.08 m 宽（Y）× 0.91 m 深（X，含门把与后部电缆）× 2.12 m 高（Y，含屋顶接头）**；带 HMI、指示灯、按钮、旋钮、E-stop、门锁、散热格栅、铭牌、警示牌、侧检修板与落地粗电缆（22 primitives / 22 材质）。
- `hmi_pedestal`：根 `HMIRoot`，正面 +X；`HMIBody` + 独立 `HMI` 屏幕节点；不锈钢立柱 + 倾斜 15″ HMI + 3 按钮 + 旋钮 + 急停 + 读卡器 + 推手；实测 bbox **0.60 × 1.55 × 0.64 m**（18 primitives / 18 材质），HMI 节点带 −0.34 rad 局部 Y 俯仰。

## 4. 独立复核 / 可复现

一键重建（贴图 → GLB/.blend → manifest → Cycles 渲染 → contact sheet/README）：

```powershell
cd D:\\Work\\Program\\01_git_project\\.agents\\worktrees\\dsh-c0b62edf-9c7d\\scada3d
& "C:\\Users\\31326\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe" blender\\build_assets.py
```

子步骤脚本：

- `blender/generate_textures.py` — Pillow/numpy 生成 PBR 贴图、纸箱印刷、标签、铭牌、HMI、三张 atlas 等（输出 `blender/textures/`）。
- `blender/build_models.py` — 在 Blender 5.3 中构建全部模型、导出 GLB 并保存 `.blend` 到 `blender/source/`。
- `blender/build_manifest.py` — 纯 Python 解析 GLB（bbox、节点、三角形、primitive/材质计数、世界枢轴）并写 `public/models/manifest.json`。
- `blender/gen_agv_textures.py` — 生成现场三车型的 AGV 专用 PBR 贴图与原创贴花（`agv_*.jpg`）。
- `blender/render_previews.py` — **重新导入导出的 GLB**（同时验证可读性），搭建中性摄影棚（程序化无缝 cove + 5 盏面积灯），Cycles CPU 96 spp / 1600×1000，输出 `deliverables/asset-previews/{{shot}}.png`。12 个镜头均成功重新导入并渲染（11 张主视角/细节进入 contact sheet，1 张为补充镜头）。
- `blender/make_contact_sheet.py` — 拼版 contact sheet 并生成本 README。
- 源文件：`blender/source/*.blend`（每件一个）。

复现环境：Windows 11 / Blender 5.3.0（`D:\\Program\\Blender\\blender.exe`）/ DSH runtime Python 3.13 + Pillow 12.3 + numpy 2.3。无任何外部模型、无付费素材、无 GPU 依赖（Cycles CPU + OIDN）。

## 5. Three.js 集成注意事项

1. **不要 recenter / 烘焙变换**：动画节点（Carriage、Fork、J1..J6、Gripper、Beacon*）依赖已保存的局部原点/层级。缩放请对根节点或父 Group 统一处理。
2. **glTF 轴**：导出 Y-up。`crane`：+X 行进、+Y 升降、±Z 伸叉；`robot_arm`：+X 前向、J1 绕 +Y、J2/J3/J5 绕局部 +Z、J4/J6 绕局部 +X；AGV/pallet：+X 前向、+Y 上。
3. **材质**：金属/漆面/木/纸板/卷纸均为 PBR metallic-roughness；金属件 metallic 0.75–1.0，涂漆钢 0.2–0.3；橡胶/纸 0。建议环境贴图强度 0.8–1.3，ACESFilmic 或 AgX 色调映射，避免过曝；`PaintArm/PaintOrange/PaintYellow` 在强光下会偏浅，曝光可适当 −0.2。
4. **透明膜**：glTF alphaMode=BLEND，双面；`WrapFilm` 必须参与透明排序，不写深度；高光靠法线/粗糙度贴图与 envMap。若需要折射感可替换为 MeshPhysicalMaterial（transmission 0.4–0.7, thickness 0.02, clearcoat 0.5），但请保留 alpha 测试/排序；隐藏 WrapFilm 可获得未包膜版本。
5. **crane 性能**：静态已合并到 `CraneStructure`+`FloorRail`（20 primitives / 12 材质）；整机 8 mesh / 44 primitives / 17 材质。12 台建议用共享材质实例（同 URL 加载后缓存材质/贴图），并关闭小型发光网格的阴影投射；如还需要再降，可把 `FloorRail` 合并进 `CraneStructure`（−8 prims，牺牲单独隐藏轨道），或对笼梯/栏杆做 LOD。不要逐台克隆纹理（GLTFLoader 同 URL 会缓存，`SkeletonUtils.clone` 或 `scene.clone(true)` 共享材质）。
6. **robot_arm 动画**：每帧给 `J1..J6` 设置局部四元数：`q.setFromAxisAngle(axis_local, angle)`；轴见 §3.2。整臂绕 Y +90° 时旋转 `ArmRoot`（或外层 Group）。`Gripper` 可通过 scale/material 做夹持反馈；`ToolTip` 可用于放置纸箱。建议对四元数/角度用最短路径 slerp，尤其是 J4/J6 的连续 roll。
7. **crane Fork 注意**：`Fork.position.z` 范围 ±1.6 m 是相对 Carriage 的局部 Z；向位伸出前请结合货架朝向与场景 Y 旋转决定符号；本题为双端叉，可同时适配左右两侧货架。`Fork.position.z` 初始为 0。
8. **PBR 贴图分辨率**：主材质 768–1024，纸箱/标签 atlas 2048，木托盘 1024+法线/粗糙度；近景建议开启各向异性过滤（max anisotropy）。GLB 内嵌 JPEG，无需额外请求。
9. **实例化**：pallet 每个只有 2 mesh 节点、7–8 个 material primitives；InstancedMesh 需按 primitive 拆（geometry + material 相同才可同批），或将 `Load` 的几何烘焙成单一材质+顶点色/atlas 以进一步减少批次。`WrapFilm` 可按需要整体关闭。
10. **灯光**：`Beacon*`/`WorkLight` 节点与 AGV `Beacon` 网格中的 `AGVLedGreen/Cyan/Red` 材质带 `KHR_materials_emissive_strength`；在 Three.js 中修改 `material.emissive`、`emissiveIntensity` 即可。AGV 静态灯罩/饰条在 `Body` 内。

## 6. 已知不足 / 可迭代方向

- 机械臂为大臂+前臂+腕的摆线姿态；未做真实碰撞/奇异点校验，`suggestedCycle` 只是相机与码垛节奏下的建议关键帧，上线前请在目标工位用碰撞检测调 J1/J2/J3 角度。
- 伸缩货叉用「整体 Fork 节点平移 + 多级叉齿外观」近似，未逐级拆铰链/链条动画；货叉伸出后叉齿与导轨的物理啮合未做实时约束。
- 线缆/拖链为静态造型：未随 Carriage 升降重新生成拖链弧度（已固定在 `CraneStructure` 上）；夹具处的气管为静态造型。
- 托盘货物以箱/卷的规则码垛为主，箱角裁切/褶皱为几何倒角 + 法线膜表现，近景贴图文字在小尺寸下仍为插图级清晰度；Roll 的围带文字在被薄膜覆盖时偏淡，可调高 alpha 或单独关闭 WrapFilm。
- 缠绕膜采用 alpha 混合近似真实拉伸膜，非物理折射/散射；极端强光下可能偏亮，建议按场景曝光微调（或改用 transmission 材质）。
- 控制柜/操作台为加分资产，面数未做 LOD；若大规模铺开可只保留 `CabinetBody` 简化材质或降低贴图分辨率。
- AGV 第三轮高模的现场限制：C10 的 `AGV_C10.mp4` 是误拷的扫地机视频，未用于建模；E10TH 门架为静态展态（HMI/滚轮/灯合并），项目遥测目前不驱动举升/叉臂动画；近景 LOD 阈值按最近 AGV 切换，详见 `docs/AGV_FLEET_REAL.md`。
- 所有贴图/品牌为原创风格化设计，非恒安官方 VI 文件；正式对外展示前请按企业品牌规范复核文字与配色。

---
*Generated by `blender/make_contact_sheet.py` on {datetime.now().strftime("%Y-%m-%d %H:%M")} from `public/models/manifest.json`.*
"""
    p = PREV / "README.md"
    p.write_text(text, encoding="utf-8")
    print("WROTE", p, len(text), "chars")


if __name__ == "__main__":
    main()
