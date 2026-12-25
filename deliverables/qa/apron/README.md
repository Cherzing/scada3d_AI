# 1F 靠货架 Murata 双链输送机带 · 交互场景核对截图

> 本轮重建：2026-12-24 ~ 25。用现场 5 张照片 + 2 段视频逐帧对照，把 `template="murata"` 的 48 个单元（1F 22 排）按现场构造重做；
> 依据与改动见 [`docs/APRON_DWG_FIX.md`](../../../docs/APRON_DWG_FIX.md)。

服务：production `http://127.0.0.1:8787`；Edge headless 1600×1000 DPR1，`?quality=high&post=off&ao=off&adaptive=off`。
取景时隐藏 HUD 并把画布铺满视口（新版 UI 是 `.app-frame` 整页网格，只藏栏位会留下空列），第 5 张再恢复真实排版与默认总览。

| 截图 | 机位 | 核对要点 |
| --- | --- | --- |
| [`01-murata-closeup.png`](01-murata-closeup.png) | 三单元排（z=76.149，x 17.054→22.595）西端低机位 3/4，fov 55 | 满宽**蓝色花纹钢板**（菱形防滑纹 + 每 ~0.42 m 一道浅横向折弯筋）、**两条 2.5″ 滚子链**（链板/滚子/销轴头立着，顶面略高出台面）、深腹蓝色槽梁（约 0.30 m 高）、贴地短腿 + 可调地脚、端部光电（不锈钢立杆 + 灰色光电头）。**两侧无黄护栏**。 |
| [`02-drive-station.png`](02-drive-station.png) | 该排大单元（CV1F-047，2.52×1.26 m）正上偏西俯视，fov 45 | 台面**凹槽几乎占满全宽**（两侧只剩窄边唇）、槽底低约 0.19 m；槽内卧式蜗轮蜗杆减速机：散热筋电机筒 + 风扇罩 + 方形蜗轮箱 + 侧挂接线盒 + 黑色电缆半环；凹槽**沿输送方向两端各一块芥末黄聚氨酯护垫**（横跨幅宽、顶面高出台面约 60 mm、兼作端壁）；凹槽两端台面接缝上**镀锌压板 + 一排朝上螺栓**。 |
| [`03-apron-bank.png`](03-apron-bank.png) | 同一排 + 相邻两排，fov 50 | 多排并列时与货架柱脚的空间关系：各排**东端停在货架西端线之前**、无穿模；排内三单元（1800 + 2500 + 1120 mm）间 20 mm 间隙可见。 |
| [`04-apron-alignment.png`](04-apron-alignment.png) | 带区西侧中段高位（y=9）向东南斜看，fov 54；**只显示 1F** | 整片带区：19 条排（13 条双单元 + 6 条三单元）的**西端面齐于 x=17.054 m**（画面里黄护垫端头首尾相接成一条线）；2 条单单元排（z=50.00 / 107.86）退到 x=18.873 m；另 1 条双单元排（z=85.75，`2500+1120`）西端在 x=18.843 m。各排向东正对各自所服务的货架排。 |
| [`05-overview.png`](05-overview.png) | 默认「全景总览」preset（含完整 HUD） | 带区不破坏总览；本张同时是**当前 UI 主题**下的真实排版（亮色 + 冷青，框架式布局）。 |

核对要点：

- **构造来自现场照片/视频，不是 DWG 平面**：DWG 只给 22 排 / 48 单元的外廓（2500×1260、1800×1060、1120×1260 mm）、20 mm 间隙与排位；台面花纹、双链、凹槽/减速机、黄护垫、压板螺栓、短腿地脚均为按图建模的装配推断，`deckHeight=0.72 m` 也是装配值。
- **删掉的两样旧构造**：整张皮带（现场是花纹钢板 + 两条滚子链）、两侧黄护栏（现场没有）；旧模型的细高支腿也换成 0.30 m 深腹梁 + 短腿地脚。
- **部件全部实例化**：`murata-*` 38 组 InstancedMesh，`report.json` → `info.parts` 逐组计数（例：deck 7 组 212 片、side-beams 96、chain 链板/滚子/销轴/绕端 15,092、sprockets 192、motors 89、gearboxes 171、yellow-pads 164、cover-plates 82、sensors 48）。
- `report.json` 字段：`errors`（pageerror + console.error，本次 `[]`）、`derived`（从 `site-layout.json` 反推的排数/单元数/取样排/驱动单元/deckY）、`shots`（每张实际机位）、`info.parts/stats/profile`、`generatedAt`。
- 本次实测：`calls 377`、`triangles 5.57 M`、`instances 367,377`、`meshes 452`（与上一轮 8.28 M 的差异来自其它场景部件并发精简，不是本带区被删）。

复现：

```powershell
# 1) 花纹钢板贴图（1024²，1 m² 可平铺：反照率 + 法线 + 粗糙度）
python scripts/gen-conveyor-textures.py

# 2) 先跑起场景服务（build 后 npm start，或 node server/dist/index.js）
node scripts/render-apron-qa.mjs            # 默认 http://127.0.0.1:8787
node scripts/render-apron-qa.mjs --url http://127.0.0.1:8787 --headful
```

脚本**不写死坐标**：从 `src/data/site-layout.json` 里 `floor==='1F' && template==='murata'` 的单元分组到排，
取单元最多的中部排做近景/驱动站，取全部排的最小西端面做 04 机位——DWG 重映射后仍可用。

相关文件：

- 建模：[`src/three/buildConveyors.ts`](../../../src/three/buildConveyors.ts)（`murata` 分支）、[`src/three/materials.ts`](../../../src/three/materials.ts)（`convBlue/convDeck/chainSteel/sprocketSteel/motorGray/padYellow` 等）
- 贴图：[`scripts/gen-conveyor-textures.py`](../../../scripts/gen-conveyor-textures.py) → `public/textures/conv_deck{,_normal,_rough}.jpg`
- 布局：`src/data/site-layout.json` 的 1F `murata` 单元（由 `scripts/build-layout.mjs` 从 `data-source/dwg_apron_1f.json` 生成）
