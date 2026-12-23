# AGV 实车替换核对截图

来源：production 8787（Edge headless 1600×1000，DPR1，无后处理），隐藏顶部/侧栏 HUD 以看清模型与车身编号。

| 截图 | 车型 | 场景位置 / 可见点 |
| --- | --- | --- |
| `01-c10-number-labels.png` | C10 | 3F 成品入库区；白色低平台 + 黑色顶板，车身可读 `12102`、`12103` 等现场编号 |
| `02-e10tc-number-labels.png` | E10TC | 1F 成品出库区；超薄蓝色车体 + 黑色承载面 + 前伸双叉臂，侧面编号牌 |
| `03-e10th-number-labels.png` | E10TH | 2F 辅助车间；蓝色底座 + 门架双立柱 + 叉臂，顶部红/绿指示灯 |

核对要点：

- 编号是 Excel 的 AGV 车辆编号，不是车型；车型由区域（Excel 列）带入的 GLB 决定。
- 三张图分别对应 `agv_c10.glb` / `agv_e10tc.glb` / `agv_e10th.glb`，模型尺寸与 `AGV图块.dwg` 标注一致。
- 对照视频：`910f16fd…mp4`（E10TC 托红托盘）、`8bb9d6ae…mp4`（E10TH 门架举升）、参考图 `AGV_C10.jpg`。

这些截图是交互场景核对用图，不是 Cycles 工作室资产预览；造型取舍/未确认项见 `docs/AGV_FLEET_REAL.md`。
