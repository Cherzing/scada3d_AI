# 恒安重庆三期 · 实时告警服务 API 参考

> 适用版本：v1.0（协议 `PROTOCOL_VERSION = 1`，`shared/protocol.ts`）  
> 服务默认地址：`http://127.0.0.1:8787`（`config/pipeline.yaml` 的 `server.port/host`，可用 `PORT`/`HOST` 覆盖）；WebSocket：`ws://127.0.0.1:8787/ws`；SSE：`http://127.0.0.1:8787/api/stream`。  
> 架构与语义说明见 [ALARM_ARCHITECTURE.md](./ALARM_ARCHITECTURE.md)；S7 网关见 [GATEWAY_S7.md](./GATEWAY_S7.md)。

---

## 1. 通用约定

### 1.1 REST 响应信封

除静态资源与 SSE 外，所有 `/api/*` JSON 响应统一为：

```json
{ "code": 200, "msg": "ok", "data": { } }
```

- **成功**：HTTP 200，`code=200`，`msg="ok"`，`data` 为载荷（下文各接口的「data」）。
- **错误**：HTTP 4xx/5xx，`code` = HTTP 状态码（如 400/401/403/404/409/413/500），`msg` 为可读中文原因，`data=null`。  
  例：`HTTP 404 {"code":404,"msg":"告警不存在: xxx","data":null}`。
- 前端统一 `const data = (await res.json()).data` 即可；`/api/health` 也遵循信封（数据在 `data` 内）。
- 请求体为 JSON（`Content-Type: application/json`，上限 **1MB**）；非法 JSON → 400；过大 → 413。
- 时间：ISO 8601 UTC 字符串（如 `2026-12-22T02:08:54.256Z`）；`sourceTs`/`*Ms` 输入可为毫秒时间戳、秒级时间戳（<1e11 视作秒）、数字字符串或 ISO 字符串。

### 1.2 鉴权

| 范围 | 方式 |
|------|------|
| `POST /api/ingest/events`、`POST /api/ingest/telemetry` | 必须携带 `x-edge-token: <edgeToken>` 或 `Authorization: Bearer <edgeToken>`；token 为 `pipeline.yaml` 的 `source.edgeToken`（或 `EDGE_TOKEN` 环境变量）。缺失/错误 → 401。常量时间比较。 |
| `POST /api/admin/reload`、`POST /api/demo/scenario` | 若设置了 `ADMIN_TOKEN` 环境变量：必须 `x-admin-token: <ADMIN_TOKEN>` 或 `Authorization: Bearer <ADMIN_TOKEN>`，否则 401；未设置时不额外鉴权（同时受 `site.demo`/`source.mode=simulator` 的 demo 守卫与 CORS 约束）。 |
| 其余查询 API、WS、SSE | 默认不鉴权（局域网大屏场景）。**生产部署请置于内网 / 反向代理鉴权 / 防火墙之后**。 |

> 默认 `edgeToken` 是仓库演示值（见 `config/pipeline.yaml`），上线前必须轮换为现场专用强随机值；启动日志与 gateway dry-run 会给出提示。  
> 管理令牌与边缘令牌互不替代：`ADMIN_TOKEN` 不能用于 ingest；`edgeToken` 不能用于 admin/demo（当设置了 `ADMIN_TOKEN` 时）。

### 1.3 CORS

- 当请求带 `Origin` 且满足以下任一条件时，响应 `Access-Control-Allow-Origin: <Origin>`、`Vary: Origin`，并允许 `Content-Type, Authorization, x-edge-token, x-admin-token, Last-Event-ID` 头、`GET,POST,OPTIONS` 方法：
  - `site.demo=true` 或 `NODE_ENV !== 'production'`（开发/演示：任意来源）；
  - 本地来源：`http(s)://localhost[:port]`、`http(s)://127.0.0.1[:port]`、`http(s)://[::1][:port]`；
  - 与 `pipeline.server.publicUrl` 同源。
- `OPTIONS` 预检返回 204。WS 不做 Origin 拦截。
- 生产（`NODE_ENV=production` 且 `site.demo=false`）仅允许本地来源与 publicUrl 同源。

### 1.4 安全与限制

- `x-powered-by` 关闭；响应带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`。
- 静态服务只读 `<项目根>/dist`；SPA fallback 仅对 `Accept` 含 `text/html` 的 GET 深路径；`/api/*` 未知路径始终 JSON 404（不会被 SPA fallback 吞掉）。
- `sqliteFile` 仅允许安全文件名（禁止路径分隔符/`..`）；SQL 全部参数化；告警 id 不做文件访问。
- 应用级请求体上限 1MB；ingest 单批最多 **2000** 条事件；ingest 遥测数组无硬上限（受 1MB 限制）。

---

## 2. 接口总览

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/health` | 健康检查 |
| GET | `/api/bootstrap` | 首屏聚合：site、devices（含 profile）、活跃告警、指标、遥测、配置版本 |
| GET | `/api/site` | 站点配置（site/floors/cameras/zones/scenarios）+ configVersion |
| GET | `/api/state` | 实时状态（告警、指标、遥测、seq、epoch、mode） |
| GET | `/api/metrics` | 指标（alarms/site/link）与当前 seq |
| GET | `/api/alarms` | 告警列表（`status=active|all`、`limit`、`deviceId`、`code`、`severity`） |
| GET | `/api/alarms/:id` | 单个告警（含已恢复历史） |
| POST | `/api/alarms/:id/ack` | 确认告警（`{operator?,note?}`） |
| POST | `/api/alarms/:id/clear` | 人工复位（`{operator?,note?}`） |
| POST | `/api/ingest/events` | 边缘事件接入（edge token；单条 / `{events:[]}` / 数组） |
| POST | `/api/ingest/telemetry` | 真实遥测覆盖（edge token；非 simulator 模式生效） |
| POST | `/api/admin/reload` | 配置热重载 |
| POST | `/api/demo/scenario` | 演练动作（见 §4） |
| GET | `/api/audit` | 审计日志（`limit` 默认 50，最大 500） |
| GET | `/api/locations/detail?gang&rowNo&xPos&yPos&depth` | **WCS 库位详情（按坐标）**：状态、托盘、物料 |
| GET | `/api/locations/slot?rackId&bay&level` | **WCS 库位详情（按三维货位）**：`rackId=R-R04-2`、`bay 0..97`、`level 0..8` |
| GET | `/api/locations/:locId` | **WCS 库位详情（按 locId 主键）** |
| GET | `/api/pallets/conveyor` | **WCS 输送线上托盘**（当前位置 → 下一位置） |
| GET | `/api/pallets/:palletId/info` | **WCS 托盘业务信息**（托盘码 / 目标位 / 订单 / 任务） |
| GET | `/api/pallets/:palletId/location` | **WCS 托盘所在库位信息**（库位编码 / 事务状态 / 任务） |
| GET | `/api/visu/status` | WCS 数据接入状态（轮询统计 / 货位快照 / 详情缓存） |
| GET | `/api/stream` | SSE 兜底推送 |
| WS | `/ws`（可配 `push.wsPath`） | WebSocket 主推送通道 |
| GET | `/`、`/index.html`、`/assets/*`、深路径 SPA | 生产静态资源（`dist/`） |

> 另：`GET /api/health` 返回 `status: "ok"`；`GET /api/metrics` 与 bootstrap/state/WS `metrics` 同源。不存在 `/api/commands` 等旧式命令接口；控制面即 ack/clear 与 demo/scenario。

---

## 3. 查询类接口

### 3.1 `GET /api/health`

```json
{ "code": 200, "msg": "ok", "data": {
  "status": "ok", "mode": "simulator", "uptimeSeconds": 42, "wsClients": 1, "seq": 128,
  "configVersion": "75e61c422770ceb6", "epoch": "0f660ac2-…", "paused": false,
  "linkConnected": true, "sseClients": 0
}}
```

| 字段 | 说明 |
|------|------|
| `status` | `"ok"`（进程存活即 ok；数据源连接状态看 `linkConnected`） |
| `mode` | `simulator | http | mqtt | redis-streams` |
| `uptimeSeconds` | 运行时启动至今秒数 |
| `wsClients` | 当前 OPEN 的 WS 连接数 |
| `seq` | 当前全局序号 |
| `configVersion` | 配置内容哈希（16 hex） |
| `epoch` | 数据库纪元 uuid（同库重启不变） |
| `paused` | 是否处于演练链路暂停（`pause-link`） |
| `linkConnected` | 传输连接：simulator/http 恒 true；mqtt/redis 取决连接状态 |
| `sseClients` | SSE 连接数（扩展字段） |

curl：
```bash
curl -s http://127.0.0.1:8787/api/health
```

### 3.2 `GET /api/bootstrap`（首屏一次拿齐）

```json
{ "code": 200, "msg": "ok", "data": {
  "site": { "site": {…}, "floors":[…], "cameras":[…], "zones":[…], "scenarios":[…] },
  "devices": [ { "id":"UL03", "name":"3 号堆垛机", "type":"stacker", "floor":"1F", "zone":"A 区 · 03 巷道",
                 "sceneNode":"UL03", "profile":"stacker", "profileName":"stacker", "plc":"PLC-SRM-01",
                 "priority":1, "description":"…", "enabled":true,
                 "alarmProfile":[ {"code":"20","label":"短叉出叉超时","severity":"critical","advice":"…"} ] } ],
  "alarms": [ /* 当前未恢复（active + acknowledged）的 AlarmRecord[]，按 severity→raisedAt 排序 */ ],
  "activeIds": ["<未恢复告警 id>", "…"],
  "metrics": {
    "alarms": { "active":2, "critical":1, "warning":1, "info":0, "acknowledged":0, "clearedToday":0, "raisedToday":2, "mttrSeconds":0 },
    "site":   { "positionsTotal":42336, "palletsStored":13820, "occupancyPct":32.6, "inboundToday":1260, "outboundToday":1120, "throughputPerHour":86, "craneRunning":10, "craneTotal":12, "agvActive":20, "agvTotal":146, "armWorking":7, "armTotal":8, "conveyorRunning":620, "conveyorTotal":740, "alarmFreeMinutes":0 },
    "link":   { "connected":true, "mode":"simulator", "transportLabel":"内置演练模拟器", "edgeLatencyMs":12, "eventsPerMinute":2, "lastEventAt":"…", "lastSeq":29, "duplicatesDropped":0, "outOfOrderHandled":0, "replayedEvents":0, "wsClients":0, "uptimeSeconds":42, "bufferDepth":2, "bufferCapacity":4000, "paused":false }
  },
  "telemetry": { "cranes":[…], "agvs":[…], "arms":[…], "conveyors":[…], "conveyorPhase":0.31, "ts":"…", "synthetic":true },
  "configVersion": "75e61c422770ceb6", "serverTime": "…", "seq": 29,
  "epoch": "…", "mode": "simulator"
}}
```

**字段说明（前端集成重点）：**

- `site`：`site.yaml` 的**原样回传**（含 `site/floors/cameras/zones/scenarios`；`scenarios` 用于演练面板）。`/api/site` 返回相同内容 + `configVersion`。
- `devices`：`DeviceConfig` + 解析后的 `alarmProfile`（该设备 profile 的告警字典数组）、`profileName`、`enabled`。`profile` 保留原字符串名（或回退为解析到的 profile 名）。前端可据此渲染「该设备可能的告警」。
- `alarms`：**当前未恢复**告警（`status` 为 `active` 或 `acknowledged`）；不包含 `cleared` 历史。`/api/alarms?status=all` 才包含历史。
- `activeIds`：与 `alarms` 一一对应的 id 列表（未恢复告警 id；用于大屏快速高亮）。
- `metrics.alarms`：`active` = 未恢复总数（= `active + acknowledged` 口径）；`critical/warning/info` 为未恢复中按 severity 分组；`acknowledged` 是未恢复中已确认数量；`raisedToday` = 今日新建实例数；`clearedToday` = 今日已恢复（当前仍为 cleared 且 clearedAt 在今日）；`mttrSeconds` = 今日已恢复实例平均 (clearedAt−raisedAt) 秒（一位小数）。按站点时区（`site.timezone`，默认 Asia/Shanghai）计算「今日」。
- `metrics.site`：总量与三维布局一致：`positionsTotal=42336`、`craneTotal=12`、`armTotal=8`、`agvTotal=146`、`conveyorTotal=740`。`palletsStored` 初始约 13784，`occupancyPct = round(palletsStored / positionsTotal × 100, 1)`（约 32.6，动态；原 21,600 分母已按 DWG 货架尺寸修正）。演示模式：`craneRunning∈[8,11]`、`armWorking∈[6,8]`、`agvActive∈[12,24]`、`conveyorRunning∈[580,660]`，由当前遥测/波动驱动；`inboundToday`≈1248、`outboundToday`≈1106、`throughputPerHour`≈86（小幅波动，演示估算）。真实模式：running 数为 ingest 遥测中 running 的已接入设备数；库存/出入库/吞吐仍为演示估算（未接 WMS）。`alarmFreeMinutes`：有活跃告警时为 0；否则为距最近一次 cleared（无则距进程启动）的整分钟数。
- `telemetry`：见 §3.6。
- `seq`：本次响应对应的当前全局序号（不是新的 WS 消息，不分配 seq）；`serverTime` 为响应时间。
- 首屏之后前端只需 WS；重连/超界时用新的 `snapshot` 或重新 bootstrap 重建。

curl：
```bash
curl -s http://127.0.0.1:8787/api/bootstrap | jq '.data | {alarms:(.alarms|length), devices:(.devices|length), seq, configVersion}'
```

### 3.3 `GET /api/site`

`data` = `{ site, floors, cameras, zones, scenarios, configVersion }`（即 `site.yaml` 全部内容 + configVersion）。

### 3.4 `GET /api/state`

```json
{ "data": {
  "seq": 29, "serverTime": "…", "epoch": "…", "mode": "simulator", "configVersion": "…",
  "alarms": [AlarmRecord…], "activeIds": ["…"],
  "metrics": { "alarms": {…}, "site": {…}, "link": {…} },
  "telemetry": {…}
}}
```

与 bootstrap 相同的告警/指标/遥测，不含 site/devices。`seq` 为响应时当前序号（两次请求间定时推送会推进 seq，因此不保证与之前 bootstrap 的 seq 相等；`metrics.link.lastSeq` 与本响应 `seq` 同一时刻）。

### 3.5 `GET /api/metrics`

```json
{ "data": { "ts": "…", "seq": 128, "alarms": {…AlarmMetrics}, "site": {…SiteMetrics}, "link": {…LinkMetrics} } }
```

字段口径同 bootstrap。适合轻量轮询/监控采集（**不是**前端实时主通道）。

### 3.6 遥测 `telemetry`（`TelemetrySnapshot`）

```json
{
  "cranes": [ { "id":"UL01", "x":34.8, "lift":9.2, "fork":0.12, "load":true, "moving":true, "velocity":1.8, "state":"running", "aisle":1 } ],
  "agvs":   [ { "id":"404", "x":-11.2, "z":-65.6, "yaw":0, "y":0, "load":false, "state":"running", "battery":86.4, "speed":0.3 } ],
  "arms":   [ { "id":"PL31", "phase":0.42, "state":"running", "cycles":4350 } ],
  "conveyors": [ { "floor":"1F", "running":true, "speed":1.0, "phase":0.33 } ],
  "conveyorPhase": 0.31, "ts": "2026-…Z", "synthetic": true
}
```

- **演示（simulator）模式**：`synthetic=true`；由 `devices.yaml` 生成确定性运动：
  - `cranes`：12 台（`devices.yaml` 的 stacker）。`x ∈ [8.2, 61.4]` m 往返、`lift ∈ [1.0, 17.5]` m、`fork ∈ [-0.9, 0.9]` m、`load/moving/velocity/state/aisle`；`state='alarm'` 当该设备有活跃告警（此时 `moving=false, velocity=0`）；在行程两端约 30% 时间 idle（`state='idle'`）。
  - `agvs`：22 台（`devices.yaml` 的 agv）。每台在安全走廊内**锚点附近小幅往返**（不跨整层）：1F `x∈[-18.4,-3.6] / z∈[-65.6,-13.1]`；2F `x∈[-20.5,-11.5] / z∈[-63.7,58.8]`；3F `x∈[131.6,196.4] / z∈[44.8,57.2]`（均在约定安全范围 1F x[-20,-2],z[-70,-8]；2F x[-22,-10],z[-75,60]；3F x[126,202],z[44,58] 内）。**`y` = 楼面标高 0 / 6 / 12**（不含模型贴地偏移；前端若用布局楼层放置应忽略 y 或直接使用）。z 为固定车道，不交叉。`state∈running|idle|charging|alarm`；告警时 `alarm`。
  - `arms`：8 台；`phase∈[0,1)` 循环；**`cycles` = 今日循环数**：按 `site.timezone` 当日 00:00 起从 0 递增（不是 Unix 纪元累计）；`state='alarm'` 当告警。
  - `conveyors`：按楼层汇总（1F/2F/3F 各一条）：某楼层有输送机活跃告警时该层 `running=false, speed=0`；否则波动速度/相位。
- **非 simulator 模式**：不生成演示运动；返回 `POST /api/ingest/telemetry` 的最新覆盖（`synthetic=false`），未收到时各数组为空、`conveyorPhase=0`。`/api/ingest/telemetry` 支持只传部分数组（未传数组沿用上次覆盖值）；`ts`/`conveyorPhase` 可选。simulator 模式下覆盖会被保存但**不生效**（`applied=false`），切到真实模式后可用。
- WS `telemetry` 消息的 `delta` 字段承载**全量紧凑快照**（每次包含全部 cranes/agvs/arms/conveyors；名字沿用协议 `delta`），前端整体替换即可。推送频率 `push.telemetryHz`（默认 4Hz）。
- `metrics.site` 的 running/active 数：演示模式由遥测状态驱动并约束在上述区间；真实模式直接统计覆盖中 running 的已接入设备。`link.wsClients` 仅统计 WS（不含 SSE）。

### 3.7 `GET /api/alarms`

查询参数：

| 参数 | 默认 | 说明 |
|------|------|------|
| `status` | `active` | `active` = 未恢复（active + acknowledged）；`all` = 含 cleared 历史 |
| `limit` | 100 | 1..500 整数；非法 → 400 |
| `deviceId` | — | 精确匹配设备 id |
| `code` | — | 精确匹配告警码 |
| `severity` | — | `critical | warning | info`；非法 → 400 |

`data` 为 `AlarmRecord[]`：
- `status=active` 排序：严重度（critical→warning→info）→ `raisedAt` 倒序。
- `status=all` 排序：未恢复在前（同样按严重度/触发时间），已恢复按 `clearedAt` 倒序在后。
- 单条长度受 `retentionDays` 限制；活跃告警永久保留。

`AlarmRecord` 字段（严格按 `shared/protocol.ts`，以下为实际会出现的键）：
```json
{
  "id": "7d0c…-uuid", "eventId": "边缘/模拟器事件 id", "deviceId": "UL03", "deviceName": "3 号堆垛机",
  "deviceType": "stacker", "floor": "1F", "zone": "A 区 · 03 巷道", "code": "20",
  "label": "短叉出叉超时", "severity": "critical", "status": "active",
  "raisedAt": "2026-…Z", "updatedAt": "2026-…Z",
  "source": "s7", "sourceTs": "2026-…Z",
  "advice": "检查货叉限位开关、…", "location": "一层 · A 区 · 03 巷道",
  "repeatCount": 0, "seq": 123
}
```
- 可选键：`clearedAt`（cleared 后）、`ackedAt`/`ackedBy`（ack 后）；`advice`/`location` 通常存在（兜底告警也有 advice/location）。
- `source ∈ simulator|s7|lothar|http|mqtt|replay`（边缘事件自带 source 优先；HTTP ingest 未带时默认 `http`，MQTT 默认 `mqtt`，演练/模拟器为 `simulator`，Redis Streams 未带时 `http`）。
- `raisedAt` = 首次触发实例的事件时间（sourceTs；缺失用服务端时间）；`clearedAt` = cleared 事件时间（人工复位=当前时间；换码取代=新 raised 事件时间）；`updatedAt` = 最近一次状态/重复处理的服务端墙钟时间。
- `repeatCount` = 同实例被合并的重复 raised 次数（首次触发为 0；复燃 restored 也 +1）。
- **未知设备兜底**：`deviceName="未知设备 <deviceId>"`；`deviceType` 按 code 前缀推断（SRM→stacker、CONV→conveyor、ARM→arm、LIFT→lift、WRAP→wrapper、AGV→agv，否则 conveyor）；`floor="1F"`、`zone="未登记区域"`、`location="一层 · 未登记区域（<类型中文>）"`；`label=事件 label ?? 未登记告警 <code>`（若全局字典有该 code 则沿用其文案/severity）；`severity` 未知时 `warning`。
- 已重建实例的 `id` 在复燃时保持不变；换码/超时复燃产生新 `id`。

curl：
```bash
curl -s "http://127.0.0.1:8787/api/alarms?status=active&limit=100" | jq '.data[] | {id,deviceId,code,label,status,repeatCount}'
curl -s "http://127.0.0.1:8787/api/alarms?status=all&deviceId=UL03&severity=critical"
```

### 3.8 `GET /api/alarms/:id`

`data` = 单条 `AlarmRecord`（含 cleared 历史）；不存在 → 404 信封。

### 3.9 `POST /api/alarms/:id/ack`

请求体（可空 `{}`）：`{ "operator"?: "李工", "note"?: "已到现场确认" }`（`operator` 默认 `控制台`，最长 64；`note` 最长 500）。

- `active → acknowledged`：返回更新后的 `AlarmRecord`（`data` 直接是 record）；广播 WS `alarm op=acknowledged`；立即广播 `metrics`；写入 `audit_log(action=ack)`。
- 已 `acknowledged`：幂等，返回原记录（`ackedAt` 不变），不再广播/不触发 metrics，追加审计（`detail.noop=true`）。
- 已 `cleared` → **409**；不存在 → **404**；`alarm.allowAck=false` → **403**。
- 请求体非对象/数组 → 400。

```bash
curl -s -X POST http://127.0.0.1:8787/api/alarms/<id>/ack \
  -H 'Content-Type: application/json' -d '{"operator":"李工","note":"已到现场确认"}'
```

### 3.10 `POST /api/alarms/:id/clear`（人工复位）

请求体 `{ "operator"?: "张工", "note"?: "现场复位完成" }`。

- 将实例标为 `cleared`（`clearedAt=now`，`clearedBy` 不在协议中，记录于审计）；返回更新后的 `AlarmRecord`；广播 WS `alarm op=cleared` + 立即 `metrics`；写审计（`action=clear`）；并通知模拟器结束该故障（不会立刻再 raised）。
- 已 `cleared` → **409**；不存在 → **404**；`allowAck=false` → **403**。
- 复燃窗口（`clearDebounceMs`）内若网关/模拟器再次上报同码 raised（sourceTs 不早于当前）→ 恢复原实例（`op=restored`）；更早的迟到 raised 被忽略。超过窗口 → 新实例。

> ⚠️ **真实 PLC 模式（`source.mode != simulator`）语义**：`clear` 只是**本地关闭/归档**本系统告警，不会向 PLC 写复位命令，也不会清除 PLC 的告警位；若现场未复位，网关重启 reassert 或后续新抬升边沿后会再次上报。前端在非演练模式下把按钮显示为「本地关闭」并提示“现场未复位”。远程 PLC 复位需另行设计写入白名单与安全联锁，本项目未实现。

```bash
curl -s -X POST http://127.0.0.1:8787/api/alarms/<id>/clear \
  -H 'Content-Type: application/json' -d '{"operator":"张工","note":"现场复位完成"}'
```

### 3.11 `GET /api/audit`

查询 `limit`（默认 50，1..500；非法 → 400）。`data` 为按 `id` 倒序的审计数组：

```json
{ "id": 3, "ts": "…", "tsMs": 1797907…, "action": "clear", "alarmId": "…", "deviceId": "UL03",
  "code": "20", "operator": "张工", "note": "现场复位完成", "detail": { "status":"cleared", "seq":67, "manual":true } }
```

`action` 取值：`ack`、`clear`、`demo.trigger`、`demo.clear`、`demo.burst`、`demo.reset`、`demo.pause-link`、`demo.resume-link`、`demo.replay`、`demo.duplicate`、`demo.out-of-order`。`detail` 已解析为对象（解析失败时为原始字符串）。

---

## 3A. 库位 / 托盘查询（WCS 只读接入）

> 数据源：既有 WCS 后端（`hengan_cq_wcs_backend`）的 `/visu/visual3d/*` 只读接口，**不修改 WCS 任何代码、不提供任何写回接口**（`PUT /visu/visual3d/pallets/{id}/location` 未接）。
> 全部 WCS 细节（baseUrl、端点、字段映射、坐标范围、状态字典、坐标↔排位映射、轮询/缓存周期）在独立配置文件 [`config/visu.yaml`](../config/visu.yaml)，适配器 `server/sources/visu-source.ts` 不含硬编码的 URL/字段/范围。
> `visu.yaml` 的 `enabled: true` 时，**即使 `source.mode=simulator`（演练告警）也会拉真实 WCS 货位**——告警数据源与库位数据源解耦。

### 3A.1 货位占用快照 `SiteInventory`

`GET /api/bootstrap` 的 `inventory`、WS `snapshot.inventory`、WS/SSE `inventory` 消息都是同一结构（`/api/state` 不含 inventory，用 `/api/bootstrap` 或 WS snapshot）：

```json
{ "racks": [ { "id":"R-R01-1", "aisle":1, "total":882, "occupied":58, "bits":"<base64 位图>" }, … 48 条 ],
  "positionsTotal":42336, "palletsStored":22732, "occupancyPct":53.7,
  "updatedAt":"2026-12-25T…Z", "stale":false }
```

- 数据源：`getLocView`（`v_le_with_location`，**托盘驱动**，只含有托盘的 BIN 库位）。按 `loc_id` 去重后聚合成 48 排位图。
- 只统计 `loc_type='BIN'` 且坐标在 `visu.yaml inventory.ranges` 内（`gang 1..12, rowno 1..24, depth 1..2, xpos 1..98, ypos 1..9`）、`le_type ∈ countTypes` 的行；真实库 `xpos=99/100` 的 125 行、`le_type=DEFAULT` 会被丢弃。
- 位图位序：`idx = level * baysPerRow + bay`，`bay=xpos-1`，`level=ypos-1`，`idx 0 → byte0 bit0`；与 `src/three/buildRacks.ts` 的 `decodeInventory/isBitSet` 严格对称。`total = baysPerRow * levels = 882`。
- 坐标→排位（`visu.yaml rackMap`）：`rowno` 全局 1..24，每巷 2 个业务排（奇=南，偶=北）；`depth 1`=靠巷道 inner，`depth 2`=外侧 outer；南 inner→slot 2、南 outer→slot 1、北 inner→slot 3、北 outer→slot 4。即 `rackId = R-R{gang:02}-{slot}`。
- **实测（hengan_cq）**：`v_le_with_location` 22,858 行 / 22,857 loc；过滤后 **22,732 占用 / 42,336 = 53.7%**（每巷占用：1:2932 2:1431 3:2777 4:1614 5:2325 6:2384 7:1754 8:1996 9:1552 10:1518 11:1237 12:1212）。
- `stale=true` 且 `racks=[]`：WCS 不可达/未加载完成；前端 `decodeInventory` 回退演示填充率。已有旧快照时刷新失败仍保留旧快照（不置 stale）。
- WS `inventory` 消息：`{type:'inventory', seq, ts, inventory}`，每次成功刷新后广播（可丢、不进重放缓冲）；前端 `applyInventory` 更新，`WarehouseScene` 仅当位图内容变化才重建 racks/loads。

### 3A.2 `GET /api/locations/detail`（按坐标）

查询参数（全部必填、整数、范围来自 `visu.yaml`）：`gang` 1..12、`rowNo` 1..24、`xPos` 1..98、`yPos` 1..9、`depth` 1..2。**请求参数名是驼峰 `rowNo/xPos/yPos`**（WCS `LocCoordinateQuery` 的字段名）。**响应里坐标的 JSON 键名以真实 WCS 为准**：实测 `getLocViewDetailByLocId` 返回 `rowNo` + 小写 `xpos/ypos`（Lombok `getXPos()/getYPos()` 被 Jackson 默认命名成 `xpos/ypos`，没有 `@JsonProperty`）；本服务 `LocationDetail` 统一输出 `rowNo/xPos/yPos` 三个驼峰字段（兼容两种输入大小写）。`getLocView` 行则是 `rowno/xpos/ypos` 全小写。。

`data`（`LocationDetail`，WCS `LocViewDetailVo` 原值 + 字典翻译）：

```json
{ "locId":"1023604", "locCode":"R0110010101", "locType":"BIN",
  "locStatus":"AVAILABLE", "locBusinessStatus":"IN_AND_OUT", "objectState":null,
  "gang":1, "rowNo":1, "xPos":1, "yPos":1, "depth":1,
  "occupied":true,
  "pallets":[ { "leId":"2125743905697091584", "palletCode":"6115015519", "leType":"PRODUCT_PALLET",
                "storageTime":null,
                "materials":[ { "materialId":"1022308", "materialCode":"ADA01030", "materialName":"ADA01030",
                                "specifications":null, "uom":null, "qty":80, "receiveTime":"2026-11-26 10:39:54" } ] } ],
  "locStatusLabel":"可用", "locBusinessStatusLabel":"可入可出", "fetchedAt":"…" }
```

- 一个库位可挂多个托盘（真实库 `loc_id=1030193` 同时有 EMPTY_PALLET + PRODUCT_PALLET），`pallets[]` 原样返回全部；`occupied = pallets.length>0`。
- **空库位也能查**（`v_loc_stock_summary` 覆盖全部 43,201 BIN）：`occupied:false, pallets:[]`，`locStatus` 仍为 `AVAILABLE` 或 `LOCKED`（真实库：LOCKED 有 786 个库位）。
- `storage_time` 在真实库 `v_loc_stock_summary` 全部为 NULL（WCS 视图本身如此），所以 `storageTime:null` 是真实值，不是解析丢失；`receiveTime` 有值。
- WCS `R.fail`（msg 含“库位不存在/不是 BIN”）→ 本服务 **404**；WCS 不可达/HTTP 错误 → **502**；`visu.yaml enabled=false` → **503**；参数非法 → **400**。
- 其他坐标查询：`GET /api/locations/slot?rackId=R-R01-2&bay=0&level=0`（由后端按 `rackMap` 换算坐标，前端点击货箱用这个）；`GET /api/locations/:locId` 按主键查。两者返回同结构。
- 5s 短 TTL 缓存（`visu.yaml schedule.detailCacheMs`）；`/api/locations/slot` 与 `/api/locations/detail` 支持 `?fresh=1` 跳过缓存（面板「刷新」按钮用）。

### 3A.3 托盘接口

- `GET /api/pallets/conveyor` → `ConveyorPallet[]`：`{id, leType, leLocationCode, leLocation, leNextCode, leNext}`（`getPalletDetail`，只返回**不在 BIN 库位**的输送线托盘；真实库 1,924 条，旧接口曾返回 2.4 万条）。
- `GET /api/pallets/:palletId/info` → `PalletInfo`：`{id, palletCode, currentLocation, desLocation, orderNo, orderLine, businessType, currentRelatedTask, relatedTaskStatus}`。
- `GET /api/pallets/:palletId/location` → `PalletLocationInfo`：`{id, palletCode, leNumber, stockStatus, desLocation, orderNo, orderLine, currentRelatedTask, relatedTaskStatus}`。
- `palletId` 为 WCS 数字主键（字符串，避免 JS 精度丢失）；不存在 → 404。

### 3A.4 `GET /api/visu/status`

`{ mode, active, stats: { connected, lastPollAtMs, lastPollOk, lastError, pollCount, failureCount, raisedCount, clearedCount, activeAlarms, inventoryLoadedAtMs, inventoryStale, inventoryPallets, detailOkCount, detailErrorCount, detailNotFoundCount, detailCacheHits } | null }`。

### 3A.5 配置（`config/visu.yaml`）

| 段 | 说明 |
|---|---|
| `enabled` | 库位/托盘接入独立开关（与 `source.mode` 解耦） |
| `baseUrl` / `timeoutMs` / `authorization` | WCS 根地址（默认 `http://127.0.0.1:8080`）、超时、可选鉴权头 |
| `schedule` | `alarmPollMs`、`inventoryRefreshMs`、`detailCacheMs`、`inventoryTimeoutMs`（全量 getLocView 独立长超时，默认 120000；真实 WCS 实测约 37–39s / 5.7MB，不能沿用 timeoutMs=5s） |
| `endpoints` | 7 个只读接口路径（alarmCurrent、locView、locDetailById、locDetailByCoord、palletDetail、palletInfo、palletLocationInfo） |
| `inventory.countTypes` / `ranges` / `fields` / `dictionary` | 计入占用的托盘类型、坐标范围、WCS 字段名→内部字段、状态字典（中文字段） |
| `rackMap` | `rowsPerAisle/baysPerRow/levels` 与 `sideSlots`（南/北 × inner/outer → slot 号） |

环境变量覆盖：`VISU_ENABLED`、`VISU_BASE_URL`、`VISU_POLL_MS`、`VISU_TIMEOUT_MS`、`VISU_INVENTORY_REFRESH_MS`、`VISU_INVENTORY_TIMEOUT_MS`、`VISU_AUTHORIZATION`。修改 `visu.yaml` 后 `POST /api/admin/reload` 返回 `restartRequired: ["visu"]`（需重启生效）。

---

## 4. 接入：`POST /api/ingest/events`

- 鉴权：`x-edge-token` / `Authorization: Bearer`（edgeToken）；失败 401。
- 请求体三种形态均可：
  1. 单条 `AlarmEventInput`：`{ "eventId":"…", "deviceId":"UL03", "code":"20", "state":"raised", "sourceTs": 1797907… }`
  2. `{ "events": [ AlarmEventInput, … ] }`（网关批量格式）
  3. 数组 `[ AlarmEventInput, … ]`
  - 兼容 `{ "event": {…} }` 仅用于 MQTT/Redis 解析（HTTP 也经 `extractRawEvents` 支持单事件/数组/`events`；`{event:…}` 不在 HTTP 支持范围，请使用上述三种）。
- 单批最多 2000 条；超出 → 400。体积上限 1MB。
- `AlarmEventInput` 字段（校验规则）：

| 字段 | 必填 | 规则 |
|------|------|------|
| `eventId` | 建议（缺失则服务端生成 `srv-<uuid>`，失去跨重试幂等） | 非空字符串/数字，≤128 字符；重复即幂等丢弃 |
| `deviceId` | ✅ | 非空字符串/数字，≤128；未知设备允许（兜底） |
| `code` | ✅ | 非空字符串/数字（数字 129 会转 `"129"`），≤128；未知 code 允许（兜底/`ALM-*`） |
| `state` | ✅ | `"raised"` 或 `"cleared"` |
| `sourceTs` | 可选 | 毫秒时间戳、秒级时间戳（<1e11 乘 1000）、数字字符串或 ISO 字符串；缺失=服务端接收时间；≤0 或非法 → 该条 rejected；> 服务器未来 24h 钳制为当前时间 |
| `source` | 可选 | `simulator|s7|lothar|http|mqtt|replay`；非法 → rejected；未带默认 `http`（HTTP 接入） |
| `edgeSeq` | 可选 | 非负整数（同毫秒 tie-break）；非法 → rejected |
| `label` | 可选 | 字符串 ≤200；未知 code 时作为兜底标签（已知 code 仍以字典为准） |
| `value` | 可选 | string / number / boolean |
| `quality` | 可选 | `good|bad|uncertain` |

- **逐条校验**：非法事件不影响同批其它事件；错误列表 `errors[{index,eventId?,reason}]`，`index` 为该条在本次 `events` 数组中的下标。
- **响应**（HTTP 200，即使有 rejected/ignored）：

```json
{ "code": 200, "msg": "ok", "data": {
  "accepted": 2, "duplicates": 1, "rejected": 1,
  "errors": [ { "index": 2, "eventId": "bad-1", "reason": "code 必填" } ],
  "applied": 2, "ignored": 0, "emitted": 2, "queued": 0
}}
```

| 字段 | 含义 |
|------|------|
| `accepted` | 校验通过且**首次出现**（非重复 eventId）的事件数；包含被乱序忽略的 stale/noop，也包含暂停时入队的事件 |
| `duplicates` | eventId 已在 `processed_events` 中的重复事件数（幂等丢弃，不消耗 seq、不广播） |
| `rejected` | 校验失败/被拒绝的事件数；`errors` 逐条原因 |
| `errors[]` | `{index, eventId?, reason}` |
| `applied` | 实际改变状态的 accepted 事件数（新建、合并、恢复、清除、换码） |
| `ignored` | accepted 但未改变状态：`stale`（乱序被忽略）+ `noop`（无同码活跃实例的 cleared） |
| `emitted` | 本次产生的 WS/SSE 事实消息数（换码一条事件可发 2 条） |
| `queued` | 链路暂停（demo pause-link）期间进入待消费队列的事件数；此时 `applied/emitted=0`，后续 resume 时处理 |

- **语义**：`accepted = applied + ignored`（非暂停时）；`duplicates + accepted + rejected = 请求事件总数`。  
- 网关重试策略：HTTP 200 且 `code=200` 即可视为已持久化处理（包括 duplicates）；网络失败/非 200 → 保留 outbox 重试（同一 eventId）。`rejected>0` 时网关记录警告并移除该批（避免无限重试坏数据）。  
- 同批内重复 eventId：第一条生效，第二条计 duplicates。
- 认证失败（401）不会处理/写入任何事件。

curl：
```bash
TOKEN='ha-edge-2026-7Qm4v9K2xT8pL3nR6wZ1sB5cD0fG8hJ2'
# 单条
curl -s -X POST http://127.0.0.1:8787/api/ingest/events \
  -H "Content-Type: application/json" -H "x-edge-token: $TOKEN" \
  -d '{"eventId":"demo-evt-1","deviceId":"UL03","code":"20","state":"raised","source":"s7","sourceTs":'$(date +%s%3N)',"edgeSeq":1}'
# 批量
curl -s -X POST http://127.0.0.1:8787/api/ingest/events \
  -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN" \
  -d '{"events":[{"eventId":"demo-evt-2","deviceId":"CP33","code":"CONV-210","state":"raised","sourceTs":'$(date +%s%3N)'}]}'
# 重复发送同 eventId → duplicates=1
curl -s -X POST http://127.0.0.1:8787/api/ingest/events \
  -H "Content-Type: application/json" -H "x-edge-token: $TOKEN" \
  -d '{"eventId":"demo-evt-1","deviceId":"UL03","code":"20","state":"raised"}'
```

> `scripts/edge-sim.ts` 自动执行 raised → 重复 → cleared → 重复 → 迟到 raised 全流程并断言；`gateway/index.ts` 与 `--simulate` 使用同一协议。

### 4.1 `POST /api/ingest/telemetry`

- 鉴权：edgeToken（同上）。
- 请求体：`TelemetrySnapshot` 的部分/全部数组（或 `{telemetry:{…}}`）：`cranes?`、`agvs?`、`arms?`、`conveyors?`、`conveyorPhase?`、`ts?`；至少包含其中一个字段。结构按协议校验（如 cranes 项需 `id,x,lift,fork,load,moving,velocity,state,aisle`；agvs 项 `id,x,z,yaw,y,load,state,battery,speed`；arms `id,phase,state,cycles`；conveyors `floor,running,speed,phase`），非法 → 400 并给出字段路径。
- 效果：非 simulator 模式写入内存覆盖并立即在 `/api/state`、bootstrap、WS telemetry 中生效（`synthetic=false`）；只传部分数组时未传数组沿用上次覆盖值。**simulator 模式**：覆盖被保存但 `applied=false`，遥测仍为演示数据（切到真实模式后生效；或重启后失效——覆盖为内存态）。
- 响应：
```json
{ "data": { "accepted": true, "applied": true, "mode": "http", "note": "真实遥测覆盖已更新",
            "counts": { "cranes": 12, "agvs": 22, "arms": 8, "conveyors": 3 }, "ts": "…" } }
```
- 遥测是**可丢高频数据**：不持久化、不重放、慢客户端会被跳过；重启/切模式会清空覆盖。

```bash
curl -s -X POST http://127.0.0.1:8787/api/ingest/telemetry \
  -H "Content-Type: application/json" -H "x-edge-token: $TOKEN" \
  -d '{"cranes":[{"id":"UL01","x":30,"lift":8,"fork":0,"load":false,"moving":true,"velocity":1.2,"state":"running","aisle":1}],"conveyorPhase":0.4}'
```

---

## 5. 管理 / 演练

### 5.1 `POST /api/admin/reload`

- 鉴权：`ADMIN_TOKEN`（若设置）。无请求体。
- 重新读取并校验 `config/*.yaml`。成功 → 200：
```json
{ "data": {
  "configVersion": "新哈希", "configVersionBefore": "旧哈希", "devices": 54, "scenarios": 7,
  "applied": ["site","devices","alarm"], "restartRequired": [],
  "warnings": []
}}
```
- 热生效：`site/devices/plcs/alarm.*/push.telemetryHz|metricsHz|heartbeatMs|replayBufferSize/source.edgeToken`；需重启（本次保留旧运行值并列入 `restartRequired`）：`source.mode`、`source.mqtt`、`source.redis`、`server.*`、`storage.*`、`push.wsPath`。`warnings` 为 `RESTART_REQUIRED` 等。
- 成功后广播 WS/SSE `config.reloaded{seq,ts,configVersion,devices}`（入环形缓冲）+ 一条 `metrics`；已有告警记录保留触发时字段（不回溯改写），新告警用新字典。
- 校验失败 → **400**（`msg` 含字段级原因），**旧配置与运行态保持不变**。
- 不写 `config/` 目录。

```bash
curl -s -X POST http://127.0.0.1:8787/api/admin/reload
# 设置 ADMIN_TOKEN 时：
curl -s -X POST http://127.0.0.1:8787/api/admin/reload -H "x-admin-token: $ADMIN_TOKEN"
```

### 5.2 `POST /api/demo/scenario`

- 守卫：`site.demo=true` 或 `source.mode=simulator`，否则 **403**；设置 `ADMIN_TOKEN` 时还需管理令牌（401）。
- 请求体：`{ "action": "...", "deviceId"?: "...", "code"?: "...", "scenarioId"?: "...", "operator"?: "...", "note"?: "...", "count"?: 4 }`
- `action` 可选：`trigger | clear | burst | reset | pause-link | resume-link | replay | duplicate | out-of-order`；非法 → 400（`msg` 列出可选值）。未知 `scenarioId` → 404；无目标可清 → 404。
- 所有动作写 `audit_log`；返回 `data.action` 与动作相关字段（见下表）。

| action | 请求要点 | 响应 `data` 关键字段 |
|--------|---------|---------------------|
| `trigger` | 无参数=自动挑未占用场景；或 `scenarioId`；或 `deviceId`(+`code`；缺 code 用该设备 profile 首个告警码，未知设备→`ALM-001`) | `{action:'trigger', record, alarm(=record), event:{eventId,deviceId,code,state,source:'simulator',sourceTs,edgeSeq}, queued, merged, autoClearInMs, ingest}`。暂停时 `record=null, queued=true`。同码已活跃→`merged=true, repeatCount+1`（不重置自动恢复定时器）。未知设备走兜底。 |
| `clear` | `scenarioId` 或 `deviceId`(+`code`)；都不给=最近一条活跃告警 | `{action:'clear', record, alarm, event, queued, ingest}`；无匹配 → 404；自动取消该故障自动恢复定时器 |
| `burst` | `count?`（1..6，默认 4） | `{action:'burst', records:[…], events:[…], queued}`；优先不同设备/场景 |
| `reset` | — | `{action:'reset', cleared:<数量>, records:[…], discardedQueued:<丢弃的暂停队列数>}`；清空活跃告警、取消定时器、恢复链路并丢弃暂停队列；`autoSimulate=true` 时重新开始渐进演练（约 4s 后首条 warning） |
| `pause-link` | — | `{action:'pause-link', paused:true, alreadyPaused, queued}`；之后事件进入内存待消费队列（≤5000），不更新状态/不广播 alarm；广播 `demo.event kind=link.paused` |
| `resume-link` | — | `{action:'resume-link', paused:false, alreadyPaused, drained:{accepted,duplicates,rejected,errors,applied,ignored,emitted,queued}}`；FIFO 排空；广播 `demo.event kind=link.resumed` + metrics |
| `replay` | — | `{action:'replay', eventId, deviceId, code, state, duplicates, queued, deduplicated, result}`；重放最近一条已处理事件（同 eventId）→ `duplicates=1`，状态不变 |
| `duplicate` | — | `{action:'duplicate', alarmId, eventId, duplicates, queued, deduplicated, repeatCountBefore, repeatCountAfter, unchanged, result}`；无活跃告警时先自动 trigger 一条 |
| `out-of-order` | — | `{action:'out-of-order', alarmId, staleEventId, staleSourceTs, queued, ignored, applied, repeatCountBefore, repeatCountAfter, unchanged, result}`；无活跃时先 trigger 一条；发送 `sourceTs` 早 10s 的迟到 raised（新 eventId）→ `ignored=1, applied=0` |

> `trigger/clear/burst/reset` 的返回对象直接包含上述字段（`data.record` 即 `AlarmRecord`；`data.alarm` 为同值别名）。`autoClearInMs` 在 `autoClearMaxSeconds<=0` 或合并触发时为 `null`。`ingest` 为本次事件处理的 `IngestResult` 子集。

curl：
```bash
BASE=http://127.0.0.1:8787
# 触发（默认自动挑场景）
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"trigger"}'
# 指定场景 / 指定设备+码
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"trigger","scenarioId":"crane-fork"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"trigger","deviceId":"UL05","code":"37"}'
# 清除场景
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"clear","scenarioId":"crane-fork"}'
# 幂等/乱序/暂停/恢复/重置
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"duplicate"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"out-of-order"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"pause-link"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"trigger","scenarioId":"arm-servo"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"resume-link"}'
curl -s -X POST $BASE/api/demo/scenario -H 'Content-Type: application/json' -d '{"action":"reset"}'
```

---

## 6. WebSocket 协议（主推送通道）

- 地址：`ws://<host>:<port>/ws`（`pipeline.push.wsPath`，默认 `/ws`）；**不做 Origin 校验**；不要求子协议；消息为 UTF-8 JSON 文本（≤64KB 入站）。
- 服务端消息类型与 `shared/protocol.ts` 的 `ServerMessage` **完全一致**（`hello/snapshot/alarm/telemetry/metrics/config.reloaded/demo.event/resync.required/pong`）。
- 客户端消息（`ClientMessage`）：`{type:'hello', lastSeq?:number, client?:string}`、`{type:'resync'}`、`{type:'ping', ts:number}`。

### 6.1 连接与首包

| 客户端行为 | 服务端响应 |
|-----------|-----------|
| 连接 `/ws`（不带 lastSeq），随后 80ms 内不发 hello | 80ms 后：`hello`（`seq=s-1`）→ `snapshot`（`seq=s`，本次新分配） |
| 连接 `/ws` 后 80ms 内发 `hello{lastSeq:N}`（N 可续传） | `hello{seq:N}` → 重放 `seq>N` 的事实消息（不 snapshot） |
| 连接 `/ws` 后 80ms 内发 `hello{lastSeq:N}`（N 不可续传/0/越界） | `hello{seq=s-1}` → `snapshot{seq:s}` |
| 连接 `/ws?lastSeq=N`（优先于 hello，立即处理） | 同上（可续传则 hello+replay，否则 hello+snapshot） |
| 连接 `/ws?lastSeq=0` 或非数字/超界 | hello + snapshot |
| 已发首包后发 `hello` | 忽略（请用 `resync`） |
| `{type:'resync'}` | 新 `snapshot`（分配新 seq；不发 hello；`seq` 大于之前所有消息） |
| `{type:'ping', ts:123}` | `{type:'pong', ts:"ISO", echo:123}`（**不占 seq**） |
| 非法 JSON / 未知类型 | 忽略（协议未定义 error 消息） |

**关键序号规则**（前端只需记：每次收到的带 `seq` 消息都把 `lastSeq` 更新为该 `seq`，重连时带回）：
- 首连/回退 snapshot：`hello.seq = snapshot.seq − 1`；随后 telemetry/metrics 等递增。
- 续传：`hello.seq = 客户端 lastSeq`；重放消息 `seq > lastSeq` 且严格递增；之后新消息继续递增。
- 事实消息 `alarm`、`config.reloaded`、`demo.event`（以及预留的 `resync.required`）进环形缓冲、可重放；`telemetry`、`metrics`、`snapshot`、`pong` 不重放。
- 可续传判定：`1 ≤ lastSeq ≤ currentSeq` 且 `lastSeq ≥ max(baselineSeq, evictedUpToSeq)`。`baselineSeq` = 本进程启动时 DB 的 seq（服务重启后，早于它的 lastSeq 一律回退 snapshot，状态由 SQLite 的 snapshot 恢复）；`evictedUpToSeq` = 被环形缓冲淘汰的最大事实 seq。`lastSeq == currentSeq` 时：`hello{seq:currentSeq}`，无重放、无 snapshot，之后新事件正常到达。
- WS 心跳（协议层 ping/pong）每 `push.heartbeatMs`（默认 15s）：服务端发 ping，上一轮未 pong 的连接被 terminate；浏览器 `WebSocket` 自动回 pong。客户端可选应用层 `ping` 测量 RTT。
- 背压阈值：`bufferedAmount > 512KB` 跳过该客户端本轮 telemetry；`> 1MB` 跳过 metrics；alarm 始终保留；事实消息积压 `>16MB` 才断开该慢客户端。建议重连退避 0.5s→1s→2s→…≤10s（带抖动）。

`hello`：
```json
{ "type":"hello", "protocolVersion":1, "serverTime":"…", "epoch":"0f660ac2-…", "seq":70, "mode":"simulator" }
```
`snapshot`：
```json
{ "type":"snapshot", "seq":2, "serverTime":"…",
  "alarms":[AlarmRecord…（未恢复）], "activeIds":["…"],
  "metrics": { "alarms":{…}, "site":{…}, "link":{…} },
  "telemetry": {…全量遥测…}, "configVersion":"75e61c422770ceb6" }
```
`alarm`：
```json
{ "type":"alarm", "seq":65, "ts":"…", "op":"raised|updated|acknowledged|cleared|restored|suppressed", "record": AlarmRecord }
```
`updated` 说明：同码重复 raised 合并时，按 `repeatMergeMs` 节流广播；窗口内的重复不会逐条广播，但 `record.repeatCount` 在快照/查询中为累计值（前端若长时间只靠 WS，可在收到 `updated` 或重新 snapshot 时刷新 repeatCount；也可忽略 updated）。`restored`：同 id 重新 active、`clearedAt` 消失、ack 字段清空、`repeatCount+1`。

`telemetry`：
```json
{ "type":"telemetry", "seq":31, "ts":"…", "delta": { "cranes":[…], "agvs":[…], "arms":[…], "conveyors":[…], "conveyorPhase":0.31, "ts":"…", "synthetic":true } }
```
> `delta` 字段名为协议固定，但**内容为全量紧凑快照**（每次包含全部 cranes/agvs/arms/conveyors），前端整体替换运动状态即可。

`metrics`：
```json
{ "type":"metrics", "seq":30, "ts":"…", "alarms": {…}, "site": {…}, "link": {…} }
```
`config.reloaded`：
```json
{ "type":"config.reloaded", "seq":88, "ts":"…", "configVersion":"新哈希", "devices":54 }
```
`demo.event`：
```json
{ "type":"demo.event", "seq":90, "ts":"…", "kind":"link.paused|link.resumed|burst|reset", "detail":"…" }
```
`pong`：`{ "type":"pong", "ts":"…", "echo": 1734567890123 }`（`echo` 仅在请求 ping 带数字 ts 时出现）。
`resync.required`：协议预留，当前服务端不主动发送；客户端若收到，按「清空状态并重连/请求 snapshot」处理。

### 6.2 前端推荐处理流程

```text
open → 若本地有 lastSeq 则连 /ws?lastSeq=<lastSeq>（否则直接 /ws）
  on hello: 记录 epoch；若本地 epoch 不同 → 丢弃本地缓存（后续 snapshot 会覆盖）
             记录连接基线（不要用 hello.seq 覆盖已更大的 lastSeq）
  on snapshot: 用 snapshot 整体替换 alarms/activeIds/metrics/telemetry/configVersion；lastSeq = snapshot.seq
  on alarm:    upsert by record.id；若 op=cleared 且需要历史 → 移到历史列表/保留；lastSeq = max(lastSeq, msg.seq)
  on telemetry: 用 delta 整体替换运动遥测；lastSeq = max(lastSeq, msg.seq)
  on metrics:  替换 metrics；lastSeq = max(lastSeq, msg.seq)
  on config.reloaded: 记录新 configVersion；可重新 GET /api/bootstrap 或 /api/site 更新设备/场景
  on demo.event: 显示演练提示；lastSeq = max(lastSeq, msg.seq)
  on close: 指数退避重连，带 lastSeq；若服务端回 snapshot 则以 snapshot 为准
```
- 不要因为收到 `hello.seq` 小于本地 `lastSeq` 而回退本地 `lastSeq`；续传时 `hello.seq` 等于请求的 `lastSeq`。
- 若本地 `epoch` 与 `hello.epoch` 不同：清空本地告警/缓存并等待 snapshot（或发 `resync`）。
- 可选 `resync`：当怀疑状态不一致（如长时间后台标签页被浏览器节流/连接假活）时发 `resync`，用新 snapshot 重建。

### 6.3 最小客户端示例（Node）

```js
import WebSocket from 'ws';
let lastSeq = 0;
function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:8787/ws${lastSeq ? `?lastSeq=${lastSeq}` : ''}`);
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (typeof msg.seq === 'number') lastSeq = Math.max(lastSeq, msg.seq);
    switch (msg.type) {
      case 'snapshot': console.log('snapshot alarms', msg.alarms.length); break;
      case 'alarm': console.log('alarm', msg.op, msg.record.deviceId, msg.record.code); break;
      case 'telemetry': /* msg.delta 全量遥测 */ break;
      case 'metrics': /* msg.alarms/site/link */ break;
      case 'config.reloaded': console.log('config', msg.configVersion); break;
    }
  });
  ws.on('close', () => setTimeout(connect, 1000));
}
connect();
```

---

## 7. SSE 兜底（`GET /api/stream`）

- 请求：`GET /api/stream`，可带 `Last-Event-ID` 头或 `?lastSeq=N`；无需令牌（同查询 API）。响应 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`；`retry: 3000`。
- 帧格式：
```text
id: 70
event: alarm
data: {"type":"alarm","seq":70,"ts":"…","op":"raised","record":{…}}

```
（`event` 为消息类型：`hello`、`snapshot`、`alarm`、`metrics`、`config.reloaded`、`demo.event`；`id` 为 seq；心跳为注释行 `: ping <ms>`）。
- 首连：`hello`（`seq=s-1`）→ `snapshot`（`seq=s`）；带 `Last-Event-ID`/`?lastSeq=` 且可续传：`hello{seq:lastSeq}` → 重放事实消息（不 snapshot）；0/越界/淘汰 → snapshot。判定与 WS 共用同一环形缓冲与 baseline。
- **不推送 `telemetry`**；`metrics` 在连接写缓冲 > 256KB 时跳过；事实消息不丢（除非连接关闭）。SSE 连接不计入 `link.wsClients`。
- 代理注意：Nginx 需 `proxy_buffering off; proxy_read_timeout` 调大；不要压缩该响应。

curl 查看（会持续输出）：
```bash
curl -N -s http://127.0.0.1:8787/api/stream | head -40
```

---

## 8. 错误码与故障排查

| HTTP | 场景 | 响应 `msg` 示例 |
|------|------|-----------------|
| 400 | JSON 语法错误 / 查询参数非法 / 请求体形状非法 / ingest 单批超 2000 条 / 遥测结构非法 / reload 配置校验失败 / demo action 非法 | `请求体不是合法 JSON`、`status 只支持 active（默认）或 all`、`配置校验失败，已保留旧配置：…` |
| 401 | ingest 令牌缺失/错误；设置了 `ADMIN_TOKEN` 时 admin/demo 令牌缺失/错误 | `边缘接入令牌无效（需要 x-edge-token: <token> 或 Authorization: Bearer <token>）` |
| 403 | `allowAck=false` 时 ack/clear；`site.demo=false` 且 `source.mode≠simulator` 时 demo 接口 | `当前配置不允许通过 REST 确认/复位告警（alarm.allowAck=false）`、`演练接口仅在 site.demo=true 或 source.mode=simulator 时开放` |
| 404 | 告警/场景不存在；未知 `/api/*`；未知非 API 路径 | `告警不存在: <id>`、`接口不存在`、`资源不存在: GET /x` |
| 409 | 已 cleared 再 ack/clear；事件的非法状态迁移 | `告警已恢复，无法确认`、`告警已恢复，无需重复复位` |
| 413 | 请求体超过 1MB | `请求体过大（上限 1MB）` |
| 500 | 未预期异常（日志含堆栈；响应不泄漏堆栈） | `服务器内部错误` |
| 503 | 服务端未配置 edgeToken（不应发生，默认有值） | `服务端未配置 source.edgeToken，拒绝所有边缘写入` |

常见问题：
- **ingest 返回 401**：确认请求头是 `x-edge-token`（或 `Authorization: Bearer`），且等于后端当前 `source.edgeToken`（`EDGE_TOKEN` 环境变量会覆盖）。
- **WS 重连后收到 snapshot 而不是重放**：`lastSeq=0`、> 当前 seq、早于重启基线，或断线期间事实消息超过 `replayBufferSize` 被淘汰 → 属预期回退。
- **前端看到 active 数量与 `alarms.filter(status==='active')` 不一致**：`metrics.alarms.active` 口径为「未恢复」= active + acknowledged；`snapshot.alarms` 与 `activeIds` 同样是未恢复集合。
- **时间显示偏差**：`raisedAt` 来自设备事件时间（sourceTs），可能早于服务端接收时间；`updatedAt` 为服务端处理时间。`demo out-of-order` 的 `staleSourceTs` 会早于 `raisedAt`。
- **热重载后某些改动未生效**：看响应 `restartRequired`（`source.mode` 等需重启）；`overrides`/环境变量优先级高于 yaml。

---

## 9. 环境变量与默认值（速查）

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 监听端口/地址（局域网大屏请显式改 `HOST=0.0.0.0`） |
| `EDGE_TOKEN` | yaml `source.edgeToken` | 覆盖边缘令牌 |
| `ADMIN_TOKEN` | 未设置 | 设置后 admin/demo 需管理令牌 |
| `PIPELINE_STORAGE_DIR` / `PIPELINE_SQLITE_FILE` | `data/runtime` / `paperflow.sqlite` | 数据目录/库文件 |
| `PIPELINE_AUTO_SIMULATE` / `PIPELINE_ALLOW_ACK` | yaml | 布尔覆盖 |
| `PIPELINE_CLEAR_DEBOUNCE_MS` / `PIPELINE_REPEAT_MERGE_MS` | 800 / 5000 | 复燃窗口 / updated 节流 |
| `PIPELINE_TELEMETRY_HZ` / `PIPELINE_METRICS_HZ` | 4 / 1 | 推送频率 |
| `PIPELINE_REPLAY_BUFFER_SIZE` / `PIPELINE_HEARTBEAT_MS` | 4000 / 15000 | 环形缓冲条数 / 心跳 |
| `REDIS_PENDING_IDLE_MS` / `REDIS_RECOVER_INTERVAL_MS` | 30000 / 15000 | Redis Streams pending 认领阈值/周期 |
| `LOG_LEVEL` | `info` | `debug|info|warn|error|silent` |

> 默认 `edgeToken` 为仓库演示值（上线前必须轮换）；默认 `host=127.0.0.1`（仅本机）、数据源 `source.mode=simulator`、`autoSimulate=true`、`site.demo=true`。  
> 请求示例中的 `<id>`、`$TOKEN`、`$ADMIN_TOKEN` 请替换为实际值。
