# 配置指南 · 把设备加进来

> 你只需要编辑 `config/` 下的 4 个 YAML 文件。本文按「最小接入 → 加告警 → 接 PLC → 切数据源 → 校验」顺序说明；字段与边界值以 `shared/protocol.ts` 与 `server/config.ts` 的 zod 校验为准。

```
scada3d/config/
├─ site.yaml      站点 / 楼层 / 机位 / 演练剧本
├─ devices.yaml   ★ 设备清单 + 告警字典（主要维护文件）
├─ plcs.yaml      S7 PLC 连接与 DB 地址
└─ pipeline.yaml  数据源 / 端口 / 去抖 / 推送 / 安全令牌
```

改完后：

```powershell
npm run gateway -- --dry-run     # 1) 校验 plcs/devices 引用与 S7 地址（不连 PLC）
curl -X POST http://127.0.0.1:8787/api/admin/reload -H "Content-Type: application/json" -d "{}"
# 或保存后等文件监听；服务端会校验并热重载，WS 广播 config.reloaded，前端自动刷新
```

> 会返回 `applied` 与 `restartRequired`：引用关系、告警字典、机位等通常热生效；`source.mode`、端口等需重启。改完配置后刷新页面即可看到新的设备台账/告警。

---

## 1. 只加一台设备（最常见）

在 `config/devices.yaml` 的 `devices:` 列表追加一项：

```yaml
  - id: '12199'               # 唯一编码；与现场车辆编号一致，也是告警/遥测的匹配键
    name: '12199'             # 展示名；编号来自《设备ID设备类型所属楼层对应表.xlsx》
    type: agv                 # stacker | conveyor | agv | arm | lift | wrapper
    floor: 3F                 # 1F | 2F | 3F
    zone: C 区 · 成品入库     # 自由文本（用于面板/告警位置）
    sceneNode: '12199'        # 三维布局节点 id（可选；省略时用 id）
    profile: agv              # 告警字典；见 §2。省略时用 type 同名 profile
    plc: PLC-SRM-01           # 可选；必须存在于 plcs.yaml
    priority: 4               # 可选，列表排序权重（1 最高）
    enabled: true             # 可选，默认 true
    description: C10 · 低平台 AGV · 1.1475×1.035×0.2558 m
```

### 字段说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | ✓ | 全局唯一。现场设备码 / AGV 现场车辆编号（404、411、12112、UL01、PL31、P34007…）。重复或空会被配置校验拒绝 |
| `name` | ✓ | 中文/编号展示名 |
| `type` | ✓ | `stacker` 堆垛机、`conveyor` 输送机、`agv` AGV、`arm` 机械臂、`lift` 提升机、`wrapper` 缠膜机 |
| `floor` | ✓ | `1F` / `2F` / `3F`；堆垛机/提升机建议写 `1F`（它们贯穿全楼，3D 中始终显示） |
| `zone` | ✓ | 区域文案 |
| `sceneNode` |  | 关联三维布局节点 id。AGV 使用 Excel 现场编号：1F `404..995`、2F `411..983`、3F `900..999` 与 `12101..12236`；堆垛机 `UL01..UL12`、机械臂 `PL31..PL38`、缠膜机 `F1-WRAP1 / F2-WRAP1 / F3-WRAP1`、提升机 `D-LF01/02`；输送线可填任一对应段的 id（如 `P02002`、`F2-C2001`）。**没有匹配时不会崩**：仍会出现在告警/台账，3D 中不绑定模型 |
| `focus` |  | 可选 `[x,y,z]` 世界坐标（米），用于无匹配模型设备的三维告警针/定位；cameras 中坐标即此坐标系（+X 向东、+Y 向上、+Z 向南） |
| `profile` / `alarmProfile` |  | 引用 `alarmProfiles` 的键；若现场对这台设备有独有告警字典，可写内联 `alarmProfile: [{code,label,severity,advice,...}]` |
| `plc` |  | 对应 `plcs.yaml` 中 PLC 的 `id`；不接 S7 可省略 |
| `priority` |  | 排序权重，默认 99 |

### 3D 节点绑定怎么工作

- 3D 场景的几何来自 `src/data/site-layout.json`（由 `scripts/build-layout.mjs` 从 `data-source/` 的 CAD 派生数据生成），不由 `devices.yaml` 创建。
- `devices.yaml` 决定「哪些设备被监控/告警/遥测/可点选」。前台按 `sceneNode ?? id` 找到设备锚点；`focus` 作为兜底。
- 想新增**物理对象**（新的 AGV、输送机段、机械臂工位等），需要改布局与模型（`scripts/build-layout.mjs` / `src/three/*`），不是只加 YAML；没有 CAD 坐标时，可先用 `focus` 让它在 3D 中可定位。
- `type` 决定详情页展示的遥测形态：`stacker` 行走/升降/货叉；`agv` 电量/速度/载货；`arm` 码垛循环；`conveyor` 运行/流量；`lift/wrapper` 通用状态。

---

## 2. 告警字典与新增异常码

`alarmProfiles` 在 `devices.yaml` 顶部；同一 `type` 默认复用同名 profile。**堆垛机有两套真实字典**：

- `stacker`：单工位故障码 `1..128`（UL01–04、UL09–12）
- `stacker_dual`：双工位故障码 `1001..1128`（UL05–08 双立柱，前/后工位独立）

两套字典由《重庆恒安堆垛机故障代码及文本映射表.xlsx》生成，来源表共 128+128 条；重新生成：`python scripts/apply-stacker-dictionary.py`（只替换这两段与 UL05–08 的 profile）。`spare/Static` 保留为 `info` 预留位。

各设备字典一览（来源与边界见 [`ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md`](ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md)）：

| profile | 适用设备 | 条数 | 编码段 |
| --- | --- | ---: | --- |
| `agv` | 22 台已登记 AGV（另 124 台按 `sceneNode`/清单追加） | 313（312 条 Excel + `LINK-001` 系统链路） | `A0124`…`Z0202` |
| `arm` | PL31–34、PL37、PL38 六轴码垛机械手 | 60 | `ARM-101`…`ARM-508` |
| `palletizer` | PL35、PL36 传统码垛机 | 20 | `PAL-101`…`PAL-216` |
| `lift` | D-LF01、D-LF02 提升机 | 38 | `LIFT-101`…`LIFT-412` |
| `wrapper` | F1-WRAP1、F2-WRAP1、F3-WRAP1 缠膜机（DWG 另有 F3-WRAP2 仅记录，不进场景） | 37 | `WRAP-101`…`WRAP-411` |

> ⚠️ 堆垛机、AGV 的字典是厂家 Excel 原文；机械手 / 传统码垛机 / 提升机 / 缠膜机目前**没有厂家故障代码表**，这 155 条是按现场设备结构、PLC 接口与码垛/输送工艺编制的工程字典，不是厂家官方编号。接真实 S7 点表后，请把实际报警字/编号填入每条 `s7Value`（或按 `docs/ARM_LIFT_WRAPPER_ALARM_DICTIONARY.md` 的映射步骤处理）。不要直接假定现场编号就是配置里的字符串。
>
> `scripts/apply-device-alarm-dictionaries.py` 负责重新生成这 4 段，并同步 PL35/36 的 `profile: palletizer` 与 `site.yaml` 的演示码；改字典时优先改脚本再执行，不要只改生成物。

```yaml
alarmProfiles:
  stacker:
    - code: '20'
      label: 短叉出叉超时
      severity: critical       # critical | warning | info
      advice: 检查货叉限位开关、伸缩链条张紧度与接近开关信号，复位后低速试运行。
      s7Value: 20              # 可选：PLC 原始告警字=20 映射成本条 code（网关用）
    - code: '37'
      label: 升降变频器
      severity: critical
      advice: 查看升降变频器故障码，检查电机/抱闸/负载后复位。
      s7Value: 37
```

| 字段 | 说明 |
| --- | --- |
| `code` | 告警码（字符串/数字均可），与设备组合成唯一活跃实例：`deviceId + code`。**同一设备同一 code 持续异常只保留 1 条活跃记录**；code 变化视为新事件（旧实例恢复/新实例建立） |
| `label` | 展示名称 |
| `severity` | `critical` 紧急（红）/ `warning` 警告（橙）/ `info` 提示（蓝）。影响排序、3D 光柱、告警针、Toast |
| `advice` | 处置建议；会显示在 spotlight / 设备面板 |
| `s7Value` | 仅网关使用：PLC 原始数值/字符串 → `code`。未配时也支持把 `code` 字符串直接写入 PLC（如 `20`）；未登记的原始值变为 `ALM-<raw>`，服务端仍会兜底显示 |

- 新增异常类型时：先在对应 profile 添加 `{code,label,severity,advice,s7Value}`；若设备引用的是自定义 profile，可在设备上写 `alarmProfile: [...]`。
- **演练**用的 8 个场景在 `config/site.yaml → scenarios`（`id/label/deviceId/code`），与真实告警字典相互独立；如新增了设备，可把它的场景加到这里，右上角「演练」就会列出来。
- **告警复位/确认**：REST `POST /api/alarms/:id/ack`、`/clear` 由页面调用；`pipeline.alarm.allowAck=false` 可禁掉 REST（演练 reset 仍可用）。
- 未知设备/未知码不会导致崩溃：服务端用 `未知设备 <id>`、`未登记告警 <code>` 兜底；但 3D 定位需要 `sceneNode` 或 `focus`。

---

## 3. 接 PLC：`plcs.yaml`

当前预置 12 台 PLC（SRM×3、ARM×2、LIFT×1、CONV×4、WRAP×2）**全部是演示地址**；接现场必须逐台改 `host / rack / slot / db 地址`。

```yaml
version: 1
plcs:
  - id: PLC-SRM-01        # 供 devices.yaml 的 plc 字段引用
    protocol: s7
    host: 192.168.10.11   # 改成现场 PLC IP
    rack: 0
    slot: 1               # S7-1200/1500 通常 0/1；S7-300/400 常见 0/2，按实际
    pollMs: 120           # 告警块的轮询周期；越小越快、PLC 负载越高
    timeoutMs: 5000       # 单次读取/连接超时
    devices:
      - id: UL01          # 必须与 devices.yaml id 完全一致
        tags:
          alarmFlag: 'DB120,DBX0.0'   # bool 或数字位图（>0 即异常）
          alarmCode: 'DB120,DBW2'     # 告警字；无此标签则 code 用 ALM-<flag>
          heartbeat: 'DB120,DBX0.1'   # 心跳位；持续为 0 超时 → LINK-001
          running: 'DB120,DBX0.2'     # 运行状态（可选，仅用于采集侧参考）
          posX: 'DB120,DBD4'          # 以下为可选；当前网关主要采集告警/心跳
          liftY: 'DB120,DBD8'
          forkZ: 'DB120,DBD12'
          load: 'DB120,DBX0.3'
```

- 地址格式（`nodes7`）：`DB<块>,DBX<字节>.<位>`（bool）、`DB<块>,DBW<字节>`（int）、`DB<块>,DBD<字节>`（real/dint）、`DB<块>,DBB<字节>`（byte）；详细与翻译表见 [`GATEWAY_S7.md`](GATEWAY_S7.md)。
- 一台 PLC 下可挂多台设备；同一 PLC 的点位会合并读取。`alarmFlag` 为 1/true/大于 0 的数字即触发；`alarmCode` 值经设备的 `alarmProfiles`（`s7Value` 或 `code`）映射后上报。
- 如果现场只有少量“真实异常”标签，可只配 `alarmFlag`、`alarmCode`、`heartbeat` 三个；未使用的标签省略。
- 新增 PLC：
  1. 在 `plcs.yaml` 加 PLC 块；
  2. 在 `devices.yaml` 对应设备填 `plc: <新 PLC id>`；
  3. `npm run gateway -- --dry-run` 必须通过（会列 12+ 台 PLC / 点位数）；
  4. `npx tsx gateway/index.ts --simulate --duration 10`（不连 PLC）验证上传；再接真机。
- 网关只读告警块与心跳，不读全量 PLCVAL、不写 Redis；带本地 SQLite outbox，断网自动重试，重启续传；心跳丢失/PLC 掉线会产生 `LINK-001`（需在相关 profile 里存在此码；`agv` profile 已有，可复制到其它 profile 按需）。

---

## 4. 切数据源与链路参数：`pipeline.yaml`

```yaml
source:
  mode: simulator          # simulator → 演示；接现场改成 http（或 mqtt / redis-streams）
  edgeToken: ha-edge-2026-7Qm4v9K2xT8pL3nR6wZ1sB5cD0fG8hJ2   # 仓库演示值；上线前轮换为现场专用强随机
  mqtt: { url: mqtt://127.0.0.1:1883, topic: hengan/cq3/alarm/events, clientId: paperflow-twin, qos: 1 }
  redis:
    url: redis://127.0.0.1:6379/0
    stream: hengan:alarm:events
    group: paperflow-twin
    consumer: twin-01
    blockMs: 5000
    batch: 200
```

| 模式 | 接入方式 | 典型用途 |
| --- | --- | --- |
| `simulator`（默认） | 内置模拟器：按 `pipeline.alarm` 频率自动产生/恢复告警与遥测；演练按钮直接生效 | 演示、验收、培训；不需要任何外部服务 |
| `http` | 网关 `npm run gateway`（真实 S7）或 `scripts/edge-sim.ts` 向 `POST /api/ingest/events` 投递，需 `x-edge-token` | **现场首选**：S7 → 事件化 → 后端 |
| `mqtt` | 订阅 `source.mqtt.topic`，消息体为单条事件或 `{events:[]}`；QoS 1；断线自动重连 | 已有 MQTT / Sparkplug 基础设施 |
| `redis-streams` | 消费组 `XREADGROUP` + `XACK` + pending 重试 | 想沿用现场 Redis，但用 Streams 取代原始值轮询 |

其它常用项：

- `server.port` 默认 `8787`；`source.mode` 切换后需**重启**后端；`pipeline.alarm.autoSimulate` 生产设 `false`、`site.demo:false` 关闭演练按钮/接口。
- `alarm.clearDebounceMs`（默认 800ms）防抖；`repeatMergeMs` 重复上报合并窗口；`retentionDays` 历史保留；`push.replayBufferSize` 断线续传缓冲（默认 4000 条）；`push.telemetryHz` 4Hz / `metricsHz` 1Hz。
- 安全：`ADMIN_TOKEN` 环境变量设置后，`/api/admin/*` 与 `/api/demo/*` 需要 `x-admin-token` 或 Bearer；`edgeToken` 仅用于 ingest。生产建议在 Nginx/Caddy 加 TLS、IP 白名单、请求限速。

**最小现场切换**：

```powershell
# 1) 编辑 config/pipeline.yaml：source.mode: http；edgeToken 改为强随机；autoSimulate: false；site.demo: false
# 2) 编辑 config/plcs.yaml：填入真实 PLC IP / DB 地址
# 3) 编辑 config/devices.yaml：确认设备 id / sceneNode / 告警字典 s7Value 与点表一致
npm run gateway -- --dry-run
npm run build
npm start
# 另一台工控机/同机：
$env:EDGE_TOKEN = "<与 pipeline.edgeToken 相同>"; npm run gateway
# 4) 用 POST /api/ingest/events 或让现场 PLC 触发一条真实告警，核对 3D 定位/确认/复位/历史
```

---

## 4A. WCS 库位/托盘接入：`visu.yaml`

库位/托盘数据接入独立于告警数据源，整份配置在 **[`config/visu.yaml`](../config/visu.yaml)**（`source.mode=simulator` 时也会按它拉真实货位；`enabled: false` 完全不访问 WCS）。详见 `docs/API.md` §3A。

```yaml
version: 1
enabled: true                 # 库位/托盘接入独立开关
baseUrl: http://127.0.0.1:8080
timeoutMs: 5000
authorization: ''
schedule: { alarmPollMs: 10000, inventoryRefreshMs: 300000, detailCacheMs: 5000, inventoryTimeoutMs: 120000 }
endpoints:
  alarmCurrent: /visu/alarm/current
  locView: /visu/visual3d/getLocView
  locDetailById: /visu/visual3d/getLocViewDetailByLocId
  locDetailByCoord: /visu/visual3d/getDetailByCoordinate
  palletDetail: /visu/visual3d/getPalletDetail
  palletInfo: /visu/visual3d/getPalletInfoByPalletId
  palletLocationInfo: /visu/visual3d/getPalletLocationInfoByPalletId
inventory:
  countTypes: [PRODUCT_PALLET, EMPTY_PALLET]
  ranges: { gang: [1,12], rowno: [1,24], depth: [1,2], xpos: [1,98], ypos: [1,9] }
  fields: { locId: loc_id, locCode: loc_code, locType: loc_type, palletCode: le_nummer, leType: le_type, gang: gang, rowno: rowno, xpos: xpos, ypos: ypos, depth: depth }
  dictionary: { locStatus: {...}, locBusinessStatus: {...}, leType: {...} }
rackMap:
  rowsPerAisle: 4
  baysPerRow: 98
  levels: 9
  sideSlots: { south: { inner: 2, outer: 1 }, north: { inner: 3, outer: 4 } }
```

- **改地址/换现场**：改 `baseUrl`（或 `VISU_BASE_URL`），重启；`visu.yaml` 其它字段改动热重载会返回 `restartRequired: ["visu"]`。
- **换 WCS 版本/字段名**：只改 `endpoints` 或 `inventory.fields`，不用动 `server/sources/visu-source.ts`。
- **字段口径**：`getLocView` 行是小写 `rowno/xpos/ypos`（由 `inventory.fields` 映射）；详情接口是驼峰 `rowNo/xPos/yPos`（固定按 WCS `LocViewDetailVo` 契约解析，不在 fields 里）。
- **状态字典**：`dictionary.locStatus` / `locBusinessStatus` / `leType` 用于中文标签；未命中的原值仍透传。
- **坐标↔排位**：`rackMap` 决定 `(gang,rowno,depth)` → `R-R{gang:02}-{slot}`；`sideSlots` 南/北 × inner(depth1)/outer(depth2) 的 slot 号。修改前请与 `src/data/site-layout.json` 的 48 排 id 对齐。
- 环境变量：`VISU_ENABLED`、`VISU_BASE_URL`、`VISU_POLL_MS`、`VISU_TIMEOUT_MS`、`VISU_INVENTORY_REFRESH_MS`、`VISU_INVENTORY_TIMEOUT_MS`、`VISU_AUTHORIZATION`。
- `inventoryTimeoutMs`（默认 120000）只用于全量 `getLocView`：真实 WCS 实测 22,858 行 / 5.7MB、单次 37–39s，不能沿用 `timeoutMs: 5000`（否则快照必然超时）。首次加载约 40s，期间 `inventory.stale=true` 前端用演示占用，加载完 WS 推 `inventory` 自动切真实位图。

---

## 5. 站点 / 机位 / 演示剧本：`site.yaml`

- `site`: `name/shortName/subtitle/phase/brand/timezone/demo/contact`。`site.demo:false` 会禁用演练接口（`POST /api/demo/scenario` 返回 403）并隐藏/禁用演练面板；生产务必设为 `false`。
- `floors`: 楼层名称与说明（1F/2F/3F）；`elevation` 用于展示。
- `cameras`: 机位列表。`position` 相机世界坐标、`target` 注视点、`fov` 垂直视场角（度）；`floor` 仅作元数据。三维坐标：+X 向东、+Y 向上、+Z 向南；货架 X 6–66m、Z −53–71m，三层 Y=0/6/12m。
  - 想加自己的机位：复制一条 `cameras`，`id` 唯一；页面底部视角栏会自动出现（图标只对内置 6 个 id 有映射，新 id 使用默认图标）。
- `zones`: 区域图例（预留）。
- `scenarios`: 演练场景（右上角「演练」列表）：`id/label/deviceId/code`；会校验设备与告警码是否存在。只影响演示，生产可清空。

```yaml
scenarios:
  - { id: crane-fork, label: 堆垛机短叉出叉超时, deviceId: UL03, code: 20 }
  - { id: agv-estop, label: AGV 急停, deviceId: '12112', code: 'G1000' }
```

> 注意：演练接口接受任意已配置 deviceId + 告警码（即使未列在 scenarios），也可用 `deviceId`/`code` 触发；用于验收新加的设备。

---

## 6. 校验与常见问题

| 现象 | 排查 |
| --- | --- |
| 启动日志 `DEVICE_PLC_MISSING` | `devices.yaml` 里 `plc` 不在 `plcs.yaml`；补 PLC 或删 `plc` 字段。仅警告不致命 |
| 新增设备不出现在设备台账 / 告警 | 确认 `devices.yaml` 中 `enabled` 不为 false；调用 `/api/admin/reload` 后看返回 `applied`；看服务端日志是否校验失败（会指出字段/行） |
| 告警上屏但 3D 没有针/无法定位 | `sceneNode` 不存在且没有 `focus`；给这台设备配 `sceneNode`（若复用现有模型节点）或 `focus: [x,y,z]`。若在 UI 中“定位设备”后镜头没有移动，检查是否该设备楼层被隐藏（会自动切到对应楼层） |
| 双击/重复事件导致重复告警 | 同一 `deviceId + code` 持续异常不会重复建；若 code 变化会旧实例恢复 + 新实例；重发同一 eventId 被幂等丢弃 |
| 告警恢复了又立刻出现 | 检查 `clearDebounceMs`（800ms）与现场抖动；服务端有复燃合并（同实例 repeatCount+1）。需要更长去抖可调大 `alarm.clearDebounceMs` |
| 演练按钮消失 / `/api/demo/scenario` 403 | `site.demo` 被设为 false 或 `NODE_ENV=production` 且 demo=false；改为 true 或直接用 ingest 接口 |
| 想从零重置演示 | 删 `data/runtime/` 重启，或演练 → 全部复位 |
| 改了 `plcs.yaml` 但网关还在用旧配置 | 重启 `gateway` 进程（网关启动时读一次配置） |
| 端口 8787 被占用 | 改 `pipeline.yaml server.port`，或设环境变量 `PORT`；同时更新反代/Vite proxy |
| 页面能开但没有数据 | 确认后端已起、`/api/health` 200；`source.mode=simulator` 时等 ~4s；生产模式需网关/事件源有数据 |

更多排障：`docs/API.md` §8、`docs/GATEWAY_S7.md` §9、`docs/ALARM_ARCHITECTURE.md` §13。

---

## 7. 字段速查（`shared/protocol.ts`）

- `DeviceType`: `stacker | conveyor | agv | arm | lift | wrapper`
- `Severity`: `critical | warning | info`
- `FloorId`: `1F | 2F | 3F`
- `AlarmRecord` 关键字段：`id, eventId, deviceId, deviceName, deviceType, floor, zone, code, label, severity, status(active|acknowledged|cleared|suppressed), raisedAt, updatedAt, clearedAt, ackedAt, source, advice, location, repeatCount, seq`
- `TelemetrySnapshot`: `cranes[{id,x,lift,fork,load,...}]`, `agvs[{id,x,z,yaw,load,state,battery,speed}]`, `arms[{id,phase,state,cycles}]`, `conveyors[{floor,running,speed,phase}]`, `conveyorPhase`（**全量快照**，4Hz；前端不依赖其做告警判定）
- `metrics.site`：`positionsTotal(42336), palletsStored, occupancyPct, inboundToday, outboundToday, throughputPerHour, craneRunning/Total, agvActive/Total, armWorking/Total, conveyorRunning/Total, alarmFreeMinutes`（演示模式下除总量与输送机外不伪造运行数；`craneRunning`/`armWorking`/`agvActive` 未接入遥测时为 `null`，界面显示 `—`）
- WS：`hello → snapshot`（首连）/ `hello → 重放`（lastSeq 有效）/ `alarm`（增量）/ `telemetry`（4Hz 全量）/ `metrics`（1Hz）/ `pong`；详见 `docs/API.md` §6。

---

**安全清单（上线前逐项确认）**：`edgeToken` 已换强随机；`ADMIN_TOKEN` 已设；`site.demo=false`；`autoSimulate=false`；`allowAck` 按管理制度；`plcs.yaml` 无演示 IP；反代 TLS + IP 白名单；`data/runtime` 备份/保留期；`source.mode=http` 等重启生效项已核对。

### 机械臂 / 提升机遥测（未提供电控数据时默认空）

`POST /api/ingest/telemetry`（需要 `x-edge-token`）现在可接收可选 `lifts` 数组。当前模拟器不生成 `cranes`、`arms`、`lifts` 假数据；`metrics.site.craneRunning` 与 `metrics.site.armWorking` 在未接入对应遥测时为 `null`（界面显示 `—`），接入后才为运行数。`config/equipment-integration.example.yaml` 提供空的字段映射模板，不绑定真实 PLC/IP/型号。

```json
{
  "arms": [{ "id": "PL31", "phase": 0.25, "state": "running", "cycles": 120 }],
  "lifts": [{ "id": "D-LF02", "carriageY": 6.2, "state": "idle", "door": "closed" }]
}
```
