# 视觉、交互与数据链路 QA

> 定稿日期：2026-12-22 · 渲染分辨率 2400×1500（1600×1000 CSS × DPR 1.5）· 浏览器 Edge headless / Intel Iris Xe。
> 本文是自审 + 独立“挑剔专家”子代理评审 + 修复回归的记录；不是“全部通过”的公关稿，未验证项在 §6。

## 1. 参考与设计基线

- 现场依据：`重庆恒安编号图纸.dwg` 派生布局（12 巷道 / 48 排货架（4 排/巷道） / 3 层 / 146 AGV / 12 堆垛机 / 8 机械臂 / 740 输送段），详见 [`SITE_RECONSTRUCTION.md`](SITE_RECONSTRUCTION.md)。
- 视觉参考：工业高架库的冷灰混凝土 + 蓝色货架 + 暖色安全黄；真实纸厂成品纸箱/牛皮纸卷/拉伸膜的高频重复与暖白高光；黄昏厂房的高窗天光与高天棚灯。
- 设计取舍：选择一个可读的“剖切沙盘”——西侧高架库不封屋顶、不建南墙，东侧后道车间有完整屋面/天窗/桁架；三层用 `ALL/1F/2F/3F` 分层开关，避免夹层互相遮挡。设备外观为原创通用工业设计，不是现场某一品牌型号的精确复刻（无现场视频/照片）。
- 资产基线：`blender/` 内 10 件全程序化 GLB（PBR、2048² atlas、节点动画）；13 张 Cycles 资产渲染与 contact sheet 在 `deliverables/asset-previews/`。

## 2. 迭代过程（主要版本）

| 版本 | 改动 | 结果 |
| --- | --- | --- |
| 初版 | 程序化 box 体块 + 基础 UI + 三段式机位 | 能跑通告警链路，但模型像玩具，堆垛机聚焦被纸箱挡死 |
| v5–v7 | 接入 GLB、重做光照/材质/天空、货架/输送线实例化、DOM 告警针、告警中心/设备台账/数据链路 | UI 体系成形；总览仍像“货架墙”，2F 空、AGV 排队，聚焦相机未修好 |
| 12:18 初稿渲染 | 17 张 2400×1500 初稿 + 资产 contact sheet | 作为专家评审输入（评审截图为该版） |
| 12:50–13:48 返工 | 聚焦相机跟随、货架装填打散、AGV 停放偏移、2F 工位、3F 围栏修正、marker 避让、toast 收纳、总览新机位、WS 重连修复、链路文案校准、安全默认收紧、contact sheet 标题修复 | 定稿（本文） |

## 3. 独立专家评审（初始稿）

全新的“工业 3D 视觉总监 + SCADA 产品专家”子代理，独立通读 17 张渲染、4 份配置、3 份主文档与关键源码，并用 Edge + Playwright 做了 3 轮实测（加载、演练、定位、确认/复位、楼层切换、拖拽缩放、弹层、强制断 WS、1366×768）。

**初始评分（10 分制，综合 7.0）**：视觉真实感 6.5 / 场景精度 7.0 / 模型材质 7.5 / UI/UX 7.0 / 告警与链路 6.5 / 配置可运维 7.5 / 创新惊艳 7.0。

**最重的批评（已逐项修复/处理）**：

1. **WS 重连后 UI 永久卡在“重连中”**：`hello`/replay 分支未置 `live`，只有首屏 bootstrap 兜底。✅ 已在 `realtime.ts` 中于 `hello` 到达即置 live；新增 E2E 强制 `debugDrop()` → 重连 → 触发新事件，**20/20 通过**（`deliverables/qa/e2e/17-after-reconnect.png`）。
2. **真实 S7 模式“人工复位”语义危险**：服务端 clear 不会回写 PLC，原告警位若仍为 1 不会自动重放，直到网关重启/新边沿。✅ 前端按模式显示：演练模式为「复位」，真实模式改为「本地关闭」并提示“现场未复位”；README/API/配置指南明确“远程 PLC 复位未实现”。（后端写 PLC 不在本项目范围，未冒充实现。）
3. **链路文案夸大/自相矛盾**：UI 曾写“0 丢失 / 边缘→孪生 1ms / 零轮询 / clear 800ms 去抖”。✅ 改为“Outbox 持久化 · at-least-once”；KPI 在演练模式标“演练链路延迟/演练吞吐”；明确“S7 仍是 120ms 轮询，极短脉冲依赖 PLC 锁存”“clear 到即广播，800ms 是复燃合并窗”“前端零轮询”。
4. **默认部署安全**：`host: 0.0.0.0`、明文 token、demo 免鉴权。✅ 默认改为 `host: 127.0.0.1`、轮换演示 `edgeToken`、README 增加上线红线（局域网需显式改 host、反代 TLS/IP 白名单、`ADMIN_TOKEN`、关 demo、operator 归因未实现）。
5. **交付物硬伤**：contact sheet 标题叠印；02 左缘 marker 被裁；toast 叠 3 条压住 center/pin；1366×768 左栏裁切。✅ contact sheet 已重排；marker 增加视口/侧栏安全边距（宁可不显示也不裁切）；toast 单列收右上并最多 2 条；小高度屏压缩左栏并隐藏冗余链路条（顶部导航仍可进）。
6. **3F 机械臂安全围栏悬空/y=0**：围栏代码漏加楼层 `+12m`，实际落在 1F 地面，臂区只有地面黄线。✅ 已修正 y 偏移，并单独重复网片贴图（避免大菱形），05b/03 中可见实体围栏/光栅。
7. **01 总览是“蓝白货架墙”、2F 空、AGV 小火车**：✅ 新总览机位（O6：`[-38,26,84] → [14,8.2,30] fov 44`）能看见巷道端头、货架编号、堆垛机、AGV/拣选工位；托盘货型按现场收敛为**单一恒安抽纸成品箱托盘**（蓝/金印刷带三层码放，逐实例亮度/冷暖微扰），不再混码牛皮箱/纸卷；AGV 停放加确定性小偏移/偏角；2F 新增 4 组 HMI 拣选工位（屏/键盘/周转箱/警戒垫）。
8. **05b 机械臂过曝/被围栏挡住**：✅ 降低臂区 spotlight 1600→1150；机位抬到围栏以上、屋面桁架以下；主角不再过曝，围栏形成前景而不糊脸。

**未采纳/未实现（如实说明）**：

- 没有现场视频/照片，设备外形仍是原创通用工业设计；不是对现场某台设备的精确复刻。
- 没有月台/货车/叉车/真人作业员；2F 工位是 HMI+周转箱的轻量叙事，不是完整拣选线仿真。
- 没有接入真实 S7/AGV/MQTT/Redis/WMS；KPI 是演示估算。
- 没有做登录/RBAC；operator 仍是前端默认显示名，审计不可归因到自然人。
- 没有实现远程 PLC 复位/控制下发。

## 4. 连续帧与运动检查

定格在 3F 码垛视角，UI 隐藏，每 0.85s 采样一帧（`deliverables/renders/frames/robot-{0,1,2}.png`，2400×1500）：

| 相邻帧 | 平均绝对像素差（0–255） | 变化像素占比（阈值 >12） | 99 分位差 |
| --- | --- | --- | --- |
| robot-0 → 1 | **1.98** | **3.11%** | 81 |
| robot-1 → 2 | **1.95** | **3.07%** | 80 |

- 变化集中在机械臂/AGV/输送线纸箱等运动区，没有整帧闪烁、相机跳变、全屏亮度跳变。机械臂五个采样相位连续，周期 6.4s（`manifest.models.robot_arm.suggestedCycle`）稳定。
- 另以多轮人工连续观察（含堆垛机、AGV、缠膜机）确认：没有发现模型突然消失/重生、材质闪黑、标记漂移到错误设备。
- 未做长时间（>10min）逐帧统计与视频编码；极端低帧率下相机飞行时间已被改为真实时间（不随 dt clamp 拉长），但未在 4K 大屏长时间压测。

## 5. 交互回归

最终 `npm run test:e2e`（Playwright + Edge，1600×1000，production 8787）：

```
20/20 passed; console errors: 0
WS live after scene ready · demo scenario listed · UL03 alarm raised via pipeline
device panel opened on locate · camera intent focused device UL03
alarm markers rendered pins>=0 · device panel telemetry · ack updates status
manual clear sets cleared · floor filter 2F · preset inbound sets 3F
orbit changed camera · alarm center visible · select from registry opens panel
link panel visible · duplicate dropped counter increased · link paused
link resumed · WS reconnect restores live status · WS reconnect continues event flow
```

覆盖：告警注入→管道→3D pin→定位→设备面板→确认→复位→楼层切换→机位→拖拽旋转→告警中心→台账搜索→数据链路→重复投递去重→暂停/恢复→强制断 WS 续传。截图在 `deliverables/qa/e2e/`；1366×768 验证图在 `deliverables/qa/1366x768.png`。

## 6. 仍然薄弱 / 未检查 / 需现场条件

1. **真实 S7 从未接机**：`plcs.yaml` 全部是演示 IP/DB；节点地址、告警字位宽、心跳位、锁存语义、120ms 轮询压力、短脉冲丢失边界均未现场验证。接机前请用 `--dry-run`、`--simulate`、再小范围灰度。
2. **真实 AGV/Lothar 未接**：`hengan_cq_wcs_backend` 是既有 RuoYi WCS（含 Lothar 接口配置），AGV 虚拟遥测已删除（模拟器不再生成 agvs，模型静停在 DWG 车位）；WCS/Lothar 与 3D 的映射、任务/库存/KPI 接入未实现，属后续集成点。
3. **MQTT/Redis Streams 未连真实 broker**：有适配器与单测，无现场集成。
4. **WMS/库存 KPI 未接**：在库托盘、今日入/出库、吞吐、MTTR 为演示估算。
5. **性能（本轮修正了上一版的虚高验收）**：上一版 HUD 用被 `Math.min(0.06, dt)` 钳位后的 dt 计算 FPS，永远显示 ≥16.7 FPS；独立 rAF 实测只有 **8–10 FPS**（Intel Iris Xe / Edge headless / 1600×1000 / DPR1，DC≈2.7k、TRI≈8.3M）。本轮已改为真实墙钟 dt，并做了货架托盘阴影裁剪、AGV 远景 LOD、props 静态合批（DC 3.7k→2.7k）、`quality=low` 关阴影/DPR0.8；**DWG 尺寸修正把货位从 21,600 增加到 42,336 后，总览又降到 5–7 FPS（DC≈3.3k、TRI≈13.9M）**；仍未达到 24 FPS，不能吹。未测 4K/多屏/低配工控机/Chrome/Firefox/Safari；`?quality=low` / `?post=on` 需按目标机验收。3D 场景对高分屏做了 DPR 上限但未逐机型调优。
6. **设备外观**：无现场视频/照片；堆垛机/机械臂/AGV/缠膜机/夹具/纸箱 SKU 均为原创通用设计；如要“像现场那台”，请提供视频/照片后按 `blender/build_assets.py` 重建。
7. **2F 配景仍偏程序化**：4 组 HMI 工位只是氛围，不是完整拣选工位/料箱输送/人员动作仿真；月台、货车、叉车、人员均无。
8. **构图/细节**：05b 上方仍有屋面桁架斜撑入画（有工业现场感但非最干净的构图）；01 前景右下有少量空地；UI 在 1366×768 已保证主内容不裁，但左侧链路条为空间让位被隐藏，需从顶部导航进入。
9. **真实模式复位语义**：前端已改“本地关闭”并提示；后端仍只改本地状态，未回写 PLC。生产需另行设计写 PLC 白名单/安全联锁。
10. **安全/鉴权**：无登录、无 RBAC、无审计操作人归属；默认只本机监听、demo 模式；生产前必须按 README 安全清单收口。
11. **动画细节**：货叉为整体平移近似、拖链静态、夹爪不开合、AGV 轮不滚动；真实感足够大屏展示，但经不起贴脸逐帧检查。
12. **长稳/压测**：未做 24h 连续运行、500+ events/s、200 WS 扇出、断网 4000 条缓冲越界回放等压力测试（协议路径有单测）。

## 7. 最终成图清单

`deliverables/renders/`（均 2400×1500）：

| 文件 | 内容 |
| --- | --- |
| `00-loading.png` | 启动页 |
| `01-overview.png` | 全楼总览（带 UI、3 条活跃告警、UL06 告警针） |
| `02-picking-2f.png` | 2F 拣选/缠膜层（2F 输送机过载告警 spotlight） |
| `03-robotic-palletizing.png` | 3F 码垛车间（机械臂围栏/光栅、PL34/12112 告警针） |
| `04-agv-outbound.png` | 1F 出库接驳（AGV、输送线、控制柜、提升机告警） |
| `05-stacker-focus.png` | 堆垛机告警定位（巷道纵深 + 设备面板 + 告警处置） |
| `05b-arm-focus.png` | 机械臂设备面板（码垛循环 90%、节拍、底座标高） |
| `06-alarm-center.png` | 告警中心全量列表/筛选/处置 |
| `07-link-pipeline.png` | 数据链路七段图、新旧方案对比、KPI/时钟 |
| `08-device-registry.png` | 设备台账/筛选/搜索（旧版 54 台；完整立库版已对齐为 34 台） |
| `09-demo-console.png` | 演练控制台（7 场景、突发、重复、乱序、暂停/恢复） |
| `beauty-*.png` | 无 UI 干净版（overview/picking/robots/AGV/stacker/arm） |
| `frames/robot-*.png` | 连续帧检查样本 |

干净无 UI 版用于汇报/大屏轮播；带 UI 版用于展示产品形态。`deliverables/asset-previews/` 另有 13 张 1600×1000 Cycles 资产渲染 + 修复标题后的 contact sheet。

## 8. 结论

初始专家评分为 **7.0/10**；本轮已修复全部 P0（重连、复位语义、链路文案、安全默认、交付物硬伤）以及多数高收益 P1（总览构图/装填、3F 围栏、2F 工位、遮挡裁切、1366 版式、AGV 队列）。剩余分数差距主要来自**没有现场设备资料/真实 PLC/WMS 数据**与**核显性能上限**，不是靠继续调 UI 能补的；见 §6。建议下一步优先级：现场视频/照片 → 真实点表联调 → WCS/WMS 数据接入 → 目标机性能与字号验收。
