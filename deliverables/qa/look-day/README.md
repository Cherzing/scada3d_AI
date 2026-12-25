# 观感预设第一批（day 亮色日光 + `?look=dusk` 回滚）· 验收截图

时间：2026-12-25。生产构建 `http://127.0.0.1:8787`，ego 浏览器（1176×788 视口），隐藏 UI 的图由 `window.__twinDebug.setUiVisible(false)` 得到。

## 改了什么（第一批：背景层）

- `src/three/WarehouseScene.ts`：新增 `LOOK` 预设表（`day` / `dusk`），按 `?look=` 选择，默认 `day`。
  - `day`：清屏色 / 雾色 / 纯色背景三处统一为 `#F7F9FC`；雾密度 0.0007；曝光 1.28；环境强度 0.95；主光转中性白 `#FFF6E6`、半球光 `#EAF2FF/#C9C2B4`；阴影 radius 1.4；三盏工位聚光降到 700/600/420。
  - `dusk`：所有数值逐项保持改动前原值（`#080a0d`、0.00155、1.24、0.7、主光 3.35、radius 2.2、聚光 1150/950/680），仍用程序化黄昏天空贴图。
  - `day` 不再生成 1024×512 天空贴图（`skyTexture` 可为 `null`，`dispose` 用 `?.`）。
  - `?post=on` 的 bloom 参数也进预设：`day` 阈值抬到 **1.05**（原 0.92 低于 `#F7F9FC` 线性亮度 ≈0.945，会让整块背景成为泛光源、整屏发白），强度 0.18、半径 0.4。
  - `__twinDebug.getLook()`：新增，返回当前预设 id / void / fog / exposure / background / environmentIntensity / skyTexture，供验收脚本用。
- `src/styles/global.css`：`.scene-stage` 兜底底色 `#0b0f13` → `var(--surface-2)`（= `#F7F9FC`）。
- `README.md`：可选渲染参数一行补上 `?look=day|dusk`。

## 验收结果

| 项 | 结果 | 证据 |
| --- | --- | --- |
| `day` 默认生效 | `getLook()` 返回 `id:day`、void/fog/background 均为 `#f7f9fc`、skyTexture:false | 运行态实测 |
| 总览机位场景分离 | 画布内 78.1% 为虚空底色；场景亮度 p5/25/50/75/95 = 0.109/0.197/0.333/0.458/0.774，仅 1.9% 场景像素亮度 >0.88（融底） | `02-day-overview-noui.png` 像素统计 |
| 俯视机位（最易暴露地坪消失） | 99.4% 场景像素亮度 ≤0.88；西翼深色地坪/东侧浅色地坪与底色均可辨 | `03-day-top-noui.png` |
| AGV 1F 机位 | 场景占画布 81.1%，地坪区亮度中位 0.440（对底色 0.946，CR 2.03） | `04-day-agv-noui.png` |
| `?look=dusk` 回归 | 与改动前基线逐像素对比：**99.59% 像素完全一致**；其余 0.33%（>2/255）为 AGV/堆垛机位移、告警光柱与四角圆角抗锯齿 | `07-dusk-overview-regression.png` vs `09-before-overview.png` |
| `?quality=low` + day | 正常 | `06-day-quality-low.png` |
| `?post=on` + day | bloom 阈值修复后不再整屏发白；OutputPass 的 ACES 会把纯色底压到约 `#E7E8E8`（post 为调试开关，正常路径不走这条） | `05-day-post-on.png` |
| `?look=dusk&post=on` | 正常（深色底 + 天空贴图，参数与改动前一致） | 运行态截图核对 |
| 类型检查 | `tsc -p tsconfig.json --noEmit` 通过 | 命令行 |

> 说明：`server/*` 的 typecheck 失败（`server/sources/visu-source.ts`、`server/config.ts` 等，13:22 有他人改动）与本次 3D 改动无关；前端 `vite build` 单独执行成功，产物 `index-uVsDNmZ7.js` 已由 8787 服务提供并用于以上验证。
>
> 本批**未**动材质层（`emissive*`/`beacon*`/`fence`/标线/漆字）与叠加层（告警环/选中环仍为 `AdditiveBlending`）——属第 2、3 批。

## 截图清单

| 文件 | 说明 |
| --- | --- |
| `01-day-overview.png` | day 总览 · 带完整 UI（左右栏展开） |
| `02-day-overview-noui.png` | day 总览 · 隐藏 UI |
| `03-day-top-noui.png` | day 俯视 · 隐藏 UI |
| `04-day-agv-noui.png` | day 1F 接驳机位 · 隐藏 UI |
| `05-day-post-on.png` | `?post=on` + day（bloom 阈值修复后） |
| `06-day-quality-low.png` | `?quality=low` + day |
| `07-dusk-overview-regression.png` | `?look=dusk` 总览（回归对照） |
| `08-dusk-asrs-regression.png` | `?look=dusk` asrs 机位（回归对照） |
| `09-before-overview.png` | 改动前总览基线 |
| `10-before-top.png` | 改动前俯视基线 |
| `11-before-agv.png` | 改动前 1F 接驳基线 |
