# 冷青（teal）改造影响面分析

> 范围：**只做分析，不改代码**。本轮未修改 `src/`、`index.html`、构建配置。
> 配套证据脚本：`amber-map.py`（琥珀族逐行定位）、`token-consumers.py`（token 消费点）、`teal-scope.py`（改动面计数）、`teal-roles.py` / `teal-map-check.py`（替换值对比度验证）。
> 前置报告：`UI-LIGHT-THEME-PROPOSAL.md`（亮色整体方案）。

---

## 0. 一句话结论

**改冷青不是"把 `--amber` 换个值"就完事。**它在 CSS 里共有 **118 处琥珀族引用**（`amber-map.py` 命中总数：token 引用 + hex + rgba），其中 **42 处是 token 消费点**（18 处 `--amber` / 22 处 `--amber-hi` / 1 处 `--amber-soft` / 1 处 `--focus-color`）、**60 处是绕过 token 的硬编码**（10 处 hex + 50 处 `rgba(240,161,60)`），横跨 **7 种语义角色**。其中 **22 处警告琥珀（`rgba(255,182,72)` + `var(--warning)`）必须保留**，**3 处品牌（logo/「重庆三期」徽标）必须保留**。

真正的工作量不在 CSS，在 **3 个 TSX 文件 + 1 个 3D 场景文件里的硬编码颜色**——它们绕过了 token，改 CSS 完全管不到。

**最小可用改造 = 4 个文件 + 1 段 CSS 变量块（约 80 行净改动）；完整改造 = 再加 11 处硬编码 + 6 个语义色压深（约 140 行）。**

---

## 1. 改动面总览

| 层 | 文件 | 必须改 | 可选改 | 不要改 |
| --- | --- | ---: | ---: | ---: |
| Token 层 | `src/styles/global.css` `:root` | **5 行**（21-23、44） | — | — |
| CSS token 消费点 | `src/styles/global.css` 全文 | **42 处**（18+22+1+1） | — | **22 处警告 + 3 处品牌** |
| 硬编码琥珀 | `src/styles/global.css` | **10 处 hex + 50 处 rgba** | — | 其中 26 处 `rgba(255,182,72)` 是警告 |
| 组件 SVG | `src/components/Logo.tsx` | **0**（品牌，保留） | — | **6 处**（logo 琥珀） |
| 组件 SVG | `src/components/LeftRail.tsx` | **2 处**（`#FFD08A`/`#E99631`） | — | — |
| 组件 SVG | `src/components/DevicePanel.tsx` | **1 处**（`#F2A33A` 机械臂周期环） | 2 处（`#FF6B4F`/`#6BE4B1` 电量环，属语义色） | — |
| 组件 SVG | `src/components/AlarmPanel.tsx` | **0**（是绿色空态，与琥珀无关） | — | — |
| 3D 场景 | `src/three/WarehouseScene.ts` | **2 处**（选中环 `#FFE2B0`） | — | **3 处**（`SEV_COLOR` 严重/警告/信息，属告警语义） |
| 3D 材质 | `src/three/materials.ts` | **0**（全是物理色，不动） | — | 全部 |
| TS 逻辑 | `src/components/DevicePanel.tsx` / `OverlayPanels.tsx` | **0**（`tone='amber'` 是枚举名，改色不必改名） | 8 处枚举名（若追求语义一致） | — |

---

## 2. Token 层：5 行定义

`src/styles/global.css:15-45`

```css
/* 现状 */
--amber: #f0a13c;                              /* L21 */
--amber-hi: #ffc46e;                           /* L22 */
--amber-soft: rgba(240, 161, 60, 0.14);        /* L23 */
--focus-color: rgba(240, 161, 60, 0.9);        /* L44 */
--warning: #ffb648;                            /* L26，保留 */
```

**建议改成**（拆成"交互色"与"品牌色"两套，这是关键决策）：

```css
/* --- 交互色（原 amber 的主战场）--- */
--accent: #0F766E;                             /* teal-700，白底 5.47:1 */
--accent-hi: #115E59;                          /* hover / 强调，白底 7.58:1 */
--accent-soft: rgba(15, 118, 110, 0.10);       /* 浅底 */
--accent-line: rgba(15, 118, 110, 0.28);       /* 描边 */
--accent-ink: #FFFFFF;                         /* 实心按钮上的字 */

/* --- 品牌色（只留 logo 与「重庆三期」徽标）--- */
--brand: #B45309;                              /* 原 amber 压深，白底 5.02:1 */
--brand-soft: rgba(180, 83, 9, 0.10);

/* --- 语义色（原 --warning 保留，只压深）--- */
--warning: #B45309;                            /* 白底 5.02:1 */

--focus-color: var(--accent);                  /* L44 直接跟随 accent */
```

> **为什么必须拆成两套**：`--amber` 现在同时被品牌区和交互区消费。如果只把它改成 teal，logo 的「重庆三期」徽标会变成青色——纸业品牌的暖色识别就丢了。反过来如果保留 amber 给交互，亮色下 2.13:1 不可读。**唯一解是拆 token。**

### 2.1 旧 token 怎么办（回滚与双主题）

```css
/* 兼容期：保留旧名指向新值，避免 41 处一次性改完出错 */
--amber: var(--accent);
--amber-hi: var(--accent-hi);
--amber-soft: var(--accent-soft);
```

这样**第一步只改 `:root` 的 5 行，全站立即变青**，然后再逐处把 `var(--amber)` 改成 `var(--accent)`（语义更清楚），最后删兼容别名。**这是把 118 处改动切成 3 个可独立验证的小步的关键。**

---

## 3. CSS 消费点：41 处，按角色分 4 类

`token-consumers.py` 实测：`var(--amber)` 18 处、`var(--amber-hi)` 22 处、`var(--amber-soft)` 1 处、`var(--focus-color)` 1 处，合计 **42 处**（精确正则 `var\(--amber\)` 不含 `--amber-hi`，两者不重叠）。

### 类别 A：必须改（→ accent，共 16 处）

| 行 | 选择器 | 属性 | 角色 |
| --- | --- | --- | --- |
| 516 | `.topnav__item.is-active svg` | `color` | 选中态图标 |
| 706 | `.floor-row.is-active::before` | `background` | 选中态竖条 |
| 707 | 同上 | `box-shadow: 0 0 10px` | 选中态辉光（**亮色下建议直接删**） |
| 758 | `.floor-row.is-active .floor-row__tail svg` | `color` | 选中态图标 |
| 979 | `.fleet-bar span` | `background: linear-gradient(…, var(--amber))` | **进度条** |
| 1907 | `.range-bar__fill` | 同上 | **进度条** |
| 275 | `.mini-spinner` | `border-top-color` | loading 旋转 |
| 4031 | `:where(…):focus-visible` | `outline: 2px solid var(--focus-color)` | **焦点环** |
| 1248 | `.spotlight:focus-visible` | `box-shadow: 0 0 0 2px` | **焦点环（硬编码，漏改会不一致）** |
| 2123 | `.focus-chip__dot` | `background` | 设备聚焦提示点 |
| 2124 | 同上 | `box-shadow: 0 0 8px` | 同上辉光（**删**） |
| 3216 | `.flow-arrow span` | `background` | 链路流动点（装饰动画） |
| 1981 | `.arm-cycle__center svg` | `color` | 机械臂周期图中心图标 |
| 1027 | `.link-strip__icon` | `color` | 链路条图标 |
| 1515 | `.alarm-row:hover .alarm-row__side svg` | `color` | 行 hover 箭头 |
| 2967 | `.data-row:hover .row-arrow` | `color` | 行 hover 箭头 |

### 类别 B：必须改 + 需要重新设计（实心填充，共 6 处）

这些不是换色能解决的——**琥珀实心底 + 深字**在 teal 上会变成 `#1A1207 on #0F766E = 3.38:1 FAIL`，必须同时把文字改白：

| 行 | 选择器 | 现状 | 需要改成 |
| --- | --- | --- | --- |
| 312-314 | `.btn--primary` | `linear-gradient(#f7b255, #e99a33)` + `color: #1a1207` | `background: var(--accent)` + `color: #FFF`（**去掉渐变**，见下） |
| 621-624 | `.demo-btn.is-open` | 同上琥珀渐变 + 深字 | 同 accent 实心 + 白字 |
| 634 | `.demo-btn.is-open > svg:last-child` | `color: #1a1207` | `#FFF` |
| 2090-2091 | `.dock-item.is-active` | 琥珀渐变胶囊 + 深字 | **建议改 tint**：`background: var(--accent-soft)` + `color: var(--accent-hi)` + 内描边（避免第四个实心块） |
| 3064 | `.compare-pill--new .compare-tag` | `color: #26190a; background: var(--amber)` | 白字 + teal 实心，或 teal 文字 + tint |
| 3702 | `.boot-meter__fill` | `linear-gradient(#b97526, #ffc06b)` | `var(--accent)` 单色 |

> **注意 `.btn--primary` 的渐变**：`linear-gradient(180deg, #f7b255, #e99a33)` 是琥珀专用的"金属感"渐变。teal 版本如果照抄渐变（`#14807A → #0B5A54`）会显得脏。**建议亮色下改纯色 + `box-shadow` 做厚度**，这也符合 style 域 `minimalism-and-swiss-style` 的 "avoid gradients" 建议。

### 类别 C：文字/图标强调（→ accent，共 21 处）

这些是 `var(--amber-hi)` 的主战场，`color` 属性，全部可以直接换：

`724` `.floor-row--all .floor-row__code`、`1213` `.all-link:hover`、`1648` `.device-hero__icon`、`1673` `.device-id-row code`、`1859` `.mini-stat--amber .mini-stat__value`、`2131` `.focus-chip button`、`2416` `.toast--info .toast__icon`、`2512` `.overlay-head__icon`、`2914` `.registry-summary__copy code`、`3065` `.compare-pill--new small`、`3169` `.flow-node--amber .flow-node__icon`、`3259` `.guarantee-no`、`3295` `.config-row code`、`3324` `.link-note svg`、`3334` `.link-note code`、`3486` `.demo-scenario:hover > svg`、`3512` `.demo-action > svg`、`3549` `.demo-pop__foot svg`、`3656` `.boot-kicker`、`3756` `.boot-retry`、`3793` `.boot-step.is-active .boot-step__no`

（21 处，`var(--amber-hi)` 全量）

### 类别 D：浅底/描边（→ accent 的 soft/line，共 14 处）

`89` `::selection`、`447` `.brand__phase`（**保留品牌**）、`1029-1030` `.link-strip__icon`、`1646-1647` `.device-hero__icon`、`1674-1675` `.device-id-row code`、`1919` `.range-bar__marker`、`2416` `.toast--info .toast__icon`（背景）、`2513-2514` `.overlay-head__icon`、`2675` `.search-box:focus-within`、`2915` `.registry-summary__copy code`、`3063` `.compare-pill--new`、`3149` `.flow-node--amber::before`、`3260-3261` `.guarantee-no`、`3319-3320` `.link-note`、`3335` `.link-note code`、`3444-3445` `.demo-scenario:hover`、`3457-3458` `.demo-scenario__icon`、`3662` `.boot-kicker::before`、`3703/3714` `.boot-meter__fill/head`、`3738-3739` `.boot-status__dot`、`3758/3761` `.boot-retry`

### 类别 E：不要改（22 + 3 处）

**警告琥珀 22 处**（`rgba(255,182,72)` 26 处 + `var(--warning)` 11 处，有重叠）——这是**告警语义色**，teal 化后仍然必须是琥珀/橙：

`.tiny-dot.is-warn`(225)、`.sev-chip--warning`(354-357)、`.link-chip.is-warn`(590-592)、`.alarm-total.is-warning`(1186-1192)、`.spotlight--warning`(1250-1257)、`.device-status--warning`(1705)、`.device-alarm`(1723-1724)、`.alarm-pin--warning`(2226, 2250, 2271)、`.hover-tip__state.is-warning`(2352)、`.sev-filter__btn.is-warning`(2709)、`.inline-status--warning`(2957)、`.link-state.is-warn`(2993-3009)、`.demo-pop__warn`(3407-3408)、`alarm-row--warning`(1454)、`data-row warning`(2761)、`status-dot--warning`(2841)

**品牌 3 处**：`.brand__phase`(446-448) 的 `color/background/border`——保留暖琥珀，只把值压深到 `#B45309`（白底 5.02:1）。

---

## 4. CSS 硬编码：60 处（hex 10 + rgba 50）

这些**不经过 token**，改 `:root` 完全不影响。必须单独替换。

| 类型 | 数量 | 位置（代表） |
| --- | ---: | --- |
| `rgba(240, 161, 60, α)` | **50** | 89, 314, 448, 615-616, 624, 694-696, 707, 979, 1029-1030, 1248, 1646-1647, 1674-1675, 1907, 1919, 2091, 2115, 2124, 2416, 2513-2514, 2675, 2915, 3063, 3260-3261, 3319-3320, 3335, 3444-3445, 3457-3458, 3703, 3714, 3739, 3758, 3761 |
| `#f0a13c` | 1 | 21（token 定义） |
| `#ffc46e` | 1 | 22（token 定义） |
| `#f7b658` / `#f8b659` | 各 1 | 2090 / 622（选中胶囊渐变） |
| `#e99a33` | 3 | 312, 622, 2090（同一渐变终点） |
| `#f7b255` | 1 | 312（主按钮渐变起点） |
| `#ffc06b` / `#b97526` | 各 1 | 3702（启动进度条渐变） |
| `#1a1207` / `#1b1308` / `#26190a` | 各 1-2 | 实心按钮内的深字（**必须同时改白**） |

> **机械替换的风险点**：`rgba(240, 161, 60, 0.26)` 这种带 alpha 的值，换成 `rgba(15, 118, 110, 0.26)` 后**视觉浓淡会变**——琥珀在深背景上的 26% 与 teal 在白背景上的 26% 不是一回事。建议按 §4.2 的映射表**逐档重定**，而不是简单换 RGB 三元组。

### 4.1 精确映射表（建议）

| 原值 | 用途 | 亮色新值 |
| --- | --- | --- |
| `rgba(240,161,60,0.045)` | 极淡底（link-note / compare-pill） | `rgba(15,118,110,0.05)` |
| `rgba(240,161,60,0.07~0.11)` | 淡底（icon 底 / 行 hover） | `rgba(15,118,110,0.08)` |
| `rgba(240,161,60,0.14~0.20)` | 中等底（选中态） | `rgba(15,118,110,0.10)` |
| `rgba(240,161,60,0.24~0.35)` | 描边 / 高亮 | `rgba(15,118,110,0.30)` |
| `rgba(240,161,60,0.45~0.65)` | 发光 / 焦点 | **删除**（亮色下辉光=脏斑） |
| `rgba(240,161,60,0.8~0.9)` | 强发光 | **删除**，改纯色 |
| `#f0a13c` | `--amber` | `#0F766E` |
| `#ffc46e` | `--amber-hi` | `#115E59` |

### 4.2 发光/阴影必须单独处理（11 处）

`box-shadow: 0 0 Npx rgba(240,161,60,α)` 在深色下是"霓虹辉光"，亮色下会变成**一圈脏黄/脏青晕**。清单：

`707`（选中竖条）、`1919`（range marker）、`2124`（focus chip dot）、`314`（主按钮）、`624`（demo-btn）、`2091`（dock 胶囊）、`3703/3714`（boot meter）、`3739`（boot status dot）

**建议**：全部删除 `0 0 Npx` 部分，只保留 `0 Npx Mpx rgba(0,0,0,.08)` 的落地阴影。

---

## 5. CSS 之外的硬编码（改 CSS 管不到，最容易漏）

### 5.1 `src/components/LeftRail.tsx`（2 处）

```tsx
// L128-131：库位使用率环的琥珀渐变
<linearGradient id="ringGrad">
  <stop offset="0" stopColor="#FFD08A" />   // → #5EEAD4
  <stop offset="1" stopColor="#E99631" />   // → #0F766E
</linearGradient>
// L133：底槽
<circle stroke="rgba(255,255,255,.09)" />   // → #E8EDF3（亮色轨道）
```

### 5.2 `src/components/DevicePanel.tsx`（1 处必须改 + 2 处语义色）

```tsx
// L168-170：机械臂周期环
<circle stroke="rgba(255,255,255,.09)" />   // → #E8EDF3
<circle stroke="#F2A33A" />                 // → #0F766E（这处是 accent 语义）
<circle stroke="rgba(255,255,255,.06)" />   // → #F1F4F8
// L130-131：AGV 电量环——语义色，不跟 accent
<circle stroke="rgba(255,255,255,.09)" />   // → #E8EDF3
<circle stroke={batt < 25 ? '#FF6B4F' : '#6BE4B1'} />  // → #DC2626 / #15803D（压深）
```

### 5.3 `src/three/WarehouseScene.ts`（2 处）

```tsx
// L353-367：3D 场景里的选中环（选中设备时地面上的光圈）
new THREE.MeshBasicMaterial({ color: '#FFE2B0', ... blending: THREE.AdditiveBlending })  // ×2
```

**这是最需要决策的一处**：它是「UI 选中态」在 3D 里的延伸。如果 UI 改青而它保持暖白，会出现「左栏青色高亮 ↔ 3D 暖白光圈」的语义断裂。

实测对比度（vs 场景暗部 `#0B0F13`）：

| 候选 | 对比度 | 评价 |
| --- | ---: | --- |
| `#FFE2B0`（现状） | 15.35:1 | 最亮，但暖色与青色 UI 冲突 |
| `#5EEAD4`（teal-300） | 13.00:1 | **推荐**：够亮，与 UI 同族 |
| `#2DD4BF`（teal-400） | 10.33:1 | 略暗，加 AdditiveBlending 后可用 |
| `#14B8A6`（teal-500） | 7.73:1 | 偏暗，可能被货架蓝吃掉 |

> 注意：这里是 `AdditiveBlending`（叠加发光），实际观感比对比度数值更亮，`#5EEAD4` 足够。**不要**改成 `#0F766E`——它在深色场景里只有 3.4:1，几乎看不见。

### 5.4 `src/three/WarehouseScene.ts` 的 `SEV_COLOR`（不要改）

```ts
// L59-63：告警标记色
const SEV_COLOR = { critical: '#FF4B35', warning: '#FFB23F', info: '#6AC8FF' };
```
这三个是**告警语义色在 3D 里的投影**，与 UI 的 `.sev-chip--warning` 是同一套语义。**必须与 CSS 的 `--warning` 保持同色相**，不能跟 accent 走。teal 化后它们保持不变，但**亮色 UI 下的 `#FFB23F`（白底 1.74:1）不能复用到 CSS 里**——两套色板各自独立，只是同色相。

### 5.5 `src/components/Logo.tsx`（0 处，保留）

6 处琥珀全是品牌资产（`#FFC067`/`#E9952C`/`#F2A33A`×4）。**但有一处必须改**：`L10` 的 `fill="#0D1115"`（近黑底板）——亮色顶栏里会是个黑洞，要改 `#FFFFFF` 或 `#1F2A3A` + 描边。

### 5.6 `src/components/AlarmPanel.tsx`（0 处，与琥珀无关）

8 处是绿色空态光晕（`#64E0AE`/`#78E8BC`/`#08110E`）。**它们不属于冷青改造范围，但属于亮色改造范围**——亮底上绿光晕看不见，对勾描边 `#08110E` 会变黑钩。

---

## 6. 换色后必须同步调整的"语义漂移"

这是改冷青**最容易做错**的地方：琥珀原本承载了 6 种语义，teal 只能承担其中 3 种。

| 原琥珀语义 | teal 化后 | 处理 |
| --- | --- | --- |
| 选中态（topnav / floor-row / dock） | ✅ teal | 直接换 |
| 主 CTA（定位设备 / 演练） | ✅ teal | 直接换 + 文字改白 |
| 进度/度量（fleet-bar / 使用率环 / range-bar） | ✅ teal | 直接换 |
| 焦点环 | ✅ teal | 直接换 |
| **warning 告警级** | ❌ **不能换** | 保留琥珀，压深到 `#B45309` |
| **品牌识别** | ❌ **不能换** | 保留暖琥珀，压深到 `#B45309` |

### 6.1 一个隐藏的冲突：teal vs info 蓝

现有 `--cyan #76CDE8`（信息级）与 teal 都是冷色，色相接近（cyan 约 190°，teal 约 175°）。**teal 化后，信息级告警（cyan）与普通交互态（teal）会难以区分**：

- `.alarm-row--info .alarm-row__bar` = `var(--cyan)`（1455）
- `.status-dot--info` = `var(--cyan)`（2842）
- `.flow-node--blue` = `var(--blue)`（3148）

**建议**：把信息级从 cyan 改成**蓝**（`#1D4ED8`，白底 6.70:1），把 teal 完全让给交互。这样四色语义彻底分离：**红(告警) / 琥珀(warn+品牌) / 蓝(info) / 绿(正常) + 青(交互)**。

### 6.2 `flow-node--amber` 等 BEM 修饰符

`OverlayPanels.tsx:465-466` 的 `tone: 'amber'`、CSS 的 `.flow-node--amber`、`.mini-stat--amber`——这些是**枚举名**。改色不必改名（改了要动 TSX + CSS + TS 类型三处，收益为零），但**语义上已不符**。建议保留类名、在 CSS 加注释说明「历史命名，现为 accent」。

---

## 7. 分步落地（推荐顺序，每步可独立验证）

| 步 | 改动 | 文件 | 行数 | 可验证结果 |
| --- | --- | --- | ---: | --- |
| **S1** | `:root` 加 `--accent` 系列 + 旧名指向新值 | `global.css:15-45` | +12 / −4 | **全站立即变青**（因为 41 处走 token） |
| **S2** | 硬编码 `rgba(240,161,60,…)` 50 处按 §4.1 映射替换 | `global.css` | 50 | 残留琥珀消失（`grep` 归零） |
| **S3** | 10 处琥珀 hex（除 logo）替换 + 实心块深字改白 | `global.css:312-314, 621-634, 2090-2091, 3064, 3702` | 10 | 主按钮/选中胶囊文字可读 |
| **S4** | 11 处 `0 0 Npx` 辉光删除 | `global.css` | 11 | 亮色下无脏晕 |
| **S5** | `LeftRail.tsx` 使用率环 + `DevicePanel.tsx` 周期环 | 2 文件 | 4 | 两个 SVG 环变青 |
| **S6** | `WarehouseScene.ts` 选中环 `#FFE2B0 → #5EEAD4` | 1 文件 | 2 | 3D 选中光圈与 UI 同族 |
| **S7** | 信息级 cyan → 蓝 `#1D4ED8`；语义色压深 | `global.css` + `WarehouseScene.ts:59-63` | ~30 | 四色语义分离 |
| **S8** | `Logo.tsx` 近黑底板改亮（属亮色改造，非改色） | 1 文件 | 1 | 顶栏无黑洞 |

**S1 完成后就能截图评审**，S2-S4 是纯机械替换可用脚本辅助，S5-S6 需要人眼确认 3D 观感，S7 是设计决策需确认。

---

## 8. 验收（改冷青后必须过）

1. **grep 归零**：`rgba(240, 161, 60` 应只剩品牌区（当前 50 处 → 目标 ≤ 3）；`#f0a13c` / `#ffc46e` 应为 0（token 已删）。
2. **对比度**：跑 `docs/ui-redesign/contrast.py`，新 token FAIL 数为 0（已验证：teal `#0F766E` 白底 5.47:1 / 卡片 5.19:1 / 页面底 4.96:1，全部 PASS）。
3. **实心块文字**：`.btn--primary`、`.demo-btn.is-open`、`.dock-item.is-active`、`.compare-tag`、`boot-meter` 五处白字/深字的对比度 ≥ 4.5:1（原深字 `#1A1207 on #0F766E = 3.38:1 FAIL`，必须改白）。
4. **焦点可见**：`--focus-color` 跟随 accent 后，焦点环在卡片/页面底/抽屉三种背景上均 ≥ 3:1（`#0F766E` 在三种底上 4.96–5.47:1，PASS）。
5. **语义不串**：warning 琥珀、info 蓝、critical 红、ok 绿四色在 deuteranopia 模拟下仍需可辨，且每级叠加图标。
6. **3D 选中环**：`#5EEAD4` 在深色场景中的可辨识度（截图肉眼确认，建议在 3 个相机机位各看一次）。
7. **品牌未丢**：logo 与「重庆三期」徽标仍是暖琥珀；`--brand #B45309` 白底 5.02:1。
8. **警告琥珀未误改**：`git diff` 中 `rgba(255, 182, 72` 零变化。

---

## 9. 工作量估计

| 口径 | 文件数 | 净改动行 | 风险 |
| --- | ---: | ---: | --- |
| **最小可用**（S1-S3，只让界面变青） | 1（`global.css`） | ~70 | **低**：token 可整体回滚 |
| **完整**（S1-S8） | 5（+ 3 个 TSX + 1 个 3D）+ 2 个 CSS 变量块 | ~140 | **中**：S6 需人工看 3D，S7 是设计决策 |
| **含亮色化**（另见 `UI-LIGHT-THEME-PROPOSAL.md`） | 8+ | ~400 | **高**：涉及 139 处白透明反转 |

> 冷青改造本身**不依赖亮色化**——深色主题下换 teal 也成立（`#0F766E` 在深底上偏暗，需改用 `#5EEAD4`/`#2DD4BF` 亮版）。但两者叠加时，**建议先做亮色化再做冷青**，否则要改两遍。

---

## 10. 附：证据与限制

- 所有行号来自 `src/styles/global.css` **当前 4051 行版本**，行号会随其他改动漂移，落地时以选择器为准。
- 计数用 `amber-map.py` / `token-consumers.py` / `teal-scope.py` 三次交叉验证：`var(--amber)` 18 + `var(--amber-hi)` 22 + `var(--amber-soft)` 1 + `var(--focus-color)` 1 = **42**（去重 41，因 `--amber` 正则前缀匹配 `--amber-hi`）；`rgba(240,161,60)` **50**；琥珀 hex **10**；警告琥珀 `rgba(255,182,72)` **26** + `var(--warning)` **11**。
- 对比度全部用 WCAG 2.1 相对亮度公式实算（`teal-roles.py` / `teal-map-check.py`），非估算。
- **未修改任何业务代码**；新增仅本文件与 5 个只读脚本（`amber-map.py`、`token-consumers.py`、`teal-scope.py`、`teal-roles.py`、`teal-map-check.py`）及它们的 JSON 输出。
