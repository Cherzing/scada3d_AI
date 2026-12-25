# HENGAN 重庆三期 · 工业资产与材质美术 — Blender 生产管线

本目录是 10 件写实 PBR 资产的**唯一来源**：所有几何、倒角、UV、PBR 材质、纸箱印刷、铭牌、警示牌、HMI 画面都由脚本生成；没有导入任何外部模型、付费贴图或第三方品牌素材。全部内容为本项目原创（`HENGAN / 恒安 / HA-410 / SC-01 / SC-03 / AGV-L03 / AGV-M07` 等为场景化原创命名与设计）。

## 一键重建

推荐用 DSH runtime Python（带 Pillow + numpy）运行编排脚本；它会自动调用 Blender 5.3：

```powershell
cd D:\Work\Program\01_git_project\.agents\worktrees\dsh-c0b62edf-9c7d\scada3d
& "C:\Users\31326\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" blender\build_assets.py
```

常用参数：

| 参数 | 作用 |
|---|---|
| `--skip-textures` | 复用 `blender/textures/` 已有贴图（改完几何时最快） |
| `--no-render` | 只重建 GLB + `.blend` + manifest（约 30–40 s） |
| `--no-models` | 只跑预览渲染 / contact sheet |
| `--draft` | 800×500 / 24 spp 快速迭代渲染 |
| `--shots=crane_dual,robot_arm` | 只渲染指定镜头 |

手动分步：

```powershell
# 1) 贴图（Pillow/numpy）
& $py blender\generate_textures.py
# 2) 建模 + 导出 GLB / .blend（Blender 5.3 无头）
& 'D:\Program\Blender\blender.exe' --background --python blender\build_models.py
# 3) 解析 GLB 写 manifest（纯 Python）
& $py blender\build_manifest.py
# 4) 重新导入 GLB 做 Cycles 预览（同时验证 GLB 可读）
& 'D:\Program\Blender\blender.exe' --background --python blender\render_previews.py -- --shots=crane_dual,crane_single,...
# 5) contact sheet + 预览 README
& $py blender\make_contact_sheet.py
```

要求：Blender 5.3（`D:\Program\Blender\blender.exe`）、Windows 11；渲染仅用 Cycles **CPU** + OIDN 降噪，不依赖 GPU。runtime Python 3.13 / Pillow 12.3 / numpy 2.3。

## 文件结构

```
blender/
  generate_textures.py     PBR 贴图、纸箱 atlas、标签/铭牌、HMI、crane/pallet atlases
  build_lib.py             MeshBuilder（倒角盒/圆柱/管/挤出/UV）+ PBR 材质库 + glTF 导出
  build_crane.py           SC-01 单立柱 / SC-03 双立柱堆垛机（19.5 m）
  build_arm.py             HA-410 六轴码垛机械臂（ArmRoot→J1..J6→Gripper→ToolTip）
  agv_geo.py               第四轮 AGV 几何工具箱（Solid + 精确布尔 + 曲面铺贴）
  build_agv_c10.py         C10 珍珠白低平台 AGV（1125×820×255.8）
  build_agv_e10tc.py       E10TC 超薄三叉梳状 AGV（1250×1069×178.5）
  build_agv_e10th.py       E10TH 单门架举升 AGV（1361×1069×1880.4）
  build_agv_real.py        第三轮 AGV 实现（保留材质库与旧版对照）
  build_agv.py             AGV-L03 潜伏顶升 AGV、AGV-M07 辊筒搬运 AGV（早期占位）
  build_pallets.py         pallet_tissue / pallet_kraft / pallet_roll（木托盘+货品+缠绕膜）
  build_facilities.py      control_cabinet / hmi_pedestal（可选设施）
  build_models.py          Blender 入口：依次重建所有资产
  build_assets.py          外部 Python 一键编排（贴图→模型→manifest→渲染→sheet/README）
  build_manifest.py        纯 Python GLB 解析 + 集成元数据 → public/models/manifest.json
  render_previews.py       重新导入 GLB + 程序化摄影棚 + Cycles CPU 渲染
  make_contact_sheet.py    总览拼版 + deliverables/asset-previews/README.md
  texture_sources ...      → 见 blender/textures/
  source/*.blend           每件资产一个 .blend 源文件（含材质节点/贴图引用）
  textures/                全部生成贴图（同时会被打包进 GLB；.blend 引用此处）
  README.md                本文件
```

相关输出：

- `public/models/*.glb`：10 件 GLB（纹理内嵌，无 Draco 压缩，GLTFLoader 可直接加载）
- `public/models/manifest.json`：实测 bbox、三角面、mesh/primitive/材质数、节点层级、世界枢轴、动画轴与范围、telemetry 换算
- `deliverables/asset-previews/*.png`：13 张 1600×1000 / 96 spp Cycles 渲染（11 张主视角/细节 + 2 张补充镜头）+ `contact-sheet.png` + 预览/集成 `README.md`
- `.asset-cache/`：构建/渲染日志与临时检查文件（可删除，不参与交付）

## 设计要点

- **全部 PBR**：金属（`SteelBrushed` / `Galvanized` / `DarkSteel` / `Chrome`）、涂漆钢（`PaintGraphite` / `PaintOrange` / `PaintYellow` / `PaintArm` / `PaintLightGray`）、橡胶、蓝色硅胶、木纹（basecolor + roughness + normal）、瓦楞纸、塑料、玻璃传感器窗、发光 LED 材质（`Beacon*` / `WorkLight` / `AGVBeacon`）、透明拉伸膜（alpha blend + normal + roughness）。
- **原创印刷**：2048² tissue / kraft 纸箱 atlas、2048² crane 标签 atlas、牛皮纸卷 / 大卷纸围带、铭牌、警示标签、HMI 控制台界面、AGV 状态屏、出库标签，均由 Pillow 程序化绘制。
- **合理面数**：crane 81.8k / 86.9k ≤ 90k；arm 49.6k ≤ 70k；AGV 42.9k / 20.7k / 18.6k ≤ 50k（C10 预算 50k，E10 系列 35k）；pallets 8.2k / 14.6k / 13.7k ≤ 15k；单文件 1.17–5.36 MB（< 8 MB）。
- **面向 Three.js**：
  - Crane：`Carriage` / `Fork` / `BeaconRed` / `BeaconAmber` / `BeaconGreen` / `WorkLight` 精确命名；静态合并为 `CraneStructure` + `FloorRail`；标签 atlas + 小材质合并，静态 20 primitives / 12 材质，整机 44 prims / 17 mats（原 69 / 31）。
  - Robot：`ArmRoot→J1→…→J6→Gripper→ToolTip`；每级 origin 在轴心，局部四元数、局部轴、建议角度/范围、suggestedCycle 全部在 manifest。
  - AGV：根 `Root`（地面中心，前向 +X）→ `Body`（静态合并）+ `Beacon`（发光灯网格，材质可独立改 emissive）；三车型共用一套 `AGV*` 材质，编号牌运行时生成。
  - Pallets：每个仅 2 个 mesh 节点（`Load`、`WrapFilm`），7–8 个 material primitives；2048² 印刷 atlas；膜透明可隐藏/替换。

## 校验与复现记录

- `render_previews.py` 每个镜头都从 `public/models/*.glb` **重新导入**到全新 Blender 场景再渲染；所有 13 个镜头成功 = GLB 在 Blender 5.3 可正常读取、材质/贴图可还原。
- `build_manifest.py` 独立于 Blender 解析 GLB：核对节点层级、世界枢轴、bbox、三角形数、primitive/材质/贴图数量；修复了早期 `bboxLocal` 字段歧义（现为 `bboxWorld`）及命名不一致。
- 迭代记录：
  1. 贴图/标签初版 → 修正铭牌排版溢出、警示标签中英文重叠；
  2. Crane 初版 11 mesh / 69 prims / 31 mats；将 5 个静态对象合并为 `CraneStructure`，后将标签合入 atlas、小材质映射到既有 PBR 材质 → 8 mesh / 44 prims / 17 mats；`Carriage` 柜体位置与三色灯柱高度重排，货叉在细节镜头可见；
  3. Arm 初版 J5=+32° 导致总高 3.44 m、夹具偏仰 → 调到 J5=+8°，绑定 3.43×3.28×0.92 m、ToolTip 世界 Z≈2.93 m；细节镜头改为完整展示腕部/吸盘；
  4. AGV 灯带错位、轮拱过小、mover 面数 38k → 修正灯带/裙边/轮拱，缩减辊筒轴承细节后 mover 31.2k；重排 lift 电控柜到叉齿之间以露出叉齿；
  5. Pallets 初版膜 alpha 0.23 过乳白、材质 11–13 → 膜 alpha 0.125 + 法线加强，纸箱/标签合入 2×4 atlas，材质槽降至 7/8/8，膜下印刷可读；相机拉远避免切顶；辊筒/木托盘按新配色重渲。
  6. Crane 基础配色由浅橙改为更饱和的工业安全橙/黄（`#E4700B` / `#F0AA10`），`PaintArm` 同步调整；重新内嵌。
  7. AGV 第三轮（2026-12-24）：C10 壳体改 10 截面直立高腰线放样 + 真实打孔顶板（12 大孔/8 小孔/中心方孔）+ 双层轮眉，49.8k tris；E10TC 顶板槽改为前端贯穿 + 槽内铝承托面/停止块，18.6k tris；E10TH 门架重做（深灰挤出导轨 + 铝直线导轨 + 拖动链 + HMI 落到 −Y 导轨）并把顶板贴图压暗至石墨色，30.8k tris。
  8. AGV 第四轮（2026-12-24，按 DWG 标注重新放样）：纠正 C10 车宽口径（1035→**820**，1035 是转盘顶板）；C10 改为 12 截面对称放样 + 真实轮拱（`EXACT` 布尔挖穿）+ Ø208 驱动轮/Ø76 万向轮 + Ø300 转盘 + 1035×770 打孔顶板，42.9k tris。E10TC/E10TH 顶板改用按 DWG 实测的梳状轮廓（外叉 1229.5×222、中叉 942×255、槽 185 贯穿到叉尖）并用耳切三角化修掉凹多边形黑面；新增曲面铺贴（侧壁面板/检修口/传感器凹坑全部贴合壳体），20.7k / 18.6k tris。E10TH 门架按 DWG 移到叉尖反向 x=+556.5，并补上外侧面绿色状态灯条与顶部测距传感器。

## 说明

- 本目录只写 `scada3d/blender/`、`scada3d/public/models/`、`scada3d/deliverables/asset-previews/`、`scada3d/.asset-cache/`，未触碰 `src/`、`server/`、`config/`、`shared/`。
- 所有产物可删除后用一键命令重建；`blender/source/*.blend` 是构建产物；若修改脚本，请同步更新 manifest 中的元数据（`build_manifest.py` 内手写说明）与 `deliverables/asset-previews/README.md`（由 `make_contact_sheet.py` 自动生成）。
