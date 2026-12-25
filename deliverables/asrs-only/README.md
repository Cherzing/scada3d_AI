# 立体库模式（asrs-only）交付截图 · 完整立库版

拍摄日期：2026-12-25（1F+2F+3F 详图全套）。场景：货架 / 堆垛机 / 库端 Murata 输送 / 西翼库前库后区 / 2F·3F 端头配套 / 离线缠膜机 / 两道分区防火墙；不建墙、柱、屋面、楼板。

| 文件 | 内容 |
| --- | --- |
| `01-overview.png` | 西南俯瞰：西翼出库/空托盘/缠膜区 + 12 巷 × 48 排货架 + A/B/C 三区（两道 z=92.66 / 63.86 分区墙）+ 东侧 3F 入库线 |
| `02-asrs-aisle-view.png` | 「立体库区」机位：沿 12 条巷道纵深看货架 / 堆垛机 / 三区防火墙 |
| `03-west-wing.png` | 1F 西翼：9 条 14.2m 双排托盘线（2×12 托盘位）+ 7 条 13.2m 链式线 + 离线整形 2 + 离线缠膜 1 + 空托盘垛 54 + AGV 56 + 19 个接驳口 |
| `04-top-view.png` | 俯视：西翼 + 货架大厅 + 东侧 3F 入库线 / 占位块 / 充电桩 / AGV |
| `05-3f-inbound-agv.png` | 3F 入库线（63 段）+ 东端占位块 13（低模框架）+ 充电桩 6 + AGV 21（A 区视角，防火墙为背景） |
| `06-2f-picking.png` | 2F 东端：入库输送 3 段 + 牙叉落地机 2 + 移栽 2（承托平台，无整层楼板） |

对应数据：`src/data/site-layout.json` 的 `structure.mode = 'asrs-only'`、`structure.ground`、`structure.workDecks`、`structure.fireWalls`、`layout.aux`（199 项）、`layout.wrappers`（3 台）、`layout.agvs`（77 台）。
回归测试：`server/tests/layout-apron.test.ts`（4 条）、`scripts/audit-cad-consistency.mjs`（33 项）、`scripts/smoke.ts`（19 项）。
口径与决策见 `docs/SITE_RECONSTRUCTION.md` §0、`docs/ASRS_FULL_SCENE_ANALYSIS.md` §8。
