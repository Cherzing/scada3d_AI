# 与既有 WCS 后端对接（RabbitMQ 告警桥）

> 目标：把现场既有 `hengan_cq_wcs_backend` 的 SCADA 告警，可靠地送进三维孪生，而不是再维护一条“Redis 原始值 → 定时扫描 → 3D 轮询”的旧链路。

## 1. 现有系统的事实（只读确认，未改一行 Java）

- 后端路径：`D:\Work\Program\01_git_project\hengan_cq_wcs_backend`
- 技术栈：Spring Boot 3.5 / RuoYi-Vue-Plus / RabbitMQ / Redis / IFD WES/WCS 模块；含 Lothar AGV 接口（`LotharInterfaceProperties`，任务创建/取消/继续/完成、告警查询等）。
- 已有 SCADA 告警通道：
  - 交换机/队列常量：`directExchangeName = "koms"`、`WEB_SCADA_ALARM_SINGLE_Q`、`WEB_SCADA_ALARM_SINGLE_KEY`（`com.ifd.interf.config.RabbitmqModuleConfig`）
  - 消费者：`com.ifd.visu.Consumer.ExceptionRabbitMqConsumer`
  - **当前默认 `visu.scada.alarm.mq-mode=observe`**：只打印 `routingKey` + body 并 `basicAck`，不解析、不落库。`persist` 分支也尚未实现解析落库。
- 结论：现场 WCS 侧已经具备“把 SCADA 告警投到 RabbitMQ”的通道，缺的是**消费、映射、持久化、推送与三维显示**。本项目的桥接就是补这一段。

## 2. 桥接架构

```text
SCADA / WCS  ──publish──▶  exchange koms  ──routingKey──▶  WEB_SCADA_ALARM_SINGLE_Q
                                    │
                          scripts/wcs-rmq-bridge.mjs（默认建独立队列 WEB_SCADA_ALARM_TWIN_Q）
                                    │  字段映射
                                    ▼
              POST /api/ingest/events  (x-edge-token)
                                    │
                   本项目幂等状态机 + SQLite WAL + seq
                                    │  WebSocket 增量
                                    ▼
                              3D 数字孪生
```

- 不需要修改 WCS 的 Java 代码；桥接是独立 Node 进程，可与 WCS 同机或独立部署。桥接默认**不消费 WCS 自己的 `WEB_SCADA_ALARM_SINGLE_Q`**，而是新建 `WEB_SCADA_ALARM_TWIN_Q` 绑定到同一个 `koms` exchange/routingKey，避免与 WCS 的 `ExceptionRabbitMqConsumer` 竞争消费；若现场希望复用原队列，把 `bind: false` 并改 `queue` 即可。
- 语义：桥接对每条消息 **手动 ack**；HTTP 上传失败 → `nack(requeue)` + 1s 退避；无法映射的“毒消息” → 记录 body 后 ack 丢弃（避免卡死队列）。
- 幂等：`eventId` 优先取 WCS 消息的 `eventId/uuid/id/alarmId`；没有时用 `wcs:<deviceId>:<code>:<active>:<ts>` 兜底。服务端仍会按 eventId 去重。
- 不清除 PLC 告警位：桥接只搬运事件；复位语义见 README「真实 PLC 模式」说明。

## 3. 启动

配置：[`config/wcs-bridge.yaml`](../config/wcs-bridge.yaml)

```yaml
rabbit:
  url: amqp://guest:guest@127.0.0.1:5672/
  exchange: koms
  routingKey: WEB_SCADA_ALARM_SINGLE_KEY
  queue: WEB_SCADA_ALARM_TWIN_Q   # 独立队列，不抢 WCS 自己的消费者
  bind: true
  prefetch: 20
twin:
  baseUrl: http://127.0.0.1:8787
  edgeToken: <与 config/pipeline.yaml 的 source.edgeToken 一致>
  source: http   # 必须落在 /api/ingest/events 的允许值内
mapping:
  deviceId: [deviceId, deviceCode, equipCode, equipmentCode, deviceNo, eqpCode, eqpNo]
  code: [alarmCode, alarmCodeValue, code, alarmType, alarmNo, alarmId]
  active: [active, alarmFlag, isAlarm, status, state]
  eventId: [eventId, uuid, id, alarmId]
  sourceTs: [sourceTs, alarmTime, timestamp, createTime, ts, occurTime]
```

```powershell
cd D:\Work\Program\01_git_project\scada3d_new
npm run build
npm start                                  # 先保证 8787 在跑
npm run wcs:bridge -- --self-test          # 只验证字段映射，不连 broker
npm run wcs:bridge -- --once               # 连 broker 消费一条后退出（联调）
npm run wcs:bridge                         # 常驻
```

环境变量覆盖：`RABBITMQ_URL`、`WCS_ALARM_QUEUE`、`TWIN_URL`、`EDGE_TOKEN`、`WCS_BRIDGE_CONFIG`。

## 4. 消息契约与映射

一条消息可以是对象、数组或 `{events:[...]}`；会被展开为 0..N 条 ingest event：

```json
{
  "eventId": "wcs:<id 或推导>",
  "deviceId": "UL03",
  "code": "20",
  "state": "raised",       // raised | cleared（桥接由 WCS 的 active/alarmFlag 归一化）
  "sourceTs": 1797900000000,
  "source": "http",
  "deviceType": "stacker",   // 可选
  "floor": "1F"              // 可选
}
```

- `deviceId` 必须能映射到 `config/devices.yaml` 的 id；否则服务端会以“未知设备”兜底，3D 不能定位。
- `code` 必须能在该设备的 `alarmProfiles` 里找到（或走服务端 `ALM-<raw>` 兜底）；否则只有兜底文案。
- WCS 侧 `active`：支持 `true/false`、`1/0`、`RAISE/CLEAR/ALARM/RECOVERED`、`报警/恢复` 等；未知值默认按 raised。桥接输出时转换为 ingest 的 `state: "raised" | "cleared"`。
- `sourceTs`：毫秒/秒时间戳或 ISO 时间；不能解析时使用接收时间。
- 字段名不一致时只改 `mapping`，不需要改代码。

## 5. 验证状态

已做：

- `npm run test:wcs`：**5/5 映射单元测试通过**（直接 JSON、`data` 包装、数组、`events` 批量、毒消息抛错）。
- `npm run wcs:bridge -- --self-test`：映射样例行通过。
- 项目端 `POST /api/ingest/events` 的幂等/乱序/WS 推送由 `npm run test:server` 45/45 覆盖。

未做 / 需要现场：

- **没有连接真实的 RabbitMQ broker**（本机没有现场 broker，也没有凭据）。
- **没有 WCS `WEB_SCADA_ALARM_SINGLE_Q` 的真实消息样例**：`mapping` 是保守候选字段，首次联调需抓一条 body 核对。
- 没有验证 WCS 侧 `routingKey` 是否与队列一致、消息是否为持久化投递、prefetch/ack 策略是否符合现场。
- 没有字段级确认 WCS “告警码”是否与 `devices.yaml` 的 profile 码一致（还是需要 `s7Value`/映射表）。
- 没有实现反向控制：三维页面只做确认/本地关闭，不向 WCS/PLC 下发复位或任务命令。

**最快联调路径**：在测试 broker 上让 WCS 发一条告警到该队列 → `npm run wcs:bridge -- --once` → 看是否在 `POST /api/ingest/events` 返回 200 并在 `http://127.0.0.1:8787/` 的告警中心出现；若有字段差异，只改 `config/wcs-bridge.yaml` 的 `mapping`。
