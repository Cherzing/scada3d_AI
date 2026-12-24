# AGV 高模重建 · 交互场景核对截图

> **历史留档（第二轮）**：本目录对应 2026-12-23 的第二轮模型（C10 32,484 / E10TC 11,602 / E10TH 18,948 tri）。第三轮（2026-12-24，C10 49,848 / E10TC 18,552 / E10TH 30,786 tri）的场景核对见 [`../agv-v3/README.md`](../agv-v3/README.md)。

时间：2026-12-23 第二轮重建模。production 8787（Edge headless 1600×1000，DPR1，`?post=off&ao=off`），隐藏 HUD 与 Toast；AGV 高模均由 `GLTFLoader → instanceModel → InstancedMesh` 加载。

| 截图 | 车型 | 核对位置与要点 |
| --- | --- | --- |
| [`01-c10-remodel.png`](01-c10-remodel.png) | C10 | 3F 入库区 `12151`；白壳、胎纹四轮/轮拱、转盘+浮动石墨顶板刻线/孔/螺栓、前右 LiDAR 与急停、青色示廓灯；左侧可读车号 `12151`。 |
| [`02-e10tc-remodel.png`](02-e10tc-remodel.png) | E10TC | 2F 拣选区 `421`；钴蓝薄壳 + 石墨三叉梳状顶板、外叉长/中叉短、露出铝承托槽、包角绿灯管、红急停；左侧可读车号 `421`。 |
| [`03-e10th-remodel.png`](03-e10th-remodel.png) | E10TH | 3F 辅助车间 `901`；同族三叉底盘 + 单根后置举升门架（双导轨/导轨压条/滚轮座/蓝色 U 形下护罩/操作屏幕/蓝顶罩灯带/顶部传感器）；左侧可读车号 `901`。为看清整根高门架，本张 QA 临时隐藏了遮挡镜头的 `props`、`conveyors`、`loads` 与其它设备批次；正常场景不隐藏。 |

核对要点：

- 三个 GLB 的外廓严格归一化为：C10 `1.1475 × 0.2558 × 1.035 m`（X×Y×Z，Y 向上）、E10TC `1.28355 × 0.1695 × 1.069 m`、E10TH `1.394 × 1.8804 × 1.102 m`；`manifest.json` 与 `blender/validate_assets.py` 复核通过。
- 现场 146 台编号与车型来自 `data-source/agv-fleet-real.json`；编号是运行时白底图集，不是车型名。高模单件三角面：C10 32,484 / E10TC 11,602 / E10TH 18,948。
- 本次 QA 顺带定位并修复了 LOD 的一个真实问题：过去按“同楼层+同车型批次的平均中心”判距离，像 3F E10TH 这种分散在多个辅助车间的批次，即使镜头贴近某一台仍显示远景代理盒。现改为按批次中**离镜头最近的 AGV** 切换高模。
- 页面 0 console error / 0 pageerror；C10/E10TC 两张保留真实场景遮挡与设施背景；E10TH 为门架隔离核对图。
- 造型与 Studio 预览见 [`deliverables/asset-previews/agv_*.png`](../../asset-previews/README.md) 与 [`docs/AGV_FLEET_REAL.md`](../../../docs/AGV_FLEET_REAL.md)。
