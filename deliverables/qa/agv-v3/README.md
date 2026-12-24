# AGV 第三轮高模重建 · 运行场景核对截图（agv-v3）

时间：**2026-12-24**。生产构建 `http://127.0.0.1:8787`（Edge headless，1600×1000，DPR 1，`?post=off&ao=off`），隐藏 HUD/Toast。
截图脚本：`scada3d_new/.tmp/shot-agv-v3.mjs`（Playwright；相机由 `__twinDebug.setCamera` 按车辆位姿 + 相对偏移摆放）。

| 截图 | 车型 | 场景位置 | 核对要点 |
| --- | --- | --- | --- |
| [`01-c10-v3.png`](01-c10-v3.png) | C10 | 3F 成品入库 `12151` | 直立高腰线珍珠白壳、四只外露胎纹大轮 + 黑轮眉 + 合金螺栓、转盘缝、**真实开孔**石墨顶板（12 大孔 / 8 小孔 / 中心方孔，孔底可见沉头金属面）、前端红色急停与青色竖向示廓灯、侧控制面板白盖与状态灯。远处同批 C10 也在同一高模批次内。 |
| [`02-e10tc-v3.png`](02-e10tc-v3.png) | E10TC | 2F 成品拣选 `421` | 钴蓝超薄壳 + 石墨三叉梳状顶板，两条长槽**前端贯穿**、槽内可见铝承托板/导向条/前端银色停止块；中叉 TUSK 标牌、前端绿色灯带与红色急停、侧裙蓝底 E10-0C3T 标牌。 |
| [`03-e10th-v3.png`](03-e10th-v3.png) | E10TH | 3F 辅助车间 `901` | 同族钴蓝三叉底盘 + 石墨护角/绿灯条/急停、下沉电池检修口；单根后置门架：双深灰导轨 + 铝直线导轨 + 拖链 + 蓝色 U 形下护罩（螺栓排 + 红色复位）+ HMI（挂在 −Y 导轨）+ 铝颈环 + 钴蓝顶罩绿色灯带 + 顶部传感器。 |

![C10](01-c10-v3.png)

![E10TC](02-e10tc-v3.png)

![E10TH](03-e10th-v3.png)

## 核对结论

- **外廓**：三个 GLB 的实测 `bbox.size` 与 DWG 标注完全一致（误差 < 0.1 mm）：
  - C10 `1.1475 × 0.2558 × 1.035 m`（X×Y×Z，Y 向上）
  - E10TC `1.28355 × 0.1695 × 1.069 m`
  - E10TH `1.394 × 1.8804 × 1.102 m`
  由 `blender/validate_assets.py` 校验，`public/models/manifest.json` 记录实测值。
- **面数/预算**：C10 49,848 tri（预算 50k）、E10TC 18,552、E10TH 30,786（预算 35k）；GLB 2.45 / 1.24 / 1.72 MB，均远低于 8 MB 上限。
- **运行**：页面 `ERRORS 0`（0 console error / 0 pageerror），`__twinDebug.stats()` 约 58–73 draw calls、2.24M triangles；三车型均由 `GLTFLoader → instanceModel → InstancedMesh` 加载，编号牌为运行时 canvas 图集叠加，未烘进 GLB。
- **编号牌**：C10 落在前后轮之间的平整白壳面，E10TC / E10TH 落在蓝色侧裙；左右两侧文字均正向可读。
- **E10TH 隔离说明**：为看清整根 1.88 m 门架，本张 QA 临时隐藏了遮挡镜头的 `props` / `conveyors` / `loads` 与其它设备批次；正常场景不隐藏。E10TC 那张保留了真实货架与地面标线。

## 与造型相关的其他资料

- Studio 渲染（Cycles CPU，1600×1000 / 96 spp）：[`deliverables/asset-previews/agv_c10.png`](../../asset-previews/agv_c10.png)、[`agv_e10tc.png`](../../asset-previews/agv_e10tc.png)、[`agv_e10th.png`](../../asset-previews/agv_e10th.png)
- 建模依据与逐项取舍：[`docs/AGV_FLEET_REAL.md`](../../../docs/AGV_FLEET_REAL.md)
- 上一轮（第二轮）场景核对留档：[`deliverables/qa/agv-real/`](../agv-real/README.md)
