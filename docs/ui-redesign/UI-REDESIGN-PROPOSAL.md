# HENGAN 3D-SCADA 外观分析：黄黑风格与有效视野

> 范围：**只做分析与方案，不改业务代码**。本轮不修改 `src/`、`public/`、构建配置。
> 产出物：本报告 + 两张量测对照图 + 一个静态 HTML 示意稿（用于验证布局数值，不是产品代码）。
> 日期：2026-12-24 ｜ 参照截图：`reference-live.png`（用户截图，1910×1035）｜ 对照稿：`before-current.png`（按当前 CSS 像素值 1:1 复现）／`after-proposal.png`（建议值复现）

---

## 0. 一句话结论

**「黄黑」的问题不是黄色不好看，而是黄色同时承担了品牌色、选中态、主按钮、进度条四种角色；「视野少」也不是侧栏太宽一项，而是 侧栏 + 两侧 scrim + 四周 vignette 三层叠加。**

建议两件事同时做：

1. **配色：把「交互色」从琥珀换成冷青蓝，琥珀降级为「仅告警」语义色。** 场景里已有的蓝钢货架、安全黄护栏是物理色，界面不该再消耗同一批黄色。
2. **布局：不加新组件，只收三层东西**——栏宽 298/374 → 264/328，顶栏 72 → 64，两侧 scrim 410/480 → 300/360，并把左栏四行楼层改成一行 chips。

按当前 CSS 的 1530×829 CSS 视口核算：

| 指标 | 现状 | 建议 | 变化 |
| --- | ---: | ---: | ---: |
| 左右栏合计占宽 | 47.1% | 40.8% | −6.3pp |
| **无遮挡舞台宽度**（两栏之间） | 810 px（**52.9%**） | 906 px（**59.2%**） | **+11.9% 相对** |
| **未被 scrim 压暗的"全亮"带宽** | 640 px（41.8%） | 870 px（56.9%） | **+36% 相对** |
| 无遮挡舞台面积占比 | 44.8% | 51.2% | +6.4pp（相对 +14%） |
| 两侧 scrim 宽度合计 | 890 px / 58.2% | 660 px / 43.1% | −15.1pp |

---

## 1. 依据：ui-ux-pro-max 检索了什么，哪些采纳、哪些弃用

按 skill 的 Query Contract，先试 `--design-system` 看整体方向，再逐域核对。

| 查询 | 返回 | 处置 |
| --- | --- | --- |
| `--design-system "industrial warehouse real-time monitoring 3d digital twin dashboard dark"` | Pattern = *Real-Time / Operations Landing*，Style = **Glassmorphism**，Typography = **Cinzel / Josefin Sans**，Accent = #22C55E | **整体弃用**。命中偏了——它是营销 landing page，字体是奢侈地产风，与工业控制台不搭。记录在此，不作为依据。 |
| `--domain product "industrial scada operations control room dashboard"`、`"enterprise monitoring dark"` | **0 条**（已按 skill 要求重写仍为 0） | 无匹配，**不宣称有数据库依据**。下面 `"dashboard dark analytics"` 的 3 条才是有效命中。 |
| `--domain product "dashboard dark analytics"` | Analytics Dashboard → **Data-Dense Dashboard**；Smart Home/IoT → **Real-Time Monitoring** | **采纳**：信息密度、实时状态、数据可读性优先，少装饰。 |
| `--domain style "data dense dark dashboard monitoring"` | `data-dense-dashboard`：内边距 **8–12px**、正文 **12–14px**、12 列 grid、sticky header、hover 行高亮 | **采纳**。与项目现有字阶（11/12/14）一致，不需要动字体。 |
| `--domain color`（3 次，含 `"operations control room industrial dark"`） | Financial Dashboard：dark bg + red/green alerts + **trust blue**；Industrial slate + stock green | **采纳方向**：深底 + 中性灰阶 + 语义色 + 一类冷色承担交互。数值未照抄，见 §4。 |
| `--domain typography` | Dashboard Data = Fira Code / Fira Sans | **不采纳**。项目已有 Manrope + Noto Sans SC + Barlow Condensed + JetBrains Mono，功能等价且已接入网络字体；换字体 0 收益高成本。 |
| `--domain ux` | Color Contrast 4.5:1；Focus Appearance（≥2px、3:1）；**Color Only**；Map text alternative；Reduced Motion | **采纳**为验收清单。 |
| `--domain ux "map canvas overlay viewport obstruction"` | Map Text Alternative / Viewport / 断点测试 | 部分采纳：3D 画布是内容主体，需要可读的文字替代与断点实测。 |
| `--domain chart "real-time monitoring throughput gauge timeout"` | 实时流需要 current value + 状态文字，不靠颜色；Gauge 需同时给出数值与目标 | 采纳：现有"使用率环"有数字 + 标签，**保持**，不扩大图表面积。 |

> 结论：**不换设计系统，保留现有字体与间距体系**，只改「强调色的分配」和「chrome 占用的像素」。这也是 skill 各域结果一致指向的：数据密集看板的密度来自排版纪律，不是来自压缩字号，更不是来自装饰。

---

## 2. 现状诊断（带量测）

### 2.1 截图解题：这张图不是 1910 CSS，而是 **1530×829 CSS @1.248 DPR**

由 `left-rail` 右缘（402 px）与 `right-rail` 左缘（1413 px）反推缩放因子都是 **1.2485**，得 CSS 视口 1530×829。
**所以 829 落在 `@media (max-height: 840px)` 这条分支里**——这不是次要细节：这条分支把顶栏压到 72、左栏顶到 84，并 `display:none` 掉了 `.link-strip` 和 `.rail-footnote`（`src/styles/global.css:4012-4013`）。

### 2.2 配色：不是"黄黑"太黄，是**黄色被当成通用强调色用掉了**

`src/styles/global.css` 里：

- `var(--amber)` 被引用 **41 次**；硬编码 `rgba(240, 161, 60, …)` **44 处**；`rgba(255, 182, 72, …)` **22 处**。
- 同一个琥珀同时是：
  - 品牌（`.brand__phase`、logo 高光）
  - 选中态（`.floor-row.is-active` 的左侧发光竖条 + 琥珀边、`.topnav__item.is-active` 图标）
  - **最大块的实心填充**：`.dock-item.is-active` 整颗胶囊实心橙（`global.css:2088`）、`定位设备` 主按钮实心橙、告警数量 badge 橙
  - 度量条（`.fleet-bar span` 渐变到琥珀，`global.css:974`）
  - 键盘焦点环（`--focus-color: rgba(240,161,60,.9)`）

**这就是 STYLE-AUDIT 里自己写过的"强调色通胀"没有真正收尾**——那一轮收敛了玻璃/字阶/圆角，但琥珀的语义半径仍是全站最大的。

**真正的冲突**：3D 场景自带的安全色是物理世界的（`src/three/materials.ts`）——

| 场景材质 | 色值 | 语义 |
| --- | --- | --- |
| `safetyYellow` | `#E9B12F` | 护栏、警示桩 |
| `padYellow` | `#C98200` | 输送线护垫 |
| `lineYellow` | `#DDA532` | 地面警戒线 |
| `rackOrange` | `#D26A34` | 货架立柱端头 |

UI 再点琥珀色，屏幕上就出现 **「护栏是黄、选中是黄、告警也是黄」**——颜色就不再承载信息；用户没法用颜色区分「这是工况安全色」还是「这是软件在叫我」。

**量出来的色相分布**（用户截图，饱和像素）：

- 舞台：蓝 72.2%、橙 30–55° 14.0%、青 7.3%、红 6.5%。→ 主体本来是蓝色工业蓝。
- 右栏告警卡：饱和像素中红 53.4% + 橙 44.0%。**整张右栏都在红/橙里**，紧急（红）与"3 条活跃"（红）之间没有梯度。

**对比度其实全部达标**（按 WCAG 算过）：

| 组合 | 对比度 |
| --- | ---: |
| ink #f1ece3 / 底 #07090b | 16.95:1 |
| ink-2 #bdb8ae / 底 | 10.10:1 |
| ink-3 #8a867e / 卡片 #15191e | 4.87:1 |
| amber #f0a13c / 卡片 | 8.29:1 |
| 选中胶囊文字 #1b1308 / #e99a33 | 7.99:1 |

→ **所以"看不清"不是对比度问题，是语义排他问题**。别把力气花在再调亮 0.5 个明度上。

### 2.3 视野：三层叠加把 52.9% 的宽度再压到 41.8%

以 1530×829 CSS 视口（= 截图 / 1.2485）逐层算：

**第一层：左右栏硬占**

- `.left-rail` 左 24 + 宽 298（`global.css:639-643`）
- `.right-rail` 右 24 + 宽 374（`global.css:1104-1112`）
- 合计 **672 px = 43.9%**，加上外边距 **720 px = 47.1%**
- → 两栏之间**无遮挡宽度 = 1530 − 322 − 398 = 810 CSS px = 52.9%**

**第二层：scrim 不吃布局、但吃亮度**

- `.stage-scrim--left` 宽 410（`global.css:137-143`）→ 盖进中缝 88 px
- `.stage-scrim--right` 宽 480（`global.css:144-150`）→ 盖进中缝 82 px
- `--top` 高 132（`global.css:151-157`），而顶栏只有 72 → 又多压 60 px
- **这些宽度是写死的 px 常量，整个 CSS 没有一条媒体查询去覆盖它们**（全文件 search `stage-scrim` 只在 132–157 出现）。也就是说：
  - 1530 屏上，它们相对视口已经偏宽；
  - `max-width:1100` 时 `.left-rail {display:none}` 了，**410 px 的左侧 scrim 还在**，纯粹白压暗一层。
- 合计 890 px = **58.2% 的宽度被压暗** → 实际"全亮"带宽 640 px = **41.8%**

**第三层：vignette 把剩下的也压灰了**

`.stage-vignette`（`global.css:122-131`）= 径向渐变（中心 42% 起就变暗）+ 上下两条 linear + **inset 0 0 220px rgba(0,0,0,.55)**。三层叠加后中心区亮度 p10=15 / p90=38（0–255），货架墙基本埋在暗部。

**纵向**

- 顶栏 72 + 底 dock（高 42 + bottom 13）→ 中缝高度 **702 / 829 = 84.7%**
- `.bottom-dock` 的 5 个 preset + 巡航 + 重置 + 「视角 VIEW」标签，实际宽约 480 CSS px（占中缝 59%）——**正好压在观察货架/输送机的地面线上**，那里是 AGV 和输送段最常出现的位置。
- 面积口径：**810 × 702 = 44.8% 的视口是真正没被控件盖住的**

**第四层：高度断点把信息删了而不是收起来**

`@media (max-height:840px)` 直接 `display:none`：`.link-strip`（数据链路条，含 seq/去重/Outbox 文本）、`.rail-footnote`（现场时间/更新时间）、`.fleet-note`（"已完成接入 12 台样本"的统计口径说明）。**这不是省视野，是掉信息**——尤其"样本只含 12 台"这句口径注，在统计数旁边被删掉是数据可信度风险。建议改为折叠进 tooltip/展开器，而不是隐藏。

### 2.4 信息层级里的噪声（和视野同源的病）

1. **双语眉标重复**："空间视图 *SPACE*"、"库区脉搏 *OPERATIONS*"、"设备编队 *FLEET*"、"实时事件 *LIVE EVENTS*"……中文+英文各说一遍，11px，纯噪声。
2. **楼层计数全是红**：ALL=3、1F=1、2F=1、3F=1，**四个红圆**并排。红色铺满等于没有红色，没有"哪个更急"的排序。
3. **告警 spotlight 的处置建议是整段三段话原样贴**，在 1530 下被 `-webkit-line-clamp:4` 截断成"…请将被按下的急停按钮…"——**截断处正好是操作关键句**。应改为 1 行摘要 + 「查看 3 步处置」展开。
4. **队列行和"最近恢复"共占右栏 60% 高度**，但"已恢复"是历史信息、不是当班要处理的事故；现在三条恢复项配 ✓ 绿标，视觉重量和活跃告警接近。
5. 选中态同时用 「琥珀实心胶囊 + 琥珀描边 + 琥珀左竖条 + 琥珀文字」四种手法重复标记同一件事。

---

## 3. 建议的布局改动（纯尺寸/结构，不加新面板）

| 项 | 现在 | 建议 | 依据 |
| --- | ---: | ---: | --- |
| 顶栏高 | 72 / 84 | **64** | 去掉品牌副标题行，英文只留 HENGAN；≥1460 也不需要 84。 |
| 左栏 | 24 / 298 | **16 / 264** | 仍能放下：「13,751」44px 数字、楼层 chips、4 行编队。 |
| 右栏 | 24 / 374 | **16 / 328** | 队列行与 spotlight 已在窄栏验证过（320 可读）。 |
| 左栏楼层区 | 4 行 × 42px ≈ 230px | **一行 4 个 chip × 40px** ≈ 66px | 省 ~160 CSS px 纵向；告警数降级到 chip 右上角的小点，hover 出数值。 |
| scrim 左 / 右 / 上 | 410 / 480 / 132 | **300 / 360 / 88** | 与栏宽等比收紧；顶部只比顶栏多 24px，不再多 60。 |
| `.stage-vignette` | 径向 + 上下 linear + 220px inset | 只留 1 层径向，去 inset 大 shadow；透明度 ~.5 | 现阶段相当于三层"暗幕"。 |
| `.bottom-dock` | 46 高 + 6 preset + 2 ghost + label | **40 高**、5 preset + `⋯` 收纳、ghost 只留图标 | 中缝 906 时 dock 占比从 59% → 48%。 |
| dock 底部偏移 | 22（≤840 时 13） | **12** | 与 16px 页边一致。 |
| 顶部 toast 右侧偏移 | 写死 424 | 跟随右栏 `calc(var(--rail-right) + var(--rail-w) + 12px)` | 现在这个数和栏宽是两处独立常量，一改就错位。 |

**建议增加两条 CSS 变量**，把这次的数值变成一处可调：

```
--rail-left: 16px;   --rail-left-w: 264px;
--rail-right: 16px;  --rail-right-w: 328px;
--scrim-l: 300px;    --scrim-r: 360px;   --scrim-t: 88px;
```

**新增一条硬约束（防回退）**：`.stage-scrim--left { width: min(var(--scrim-l), var(--rail-left) + var(--rail-left-w) + 8px); }`——保证 scrim 永远不越过栏边 8px，这样"栏收窄但 scrim 没收"的 bug 不会再出现。

**明确不要做的**：

- 不要把左栏整体 `display:none` 来换视野（现状在 1100 已这么干，代价是空间视图入口整个消失）。
- 不要把 `.link-strip` / `.fleet-note` 直接 `display:none`；改为折叠/移入 popover，否则样本口径与链路状态直接消失。
- 不要继续缩字号换密度（现状已经 11px 下限，且 124 条声明是 11px；再缩只会重复 STYLE-AUDIT 之前修过的问题）。
- 不要把 backdrop-filter 加回来（之前已从 24 处减到 4 处）。
- 不要动 3D 场景的安全黄——**那是物理正确的，该改的是 UI**。

---

## 4. 建议的配色系统（数值经对比度验证）

原则：**一个交互色 + 一组只表意的语义色；品牌色只留在品牌上；场景的黄色归场景。**

| Token | 现在 | 建议 | 角色 |
| --- | --- | --- | --- |
| `--bg` | `#07090b` | `#06080a`（更冷更沉，去暖） | 画布外底 |
| `--surface-1` | 暖色渐变rgba(.97/.96) | **纯色 `#0e1216`** | 卡片 L1（去掉从暖到暖的渐变，3D 上更干净） |
| `--surface-2` | — | `#131820` | 浮层 L2 |
| `--surface-3` | `rgba(14,17,21,.94)` | `#0a0e12` | 胶囊/dock L3 |
| `--ink` | `#f1ece3`（象牙） | `#edf1f5` | 主文字（象牙 → 冷白灰，与冷色系统一） |
| `--ink-2` | `#bdb8ae` | `#a3aebb` | 次级 |
| `--ink-3` | `#8a867e` | `#74808c` | 元信息（**注意：比现值的对比度略低，需配 4.87:1 的下限，见下**） |
| **`--accent`**（新） | — | **`#5ec8e5`**（冷青蓝） | 选中 / 主 CTA / 进度 / 焦点环 |
| `--accent-fill` | — | `#7ad3ea → #42b6d4` | 实心按钮渐变（文字用 `#04222a`） |
| `--amber` → **`--warn`** | `#f0a13c` | **`#f2a33c`** | **仅**黄色告警级（短叉超时等） |
| `--red` | `#ff5f4c` / `#ff4630` | **`#ef4b3a`** | 仅紧急 |
| `--green` | `#6be4b1` | **`#35c68a`** | 仅正常/已恢复 |
| `--info` | `#76cde8` | `#6aa6ff`（与 accent 拉开） | 仅信息级事件 |
| `--focus-color` | amber | **accent** | 焦点环跟随交互色，不再跟告警色混 |

**对比度（已算，WCAG AA）**

| 组合 | 值 |
| --- | ---: |
| `#edf1f5` on `#0e1216` | 16.4:1 |
| `#a3aebb` on `#0e1216` | 8.9:1 |
| `#74808c` on `#0e1216` | **4.87:1** |
| `#5ec8e5` on `#0e1216` | 7.86:1 |
| `#04222a` on `#7ad3ea` | 9.73:1 |
| `#ef4b3a` on `#0e1216` | 5.14:1 |
| `#f2a33c` on `#0e1216` | 9.03:1 |
| `#35c68a` on `#0e1216` | 8.59:1 |
| `#6aa6ff` on `#0e1216` | 7.62:1 |

（`#74808c` 在 surface-1 上只有 4.87:1、在 surface-2 上 4.61:1——**刚刚过线，不能再压**。若要把 ink-3 用在更亮的面 上，用 `#7f8b97`。）

**分配规则（比换色本身更重要）**

1. 一屏只允许 **1 个实心主按钮**（现在是 定位设备 + 1F 接驳 + 演练 + 告警 badge 四处实心橙）。
2. **选中态不再实心填充**：`.dock-item.is-active` 改「文字/图标用 accent + 12% tint 底 + 底部 2px 短线」，把最亮的那块让给 3D。`.floor-row.is-active` 的发光竖条换 accent、去掉 box-shadow glow。
3. **告警等级才用琥珀/红**；`--warn` 只给 warning 级。层级：紧急红 > 警告琥珀 > 信息蓝 > 正常绿。
4. **品牌色只出现在 brand 区**：`.brand__phase`、logo 的 H 高光保留暖琥珀（纸业品牌识别），其余全部让给 accent。这样「黄黑」退成品牌签名，而不是全站皮肤。
5. **进度条不用语义色**：`.fleet-bar span` 从琥珀渐变改成 accent 单色（它是"占比"，不是"告警"）。
6. **状态不只靠色彩**：告警队列行现在的 `alarm-row--severity` 只有 2px 左色条，建议同时给出等级图标或文字标签；楼层 chip 上的红点旁要有数字（可放 aria-label / tooltip）。
7. **告警 badge 去掉光晕**（`box-shadow: 0 0 10px rgba(255,70,48,.4)`）：红点已经够响，光晕会把「3 条活跃」变成霓虹灯。

> 备选方向（如果你更想保品牌）：
> - **B 方案（最低改动）**：保留琥珀为交互色，只做「减量 + 收视野」——把 41 处引用砍到只剩选中态/主按钮，其余换中性；不做整体换色。视觉身份不变，但「黄黑」观感只缓解不根治。
> - **C 方案（最激进）**：UI 完全中性（纯灰白），品牌色只出现在 logo。最干净，但丢掉识别度。
> 推荐 A（冷青蓝交互 + 琥珀仅告警），与场景的蓝钢货架天然同族，且能立刻把红/橙留给告警。

---

## 5. 优先级与落地顺序（本轮不执行，供你排期）

| 级别 | 改动 | 文件 / 位置 | 风险 |
| --- | --- | --- | --- |
| **P0** | 收 scrim 宽 + 去 vignette 一层 + 顶部与栏宽变量化 | `global.css:122-157` | 低（纯视觉） |
| **P0** | 栏宽/顶栏/dock 尺寸 | `639-653`、`1104-1116`、`386-398`、`2037` | 低；需同时验证 1366×768 与 1920×1080 |
| **P0** | 把被 `max-height:840` 隐藏的 `.link-strip`/`.fleet-note` 改为折叠入口 | `3986-4013`、`LeftRail.tsx:103-105, 225-243` | 中（信息可得性） |
| **P1** | 新增 `--accent`，`--amber→--warn`，替换 41 处 `var(--amber)` 中的「选中/CTA/进度」子集 | `:root 15-45` + 用法点 | 中；**必须先 token 化**：当前还有 44 处硬编码 `rgba(240,161,60)`、22 处 `rgba(255,182,72)`，漏改会「换了一半色」 |
| **P1** | 楼层 4 行 → 一行 chips；去 eyebrow 英文 | `LeftRail.tsx:76-102`、`global.css:176` | 中（联动 3D 选中） |
| **P1** | 取消 dock 实心橙选中，改描边/短线 | `global.css:2088` | 低 |
| **P2** | spotlight 处置建议改「1 行摘要 + 展开」；最近恢复降权/折叠 | `AlarmPanel.tsx:93, 189-209` | 低 |
| **P2** | severity 行加图标/文字；badge 去 glow | `AlarmPanel.tsx:162`、`global.css:534-538` | 低 |
| **P2** | `toast-stack` 的 `right:424` 跟栏宽变量走 | `global.css:2374-2378` | 低 |

**验收（改完后必须过的 7 条）**

1. 1530×829、1440×900、1366×768、1920×1080 四个尺寸各截一张；量「无遮挡宽度」应 ≥ 59%（1530 下 ≥ 900 px）。
2. 全站 4.5:1（正文）/ 3:1（大字体、图形、焦点）对比度；焦点环跟随 accent 且 ≥ 3:1。
3. `prefers-reduced-motion` 下所有脉动/入场静态（已有全局兜底，勿破坏）。
4. 用 deuteranopia 模拟看：告警等级不靠红绿单通道可辨；每级都有图标或文字。
5. 楼层/告警/队列的所有入口在 1366×768 下仍可达（特别是 `.link-strip` 的替代入口）。
6. 颜色替换后 grep 确认：`rgba(240, 161, 60` 与 `#f0a13c` 只出现在品牌区（当前 44 + 41 处）。
7. 场景里的 `safetyYellow/padYellow/lineYellow` 未改动。

---

## 6. 这份分析自身的方法与限制

- **尺寸数字**来自对 1910×1035 截图的反推（缩放 1.2485 → CSS 1530×829）与 `src/styles/global.css` 的当前字面值交叉核对，不是浏览器实测 getBoundingClientRect。真要下单改之前，建议先在浏览器里量一次 `document.querySelector('.left-rail').getBoundingClientRect()` 对表。
- **对照稿（before/after）是我按当前 CSS 数值 1:1 复现的静态 HTML，不是应用的实拍**；3D 舞台是用 CSS 绘制的色块示意（只求亮/暗、遮挡面积一致，不求模型逼真）。**不要拿对照稿里的模型细节做判断。** 真实截图见 `reference-live.png`。
- `before-current.png` 的带子标签「无遮挡 810 px / 1530 = 52.9%」= `right-rail.left − left-rail.right`；`after-proposal.png` 的 906 = 1186−280。两条虚线就是两条栏的边。
- 全部检索为 `ui-ux-pro-max` 本地 CSV 的返回原样；`product` 域两次 0 命中已如实标注，未伪造命中。
- 未修改任何业务代码；新增物仅为 `docs/ui-redesign/` 下的 4 个文件（2 张对照图 + HTML 稿 + 本报告）。仓库内 `src/` 的改动是会话之前就存在的，不是本轮产生的。

---

## 7. 文件清单

![对照总览：上=现状，下=建议](compare.png)

| 文件 | 内容 |
| --- | --- |
| `UI-REDESIGN-PROPOSAL.md` | 本报告 |
| `compare.png` | 上下拼接的对照总览（上现状 52.9% / 下建议 59.2%） |
| `reference-live.png` | 用户提供的实拍截图（1910×1035） |
| `before-current.png` | 现行 CSS 数值的复现对照稿（带无遮挡带宽标注 52.9%） |
| `after-proposal.png` | 建议数值的复现对照稿（带无遮挡带宽标注 59.2%） |
| `mock.html` | 两张对照稿的源（纯 HTML/CSS，可直接用浏览器开；不含 React，不接入路由） |
