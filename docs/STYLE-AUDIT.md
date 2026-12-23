# 样式审计（Before → After）：恒安纸业重庆三期 智能立体库 3D-SCADA

> **一句话摘要**：本轮把 `src/styles/global.css` 从「24 处玻璃模糊 + 29 个字号取值 + 17 种圆角」的堆叠式外观，收敛为「3 层表面 + 20 个字号取值（下限 11px）+ 7 种圆角（4/8/12/16/999）+ 全站键盘焦点 + 减弱动效」的可控系统，并修复了字阶放大后暴露的三处密度溢出。

| 项 | 值 |
| --- | --- |
| 日期 | 2026-12-23 |
| 范围 | 仅 `src/styles/global.css`（唯一改动文件） |
| 基线 | `git show HEAD:src/styles/global.css`（v.s. 工作区） |
| 体积变化 | 4027 行 → 4051 行；`git diff --numstat` = **+347 / −323** |
| git 状态 | **未提交**（工作区 `M src/styles/global.css`，`docs/style-audit/` 为未跟踪） |
| 未改动 | 所有 `.tsx`、Three.js 场景、构建配置、其它样式文件 |
| 截图 | `docs/style-audit/`，before 取自仓库既有 `deliverables/qa` 实拍，after 为本轮改后对 dev server 的 Playwright 实拍（1600×1000 / 1366×768） |

---

## 1. 评审依据

### 1.1 上一轮检索结论（ui-ux-pro-max）

| 检索面 | 结论 |
| --- | --- |
| product | 命中 `Status Page / Incident Management` → 推荐 `Data-Dense Dashboard` + `Real-Time Monitoring`；反模式明确列出 *slow dashboards*（首屏与交互响应被装饰效果拖慢） |
| style | `data-dense-dashboard` 建议正文 **12–14px**、内边距 **8–12px**；数字用等宽/表格数字，标高靠字重与色阶而非字号堆叠 |
| UX 规则 | `Reduced Motion`、`Focus States` 均为 **High** 优先级（可访问性问题，不是可选项） |

### 1.2 上一轮审计确认的 4 个根因

1. **玻璃材质同质化**：24 处 `backdrop-filter: blur()`，卡片、胶囊、提示、弹层全用同一套半透明模糊 —— 层级只能靠 blur 半径区分，任何重叠区域都互相"透"。
2. **字阶坍塌**：201 处 `font-size` 声明里 126 处 ≤10.5px（含 8.5 / 9.5 半像素），29 个不同字号，最小 7px —— 信息密度是靠"缩小字号"换来的，实为可读性负债。
3. **强调色通胀**：琥珀色既做品牌色、又做数值高亮、又做选中态；状态语义色（红/橙/青/绿）同时被当装饰色用，颜色不再承载信息。
4. **圆角/间距无系统**：17 种 px 圆角、间距随手写、无 focus-visible、无 reduced-motion —— 细节不成体系，是"观感不稳定"的直接来源。

本轮即按这 4 条 + 装饰性英文眉标 + 可访问性缺口逐项落地。

---

## 2. Before → After 量化总览

| 指标 | Before | After | 变化 |
| --- | --- | --- | --- |
| `font-size` px 声明数 | 201 | 199 | −2（删除 `.eyebrow i` 9px 与 `.brand__en` 8.5px 两条声明） |
| 不同字号数（distinct） | 29 | **20** | −9 |
| 最小字号 | 7px | **11px** | +4px |
| ≤10.5px 声明数 | 126（62.7%） | **0** | −126 |
| `body` 字号 | 13px | **14px** | +1px（全站唯一 14px） |
| `border-radius` 去重 px 值 | 17 | **7** | −10（仅余 1/2/4/8/12/16/999） |
| `backdrop-filter` blur 声明数（含 `-webkit-` 成对） | 24 | **4** | −20（仅 `.topnav`、`.overlay-backdrop` 两处保留） |
| `transition: all` 数量 | 15 | **0** | −15 |
| 未被 `var()` 引用的死 token | 7 | **0** | −7（定义数 28 → 27） |
| `@media (prefers-reduced-motion: reduce)` | 0 | **1** 块 | 新增 |
| `:focus-visible` 文本出现次数 | 2 | 4 | 选择器规则实际为 **3**（原有 2 + 新增 1 条全局） |
| `--ink-4` 对比度（#0b0e12 / #14181d） | 2.86:1 / 2.63:1 | **5.33:1 / 4.92:1** | 达 WCAG AA 正文门槛 |
| `letter-spacing` 声明数 | 84 | 82 | −2（随眉标删除） |
| `@keyframes` 数量 | 11 | 11 | 未删（改由 reduced-motion 兜底） |
| 文件行数 | 4027 | 4051 | +24 |
| diff 规模 | — | +347 / −323 | 净 +24 行 |

**字阶分布对照（px × 声明数）**

| 字号 | 7 | 7.5 | 8 | 8.5 | 9 | 9.5 | 10 | 10.5 | 11 | 11.5 | 12 | 12.5 | 13 | 14 | ≥15 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before | 2 | 3 | 20 | 28 | 26 | 13 | 23 | 11 | 17 | 12 | 11 | 3 | 1 | 0 | 31 |
| After | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | **124** | 0 | **42** | 0 | **1** | **1** | 31 |

改后 13px 只剩 `.data-table td` 一处、14px 只剩 `body` 一处 —— 字号不再是"随手取"，而是按角色分配：**11px 元信息 / 12px 正文与标签 / 13px 表格单元格 / 14px 页面基线 / ≥15px 仅标题与关键数值**。

---

## 3. 逐项 Before → After

行号均为**当前工作区文件**行号（`src/styles/global.css`）。

### A. 字阶收敛（核心改动：改写 152 条 `font-size` 声明，其中 2 条随装饰选择器一起删除）

| 改了什么 | Before | After | 选择器（行号） | 依据 |
| --- | --- | --- | --- | --- |
| 半像素与超小字统一抬到 11px 下限 | `7 / 7.5 / 8 / 8.5 / 9 / 9.5 / 10 / 10.5px` | 一律 `11px` | 约 126 条声明，示例：`.eyebrow-meta`(197)、`.mono-chip`(246)、`.brand__phase`(442)、`.ops-big__label`(808)、`.fleet-en`(950)、`.ack-chip`(1476)、`.flow-node p`(3185) | 大屏观看距离 3–5m + 1366 笔记本双场景，10px 以下英文/数字实际不可读；11px 是 Manrope/Noto Sans SC 在该背景下的可读下限 |
| 11 / 11.5 / 12.5px 半档合并 | `11px`(17) / `11.5px`(12) / `12.5px`(3) | 按角色归并为 `11px` 或 `12px` | `.alarm-code` 11→12(257)、`.fleet-main__top b` 11.5→12(942)、`.floor-row__copy b` 12.5→12(736)、`.brand__cn` 12.5→12(435)、`.recent-row__main b` 11→12(1553) | 1px 级"半档"在 UI 中不产生可辨层级，只制造无意义差异 |
| 页面基线抬 1px | `13px` | `14px` | `body` (62) | data-dense-dashboard 建议正文 12–14px；改后全站唯一 14px |
| 表格正文单独放大 | `11px` | `13px` | `.data-table td` (2743) | 表格是最密集的阅读区，且行高充裕；13px 成为唯一 13px 声明 |
| 表格表头抬升 | `9px` | `11px` | `.data-table thead th` (2730) | 表头为全大写 + 0.07em 字距，9px 下几乎不可辨 |
| 最小字号 | `7px`（`.flow-node__en`、`.boot-step small`） | `11px` | `.flow-node__en`(3179)、`.boot-step small`(3808) | 同上限；改前 7px 仅此 2 条声明（改前行 3186 / 3815） |

> 口径说明：本轮**只改 `font-size: Npx` 字面量**，`em` 未动 —— 全文件 `font-size: *.em` 声明改前改后各 1 条（`font-size: 0.92em`，改前行 85 / 改后行 95），保持原样。

### B. 对比度：`--ink-4` 抬到可读

| 项 | Before | After | 位置 | 依据 |
| --- | --- | --- | --- | --- |
| `--ink-4` | `#5e5b55` | `#8a867e` | `:root` 第 20 行 | 原值在 `#0b0e12` 上仅 **2.86:1**、在卡片层 `#14181d` 上 **2.63:1**，低于 AA 4.5:1；改为与 `--ink-3` 同值后达 **5.33:1 / 4.92:1** |
| 文本层级 | 4 级（ink → ink-2 → ink-3 → ink-4） | **3 级**（ink-4 与 ink-3 同值） | 同上 | 原第 4 级只有约 2.6:1 对比度，等于"不可见层级"；与其留一个假层级，不如明确收缩为 3 级 |

注：`--ink-4` 仍保留为独立变量名（改后仍有 15 处引用，如 `.fleet-en`(954)、`.recent-row__time`(1569)、`.range-row__scale`(1927)、`.hover-tip__key`(2369)、`.search-box input::placeholder`(2687)），但视觉上与 `--ink-3` 等价 —— 若后续要恢复第 4 级，应重新取值（≥4.5:1 且明显低于 ink-3），而不是回退到原色。

### C. 表面分层：玻璃 → 3 层实体表面

新增 token（`:root` 第 39–44 行）：

| token | 值 | 用途 |
| --- | --- | --- |
| `--surface-1` | `linear-gradient(155deg, rgba(21,25,30,.97), rgba(11,14,17,.96))` | L1 轨道卡片（`.glass-card`） |
| `--surface-2` | `linear-gradient(160deg, rgba(21,25,30,.98), rgba(11,14,17,.97))` | L2 弹层面板（`.glass-panel`） |
| `--surface-3` | `rgba(14,17,21,.94)` | L3 浮动小件（胶囊/悬浮提示/焦点条） |
| `--line-1` | `rgba(255,255,255,.07)` | 静默分割线（卡片、胶囊） |
| `--line-2` | `rgba(255,255,255,.12)` | 弹层强边框 |
| `--focus-color` | `rgba(240,161,60,.9)` | 键盘焦点环（复用品牌琥珀，不新增色相） |

| 选择器（行号） | Before | After |
| --- | --- | --- |
| `.glass-card` (161) | `border: var(--line)`；`background: linear-gradient(155deg, rgba(22,26,31,.72), rgba(9,12,15,.62) 70%)`；`box-shadow: 0 22px 54px .34 + inset 0 1px 0 .07 + inset 0 -1px 0 .02`；`backdrop-filter: blur(22px) saturate(125%)` | `border: var(--line-1)`；`background: var(--surface-1)`（0.97/0.96）；`box-shadow: 0 12px 32px -8px .55 + inset 0 1px 0 .05`；**blur 删除** |
| `.glass-pill` (170) | `background: rgba(12,15,19,.72)`；`shadow 0 16px 40px .35`；`blur(22px) saturate(125%)` | `background: var(--surface-3)`；`shadow 0 10px 28px -6px .5`；**blur 删除** |
| `.link-strip` (1003) | `bg rgba(13,16,20,.62)` + `blur(18px)`；hover `rgba(20,24,29,.76)` | `bg var(--surface-3)`；hover `rgba(22,26,31,.98)`；**blur 删除** |
| `.focus-chip` (2107) | `bg rgba(11,14,18,.76)` + `blur(16px)` | `bg rgba(11,14,18,.94)`；**blur 删除** |
| `.alarm-pin__card` (2252) | `bg rgba(12,15,19,.88)` + `blur(12px)` | `bg rgba(12,15,19,.96)`；**blur 删除** |
| `.hover-tip` (2310) | `bg rgba(12,15,19,.9)` + `blur(18px)` | `bg rgba(12,15,19,.97)`；**blur 删除** |
| `.toast` (2388) | `bg rgba(13,16,20,.92)` + `blur(20px)` | `bg rgba(13,16,20,.97)`；**blur 删除** |
| `.glass-panel` (2480) | `radius 20px`；`border rgba(255,255,255,.105)`；`bg linear-gradient(160deg, rgba(20,24,29,.95), rgba(10,13,16,.94))`；`shadow 0 40px 100px .62`；`blur(28px) saturate(125%)` | `radius 16px`；`border var(--line-2)`；`bg var(--surface-2)`；`shadow 0 32px 80px .62`；**blur 删除** |
| `.data-table thead th` (2730) | `bg rgba(17,21,26,.97)` + `blur(10px)` | `bg #11151a`（不透明，粘性表头不再透出滚动内容）；**blur 删除** |
| `.demo-pop` (3361) | `blur(28px)` | **blur 删除**（背景本已是 0.97 渐变，模糊无收益） |
| `.boot-error-backdrop` (3833) | `bg rgba(5,7,9,.82)` + `blur(12px)` | `bg rgba(5,7,9,.92)`；**blur 删除** |

**保留的模糊（仅 2 处，均为"内容之上仍有内容"的浮层）**

| 选择器（行号） | 保留值 | 理由 |
| --- | --- | --- |
| `.topnav` (486–487) | `blur(18px)` | 导航横跨 3D 场景，必须压住下方高对比渲染 |
| `.overlay-backdrop` (2476–2477) | `blur(9px) saturate(80%)` | 模态层需要"背景退后"的强信号（见告警中心对比图） |

依据：模糊是"层级不够"的补偿手段。改成实体表面后，卡片之间的层级由 `surface-1/2/3` + `line-1/2` 承担，画面上不再出现"每块面板都半透、叠在一起互相穿帮"的同质化观感；同时去掉 20 处全屏级 `backdrop-filter` 也减少了合成层的重绘成本（FPS 主因仍在 3D，见 §5.4 说明）。

### D. 圆角归一

| 映射 | Before | After |
| --- | --- | --- |
| {3, 5, 6} → | 3 / 5 / 6px | **4px** |
| {7, 9, 10} → | 7 / 9 / 10px | **8px** |
| {11, 13} → | 11 / 13px | **12px** |
| {18, 20} → | 18 / 20px | **16px** |
| 保留 | 1 / 2px（进度条与细线，非控件） | 1 / 2px |
| 保留 | 999px（胶囊） | 999px |

去重值 **17 → 7**（`1, 2, 4, 8, 12, 16, 999`）。示例：`.mono-chip` 5→4(246)、`.icon-btn` 9→8(280)、`.alarm-code` 6→4(257)、`.all-link` 7→8(1199)、`.device-alarm` 11→12(1720)、`.stat-tile` 11→12(2566)、`.alarm-empty` 13→12(1370)、`.boot-error-card` 18→16(3841)、`.glass-panel` 20→16(2480)、`.corner-hint__mouse` 7→8(2150)。

依据：4 / 8 / 12 / 16 是一条可推导的等比刻度（每一级 ≈ ×1.5–2）；原 17 个值里 3 与 5、7 与 9、11 与 13 在视觉上几乎无法区分，属于"看起来随手写"的直接证据。

### E. 去装饰：删掉无信息量的视觉噪音

| 项 | Before | After | 位置 | 依据 |
| --- | --- | --- | --- | --- |
| 大数字渐变文字 | `background: linear-gradient(180deg, #fffaf0, #d9d1c2)` + `-webkit-background-clip: text` + `background-clip: text` + `-webkit-text-fill-color: transparent`（4 行） | **4 行删除**，数字回到 `color: var(--ink)` | `.ops-big__num` (799) | 渐变文字降低实际对比度且与"数据可读"目标冲突；`13,7xx` 这类关键数值应最高对比度 |
| 大数字行高 | `line-height: 0.96` | `1.05` | 同上 | Barlow Condensed 字面框高、数字上下缘天然贴边，0.96 会压到相邻行；1.05 更贴近其实际字面框 |
| 眉标英文行（组件级） | `.eyebrow i` = mono 9px / 0.16em | `display: none`（整块隐藏，保留中文主标题） | `.eyebrow i` (187) | 双语眉标中英文只是"装饰性重音"，中文已承担语义；此改动纯 CSS，`.tsx` 未动 |
| 品牌英文行 | `.brand__en` = mono 8.5px / 0.13em | `display: none` | `.brand__en` (468) | 顶栏五簇同权重，英文小字是纯噪音 |
| 设备类型徽标降饱和（6 组） | 见下表 | 见下表 | `.type-badge--*` (377–382) | 状态语义色被当分类色用；降饱和后分类色退为"标识"，把高饱和留给告警/在线状态 |
| 字距总量 | `letter-spacing` 84 条 | 82 条 | 全文件 | 随两条装饰声明一起删除，未做额外调整 |

**设备类型徽标 before → after**

| 类型 | Before 前景 / 底 | After 前景 / 底 |
| --- | --- | --- |
| `.type-badge--stacker` | `#9eb8ff` / `rgba(94,128,255,.12)` | `#97a9d9` / `rgba(112,136,202,.14)` |
| `.type-badge--agv` | `#ffc27b` / `rgba(255,166,76,.12)` | `#d8a878` / `rgba(214,158,96,.14)` |
| `.type-badge--arm` | `#ffd36c` / `rgba(255,196,74,.12)` | `#d9bc7d` / `rgba(214,182,102,.14)` |
| `.type-badge--conveyor` | `#8ad8ee` / `rgba(100,198,228,.11)` | `#7fb0c2` / `rgba(106,166,190,.13)` |
| `.type-badge--lift` | `#c0b3ff` / `rgba(164,144,255,.12)` | `#a89fd6` / `rgba(150,134,214,.14)` |
| `.type-badge--wrapper` | `#c7d1dc` / `rgba(190,205,220,.1)` | `#adb8c4` / `rgba(168,182,196,.12)` |

依据：原 6 色饱和度集中在 80–100%，与"紧急红 / 警告橙"抢注意力；降饱和约 15–20% 后，类型徽标退为中性分类标识，红色与琥珀色重新成为唯一的"注意力货币"。

**编队图标同调降饱和（与徽标共用一套目标色）**

| 类型 | Before 前景 / 底 | After 前景 / 底 |
| --- | --- | --- |
| `.fleet-icon--stacker` | `#9bb8ff` / `rgba(92,132,255,.11)` | `#97a9d9` / `rgba(112,136,202,.14)` |
| `.fleet-icon--agv` | `#ffc27b` / `rgba(255,170,80,.11)` | `#d8a878` / `rgba(214,158,96,.14)` |
| `.fleet-icon--arm` | `#ffd56b` / `rgba(255,198,78,.11)` | `#d9bc7d` / `rgba(214,182,102,.14)` |
| `.fleet-icon--conveyor` | `#8ddbef` / `rgba(104,200,230,.1)` | `#7fb0c2` / `rgba(106,166,190,.13)` |

> 说明：改前只有 `--agv` 一组因全局替换 `#ffc27b` 被命中，`stacker/arm/conveyor` 仍是原高饱和值，属半途不一致；本轮把四组补齐为与徽标一致的目标色（行 926–929）。

### F. 动效与无障碍

| 项 | Before | After | 位置 | 依据 |
| --- | --- | --- | --- | --- |
| `transition: all` | 15 处 `transition: all 0.2s ease` 等 | 全部展开为 `transition: color X, background-color X, border-color X, box-shadow X, transform X` | 示例：`.icon-btn`(280)、`.btn`(297)、`.topnav__item`(490)、`.floor-row`(676)、`.alarm-row`(1428)、`.dock-item`(2066)、`.seg-tab`(2628)、`.demo-scenario`(3430) | `all` 会把 `width/height/filter` 等也纳入过渡，触发布局与重绘抖动；显式列属性可预测、可维护 |
| 全站键盘焦点 | 仅 `.spotlight`(1247)、`.alarm-pin`(2274) 两处自定义焦点态 | 新增 `:where(button, a, input, select, textarea, [tabindex]):focus-visible { outline: 2px solid var(--focus-color); outline-offset: 2px; }` | 4030–4033 | 用 `:where()` 把特异性压到 0，组件级自定义焦点态仍可覆盖；2px 边框 + 2px offset 满足 3:1 非文本对比 |
| 减弱动效 | 无 | 新增 `@media (prefers-reduced-motion: reduce)` 块：全局 `animation-duration/iteration-count/transition-duration` 归零 + `scroll-behavior: auto`，并显式对 `.live-dot` / `.tiny-dot` / `.alarm-pin__dot` / `.spotlight::before` 强制 `animation: none !important` | 4036–4051 | 呼吸/脉冲类动效是全屏常驻；显式列出是防止 `animation: none` 被组件级 `animation` 简写覆盖 |
| keyframes | 11 个 | 11 个（未删） | 全文件 | 动画本身保留（有信息量），只是尊重系统偏好 |

### G. 滚动条可见（可发现性）

| 选择器（行号） | Before | After |
| --- | --- | --- |
| `.left-rail` (649–661) | `scrollbar-width: none` + `::-webkit-scrollbar { display: none }` | `thin` + `scrollbar-color: rgba(255,255,255,.18) transparent` + `::-webkit-scrollbar { width: 4px }` + 4px 圆角 thumb |
| `.alarm-card` / `.device-card` (1124–1133) | 同上，全隐藏 | 同上，4px 可见 thumb |
| `.demo-pop` (3368–3379) | 同上，全隐藏 | 同上，4px 可见 thumb |

依据：右栏与左轨是**可滚动但零提示**的区域（改前用户无法得知"下面还有内容"）。滚动条从 0 → 4px 是"可发现性"的最小成本修复。

### H. 垂直对齐（顶栏增高后的连带修正）

`.topbar` 高度 82 → **84px**（第 391 行）后，左右栏原本分别以 88 / 84px 起始，必须重算，否则会出现 4–8px 的错位缝。

| 选择器 | Before | After | 行号 |
| --- | --- | --- | --- |
| `.topbar` height | 82px | **84px** | 391 |
| `.left-rail` top | 88px | **96px** | 641 |
| `.right-rail` top | 88px | **96px** | 1106 |
| `.toast-stack` top | 84px | **96px** | 2376 |
| `.demo-pop` top | 76px | **92px** | 3363 |
| `@media (max-width:1460px)` `.toast-stack` top | 80px | 96px | 3928 |
| `@media (max-width:1100px)` `.right-rail` top / max-height | 82px / `calc(100vh - 166px)` | 96px / `calc(100vh - 180px)` | 3962 |
| 同上 `.alarm-card, .device-card` max-height | `calc(100vh - 166px)` | `calc(100vh - 180px)` | 3963 |
| 同上 `.toast-stack` top | 78px | 96px | 3965 |
| `@media (max-width:880px)` `.right-rail` top | 76px | 96px | 3970 |
| `@media (max-height:840px)` `.left-rail` / `.right-rail` top | 78px / 78px | 84px / 84px | 3989 / 4014 |

依据：96 = 顶栏 84 + 12px 呼吸；所有悬浮层共用同一基线，等于把"顶栏下沿"变成一个真正的布局锚点。

### I. 死 token 清理

`:root` 中原有 28 个自定义属性，其中 **7 个从未被任何 `var()` 引用**，本轮删除：

| 删除的 token | 原值 | 说明 |
| --- | --- | --- |
| `--bg-2` | `#0b0e12` | 与 `--bg` 并用无差异，实际无引用 |
| `--red-soft` | `rgba(255,95,76,.13)` | 告警底色改为就地写 rgba |
| `--warning-soft` | `rgba(255,182,72,.12)` | 同上 |
| `--green-soft` | `rgba(107,228,177,.11)` | 同上 |
| `--line-strong` | `rgba(255,255,255,.15)` | 被 `--line-2` 取代 |
| `--panel` | `rgba(12,15,19,.68)` | 被 `--surface-*` 取代 |
| `--panel-2` | `rgba(17,21,26,.82)` | 同上 |

改后：定义 **27** 个、未引用 **0** 个。依据：死 token 会让人误以为"系统里有这一级"，是样式表不可维护的典型症状。

### J. 密度回归修复（改后首测发现问题 → 修）

字阶整体放大 1–4px 后，出现 3 处真实的布局回归，均已修复并实测。

**J-1 1600×1000：左栏溢出 37px，第 4 张卡被裁**

| 项 | 现象 | 修法 | 终值 |
| --- | --- | --- | --- |
| `.left-rail` | `scrollHeight 883 > clientHeight 846`（溢出 37px，第 4 张卡 `事件驱动链路` 被底边切） | `gap: 10px → 6px`（第 648 行，迭代中曾取 8px） | 6px |
| `.left-rail .glass-card` | 卡片内边距占用过多 | `padding: 14px 15px 13px → 11px 14px 10px`（第 667 行） | 11/14/10 |
| `.floor-row` | 楼层行过高 | `padding: 6px 8px 6px 9px → 5px 8px 5px 9px`；`min-height: 45px → 42px`（第 676 行起） | 5/8/5/9，42px |
| 终测 | — | `clientHeight = scrollHeight = 841` | 4 张卡 + 底注完全可见 |

**J-2 1366×768：顶栏与底栏两处横向重叠**

| 项 | 现象 | 修法（均在 `@media (max-width:1460px)`，第 3916 行起） | 终测 |
| --- | --- | --- | --- |
| 顶栏 | `.topnav` 右缘 **928** > `.clock` 左缘 **914**（重叠 14px） | `.topnav { gap: 0; padding: 3px }`；`.topnav__item { padding: 0 10px → 0 8px; gap: 4px }`；`.clock__date { display: none }`（1300 断点原本就隐藏日期，此处提前到 1460） | topnav 右缘 **907** < clock 左缘 **980** |
| 底栏 | `bottom dock` 右缘 **1039** > `.bottom-stats` 左缘 **967**（重叠 72px） | 隐藏 `.bottom-stats__item--dim` 及其前置分隔线：`.bottom-stats__sep:has(+ .bottom-stats__item--dim) { display: none }` | dock 右缘 **1039** < stats 左缘 **1144**；stats 宽 **377 → 200** |

依据：`1366` 是"能跑但不精致"的临界宽度，改前的间距余量本就很薄；字阶 +1px 之后余量被吃掉，实测出现 14px / 72px 的重叠，必须处理。`--dim` 项本身是低优先级指标，隐藏后信息损失最小。

**J-3 右栏建议文字截断（改前就有）**

| 选择器（行号） | Before | After | 终测 |
| --- | --- | --- | --- |
| `.spotlight__advice` (1328) | `-webkit-line-clamp: 2` | `-webkit-line-clamp: 4` | `clientHeight = scrollHeight = 86`，建议全文可见 |
| `@media (max-height:840px)` 同名规则 (4019) | `-webkit-line-clamp: 1` | `-webkit-line-clamp: 4` | 同上 |
| 右栏底部 | — | — | 1600 → 703 / 1366 → 658 / 1280 → 681，均在安全区内 |

依据：这条"处置建议"是右栏唯一告诉操作员"该做什么"的文本，截成 2 行等于把结论切掉；行高与栏高在放大后仍有余量，故放宽到 4 行。

### K. 文件头注释改为英文规则说明

原头部注释只描述配色（`warm graphite glass, paper ivory, safety amber`），本轮改为 5 条**可执行的规则**（第 1–19 行）：

1. Type floor 11px, numerals use tabular-nums；
2. Three surface levels (`--surface-1/2/3`)；only floating layers (`topnav`、`overlay-backdrop`) keep `backdrop-filter`；
3. Amber = brand / primary CTA / current selection；红橙青绿为状态语义专用；
4. Radius scale：4 / 8 / 12 / 16 / 999；
5. 每个可交互元素都有 `:focus-visible`；动效尊重 `prefers-reduced-motion`。

依据：样式表顶部是唯一的"契约位置"；把审查结论写成 5 条可核对的规则，后续添加样式时可自检，而不是靠记忆。

---

## 4. 统一结果：改后 CSS 的规则集

| 维度 | 唯一刻度 |
| --- | --- |
| 字号 | 11 / 12 / 13 / 14 /（15–44 仅标题与关键数值） |
| 圆角 | 4 / 8 / 12 / 16 / 999（+1/2 仅进度条与细线） |
| 表面 | `--surface-1`（轨道卡）/ `--surface-2`（弹层）/ `--surface-3`（浮动小件） |
| 分割线 | `--line`（0.085）/ `--line-1`（0.07）/ `--line-2`（0.12） |
| 模糊 | 仅 `.topnav` 18px、`.overlay-backdrop` 9px |
| 焦点 | `--focus-color` + 2px `outline` + 2px `offset` |

---

## 5. 验证

### 5.1 方法与口径

- 三档视口：**1600×1000**（控制室主屏）、**1366×768**（笔记本）、**1280×800**（补充）。
- 测量方式：Playwright 对 dev server 实拍页面执行 `page.evaluate`，读取 `getBoundingClientRect()`（横向重叠、栏底位置）与 `scrollHeight / clientHeight`（溢出）。
- 下表数据来自**本轮改造后的验证运行**；本文档撰写时按要求未再次启动 dev server 复测，截图（`docs/style-audit/`）为该轮实拍，可作旁证。
- 静态校验：`postcss` 解析通过（无语法错误）；未跑 `build` / `typecheck`（本改动不涉及 TS）。

### 5.2 实测数据

| 断言 | 1600×1000 | 1366×768 | 1280×800 |
| --- | --- | --- | --- |
| 左栏溢出 | `clientHeight = scrollHeight = 841`（字阶放大后、密度修复前为 883 / 846，溢出 37px） | 不溢出（3 张主卡；`事件驱动链路` 条与底注按既有 `max-height:840px` 规则隐藏） | 不溢出（`ch = sh = 624`） |
| 顶栏重叠 | 无（宽屏不触发 1460 断点） | `topnav r=907` < `clock l=980`（修复前 928 > 914，重叠 14px） | `topnav r=859` < `clock l=969` |
| 底栏重叠 | 无 | `dock r=1039` < `stats l=1144`（修复前 1039 > 967，重叠 72px） | `dock r=941` < `stats l=1058` |
| `.bottom-stats` 宽度 | 377（该档不裁剪） | **200**（修复前为 377） | 200 |
| 建议文本完整 | `ch = sh = 86` | `ch = sh = 86` | `ch = sh = 86` |
| 右栏底部安全线 | 703 | 658 | 681 |

### 5.3 截图对照

| 场景 | Before | After |
| --- | --- | --- |
| 1600 概览 | ![改前 1600 概览](./style-audit/before-1600-overview.png) | ![改后 1600 概览](./style-audit/after-1600-overview.png) |
| 1366 概览 | ![改前 1366 概览](./style-audit/before-1366-overview.png) | ![改后 1366 概览](./style-audit/after-1366-overview.png) |
| 1600 告警中心 | ![改前 1600 告警中心](./style-audit/before-1600-alarm-center.png) | ![改后 1600 告警中心](./style-audit/after-1600-alarm-center.png) |
| 1600 设备面板 | ![改前 1600 设备面板](./style-audit/before-1600-device-panel.png) | ![改后 1600 设备面板](./style-audit/after-1600-device-panel.png) |

逐图观察：

1. **1600 概览**：改前 8.5–10px 的英文小字（`SPACE`、`LIVE EVENTS`、`LIVE STATUS`；`在库托盘 / PALLETS IN STOCK` 属行内单位说明，仍保留）几乎不可辨；改后同一批标签到 11px 可读，`13,7xx` 这一主数值不再是渐变文字、对比更硬。左栏 4 张卡与底部「现场时间 / 数据更新」注脚同时完整可见（实测 `clientHeight = scrollHeight = 841`，无溢出）。视觉上"每块面板都玻璃"的透叠感消失，卡片变成实心石墨面。
2. **1366 概览**：改后顶栏只显示 `13:26:26`（日期在 ≤1460 隐藏），不再与导航挤在一起；右下统计条隐藏了 `WEBGL2 · ACES · GLB PBR` 后缀（宽 377 → 200），与底部 dock 拉开距离。左栏在该高度按既有 `max-height:840px` 规则只保留 3 张主卡（`事件驱动链路` 条与底注隐藏），无裁切。
3. **1600 告警中心**：这是"保留模糊"的对照证据 —— 模态层背后的 3D 场景仍是模糊的（`.overlay-backdrop` 保留 `blur(9px) saturate(80%)`），但模态面板本身已是实心 `--surface-2`，表格文字从 11px 提到 13px、表头 9→11px，三行告警的设备 / 位置 / 触发时间列不再需要凑近看。KPI 磁贴数值与表头层级更清晰。
4. **1600 设备面板**：右栏顶部与左栏对齐到同一条 96px 基线（改前左右栏起点相差 4px：88 vs 84）；`实时遥测` 四个磁贴的标签从 8–9px 提到 11px；上方 toast 从半透明玻璃改为 0.97 实心，压住 3D 背景不再"透字"。

> 数据说明：截图中的数值（在库托盘数、告警条数、FPS/DC/TRI）是各次实拍时刻的实时数据，前后不可直接对比；样式对比请只看字号、层级、颜色与布局。

### 5.4 关于性能（不作提升声明）

两张概览截图右下角的 HUD 读数：改前 1600 为 `11 FPS / DC 2,747 / TRI 8.33M`，改后为 `9–11 FPS / DC 3,322 / TRI 13.87M`；1366 下改前 `17 FPS / DC 3,919 / TRI 13.81M`、改后 `13 FPS / DC 3,342 / TRI 13.87M`。**这组数字不能作为性能结论**：它们是单帧 HUD 快照，绘制调用数与三角面数在两次实拍间本身就在变化，且 FPS 的主因是 3D 场景渲染（DC ≈ 2–4k）。本轮删除 20 处全屏 `backdrop-filter` 只是去掉了叠加成本，**未做改前/改后的受控 FPS 基准测试**。

---

## 6. 未做 / 遗留

| # | 遗留项 | 现状 | 建议 |
| --- | --- | --- | --- |
| 1 | 全局间距刻度未 token 化 | 只针对"引发溢出的左栏局部"（`gap`、卡片 padding、`.floor-row`）做了收敛；`--space-*` 一类 token 未建立，其余 padding/margin 仍是字面量 | 建立 4/8/12/16/24 刻度并逐条替换（改动面大，需单独一轮） |
| 2 | `.fleet-en` 英文后缀仍在 | `STACKERS / FLEET / PALLETIZING / CONVEYORS` 只抬到 11px，未隐藏（与已隐藏的 `.eyebrow i` / `.brand__en` 不一致） | 与产品确认这些英文是否承载语义；若要删，同 `.eyebrow i` 一样用 CSS 隐藏 |
| 3 | 强调色只做了局部（渐变文字 + 类型徽标 / 编队图标降饱和） | `.fleet-icon--*` 已与徽标统一降饱和（四组）；琥珀仍兼任品牌 / 数值 / 选中三职，`.ops-ring`、`.fleet-bar` 等仍未收敛 | 全站重排强调色优先级：琥珀只保留品牌与主 CTA，数值改用 `--ink`，选中态用描边而非填充 |
| 4 | 3D 场景与 `.tsx` 未改 | 场景材质、光照、标签渲染全部原样 | 3D 侧的色彩/雾化若与 UI 不一致，需在场景层单独调 |
| 5 | 未跑 build / typecheck / 单测 | 只跑了 dev server + postcss 解析 + Playwright 实测 | 合并前补 `npm run build`（纯 CSS 改动风险低，但应留一次正式构建记录） |
| 6 | FPS 未做改前后受控对比 | 见 §5.4 | 用固定的相机位与关闭动画的静态帧做基准，才能归因 |
| 7 | `--ink-4` 与 `--ink-3` 同值 | 文本层级实际只剩 3 级（有意为之） | 若设计需要第 4 级，取 ≥4.5:1 且明显低于 ink-3 的新值，不要回退旧色 |

---

## 7. 回滚与后续

**回滚**（本轮未 commit，一行即可整文件还原）：

```bash
cd D:\Work\Program\01_git_project\scada3d_new
git checkout -- src/styles/global.css
```

说明：改动 100% 集中在 `src/styles/global.css`，无 JS/配置/资源联动；回滚不影响运行。`docs/style-audit/` 与本文档为未跟踪文件，回滚 CSS 后仍保留（如需一并清理：`rm -rf docs/style-audit docs/STYLE-AUDIT.md`）。

**建议的后续顺序**

1. 间距 token 化（`--space-1..5`）并替换字面量 —— 收益最大、与视觉风险最低；
2. 强调色重排（琥珀收敛 + 数值改用 `--ink`）—— 需产品/设计共同确认语义；
3. `.fleet-en` 与残留英文装饰行统一处理；
4. 3D 场景侧配色对齐 UI 的 `--surface-*` / `--ink-*`；
5. 建立视觉回归基线：把 `docs/style-audit/` 的 4 组截图接入 CI 截图 diff，避免下一次改动再出现 J-1/J-2 这类"字阶一动、布局就崩"的回归。

---

## 8. 附：关键选择器 before → after 速查表

| 选择器（行号） | Before | After |
| --- | --- | --- |
| `:root --ink-4` (20) | `#5e5b55`（2.86:1） | `#8a867e`（5.33:1） |
| `body` (58) | `font-size: 13px` | `font-size: 14px` |
| `.glass-card` (161) | `blur(22px) saturate(125%)` + 0.72/0.62 渐变 + 3 层阴影 | `var(--surface-1)` + 2 层阴影，无模糊 |
| `.glass-pill` (170) | `blur(22px)` + `rgba(12,15,19,.72)` | `var(--surface-3)`，无模糊 |
| `.eyebrow i` (187) | mono 9px, 0.16em | `display: none` |
| `.brand__en` (468) | mono 8.5px, `--ink-4` | `display: none` |
| `.topbar` (391) | `height: 82px` | `height: 84px` |
| `.topnav` (486) | `blur(18px)` | `blur(18px)`（保留） |
| `.left-rail` (641/648/650) | `top: 88px; gap: 10px; scrollbar: none` | `top: 96px; gap: 6px; thin + 4px thumb` |
| `.left-rail .glass-card` (667) | `padding: 14px 15px 13px` | `padding: 11px 14px 10px` |
| `.floor-row` (676) | `padding: 6px 8px 6px 9px; min-height: 45px` | `padding: 5px 8px 5px 9px; min-height: 42px` |
| `.ops-big__num` (799) | 渐变文字（4 行 clip）+ `line-height: .96` | `color: var(--ink)` + `line-height: 1.05` |
| `.link-strip` (1003) | `blur(18px)` + `bg .62` | `var(--surface-3)`，无模糊 |
| `.fleet-en` (950) | `font-size: 7.5px` | `font-size: 11px` |
| `.fleet-icon--*` (926–929) | `#9bb8ff / #ffc27b / #ffd56b / #8ddbef` | `#97a9d9 / #d8a878 / #d9bc7d / #7fb0c2`（与 `.type-badge--*` 同色） |
| `.right-rail` (1106) | `top: 88px` | `top: 96px` |
| `.spotlight__advice` (1328) | `clamp 2` / 10.5px | `clamp 4` / 11px |
| `.focus-chip` (2107) | `blur(16px)` + `bg .76` | `bg .94`，无模糊 |
| `.alarm-pin__card` (2252) | `blur(12px)` + `bg .88` | `bg .96`，无模糊 |
| `.hover-tip` (2310) | `blur(18px)` + `bg .9` | `bg .97`，无模糊 |
| `.toast-stack` (2376) | `top: 84px` | `top: 96px` |
| `.toast` (2388) | `blur(20px)` + `bg .92` | `bg .97`，无模糊 |
| `.overlay-backdrop` (2476) | `blur(9px) saturate(80%)` | 保留 |
| `.glass-panel` (2480) | `radius 20; blur(28px); bg 渐变; shadow 0 40 100` | `radius 16; var(--surface-2); shadow 0 32 80` |
| `.data-table thead th` (2730) | `bg rgba(17,21,26,.97)` + `blur(10px)` + 9px | `bg #11151a` + 11px |
| `.data-table td` (2743) | `font-size: 11px` | `font-size: 13px` |
| `.demo-pop` (3363/3378) | `top: 76px`; `blur(28px)`; `scrollbar: none` | `top: 92px`; 无模糊; `thin + 4px thumb` |
| `.boot-error-backdrop` (3833) | `bg .82` + `blur(12px)` | `bg .92`，无模糊 |
| 全局焦点 (4030) | — | `:where(button,a,input,select,textarea,[tabindex]):focus-visible` |
| 减弱动效 (4036) | — | `@media (prefers-reduced-motion: reduce)` |
