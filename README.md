# 恒安纸业 · 重庆三期 | 纸品智能立体库数字孪生

> **HENGAN PAPERFLOW TWIN** · 3D-SCADA / 事件驱动告警 / 配置化接入
>
> 依据现场 CAD《重庆恒安编号图纸.dwg》与现场设备清单重新构建的三维数字孪生与实时告警平台：12 条巷道、48 排货架（每巷道 4 排背靠背成组）、**42,336 个货位**（DWG 货架块：117.6 m × 21.4 m、98 列 × 9 层、单排单深 1.2 m，两排背靠背形成深位组）、三层作业面、DWG ABB-Q1 机械臂 7 台 / DWG HT1、HT2 2 台三层贯通提升机（纯静态，不接电控遥测），场景内 12 台堆垛机、93 台 AGV（DWG 102 个唯一车位，按现场台账落位 93 台）、114 段库端输送；堆垛机告警字典已按现场 Excel 落地（单工位 1–128 / 双工位 1001–1128，共 256 条），AGV/充电桩告警 312 条也已按现场 Excel 落地；机械手、传统码垛机、提升机、缠膜机的 155 条工程告警字典（含处置建议）已补齐，从 S7 边缘采集、事件流、幂等状态机到 WebSocket 推送与 3D 渲染全链路可运行。

![全景总览](deliverables/renders/01-overview.png)

---

## 1. 快速开始

环境：Node.js ≥ 22.5（已在 Node 24.21 / Windows 11 / Edge 实测）、npm；WebGL2 浏览器（建议新版 Edge/Chrome，≥ 99；3D 贴图绘制用到 `CanvasRenderingContext2D.roundRect`）。

```powershell
cd scada3d_new
npm ci                # 服务器有外网/内网 npm 源时；离线部署见下方说明（可拷 node_modules 后跳过）
npm run build         # 类型检查 → 前端 vite build → 服务端 esbuild bundle
npm start             # http://127.0.0.1:8787
```

打开 **<http://127.0.0.1:8787/>**。

- **仓库当前 `config/` 是现场部署配置**：`config/pipeline.yaml` 为 `source.mode: http`、`server.host: 0.0.0.0`、`alarm.autoSimulate: false`，`edgeToken` 已轮换为 32 位随机值；`config/site.yaml` 为 `demo: false`（`/api/demo/*` 演练接口关闭）；`config/visu.yaml` 指向现场 WCS `http://172.16.13.253:8080`。只执行 `npm start` 时页面等待边缘网关推送，堆垛机保持静态，需要另开终端启动 `npm run gateway:blocks`（网关主机须能访问堆垛机/输送机 PLC 的 TCP 102，详见 [`docs/STACKER_DATA_ACCESS.md`](docs/STACKER_DATA_ACCESS.md)）。
- **演示 / 验收模式**：把 `config/pipeline.yaml` 的 `source.mode` 改回 `simulator`、`alarm.autoSimulate: true`，`config/site.yaml` 的 `demo: true` 后重启后端；无需 PLC / Redis / MQTT，启动约 4 秒后开始出现演练告警。`config/visu.yaml` 的 `enabled: true` 时即使 simulator 模式也会尝试连接 WCS（不可达只记告警、不阻塞启动），不需要 WCS 数据时设为 `enabled: false`。
- 开发模式：`npm run dev` 会同时启动 `server`（8787，tsx watch）与 Vite（5173，代理 `/api` 与 `/ws`）。生产展示建议使用 `npm run build && npm start`，不依赖 Vite。
- 数据落在 `data/runtime/paperflow.sqlite`（WAL），网关 outbox 在 `data/runtime/gateway-blocks-outbox.sqlite`。**仅开发/演示环境**可停止后端后删除 `data/runtime/` 重置；生产环境不要删除该目录（会丢告警历史、网关 `edgeSeq` 与告警去重基线），需要重置演示状态请使用「演练 → 全部复位」。
- **服务器离线部署**：服务器不能访问 npm 源时不要执行 `npm ci`（它会先删除已有 `node_modules`）。把开发机上已装好的 `node_modules/`、`dist/`、`server/dist/`、`config/`、`package.json`、`package-lock.json`、`src/data/site-layout.json`、`shared/`、`gateway/` 拷过去（或整目录拷贝时排除 `.tmp/`、`.git/`、`deliverables/`、`blender/`、`docs/`、`public/`），服务器只需安装 Node.js 24 离线安装包；后续发布只增量同步 `dist/` 与 `server/dist/`（可用 `robocopy /MIR`），不必再全量拷贝。
- 可选渲染参数：`?look=day|dusk`（观感预设，默认 `day` 亮色日光；`?look=dusk` 一键回退到原黄昏观感）、`?quality=low`（降低阴影分辨率与 DPR）、`?post=on`（开启 GTAO + Bloom 后期，默认关闭以获得更干净、明亮的写实观感）、`?adaptive=off`（关闭低帧率时的自适应分辨率，默认开启、最低 0.8×）。

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 类型检查 + 构建 `dist/` + 打包 `server/dist/index.js` |
| `npm start` | 生产启动：REST + WebSocket + SSE + 静态站点，同一端口 8787 |
| `npm run dev` | 开发模式（server + vite） |
| `npm run typecheck` | 前端 + 服务端/网关/测试全量 TS 类型检查 |
| `npm run test:server` | 服务端 / 状态机 / API / WS / 网关 / WCS 库位共 **88 条**用例。注意：测试读取仓库 `config/`，当前生产配置下直接运行是 **70 通过 / 18 失败**（失败项均为断言开发默认值 simulator、demo=true、旧 edgeToken、WCS `127.0.0.1:8080`，或调用已关闭的 `/api/demo/*`）；要全绿需先切回演示配置（见上）或改用隔离测试配置 |
| `npm run test:e2e` | Playwright + Edge 浏览器端到端（20 项断言，含断线续传，自动截图到 `deliverables/qa/e2e/`） |
| `npm run shots` | 重新生成 `deliverables/renders/` 的 2400×1500 成图（约 4 分钟） |
| `npm run gateway -- --dry-run` | 校验旧逐点位演示网关的 `plcs.yaml` 与 `devices.yaml`（当前 8 PLC / 120 点位，地址为占位） |
| `npm run gateway -- --simulate --duration 12` | 不连 PLC，验证边缘事件化 → outbox → HTTP 全链路 |
| `npm run gateway:blocks -- --dry-run` | **S7 整块采集**：校验 `config/io.yaml`（15 PLC / 48 设备：12 堆垛机 DB1000 + 36 输送机 DB7000） |
| `npm run gateway:blocks -- --observe --duration 60` | 整块采集只读探针：连接 PLC、打印解码后的原始字段（不发告警/不推状态） |
| `npm run gateway:blocks` | 整块采集正式运行：状态推 `/api/ingest/state`，告警走 outbox → `/api/ingest/events`（见 [`docs/S7_BLOCK_COLLECTION.md`](docs/S7_BLOCK_COLLECTION.md)） |
| `npx tsx scripts/smoke.ts` | 全链路冒烟（自起临时端口与临时数据库） |
| `npm run test:wcs` | WCS RabbitMQ 桥接的字段映射单元测试（5 项） |
| `npm run wcs:bridge -- --self-test` | 仅验证 WCS 消息映射，不连 broker |
| `npm run wcs:bridge` | 从 WCS `koms` exchange 的独立队列消费告警 → POST `/api/ingest/events` |

> 浏览器端到端与成图脚本使用本机 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`；其他机器请改 `scripts/e2e-ui.mjs` / `scripts/final-renders.mjs` 里的 `edge` 路径或 `channel: 'msedge'`。

---

## 2. 交付物导览

| 你想做的事 | 看哪里 |
| --- | --- |
| **填写设备配置** | [`config/devices.yaml`](config/devices.yaml) + [`docs/CONFIG_GUIDE.md`](docs/CONFIG_GUIDE.md) |
| 填写旧逐点位演示网关的 PLC / S7 地址 | [`config/plcs.yaml`](config/plcs.yaml) + [`docs/GATEWAY_S7.md`](docs/GATEWAY_S7.md) |
| **S7 整块采集**（12 堆垛机 + 36 输送机，现场 IP/DB/TIA 设置/上线步骤） | [`config/io.yaml`](config/io.yaml) + [`docs/S7_BLOCK_COLLECTION.md`](docs/S7_BLOCK_COLLECTION.md) |
| **堆垛机数据接入指南**（配置怎么加、DB1000 字段、口径、验收、排障） | [`docs/STACKER_DATA_ACCESS.md`](docs/STACKER_DATA_ACCESS.md) |
| 切换数据源 / 端口 / 演练频率 | [`config/pipeline.yaml`](config/pipeline.yaml) |
| 配置 WCS 库位/托盘接入（地址、端点、字段映射、坐标、字典） | [`config/visu.yaml`](config/visu.yaml) + `docs/API.md` §3A |
| 改站点名称、机位、演练剧本 | [`config/site.yaml`](config/site.yaml) |
| 看告警方案对比、落选方案、S7/OPC UA 差异、迁移路线 | [`docs/ALARM_ARCHITECTURE.md`](docs/ALARM_ARCHITECTURE.md) |
| 看接口与 WebSocket 协议口径 | [`docs/API.md`](docs/API.md) |
| 看 CAD 如何变成场景、哪些是真实坐标、哪些是创作决策 | [`docs/SITE_RECONSTRUCTION.md`](docs/SITE_RECONSTRUCTION.md) |
| 看堆垛机 256 条真实告警字典（单/双工位） | [`docs/STACKER_ALARM_DICTIONARY.md`](docs/STACKER_ALARM_DICTIONARY.md) |
| 看 AGV/充电桩 312 条真实告警字典 | [`docs/AGV_ALARM_DICTIONARY.md`](docs/AGV_ALARM_DICTIONARY.md) |
| 看机械手 / 传统码垛机 / 提升机 / 缠膜机告警字典（来源、编码段与待确认项） | [`docs/ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md`](docs/ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md) |
| 看最终画面、自审与专家意见 | [`deliverables/renders/`](deliverables/renders/) · [`docs/VISUAL_QA.md`](docs/VISUAL_QA.md) |
| 看模型细节与 Blender 重建管线 | [`deliverables/asset-previews/`](deliverables/asset-previews/) · [`blender/README.md`](blender/README.md) |
| 回到旧方案问题→新方案的速览 | 本文 §4 + 应用内「数据链路」面板 |

---

## 3. 界面与交互

| 场景 | 预览 |
| --- | --- |
| 运行总览：全楼剖视、告警针、设备/库区 KPIs | ![](deliverables/renders/01-overview.png) |
| 2F 拣选与缠膜层 | ![](deliverables/renders/02-picking-2f.png) |
| 3F 后道码垛车间（8 台码垛设备 + AGV 接驳） | ![](deliverables/renders/03-robotic-palletizing.png) |
| 1F 出库接驳（AGV / 输送机 / 控制柜 / 围栏） | ![](deliverables/renders/04-agv-outbound.png) |
| 堆垛机告警定位：设备面板 + 实时遥测 + 巷道视角 | ![](deliverables/renders/05-stacker-focus.png) |
| 机械臂设备面板：码垛循环 / 今日循环 / 节拍 | ![](deliverables/renders/05b-arm-focus.png) |

- **3D 交互**：左键拖拽旋转、滚轮缩放、右键平移；点击任意设备（堆垛机 / AGV / 输送线 / 离线缠膜机 / 占位块）打开右侧设备遥测面板；**单击库位货箱打开右侧「库位详情」面板**（WCS 按坐标查：库位状态/业务状态/托盘/物料；空库位也能查），**双击**货箱拉近聚焦；点击告警列表、3D 告警针或“定位设备”自动飞行到对应设备并切换楼层。
- **楼层**：`ALL` 全楼剖视 / 1F 出库与缓存 / 2F 入库输送 / 3F 入库与 AGV。切换时隐藏其它楼层的设备与夹层，并飞到对应机位。
- **机位**：全景总览 / 立体库区 / 1F 接驳 / 2F 输送 / 3F 入库 / 俯视；支持自动巡航与重置。
- **告警处置**：告警中心（全部记录、筛选、搜索、CSV 导出、定位、确认、人工复位）；右侧实时告警面板（最高优先级 spotlight + 队列 + 最近恢复）；设备面板可确认/复位单台设备告警。
- **演练**：注入 5 种典型场景、突发注入、重复投递、乱序事件、暂停/恢复消费、全部复位；所有操作都走真实后端事件链路，不是只改前端状态。
- **数据链路**：实时查看模式、seq、吞吐、边缘延迟、去重、乱序、续传、缓冲水位、WS 客户端，以及「旧方案 vs 新方案」与七段链路图。
- **设备台账**：34 台已接入设备（12 堆垛机 / 16 AGV / 3 逻辑输送线 / 3 缠膜机，全部 sceneNode 可在场景中解析，无孤儿节点），按类型/楼层筛选，搜索并跳转定位。
- **标注与提示**：3D 告警针（紧急/警告/提示）、告警时 3D 红色/琥珀色光柱与地面呼吸环、选中设备地面环、悬停设备提示、单击设备选中 / 双击设备拉近聚焦放大（输送线按 7 个逻辑设备归属，镜头与选中环落在被点中的那一段，不飞回整线固定锚点）、**单击库位货箱查看 WCS 库位详情**、库位货箱双击对准点击命中点拉近 7 m（不选中设备、不切楼层过滤，货架结构会遮挡后方设备/货位不穿透）、操作 Toast、链路状态。

### 图形与性能

- Three.js r183 + ACES tone mapping + PCF 阴影 + HDRI 环境光（Poly Haven `empty_warehouse_01` 2K，CC0）；所有金属、混凝土、木托、纸箱、缠绕膜等 PBR 贴图由 [`scripts/gen-textures.py`](scripts/gen-textures.py) 程序化生成。
- **LOD / 实例化**：
  - 42,336 个货位 → 按 `buildRacks.ts` 逐货位生成在库托盘实例：接 WCS 真实位图时逐位渲染，未接入时用 `shared/demo-occupancy.ts` 的确定性演示占用（**27,833 / 42,336 = 65.7%**），服务端 KPI「在库托盘」同源取值（画面与 KPI 完全一致）；**货架内只存一种货——恒安抽纸成品箱托盘**，立体库模式为纯色长方体占位（`rack-load-box` 单 InstancedMesh）。
  - 93 台 AGV（1F 48 E10TC / 2F 21 E10TC + 11 E10TH / 3F 9 C10 + 4 E10TH，来自 DWG 重解析的 102 个唯一车位，1 车位 1 台不堆叠）：拉近时使用高模，远景使用轻量代理；隐藏楼层、未选中的 LOD、静止的车不再重写实例矩阵。
  - 12 台堆垛机：同型号共享一套实例化骨架（每 GLB 节点一个 `InstancedMesh`，12 台 = 41 个 DC，8 台 = 81 个 DC，原来是 528 / 648 个），关节与载货台/货叉逐帧写实例矩阵；高模不参与 shadow pass，阴影用低面数代理投射；拾取改用不可见代理盒 + `instanceIds`，不再对 5.7 万三角形高模做射线检测。堆垛机 GLB 内的 `FloorRail` 随车移动会变成“移动的轨道”，实例化时用 `skipNodes: ['FloorRail']` 跳过，通长地轨由场景统一铺设。
  - 建筑/道具静态合批：`mergeStaticMeshes` 把同材质静态散件（窗框、天窗框、外墙竖梃、地面标线、围栏、安全锥、控制柜、提升机/缠膜机机身、机械臂围栏）合成单个 Mesh；堆垛机端头支架/天轨改为实例化。
  - 114 段 Murata 输送（1F 48 / 2F 3 / 3F 63）全部按楼层实例化，**1F 靠货架 22 排 / 48 个单元按 DWG Murata 实测外廓重建**（2500×1260 / 1800×1060 / 1120×1260 mm，20 mm 单元间隙，逐排共线），并按**现场 5 图 + 2 视频**重做构造：满宽蓝色花纹钢板台面（程序贴图反照率+法线+粗糙度）、沟槽里两条 2.5″ 滚子链（链板/滚子/销轴头）+ 两端 13 齿链轮与轴承夹板、深腹蓝槽梁 ~0.30 m + 端座/横撑 + 贴地短腿可调地脚、几乎满宽的凹槽（槽底低 ~0.19 m，内置卧式蜗轮蜗杆减速机：散热筋电机筒/风扇罩/蜗轮箱/接线盒/电缆）、凹槽沿输送方向两端各一块芥末黄聚氨酯护垫（横跨幅宽、高出台面 ~60 mm）、凹槽两端台面接缝上的镀锌压板与朝上螺栓、端部光电（立杆+灰色光电头）；**两侧黄护栏与整张皮带已删除**。`murata-*` 共 38 组 InstancedMesh，按楼层合批；另有 `buildAux.ts` 206 个详图配套（19 接驳口 / 16 条横向线 / 离线整形 / 移栽 / 相机 / 空托盘垛 / 占位块 / 充电桩等）+ 3 台缠膜机（F1-WRAP1 / F2-WRAP1 / F3-WRAP1，转盘缓慢旋转），全部实例化合批并挂楼层分组。DWG 块图另有第 4 台 `F3-WRAP2`（3F 后道车间 2 号缠膜机），位于统一展示底面之外、无底面依托，仅记录在 `data-source/dwg_wrappers.json`，不进场景。
- **渲染管线优化**：
  - 玻璃/缠绕膜不再使用 `transmission`（此前 28,882 个缠绕膜实例会让 three 每帧把整场景不透明物再渲一遍到全分辨率 HalfFloat MSAA RT）；改为 clearcoat/低粗糙度标准透明材质，观感一致。
  - 删除 15 盏装饰性 `PointLight`（灯带本身是 emissive 自发光），保留 3 向光 + 3 工位聚光 + Hemi 共 7 盏；PBR 片元光照循环从 22 盏降到 7 盏。
  - 阴影贴图低频刷新（高帧率约 12Hz，低帧率每 2 帧一次），不再逐帧重绘 2048²。
  - 自适应分辨率：连续 2 个统计窗口 <32 FPS 才降一档（最低 0.8×），连续 4 个窗口 >52 FPS 抬回；`?dpr=` 显式指定或 `?adaptive=off` 关闭。
- 实测（Intel Iris Xe / Edge headless / 1600×1000 / DPR1）：完整立库版总览约 **41 FPS**（`DC≈378 / TRI≈5.6M`，含 210 个 aux 与 93 台 AGV）；优化前同环境为 5–8 FPS（`DC≈3.3k / TRI≈13.9M`），主线程 `uniformMatrix4fv` 从 ~20ms/帧降到 ~0.1ms/帧。仍是核显 + headless 的真实值；要在工控机/大屏上流畅交互，建议独立显卡、降低窗口分辨率或使用 `?quality=low`（约 28 FPS）。成图是静态渲染，不受交互帧率影响。生产工控机请以目标机实测为准（见 §8）。
- 画面风格：工业黄昏 + 写实材质 + 克制 UI；不是霓虹赛博风。UI 设计 token 在 [`src/styles/global.css`](src/styles/global.css)。

---

## 4. 告警与数据链路：旧方案的问题与新方案

**旧链路**：`S7 采集 → Redis 原始值(global:PLCVAL) → 后端 10s/15s 定时扫描差分 → MySQL → 前端 10s/30s 轮询 /visu/alarm/current`。问题不在于“用了 Redis”，而在于 **把状态当事件存、把流当快照读**：

| 旧方案问题 | 后果 |
| --- | --- |
| 10–15s 扫描周期 | 短时异常（<扫描周期）被完全漏掉；真实故障与恢复之间只看到一次状态 |
| 全量快照 + Redis 与 DB 双状态机 | 扫描任务崩溃/重启丢中间变化；`visu:alarm:state` 30 天 TTL 可产生重复行；`firstRun baseline` 让重启前存量异常不可见 |
| 状态码变化仍复用同一 state | 堆垛机异常码 A→B 时前台一直显示旧码 |
| 多实例靠 Redis 锁串行 | 抢不到锁直接跳过；10s 周期实际可能是 20s；异常抖动→重复建/解除或漏解除 |
| 轮询 + 全量列表 | 面板关闭 30s、打开 10s，端到端最坏 ~45s；每次全量返回，随异常增多线性变差；3D 需全量对比 |
| 3D 轮询驱动补间 | 页面常驻 tween → 持续渲染；节点查找 `getObjectByName` O(N×设备数) 造成周期性卡顿 |
| 没有事件 ID / 乱序 / 续传 | 无法判断重复、迟到、丢失；网络抖动只能等下一轮全量 |

**新方案（已实现）**：

```
现场设备(S7/AGV/机械臂) → 边缘事件化(边沿检测+去抖+本地 outbox) → 事件流(MQTT / Redis Streams / HTTP)
  → 幂等状态机(eventId 去重、设备+code 实例、时间戳/edgeSeq 乱序处理) → SQLite(WAL 事实库 + seq)
  → WebSocket 增量推送(心跳、lastSeq 续传、越界回退 snapshot) → 3D 增量更新
```

- **不丢（已入 Outbox 的事件）**：边缘侧 outbox 持久化 + 至少一次投递 + 服务端 eventId 幂等；链路中断期间事件保留重发；恢复/心跳丢失不会把“读不到”误判为“全恢复”。**S7 本身仍是轮询协议**：网关按 `pollMs`（默认 120ms）读告警块并做 raised/cleared 去抖，短于去抖窗口的脉冲依赖 PLC 侧锁存；这是边缘采集层的物理边界，不是“零延迟”。告警恢复事件到达即广播；`800ms` 是复燃合并窗口（窗口内再次触发合并回原实例），不是清除去抖延迟。
- **低延迟**：事件生成即推送；本地实测 edge→twin 1–3ms（模拟器）；生产链路延迟由采集周期 + 流 + WS 决定，不再是 10s/30s 轮询叠加。
- **低开销**：浏览器不轮询告警接口；WS 只推增量 alarm 与紧凑 metrics；遥测 4Hz 独立通道可丢/可合并；3D 仅按 deviceId 更新对应对象，不重建场景。
- **可恢复**：SQLite WAL 持久化当前/历史告警、ack、审计、seq、已处理 eventId；重连携带 lastSeq，4000 条环形缓冲内增量重放，超界/重启回退 snapshot。
- **可扩展**：`source.mode = simulator | http | mqtt | redis-streams | visu`；S7 网关只读告警块+心跳+必要位置量，不写全量 Redis；设备/告警映射完全配置驱动，热重载。

**为什么不直接全换 OPC UA / Kafka / MQTT？** 项目文档 [`docs/ALARM_ARCHITECTURE.md`](docs/ALARM_ARCHITECTURE.md) 做了系统对比（含 OPC UA A&C、Sparkplug B、NATS JetStream、Cloudera/Kafka、Redis Streams、轮询/SSE/WS 的适用规模与可靠性）。结论是：

- 若现场 PLC 具备 OPC UA Server 且能改造报警块，**OPC UA Subscriptions + Alarms & Conditions** 是最“原生”的上游，可替代自写 S7 轮询；
- 当前以 S7 为主、设备品牌杂、现场已有 Redis 的现实约束下，**边缘事件化 + MQTT/Redis Streams + 事件驱动后端 + WS** 是风险最低、迁移最快、能立即消灭“丢数据 + 轮询开销”的组合；
- Kafka 适合多厂/多消费者/长期留存，但对单三期仓库是过重运维；NATS JetStream 是很好的中间选项；
- 前端 3D 必须用推送（WS/SSE），不应再回退到轮询。

**安全提醒**：仓库当前 `config/` 为**现场部署配置**：`host: 0.0.0.0`（局域网可访问 8787）、`source.mode: http`、`site.demo: false`、`alarm.autoSimulate: false`，`edgeToken` 已轮换为 32 位随机值（写在 `config/pipeline.yaml`，勿外泄或提交到公开仓库；也可用 `EDGE_TOKEN` 环境变量覆盖）。建议在前端 8787 前加反代（TLS、IP 白名单、限速）并设置 `ADMIN_TOKEN` 保护 `/api/admin/*`；需要演示/验收时再切回 `source.mode: simulator`、`site.demo: true`、`alarm.autoSimulate: true`（只在本机演示，不要把 `0.0.0.0` + 演练配置暴露到不受信网络）。`ack/clear` 默认无鉴权（内网大屏模式），`operator` 目前是前端默认显示名，未做账号归因；生产如需多人处置审计，应接入统一登录/SSO 或在反代层加认证。`source.mode`、`host` 等切换需要重启，热重载范围见 API 文档。

### 与既有 `hengan_cq_wcs_backend` 的关系

你提供的 `D:\Work\Program\01_git_project\hengan_cq_wcs_backend` 是既有的 Spring Boot / RuoYi-Vue-Plus **WCS 业务后端**（WES、Lothar AGV 接口、任务/库存/接口配置等），不是本次新增的三维/告警服务，本次**没有修改它**。我们在其中确认到一条现成的 RabbitMQ 告警通道：direct exchange `koms` 上的 routingKey `WEB_SCADA_ALARM_SINGLE_KEY`（队列 `WEB_SCADA_ALARM_SINGLE_Q` 的消费者 `ExceptionRabbitMqConsumer` 当前默认 `observe` 模式，只打印 routingKey/body 并 ack，不解析落库）。这说明现场已有的 WCS 可以把 SCADA 告警投递到 RabbitMQ；本项目的标准接入点是：

```
WCS / 边缘网关 → POST /api/ingest/events （x-edge-token）
               或 MQTT  → source.mqtt.topic
               或 Redis Streams → source.redis.stream
→ 幂等状态机 → SQLite → WS → 3D
```

为了不让你再改 WCS 的 Java 代码，本次已经实现一个独立桥接：**[`scripts/wcs-rmq-bridge.mjs`](scripts/wcs-rmq-bridge.mjs)** + [`config/wcs-bridge.yaml`](config/wcs-bridge.yaml) + [`docs/WCS_INTEGRATION.md`](docs/WCS_INTEGRATION.md)。它默认新建 `WEB_SCADA_ALARM_TWIN_Q` 并绑定到 `koms`/`WEB_SCADA_ALARM_SINGLE_KEY`，**不跟 WCS 自己的消费者抢同一条队列**；按可配置字段映射转成 `/api/ingest/events` 的 `events[]`，手动 ack、失败重试、毒消息丢弃。已通过 **5/5 映射单测**与 `--self-test`；**但尚未连接真实 RabbitMQ，也未见过该队列的真实消息 body**——字段映射是保守候选，首次联调只需按真实样例改 `mapping`，不用改代码。给我一条样例或一个测试 broker，我可以在 30 分钟内完成真实联调。

#### WCS 库位 / 托盘数据接入（`config/visu.yaml`，已实现）

WCS 的 `/visu/visual3d/*` 只读接口现在已接入，**不修改 WCS 任何代码、不提供写回**（托盘位置修改 `PUT` 未接）。所有 WCS 细节都放在独立配置 **[`config/visu.yaml`](config/visu.yaml)**：`baseUrl`、7 个接口路径、字段映射、坐标范围、状态字典、`rackMap`、轮询/缓存周期；适配器 `server/sources/visu-source.ts` 不再硬编码任何 URL/字段/范围。

- **独立开关**：`visu.yaml` 的 `enabled: true` 时，即使 `source.mode=simulator`（演练告警），也会拉取真实 WCS 货位占用与详情——告警数据源与库位数据源解耦；`enabled: false` 时完全不访问 WCS。
- **货位占用**：`getLocView`（`v_le_with_location`）按 `loc_id` 去重 → 48 排位图 → `bootstrap.inventory` / WS `snapshot.inventory`；刷新后通过 WS/SSE `inventory` 消息推送，三维场景仅在位图内容变化时重建 `racks/loads`。真实库 `hengan_cq` 实测 **22,732 占用 / 42,336 = 53.7%**（过滤 `xpos 99/100` 125 行、`le_type=DEFAULT`；每巷占用 1:2932 2:1431 3:2777 4:1614 5:2325 6:2384 7:1754 8:1996 9:1552 10:1518 11:1237 12:1212）。
- **库位详情**：点击三维货箱 → 右栏「库位详情」面板 → `GET /api/locations/slot?rackId&bay&level` → WCS `getDetailByCoordinate`（空库位也能查）→ 展示 locCode / locStatus / locBusinessStatus / occupied / 托盘 / 物料（qty、receiveTime、materialCode…）。也支持 `GET /api/locations/:locId` 与 `GET /api/locations/detail?gang&rowNo&xPos&yPos&depth`。`locStatus`/`locBusinessStatus` 原值透传 + `visu.yaml dictionary` 中文翻译。
- **托盘接口**：`GET /api/pallets/conveyor`（输送线托盘 1,924 条）、`/api/pallets/:palletId/info`、`/api/pallets/:palletId/location`、`/api/visu/status`（排障统计）。
- **实测数据**：`hengan_cq`（本机 SQL Server 127.0.0.1:1433，与 WCS `application-dev.yml` 一致）`t_bas_loc type='BIN'` 43,201 个；`v_le_with_location` 22,858 行 / 22,857 loc（loc_id=1030193 挂 2 个托盘）；`v_loc_stock_summary` 43,202 行 / 43,201 loc（含空库位；LOCKED 786 个）；`storage_time` 全为 NULL 是 WCS 视图真实值。
- **验证方式**：`server/tests/visu-source.test.ts` 8 项（配置加载/校验/env/哈希、聚合/去重/位序、42336 货位双射、详情归一化/缓存、HTTP 代理、WS inventory 推送、enabled=false 503）。另外把 `hengan_cq` 的真实视图导出（`_diag/db/wcs_real/*.tsv`）做了本地 mock WCS，端到端核对 twin 输出与 SQL 完全一致：**22,732 / 42,336 = 53.7%**，48 排；坐标/槽位/空库位/托盘接口均通过。**已连接真实 WCS 8080 联调通过**（`mvn install` + `spring-boot:run` 启动真实 WCS）：真实 `getLocView` 返回 22,858 行 / 5.7MB，单次约 37–39s → 新增 `schedule.inventoryTimeoutMs: 120000` 独立长超时（默认 5s 必超时）；真实详情 JSON 坐标是小写 `xpos/ypos`（Lombok getter 经 Jackson 命名），适配器已兼容两种大小写并补单测。联调结果：bootstrap inventory 22,732/42,336=53.7%、48 排、stale=false；按坐标/按 locId/按槽位详情、输送线托盘 1,924 条、托盘信息接口、404 均正确；浏览器点击货箱右栏显示真实库位详情（R0110010902，物料 ADA00839 qty 25）。
- 文档：[`docs/API.md` §3A](docs/API.md)（接口与字段完整说明）。

---

## 5. 配置化：你只需要改 `config/`

详细字段与示例见 **[`docs/CONFIG_GUIDE.md`](docs/CONFIG_GUIDE.md)**。配置文件职责（`config/` 下还有 `wcs-bridge.yaml` 与 `equipment-integration.example.yaml`）：

| 文件 | 你改什么 |
| --- | --- |
| [`config/devices.yaml`](config/devices.yaml) | **设备清单与告警字典**：设备 id/名称/类型/楼层/区域/三维场景节点/告警 profile（code/label/severity/advice/s7Value） |
| [`config/io.yaml`](config/io.yaml) | **S7 整块采集**（`gateway:blocks` 唯一读取）：15 PLC / 48 设备（12 堆垛机 DB1000 238B + 36 输送机 DB7000 64B/台）的 host/rack/slot/db/blockBytes/pollMs；手改 host 前把 `generated: true` 改为 `false`，防止被生成脚本覆盖 |
| [`config/pipeline.yaml`](config/pipeline.yaml) | 数据源模式（simulator/http/mqtt/redis-streams/visu）、`server.host/port`、去抖、自动演练频率、WS/缓冲参数、`edgeToken` |
| [`config/site.yaml`](config/site.yaml) | 站点品牌、楼层、机位、演练剧本（`scenarios`）、`demo` 开关 |
| [`config/visu.yaml`](config/visu.yaml) | **WCS 库位/托盘数据接入**（独立于业务代码）：`enabled`、baseUrl、7 个只读端点、字段映射、坐标范围、状态字典、坐标↔排位 `rackMap`、轮询/缓存周期 |
| [`config/plcs.yaml`](config/plcs.yaml) | 旧逐点位演示网关（`npm run gateway`）的 PLC 连接（host/rack/slot/pollMs）与每台设备的 DB 地址（alarmFlag/alarmCode/heartbeat/posX/liftY/forkZ…）；**不用于 `gateway:blocks`** |
| [`config/wcs-bridge.yaml`](config/wcs-bridge.yaml) | 可选 WCS RabbitMQ 告警桥接（`npm run wcs:bridge`）的队列与字段映射 |

**只加一台设备的最小示例**（追加到 `devices.yaml` 的 `devices:` 下）：

```yaml
  - id: '12199'
    name: '12199'
    type: agv                 # stacker | conveyor | agv | arm | lift | wrapper
    floor: 3F                 # 1F | 2F | 3F
    zone: C 区 · 成品入库
    sceneNode: '12199'        # 三维布局里的节点 id；没有匹配则仍可列表/定位（需配 focus 坐标）但不绑定 3D 模型
    profile: agv
    plc: PLC-SRM-01           # 与 plcs.yaml 对应；不接 S7 可省略
    description: C10 · 低平台 AGV · 1.1475×1.035×0.2558 m
```

- 添加后无需重启：调用 `POST /api/admin/reload`（或保存后文件监听）；WS 会广播 `config.reloaded`，页面自动刷新配置。**建议每次改完先跑 `npm run gateway -- --dry-run` 校验 devices/plcs；改 `config/io.yaml` 用 `npm run gateway:blocks -- --dry-run` 校验。**
- `profile` 不存在时可用 `alarmProfile` 内联；`alarmProfiles` 中的告警项支持 `s7Value` 映射 PLC 原始数字码（详见网关手册）。
- 3D 场景的 **布局几何** 由 CAD 生成（`src/data/site-layout.json`），通常不需要你改；新增设备若在 CAD 布局节点里不存在，可通过 `focus: [x, y, z]`（世界坐标，米）给出定位点，仍然可弹告警针/飞行定位；若要新增物理模型或生产线，请改 `scripts/build-layout.mjs` 或扩展 `src/three/*`。
- `plcs.yaml` 当前 8 个 PLC 为**演示占位**（IP/DB 地址均为示例），仅用于旧逐点位演示网关 `npm run gateway`；现场堆垛机/输送机采集请使用 `config/io.yaml` + `npm run gateway:blocks`（详见 [`docs/STACKER_DATA_ACCESS.md`](docs/STACKER_DATA_ACCESS.md)）。

---

## 6. 3D 重建与资产

- **CAD 解析**：原 DWG `AC1032` 共 **2,051,985** 个对象、1,463,633 条 LINE、186,306 条 ARC、7,252 条 MTEXT 等；相关设备层：`0立库设备` 2,144、`TUSK--设备` 10,590、`TUSK--AGV路线` 706、`TUSK--托盘` 450、`TUSK--区域规划` 118；提取到现场标注「成品出库口 / 空托盘入库口 / 拣货区域 / 空托盘跺 / 实托盘 / 上层1分3」。审计结果在 [`docs/cad-audit.json`](docs/cad-audit.json)。
- **布局**（[`docs/SITE_RECONSTRUCTION.md`](docs/SITE_RECONSTRUCTION.md) 有完整口径与创作决策）：
  - 12 条巷道 / 48 排货架（每巷道 4 排 = 两侧各 2 排背靠背，排深 1.2 m、背靠背中心距 1.3 m、巷道内两内排中心距 2.7 m / 净巷宽约 1.5 m，相邻巷道组间 0.3 m 背隙带）：来自 DWG 平面块 `A$C13AE4415` 内的 8 个 `xhs` 与 4 个 `RACK 双工位` 条块（归档于 `data-source/dwg_asrs_racks.json`），每排 49 个 2.4 m 双工位 = 117.6 m，`RACK L` 高 21.4 m（9×2.25 m）；按 48 排 × 98 托盘位 × 9 层 × 单深 = **42,336 货位**（DWG 另有文字标注 `42864`，口径差异见 `docs/SITE_RECONSTRUCTION.md`）；12 台堆垛机（8 单立柱 UL01–04/09–12，4 双立柱 UL05–08 对应中部 4 个 `RACK 双工位` 巷道），轨道中心与巷道内两内排中线重合。
  - 1F 靠货架 Murata 双链机组：DWG 平面块 `A$C13AE4415` 内 22 排 / 48 单元（19 中 1800×1060、22 大 2500×1260、7 短 1120×1260 mm），各排按 2/3 单元串联为 4320/5460/3640/2500 mm 外廓；`data-source/dwg_apron_1f.json` + `scripts/build-layout.mjs` 重建，采用与货架完全一致的刚体映射 `x = ax0_mm/1000 - 93.4455`、`z = 54.0 - Ay/1000`（不再人为东端拉齐），20 mm 单元间隙保留且每条输送排与某排货架 Z 精确共线；20 条多单元排西端面在 x≈0.515 m，2 条单单元排西端面在 x≈2.335 m。
  - 立体库模式（asrs-only，2026-12-25 完整立库版）：1F+2F+3F 详图全套——48 排货架 / 12 巷 / 12 堆垛机 / 42,336 货位；A/B/C 两道分区防火墙（z=92.655 / 63.855）；1F 48 段库端 Murata + 西翼配套（19 接驳口、7 条 13.2m 链式线、9 条 14.2m 双排托盘线、离线整形 2、移栽 6、过渡滚筒 3、相机 18、空托盘垛 54、AGV 48 E10TC、充电桩 16）；2F 3 段 + 占位块 9 + 离线缠膜 1 + 牙叉落地机 2 + 移栽 2 + AGV 32（E10TC 21 + E10TH 11）+ 充电桩 11；3F 63 段 + 占位块 22 + 牙叉落地机 2 + 移栽 2 + AGV 13（C10 9 + E10TH 4）+ 充电桩 6；缠膜机共 3 台（F1-WRAP1 / F2-WRAP1 / F3-WRAP1 = 立库设备详图内 离线缠膜 组合块，见 `data-source/dwg_wrappers.json`；DWG 块图另有 3F 后道车间 `缠膜机（带护栏）_2` = F3-WRAP2，在统一展示底面之外、无底面依托会浮空，2026-12-28 按用户要求不进场景，仅保留记录）；三层各一块完整矩形楼板（DWG 建筑轮廓 ∪ 设备详图包络），不再按设备簇拼垫板。
  - 货架长/高/层距/列数直接取 DWG 命名块尺寸；2026-12-26 晚：机械臂改为 DWG 真值 ABB-Q1 7 台（3F YHQ0314-A1U copy0，x 182.83–240.58, z 115.67），带安全围栏与光栅；2026-12-27 提升机改为 DWG HT1/HT2 两台三层贯通提升机（1F–3F，x=5.28，z=116.712 / 39.641，2.300×2.300 m；平面依据为设备详图 A$C0618425C 实例，见 `data-source/dwg_lifts.json`），删除旧主平面井道占位 D-LF02 及上一轮误选的 3 台 `连续提升机_2`。三层统一 ASRS 展示底面（以货架中心对称，2F/3F 在货架区开洞），不渲染任何柱/梁/柱脚。电控点表未提供，不生成模拟运行数据。
- **Blender 资产**：11 件 GLB（crane single/dual、robot_arm、现场 AGV `agv_c10` / `agv_e10tc` / `agv_e10th`、pallet_tissue/kraft/roll、control_cabinet、hmi_pedestal）。
  - **堆垛机按 DWG 重建**：外形取 `tutorial/AGV/重庆恒安编号图纸.dwg` 块 `双工位堆垛机`（句柄 2593589）实测——包络 **5069 × 1353 mm**（沿轨 × 跨巷道）、两个 1050 × 1250 双工位符号间距 1100 mm、地轨为**居巷道中心线的单根 I 型轨**。模型跨巷道 **1.354 m**（与图纸 1353 mm 差 1 mm）、高 19.55 m，单/双立柱两版；旧版 2.60 m 跨巷道 + 2.57 m 常伸货叉是穿模根因，已废弃。由 [`blender/build_crane.py`](blender/build_crane.py) 建模。
  - **AGV 第三轮高模重建**（按 `tutorial/AGV/AGV图块.dwg` 三视图与现场参考图/视频）：C10 为直立高腰线放样白壳 + 四只外露胎纹大轮/黑轮眉 + 转盘 + 真实开孔（12 大孔/8 小孔/中心方孔）石墨顶板 + 激光雷达/侧控制面板；E10TC 为钴蓝超薄壳 + 石墨三叉梳状顶板（槽前端贯穿）+ 槽内铝承托板/导向条/停止块；E10TH 为同族三叉底盘 + 单根后置举升门架（双深灰导轨/铝直线导轨/拖链/HMI/蓝顶罩绿灯条/顶部传感器）。外廓按 C10 1147.5×1035×255.8、E10TC 1283.55×1069×169.5、E10TH 1394×1102×1880.4 mm 归一化，由 [`blender/build_agv_real.py`](blender/build_agv_real.py) + [`blender/agv_forge.py`](blender/agv_forge.py) 建模、[`blender/gen_agv_textures.py`](blender/gen_agv_textures.py) 生成 AGV 专用贴图；现场 5 个区域的车型/编号见 [`docs/AGV_FLEET_REAL.md`](docs/AGV_FLEET_REAL.md)。
  - 集成约定见 [`public/models/manifest.json`](public/models/manifest.json) 与 [`deliverables/asset-previews/README.md`](deliverables/asset-previews/README.md)。
- **场景细节**：货架立柱/横梁/支撑/层板/斜撑/货位标签/端头防撞/巷道灯箱；滚筒/链条输送机（皮带流动贴图、护栏、驱动电机、纸箱）；AGV 高/低 LOD；机械臂/安全围栏/光栅、纯静态 HT1/HT2 提升机（2 台，1F–3F 三层贯通，未接电控数据）、缠膜机与 CAD 标注字。`asrs-only` 的其它演示道具（锥桶、消防管、屋面桁架等）仍不建。
- **动画**：堆垛机行走/升降/货叉（遥测驱动 + 指数平滑，货叉行程 ±1.3 m 由巷道净空反算）、四元数最短路径朝向；机械臂按真实遥测的 phase 驱动（无遥测时保持静态，不播模拟循环）；AGV 静停在 DWG 车位（虚拟遥测已删除，仅接受真实遥测驱动）；缠膜机转盘旋转；链条纹理流动；告警光柱/呼吸环/标记。
- **不自称的事情**：**堆垛机的几何包络与关键机构位置（跨巷道 1353 mm、双工位 1050×1250 间距 1100、居巷中单根地轨）已按 DWG 块实测**，但底盘焊件/立柱拼接/爬梯护笼/载货台等细节造型是按图比例与工业惯例的原创设计，不等于现场某台实机的结构复刻；AGV 外形/比例取自 DWG 与参考图视频；机械臂与国际品牌型号、涂装无关。见 §8。

---

## 7. 验收与验证

已在当前工作树实际执行：

| 项目 | 结果 |
| --- | --- |
| 前端 TS / 服务端 TS / 网关 / 测试 TS | `npm run typecheck` **通过** |
| 构建 | `npm run build` 通过（前端 + 服务端 bundle） |
| 服务端测试 | `npm run test:server` 共 88 条用例；当前仓库为生产配置（http / demo:false / 新 edgeToken / WCS `172.16.13.253:8080`），直接运行结果 **70 通过 / 18 失败**（失败项均依赖开发默认配置或调用已关闭的 `/api/demo/*`）；要全量通过需切回演示配置（见 §1）或改用隔离测试配置 |
| 布局审计 | `node scripts/audit-cad-consistency.mjs` **49 / 49 一致**（货架/防火墙/地坪/aux/AGV/缠膜机与 DWG 实测，devices.yaml 34 个 sceneNode 全部可解析） |
| 网关 + 冒烟 | `npx tsx scripts/smoke.ts` 19/19；`scripts/edge-sim.ts` 10/10；旧逐点位 `gateway --dry-run` 8 PLC / 120 点位通过；`gateway:blocks --dry-run` 15 PLC / 48 设备（12 堆垛机 + 36 输送机）通过；`gateway --simulate` + 停后端 outbox 续传实测 |
| WCS 桥接 | `npm run test:wcs` **5/5 通过**；在本机 RabbitMQ（exchange `koms` / routingKey `WEB_SCADA_ALARM_SINGLE_KEY`，独立队列）上完成 raised→active→cleared 端到端；**未接现场 WCS broker/真实消息** |
| 浏览器 E2E | `npm run test:e2e` **20 / 20 通过**，控制台 0 error（演练注入、定位、确认、复位、2F/3F 切换、拖拽缩放、告警中心、设备台账搜索选设备、数据链路、重复投递/暂停/恢复、强制断 WS 重连续传） |
| 连续帧检查 | `deliverables/renders/frames/robot-{0,1,2}.png`（D0.85s）：相邻帧平均像素差 ≈ 1.98/255，变化像素 3.1%，仅限机械臂/AGV 等运动区；没有整帧闪烁/相机跳变（详见 `docs/VISUAL_QA.md`） |
| 画面 | 17 张 2400×1500 成图 + 13 张 Cycles 资产渲染 + 1366×768 版式 QA 截图（见 `deliverables/renders/`、`deliverables/asset-previews/`、`deliverables/qa/`）；1F Murata 带区 5 张专项 QA 与 `report.json` 见 [`deliverables/qa/apron/README.md`](deliverables/qa/apron/README.md)（`node scripts/render-apron-qa.mjs` 重出，机位由 `site-layout.json` 反推） |
| 专家评审 | 独立子代理评审报告与修复记录见 `docs/VISUAL_QA.md` |

> 说明：仓库已切到现场部署配置（`source.mode: http`、`site.demo: false`）；现场服务器通过 `gateway:blocks` 已实读堆垛机 DB1000 数据；MQTT / Redis Streams 未连接真实 broker，未做真实 broker 集成联调与目标机压测；见 §8。

---

## 8. 已知限制与仍薄弱 / 没检查到的地方

**明确未验证 / 需现场条件**

1. **真实 S7 采集**：旧逐点位 `gateway`（`plcs.yaml`，占位地址）未连现场；现场堆垛机/输送机走 `gateway:blocks` + `config/io.yaml`（12 堆垛机 DB1000 238B、3 台输送机 PLC DB7000，共 15 PLC / 48 设备）。已在现场服务器实读堆垛机 DB1000 并显示真实字段；全量 12 台/36 台长时间稳定性、TIA 设置（允许 PUT/GET、关闭 DB 优化块访问）、`rack/slot` 与异常码/描述对照，仍建议按 [`docs/STACKER_DATA_ACCESS.md`](docs/STACKER_DATA_ACCESS.md) §9 验收清单确认。
2. **真实 AGV / Lothar 接入**：AGV 虚拟遥测已删除（模拟器不生成 agvs，左栏运行数显示 —）；Lothar 接口坐标/状态/告警码尚未接入实时适配器。需要现场 `robot/status`、映射表与频率限制确认；现场 AGV 告警键已改为 Excel 的 `Axxxx / Cxxxx / Gxxxx` 等 312 条真实码（旧数字码 129–132 已不再使用）。
3. **真实 KPI**：**在库托盘 / 占用率已接 WCS 真实货位**（`config/visu.yaml`，见 §4；hengan_cq 实测 22,732 / 42,336 = 53.7%，`positionsTotal`、`palletsStored`、`occupancyPct` 与三维位图同源）；今日入库/出库、吞吐、MTTR 仍是演示估算，没有接 WMS 单据。
4. **MQTT / Redis Streams 适配器**：有单测与配置，未连真实 broker 联调。
5. **目标机性能**：在 Intel Iris Xe 核显 + Edge headless 上，总览独立 rAF 实测约 **5–7 FPS**（1600×1000 DPR1；DC≈3.3k、TRI≈13.9M；DWG 尺寸修正后 42,336 货位），成图 2400×1500 需要更强 GPU 或更长等待；未在 4K 大屏、多屏或低配工控机上压测。`?quality=low`（关阴影/DPR0.8）和 `?post=on` 需要按现场硬件验收。上一版 HUD 的 17–22 FPS 是 dt 钳位造成的虚高，已撤回。
6. **真实设备外观**：无现场视频/照片，模型为原创通用设计；如要“像现场那台”，请提供 AGV、堆垛机、机械臂、输送机/夹具/缠膜机/纸箱规格的视频或照片，可据此重塑（`blender/build_assets.py` 可重建、`manifest.json` 管约定）。
- **堆垛机告警字典**：`alarmProfiles.stacker`（单工位 1–128）与 `stacker_dual`（双工位 1001–1128）来自《重庆恒安堆垛机故障代码及文本映射表.xlsx》，UL05–08 双立柱使用 `stacker_dual`；`spare/Static` 作为 `info` 预留位保留。重新生成：`python scripts/apply-stacker-dictionary.py`。
- **机械手 / 传统码垛机 / 提升机 / 缠膜机告警字典**：现场资料《机械手信息采集（汇总）.xlsx》只给出了 PLC 接口（`DB101.DBW2` 运行信息编号、`DB101.DBW4` 异常码/位图），并明确 5#/6# 是“传统码垛机”，但未附厂家报警代码表；因此这 4 个 profile（`arm` 60 / `palletizer` 20 / `lift` 38 / `wrapper` 37）是**工程字典，不是厂家原文**。接真实 PLC 后需把实际报警字填到 `s7Value` 或调整 code；详见 [`docs/ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md`](docs/ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md)。

**已知薄弱与创作取舍**

- 货架内 1.3 万托盘是轻量 LOD 的单一货型（恒安抽纸成品箱），暂不区分 SKU；近景缓存托盘/缠膜机/机械臂处使用高模 GLB；若镜头贴脸看货架深处，纸箱印刷/封膜不如 GLB 细节。
- 堆垛机货叉为整体平移 + 三级叉齿外观，不是逐级伸缩铰链（行程 ±1.3 m，按巷道净空反算，保证叉尖不出货架背面）；拖链/线缆为静态造型，不随载货台升降重算弧度；机械臂夹具是整体 mesh，不能单独驱动夹指开合；AGV 没有逐轮滚动/顶升细动画。
- 3F 西侧的 3 段孤立输送线不建，3F 不建整层西夹层；机械臂已按 DWG ABB-Q1 真值重落位（7 台，x 182.83–240.58, z 115.67）；提升机已改为 DWG HT1、HT2 两台三层贯通提升机（x≈5.28，z≈116.712/39.641），旧 D-LF02 井道占位、未证实的 D-LF01 及上一轮误选的 3 台 `连续提升机_2` 均已删除；1F 同柱位的旧匿名块占位也一并移除。DWG 平面无提升机高度数据，`modelHeight=13.1 m` 是覆盖三层展示高度的低模值，不接入遥测。
- 无南墙、无西侧高架库屋顶，是刻意的剖切展示；东侧后道车间加了屋面/天窗/西墙以获得室内机位；这些建筑外壳是创作补充，不是 CAD 原始实体。
- 排版/UI 在 1600×1000 与 2400×1500 细看较好；1280 宽与移动端未做逐像素验收；告警中心/数据链路在小屏会换行，需现场分辨率回归。
- 部分小字号（8–10px）在高 DPI 大屏上可能偏小，现场若坐得远，建议加一个「大屏模式」放大字号（未实现）。
- 数据链路热重载对 `config/` 是只读的；`source.mode`、端口等切换需重启；`allowAck=false` 只限制 REST，不影响演练 reset。
- 演练自动注入/演练接口仅在演示模式使用；当前现场配置已设 `site.demo: false`、`pipeline.alarm.autoSimulate: false` 并轮换 `edgeToken`。本地演示后切回生产配置时，记得恢复这三项并把 `server.host` 评估为受控监听。
- 没有实现登录/权限管理与远程控制下发；只读展示 + 确认/本地关闭（演练模式为复位）是当前范围。**真实 S7 模式下，页面上的「本地关闭」不会回写/复位 PLC**：它只关闭本系统告警并记审计；若 PLC 告警位仍为 1，需现场复位或等网关重启 reassert 才会再次出现。界面已按模式显示为「本地关闭」并提示“现场未复位”。真正的远程复位需要另行设计 PLC 写入白名单与安全联锁，本项目未实现、也未冒充实现。
- 无视频级连续录制；连续帧只做了 3 帧采样与人工对比，未做长时压力/闪烁统计。

---

## 9. 目录结构

```
scada3d_new/
├─ config/                 ★ 配置文件：devices / io / pipeline / site / visu / plcs / wcs-bridge.yaml 等
├─ docs/                   方案、API、网关、配置指南、CAD 重建、视觉 QA、cad-audit
├─ src/
│  ├─ three/               Three.js 场景（hall/racks/conveyors/equipment/props/loads/WarehouseScene…）
│  ├─ components/          TopBar / LeftRail / AlarmPanel / DevicePanel / OverlayPanels / DemoMenu…
│  ├─ lib/                 api、WS 客户端、Zustand store、hooks、格式化
│  ├─ data/site-layout.json  CAD 派生三维布局（由 scripts/build-layout.mjs 生成）
│  └─ styles/global.css    UI Design System
├─ server/                 Express 5 + ws + SSE + SQLite(WAL) + 状态机 + 模拟器 + 适配器 + 测试
├─ gateway/                S7 边缘网关（nodes7 / outbox / 去抖 / 边沿 / 重试）
├─ shared/protocol.ts      共享协议（类型 + 默认值 + 文案）
├─ public/models/          11 个 GLB + manifest.json；public/textures、env
├─ blender/                程序化建模/贴图/预览脚本 + .blend 源 + 校验
├─ scripts/                build / build-layout / gen-textures / gen-conveyor-textures / smoke / edge-sim / e2e-ui / final-renders / render-apron-qa
├─ deliverables/
│  ├─ renders/             最终 2400×1500 成图、干净 beauty 图、frames/
│  ├─ asset-previews/      13 张 1600×1000 Cycles 渲染、contact sheet、README
│  └─ qa/                  e2e/ 浏览器 E2E 截图与 report.json · apron/ 1F Murata 带区 5 张专项图 + README + report.json
├─ data-source/            CAD 派生的 1F/2F/3F 原始数据（用于重算布局）
└─ data/runtime/           运行时 SQLite（自动创建；paperflow.sqlite + gateway-blocks-outbox.sqlite，仅开发/演示环境可删除重置）
```

## 10. 素材与许可

- HDRI：Poly Haven `empty_warehouse_01`（CC0）—— `public/env/warehouse.hdr`；来源 <https://polyhaven.com/a/empty_warehouse_01>。
- 字体：Manrope / Barlow Condensed / JetBrains Mono / Noto Sans SC Variable，经 Fontsource 本地打包，SIL Open Font License。
- 全部 3D 模型、Box 印刷、铭牌、贴图由本项目脚本原创生成，不含第三方付费资产；`HENGAN`/`恒安纸业`仅用于本项目甲方场景示意，未复制第三方品牌标识或成品包装设计。
- CAD 源图及现场资料版权归用户/甲方所有，仅用于本场景重建；仓库中未复制原始 115MB DWG，仅保留 CAD 派生坐标与审计摘要。

---

**下一步建议（按收益）**：1) 用现场点表校准 `plcs.yaml` 与 `alarmProfiles.s7Value`，真实 PLC 灰度；2) 提供设备视频/照片，让模型从“通用写实”变成“这台设备”；3) 接 WMS 真实库存/订单替代演示 KPI；4) 按现场大屏与主机做一次性能/字号验收；5) 生产上线前加反代、TLS、鉴权与 `edgeToken` 轮换。
