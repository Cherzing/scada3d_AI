# 恒安纸业 · 重庆三期 3D-SCADA
# 实时告警与数据链路架构方案（事件驱动）

> 版本：v1.0（2026-12）  
> 适用范围：恒安纸业重庆三期纸品智能立体库 3D-SCADA 数字孪生项目 —— 告警采集、边缘网关、服务端状态机、WebSocket/SSE 实时推送、配置与运维。  
> 对应实现：`gateway/`、`server/`、`scripts/`、`config/`、`shared/protocol.ts`。  
> 配套文档：[API.md](./API.md)（接口/WS 消息/curl 示例）、[GATEWAY_S7.md](./GATEWAY_S7.md)（S7 网关配置/部署/联调）。

---

## 1. 摘要

旧链路是典型的「**原始值轮询**」：S7 采集 → 写 Redis 原始值 → 后端每 10s 扫描 → 写数据库 → 前端每 10/30s 轮询。它存在采样丢失、重复/漏解除、重启基线盲区、端到端延迟 25~45s、无谓轮询开销等结构性问题，且无法回答「这条告警何时触发、何时恢复、谁确认过」。

新链路改为「**边缘事件化 + 至少一次投递 + 服务端幂等状态机 + 事实持久化 + 浏览器推送**」：

- **边缘**：S7 边缘网关按 120~200ms 合并读点，在本地完成去抖/边沿检测，仅在 0→1、1→0、告警码变化、心跳丢失/恢复时生成带稳定 `eventId` 与单调 `edgeSeq` 的事件；先写本地 SQLite outbox，再 HTTP 投递，失败指数退避、断网不丢、重启续传并重新声明仍未恢复的故障。
- **服务端**：按 `eventId` 严格幂等；按 `设备 + 告警码` 维护告警实例；按 `(sourceTs, edgeSeq)` 判定乱序；`cleared` 后 `clearDebounceMs` 内复燃恢复原实例；重复 `raised` 合并 `repeatCount`；不同告警码切换时结束旧实例、创建新实例。
- **事实库**：Node 24 内置 `node:sqlite`（WAL）持久化告警实例、已处理事件、设备水位、审计日志、全局 `seq` 与 `epoch`；重启后恢复活跃告警与事件序号。
- **推送**：WebSocket 为主通道（`/ws`），支持 `lastSeq` 环形缓冲续传、快照回退、心跳、`resync`、背压保护；SSE（`/api/stream`）作为受限网络下的兜底；REST 首屏 `GET /api/bootstrap` 一次拿齐状态。
- **实测延迟**：在本地验收环境，告警从触发到浏览器 WS 收到 ≤ 1 个轮询周期 + 去抖（约 0.3~0.6s）+ 服务端处理（<50ms）+ 推送（<100ms），典型 **< 1s**，较旧链路 25~45s 降低 1~2 个数量级；两套链路在压测下的目标与验收指标见 §12。

一句话：**把「当前值是什么」的轮询，换成「发生了什么」的事实流**；轮询只保留在无法主动上报的 PLC 边缘一侧，且输出的是事件而不是原始值。

---

## 2. 旧方案问题逐条分析

| # | 旧方案问题 | 根因 | 业务影响 | 新方案对应措施 |
|---|-----------|------|---------|----------------|
| 1 | **采样丢失** | 后端每 10s 读一次 Redis 当前值；短时故障（<10s）或两次采样之间的抖动完全落在窗口外 | 偶发/瞬时告警不出现；复位信号被错过 | 边缘以 120~200ms 轮询，去抖 2 次确认边沿；每个边沿生成事件并入 outbox，不依赖后端采样时刻 |
| 2 | **重复/漏解除** | 无事件身份与序号，快照比较无法区分「同一次故障重复上报」与「新故障」；网络抖动导致的乱序/重发直接改状态 | 同一故障反复弹窗；设备已恢复但大屏一直红；或已恢复的告警被旧值重新置为活跃 | 稳定 `eventId` 幂等；`device+code` 实例；`(sourceTs, edgeSeq)` 乱序水位；`clearDebounceMs` 复燃窗口；`repeatCount` 合并 |
| 3 | **重启基线盲区** | 采集/后端重启后不知道现场已处于告警的位，只能等下一次变化；重启期间的恢复事件丢失 | 重启前已告警的故障重启后不显示；或现场已恢复但重启后仍保持「活跃」 | 网关持久化 `raisedCode/linkDown/edgeSeq` 与 outbox；重启续传未确认事件并 `reassert` 当前未恢复故障（新 eventId）；服务端从 SQLite 恢复实例与 seq |
| 4 | **延迟 25~45s** | 采集写 Redis → 后端 10s 扫描 → 写 DB → 前端 10/30s 轮询，各段等待叠加 | 大屏/值班人员感知严重滞后；联动处置错过黄金时间 | 事件产生即推送：边缘 120~200ms 读点 + 2 次去抖（约 0.3~0.6s）+ 服务端同步处理 + WS 即时广播；前端不做轮询 |
| 5 | **轮询开销** | 采集侧写全量原始值；后端周期全表扫描；每个前端每 10/30s 拉全量；N 个客户端 × 刷新频率放大数据库与网络负载 | 大屏多开/多终端时负载线性放大；告警越频繁越卡 | 事件仅在边沿产生（低频）；遥测 4Hz 批量全量推送、仅一份生成多端复用；WS 增量 + 首屏一次 bootstrap；快照按需（首连/超界） |
| 6 | **可观测/可审计差** | 原始值覆盖写、无事件日志；确认/复位无记录 | 事后无法追溯「何时触发/何时恢复/谁操作」；MTTR 无法量化 | `alarms` 事实表（活跃+历史）、`processed_events` inbox、`audit_log` 审计、`meta.seq/epoch`；指标含 `raisedToday/clearedToday/mttrSeconds` |
| 7 | **告警语义弱** | 只有当前值，没有实例、确认、抑制、重复计数、严重度/处置建议 | 无法区分「未处理/已确认/已恢复」；无处置指引 | 对齐 `shared/protocol.ts` 的 `AlarmRecord`（状态、severity、advice、location、ackedBy、repeatCount 等）+ 状态机 |
| 8 | **扩展/演进受限** | 采集、扫描、前端各自硬编码数据源；新增设备需要改多处；难以接入 MQTT/Redis Streams 等现场已有中间件 | 二期扩容/多库区复制困难 | 数据源适配器可插拔（simulator/http/mqtt/redis-streams）；设备与告警字典配置化（`devices.yaml`/`site.yaml`）；协议共用 `shared/protocol.ts` |

> 结论：旧链路的问题不是「Redis 慢」或「数据库慢」，而是**用轮询快照承载事件语义**。只要状态变更仍靠定时扫描快照，采样丢失、乱序、重启盲区就无法根治；单纯把 10s 改成 1s 只会把延迟换成负载。

---

## 3. 设计目标与约束

### 3.1 功能目标

1. 告警是事件：每个事件具备稳定 `eventId`、设备、告警码、状态（`raised|cleared`）、来源、事件时间、边缘序号。
2. 告警实例与生命周期：`active → acknowledged → cleared`；同设备同码持续期间实例 `id` 不变；cleared 后进入历史。
3. 重复 `raised` 合并到原实例并计数；不同告警码切换产生新实例并结束旧实例。
4. 乱序/迟到事件不误伤：迟到的旧 `cleared` 不解除当前告警，迟到的旧 `raised` 不复活已恢复告警。
5. 复燃：`cleared` 后 `clearDebounceMs` 内再次 `raised` 恢复原实例（`op=restored`）；超过窗口产生新实例。
6. 事实持久化：SQLite（WAL）；重启后恢复活跃告警、ack 状态、历史、审计、`seq`、`epoch`、已处理 `eventId`。
7. 浏览器实时：WebSocket 推送 + `lastSeq` 断线续传；超界或 `lastSeq=0` 回退 snapshot；SSE 兜底；无前端轮询依赖。
8. 配置热重载：`site/devices/alarm/push/source.edgeToken` 等无需重启；非法配置拒绝并保留旧值；需重启字段明确提示。
9. 演练与验收：内置模拟器按 `pipeline.alarm` 自动渐进注入（先 warning，活跃上限 3，到点自动恢复）；`POST /api/demo/scenario` 支持 trigger/clear/burst/reset/pause-link/resume-link/replay/duplicate/out-of-order。
10. 真实接入：S7 网关（nodes7）、HTTP ingest、MQTT（QoS 1）、Redis Streams 消费组。

### 3.2 非功能目标（设计目标值，需在目标服务器压测确认）

| 指标 | 目标 | 说明 |
|------|------|------|
| 告警端到端延迟（边缘产生 → WS 收到） | **P95 ≤ 1.5s**，典型 < 1s | 取决于 `pollMs`、`debouncePolls`、网络；120ms×2 去抖约 0.3~0.5s |
| 告警不丢 | 已确认写入网关 outbox 的事件，最终至少投递一次 | 进程崩溃/断网/重启均续传；服务端幂等兜底重复 |
| 重复不重 | 同 `eventId` 重复处理次数 = 0（仅计数） | `processed_events` 主键 |
| 单节点 ingest 吞吐 | ≥ 500 事件/s（批量 100~200） | SQLite 同步事务，数量级远高于现场边沿告警频率（通常 < 10/s） |
| 单节点 WS 扇出 | ≥ 200 并发客户端，告警广播 < 100ms | 广播序列化一次、多端复用；背压丢弃 telemetry |
| 浏览器首屏 | bootstrap < 200ms（本地/局域网） | 一次请求返回 site/devices/alarms/metrics/telemetry |
| 遥测推送 | 默认 4Hz，单帧约 5~8KB | 仅 WS；对 `bufferedAmount > 512KB` 的客户端跳过，不阻塞告警 |
| 服务重启恢复 | 活跃告警/历史/审计/seq 不丢；恢复时间 < 2s（不含进程启动） | SQLite WAL；启动时做一次保留期清理 |
| 事件去重窗口 | 默认 30 天（`retentionDays`） | 超过保留期的 `processed_events` 被清理，见 §13 限制 |
| 告警历史保留 | 默认 30 天（`retentionDays`） | 活跃告警永不清理；审计保留 4× 保留期 |

### 3.3 约束

- Node 24（内置 `node:sqlite`），ESM，TypeScript strict；不新增重型基础设施即可运行（单机 SQLite 即可交付现场）。
- 不改 `shared/protocol.ts` 的既有字段；不要求前端轮询；`config/` 为只读运行时配置，不对其写入。
- 无外部 broker 也必须能演示/验收（默认 simulator 模式）；MQTT/Redis 为可选适配器，不可用时降级并打日志，不影响 HTTP/WS。
- 数据目录写入由 `storage.dir` 决定（默认 `<项目根>/data/runtime`，相对项目根解析，不随 cwd 漂移）。

---

## 4. 候选方案对比与选型

### 4.1 备选技术逐项评估

| 方案 | 定位 | 可靠性与丢失 | 重复 / 顺序 | 背压 / 吞吐 | 延迟 | 落地与运维成本 | 适用规模 |
|------|------|--------------|-------------|-------------|------|----------------|----------|
| **MQTT 3.1.1 / 5 + Sparkplug B** | 工业物联网发布/订阅；Sparkplug B 定义边缘节点生命周期（Birth/Death 证书）、指标、序列号、状态管理 | QoS 1 至少一次；broker 持久会话 + 持久化可减少丢失；断线重连需重发 | QoS1 允许重复，需业务幂等（eventId）；同一客户端消息有序，跨客户端无序；Sparkplug `seq` 可辅助 | broker 轻量（EMQX/Mosquitto），万级连接；背压靠 inflight 窗口/队列 | 毫秒~秒级 | 中：需部署/维护 broker、TLS/ACL；Sparkplug B 需 protobuf 编解码与主题规范 | 中小型现场、多边缘节点汇聚；已有 MQTT 基础设施时优先 |
| **OPC UA Alarms & Conditions + Subscriptions** | OPC UA 标准告警模型（Condition、Branch、Acknowledge/Confirm、EventFilter）与订阅式事件推送 | 会话/订阅可靠；事件由 PLC/服务器侧产生，天然带状态与确认语义 | 标准定义 ConditionId/EventId、Retain、确认；跨服务器无全局顺序 | 订阅采样间隔可配；单会话事件队列有上限，需监控 | 毫秒~百毫秒（PLC 侧事件；订阅间隔可配） | 高：需 PLC/OPC UA Server 支持 A&C，或引入 OPC UA 网关（KEPServerEX 等）并做信息模型映射；浏览器需桥接；调试成本高 | 新建产线、OPC UA 原生设备、需要标准化 A&C 语义的中大型项目 |
| **Kafka** | 分布式持久化日志，分区有序，可回放 | 高可靠（副本/acks=all）；事件长期保留、可重放 | 分区内有序；至少一次/幂等生产者/事务；重复需消费侧幂等 | 高吞吐（万~百万 msg/s）；天然背压（消费滞后可观测） | 端到端毫秒~秒级（批量会抬高） | 高：KRaft/ZK、Schema Registry、监控、容量规划；团队门槛高 | 多库区/多基地、需要实时分析与长期事件回放的大型平台 |
| **Redis Streams** | Redis 原生持久化日志 + 消费组 + Pending/ACK + XAUTOCLAIM | 至少一次（消费组 pending 重试）；依赖 Redis 持久化（AOF/RDB）与主从/哨兵 | 每条有 ID（时间-序号），流内有序；XAUTOCLAIM 处理 pending；重复需业务幂等 | 内存型，单实例数万~十万 msg/s；内存容量决定保留窗口 | 亚毫秒~毫秒 | 低~中：多数现场已有 Redis；消费组概念简单；长期存储/多消费方能力弱于 Kafka | 单现场、消息量中等、已有 Redis 的团队（本项目可选接入） |
| **NATS JetStream** | 轻量消息系统 + 持久化流/消费者/ACK/重放 | 持久化 + 副本 + 显式 ACK；at-least-once | 流/主题内有序；重复需幂等 | 高吞吐、低延迟；轻量 | 毫秒级 | 中：单二进制、部署简单；生态与运维经验少于 Kafka | 多边缘汇聚、云边混合的中型规模 |
| **WebSocket（浏览器）** | 全双工长连接推送（状态变更+遥测） | 连接层可靠有序；应用层需 seq/重放/心跳；消息不持久 | 单连接有序；断线重连需 `lastSeq` 续传或快照 | 单连接有序缓冲；慢客户端需丢弃可丢消息（telemetry）或断开 | 毫秒级 | 低：`ws` 库 + 浏览器原生；需处理重连、心跳、背压、多标签页 | 浏览器大屏/运维台（**必选**） |
| **SSE（浏览器）** | 服务器→浏览器单向文本流（`text/event-stream`），浏览器自动重连 + `Last-Event-ID` | 基于 HTTP 长连接；自动重连；`Last-Event-ID` 可做续传（需服务端支持） | 单连接有序 | 单向；受 HTTP/1.1 每域 6 连接、代理缓冲影响；需禁缓冲头 | 毫秒级 | 低：原生 EventSource；适合作为受限网络兜底 | 代理限制 WS、或只需只读推送的轻量客户端（**兜底**） |
| ~~定时轮询 REST~~ | 前端每 10/30s 拉全量 | 快照，无事件语义；丢失/重复/漏解除见 §2 | 无 | N 客户端 × 频率放大 | 10~45s | 低但持续消耗 | 不推荐作为告警主通道 |

### 4.2 推荐组合与适用规模

**本项目（单基地、12 台 PLC、数十~数百台设备）推荐：**

```
S7 边缘网关（本地 SQLite outbox，至少一次）
   │  HTTP POST /api/ingest/events（x-edge-token）        ← 主通道（默认现场落地）
   │  或 MQTT QoS1 / Redis Streams 消费组（可选适配器）   ← 现场已有中间件时
   ▼
告警服务（事件中枢 + 幂等状态机 + SQLite 事实库 + seq/epoch）
   │  WebSocket /ws（主）  +  SSE /api/stream（兜底）  +  REST（首屏/查询/控制）
   ▼
浏览器 3D 大屏 / 运维台（无轮询）
```

- **为什么不是 MQTT/Redis 作为必选主通道？** 单基地场景下 HTTP ingest 已经满足「至少一次 + 幂等 + 低延迟」，无需额外 broker 运维；token 鉴权、JSON 信封、错误回执最直接。网关 outbox 已经承担了可靠缓冲与重试。  
  MQTT 适配器面向「现场已有 MQTT 平台/多边缘节点」；Redis Streams 适配器面向「现场已用 Redis 且希望消费组 ACK/pending 语义」；两者复用同一 `AlarmService` 状态机与 `eventId` 幂等。
- **为什么浏览器不用 MQTT over WebSocket / SSE 作为主通道？** MQTT over WS 需要暴露 broker、前端要引入 MQTT 客户端与主题 ACL，且浏览器端仍要自己处理快照/续传；本项目后端已经维护事实库与状态机，直接 WS 推送 `ServerMessage` 最简、协议与 `shared/protocol.ts` 一一对应。SSE 作为代理限制 WS 时的只读兜底。
- **什么时候升级到 Kafka/NATS JetStream？** 多库区/多基地汇总、需要长期（月/年）事件回放、多个下游（报表、AI 预测、WMS、MES）同时消费、单节点写入成为瓶颈时：保留本项目协议与状态机语义，把传输层换成 NATS JetStream（中型）或 Kafka（大型），下游从总线消费；SQLite 可换 PostgreSQL/TimescaleDB（或冷数据落 ClickHouse/TDengine）。  
- **什么时候直接上 OPC UA A&C？** 新建产线且 PLC/上位机原生提供 OPC UA Alarms & Conditions，并希望确认/抑制/分支等标准化语义由 PLC/OPC UA Server 承担时；此时边缘网关不再是必须，用 OPC UA 客户端订阅事件 → 事件中枢即可。存量 S7-1200/1500 现场通常未组态 A&C，改造成本高于边缘事件化。
- **规模建议**：  
  | 场景 | 建议接入 | 事件存储 | 浏览器通道 |
  |------|----------|----------|------------|
  | 单基地、≤ 20 PLC、≤ 1k 设备、≤ 50 并发大屏 | 边缘网关 HTTP（或 MQTT Qos1） | SQLite WAL | WebSocket（+SSE 兜底） |
  | 单基地多车间、已有 MQTT/Redis 平台 | MQTT Sparkplug B / Redis Streams | PostgreSQL/TimescaleDB（替换 FactStore 实现） | WebSocket 集群 + 共享 seq |
  | 多基地/多期、需回放与多下游 | NATS JetStream / Kafka | Kafka + 时序库/数仓 | 统一推送网关（WebSocket/SSE） |
  | 新建 OPC UA 原生产线 | OPC UA A&C/Subscriptions | 同上 | WebSocket |

> 选型原则：**传输层可替换，语义层（eventId 幂等、设备+code 实例、乱序水位、复燃、审计、seq 续传）不可省**。无论接入是 HTTP、MQTT、Redis Streams 还是 Kafka，事件进入 `AlarmService` 后走同一套规则。

---

## 5. 新方案总体架构

### 5.1 数据流（Mermaid）

```mermaid
flowchart LR
  subgraph FIELD["现场设备层"]
    PLC["S7-1200/1500 PLC<br/>DB120/DB121/… 告警字 + 心跳"]
  end

  subgraph EDGE["边缘网关 gateway/（每台上位机/工控机一个进程）"]
    READER["S7Reader (nodes7)<br/>按 pollMs 合并读点"]
    ENGINE["EdgeEngine<br/>去抖 · 边沿 · 换码 · 心跳/PLC 丢失<br/>稳定 eventId + 单调 edgeSeq"]
    OUTBOX[("SQLite outbox + edge_state<br/>WAL · 至少一次")]
    UPLOADER["OutboxUploader<br/>批量 POST · 指数退避"]
    READER --> ENGINE --> OUTBOX --> UPLOADER
    ENGINE -. "持久化 edgeSeq / raisedCode / linkDown" .-> OUTBOX
  end

  subgraph SERVER["告警服务 server/（单进程，Node 24）"]
    INGEST["POST /api/ingest/events<br/>校验/归一化"]
    MQTT["MQTT / Redis Streams 适配器<br/>（可选 source.mode）"]
    SIM["Simulator 演练<br/>（默认 source.mode=simulator）"]
    SVC["AlarmService 状态机<br/>eventId 幂等 · 设备+code 实例<br/>乱序水位 · 复燃 · repeatCount · 审计"]
    FACT[("SQLite 事实库 (WAL)<br/>alarms · processed_events<br/>device_watermarks · audit_log · meta")]
    RING["事实消息环形缓冲<br/>replayBufferSize"]
    WS["WebSocket /ws"]
    SSE["SSE /api/stream（兜底）"]
    REST["REST /api/*<br/>bootstrap / alarms / demo / admin"]
    INGEST --> SVC
    MQTT --> SVC
    SIM --> SVC
    SVC --> FACT
    SVC --> RING
    RING --> WS
    RING --> SSE
    FACT --> REST
  end

  PLC -->|"ISO-on-TCP 102"| READER
  UPLOADER -->|"HTTP JSON {events:[]}<br/>x-edge-token"| INGEST
  WS --> FE["浏览器 3D 大屏 / 运维台"]
  SSE --> FE
  REST --> FE
```

### 5.2 组件清单

| 组件 | 位置 | 职责 |
|------|------|------|
| S7 读取器 | `gateway/s7-reader.ts` | nodes7 连接/重连、地址翻译（DBX/DBW/DBD/DBB→X/W/D/B）、点位合并计划、读数归一化、超时保护 |
| 边缘状态机 | `gateway/edge-state.ts` | `EdgeEngine` 去抖/边沿/换码/LINK-001、`OutboxStore` SQLite、`OutboxUploader` 至少一次投递 + 退避 |
| 模拟读数 | `gateway/sim-reader.ts` | `--simulate` 内存读数，验证完整上传链路 |
| 网关入口 | `gateway/index.ts` | CLI（--dry-run/--simulate/--duration/…）、PLC 轮询循环与退避重连、优雅退出 |
| 配置 | `server/config.ts` | 四份 YAML 读取/Zod 校验/哈希 `configVersion`/环境变量与测试覆盖/诊断 |
| 告警目录 | `server/catalog.ts` | 设备视图（含 profile）、告警字典解析、未知设备/码兜底、`location` 富化 |
| 状态机 | `server/alarm-service.ts` | 幂等/实例/乱序/复燃/换码/ack/clear/暂停队列/指标与链路统计 |
| 事实库 | `server/db.ts` | SQLite 表结构、事务、seq/epoch、查询、审计、保留期清理 |
| 事件校验 | `server/events.ts` | 输入归一化、sourceTs 解析、批量逐条错误 |
| 推送 | `server/push.ts` | `ReplayBuffer`、`WsHub`（首连/续传/心跳/背压）、`SseHub` |
| 遥测/指标 | `server/telemetry.ts` | 演示遥测生成、真实遥测覆盖、站点指标（布局总量+运行区间） |
| 模拟器/演练 | `server/simulator.ts`、`server/demo.ts` | 自动渐进演练、trigger/clear/burst/reset、pause/resume、duplicate/replay/out-of-order |
| 适配器 | `server/sources/*.ts` | MQTT（QoS1 自动重连）、Redis Streams（消费组/XACK/XAUTOCLAIM）、载荷解析 |
| 装配/HTTP | `server/app.ts`、`server/index.ts` | Express 5、REST、CORS、静态 dist/SPA、统一错误、热重载、优雅退出 |
| 脚本 | `scripts/edge-sim.ts`、`scripts/smoke.ts` | HTTP 幂等/乱序验证；端到端冒烟（含真实启动 gateway --simulate） |

---

## 6. 告警状态机与核心语义

### 6.1 状态与操作

```mermaid
stateDiagram-v2
  [*] --> active: raised（新实例 id=uuid，eventId=触发事件）
  active --> acknowledged: ack（ackedBy/ackedAt）
  acknowledged --> acknowledged: ack 幂等（仅追加审计）
  active --> active: 同码 raised → repeatCount++（updated 广播按 repeatMergeMs 节流）
  acknowledged --> acknowledged: 同码 raised → repeatCount++
  active --> cleared: cleared 事件 / 人工复位 clear
  acknowledged --> cleared: cleared 事件 / 人工复位 clear
  cleared --> active: clearDebounceMs 内再次 raised（同码、顺序不早于 clear）→ restored（原 id，清空 ack）
  cleared --> cleared: cleared（无活跃实例 → no-op，并推进设备水位）
  cleared --> [*]: 超过 retentionDays 清理（历史）
  note right of active
    同设备同时只保留 1 个活跃实例：
    新 code raised → 旧实例 cleared（clearedAt=新事件时间）
    随后创建新实例 raised
  end note
```

- 状态取值：`active`（未处理）、`acknowledged`（已确认）、`cleared`（已恢复）；`suppressed` 保留给后续人工抑制功能（当前不产生）。
- `ack`：仅 `active` 可确认；`acknowledged` 再 ack 为幂等（返回原记录，不广播，仅写审计 `detail.noop=true`）；已 `cleared` → 409。
- `clear`（`POST /api/alarms/:id/clear`）：人工复位，立即 `cleared` 并广播，写审计，回调模拟器结束该故障（不会立刻再 raised）；已 `cleared` 再 clear → 409。
- `allowAck=false` 时 REST ack/clear 返回 403（演练事件注入/清除不受影响，便于验收时只读演示）。
- 快照/查询中 `status=active` 指**未恢复**（`active + acknowledged`）；`cleared` 只出现在 `status=all` 历史中。指标 `metrics.alarms.active` = 未恢复总数；`acknowledged` 是其中已确认子集；`critical+warning+info = active`。

### 6.2 幂等（eventId）

- 服务端收到事件先查 `processed_events(event_id)` 主键；已存在 → `duplicates++`、`duplicatesDropped++`，**不分配 seq、不广播、不改状态**；HTTP 仍返回 200（网关可安全重试）。
- 新事件在**同一 SQLite 事务**中完成：状态判定 → `alarms` 写入 → `processed_events` 插入 → `seq` 分配/持久化。事务提交后才广播，避免「已广播但未落库」。
- 同批内重复 `eventId` 也只会处理一次（第一条生效，第二条计 duplicates）。
- 缺少 `eventId` 的事件由服务端生成 `srv-<uuid>`（不具跨重试幂等性；边缘/网关必须带稳定 eventId）。
- 去重窗口 = `processed_events` 保留期（默认 30 天）；超过后同一 eventId 再次到达会被当作新事件（见 §13）。

### 6.3 实例：设备 + 告警码

- 实例 `id` 为 UUID，创建后在同码持续期间保持不变；`record.eventId` 记录最近一次触发/复燃/合并的 raising 事件 id。
- **同码重复 raised**：合并到活跃实例（`repeatCount++`，`updatedAt` 更新，`eventId` 更新）。`updated` 广播采用 leading-edge 节流：距上次广播 ≥ `repeatMergeMs` 才发 `updated`；窗口内只累计 `repeatCount`（接口/快照始终返回最新累计值）。`repeatMergeMs=0` 时每次重复都广播。
- **不同 code**：同一设备同一时刻只保留一个活跃实例。设备当前有 A 活跃时收到 B 的 raised（且顺序不旧）：
  1. 旧实例 A 以 `cleared` 结束（`clearedAt = B 事件时间`），广播 `alarm cleared`；
  2. 创建新实例 B，广播 `alarm raised`；两条消息 `seq` 连续递增；该事件 `applied=1`。
- **无同码活跃实例的 cleared** 为 no-op（已入库 `processed_events.outcome=noop`，`ignored++`），但仍推进该设备水位，防止迟到的旧 raised 复活。
- **同一事件产生多条消息** 时 `emitted` 为实际广播消息数（换码=2）。

### 6.4 复燃（clearDebounceMs）

语义：**先确认恢复并广播 cleared；若在 `clearDebounceMs` 墙钟窗口内又出现同设备同码的 raised，且其顺序键不早于 cleared 事件，则恢复原实例**（同一 `id`，`op=restored`，`repeatCount+1`，清空 `ackedAt/ackedBy`，`raisedAt` 保留首次触发时间）。

- 判定使用「服务端处理 cleared 的墙钟时间」而非事件时间：`now - clearedWallMs <= clearDebounceMs`。  
- 事件顺序键 `(sourceTs, edgeSeq)` 必须 `>=` 该次 cleared 的顺序键；更早的迟到 raised 判 stale，不恢复。
- 超过窗口后的 raised → 新实例（新 UUID，`repeatCount=0`）。
- `clearDebounceMs=0` 时仅同一毫秒内到达的复燃可能恢复（工程上等于不复燃）。
- 人工复位（`POST .../clear`）与事件 cleared 走同一 `clearedWallMs` 语义：窗口内同码再次 raised 也会恢复原实例；窗口外为新实例。人工复位会把 `clearedMs` 记为当前时间，因此复燃只能由**更新**的事件（sourceTs 不早于当前时间；更早会被迟到判定忽略）触发。

### 6.5 乱序与水位

每台设备维护 `device_watermarks(last_ms, last_edge)`：已接受的 raised/cleared（含 no-op clear）的最大顺序键；每个实例记录 `last_order_ms/last_order_edge`（最近一次被接受事件）与 `cleared_ms/cleared_edge_seq`。

顺序比较 `cmpOrder(aMs,aEdge,bMs,bEdge)`：先比 `sourceTs` 毫秒；相等时若双方都有 `edgeSeq` 则比 `edgeSeq`；否则视为相等（后到者可接受）。规则：

| 到达事件 | 条件 | 处理 |
|---------|------|------|
| raised（同码活跃） | 顺序键 < 实例 `lastOrder` | **stale**：忽略，`repeatCount` 不变 |
| raised（同码活跃） | 顺序键 ≥ `lastOrder` | 合并（`repeatCount++`；按窗口广播 updated） |
| raised（无同码活跃；设备有其他 code 活跃） | 顺序键 < 设备水位 | **stale** |
| raised（无同码活跃；设备有其他 code 活跃） | 顺序键 ≥ 水位 | 旧实例 cleared + 新实例 raised |
| raised（无活跃） | 顺序键 < 设备水位，或 < 同码最近 cleared 的键 | **stale**（迟到旧故障不复活） |
| raised（无活跃） | 同码最近实例 cleared 且墙钟 ≤ debounce，且顺序 ≥ cleared 键 | **restored**（原实例） |
| raised（无活跃） | 其它（包括超过 debounce 的新故障） | 新实例 |
| cleared（同码活跃） | 顺序键 < 实例 `lastOrder` | **stale**（旧 cleared 不误解新告警） |
| cleared（同码活跃） | 顺序键 ≥ `lastOrder` | 正常 cleared |
| cleared（无同码活跃） | 任意 | no-op（`ignored++`），若键更大则推进设备水位 |

- `stale` 计入 `ingest.ignored` 与 `link.outOfOrderHandled`（`outOfOrderHandled` 是「检测并忽略的乱序事件数」）。
- 乱序策略是**按事件时间判定、拒绝迟到旧事件**（不是无限期重排缓冲）；因为设备侧 `sourceTs` 在边缘生成且单调，配合水位已覆盖现场乱序（网络重试、补传、批量并发）。上游若不提供可信 `sourceTs`，缺失时用服务端接收时间（丢失乱序判定能力，需在接入侧保证）。

### 6.6 通知 op 一览

| op | 触发 | 说明 |
|----|------|------|
| `raised` | 新建实例 | 新事件/换码后的新实例 |
| `updated` | 同码重复 raised | 仅当距上次广播 ≥ `repeatMergeMs`；`record.repeatCount` 累计 |
| `acknowledged` | ack 成功 | `status=acknowledged`、`ackedBy/ackedAt` |
| `cleared` | cleared 事件 / 人工复位 / 换码取代 | 旧实例结束；`clearedAt` 记录事件时间（换码时为引发切换的 raised 时间；人工复位为当前时间） |
| `restored` | debounce 内复燃 | 同实例 id，`clearedAt` 清空，ack 字段清空，`repeatCount+1` |
| `suppressed` | 预留 | 当前不产生 |

---

## 7. 持久化模型（SQLite / WAL）

数据库文件：`<项目根>/<storage.dir>/<storage.sqliteFile>`，默认 `data/runtime/paperflow.sqlite`；`PRAGMA journal_mode=WAL; synchronous=NORMAL; busy_timeout=5000`。所有写入走同步事务（`BEGIN IMMEDIATE`）。

| 表 | 关键字段 | 用途 |
|----|---------|------|
| `meta` | `key,value`：`seq`、`epoch`、`schema_version` | 全局序号（每次广播分配并持久化）；数据纪元（同库重启保持；换库变化，供客户端识别）；schema 版本 |
| `alarms` | `id` PK、`event_id`、`device_id`、`device_name`、`device_type`、`floor`、`zone`、`code`、`label`、`severity`、`status`、`raised_at/raised_ms`、`updated_at/updated_ms`、`cleared_at/cleared_ms/cleared_wall_ms/cleared_edge_seq`、`acked_at/acked_ms/acked_by`、`source`、`source_ts/source_ts_ms`、`advice`、`location`、`repeat_count`、`seq`、`edge_seq`、`last_order_ms/last_order_edge`、`last_broadcast_ms` | 告警实例事实（活跃 + 历史共用；cleared 后保留） |
| `processed_events` | `event_id` PK、`device_id`、`code`、`state`、`source`、`source_ts_ms`、`edge_seq`、`received_ms`、`outcome`、`alarm_id`、`seq` | inbox / 去重；outcome：`raised|merged|restored|cleared|stale|noop`（`queued` 仅内存）；`replay` 演示读取最近一条 |
| `device_watermarks` | `device_id` PK、`last_ms`、`last_edge`、`updated_ms` | 每设备接受水位（乱序判定） |
| `audit_log` | `id`、`ts/ts_ms`、`action`、`alarm_id`、`device_id`、`code`、`operator`、`note`、`detail(JSON)` | ack/clear/演练命令审计；`GET /api/audit` 可查 |

- **重启恢复**：`FactStore` 构造时读取 `meta.seq/epoch`、`meta.schema_version`；活跃告警 = `alarms WHERE status<>'cleared'`；`processed_events` 持久化保证重启后旧 eventId 仍幂等；`device_watermarks` 持久化避免重启后迟到旧事件误判。
- **保留期清理**：启动时 + 每 10 分钟执行 `prune(retentionDays)`：删除 `status='cleared' AND cleared_ms < now - retentionDays` 的告警；删除 `received_ms` 过期的 `processed_events`；审计保留 4× 保留期后清理。**活跃告警永不清理**。
- **迁移**：`schema_version` 当前为 1；不匹配时启动失败并提示先备份/迁移（避免静默损坏）。`--` 后续升级可在此加迁移脚本。
- **备份**：进程停止时 `wal_checkpoint(TRUNCATE)` 后关闭；运行中可用 SQLite 在线备份（`sqlite3 paperflow.sqlite ".backup backup.sqlite"`）或拷贝 DB+WAL 文件（建议短暂停写或使用备份 API）。`epoch` 随库保留：同一 DB 重启保持；删除/重建数据库后 `epoch` 变化，客户端 `lastSeq` 越界会自动回退 snapshot。
- **为什么不是内存态？** 重启即丢活跃告警/审计/seq；也不满足甲方「事实持久化」要求。SQLite 单文件、WAL、无需额外服务，适合单基地规模；更大规模替换 `FactStore` 为 PostgreSQL 等（状态机逻辑可复用，需实现同一接口/事务语义）。

---

## 8. 实时推送：WebSocket、续传与背压

### 8.1 消息模型

服务端消息严格按 `shared/protocol.ts`：`hello`、`snapshot`、`alarm`、`telemetry`、`metrics`、`config.reloaded`、`demo.event`、`resync.required`、`pong`。客户端消息：`hello{lastSeq?,client?}`、`resync`、`ping{ts}`。详见 [API.md](./API.md)。

- **全局 `seq`**：每条带 seq 的 WS 消息（`hello` 除外？见下）通过 `meta.seq` 持久化递增分配；telemetry/metrics/snapshot/alarm/config.reloaded/demo.event 都消耗 seq。`pong` 不占 seq。
- **事实消息**（入环形缓冲、可重放）：`alarm`、`config.reloaded`、`demo.event`、`resync.required`。  
  **可丢消息**（不入缓冲、不重放）：`telemetry`、`metrics`、`pong`、`hello`、`snapshot`（snapshot 是状态重建手段）。
- **`hello.seq` 语义**：它是本次连接后续消息的基线——  
  - 可续传：`hello.seq = lastSeq`，随后重放 `seq > lastSeq` 的事实消息（严格递增），不发送 snapshot；  
  - 首连 / lastSeq=0 / 越界 / 已淘汰 / 服务重启后不可续传：`hello.seq = s-1`，`snapshot.seq = s`（`s` 为新分配），随后新消息 seq 继续递增；  
  - 这样客户端把「收到的任意带 seq 消息的 seq」作为 `lastSeq` 保存，天然得到严格递增的序号；重放阶段也不会出现「hello 的 seq 大于重放消息」导致客户端误丢。

### 8.2 连接建立与续传判定

```mermaid
sequenceDiagram
  participant C as 浏览器/客户端
  participant H as WsHub
  participant S as AlarmService/DB
  C->>H: WS /ws?lastSeq=N（或连接后 80ms 内发送 hello{lastSeq:N}）
  alt N 满足 1 ≤ N ≤ currentSeq 且 N ≥ floorSeq
    H->>S: currentSeq / ring.replayAfter(N)
    H-->>C: hello{seq:N} → 重放 seq>N 的 alarm/config/demo 事实消息
  else 首连 / N=0 / N>currentSeq / N<floorSeq（超界或被淘汰/早于重启基线）
    H->>S: allocateSeq() → s
    H-->>C: hello{seq:s-1} → snapshot{seq:s, alarms..., telemetry, metrics, configVersion}
  end
  C->>H: 后续重连携带上次最大 seq
```

- `lastSeq` 来源优先级：URL `?lastSeq=N` > 客户端 `hello.lastSeq`。未携带时服务端等待 80ms 让 in-band hello 先到；超时按首连发 `hello+snapshot`（不主动发 hello 的客户端也能在约 80ms 内收到首屏）。已发送首包后再发 `hello` 被忽略（可发 `resync` 重置）。
- **环形缓冲**：容量 `push.replayBufferSize`（默认 4000 条事实消息）。维护 `evictedUpToSeq`（被淘汰的最大事实 seq）与 `baselineSeq`（进程启动时的 currentSeq）。可续传条件：`lastSeq` 为整数、`1 ≤ lastSeq ≤ currentSeq` 且 `lastSeq ≥ max(baselineSeq, evictedUpToSeq)`；`lastSeq=0` 或越界 → snapshot。  
  仅当缓冲中所有事实消息都还在（没有事实 seq 被淘汰）且不早于重启基线时才重放；telemetry/metrics 造成的 seq 空洞不影响续传（它们本就可丢、不重放）。
- **服务重启**：内存缓冲为空，`baselineSeq = 重启时 DB 的 seq`。客户端 `lastSeq < baselineSeq` → snapshot（状态来自 SQLite，不丢活跃告警）；`lastSeq == baselineSeq` 时可直接续传后续事件。`epoch` 不变（同库）。
- **重放期间的新事件**：重放是同步完成的（hello + 历史事实一次写出）；之后广播的新事件 seq 自然更大，不会乱序。
- **`resync`**：客户端可随时请求；服务端分配新 seq 发送 snapshot（不发 hello）；客户端以该 snapshot 重建并更新 `lastSeq`。

### 8.3 心跳、保活与异常

- 协议层：`ws` ping/pong，每 `push.heartbeatMs`（默认 15s）发 ping；上一轮未 pong 的连接 `terminate()`。浏览器自动回复 pong，无需业务代码。
- 应用层：客户端 `{type:'ping',ts}` → `{type:'pong',ts,echo}`（不占 seq）；用于诊断 RTT/链路。`resync.required` 已定义（协议预留；当前服务端在需要时会直接返回 snapshot 而非发送该消息，客户端收到时按重连处理即可）。
- 慢连接/背压：`bufferedAmount > 512KB` 时跳过本轮 `telemetry`；`> 1MB` 跳过 `metrics`；`alarm` 等事实消息不丢弃；若事实消息积压 `> 16MB` 才强制断开该慢客户端（`terminate`，由服务端清理），避免内存无限增长。客户端重连后按 `lastSeq` 续传或 snapshot 恢复。
- 断线重连客户端建议：指数退避（0.5s→1s→2s→…上限 10s，加抖动）；重连用 `?lastSeq=<本地已见最大 seq>`；收到 `snapshot` 时用其整体替换本地告警集合与指标；收到 `alarm` 按 `record.id` upsert，`op=cleared` 可保留在历史列表或移除活跃；`telemetry` 全量替换运动状态；`metrics` 替换指标。若 `hello.epoch` 与本地保存的 epoch 不同 → 丢弃本地缓存并按快照重建。

### 8.4 SSE 兜底（`GET /api/stream`）

- `text/event-stream`；`id: <seq>`、`event: <type>`、`data: <ServerMessage JSON>`；心跳为注释 `: ping`（15s）；`retry: 3000`。
- 事件：`hello`、`snapshot`、`alarm`、`metrics`、`config.reloaded`、`demo.event`（**不推 telemetry**，降低代理缓冲压力；`metrics` 在 `res.writableLength > 256KB` 时跳过）。
- 支持 `Last-Event-ID` 头或 `?lastSeq=` 走同一环形缓冲续传；否则 snapshot。SSE 不计入 `wsClients`；`link.wsClients` 仅统计 WS。
- 适用：HTTP 代理不支持 Upgrade、或只读看板。浏览器 `EventSource` 自动重连带 `Last-Event-ID`，与本缓冲兼容。

### 8.5 序号与消息量

- 默认 `telemetryHz=4`、`metricsHz=1`；每次推送各分配一个 seq。若某客户端只关心事实消息，`lastSeq` 取它收到的最后一条消息 seq 即可（即使是 telemetry/metrics 的 seq）；只要无事实消息被淘汰，续传正确。
- `link.lastSeq` 在 metrics/snapshot 中等于构建时 `currentSeq`（含本轮 seq）；`link.bufferDepth/bufferCapacity` 为环形缓冲当前条数/容量。

---

## 9. 数据源适配与演练

### 9.1 来源模式

| `source.mode` | 说明 | 接入方式 | link 状态 |
|--------------|------|----------|-----------|
| `simulator`（默认） | 内置模拟器：遥测 + 自动演练告警 | 无外部依赖；`/api/demo/scenario` 可注入 | connected=true |
| `http` | 现场模式：S7 网关通过 `/api/ingest/events` 提交 | `x-edge-token` / `Authorization: Bearer` | connected=true（服务在线即接受） |
| `mqtt` | 订阅 MQTT 主题（QoS 1，可配 0/1/2），消息体 `AlarmEventInput` / `{events:[]}` / 数组 | mqtt 包自动重连并重新订阅；解析失败/非法事件仅记日志（限频） | 连接/订阅状态反映到 `link.connected` |
| `redis-streams` | Redis Streams 消费组 | `XGROUP CREATE ... 0 MKSTREAM`；`XREADGROUP`；成功后 `XACK`；周期 `XAUTOCLAIM` 重试 pending；不可用自动重连+退避不崩溃 | ready/消费就绪反映到 `link.connected` |

- 所有模式共用 `AlarmService.ingest`（校验/幂等/状态机）；MQTT 默认 `source=mqtt`，Redis Streams 默认 `source=http`（事件自带 `source` 如 `s7` 时保留）。
- **开关切换需重启**（`source.mode`、`source.mqtt`、`source.redis` 为 restart-required）；`edgeToken`、`alarm`、`push` 节奏、`site/devices` 热更新。
- MQTT/Redis 适配器没有在 CI 中连接真实 broker（环境无服务）；其**载荷解析映射**（单条/批量/`{event}`/扁平字段/数字 edgeSeq/XREADGROUP/XAUTOCLAIM 回复）由单元测试覆盖；连接/重连路径按 mqtt/ioredis 标准事件实现，现场上线前需做一次真实 broker 联调。
- 真实遥测：非 simulator 模式不伪造运动；`POST /api/ingest/telemetry`（`x-edge-token`）写入内存覆盖，`synthetic=false`，支持全量/部分数组更新（未传数组沿用上次覆盖值）；simulator 模式仍生成演示遥测（`synthetic=true`），覆盖会被保存但不生效。

### 9.2 演练模拟器（默认）

- 自动演练（`source.mode=simulator` 且 `alarm.autoSimulate=true`）：启动后约 **4s** 注入第 1 条 **warning**（优先 `site.scenarios` 中 severity=warning 的项），约 6.5s 第 2 条 warning，约 10s 第 3 条（critical/任意）——活跃上限 3、不会一上来满屏 critical；之后每 2s 以 `injectRatePerDevice × 已登记设备数 × 2` 的概率在活跃 <3 时补充；每条到 `autoClearMinSeconds..autoClearMaxSeconds` 自动 `cleared`。`autoSimulate=false` 时不做任何自动注入（仍允许手动 trigger/clear）。
- 场景来自 `site.yaml` 的 `scenarios`（如 `crane-fork`→UL03/20 短叉出叉超时、`agv-estop`→12112/G1000 急停触发、`arm-servo`→PL34/ARM-202 J2 轴伺服过流、`conveyor-jam`→CP33/CONV-210、`lift-door`→D-LF01/LIFT-101 1F 层门联锁断开、`wrapper-film`→F3-WRAP1/WRAP-201 膜卷断膜、`palletizer-jam`→PL35/PAL-209 纸箱来料堵塞、`comm-loss`→411/LINK-001）。
- 告警文案/严重度/建议来自 `devices.yaml` 的 `alarmProfiles`（按 `device.profile ?? device.type` 解析）；`location = 楼层中文名 · zone`；未知设备/未知码使用兜底（见 §9.3）。

### 9.3 未知设备 / 未知告警码兜底

| 情形 | 处理 |
|------|------|
| 已知设备 + 已登记 code | 文案/severity/advice 来自该设备 profile（支持 `s7Value` 匹配）；`deviceName/type/floor/zone` 来自 devices.yaml；`location` 富化 |
| 已知设备 + 未登记 code | 保留设备信息；`label` 用事件自带 label，否则 `未登记告警 <code>`；`severity=warning`；`advice` 提示核对告警码映射 |
| 未知设备 + 已登记 code | 文案沿用全局告警字典（按 code 索引）；`deviceName=未知设备 <deviceId>`；`deviceType` 按 code 前缀推断（`SRM-`→stacker、`CONV-`→conveyor、`ARM-`/`PAL-`→arm、`LIFT-`→lift、`WRAP-`→wrapper、`AGV-`→agv，否则 conveyor）；`floor=1F`、`zone=未登记区域`、`location=一层 · 未登记区域（类型）` |
| 未知设备 + 未登记 code | 同上，`label = 事件 label ?? 未登记告警 <code>`，`severity=warning` |

未知设备/码**不拒绝事件**（384/404 不会因数据不熟而丢告警），始终生成可展示、可确认、可清除的告警实例；并在启动/reload 诊断中提示 `plc 设备未登记` 等。

### 9.4 链路演示与幂等/乱序

`POST /api/demo/scenario`（`site.demo=true` 或 `source.mode=simulator` 才开放；设置 `ADMIN_TOKEN` 时需 `x-admin-token`/Bearer）：

| action | 行为 | 返回要点 |
|--------|------|---------|
| `trigger` | 注入 raised：`scenarioId` 或 `deviceId+code`；都不给自动挑未占用场景；未知设备/码走兜底；同码活跃则合并（`merged=true`，不重置自动恢复定时器） | `record/alarm`、`event`、`queued`、`merged`、`autoClearInMs`、`ingest` |
| `clear` | 以 cleared 事件结束匹配活跃告警（scenarioId / deviceId(+code) / 默认最近一条活跃）；同时取消该故障自动恢复定时器 | `record`、`event`、`queued`、`ingest` |
| `burst` | 连续注入 ≤6 条（`count`，默认 4），优先不同设备/场景 | `records`、`events`、`queued` |
| `reset` | 取消全部定时器/故障；恢复链路、丢弃暂停队列；对所有活跃告警发 cleared；重新开始渐进演练（autoSimulate=true 时） | `cleared`、`records`、`discardedQueued` |
| `pause-link` | 暂停事件消费（模拟链路中断）：之后校验通过的事件进入内存待消费队列（上限 5000），不落库/不分配 seq/不广播 alarm；`link.paused=true`；写入 `demo.event link.paused` | `paused`、`alreadyPaused`、`queued` |
| `resume-link` | 恢复消费，FIFO 排空队列并应用（期间重复按 eventId 幂等）；广播 `link.resumed`（含处理摘要）并即时 metrics | `drained{accepted,duplicates,rejected,errors,applied,ignored,emitted,queued}` |
| `replay` | 将最近一条已处理事件（同 eventId）重新 ingest → 验证幂等（`duplicates=1`，不改变状态） | `eventId`、`duplicates`、`deduplicated`、`result` |
| `duplicate` | 用当前活跃告警的 raised 事件原样重发（同 eventId）→ `duplicates=1`，`repeatCount/updatedAt` 不变 | `alarmId`、`eventId`、`duplicates`、`unchanged`、`repeatCountBefore/After`、`result` |
| `out-of-order` | 对当前活跃告警发一条 `sourceTs` 早 10s 的迟到 raised（新 eventId）→ 水位判定为 stale：`ignored=1, applied=0`，`repeatCount/updatedAt` 不变 | `alarmId`、`staleEventId`、`staleSourceTs`、`ignored`、`applied`、`unchanged`、`result` |

- 暂停期间 `replay/duplicate/out-of-order` 会进入队列，幂等/乱序判定延后到 `resume-link` 排空时生效（响应 `queued=true`）。`reset` 会恢复链路并丢弃暂停队列。
- 所有演练动作写 `audit_log`（`demo.trigger/clear/burst/reset/pause-link/resume-link/replay/duplicate/out-of-order`）。
- 暂停队列为内存结构（不持久化）；服务重启会丢弃暂停期间未消费事件（演练语义，不是现场链路）。

---

## 10. 配置说明

### 10.1 配置文件（`config/`，只读）

| 文件 | 关键内容 | 热重载 |
|------|---------|--------|
| `site.yaml` | `site`（名称/时区/demo/contact）、`floors`、`cameras`、`zones`、`scenarios` | ✅ 整体热更新 |
| `devices.yaml` | `alarmProfiles`（code/label/severity/advice/s7Value）、`devices`（id/name/type/floor/zone/profile/plc/priority/…） | ✅ 热更新（已有告警保留快照字段；新告警用新字典；不影响历史） |
| `pipeline.yaml` | `server`、`storage`、`alarm`、`push`、`source` | 部分热更新（见下） |
| `plcs.yaml` | PLC 连接与点位（gateway 使用；server 纳入校验与 configVersion） | 网关重启生效；server reload 仅更新 configVersion |

- `configVersion = sha256(site.yaml 内容 + devices.yaml + pipeline.yaml + plcs.yaml)` 取前 16 位；任一文件内容变化即变化（与 mtime 无关）。`/api/health`、bootstrap、snapshot、`config.reloaded` 均携带。
- **校验**（Zod）：必填字段、枚举、唯一设备 id、告警码全局唯一、`sqliteFile` 只允许安全文件名（禁止路径分隔符/`..`）、`wsPath` 必须以 `/` 开头且不能在 `/api` 下、`autoClearMinSeconds ≤ autoClearMaxSeconds`、mqtt/redis 模式所需子配置、PLC 协议/地址结构等。校验失败：启动直接失败并打印字段级错误；reload 返回 400 并**保留旧配置**。
- **服务启动时**：`server`、`storage` 必须重启生效；`source.mode/mqtt/redis` 必须重启生效。热重载生效：`site`、`devices`、`plcs`（版本）、`alarm.*`、`push.telemetryHz/metricsHz/heartbeatMs/replayBufferSize`、`source.edgeToken`。对需重启字段，reload 保留旧运行值并在 `restartRequired` 中列出，同时广播新 `configVersion`（提示客户端配置已变，但运行态待重启）。  
  > 注意：若使用环境变量/测试 overrides 覆盖了某些 pipeline 字段（如 `PIPELINE_AUTO_SIMULATE=false`），override 优先级高于 yaml；reload 时 override 仍生效（测试/部署隔离需要）。生产不要同时用 override 与手改同一字段。
- `alarm`：`clearDebounceMs`（复燃窗口，默认 800）、`repeatMergeMs`（updated 广播节流窗口，默认 5000）、`autoClearMin/MaxSeconds`（18/42）、`autoSimulate`、`injectRatePerDevice`（当前 0.0018）、`allowAck`（REST ack/clear 开关）。
- `push`：`wsPath`（默认 `/ws`，改需重启）、`heartbeatMs`（15000）、`replayBufferSize`（4000，可热调；缩小会立即淘汰旧事件并按新容量续传判定）、`telemetryHz`（4）、`metricsHz`（1）。
- `source`：`mode`、`edgeToken`（热更新；**上线前必改**，当前为仓库演示值）、`mqtt{url,topic,username?,password?,clientId?,qos?}`、`redis{url,stream,group,consumer,blockMs,batch}`。
- `storage`：`dir`（相对项目根解析；`PIPELINE_STORAGE_DIR` 可覆盖）、`sqliteFile`、`retentionDays`。

### 10.2 环境变量

| 变量 | 作用 |
|------|------|
| `PORT` / `HOST` | 监听端口/地址（覆盖 pipeline.server；默认 8787 / 0.0.0.0） |
| `NODE_ENV=production` | 生产 CORS 收紧（仅本地源 + publicUrl；非 production 或 `site.demo=true` 时允许任意来源） |
| `EDGE_TOKEN` | 覆盖 `source.edgeToken`（ingest 鉴权） |
| `ADMIN_TOKEN` | 设置后 `/api/admin/*`、`/api/demo/*` 需 `x-admin-token` 或 `Authorization: Bearer <ADMIN_TOKEN>` |
| `PIPELINE_STORAGE_DIR` / `PIPELINE_SQLITE_FILE` | 数据目录/库文件（测试隔离/部署挂载） |
| `PIPELINE_AUTO_SIMULATE` / `PIPELINE_ALLOW_ACK` | 布尔覆盖（`false/0` 等） |
| `PIPELINE_CLEAR_DEBOUNCE_MS`、`PIPELINE_REPEAT_MERGE_MS`、`PIPELINE_TELEMETRY_HZ`、`PIPELINE_METRICS_HZ`、`PIPELINE_REPLAY_BUFFER_SIZE`、`PIPELINE_HEARTBEAT_MS` | 调优/测试 |
| `PIPELINE_CONFIG_DIR` | 配置目录（默认 `<root>/config`） |
| `PIPELINE_ROOT_DIR` | 强制项目根（默认从模块位置向上探测含 `config/site.yaml`+`package.json` 的目录） |
| `LOG_LEVEL` | `debug|info|warn|error|silent` |
| `REDIS_PENDING_IDLE_MS` / `REDIS_RECOVER_INTERVAL_MS` | Redis Streams pending 认领阈值/周期 |
| `GATEWAY_*` | 网关专用（见 GATEWAY_S7.md） |

### 10.3 热重载流程（`POST /api/admin/reload`）

1. 重新读取并校验四份 YAML；失败 → 400，旧配置/运行态不变（仅记录日志）。
2. 比较新旧：`site/devices/alarm/push(节奏与缓冲)/source.edgeToken/plcs` 热应用；`source.mode/mqtt/redis/server/storage/push.wsPath` 等需重启字段保留旧运行值 → `restartRequired[]`。
3. 重建 `AlarmCatalog`（设备视图/告警字典/场景）；更新服务、遥测、Hub 选项、推送定时器；模拟器重建自动演练定时器（已有故障/自动恢复定时器保留）。
4. 广播 `config.reloaded{seq,ts,configVersion,devices}`（WS 全部客户端 + SSE；入环形缓冲），随后立即广播一条 `metrics`；写入 info 日志（含版本前后/重启字段）。
5. 响应：`{configVersion, configVersionBefore, devices, scenarios, applied[], restartRequired[], warnings[]}`。
6. 现有告警记录保留触发时快照（label/deviceName/advice 等不回溯改写）；新告警使用新配置。前端可在收到 `config.reloaded` 后刷新 `/api/bootstrap` 或 `/api/site`。
7. **不写 `config/`**：reload 只读文件；不会生成临时目录或改写 YAML（`config/.site.yaml.*.tmpdir` 若出现，来自外部编辑工具/其他脚本，与本服务无关）。

---

## 11. S7 边缘网关要点

（完整说明见 [GATEWAY_S7.md](./GATEWAY_S7.md)）

- 读取 `plcs.yaml`/`devices.yaml`/`pipeline.yaml`；每台 PLC 一个轮询循环：`S7Reader`（nodes7）按 `pollMs` 合并读点（`setTranslationCB` + `addItems` + `readAllItems`）；超时/质量不良/连接失败 → 丢弃连接、指数退避重连（基数/上限可配）；连续 `failThreshold` 次失败判定 PLC 通信丢失 → 该 PLC 下所有设备 `LINK-001 raised`；恢复后 `LINK-001 cleared`。
- 地址翻译：配置里的 `DB120,DBX0.0 → DB120,X0.0`、`DBW2 → W2`、`DBD4 → D4`、`DBB0 → B0`；原生 `INT/REAL/DINT/...` 透传；`M/I/Q` 等区域透传。`dry-run` 会打印映射与校验错误。
- 边沿：`alarmFlag` 连续 `debouncePolls`（默认 2）次一致才确认；`alarmCode` 原始值优先按 profile 的 `s7Value`/`code` 映射，否则 `ALM-<value>`（空值 `ALM-UNKNOWN`）；同码重复不重复发；换码先发旧码 `cleared` 再发新码 `raised`；`heartbeat` 点位连续 `heartbeatTimeoutMs`（默认 3000ms）未读到 true → 该设备 `LINK-001 raised`，恢复 → cleared。
- 事件：`eventId=uuid`、`deviceId`、`code`、`state`、`source:'s7'`、`sourceTs=边缘毫秒时间`、`edgeSeq` 单调递增并持久化。每个事件先入 outbox（SQLite，`data/runtime/gateway-outbox.sqlite`，可配），再批量 POST；服务端 200 才删除；失败指数退避（500ms→30s 带抖动）；401/400 也保留重试并告警日志（令牌修好后自动补传）。
- 重启：恢复 `edgeSeq`、`raisedCode`、`linkDown`、`plcDown`；续传 outbox；对仍未恢复设备发新 `raised`（`reassert`）→ 服务端同码合并 `repeatCount`；若服务端换库/丢数据则重建实例（消除重启基线盲区）。
- CLI：`--dry-run`（校验 + 摘要）、`--simulate`（内存模拟读数，不连接 PLC；`--duration` 用于 smoke）、`--backend`、`--token`、`--outbox`、`--debounce-polls`、`--heartbeat-timeout-ms`、`--fail-threshold`、`--backoff-base-ms`、`--backoff-max-ms`、`--simulate-interval`、`--config-dir`。
- **nodes7 API 说明**：`node_modules/nodes7/nodeS7.js`（v0.3.18）实际方法为 `initiateConnection(options, cb)`、`setTranslationCB(cb)`、`addItems(names)`、`readAllItems(cb(anythingBad, values))`、`dropConnection(cb?)`；并非 `init(callback)`。实现按实际 API 编写，并在 `gateway/nodes7.d.ts` 声明。

---

## 12. 压测、验收指标与已执行验证

### 12.1 功能验收清单（均已自动化或脚本覆盖）

| 验收项 | 验证方式 | 结果 |
|--------|---------|------|
| 重复 eventId 幂等（HTTP/WS/重启后） | `state-machine.test.ts`、`api.test.ts`、`persistence.test.ts` | ✅ |
| raised→cleared、历史保留、ack/clear、审计、指标 | `state-machine.test.ts`、`api.test.ts` | ✅ |
| 复燃（debounce 内 restored 原实例；超时新实例） | `state-machine.test.ts` | ✅ |
| 不同 code 切换（旧 cleared + 新 raised；旧 cleared 迟到不误解） | `state-machine.test.ts` | ✅ |
| 乱序 sourceTs / edgeSeq（迟到 cleared 不解除、迟到 raised 不复活） | `state-machine.test.ts`、`demo.test.ts`（out-of-order）、`scripts/edge-sim.ts` | ✅ |
| 未知设备/未知码兜底 | `state-machine.test.ts`、`api.test.ts`、`demo.test.ts` | ✅ |
| WS 首连 hello+snapshot、alarm/ack/clear 广播、resync、ping/pong、seq 严格递增 | `ws.test.ts` | ✅ |
| lastSeq 续传（`?lastSeq=`、in-band hello；0/越界 → snapshot；lastSeq=当前 seq 不 snapshot） | `ws.test.ts`、`scripts/smoke.ts` | ✅ |
| 环形缓冲超界 → snapshot 回退 | `ws.test.ts` | ✅ |
| SSE hello/snapshot/alarm/metrics、Last-Event-ID 续传 | `ws.test.ts` | ✅ |
| 重启恢复（活跃/ack/审计/seq/epoch/eventId/WS snapshot） | `persistence.test.ts` | ✅ |
| 保留期清理 | `persistence.test.ts` | ✅ |
| 配置校验/哈希/环境变量/热重载/非法回滚/restartRequired | `config-adapters.test.ts` | ✅ |
| MQTT/Redis 载荷解析映射、XREADGROUP/XAUTOCLAIM 回复解析 | `config-adapters.test.ts` | ✅ |
| 演练 trigger/clear/burst/reset/pause/resume/duplicate/replay/out-of-order；自动演练节奏（~4s warning、autoClear、reset 后重来） | `demo.test.ts`、`scripts/smoke.ts` | ✅ |
| 网关：地址翻译、去抖、s7Value 映射、换码、心跳/PLC 丢失 LINK-001、重启 reassert、outbox 退避重试 | `gateway.test.ts` | ✅ |
| 网关 --simulate 全链路 | `scripts/smoke.ts`（真实启动 CLI 子进程） | ✅ 5 条事件上传、outbox 0、3 实例（2 cleared + 1 active）、富化正确 |
| 网关闭线 outbox 持久化 → 重启续传 | 手工验收（见 §12.3） | ✅ 停后端期间 3 条待发（attempts 3~5 退避）；重启后上传、服务端 5 实例、outbox 0 |
| 静态资源/SPA fallback/`/api` 404 | `api.test.ts` | ✅ |
| 端到端冒烟 | `npx tsx scripts/smoke.ts` | ✅ **19/19** |
| HTTP 幂等/乱序模拟 | `npx tsx scripts/edge-sim.ts` | ✅ **10/10** |
| 类型检查 | `npx tsc -p server/tsconfig.json --noEmit` | ✅ 0 错误（含 server/gateway/scripts/tests） |
| 单元+集成测试 | `npx tsx --test "server/tests/*.test.ts"` | ✅ **45/45**（见 §12.4） |

### 12.2 压测方法（交付后建议在目标环境执行）

1. **Ingest 吞吐/延迟**：用 k6 / autocannon / 自写 Node 批量脚本，以 200 条/批（网关批量 100）向 `/api/ingest/events` 持续发送合成事件（混合重复、乱序、不同设备），逐步加压到 500~2000 事件/s，观察 P50/P95/P99、`processed_events`/`alarms` 行数、SQLite WAL 文件大小、事件循环延迟、内存。  
   参考命令（需另装 autocannon）：`npx autocannon -m POST -H "content-type: application/json" -H "x-edge-token: <token>" -b @events.json -c 20 -d 60 http://127.0.0.1:8787/api/ingest/events`（`events.json` 每批含 100~200 条唯一 eventId；注意文件体积 ≤1MB）。
2. **WS 扇出**：用 `ws` 客户端脚本建立 200/500 个连接（每连接仅消费、不轮询），以 10~50 告警/s + 4Hz telemetry 推送，观察各端 `RTT`、`bufferedAmount`、服务端 CPU/内存、慢客户端是否按策略丢弃 telemetry。检查 `link.wsClients`、`bufferDepth`、`eventsPerMinute`。
3. **断线续传**：在压测中随机断开/重连（携带 lastSeq），统计 `replayedEvents`、回退 snapshot 次数、客户端状态一致性（比对最终 `/api/alarms?status=all` 与客户端重建结果）。
4. **重启/故障注入**：kill -9 服务端或网关，重启后核对活跃告警/seq/outbox/历史；停后端 30~60s 再恢复，核对网关 pending 补传与服务端 duplicates。
5. **长稳**：默认遥测 4Hz + 60s 自动演练，建议 24h；监控 RSS、SQLite 大小、事件循环 lag、句柄数；定期 `prune`。
6. **SQLite 写入压力**：若目标 > 1000 事件/s 持续，应评估换 PostgreSQL/批事务；当前单事务/事件 + WAL 适合现场规模。

### 12.3 本地已执行的关键验证记录（2026-12-22，本工作树）

- `npx tsx --test "server/tests/*.test.ts"`：**45/45 通过**（11 个状态机 + 8 个 API/静态资源 + 4 个演练 + 5 个 WS/SSE + 2 个持久化 + 7 个配置/解析 + 8 个网关单测 = 45；最终运行输出 `tests 45 / pass 45 / fail 0`）。
- `npx tsx scripts/smoke.ts`：**19/19 通过**。实测首条自动告警 elapsed≈4054ms（warning=输送机堵包）；续传 `lastSeq=70 → hello.seq=70 → replay 71,74，无 snapshot`；gateway `--simulate --duration 8` 上传 5 条，outbox 0，服务端 3 实例（UL01/02/03，2 cleared + 1 active），标签富化 `3 号堆垛机/短叉出叉超时`。
- `npx tsx scripts/edge-sim.ts`：**10/10 通过**（raised 接受、重复 raised `duplicates=1` 且 repeatCount/updatedAt 不变、cleared + 重复、迟到 raised `ignored=1` 不复活；`duplicatesDropped=2, outOfOrderHandled=1`）。
- 网关闭线续传（同一 outbox）：停后端 → `--simulate --duration 5` 产生 3 条待发（attempts 3~5，`fetch failed` 指数退避，退出时保留）；重启后端 → 再次启动网关：启动时 `待发 3 条`、`reassert 1 条未恢复故障`，全部补传后 outbox pending=0；服务端共 5 实例（含快速复燃恢复原实例的 `repeatCount=1`、reassert 合并 `repeatCount=1`）。
- 网关 `--dry-run`：12 台 PLC / 176 个点位全部通过地址校验（`DBX→X, DBW→W, DBD→D, DBB→B` 抽样打印）。
- `npx esbuild server/index.ts --bundle --platform=node --format=esm --packages=external --outfile=server/dist/index.js`：打包通过（≈183KB）；`server/tsconfig.json` 类型检查 0 错误。
- 静态根因回归：工作树路径含 `.agents`，`res.sendFile(绝对路径)` 被 `send` 当 dotfile → 404；改为 `{root: distDir}` 相对路径后 `/`、`/index.html`、`/favicon.svg`、`/foo`（Accept: text/html）均 200，未知资源/`/api/*` 仍 JSON 404。
- 指标/遥测：`positionsTotal=42336`（DWG 货架 48 排×98 托盘位×9 层×单排单深，12 巷道×4 排）、`palletsStored≈13784`、`occupancyPct≈32.6`（动态）；`craneTotal=12/armTotal=8/agvTotal=146/conveyorTotal=740`；演示 running 区间 `crane 8~11 / arm 6~8 / AGV 12~24 / conveyor 580~660`；AGV `y∈{0,6,12}`；`arms.cycles` 今日循环数千（非 2.5 亿）。

### 12.4 测试命令

```bash
# 单元 + 集成测试（随机端口 + 临时 SQLite；不依赖 8787 / 正式数据目录）
npx tsx --test "server/tests/*.test.ts"          # 或 npm run test:server

# 类型检查（server + gateway + scripts + tests；root tsconfig 由 lead 统一维护）
npx tsc -p server/tsconfig.json --noEmit

# 端到端冒烟（临时端口；会真实启动 gateway --simulate 子进程）
npx tsx scripts/smoke.ts

# HTTP 幂等/乱序模拟（需后端已启动；默认 http://127.0.0.1:8787）
npx tsx scripts/edge-sim.ts --token <edgeToken>

# 网关
npx tsx gateway/index.ts --dry-run
npx tsx gateway/index.ts --simulate --duration 12 --backend http://127.0.0.1:8787

# 打包（lead 统一构建；也可先验证）
npx esbuild server/index.ts --bundle --platform=node --format=esm --packages=external --outfile=server/dist/index.js
```

> 测试不依赖固定 8787 端口与正式数据目录：每个用例用 `port: 0` + `os.tmpdir()` 临时目录；`scripts/smoke.ts` 亦使用临时端口/目录，并在结束时清理（Windows 上偶尔因 SQLite WAL 文件释放延迟残留临时目录，不影响结果）。

---

## 13. 已知限制与演进路线

### 13.1 已知限制

1. **单节点 SQLite**：写入串行、无水平扩展。单基地规模足够；多实例/高写入需替换 PostgreSQL 等并处理共享 `seq`（当前 `seq` 在单进程 DB 内自增）。SQLite 同步 API 在高并发 ingest（>1000/s 持续）会阻塞事件循环，需压测确认上限或换存储。
2. **事件去重窗口 = 保留期**：`processed_events` 超过 `retentionDays` 被清理；若网关离线/重试超过保留期后再投递旧 eventId，会被当作新事件。现场 30 天窗口远大于任何合理离线时长；如需永久幂等，可保留 eventId 摘要表或延长保留期。
3. **WS 环形缓冲为内存态**：服务重启后缓冲清空；`lastSeq < 重启时 seq` 的客户端回退 snapshot（状态不丢，来自 SQLite）。重启前缓冲内的事实消息不会重放，但 snapshot 覆盖最终状态；`config.reloaded`/`demo.event` 等瞬时通知在回退 snapshot 时不会补发（前端以 snapshot.configVersion 为准）。
4. **遥测/metrics 可丢**：不入缓冲、不重放；慢客户端（`bufferedAmount>阈值`）跳过 telemetry/metrics。这是设计取舍（运动动画可丢，告警不可丢）。
5. **真实遥测需自带**：非 simulator 模式不生成演示运动；未 `POST /api/ingest/telemetry` 时数组为空（`synthetic=false`）。`positionsTotal/pallets/inbound/outbound/throughput` 等经营 KPI 仍为演示估算（未接 WMS/WCS），仅告警计数来自事实库；真实模式 running 数只统计 ingest 覆盖中已接入设备（总量用布局常量）。
6. **布局总量 vs 已接入设备**：`devices.yaml` 只列 54 台演示/已接入设备（12 堆垛机、8 机械臂、2 提升机、3 缠膜机、22 AGV、7 输送线）；`metrics.site` 的 `agvTotal=146/conveyorTotal=740/positionsTotal=42336` 为三维布局总量，遥测只覆盖已接入设备；前端需按设备 id 合并（未接入设备的运动/状态不在 telemetry 里）。
7. **演练自动告警为演示语义**：`injectRatePerDevice` 概率注入仅用于演练；`autoSimulate` 在 `source.mode≠simulator` 时不自动注入；`demo` 接口受 `site.demo`/`mode` 与可选 `ADMIN_TOKEN` 保护，但**默认查询 API/WS/SSE 不鉴权**——生产必须置于内网/反向代理鉴权后。
8. **`allowAck=false`** 只限制 REST ack/clear；`/api/demo/scenario` 的 clear/reset 属演练通道不受其限制（演练接口本身受 demo 守卫）。生产真实模式 `site.demo=false` 时 demo 接口 403。
9. **MQTT/Redis 未连真实 broker 做集成测试**：仅纯解析映射单测 + 按库标准 API 实现；上线前需现场联调。Redis 毒消息（无法解析）会被 ACK 丢弃并打日志（避免永久 pending）；如需死信队列由部署侧按日志补充。Redis Streams 依赖 Redis 持久化配置（AOF/RDB）；本服务不管理 Redis 高可用。
10. **链路暂停队列为内存（≤5000）**：仅演练演示；服务重启会丢弃暂停期间积压事件。暂停期间所有来源（含 HTTP ingest）都排队不落库，响应 `accepted+queued` 但未去重（恢复排空时按 eventId 去重）。
11. **网关不转发位置遥测**：网关读取 `posX/liftY/forkZ/load`（已纳入合并读点/校验），但当前仅 alarmFlag/alarmCode/heartbeat 驱动事件与上传；若需真实位置替换前端动画，需扩展 `POST /api/ingest/telemetry` 的网关侧映射（接口已提供）。
12. **网络与时钟**：乱序判定依赖可信 `sourceTs`；网关主机需 NTP 对时（否则与其它边缘源/人工复位的时间比较可能偏差）。`sourceTs` 超过服务器未来 24h 会被钳制为当前时间；缺失时用接收时间。
13. **`telemetrySnapshot.synthetic`**：演示模式为 `true`；非演示模式为 `false`（无论是否已有覆盖）。前端应据此显示「演示动画」标识。
14. **策略未实现**：`suppressed` 状态/`resync.required` 主动发送/历史归档到冷存储/告警升级与通知（短信/钉钉）/多租户 RBAC 为后续演进；当前 `resync.required` 仅在协议中预留。

### 13.2 演进路线

1. **存储升级**：抽离 `FactStore` 接口 → PostgreSQL（事务、行锁）+ 时序库/对象存储归档；多实例时 `seq` 改为集中分配（DB 序列/Redis INCR）并共享重放日志（Redis Streams/Kafka）。
2. **传输升级**：多基地汇总时前端推送层不动，接入层换 NATS JetStream / Kafka；边缘网关增加对应 output（当前 outbox 事件已是标准 `AlarmEventInput`，可直接投递）。
3. **OPC UA A&C**：新建产线可直接接 OPC UA 客户端订阅；`AlarmEventInput` 映射 ConditionId/EventId/Retain/Ack；状态机保留作为跨源统一告警视图。
4. **智能运维**：基于 `processed_events`/`audit_log` 做 MTBF/MTTR、告警风暴抑制、同源相关性分析；`repeatCount`/抖动统计作为规则输入。
5. **通知与联动**：在 `onCommand`/状态机事件上挂通知通道（钉钉/短信/声光）；与 WCS/WMS 工单联动。
6. **前端协议增强**：保持 `shared/protocol.ts` 向后兼容，可选字段扩展（如 `restoredAt`、`clearedBy`、告警分组）——需先经协议评审。

---

## 14. 旧系统迁移建议

### 14.1 迁移原则

- **先只读旁路、后切换**：新旧链路并行，网关只读（绝不写 PLC），新系统不控制现场；以「影子运行」对比告警触发/恢复时刻与内容。
- **配置先行**：把旧系统硬编码的告警码/标签/严重度/建议迁入 `devices.yaml` 的 `alarmProfiles`，为每个编码补充 `s7Value`（PLC 原始字值）或确认按 `code` 匹配；核对 `alarmFlag` 语义（保持型/脉冲型/取反）与 `alarmCode` 数据宽度（DBW→WORD 16 位、DBD→DWORD 32 位；有符号用 INT/DINT；REAL 用 `DBx,REALn`）。
- **先测点、后开告警**：`gateway --dry-run` 全量校验地址；现场逐台 PLC 连通性/读数验证（可临时 `--simulate` 验证后端链路）。
- **时间基准**：所有网关/服务器 NTP 对时；记录 PLC 与服务器时钟偏差。
- **审计与权限**：切换前设置 `EDGE_TOKEN`/`ADMIN_TOKEN`，限制 `ingest`/`demo`/`admin` 的来源；生产 `site.demo=false`、`source.mode=http`、`autoSimulate=false`（或按演练需求保留）。
- **回滚预案**：保留旧采集器与 Redis 键；`source.mode` 可快速切回（需重启）；网关 outbox 是本地文件，回滚不丢历史事件；旧库历史不迁移（新系统从切换时刻起算历史；如需保留旧历史可离线映射导入 `alarms` 历史表）。

### 14.2 阶段计划（建议 2~3 周）

| 阶段 | 目标 | 关键动作 | 退出标准 |
|------|------|---------|---------|
| P0 盘点（1~2 天） | 告警清单与点表 | 导出旧系统告警码/点位/标签/严重度；对照 `plcs.yaml`/`devices.yaml` 补全 `s7Value`；确认 DB 地址与数据类型；确定心跳位 | `--dry-run` 全绿；告警码映射评审通过 |
| P1 影子运行（3~5 天） | 新链路只读并行 | 部署网关（source.mode=http、site.demo=false、autoSimulate=false），后端开 WS/SSE；旧链路继续运行；每日对账：同一故障的触发/恢复时刻差、文案/设备/楼层/区域一致；调 `debouncePolls`/`pollMs` 抑制抖动 | 连续 3 天告警事件对账一致率 ≥99%；误报/漏报为 0（差异均有解释） |
| P2 读路径切换（1~2 天） | 大屏/运维台改新推送 | 前端切到 `/api/bootstrap` + WS（`lastSeq` 重连）；停掉前端轮询；旧 Redis 原始值可保留只读；观察首屏/续传/背压与多终端 | 大屏延迟 <1s；断线重连 30 分钟无状态偏差；24h 无前端轮询请求 |
| P3 控制面切换（1 天） | ack/clear 与审计上线 | 控制台 ack/clear 走新 API；`allowAck=true`；设置 `ADMIN_TOKEN`；培训值班人员；旧清除接口/脚本下线 | 审计记录完整；人工复位与模拟器/网关状态一致（复位后不立刻复燃，除 debounce 窗口） |
| P4 退场与优化（2~3 天） | 旧链路下线 | 旧采集器/扫描程序停用；Redis 原始值键按保留期清理；调 `retentionDays`/`telemetryHz`/`replayBufferSize`；做一次压测与长稳；补运维手册 | 旧链路 7 天无流量后下线；压测/验收指标达标 |

### 14.3 切换验收采样

- 随机抽 20 条旧系统历史告警（critical/warning/正常复位各若干），在测试环境中用同 eventId 重放/触发，核对新系统 label/severity/advice/deviceName/floor/zone/location/时间线。
- 断网演练：拔网关网线 60s → 恢复，核对 outbox 补传且无重复实例；停后端 60s → 恢复同理。
- 重启演练：kill -9 服务端/网关 → 重启，核对活跃告警不丢、不重复、seq 延续、客户端可续传或 snapshot 恢复。
- 抖动演练：`demo pause-link/resume-link` 与 burst；人工快速 clear→re-raise（debounce 内恢复原实例）。
- 切换窗口选择业务低峰；保留旧链路只读 1 个班次作为回滚保障。

---

## 15. S7 轮询与 OPC UA 事件的差异

| 维度 | S7 轮询 + 边缘事件化（本方案） | OPC UA Alarms & Conditions / Subscriptions |
|------|------------------------------|---------------------------------------------|
| 数据来源 | 网关周期读取 DB 的告警字/心跳（S7comm，ISO-on-TCP 102） | OPC UA Server（PLC 或上位机）主动产生 Condition/Event，客户端订阅 |
| 实时性 | 取决于 `pollMs` + 去抖（本方案 120~200ms × 2 ≈ 0.3~0.6s，端到端 <1s） | 毫秒~百毫秒级（Server 事件触发即推送，受订阅采样间隔影响小） |
| 告警语义 | 网关根据 `alarmFlag/alarmCode` 自建（raised/cleared、换码、LINK-001）；ack 在服务端 | 标准 Condition 生命周期（Active/Unacknowledged/Acked/Confirmed/Retained、Branch、Suppressed）；Acknowledge 由 OPC UA Server 定义（通常回写 PLC 或服务端记录） |
| 确认回写 | 不回写 PLC；ack 仅服务端审计 | 若需现场确认，需按 Server 方法/字段回写；复杂且依赖厂商实现 |
| 历史/事件溯源 | 事实库/审计/事件日志；可回放 | 事件订阅通常不带长期历史；需历史服务器（HA）或自行落库 |
| PLC 配置要求 | 仅需 DB 可读（S7-1200/1500：允许 PUT/GET、非优化 DB；注意安全暴露面） | 需 OPC UA Server 启用与授权、信息模型工程组态（A&C、Alarm 类型、事件订阅）、证书/用户管理 |
| 带宽/负载 | 每 PLC 每 `pollMs` 一次合并读（数十点位，极小报文） | 订阅参数可控，低负载；但会话/订阅管理复杂，事件风暴需队列上限与过滤 |
| 连接可靠性 | 需自行实现超时/退避重连（本方案已做）；无会话状态 | OPC UA 会话/订阅有标准重连与恢复机制（需正确实现），Server 侧有队列限制 |
| 浏览器接入 | 后端 WS/SSE 直接推（无需浏览器懂 S7/OPC UA） | 需要 OPC UA 客户端/网关桥接到 Web（浏览器无原生 OPC UA） |
| 工程成本 | 中低：网关已实现；点表配置化；可复用现有 S7 网络 | 中高：信息模型、Server 许可/组态、客户端订阅、Ack 回写、证书/安全策略；存量 S7 项目常无 A&C 组态 |
| 适用场景 | 存量 S7 产线、告警字集中、预算/周期紧、需快速交付与演练 | 新建 OPC UA 原生产线、要求标准化 A&C 语义与跨厂商互操作、有 OPC UA 团队/平台 |

**结论**：本方案并非否认 OPC UA，而是承认现场事实：存量 S7-1200/1500 的告警通常只是 DB 里的告警字/心跳位。把轮询做在边缘、只输出事件，已经将端到端延迟压到 <1s 并消除采样丢失/重启盲区；同时协议与状态机兼容未来 OPC UA 接入（`EventSource` 已含 `lothar` 等可扩展来源）。新建产线若原生提供 OPC UA A&C，可将其事件映射为 `AlarmEventInput`（保留 ConditionId/EventId 到 eventId/edgeSeq 的映射）接入同一状态机，实现「一套告警视图、多源接入」。

---

## 16. 附录

### 16.1 源码结构

```
scada3d/
├─ shared/protocol.ts          # 协议（只读；前后端/网关/测试共用）
├─ config/                     # site/devices/pipeline/plcs（只读运行时配置）
├─ server/
│  ├─ index.ts                 # 入口：启动/日志/SIGINT/SIGTERM
│  ├─ app.ts                   # createRuntime + Express 5 路由 + 静态/SPA + 热重载 + 优雅退出
│  ├─ config.ts                # YAML 读取/Zod 校验/哈希/环境变量/诊断
│  ├─ catalog.ts               # 设备视图/告警字典/富化/兜底
│  ├─ alarm-service.ts         # 状态机（幂等/实例/乱序/复燃/ack/clear/暂停队列/指标）
│  ├─ db.ts                    # SQLite 事实库（alarms/processed_events/watermarks/audit/meta）
│  ├─ events.ts                # 事件校验/归一化
│  ├─ push.ts                  # ReplayBuffer + WsHub + SseHub
│  ├─ telemetry.ts             # 演示遥测/真实覆盖/站点指标
│  ├─ simulator.ts             # 自动演练 + trigger/clear/burst/reset
│  ├─ demo.ts                  # 演示动作路由（pause/resume/replay/duplicate/out-of-order…）
│  ├─ sources/{parse,mqtt-source,redis-source}.ts
│  ├─ errors.ts/logger.ts/protocol-types.ts/time-utils.ts
│  ├─ tsconfig.json            # server+gateway+scripts+tests 类型检查（root tsconfig 由 lead 维护）
│  └─ tests/*.test.ts          # 45 个测试（state-machine/api/demo/ws/persistence/config-adapters/gateway）
├─ gateway/
│  ├─ index.ts                 # CLI/dry-run/simulate/PLC 循环/重连退避/优雅退出
│  ├─ edge-state.ts            # OutboxStore + EdgeEngine + OutboxUploader
│  ├─ s7-reader.ts             # nodes7 连接/地址翻译/点位合并/读数归一化
│  ├─ sim-reader.ts            # --simulate 内存读数
│  └─ nodes7.d.ts              # nodes7 最小类型声明
├─ scripts/{edge-sim.ts, smoke.ts}
├─ docs/{ALARM_ARCHITECTURE.md, API.md, GATEWAY_S7.md}
├─ data/runtime/               # 默认 SQLite 数据目录（运行时生成）
└─ dist/                       # 前端构建产物（生产由 server 静态服务；SPA fallback）
```

### 16.2 关键设计决策速查

| 决策 | 选择 | 理由 |
|------|------|------|
| 告警事实 | SQLite WAL（`node:sqlite`） | 零外部依赖、事务/持久化/崩溃恢复；单基地规模足够 |
| 幂等键 | `eventId`（边缘生成 uuid，稳定） | 重试/重放安全；服务端按主键去重 |
| 顺序键 | `(sourceTs, edgeSeq)` | 设备时间优先，边缘序号解同毫秒并列 |
| 复燃窗口 | 墙钟 `clearDebounceMs` + 顺序键不早于 cleared | 先恢复再确认抖动；避免旧 raised 误恢复 |
| 重复 raised 广播 | leading-edge 节流 `repeatMergeMs` | 降低界面噪声，状态/计数始终准确 |
| 续传 | 事实消息环形缓冲 + `evictedUpToSeq`/`baselineSeq` 判定 | 内存小、语义清晰；超界回退 snapshot |
| 背压 | 丢弃 telemetry/metrics，保留 alarm；极端积压断开 | 高频可丢，告警强一致 |
| seq | 每次广播分配并持久化；pong 不占 seq | 重启延续；客户端可单调推进 lastSeq |
| 热重载 | 运行态安全子集热更新；需重启字段保留旧值并提示 | 不让半生效配置造成不一致 |
| 未知设备/码 | 不拒绝，生成兜底实例 | 告警优先于数据完整性；现场点表滞后不丢告警 |

### 16.3 术语

- **eventId**：一次边缘状态变化（raised/cleared）的稳定唯一标识（uuid），幂等键。
- **edgeSeq**：边缘网关单调递增序号（持久化），用于同毫秒 tie-break 与丢失检测参考。
- **seq**：服务端全局广播序号（持久化），用于 WS/SSE 续传与顺序。
- **epoch**：数据库纪元 uuid；同库重启不变，换库变；客户端据此识别数据源重置。
- **实例 id**：告警实例（设备+code 持续期间）的 UUID。
- **水位（watermark）**：每设备已接受事件的最大 `(sourceTs, edgeSeq)`。
- **复燃（restore）**：cleared 后 debounce 窗口内同码再次 raised，恢复原实例。
- **outbox**：网关本地持久化待投递事件队列（SQLite）。
- **环形缓冲**：服务端内存中可重放的事实消息窗口（容量 `replayBufferSize`）。

---

*本方案由「实时告警与数据链路」实现（server/gateway/scripts/docs）与项目协议（shared/protocol.ts）共同定义；如与协议字段冲突，以 `shared/protocol.ts` 为准。*
