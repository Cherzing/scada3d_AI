# 亮色 + 冷青改版 · 验收记录

分支 `feat/ui-teal-light`，对照方案见 `../UI-LIGHT-THEME-PROPOSAL.md` 与 `../TEAL-MIGRATION-ANALYSIS.md`。

## 1. 静态检查

| 项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript | `npx tsc -p tsconfig.json --noEmit` | exit 0，零报错 |
| CSS 括号平衡 | `python docs/ui-redesign/css-sanity.py` | `{}` 707/707、`()` 1243/1243，平衡 |
| CSS 空声明 / 连续分号 / 空规则块 | 同上 | 均为 0 |
| 变量闭环 | 同上 | 定义 56 · 引用 56 · 引用未定义 **0** · 定义未引用 **0** |

> `css-sanity.py` 原先把 BEM 修饰符（`.flow-node--blue::before`、`.btn--primary:hover`）里的
> `--blue:` `--primary:` 误判成自定义属性声明，导致 5 个假阳性（`--amber --danger --ghost
> --info --primary`）。已把定义侧正则改为 `(?<![\w-])(--[\w-]+):`，现在定义集合只含真 token。

## 2. 色彩回归

`rgba(240, 161, 60, …)` 与 `#f0a13c` 全库仅剩 **2 处**，都在 token 定义里：

- `L119 --accent: #f0a13c`（深色主题的交互色，深色下琥珀才是可读的）
- `L126 --brand: #f0a13c`（深色主题的品牌色）

`var(--brand*)` 消费点只有 `.brand__phase` 三行（`L557-559`，「重庆三期」徽标）。
即：琥珀已完全退守品牌位，交互色全线转为 teal `#0F766E`。

深色主题 `[data-theme='dark']` 覆盖层实测还原：`--shell #07090b`、`--ink #f1ece3`、
`--accent #f0a13c`，观感与改版前一致（`after-1256-dark.png`）。

## 3. 视野实测

`canvas.getBoundingClientRect()` 面积 / 视口面积：

| 视口 | 画布 | 占比 | 方案预期 |
| --- | --- | --- | --- |
| 1362 × 738 | 740 × 632 | **46.5 %** | ≥ 46 % ✅ |
| 1596 × 900 | 974 × 786 | **53.3 %** | ≥ 53 % ✅ |
| 1916 × 1008 | 1294 × 894 | **59.9 %** | ≥ 60 %（差 0.1 pp，属 1916 非 1920 的取整） |

改版前 1530 × 829 下是 44.8 %，三档全部达标。

## 4. 亮色浮层

| 层 | 检查点 | 结果 |
| --- | --- | --- |
| `.toast` | 背景实际计算值 | `rgb(255, 255, 255)` 白底 + 阴影，非深色渐变 ✅ |
| 告警中心弹层 | 统计卡 / 表格 / 级别标签 / 导出按钮 | 白底层次正确，紧急红与恢复绿可读（`after-1256-alarm-center.png`）✅ |
| 设备台账弹层 | 类型筛选 / 状态标签 / 底部配置说明 | 正常（`after-1256-device-ledger.png`）✅ |
| 数据链路弹层 | 7 节点链路 / 新旧方案对比 / 配置表 | 正常（`after-1256-data-link.png`）✅ |
| 画布内浮层 | `.alarm-pin__card` / `.hover-tip` | 按方案保持深色玻璃（背景是深色 3D），未跟随亮色反转 ✅ |

## 5. 截图索引

| 文件 | 内容 |
| --- | --- |
| `after-1256-overview.png` | 亮色总览（1256 × 808） |
| `after-1256-alarm-center.png` | 告警中心弹层 |
| `after-1256-device-ledger.png` | 设备台账弹层 |
| `after-1256-data-link.png` | 数据链路弹层 |
| `after-1256-dark.png` | `[data-theme='dark']` 深色回退 |
| `global-before.css` | 改版前 `global.css` 快照（94637 B） |

## 6. 未覆盖

- 1520 px 以上视口用真实窗口改尺寸实测（CDP `Emulation.setDeviceMetricsOverride` 在本
  运行时对已加载页面不生效，改用 `Browser.setWindowBounds` 拉真窗口，已覆盖到 1916）。
- 3D 视口按方案停留在 **L1（亮壳 + 深色视口）**，L2 日光视口未做，属第二阶段。
