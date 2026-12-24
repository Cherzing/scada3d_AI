# 1F 靠货架 Murata 双链输送机带：DWG 还原与对齐修复

> 问题：旧 `site-layout.json` 中 1F `ASRS-APRON` 48 段来自 `cad_1f_floorplan.html` 的旧派生数据，被压成 `1/2 m × 1/1.2 m` 的通用链条机/滚筒机，各排东端出现在 x=5.8 / 7.05 / 7.8 三个位置，部分直接伸入货架；`buildConveyors.ts` 又把它画成单张皮带 + 稀疏电机盒，与现场照片的双链、蓝梁、黄护边、每单元电机不一致。

## 1. DWG 权威源（逐图元）

- 输入：`tutorial/AGV/重庆恒安编号图纸.dwg`（AC1032，LibreDWG minJSON 2,051,985 对象）。
- 位置：Model_Space 块 `A$C13AE4415`（handle 2660404，插入点 -181565.6, 9200.2）→ 图层 `04_Murata_cv`。
- 结果（已归档 `data-source/dwg_apron_1f.json`）：**22 个横排、48 个 INSERT 单元**。
  - 大单元 `bh 2181471`：22 个，外廓 **2500 × 1260 mm**；1000×1200 托盘框、两侧链线、双黄边带（90 mm）、端柱与驱动符号。
  - 中单元 `bh 2663593`：19 个，外廓 **1800 × 1060 mm**；1200×1000 托盘框。
  - 短单元 `bh 2665091` 4 个 + `bh 2662826` 3 个：外廓 **1120 × 1260 mm**；左右手传感器位置不同。
- 每排串联（西→东，单元间 **20 mm** 间隙）：
  - `1800 + 2500` → 外廓 **4320 mm**，13 排；
  - `1800 + 2500 + 1120` → **5460 mm**，6 排；
  - 单 `2500` → **2500 mm**，2 排；
  - `2500 + 1120` → **3640 mm**，1 排（y=36436.8）。
- 朝向：`rot=0°/180°` 成组交替，决定端部传感器/驱动朝向。

## 2. 修改

| 文件 | 修改 |
| --- | --- |
| `data-source/dwg_apron_1f.json` | 新增 DWG 外廓数据：22 排、48 单元、块 handle、A-frame 坐标、规格、串联顺序。 |
| `scripts/build-layout.mjs` | 1F 不再抄 HTML 的 48 个旧链/辊段，改读 DWG 数据逐排重建；保留旧 `P01001…P01092` 逻辑 ID 并顺序重绑（`P01004` 仍为靠货架大单元）；`deckHeight=0.72 m` 为照片装配值（DWG 平面无高度标注）。**后续更新（货架 4 排闭环后）**：已废弃“东端统一 x=5.85 m、北端排 z=62.56”的临时锚点，改为与货架同一刚体映射 `x_west = ax0_mm/1000 - 93.4455`、`z = 54.0 - A_y/1000`（吸附至货架排精确 Z）。 |
| `src/three/types.ts` | `Conveyor` 新增 `template/unitType/chainCount/palletFrame/dwgHandle/dwgBlock/dwgRowY` 等溯源字段。 |
| `src/three/materials.ts` | 新增现场钢蓝 `convBlue`、深蓝台面 `convBlueDark`。 |
| `src/three/buildConveyors.ts` | `template="murata"` 独立建模：蓝色长纵梁/端座/横撑、中央深蓝台面、**左/右两条链道 + 逐节链板（每单元约 32–44 节）+ 两端链轮**、每单元一套减速电机/齿轮箱/风扇、双黄护边、蓝支腿/调平脚、端部光电；不再使用 `idx%5` 随机电机或整张皮带。其它楼层/带外输送机保留通用模型。 |
| `server/tests/layout-apron.test.ts` | 3 条 DWG 回归测试：22 排/48 单元/外廓/20 mm 间隙/逐单元 DWG `ax0_mm` 西端对齐与全局最小西端 0.515 m/货架共线/规格数量/货架 12 巷道×4 排=48 排、117.6 m·9层·2.25 m·1.2 m 深不回退。 |
| `docs/SITE_RECONSTRUCTION.md`、`README.md` | 更新来源、尺寸口径与限制说明。 |

## 3. 验证

- `node scripts/build-layout.mjs`：`conveyors=740`（1F 282 / 2F 273 / 3F 185）不变；`murata` 48 单元，19 中 + 22 大 + 7 短。
- `npm run build`：前后端 TypeScript typecheck 通过，Vite build 1732 modules 通过，esbuild server bundle 通过。
- `npm run test:server`：**48 / 48 通过**。
- Playwright/Edge 实机渲染：`deliverables/qa/apron/`（无 console error）：
  - `01-murata-closeup.png`：双链、链轮、蓝梁、黄护边、电机特写；
  - `02-apron-alignment.png`：多排靠货架带，端面统一贴齐货架西端；
  - `03-apron-bank.png`：三单元排（1800 + 2500 + 1120 mm）近景；`03-apron-top.png`：带区俯视；
  - `04-overview.png`：默认总览可正常加载；
  - `report.json`：15 组 Murata 实例化部件计数：纵梁96、端座96、横撑144、台面48、链床96、链板1620、链轮192、护边96、电机96、齿轮箱48、风扇48、支腿192、地脚192、传感器杆48、传感器48。
- 实例化后渲染统计：DC=3280、三角形≈13.79 M（与修复前≈13.79 M 同一量级）。

## 4. 口径与未闭环项（不要当作 DWG 实测）

- **已确定**：单元外廓/托盘框/链线/黄边来自 DWG 匿名块图元；48 插入、22 排、20 mm 间隙、4320/5460/3640/2500 排外廓、117.6 m 货架、21.3–21.4 m 货架高/2.25 m 层距来自 DWG。
- **装配锚点（已更新）**：早期版本因货架平面未闭环，临时以“每排东端=5.85 m、北端排 z=62.56”为装配约束；在解出 `A$C13AE4415` 内全部 12 组（8 个 `xhs` + 4 个 `RACK 双工位`）的真实 4 排平面后，该临时约束已废弃。现在靠货架输送带与货架共用同一刚体映射（`SCENE_X_FROM_DWG=-93.4455 m`、`SCENE_Z_FROM_DWG=54.0 m`），单元 `ax0_mm`、排 `A_y` 均为 DWG 局部实测值，仅整体平移到场景坐标系。
- **未证/需现场复核**：`deckHeight=0.72 m`、电机/链轮/支腿具体外观按现场照片建模，DWG 平面不给这些高度/外观；DWG 托盘位文字 `42864` 与按实测几何计算的 48 排 × 98 位 × 9 层 = 42336 存在差异（以实测几何为准）；2F/3F 输送机仍为旧派生通用模型，未宣称 Murata 实测规格。
