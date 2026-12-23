# 现场 AGV 车型、编号与替换记录

> 依据：`tutorial/AGV/设备ID设备类型所属楼层对应表.xlsx`、`tutorial/AGV/AGV图块.dwg`、两段现场视频 `910f16fd…raw.mp4` / `8bb9d6ae…raw.mp4`、四张参考图。  
> 生成日期：2026-12-23。

## 1. 现场结论：5 个区域，实际 3 种车型

Excel `Sheet1` 有 5 个地图分区列，表头把区域与车型写在一起；列内编号就是**现场车辆编号**，不是车型编号：

| 区域（Excel 表头） | 车型 | Three.js `kind` | GLB | 数量 | 编号范围（排序后） |
| --- | --- | --- | --- | ---: | --- |
| 3楼成品入库 | **C10** | `c10` | `agv_c10.glb` | 41 | 12101–12236 |
| 一楼成品出库（APR） | **E10TC** | `e10tc` | `agv_e10tc.glb` | 56 | 404–995 |
| 二楼成品拣选 | **E10TC** | `e10tc` | `agv_e10tc.glb` | 21 | 411–975 |
| 二楼辅助车间 | **E10TH** | `e10th` | `agv_e10th.glb` | 12 | 505–983 |
| 三楼辅助车间 | **E10TH** | `e10th` | `agv_e10th.glb` | 16 | 900–999 |

- 5 个区域合计 **146 台**，编号无重复。
- 车型只有 **3 种**：C10、E10TC、E10TH；两个 E10TC 区域、两个 E10TH 区域各复用同一 GLB。不是 5 台/5 种不同模型。
- 现场地图/旧场景里的 `AC101…`、`AL301…` 等只是旧场景键，已按“区域数量 + 顺序”映射到 Excel 现场编号；映射不再保留。
- 映射数据由 [`scripts/generate-agv-fleet.py`](../scripts/generate-agv-fleet.py) 从 Excel 重新生成到 `data-source/agv-fleet-real.json`；`scripts/build-layout.mjs` 只读该文件，不再按旧场景编号猜车型。

> 区域-场景位置配对是“同楼层、同区域、同数量”的一一对应（1F 56 / 2F 拣选 21 / 2F 辅助 12 / 3F 入库 41 / 3F 辅助 16）。如果现场某台车的编号需要改派到别的车位，需要同时改 `agv-fleet-real.json` 的 ids 顺序。

## 2. AGV图块.dwg 的尺寸

`AGV图块.dwg` 用 LibreDWG `dwgread -O minJSON` 解析（29,268 objects），三组图块集中在 `TUSK--设备` 层；`DIMENSION_LINEAR` 实测值给出整机轮廓：

| 车型 | DWG 尺寸（长 X × 宽 Z × 高 Y） | 依据 |
| --- | --- | --- |
| C10 | **1.1475 × 1.035 × 0.2558 m** | `DIMENSION_LINEAR` 1147.5、1035、255.8；另有 819.9/770、25 等局部尺寸 |
| E10TC | **1.28355 × 1.069 × 0.1695 m** | 1283.55、1069/1094.5、169.5；俯视图为超薄叉臂结构 |
| E10TH | **1.394 × 1.102 × 1.8804 m** | 1394/1360.5、1102/1069、1880.41/1711；带高门架 |

DWG 视图说明（2D 俯视/侧视）：

- **E10TC**：蓝色低矮车体 + 黑色承载顶面，前方两根长叉臂；对应现场视频 v1（托着红托盘滑入/顶起）与 `AGV_E10TC.webp` / `AGV1_E10TC.webp`。
- **E10TH**：蓝色底盘 + 黑色双立柱门架 + 前伸双叉，顶部红/绿信号灯；对应现场视频 v2（载着成品纸垛举升、旋转接驳）与 `AGV_E10TH.jpg`。
- **C10**：白色圆角低平台 + 黑色承载顶板 + 黑色底边/轮组、侧面白色条码牌；对应 `AGV_C10.jpg`。

尺寸结论也回写到 `public/models/manifest.json` 的 `models.agv_* .measured.bbox.size`。三份 GLB 的 Root 节点带细微等比缩放，保证包围盒严格等于 DWG 数值。

## 3. Blender 建模与编号

脚本：[`blender/build_agv_real.py`](../blender/build_agv_real.py)；源文件：`blender/source/agv_{c10,e10tc,e10th}.blend`；输出：`public/models/agv_{c10,e10tc,e10th}.glb`。

- Root 原点在地面中心，前进方向 +X，单位米，Blender Z-up / glTF Y-up。
- 全部车体/叉臂/门架/轮组/传感器/灯带合并为 `Root → Body / Beacon` 两个 Mesh，节点数与 draw call 低；没有把编号烘到模型里。
- **编号不是车型**：`buildEquipment.ts` 使用 Excel 编号生成 `agv number atlas`（一张 CanvasTexture，每台一个格子），按车型几何把编号牌贴在左右两侧；左右两面各自正常阅读，不使用镜像字体。编号牌位置随每台车当前 `x/z/yaw/y` 每帧更新。
- 一辆车一个编号贴图格，不复制 GLB；远景使用 fallback 代理，拉近后显示高模和编号牌。
- 旧四份 AGV GLB（`agv_lift.glb`、`agv_mover.glb`、`agv_apr.glb`、`agv_fork.glb`）已移除，不再使用。

## 4. 与现场/参考的差距（如实）

1. 现场视频是手机手持、目标移动且有遮挡；能确定轮廓/配色/机构关系，不能量到每一颗螺栓。尺寸优先取 DWG 标注。
2. 视频 v1 能看到 E10TC 叉臂托红托盘、v2 能看到 E10TH 门架举升；C10 只有图片与 DWG，C10 顶板是否带旋转/顶升机构未能从图块确认，本版做成静态低平台。
3. 编号牌在远景只显示为白色小牌；靠近（约 40–60 m 内且高模开启）能读到 Excel 编号。受 1600×1000 核显性能限制，没有为每台单独生成弯曲曲面贴花。
4. 未接真实 AGV/Lothar 遥测；车型/编号是静态配置映射，现场改车号或换车型需重新生成 `agv-fleet-real.json` 并重新加载。
