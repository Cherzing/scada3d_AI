# HENGAN 3D-SCADA 亮色改版：布局与配色分析

> 范围：**只做分析与方案，不改业务代码**。本轮未修改 `src/`、`public/`、构建配置、`index.html`。
> 新增物仅为 `docs/ui-redesign/` 下的本报告 + 对照图 + 两个核算脚本。
> 日期：2026-12-24 ｜ 现状实拍：`reference-live.png`（1910×1035，= 1530×829 CSS @1.2485 DPR）｜ 用户本轮提供的三张裁剪图（左栏 / 顶栏 / 右栏）

---

## 0. 一句话结论

**「黄黑」丑在两件事，不是黄色本身：① 琥珀同时当品牌色、交互色、选中态、主按钮、进度条、焦点环六种角色；② 视野少不是栏太宽，而是 栏 + 两侧 scrim + 四周 vignette + 悬浮 dock 四层叠加，把 52.9% 的中缝又压到 35.4% 全亮。**

亮色化必须同时做三件事，只做第一件会变成"白底上放一个看不清的橙按钮"：

1. **配色**：交互色从琥珀换成**冷青（teal）**，琥珀降级为**仅 warning 语义 + 品牌 logo**。现行色值直接搬白底 **13 项全部不达 4.5:1**（琥珀在白底只有 2.13:1）。
2. **布局**：从"浮层压在画布上"改成**框架式**（顶栏/左右栏/底栏在流内，画布居中内嵌）。这一项同时干掉 scrim、vignette、dock 遮挡三个视野杀手。
3. **3D 视口**：先做 **L1（亮壳 + 深色视口）**——UI 全亮、3D 保持现有黄昏光照，改动只在 CSS。**L2（亮壳 + 日光视口）** 需要改天空/雾/结构材质/自发光强度，成本高一个量级，列为第二阶段。

1530×829 下的量化结果：

| 指标 | 现状 | 建议 | 变化 |
| --- | ---: | ---: | ---: |
| 顶栏高 | 84 / 72（≤840） | **56** | −28 px |
| 左栏宽 | 298（24 外边距） | **264（16）** | −34 px |
| 右栏宽 | 374（24 外边距） | **340（16）** | −50 px |
| 两侧 scrim | 410 / 480 | **0** | 全删 |
| vignette | 径向 + 上下 linear + inset 220px | **0** | 全删 |
| 底部 dock | 悬浮 46 高，压在地面线 | **底栏内 40 高** | 不再遮挡 |
| **画布可见宽** | 810 px（52.9%） | **910 px（59.5%）** | +100 px（相对 +12%） |
| **画布可见面积** | 44.8% | **51.4%** | +6.6pp（相对 +15%） |
| **全亮面积**（不被压暗） | 35.4% | **51.4%** | +16.0pp（相对 +45%） |

---

## 1. 依据：ui-ux-pro-max 检索了什么，哪些采纳、哪些弃用

按 skill 的 Query Contract 执行 18 次检索 + 1 次合规重试。完整原始返回见 `palette-research` 审计（本文只摘录决策相关项）。

| 查询 | 返回 | 处置 |
| --- | --- | --- |
| `--design-system "industrial monitoring dashboard light mode minimal"` | Pattern = Real-Time/Operations Landing，Style = **Glassmorphism**，Accent = `#22C55E`，字体 Plus Jakarta Sans | **整体弃用**。又是 landing page 模板，与工业控制台无关。 |
| `--domain product "industrial scada operations control room"` | **0 命中**（原文确认非空值命中） | **无数据库依据**，不宣称有。收窄重试 `warehouse inventory real time monitoring` 命中 6 条。 |
| `--domain product "warehouse inventory real time monitoring"` | **Inventory & Stock Management** → Style `Flat Design + Minimalism & Swiss`，Dashboard `Real-Time Monitoring + Data-Dense`，色板「Functional neutral + status traffic-light (green/amber/red)」 | **采纳**。这是全库与本项目语义最贴的一条，且它首选 **Flat Design**（不是 Glassmorphism / Dark Mode），正面支持亮色扁平方向。 |
| `--domain color "light mode data visualization colorblind safe"` | **GIS / Web Map Dashboard**：Primary `#0F766E`(teal)、Accent `#EA580C`、Border `#CBD5E1`，备注「Teal chrome + orange selection accent；**data layers use colorblind-safe ramps and keep these UI hues out of them**」 | **采纳（最高价值条目）**。唯一同时命中「亮色 + 数据可视化 + 画布型数据层」的条目，且明确给出「UI 强调色不得混进数据色阶」——这正是本项目「UI 琥珀 vs 场景安全黄」冲突的镜像规则。 |
| `--domain color "light dashboard neutral slate blue accent"` | Inventory：`#334155` primary / `#059669` accent / `#F8FAFC` bg / `#FFFFFF` card / `#E6E8EA` border / `#0F172A` fg / `#475569` muted-fg | **采纳**为中性骨架（slate 灰阶 + 白卡 + 细边框）。 |
| `--domain style "data dense dashboard light"` | `data-dense-dashboard`：`--grid-gap:8px`、`--card-padding:12px`、`--font-size-small:12px`、`--table-row-height:36px`、`--header-height:56px`、`--sidebar-width:240px`；Light Mode ✓ supported | **采纳**。`--header-height:56px` 正好支持顶栏 84→56；`--font-size-small:12px` 支持把 11px 下限抬到 12px。 |
| `--domain style "minimalism swiss style enterprise"` | `--border-radius:0px`、`--shadow:none`、"single primary only"、Anti-pattern "avoid shadows and gradients" | **部分采纳**。只采纳「single primary only」与「去玻璃化」；**不采纳 0 圆角与无阴影**——面板与深色画布需要圆角+阴影做分离，全 0 圆角在亮色下会显得割裂。 |
| `--domain style "light mode glassmorphism subtle"` | glassmorphism：`--background: vibrant color`、`--border-color: rgba(255,255,255,.2)`、`risk:conditional` | **弃用**。半透明白玻璃在 `#F8FAFC` 底上零分离度，`rgba(255,255,255,.2)` 描边在白底不可见，与 4.5:1 直接冲突。 |
| `--domain typography "chinese bilingual industrial"` | Chinese Simplified → Noto Sans SC（权重 300;400;500;700，**无 600**） | **采纳为字重依据，不换字体**。项目已用 Noto Sans SC Variable（100–900 可变），实际比检索给的静态权重更宽，无需动。 |
| `--domain typography "dashboard data dense technical"` | 6 条配对，**无一条命中 Manrope / Barlow Condensed** | **不换字体**。4 号确认 JetBrains Mono 作为「数据/code 字体」的定位正当。 |
| `--domain ux "color contrast light mode text on white"` | 4.5:1 硬指标；反例 `#999 on white (2.8:1)`；「亮色底图上更深=更多」；色盲安全色阶 ColorBrewer/Viridis | **采纳**为验收硬线。 |
| `--domain ux "focus appearance visible ring"` | 焦点环 **2px + 3:1 + outline-offset:2px**；`Focus Not Obscured (Minimum)` AA：固定浮层不得盖住焦点 | **采纳**。当前 `--focus-color` 是琥珀，亮色下必须换。 |
| `--domain ux "color only information redundant encoding"` | 不得仅用颜色；红/绿需叠加图标或文字 | **采纳**。亮色下语义色饱和度更高、更依赖色相，这条从"建议"升为"必需"。 |
| `--domain ux "reduced motion live updates"` | `Contextual Live Badge Updates`（别只播报裸数字）；`Excessive Motion`（一屏最多 1–2 个动效） | **采纳**。当前一屏有 live-dot 脉冲 + spotlight 呼吸 + alarm-pin 脉冲 + tiny-dot 光晕至少 4 处并发动画。 |
| `--domain ux "map canvas overlay viewport obstruction"` | **未返回遮挡专条**（该关切由 `Focus Not Obscured` 承担）；`Map Text Alternative` Critical：画布需 region 语义 + 文字摘要 | 部分采纳：3D 画布需可读文字替代（当前 `aria-label` 已有，但缺要素表）。 |
| `--domain ux "dense table row height readability"` | **未返回行高专条**；只有 Line Height 1.5–1.75 | 行高 36px 只能引 style 域，不标为 UX 命中。 |
| `--domain chart "real time monitoring gauge throughput"` | Real-Time Streaming：**亮色 pulse `#0080FF`**（"dark theme #00FF00 / light theme #0080FF"）；Gauge 需数值+目标文字；bullet 定性区间 `#FFCDD2/#FFF9C4/#C8E6C9` | 部分采纳。**冲突需注明**：同条写 "Grid: dark background"，与亮色方向相反，该字段判为不适配，逐字段取舍。 |
| `--stack html-tailwind "light theme css variables color tokens"` | 语义 token 必须在 `@theme` 声明；**用 `dark:` 保留暗色能力**，不要只做亮色 | **采纳**为工程纪律：亮色改版应做**双主题**，而不是删除暗色。 |

> 结论：**不换设计系统、不换字体**。只改「强调色的分配」「chrome 占用的像素」「表面从深色渐变改为白卡+细边框」。检索结果一致指向：数据密集看板的密度来自排版纪律，不是压缩字号，更不是装饰。

---

## 2. 现状诊断（带量测）

### 2.1 配色：琥珀被当成通用强调色用掉了

`src/styles/global.css`（4051 行）里，`var(--amber)` 被引用 **41 次**；硬编码 `rgba(240,161,60,…)` **44 处**；`rgba(255,182,72,…)` **22 处**。同一个琥珀同时承担六种角色：

| 角色 | 位置 |
| --- | --- |
| 品牌 | `.brand__phase`（447）、logo 高光 |
| 选中态 | `.floor-row.is-active` 左竖条 + 琥珀边、`.topnav__item.is-active svg`（516） |
| 最大块实心填充 | `.dock-item.is-active` 整颗胶囊橙（2090）、`定位设备` 主按钮、告警 badge（531） |
| 进度/度量 | `.fleet-bar span` 渐变到琥珀（979）、库位使用率环（`LeftRail.tsx:128-131` `#FFD08A→#E99631`） |
| 键盘焦点环 | `--focus-color: rgba(240,161,60,.9)`（44） |
| 品牌装饰 | `.brand__mark` 渐变 |

**真正的冲突**：3D 场景自带物理安全色（`src/three/materials.ts`）——`safetyYellow #E9B12F`（护栏）、`padYellow #A2690C`（护垫）、`lineYellow #DDA532`（地面警戒线）、`rackOrange #D26A34`（货架端头）。UI 再点琥珀，屏幕上就出现「护栏是黄、选中是黄、告警也是黄」，颜色不再承载信息。

**关键量测：现行色值直接搬到白底会怎样**（`contrast.py` 实测，WCAG 2.1 相对亮度公式）：

| 现行 token | 值 | 白底对比度 | 结论 |
| --- | --- | ---: | --- |
| `--amber` | `#F0A13C` | **2.13:1** | 当文字/交互色不可用 |
| `--amber-hi` | `#FFC46E` | 1.57:1 | 不可用 |
| `--red` | `#FF5F4C` | **3.00:1** | 不达 4.5:1 |
| `--warning` | `#FFB648` | 1.74:1 | 不可用 |
| `--green` | `#6BE4B1` | 1.57:1 | 不可用 |
| `--cyan` | `#76CDE8` | 1.80:1 | 不可用 |
| `--blue` | `#86A8FF` | 2.32:1 | 不可用 |
| `--ink` | `#F1ECE3` | 1.18:1 | 完全不可用 |
| `--ink-3` | `#8A867E` | 3.63:1 | 不达 4.5:1 |

→ **13 项全 FAIL。这不是"调亮 0.5 个明度"能解决的，是整套色板必须重定。** 深色下"好看"的那批浅色（`#FFC46E`/`#6BE4B1`/`#76CDE8`）在亮色下全部落在 1.5–2:1 区间，属于"亮底上更亮"，视觉上直接消失。

反过来，**现行深色方案本身对比度是达标的**（`ink #F1ECE3 / #07090B = 16.95:1`），所以现状"看不清"不是对比度问题，是**语义排他**问题。这一点决定了：亮色化如果只换底色不换强调色分配，会得到比现在更差的结果。

### 2.2 布局：四层叠加把 52.9% 压到 35.4%

以 1530×829 CSS 视口逐层算（`layout.py`）：

**第一层：左右栏硬占**

- `.left-rail` `left:24; width:298`（639-643）、`.right-rail` `right:24; width:374`（1104-1112）
- 合计 672 px = 43.9%，含外边距 720 px = 47.1%
- 中缝 = 1530 − 322 − 398 = **810 px = 52.9%**

**第二层：scrim 不吃布局、但吃亮度**

- `.stage-scrim--left` 410（137-143）、`--right` 480（144-150）、`--top` 132（151-157）
- 全是**写死 px，整个 CSS 没有一条媒体查询覆盖它们**。`max-width:1100` 时 `.left-rail` 已经 `display:none`，410px 的左侧 scrim 还在，纯白压暗一层。
- 合计 890 px = **58.2% 的宽度被压暗**

**第三层：vignette 把剩下的也压灰**

- `.stage-vignette`（122-131）= 径向（中心 42% 起变暗）+ 上下两条 linear + `inset 0 0 220px rgba(0,0,0,.55)`

**第四层：悬浮 dock 压在地面线上**

- `.bottom-dock-wrap` `bottom:22`（2027）、`.bottom-dock` `height:46`（2043）
- dock 实宽约 480 CSS px（占中缝 59%），**正好压在观察 AGV 与输送段的地面线上**

**面积口径：810 × 702 = 44.8%；被 scrim 压暗后"全亮"仅 640 × 702 = 35.4%。**

### 2.3 高度断点是"删信息"而不是"收起来"

`@media (max-height:840px)`（3986-4025）直接 `display:none` 掉 4 项：

| 行 | 元素 | 内容 |
| --- | --- | --- |
| 4001 | `.ops-big__sub` | 规划货位 / 12 巷道 × 4 排 × 9 层的口径说明 |
| 4011 | `.fleet-note` | **「统计基于已接入 N 台样本」** |
| 4012 | `.link-strip` | 整条数据链路（seq / 去重 / Outbox） |
| 4013 | `.rail-footnote` | 现场时间 / 数据更新时间 |

用户提供的 348×679 截图正好落在这个分支里——所以右栏看不到链路条、看不到样本口径。**「样本只含 N 台」这句话在统计数旁边被删掉，是数据可信度风险**，亮色改版应顺手改成折叠/浮层入口，而不是继续隐藏。

### 2.4 信息层级的噪声（与视野同源）

1. **双语眉标重复**：「空间视图 *SPACE*」「库区脉搏 *OPERATIONS*」「设备编队 *FLEET*」「实时事件 *LIVE EVENTS*」——中英各说一遍，11px，纯噪声。
2. **楼层计数全是红**：ALL=3、1F=1、2F=1、3F=1，四个红圆并排，红色铺满等于没有红色。
3. **处置建议整段贴**：1530 下被 `-webkit-line-clamp` 截断在"…请将被按下的急停按钮…"，**截断处正好是操作关键句**。
4. **「最近恢复」与活跃告警视觉重量接近**：历史信息占右栏 60% 高度。
5. **选中态用四种手法重复标记**：琥珀实心胶囊 + 琥珀描边 + 琥珀左竖条 + 琥珀文字。

---

## 3. 布局方案：从"浮层"改"框架"

### 3.1 核心决定：rail 进流内，画布内嵌

现状是「画布全屏 + UI 浮在上面」。改成 **grid 框架**：

```
┌──────────────────────────────────────────────┐
│ 顶栏 56                                       │
├────────┬──────────────────────────┬──────────┤
│ 左栏   │  画布（圆角 + 阴影 + 8px 内边距）      │ 右栏
│ 264    │  910 × 717               │ 340      │
├────────┴──────────────────────────┴──────────┤
│ 底栏 40（含视角切换，不再悬浮）                  │
└──────────────────────────────────────────────┘
```

**收益**：scrim 全部不需要（亮色下黑色 scrim 会变成脏灰污渍，必须删）、vignette 不需要、dock 不再压地面线、画布边界由"圆角+1px 描边+阴影"定义，亮/深边界反而更干净。
**代价**：画布元素总面积从 100% 降到 51.4%——但**可见面积从 44.8% 升到 51.4%**，即净赚 6.6pp。这是"看得见的更多，虽然画布更小"。

### 3.2 尺寸表（可直接落 CSS 变量）

| 项 | 现在 | 建议 | 依据 |
| --- | ---: | ---: | --- |
| 顶栏高 | 84 / 72（≤840） | **56** | style 域 `--header-height: 56px`；品牌副标题并进主行 |
| 左栏 | `left:24; w:298` | **`left:16; w:264`** | 仍能放「13,823」30px 数字 + 楼层 chips + 4 行编队 |
| 右栏 | `right:24; w:374` | **`right:16; w:340`** | 队列行与 spotlight 在 320 已验证可读 |
| 左栏楼层区 | 4 行 × 42px ≈ 230px | **1 行 4 chips × 40px** ≈ 66px | 省 ~160px 纵向；告警数降级为 chip 右上角小圆点 |
| scrim 左/右/上 | 410 / 480 / 132 | **0 / 0 / 0** | 框架式不需要 |
| `.stage-vignette` | 径向 + linear + inset 220px | **删除** | 亮色下会把白边染灰 |
| 底部 dock | 悬浮 46 高 / bottom 22 | **底栏内 40 高** | 不再压地面线 |
| 画布内边距 | 0 | **8px** | 与 16px 页边节奏一致 |
| 圆角 | 16（仅 `.glass-card` 1 处） | **12 卡片 / 8 控件** | 统一到 2 档 |
| 最小字号 | 11px（124 条声明） | **12px** | style 域 `--font-size-small:12px`；亮底小字感知更弱，11px 在亮色下比深色下更难读 |

建议新增的 CSS 变量（把这次的数值收成一处）：

```css
--top-h: 56px;  --bot-h: 40px;
--rail-l: 16px; --rail-l-w: 264px;
--rail-r: 16px; --rail-r-w: 340px;
--canvas-pad: 8px;
--radius-card: 12px; --radius-ctl: 8px;
```

**新增一条防回退硬约束**：`--canvas-w: calc(100vw - var(--rail-l) - var(--rail-l-w) - var(--rail-r) - var(--rail-r-w) - 2 * var(--canvas-pad))`，任何 rail 宽度改动自动传导，不会再出现"栏收窄但 scrim 没收"。

### 3.3 四个尺寸的实测占比（`layout.py`）

| 视口 | 现状无遮挡 | 建议无遮挡 | 现状面积 | 建议面积 | 现状全亮 | 建议全亮 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1366×768 | 692 (50.7%) | **746 (54.6%)** | 42.3% | **46.6%** | 29.1% | **46.6%** |
| 1530×829 | 810 (52.9%) | **910 (59.5%)** | 44.8% | **51.4%** | 35.4% | **51.4%** |
| 1600×900 | 880 (55.0%) | **980 (61.3%)** | 45.7% | **53.6%** | 36.9% | **53.6%** |
| 1920×1080 | 1200 (62.5%) | **1300 (67.7%)** | 53.7% | **60.7%** | 46.1% | **60.7%** |

> 口径说明：建议方案的「无遮挡」= 画布本身（零重叠）；现状的「无遮挡」= 两栏之间的矩形（仍被 scrim 压暗、被 dock 压住下缘）。两者不是同一口径，**建议方案的真实收益比表格还略大**。

### 3.4 明确不要做的

- **不要把左栏整体 `display:none` 换视野**（现状 1100 已这么做，代价是空间视图入口整个消失）。
- **不要把 `.link-strip` / `.fleet-note` 直接 `display:none`**；改为折叠进 popover 或移到右栏底部，否则样本口径与链路状态直接消失。
- **不要继续缩字号换密度**（已到 11px 下限，124 条声明）。
- **不要给亮色加回 `backdrop-filter`**（当前只剩 2 组 4 行：`.topnav` 486、`.overlay-backdrop` 2476；亮色下玻璃层只会糊）。
- **不要动 3D 场景的安全黄**——那是物理正确的，该改的是 UI。

---

## 4. 配色方案

原则：**一个交互色 + 一组只表意的语义色 + 品牌色只留在 logo + 场景的黄归场景。**

### 4.1 色相选择：为什么是 teal 而不是蓝

场景本身是蓝的（`rackBlue #234B7D`、`convBlue #0C3456`、货架占比最大）。UI 若再用蓝（`#2563EB`），就重演现在"UI 琥珀 vs 场景安全黄"的同色相抢位问题——只是从黄换成了蓝。**teal（青绿）与货架蓝在色相上分离 ~40°，与安全黄、告警红、warning 琥珀四色都不撞**，且是检索里 GIS/Web Map 条目明确推荐的「Teal chrome」方案。

### 4.2 最终 token 表（全部经 `contrast.py` 验证）

| Token | 值 | 角色 | 白底对比度 |
| --- | --- | --- | ---: |
| `--shell` | `#F1F4F8` | 页面底（框架） | — |
| `--surface-1` | `#FFFFFF` | 卡片 | — |
| `--surface-2` | `#F7F9FC` | 卡片内嵌 / 表头 | — |
| `--surface-3` | `#E8EDF3` | 胶囊 / 进度轨道 | — |
| `--line-1` | `#E4E9F0` | 卡片描边 | 1.22:1（装饰线，不受 3:1） |
| `--line-2` | `#CFD8E3` | 控件描边 | 1.44:1（装饰线） |
| `--ink` | `#0F172A` | 主文字 | **17.85:1** |
| `--ink-2` | `#475569` | 次级文字 | **7.58:1** |
| `--ink-3` | `#5A6675` | 元信息 | **5.85:1** |
| **`--accent`** | **`#0F766E`** | 选中 / 链接 / 进度 / 焦点 | **5.47:1** |
| `--accent-ink` | `#0B5A54` | accent 文字（在 tint 底上） | 7.13:1（on `#E6F4F1`） |
| `--accent-tint` | `#E6F4F1` | 选中态浅底 | — |
| `--accent-line` | `#B7DFD8` | 选中态描边 | — |
| `--btn-primary` | `#334155` | 唯一实心主按钮底 | 10.35:1（白字） |
| `--crit` | `#B91C1C` | 紧急 | **6.47:1** |
| `--crit-bg` | `#FEF2F2` | 紧急 tint 底 | — |
| `--warn` | `#B45309` | 警告（原琥珀语义） | **5.02:1** |
| `--warn-bg` | `#FFFBEB` | 警告 tint 底 | — |
| `--ok` | `#15803D` | 正常 / 已恢复 | **5.02:1** |
| `--ok-bg` | `#ECFDF5` | 正常 tint 底 | — |
| `--info` | `#1D4ED8` | 信息级 | **6.70:1** |
| `--info-bg` | `#EFF6FF` | 信息 tint 底 | — |
| `--brand` | `#B45309` | **仅 logo / 品牌徽标** | 5.02:1 |
| `--focus` | `#334155` | 焦点环（2px + offset 2px） | 10.35:1 |

**语义层级（比换色本身更重要）**：紧急红 `#B91C1C` > 警告琥珀 `#B45309` > 信息蓝 `#1D4ED8` > 正常绿 `#15803D`；交互青 `#0F766E` **不参与语义排序**。

### 4.3 分配规则（这是亮色化成败的关键）

1. **一屏只允许 1 个实心主按钮**。现在是「定位设备 + 1F 接驳 + 演练 + 告警 badge」四处实心橙。
2. **选中态不再实心填充**：`.dock-item.is-active` 改「accent 文字 + `--accent-tint` 底 + `--accent-line` 内描边」；`.floor-row.is-active` 的发光竖条换 accent 并去掉 `box-shadow` 辉光。
3. **告警等级才用红/琥珀**，且**必须叠加图标或文字**（`Color Only` 规则）：severity 行现在只有 2px 左色条，要加等级图标。
4. **品牌色只出现在 logo**：`.brand__mark` 的 H 高光保留暖琥珀（纸业识别），其余全让给 accent。这样「黄黑」退成品牌签名，而不是全站皮肤。
5. **进度条不用语义色**：`.fleet-bar span` 从琥珀渐变改 accent 单色（它是"占比"不是"告警"）。库位使用率环 `LeftRail.tsx:128-131` 的 `#FFD08A→#E99631` 同步换 accent。
6. **告警 badge 去光晕**（`box-shadow: 0 0 10px rgba(255,70,48,.4)` 537 行）：红点已经够响。
7. **亮色下移除所有"辉光"**：`.alarm-pin__dot`（`0 0 16px rgba(255,95,76,.9)`）、`.focus-chip__dot`（`0 0 8px`）、`spotlight::before`（`0 0 14px`）等 11 处 `0 0 Npx` 外发光，在白底上会变成脏斑，改纯色 + 细描边。

### 4.4 一个高杠杆的工程技巧：把 138 处白透明一次性反转

这是本次审计最重要的发现：**`global.css` 里 `rgba(255,255,255,α)` 出现 139 处（138 行），其中 55 处是描边、57 处是填充底、14 处是 inset 高光、0 处是文字色**（`css-audit` 复核）。在深色下它们全部是"往亮处提"，在亮色下必须整体反转成"往暗处压"。

用两个 RGB 通道变量即可一次性翻转：

```css
:root {
  --elev-rgb: 255 255 255;   /* 深色：提亮用白 */
  --sunken-rgb: 0 0 0;       /* 深色：压暗用黑 */
}
:root[data-theme='light'] {
  --elev-rgb: 15 23 42;      /* 亮色：提亮用 slate-900 */
  --sunken-rgb: 255 255 255; /* 亮色：压暗用白 */
}
```

机械替换（可用脚本）：`rgba(255,255,255,α)` → `rgb(var(--elev-rgb) / α)`；`rgba(0,0,0,α)` 的**填充底**（7 处，见 §5 表）→ `rgb(var(--sunken-rgb) / α)`。

**例外必须手工处理（14 处）**：`inset 0 1px 0 rgba(255,255,255,.05)` 这类"顶部高光"在亮色下应是"顶部更亮的白线"，不能反转成深线——建议亮色下改成 `inset 0 1px 0 #FFFFFF` 或直接删除。

**保留不变**：`rgba(0,0,0,α)` 的 `box-shadow`（14 处）在亮色下仍成立，只需把 alpha 从 `.5` 降到 `.08–.14`。

### 4.5 必须同时改的"深色假设"清单（漏了会露馅）

| 项 | 位置 | 问题 |
| --- | --- | --- |
| `<option>` 与原生控件 | `global.css:2943` `.select-mini option{background:#12161a}`、`2734` `.data-table thead th{background:#11151a}` | 全站**无 `color-scheme`** 声明，亮色下原生滚动条/下拉/日期控件仍按深色 UA 渲染 |
| 启动闪屏 | `index.html:11-12` 内联 `background:#07090b`、`global.css:3565` `.boot-screen`、`index.html:6` `theme-color #080A0D` | 亮色化后首帧会**黑闪**，浏览器 UI 高光也是黑的 |
| Logo 底板 | `Logo.tsx:10` `fill="#0D1115"` | 近黑方块，亮色顶栏里会出现一个黑洞 |
| 库位使用率环 | `LeftRail.tsx:128-131` `#FFD08A→#E99631`；`:133` 底槽 `rgba(255,255,255,.09)` | 琥珀渐变 + 白色凹槽，亮底上两者都失效 |
| 告警空态 | `AlarmPanel.tsx:130-140` `#64E0AE` 光晕、`#78E8BC`、对勾 `#08110E` | 亮底上绿光晕看不见；对勾描边是"深绿近黑"，亮色下变黑钩 |
| 设备面板环 | `DevicePanel.tsx:130/168` `rgba(255,255,255,.09)`；`:169` `#F2A33A` | 同上 |
| 悬浮层 | `global.css` 7 处深色实底：`.topnav`(484) `.link-strip:hover`(1017) `.focus-chip`(2114) `.alarm-pin__card`(2264) `.hover-tip`(2316) `.toast`(2398) `.overlay-backdrop`(2475) | 亮色下这些应改为**白底 + 阴影**，但画布内的 `.alarm-pin__card` / `.hover-tip` 应**保持深色玻璃**（背景是深色 3D） |

> 画布内浮层（告警 pin、hover tip）**不要跟着变亮**——它们的背景是深色 3D 视口。实测：`#F1F5F9 on #141A22 = 15.97:1`、`#FF6B5A on #141A22 = 6.25:1`，保持即可。

---

## 5. 3D 视口：L1 / L2 两条路线

### 5.1 现状"暗"由什么造成（逐条）

| 位置 | 参数 | 当前值 | 有运行时接口？ |
| --- | --- | --- | --- |
| `WarehouseScene.ts:158-159` | ACES + `toneMappingExposure` | `1.24` | ✅ `setExposure()` |
| `:167` | `setClearColor` | `#080a0d` | ❌ |
| `:174` | `scene.background` | `makeDuskSkyTexture()` 程序化黄昏天空 | ❌ |
| `:176` | `scene.fog` | `FogExp2('#080a0d', 0.00155)` | ⚠️ `setFog()` 只改密度，**改不了颜色** |
| `:210` | `environmentIntensity` | `0.7` | ✅ `setEnv()` |
| `:222` | `HemisphereLight` | `#ADC8EA / #3A2F24`，`0.88` | ✅ `setHemi()` |
| `:225` | `DirectionalLight` key | `#FFE4C2`，`3.35` | ✅ `setKey()` |
| `:243/249` | fill / rim | `#8CB6FF 0.9` / `#FFD2A0 0.48` | ❌ |
| `:256-266` | 3 个 SpotLight | `1150 / 950 / 680` | ❌ |
| `:66-127` | `makeDuskSkyTexture()` | 天顶约 `(2,5,12)`、地平线余晖 `(+46,+25,+12)`、地面约 `(7,9,11)` | ❌ 逐像素写死 |
| `buildHall.ts:88-92` | 窗景渐变 | `#243a5e → #5c7ea3 → #d9b490 → #f4c78e → #d29b6a`，`toneMapped:false` | ❌ |
| `buildHall.ts:362` | 室外地面圆盘 | `#07090b` | ❌ |
| `materials.ts:112-118` | structure 三档 | `#343B43 / #1D2228 / #434B54` | ❌ |
| `materials.ts:203` | `lineGrey` | `#1E2226` | ❌ 亮底下变纯黑块 |
| `materials.ts:208-215` | `emissive*` / `beacon*` | 基色近黑 + emissive 强度 `1.5–5.5` | ❌ 亮底下会过曝成白斑 |

**结论**：`window.__twinDebug`（1189-1255）暴露了 `setExposure/setKey/setHemi/setEnv/setFog`，**"亮度"可以只靠参数切换**；但天空、雾色、清屏色、窗景、地面圆盘、结构材质基色、自发光强度**全部写死**，L2 必须改代码。

### 5.2 L1：亮壳 + 深色视口（推荐先做）

- UI 全亮，3D 保持现有黄昏光照，**只改 CSS**（+ 画布边框/圆角/内边距）。
- 对比图：`light-L1-dark-stage.png`
- 优点：风险最低、可一屏回滚、不动 3D 的任何观感（现场已验收过的画面不退化）。
- 缺点：白框包黑电视，边界硬；夜间控制室会觉得白框刺眼。
- 边界处理（对照图已验证）：`border-radius: 12px` + `1px solid rgba(15,23,42,.10)` + `box-shadow: 0 18px 40px -20px rgba(15,23,42,.28)` + 8px 内边距，让画布"嵌进"框架而不是"贴上去"。

### 5.3 L2：亮壳 + 日光视口（第二阶段）

- 对比图：`light-L2-daylight.png`
- 需要改：`makeDuskSkyTexture()` 换日光配色、`fog.color`、`setClearColor`、`buildHall` 窗景与地面圆盘、`materials.ts` 结构三档提亮、`lineGrey` 提亮、`emissive*/beacon*` 强度下调 40–60%。
- **风险清单（必须提前说清）**：
  1. `beacon*` / `emissive*` 的基色全是近黑（`#1A1A18`、`#3A0A06`、`#04130C`），靠 emissive 发光。亮底下 `emissiveIntensity 1.5–5.5` 会**过曝成白斑**，三色灯颜色可读性反转（红/绿难分）。
  2. `lineGrey #1E2226` 与 `groundDisc #07090b` 在白底场景里会变成**纯黑块**。
  3. `toneMapped:false` 的材质（窗景、地面漆字、标线、选中环）**完全不吃曝光调节**，只改曝光对它们无效，必须逐个改色值。
  4. 天空是 1024×512 逐像素程序化生成，**不是可调参数**，必须重写配色函数。
  5. 阴影：日光下阴影会变硬变长，`keyLight.shadow.radius 2.2` 需要重调。

> 建议：**L1 先上，L2 单独排期**。如果最终目标是"整个界面亮色"，L2 也不是必需的——工业监控软件（Ignition、WinCC、Grafana 亮色主题）普遍是"亮色 UI + 深色数据视口"，这是成熟范式，不是妥协。

### 5.4 双主题而不是替换

按 `--stack html-tailwind` 检索的纪律（"用 `dark:` 保留暗色能力"）：亮色应作为 `:root[data-theme='light']` 覆盖层，而不是把深色 token 删掉重写。理由：

- 现场大屏（白天强光）需要亮色；中控室（夜间）需要深色；
- 深色主题已经过 `STYLE-AUDIT` 一轮收敛，删掉等于丢弃那轮成果；
- 回滚成本从"重写"降到"切一个属性"。

代价：138 处白透明 + 44 处琥珀硬编码必须走 §4.4 的变量化，否则双主题会"只换了一半"。

---

## 6. 落地顺序（本轮不执行，供排期）

| 级别 | 改动 | 位置 | 风险 |
| --- | --- | --- | --- |
| **P0** | 引入 `--elev-rgb/--sunken-rgb` + 机械替换 139 处白透明 | `global.css` 全文件 | 低（纯替换，可用脚本 + diff 复核） |
| **P0** | 删 scrim 三块 + vignette | `122-157` | 低（纯视觉） |
| **P0** | 布局改框架式（顶栏 56 / 栏 264·340 / 底栏 40 / 画布内嵌） | `386`、`639-653`、`1104-1116`、`2024-2045`、`2136`、`2167` | 中；需同时验证 1366×768 与 1920×1080 |
| **P0** | 加 `color-scheme: light` + 改启动闪屏/`theme-color` | `:root`、`index.html:6,11,12`、`3565` | 低 |
| **P1** | 新增 `--accent`(teal)，`--amber → --warn`，替换 41 处 `var(--amber)` 的「选中/CTA/进度/焦点」子集 | `:root 15-45` + 用法点 | 中；**必须先 token 化**，否则换一半 |
| **P1** | 语义色压深（red→`#B91C1C`、green→`#15803D`、warning→`#B45309`、info→`#1D4ED8`） | `:root` + 32/28/26/14 处硬编码 | 中 |
| **P1** | 楼层 4 行 → 一行 chips；去双语眉标英文 | `LeftRail.tsx:76-102`、`global.css:176` | 中（联动 3D 选中） |
| **P1** | 取消 dock 实心橙选中，改 tint+内描边 | `global.css:2088-2096` | 低 |
| **P1** | Logo 底板、使用率环、告警空态、设备环换亮色 | `Logo.tsx:10`、`LeftRail.tsx:128-133`、`AlarmPanel.tsx:130-140`、`DevicePanel.tsx:130,168-170` | 低 |
| **P2** | 7 处深色实底浮层改白底+阴影（画布内 2 处保持深色） | `484/1017/2114/2264/2316/2398/2475` | 低 |
| **P2** | 去 11 处外发光；severity 行加图标；badge 去 glow | 全文 `0 0 Npx`、`AlarmPanel.tsx:162`、`534-538` | 低 |
| **P2** | spotlight 处置建议改「1 行摘要 + 展开」；最近恢复降权 | `AlarmPanel.tsx:93,189-209` | 低 |
| **P2** | 被 `max-height:840` 隐藏的 4 项改折叠入口 | `3986-4025`、`LeftRail.tsx:103-105,225-243` | 中（信息可得性） |
| **P2** | 最小字号 11 → 12px（124 条声明） | 全文 | 中（可能引起布局回流，需逐屏验） |
| **P3** | L2 日光视口 | `WarehouseScene.ts:66-127,167-266`、`buildHall.ts:88-92,362`、`materials.ts:112-118,203,208-215` | 高（见 §5.3） |

---

## 7. 验收清单（改完后必须过）

1. **视野**：1366×768 / 1530×829 / 1600×900 / 1920×1080 各截一张；`canvas.getBoundingClientRect()` 面积占视口 ≥ 46% / 51% / 53% / 60%（对应上表）。
2. **对比度**：正文 4.5:1、大字与图形 3:1；用 `docs/ui-redesign/contrast.py` 复跑，FAIL 数必须为 0。
3. **焦点**：`outline: 2px solid var(--focus) + offset 2px`，且焦点环对比度 ≥ 3:1；固定顶栏/底栏不得盖住聚焦元素（`scroll-padding-top`）。
4. **色彩非唯一通道**：`prefers-color-scheme` 无关，但要过 deuteranopia 模拟——四个告警等级每级都有图标或文字。
5. **reduced-motion**：一屏并发动效 ≤ 2 个（当前 4 处脉冲）。
6. **原生控件**：`color-scheme: light` 生效后，滚动条 / `<select>` / 日期控件在亮色下不出现深色块。
7. **首帧**：`index.html` 内联背景与 `theme-color` 已改，刷新无黑闪。
8. **回归 grep**：`rgba(240, 161, 60` 与 `#f0a13c` 只应出现在 logo/品牌区（当前 50 处 rgba + 41 处 `var(--amber)`）；`rgba(255, 255, 255` 只应出现在"真高光"与画布内浮层（当前 139 处）。
9. **3D 未退化**：`safetyYellow/padYellow/lineYellow/rackOrange` 色值未改；L1 下 3D 截图与改前逐像素对比，差异只应在 UI 区域。

---

## 8. 这份分析自身的方法与限制

- **尺寸数字**来自对 1910×1035 截图反推（÷1.2485 → 1530×829）与 `global.css` 当前字面值的交叉核对，**不是浏览器实测**。真正下单前建议先在浏览器量一次 `document.querySelector('.left-rail').getBoundingClientRect()` 对表。
- **对照图是静态 HTML（`mock-light.html`）经 Edge 渲染的截图，不是应用实拍**；3D 区是用 CSS 色块示意，只求亮度关系与遮挡面积一致，**不代表模型细节**。真实画面见 `reference-live.png`。
- 建议方案的画布尺寸（910×717）已用浏览器实测校验：`mock-light.html` 中 `.canvas` 实测 1136×895（@1910 视口），折算 CSS 910×717，与 `layout.py` 算术一致。
- `product` 域 `industrial scada operations control room` **0 命中已如实标注**，未用通用默认值冒充数据库命中；`map canvas overlay viewport obstruction` 与 `dense table row height readability` 两条也未返回专条，已注明其依据来自邻近条目。
- **未修改任何业务代码**；`src/`、`public/`、`index.html`、构建配置均未触碰。新增物见 §9。
- `contrast.py` / `layout.py` 是可复跑的证据脚本（只读，不参与构建）；`crop.py` 仅用于裁切对照图。

---

## 9. 文件清单

| 文件 | 内容 |
| --- | --- |
| `UI-LIGHT-THEME-PROPOSAL.md` | 本报告 |
| `mock-light.html` | 两版对照稿源（纯 HTML/CSS，浏览器直接打开；不接 React、不接路由） |
| `light-L1-dark-stage.png` | L1 对照图：亮壳 + 深色视口（推荐先做） |
| `light-L2-daylight.png` | L2 对照图：亮壳 + 日光视口（第二阶段） |
| `light-proposal.png` | 两版上下拼接的整页截图 |
| `contrast.py` | WCAG 对比度核算（现行色直搬白底 13 项 FAIL / 新 token 0 FAIL） |
| `layout.py` | 四个视口 × 三种方案的视野占比核算 |
| `contrast.json` / `layout.json` | 上面两个脚本的输出（机器可读） |
| `crop.py` | 裁切脚本（辅助） |

### 与上一轮 `UI-REDESIGN-PROPOSAL.md` 的关系

上一轮（同目录）结论是「深色体系内换交互色 + 收视野」，本轮方向改为**亮色**，因此：

- **保留**上一轮的视野量化方法、scrim/vignette 诊断、双语眉标与楼层红点问题；
- **推翻**上一轮的「深色底 + 冷青蓝 accent」——亮色下 `#5EC8E5` 白底只有 **1.93:1**（页面底 1.75:1），不可用，改为 `#0F766E`（5.47:1）；
- **新增**上一轮没有的三件事：① 白透明 138 处的反转技巧；② 框架式布局（而非继续收窄浮层）；③ 3D 视口的 L1/L2 两难与成本清单。
