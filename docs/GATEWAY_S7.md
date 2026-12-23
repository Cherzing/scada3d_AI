# S7 边缘网关部署与联调手册（nodes7）

> 对应实现：`gateway/index.ts`、`gateway/edge-state.ts`、`gateway/s7-reader.ts`、`gateway/sim-reader.ts`、`gateway/nodes7.d.ts`  
> 配套：[ALARM_ARCHITECTURE.md](./ALARM_ARCHITECTURE.md)（总体方案）、[API.md](./API.md)（`/api/ingest/events` 等接口）。  
> 依赖：Node ≥ 22.5（本项目 Node 24）、`nodes7@0.3.18`（纯 JS，已安装）、Node 内置 `node:sqlite`。**不使用 node-snap7**。

---

## 1. 它做什么（与旧采集的差别）

旧采集：周期把 PLC 原始值（全部点位）写 Redis，后端 10s 扫描 → 采样丢失、延迟高、无事件语义。

本网关：

1. 按 `config/plcs.yaml` 连接每台 S7 PLC，按 `pollMs`（120~200ms）**合并读取**告警字、告警码、心跳与必要点位；
2. 在**边缘**完成去抖、边沿检测、告警码映射、心跳/通信丢失判定，只在状态变化时生成事件（`eventId` + `edgeSeq`）；
3. 事件先写本地 **SQLite outbox**，再批量 `POST /api/ingest/events`（`x-edge-token`）；失败指数退避重试、断网/进程重启都不丢（至少一次；服务端按 eventId 幂等）；
4. 重启后续传 outbox，恢复 `edgeSeq` 与设备状态，并对仍未恢复的故障重新 `raised`（新 eventId）——**消除重启基线盲区**；
5. 默认只读 PLC，不提供写 PLC 的能力/接口。

数据流：

```
plcs.yaml ──► S7Reader(nodes7) ──► EdgeEngine ──► OutboxStore(SQLite) ──► OutboxUploader(HTTP)
                  ▲                     │
             devices.yaml/alarmProfiles │ edgeSeq / raisedCode / linkDown 持久化 (edge_state)
                                        └─ 重启时 reassertOnStartup()
```

---

## 2. 快速开始

```bash
# 在项目根（scada3d）执行；先确保依赖已安装（npm install）
# 1) 只校验配置与点位地址，不连 PLC、不写 outbox、不上传
npx tsx gateway/index.ts --dry-run

# 2) 不连 PLC：用内存模拟读数验证 去抖→边沿→outbox→HTTP 全链路（需后端已启动；--duration 秒后自动优雅退出）
npx tsx gateway/index.ts --simulate --duration 12 --backend http://127.0.0.1:8787

# 3) 真实连接 PLC（默认）
npm run gateway                         # 等价于 tsx gateway/index.ts
#  或：npx tsx gateway/index.ts

# 4) 端到端冒烟（自行拉起临时后端 + 真实 gateway --simulate 子进程；不动 8787/正式数据）
npx tsx scripts/smoke.ts

# 5) 网关单元测试（不连 PLC/后端）
npx tsx --test server/tests/gateway.test.ts
```

`npm run gateway -- --dry-run` 也可（npm 会把 `--` 后的参数传给脚本）。真实运行时必须在**后端**配置 `source.mode: http`（或保持默认 simulator 仅演示；事件仍会被接收但 `link.mode` 显示不一致）：

```yaml
# config/pipeline.yaml
source:
  mode: http
  edgeToken: '<上线前改成强随机值>'
```

修改后需重启后端（`source.mode` 属 restart-required）；`edgeToken` 可热重载。

后端就绪验证：

```bash
curl -s http://127.0.0.1:8787/api/health     # data.mode 应为 http、linkConnected=true
curl -s -X POST http://127.0.0.1:8787/api/admin/reload   # 若只改了 edgeToken
```

---

## 3. 配置文件

网关使用 `loadConfig` 读取 `config/` 下四份 YAML（与后端同一套 Zod 校验；`site.yaml` 也加载但不参与网关逻辑）：

| 文件 | 网关用途 |
|------|---------|
| `plcs.yaml` | PLC 连接参数、设备与点位地址（**核心**） |
| `devices.yaml` | 设备清单与 `alarmProfiles`：用于 `alarmCode → code` 映射与可读标签富化（服务端也会按同一字典富化；未知设备/码有兜底） |
| `pipeline.yaml` | `source.edgeToken`、`server.publicUrl/port`（默认后端地址）、`server` 模式提示；`source.mqtt/redis` 不用于网关 |
| `site.yaml` | 由 `loadConfig` 校验/纳入 `configVersion`；网关本身不使用 |

### 3.1 `plcs.yaml` 结构

```yaml
version: 1
plcs:
  - id: PLC-SRM-01          # 唯一 PLC 编号
    protocol: s7            # 固定 s7
    host: 192.168.10.11     # PLC IP
    rack: 0                 # S7-1200/1500 通常 0；S7-300/400 常为 0，视组态
    slot: 1                 # S7-1200/1500 通常 1；S7-300/400 通常 2
    pollMs: 120             # 轮询周期（ms，≥20）
    timeoutMs: 5000         # 单次连接/读取超时参考（ms；默认 5000）
    devices:
      - id: UL01            # 必须与 devices.yaml 的 devices[].id 一致（未知也可运行，兜底标签）
        tags:
          alarmFlag: 'DB120,DBX0.0'   # 告警位（bool / int / 0-1）
          alarmCode: 'DB120,DBW2'     # 告警码原始值（WORD/INT/字符串）
          heartbeat: 'DB120,DBX0.1'   # 心跳位（bool/int；true 表示心跳正常）
          running:   'DB120,DBX0.2'   # 以下点位会被读取但不驱动事件（预留给位置/遥测扩展）
          posX: 'DB120,DBD4'
          liftY: 'DB120,DBD8'
          forkZ: 'DB120,DBD12'
          load: 'DB120,DBX0.3'
```

- 每个设备至少需要 `alarmFlag` 或 `heartbeat` 之一（校验强制）；`alarmCode` 可选（缺失时报警码为 `ALM-UNKNOWN`）。
- 同一设备只能出现在一个 PLC 下（校验强制）；PLC id 唯一。
- 当前仓库 `plcs.yaml`：12 台 PLC、32 台点位设备、176 个点位（组态变更后以 `--dry-run` 输出为准）。`devices.yaml` 中未配置 PLC 点位的设备（如部分输送线/缠膜机）只参与服务端演练/告警富化，不由网关采集。
- 合并读点：同一 PLC 下所有设备的已配置点位一次 `addItems` → 一次 `readAllItems`，由 nodes7 自动排序/合包，减少 PLC 通信负载。

### 3.2 S7 地址格式与翻译（重要）

`config/plcs.yaml` 采用“DB 块 + 区域前缀”的记法；而 **nodes7 0.3.18 的原生地址**只接受 `DB120,X0.0` / `DB120,W2` / `DB120,D4` / `DB120,B0`（或 `INT/REAL/DINT/...`）。网关在 `gateway/s7-reader.ts` 中自动翻译：

| 配置写法 | 含义 | 翻译后（nodes7） | nodes7 数据类型 |
|---------|------|------------------|-----------------|
| `DB120,DBX0.0` | DB120.DBX0.0 位 | `DB120,X0.0` | BOOL（1 位） |
| `DB120,DBW2` | DB120.DBW2 字 | `DB120,W2` | WORD（16 位无符号） |
| `DB120,DBD4` | DB120.DBD4 双字 | `DB120,D4` | DWORD（32 位无符号） |
| `DB120,DBB0` | DB120.DBB0 字节 | `DB120,B0` | BYTE |
| `DB120,INT6` / `DB120,REAL4` / `DB120,DINT8` | 已是 nodes7 原生 | 原样 | INT / REAL / DINT … |
| `M32.2` / `MW20` / `IW2` / `MR4` 等 | 非 DB 区域 | 原样（大写） | 按 nodes7 规则 |

- 若位置量是 REAL（常见 `posX/liftY/forkZ`），请在配置里写 nodes7 原生 `DB120,REAL4`；写 `DBD4` 会按 DWORD 读出整数位模式（本版本网关只读取不驱动事件，位置遥测扩展时请按真实类型配置）。
- 地址校验失败会在 `--dry-run` 与启动时逐条报错并退出码 1（不会带着坏地址去连 PLC）。`--dry-run` 会抽样打印 `配置地址 → nodes7 地址`。
- 使用 `alarmCode` 时建议 `DBW`（WORD）或 `DBD`（DWORD）；有符号码用 `DBx,INTn` / `DBx,DINTn`；字符串码用 `DBx,S<byte>.<len>`（nodes7 原生）。
- `alarmCode` 原始值比较按**字符串**进行（如原始 `122` ↔ `s7Value: 122` 或 `s7Value: '122'`）。

### 3.3 `alarmCode → 告警码` 映射

`EdgeEngine` 启动时按 `plcs.yaml` 的设备顺序，用 `devices.yaml` 构建设备的映射表：

- 取 `device.profile ?? device.type` 对应 `alarmProfiles` 列表；
- 对每个告警项：`s7Value`（如配置）→ `item.code`；同时 `item.code` → `item.code`（兼容 PLC 直接存告警码字符串/数字）；
- `resolveAlarmCode(deviceId, raw)`：`raw` 归一化为字符串 → 命中映射则用映射的 `code`；未命中 → `ALM-<raw>`；原始值为空 → `ALM-UNKNOWN`。

**配置建议**：现场 PLC 告警字是数字码时，在 `devices.yaml` 的对应告警项加 `s7Value`，例如：

```yaml
alarmProfiles:
  agv:
    - { code: 'G1000', label: 急停触发, severity: critical, advice: '…', s7Value: 129 }
```

这样 PLC 写 `129` → 事件 `code: "G1000"`（或原样 `129` 后由 profile s7Value 映射）→ 服务端按 agv profile 富化为「急停触发」。未配置 `s7Value` 的现有项仍可按 `code` 字符串匹配（如 `20` 直接写入 PLC 字时）；未登记原始值会得到 `ALM-<raw>`（服务端兜底标签）。

---

## 4. 采集与事件语义

### 4.1 轮询循环（每台 PLC 一个异步循环）

```
连接（initiateConnection；超时保护）
 → 合并读取（readAllItems；超时/anythingBad=true 视为失败）
 → 成功：清零失败计数；若之前判定 PLC 丢失 → setPlcDown(false) 产生 LINK-001 cleared
         读数归一化 → EdgeEngine.ingestReadings（每设备）
         → evaluateLinks（心跳超时判定）
         → 有新事件：写 outbox（同一 SQLite 事务）→ uploader.kick()
         → 等到下个 pollMs（从本次开始计时）
 → 失败：reader.drop()；failCount++；连续 failCount ≥ failThreshold → setPlcDown(true)
         → 该 PLC 下所有设备 LINK-001 raised
         → 指数退避（base * 2^(attempt-1)，上限 max，带 0~200ms 抖动）→ 重连
```

- 连接：`new nodes7()` → `initiateConnection({host, port:102, rack, slot, timeout: timeoutMs, debug:false}, cb)`；成功回调无参数；失败/超时由网关 reject。
- **注意 nodes7 API**：`node_modules/nodes7/nodeS7.js`（0.3.18）实际是 `initiateConnection(options, cb)`（README 示例），**没有** `init(cb)` 方法；`readAllItems(cb(anythingBad, values))`、`setTranslationCB`、`addItems`、`dropConnection` 与任务说明一致。类型声明见 `gateway/nodes7.d.ts`（`export = NodeS7`，`esModuleInterop` 默认导入）。
- nodes7 自身也管理重连，但本网关在失败时主动 `dropConnection` 并新建连接，以配合超时与退避（避免坏连接悬挂）。
- `anythingBad=true`（任一 quality 不良）按整次读取失败处理并重连，不把坏值当正常值（避免误报/漏报）；连续失败达阈值后产生 `LINK-001`。

### 4.2 去抖与边沿（EdgeEngine）

- 每个设备维护：`raisedCode`（当前已确认的告警码或 null）、`pendingKey`（`R:<code>` 或 `C`）、`pendingCount`、`linkDown`、`lastHeartbeatAt`。
- 每次读数：`target = flag ? (R, 解析后的 code) : C`；仅当连续 `debouncePolls`（默认 **2**）次 `target` 相同才确认（`pendingCount ≥ debouncePolls`）。单次毛刺不产生事件。
- 确认时：
  - `flag=true` 且 `raisedCode === code`：无事件（持续报警不重复上报；服务端的重复合并只来自网关重试/复燃/reassert）。
  - `flag=true` 且 `raisedCode === null`：`raised(code)`。
  - `flag=true` 且 `raisedCode !== code`：同一时刻先 `cleared(旧 code)`，再 `raised(新 code)`（连续 edgeSeq，sourceTs 相同）。
  - `flag=false` 且 `raisedCode !== null`：`cleared(old code)`，`raisedCode=null`。
- `alarmFlag` 归一化：bool、0/1 整数、`'true'/'1'/'on'` 等；其余非零数值为 true（`toBool`）。
- `debouncePolls` 越大越抗抖但延迟越高（120ms × 2 ≈ 0.24s 额外延迟）。

### 4.3 心跳丢失 / PLC 通信丢失 → `LINK-001`

两类来源：

1. **心跳点位**（`tags.heartbeat`）：每次读到 truthy 就刷新 `lastHeartbeatAt`（初始为网关启动时间）；每次轮询后 `evaluateLinks` 检查 `now − lastHeartbeatAt > heartbeatTimeoutMs`（默认 3000ms）→ 该设备 `linkDown=true`：产生 `LINK-001 raised`，并把该设备 `raisedCode=null`（丢链路期间忽略 alarmFlag 读数）。心跳恢复（读到 true）→ 下次 `evaluateLinks` 判定 down=false → `LINK-001 cleared`；随后若 flag 仍为 true，经去抖重新 `raised` 真实告警（不会因掉线而永久漏报）。
2. **PLC 通信失败**：连续 `failThreshold`（默认 3）次读取失败 → `setPlcDown(plcId, true)` → 该 PLC 下**所有设备**（含未配置 heartbeat 的）产生 `LINK-001 raised`；恢复后首次成功读取 → `LINK-001 cleared`。PLC down 期间不处理读数。
3. 心跳丢失的每台设备各自产生一条 LINK-001（服务端按设备+code 实例化）；同一设备已 linkDown 时不会重复产生（除非先恢复再丢失）。

`LINK-001` 是服务端 `devices.yaml` 中常见的告警码（如 agv profile 有「边缘采集心跳丢失」）；未在 profile 中出现时服务端兜底为 `warning` + 「未登记告警 LINK-001」。建议在对应 profile 中登记 `LINK-001`。

### 4.4 事件结构（`POST /api/ingest/events` 的 `events[]` 项）

```json
{
  "eventId": "2f0c0d1a-…-uuid", "deviceId": "UL01", "code": "20",
  "state": "raised", "source": "s7", "sourceTs": 1797907850345, "edgeSeq": 7,
  "value": "122"
}
```

- `eventId`：`randomUUID()`，生成即随 outbox 持久化；重试复用同 eventId（服务端幂等）。
- `sourceTs`：边缘生成时刻（`Date.now()`，毫秒）；网关主机需 NTP 对时。
- `edgeSeq`：网关全局单调递增，持久化在 `edge_state`；重启后从上次值 +1 继续（不重置）。
- `value`：raised 时为原始 alarmCode（或 1），cleared 时为 0，reassert 时为 `'reassert'`，LINK 为 `heartbeat_lost/heartbeat_restored/reassert`。
- `source` 固定 `'s7'`（`EventSource` 协议枚举）。

### 4.5 重启与 reassert（消除基线盲区）

- 持久化（`edge_state` 表，JSON）：`edgeSeq`、`plcDown[]`、每设备 `{raisedCode, linkDown}`。
- 启动时 `EdgeEngine` 恢复这些状态与 `edgeSeq`；`reassertOnStartup(now)` 对所有 `linkDown` 设备发送 `LINK-001 raised`、对其余 `raisedCode != null` 设备发送其告警码的 `raised`（**新 eventId**、当前 sourceTs、edgeSeq 继续）。
  - 服务端仍保留该活跃实例 → 同设备同码 raised 合并（`repeatCount++`，不产生新实例、不误恢复）。
  - 服务端数据丢失/换库 → 重新建立告警实例（恢复大屏状态）。
- 重启时仍 linkDown 且非 PLC 级失败的心跳设备：令其心跳判定先保持 down（`lastHeartbeatAt = start − timeout − 1`），直到真正读到心跳 true 才清除 `LINK-001`（避免旧 LINK-001 悬挂）。
- 已当班恢复的标识（`raisedCode=null`）不会 reassert。
- 已知取舍：reassert 会让偏好 `repeatCount` 的界面多计 1；这是「服务端丢数据也能恢复」的代价，属预期。

### 4.6 本地 outbox 与上传

- 位置：默认 `<项目根>/data/runtime/gateway-outbox.sqlite`（`--outbox` / `GATEWAY_OUTBOX` 可改；相对路径按**当前工作目录**解析，建议传绝对路径）。SQLite WAL，`busy_timeout=5000`。目录不存在会自动创建。
- 表：
  - `outbox(id INTEGER PK AUTOINCREMENT, event_id TEXT UNIQUE, payload TEXT, created_at, attempts, next_attempt_at, last_error)`；
  - `edge_state(key TEXT PK, value TEXT)`（`engine` JSON）。
- 写入顺序：事件先 `INSERT OR IGNORE` 入 outbox（eventId 唯一）→ 状态/`edgeSeq` 同事务落 `edge_state` → 触发上传；**上传成功后才 DELETE**。
- 上传：`POST <backend>/api/ingest/events`，body `{events:[…]}`，头 `content-type: application/json`、`x-edge-token: <token>`；单批 `batchSize=100`；请求超时 8s；`AbortSignal.timeout`。
- 成功判定：HTTP 200 且 body `{code:200}` 且 `data` 存在 → 删除该批（含 `duplicates`；`accepted+duplicates` 已持久化）；`data.duplicates` 累计到统计；`data.rejected>0` 仅告警日志（网关生成的事件合法，理论上不会）。
- 失败（网络错误、超时、非 200、401、非 JSON）：`attempts+1`，`next_attempt_at = now + min(maxBackoff, baseBackoff × 2^(attempts−1)) + jitter`；默认 base=500ms、max=30s；每 500ms 定时尝试到期事件；`kick()` 在新事件产生时立即尝试（并发保护）。
- 队列上限：无硬上限（SQLite 文件）；长期断网会增长，按磁盘监控；建议对 outbox 文件大小设告警。
- 优雅退出：SIGINT/SIGTERM 或 `--duration` 到期 → 停止轮询 → 若有待发事件尽力 `flush()` 一次（≤2.5s）→ 停 uploader → `wal_checkpoint` 关闭 DB → 打印摘要 → 退出码 0。未成功事件留在 outbox，下次启动自动续传。**kill -9** 时 outbox 仍安全（WAL 提交的事务已持久化）。
- 重试与幂等：重试用同一 `eventId`；服务端重复返回 `duplicates=1` 也视为成功并删除（至少一次投递 + 幂等消费）。

---

## 5. CLI 与配置项

```
npx tsx gateway/index.ts [选项]
```

| 选项 | 默认 / 环境变量 | 说明 |
|------|-----------------|------|
| `--dry-run` | — | 校验配置/点位地址并打印摘要；不连 PLC、不写 outbox、不上传；失败退出码 1 |
| `--simulate` | — | 不连 PLC；用 `SimulatedS7Source` 内存读数（每次巡检一台设备保持 `holdPolls=4` 次报警、`stepPolls=6` 次轮询间隔）；走完整去抖/outbox/上传链路 |
| `--config-dir <dir>` | `PIPELINE_CONFIG_DIR` 或 `<root>/config` | 配置目录（相对当前 cwd 解析） |
| `--backend <url>` | `GATEWAY_BACKEND` → `pipeline.server.publicUrl` → `http://127.0.0.1:<port>` | 后端地址（http/https） |
| `--token <token>` | `GATEWAY_TOKEN` → `EDGE_TOKEN` → `pipeline.source.edgeToken` | `x-edge-token` |
| `--outbox <path>` | `GATEWAY_OUTBOX` → `<root>/data/runtime/gateway-outbox.sqlite` | outbox SQLite 路径 |
| `--debounce-polls <n>` | `GATEWAY_DEBOUNCE_POLLS` / 2 | 去抖连续轮询次数（1..100） |
| `--heartbeat-timeout-ms <ms>` | `GATEWAY_HEARTBEAT_TIMEOUT_MS` / 3000 | 心跳失效阈值（100..600000） |
| `--fail-threshold <n>` | `GATEWAY_FAIL_THRESHOLD` / 3 | 连续失败多少次判定 PLC 通信丢失（1..100） |
| `--backoff-base-ms <ms>` | `GATEWAY_BACKOFF_BASE_MS` / 500 | 重连退避基数（50..60000） |
| `--backoff-max-ms <ms>` | `GATEWAY_BACKOFF_MAX_MS` / 30000 | 重连退避上限（≥base，≤600000） |
| `--simulate-interval <ms>` | 800 | `--simulate` 的轮询间隔（50..60000） |
| `--duration <seconds>` | — | 运行指定秒数后优雅退出（smoke/验收；不填则常驻） |
| `--help` / `-h` | — | 帮助 |
| `LOG_LEVEL` | `info` | `debug|info|warn|error|silent`（网关/上传/引擎日志） |

- 退出码：`0` 正常/优雅退出；`1` 配置/地址校验失败或致命运行错误；`2` CLI 参数错误。
- 优先级：CLI > 环境变量 > yaml；`EDGE_TOKEN` 也会经 `loadConfig` 覆盖 yaml 的 `source.edgeToken`。
- `--dry-run` 摘要包含：项目根/configDir/`configVersion`、后端地址（脱敏 token）、outbox 路径、PLC 数/点位数/告警 profile 数、边缘参数、逐 PLC 采样地址翻译、配置诊断（如设备引用了不存在的 PLC、场景引用未知设备/码）、结论。**不会**创建 outbox 或连接 PLC。
- `--simulate` 的首个模拟报警：第 1 次轮询即选第一台带 alarmFlag 的设备为 active → 第 2 次轮询确认 raised（约 1×interval）；持续 `holdPolls` 次后清除。默认 500ms 间隔时约 1s 出现首条。
- 后端处于 simulator 模式时 `--simulate` 也可上传验证（事件 `source:'s7'` 保留）；但完整现场语义请将后端切到 `source.mode=http`。

---

## 6. 部署

### 6.1 运行要求

- Node 24（`node:sqlite` 需要 ≥22.5；本项目使用 Node 24.21 验证）；ESM；无需编译原生模块（nodes7 为纯 JS）。
- 与后端网络可达（默认 HTTP 8787）；与 PLC 网络可达（TCP 102，ISO-on-TCP）；建议网关部署在靠近 PLC 的工控机/边缘服务器（与后端可跨网段）。
- 时钟：NTP 同步（Windows：`w32tm /resync`；Linux：chrony/systemd-timesyncd）。
- 工作目录：建议始终在项目根执行（`--outbox`、`--backend` 默认路径以项目根/当前目录为准）；`loadConfig` 的项目根由模块位置自动探测，不因 cwd 改变而读错配置；outbox 相对路径按 cwd。
- 权限：对 `<root>/data/runtime` 可写；对 `config/` 只读即可。

### 6.2 Windows 工控机（推荐现场方式）

**方式 A：NSSM 注册为 Windows 服务（开机自启、崩溃自动重启）**

```powershell
# 以管理员身份；路径按实际安装调整
$node = 'C:\Program Files\nodejs\node.exe'
$root = 'D:\hengan\scada3d'
nssm install HengAN-S7-Gateway "$node" "--import tsx gateway/index.ts"
nssm set HengAN-S7-Gateway AppDirectory "$root"
nssm set HengAN-S7-Gateway AppEnvironmentExtra "NODE_ENV=production" "EDGE_TOKEN=<强随机令牌>" "GATEWAY_BACKEND=http://127.0.0.1:8787" "LOG_LEVEL=info"
nssm set HengAN-S7-Gateway AppStdout "$root\data\runtime\gateway.log"
nssm set HengAN-S7-Gateway AppStderr "$root\data\runtime\gateway.err.log"
nssm set HengAN-S7-Gateway AppRotateFiles 1
nssm set HengAN-S7-Gateway AppRotateBytes 10485760
nssm set HengAN-S7-Gateway AppRestartDelay 5000
nssm start HengAN-S7-Gateway
```

> `--import tsx` 需要 `tsx` 在 `node_modules`（项目依赖已含）。若以生产方式（esbuild/tsc 打包）部署网关，可把入口换成打包后的 `gateway/dist/index.js`（当前构建由 lead 统一处理；本仓库默认 `tsx` 运行）。  
> 也可以用 **任务计划程序**：触发器「计算机启动时」、操作 `node.exe --import tsx gateway/index.ts`、起始于项目根；勾选「不管用户是否登录都运行」「失败后重启」。

**方式 B：手动/调试运行**

```powershell
cd D:\hengan\scada3d
$env:EDGE_TOKEN = '<强随机令牌>'
$env:GATEWAY_BACKEND = 'http://127.0.0.1:8787'
node --import tsx gateway/index.ts
```

停止：Ctrl+C（SIGINT）→ 优雅收尾（最后 flush ≤2.5s）。NSSM 停止服务同理（先发 Ctrl+C/信号；超时再杀）。

### 6.3 Linux（systemd）

```ini
# /etc/systemd/system/hengan-s7-gateway.service
[Unit]
Description=HengAN CQ3 S7 Edge Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=scada
WorkingDirectory=/opt/hengan/scada3d
Environment=NODE_ENV=production
Environment=EDGE_TOKEN=<强随机令牌>
Environment=GATEWAY_BACKEND=http://127.0.0.1:8787
Environment=LOG_LEVEL=info
ExecStart=/usr/bin/node --import tsx gateway/index.ts
Restart=always
RestartSec=5
KillSignal=SIGINT
TimeoutStopSec=15
StandardOutput=append:/var/log/hengan/gateway.log
StandardError=append:/var/log/hengan/gateway.log

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now hengan-s7-gateway
sudo journalctl -u hengan-s7-gateway -f     # 或 tail -f /var/log/hengan/gateway.log
```

### 6.4 后端与网关的启动顺序

- 建议先后端、后网关；但即使后端暂时不可用，网关也会把事件写入 outbox 并退避重试，后端恢复后自动补传。顺序不敏感。
- 网关与后端**时钟同步**：`sourceTs` 由网关生成；服务端乱序/复燃判定依赖它。NTP 偏差建议 <1s。
- 后端 `source.mode=http` 时可关闭 `alarm.autoSimulate`（`site.demo=false` 时自动禁用）；`allowAck` 按现场权限决定。
- 生产建议：后端前加 Nginx/Caddy（HTTPS + 鉴权 + 限流），仅暴露 `/api`（ingest 用 token 校验）与 `/ws`；`/api/demo/*` 在 `site.demo=false` 时不可用；设置 `ADMIN_TOKEN`。
- 数据备份：网关 outbox SQLite（`data/runtime/gateway-outbox.sqlite`）与 `edge_state` 是边缘唯一状态——**不要随意删除**（删除会丢未发送事件与 reassert 基线）；可在线 `.backup` 或停进程后拷贝。后端 DB 备份见 API 文档/架构文档。

---

## 7. PLC / TIA Portal 侧准备

以 S7-1200/1500 为例（S7-300/400 类似；`rack/slot` 按实际组态）：

1. **允许 PUT/GET 通信**：TIA Portal → PLC 属性 → 保护与安全 → 连接机制 → 勾选「允许来自远程对象的 PUT/GET 通信访问」。否则 nodes7 无法读取。
2. **DB 块关闭「优化的块访问」**（属性 → 属性 → 取消优化块访问），使用绝对地址（DB120/121/…）；编译并下载硬件/软件。
3. 按 `plcs.yaml` 的 DB/偏移布置：`alarmFlag`（BOOL）、`alarmCode`（WORD/INT，按现场码表）、`heartbeat`（BOOL，**周期性翻转或由 PLC 心跳逻辑保持为 true**；网关只要求定期读到 true）、以及可选的 running/posX/liftY/forkZ/load。
   - 心跳推荐：由 PLC 的循环中断/看门狗逻辑保持为 TRUE（若 PLC 停机/程序异常则变 FALSE）；或按已知周期翻转时，`heartbeatTimeoutMs` 必须大于翻转周期（当前实现只识别「读到 true」刷新，不支持翻转沿检测）。若现场心跳是脉冲/翻转信号，请改成常 TRUE 或降低 `heartbeatTimeoutMs` 适配（不推荐）；也可只用 PLC 通信失败（failThreshold）判定链路。
4. 规划 IP/端口：网关所在主机可访问 PLC TCP 102；注意防火墙/工业交换机 ACL；`rack/slot` 与 TIA 一致（S7-1200/1500 slot 1；S7-300 常为 2）。
5. 告警码表核对：在 `devices.yaml` 对应 profile 的告警项补 `s7Value`（如数字码）或确保 code 与 PLC 写入值一致；为 `LINK-001` 在相关 profile 登记（可选，有兜底）。
6. 联调前记录 PLC 时钟与网关时钟偏差；避免在 PLC 侧频繁复位/下载导致心跳丢失误报。

> 安全提示：允许 PUT/GET 会暴露 PLC 数据访问面；请结合现场网络分区、防火墙白名单（仅网关主机）、PLC 访问保护等级；网关只读、不写 PLC。

---

## 8. 联调步骤与验收

### 8.1 配置与地址校验（不接 PLC）

```bash
npx tsx gateway/index.ts --dry-run
# 期望：结论“配置校验通过：12 台 PLC / 176 个点位地址有效。”（以当前配置为准）
# 核对：每台 PLC 的 host/rack/slot/pollMs、抽样地址翻译（DBX→X / DBW→W / DBD→D / DBB→B）
# 常见失败：设备引用了不存在的 PLC、场景未知设备/码（非致命提示）；点位地址非法（致命，退出码 1）
```

### 8.2 后端链路验证（不接 PLC）

1. 启动后端（先默认 simulator 或切 http）。

   ```bash
   npx tsx server/index.ts
   curl -s http://127.0.0.1:8787/api/health
   ```
2. 运行网关模拟：

   ```bash
   EDGE_TOKEN='<token>' npx tsx gateway/index.ts --simulate --duration 12 \
     --backend http://127.0.0.1:8787 --token '<token>'
   ```
   期望日志：启动摘要（pending=0, edgeSeq）；约 1s 后 `[模拟采集] 事件 RAISED UL01/20 edgeSeq=1`；约 4s 后 `CLEARED UL01/20`；继续 UL02…；退出摘要 `outbox 待发 0 条 · 本次已上传 N 条`。
3. 验证后端：

   ```bash
   curl -s 'http://127.0.0.1:8787/api/alarms?status=all&limit=50' | jq '.data[] | {deviceId,code,label,status,source,repeatCount}'
   # 期望：source=s7、label 已由 devices.yaml 富化（如 “短叉出叉超时”“3 号堆垛机”），出现 active 与 cleared 实例
   curl -s http://127.0.0.1:8787/api/state | jq '.data.metrics.link | {mode, connected, lastEventAt, eventsPerMinute}'
   ```
4. 幂等/乱序脚本：

   ```bash
   npx tsx scripts/edge-sim.ts --url http://127.0.0.1:8787 --token '<token>'
   # 期望 10/10 通过（未知设备兜底标签）“未登记告警 SIM-001”
   # 想在真实设备上验证：--device UL03 --code 20（确保当前无其它活跃同码告警）
   ```
5. 断网/离线续传演练：

   ```bash
   # 停掉后端（或断开网络），运行网关 5~10s
   npx tsx gateway/index.ts --simulate --duration 6 --backend http://127.0.0.1:8787 --token '<token>'
   # 日志：outbox 上传失败…当前待发 N 条；退出前最后上传失败，剩余待发持久化
   # 重启后端，再次运行网关（同一 outbox）：
   npx tsx gateway/index.ts --simulate --duration 4 --backend http://127.0.0.1:8787 --token '<token>'
   # 日志：启动时待发 N 条 → 上传成功；outbox 待发 0 条；服务端出现这些告警（重复/新实例按状态机）
   ```

### 8.3 真实 PLC 联调

1. 在能访问 PLC 的主机上先做网络检查：`Test-NetConnection <plc-ip> -Port 102`（或 `nc -vz <plc-ip> 102`）。
2. 启动后端（`source.mode: http`）。
3. 运行网关（先可 `--duration 30` 限时观察）：

   ```bash
   LOG_LEVEL=debug npx tsx gateway/index.ts --duration 30 --backend http://127.0.0.1:8787 --token '<token>'
   ```
   观察日志：
   - `[PLC-…] 已连接 <host>:102（N 个点位），开始按 120ms 轮询` → 成功；
   - `轮询失败（连续 1 次…）` → 检查 IP/rack/slot/PUT-GET/DB 地址/防火墙；连续 `failThreshold` 次后出现 `判定 PLC 通信丢失` + 每设备 `LINK-001 raised`（后端可见）；恢复后 `PLC 通信恢复` + `LINK-001 cleared`；
   - 现场制造一个已知报警（或临时把测试 DB 的 alarmFlag 置 1、alarmCode 写成映射值），确认：后端出现对应 `raised`（约 2 个轮询周期后）、WS 推送；复位后 `cleared`；报警码切换时先 cleared 旧码再 raised 新码；`repeatCount` 不因持续报警增长。
4. 核对**告警码映射**：若后端 label 显示「未登记告警 ALM-xxx」，说明原始码未映射：在 `devices.yaml` 相应 profile 补 `s7Value: xxx`；`/api/admin/reload` 热生效（或重启网关无需改地址）。
5. 重启演练：`Ctrl+C` 网关 → 重新启动；日志 `重启后重新声明 N 条仍未恢复的故障`；后端对应实例 `repeatCount` +1（同码仍活跃）或重新出现（若后端换库）。
6. 停后端 30s 再恢复：确认网关 outbox 待发条数先增后清零，后端无重复实例。
7. 24h 观察：日志轮转、outbox 大小、内存、`link.eventsPerMinute`、`duplicatesDropped`（应为 0~少量重试重复）、`outOfOrderHandled`（不应持续增长）。

### 8.4 验收关注点

| 项目 | 期望 |
|------|------|
| 首条告警延迟（现场） | 约 `pollMs × debouncePolls` + 网络/服务端 <1~1.5s |
| 告警不漏 | 测试位 1s 脉冲：若短于去抖窗口（2×pollMs≈0.24~0.4s）可能被去抖滤除——这是抗抖设计；**现场告警需保持 ≥ debounce 窗口**（通常 PLC 报警保持型，满足）；极短脉冲需降低 debouncePolls 或由 PLC 锁存 |
| 告警不重 | 持续报警仅 1 条实例（`repeatCount` 不增，除网关重启 reassert/断线重试重复）；后端按 eventId 幂等 |
| 恢复 | flag 回 0 经去抖发 cleared；心跳/通信恢复清 LINK-001 |
| 断网 | 网关 outbox 持续累积、恢复后补传；后端无重复实例 |
| 重启 | 活跃告警在重启后继续存在/重建（reassert）；无陈旧悬挂告警 |
| 换码 | 旧码 cleared + 新码 raised，不并存两实例 |
| 资源 | 网关 CPU/内存低（仅每 pollMs 一次合并读）；outbox 文件随事件增长（已上传即删除） |

---

## 9. 排障

| 现象 | 可能原因 | 排查/处理 |
|------|---------|-----------|
| `--dry-run` 报「点位地址非法」 | 地址不符合 `DBx,DBX0.0/DBW2/DBD4/DBB0` 或 nodes7 原生格式；位号>7；缺少位号；纯 `DB120` | 按 §3.2 修改 `plcs.yaml`；`--dry-run` 会打印原始/错误；`DBD` 只有 32 位无符号，REAL 请写 `DBx,REALn` |
| 启动即失败「配置校验失败」 | `devices.yaml`/`plcs.yaml` 等 YAML/Zod 校验失败 | 按错误信息修正；`--dry-run` 同样校验 |
| 一直 `连接超时`/`fetch failed` 类日志 | PLC 不可达、rack/slot 错、PUT/GET 未开、DB 优化访问未关、防火墙 102 未放行 | `Test-NetConnection`；检查 TIA 设置；用 `LOG_LEVEL=debug` 看 nodes7 日志（当前 debug 透传有限，可临时在测试中直连验证）；核对 host/rack/slot |
| 连上但 `anythingBad=true` | DB 不存在/地址越界/类型不匹配/优化块；读到了无效位 | 核对 DB 号、偏移、类型（DBW→WORD、DBD→DWORD、DBX→BOOL）；用 TIA 监控表对照 |
| 现场有报警但后端无 raised | ① `alarmCode` 未映射（后端会出现 `ALM-<raw>`，仍应有告警）→ 若完全无事件：查 flag 归一化/`debouncePolls`；② 网关 linkDown（看日志 LINK-001）；③ 未上传（outbox 待发/401/后端地址错）；④ 后端 `allowAck` 无关，ingest 401 看网关日志 `HTTP 401` | 看网关日志 `[plc] 事件 …`、outbox 待发数、`/api/alarms?status=all`；`scripts/edge-sim.ts` 验证后端接入 |
| 后端 label 为「未登记告警 ALM-122」 | `alarmCode` 原始值未映射到 profile.code | 在 `devices.yaml` 对应 profile 项加 `s7Value: 122`；reload 后新事件生效（已有实例保留旧 label） |
| 出现大量 LINK-001 | 心跳位一直为 false/翻转周期大于 `heartbeatTimeoutMs`；PLC 通信抖动（`failThreshold` 太低）；心跳地址错误 | 确认心跳为常 TRUE 或调大 `heartbeatTimeoutMs`；检查心跳地址；提高 `failThreshold`；看日志 `轮询失败` 原因 |
| `outbox 上传失败 … HTTP 401` | `edgeToken` 与后端不一致（后端改过/`EDGE_TOKEN` 覆盖） | 统一 `--token`/`GATEWAY_TOKEN`/`EDGE_TOKEN` 与后端当前 `source.edgeToken`；修好后自动重试 |
| `outbox 上传失败 … fetch failed` | 后端未启动/地址错/网络不通/防火墙 | 检查 `--backend`、`/api/health`；恢复后自动补传；事件仍在 outbox |
| 网关退出时仍有待发 | 后端不可用/超时 | 正常；outbox 已持久化，下次启动续传；查看日志 `退出前最后上传` |
| 重启后多出 `repeatCount` | reassert 预期行为（同码合并） | 非缺陷；文档已说明；若需严格不增可改为启动时先查询服务端状态（当前未提供网关查询接口） |
| outbox SQLite 被锁/损坏 | 多个网关实例共用同一 outbox 文件；磁盘满/断电 | **每台网关/每份配置只运行一个实例**，使用独立 outbox 路径；检查磁盘；不要手工改 `edge_state`；损坏时停网关备份后删除 outbox（会丢未发送事件，服务端已有数据不受影响；重启后对活动故障 reassert 可重建） |
| Windows 服务无法启动 | 路径/Node 版本/`tsx` 未安装/工作目录 | 查看 NSSM stdout/stderr 日志；手动以同参数运行验证；确认 `node --import tsx` 可用（Node 24 + 项目依赖） |
| 服务重启后客户端没重放、收到 snapshot | 预期：lastSeq 早于重启基线或超界 | 前端以 snapshot 重建；`epoch` 不变 |

**日志**：`LOG_LEVEL=info` 时每次事件打印 `[来源] 事件 RAISED/CLEARED device/code edgeSeq=… value=… eventId=…`；`debug` 额外上传成功/WS/解析等。默认输出到 stdout/stderr（部署时重定向/由服务管理器收集）。

---

## 10. 安全与限制

- **只读**：网关不写 PLC；`nodes7` 仅调用读接口（`readAllItems`），未暴露写操作。
- **令牌**：`--token`/`GATEWAY_TOKEN`/`EDGE_TOKEN`/`pipeline.source.edgeToken`；默认 yaml 值为占位符，上线前必须更换为强随机值；不要提交到公开仓库；日志中 token 已脱敏（`maskToken`）。
- **PLC 暴露面**：S7 PUT/GET 是明文协议、无强认证 → 必须网络隔离（工业 VLAN/防火墙白名单仅网关主机）；不要把 PLC 102 端口暴露到办公网/互联网。
- **重启 reassert** 依赖旧 `edge_state` 中的 `raisedCode/linkDown`；若手工删除 outbox 文件，则丢 outbox 与 reassert 基线（服务端已有活跃告警不会自动清除；请同时人工复位或等待下一次状态变化——已知取舍，勿随意删除）。
- **不转发位置遥测**：`running/posX/liftY/forkZ/load` 会被读取/校验但不进入事件或 `/api/ingest/telemetry`；真实位置覆盖目前需外部调用 `POST /api/ingest/telemetry`（接口已备）。若需网关位置遥测，可按 `readingsFromValues` 扩展映射（后续版本）。
- **去抖窗口**：短于 `pollMs × debouncePolls` 的瞬时报文可能被有意滤除（抗抖）；需保留极短脉冲时降低 `debouncePolls` 至 1（不推荐，抖动会被误报）。
- **心跳**：仅支持「读到 true 刷新」；翻转/脉冲式心跳请改常 TRUE 或只用 PLC 通信失败判定。`heartbeatTimeoutMs` 应大于 `pollMs × 3~5` 且留网络抖动余量（默认 3000ms）。
- **nodes7 局限**：S7 路由不支持；符号寻址不支持（绝对 DB 地址）；不同 CPU 的 PUT/GET/优化块要求见 §7；BETA 级库，先小范围试运行。
- **单实例**：同一 outbox 文件只允许一个网关进程（eventId 唯一约束 + SQLite 锁可防护一部分，但状态会竞争）；横向扩展请按 PLC 分组部署多个网关（不同 outbox、不同设备组）。
- **测试边界**：`gateway.test.ts` 用假连接器覆盖 S7Reader 流程；真实 nodes7/PLC 未在 CI 中连接（无硬件），现场必须按 §8.3 联调。

---

## 11. 实现文件与测试

| 文件 | 说明 |
|------|------|
| `gateway/index.ts` | CLI、dry-run、simulate、PLC 循环、退避重连、优雅退出、状态摘要 |
| `gateway/edge-state.ts` | `OutboxStore`（outbox + edge_state）、`EdgeEngine`（去抖/边沿/换码/LINK-001/reassert）、`OutboxUploader`（批量/退避/鉴权/去重统计） |
| `gateway/s7-reader.ts` | `normalizeS7Address`、`buildTagPlan`、`readingsFromValues`、`toBool/toNumber/normalizeRawCode`、`S7Reader` |
| `gateway/sim-reader.ts` | `--simulate` 的 `SimulatedS7Source` |
| `gateway/nodes7.d.ts` | nodes7 最小类型声明（v0.3.18 实际 API） |
| `server/tests/gateway.test.ts` | 8 个单测：地址翻译/点位计划/归一化、去抖+映射+换码、心跳/PLC 丢失恢复、重启恢复+reassert、OutboxUploader 退避/成功/重复/401、S7Reader 假连接器全流程与错误路径 |
| `scripts/smoke.ts` | Phase B 真实启动 `node --import tsx gateway/index.ts --simulate --duration 8`，断言上传/富化/outbox 清空（19 项冒烟中的 8 项） |

```bash
npx tsx --test server/tests/gateway.test.ts      # 8 个网关单测
npx tsx scripts/smoke.ts                          # 全链路冒烟（19/19）
npx tsx gateway/index.ts --dry-run
npx tsx gateway/index.ts --simulate --duration 12
npx tsc -p server/tsconfig.json --noEmit          # 含 gateway 类型检查
```

**实测记录（本工作树，2026-12-22）**：dry-run 12 PLC/176 点位全部通过；`--simulate --duration 9 --simulate-interval 500` 上传 6 条（UL01→UL02→UL03 各 raised+cleared）、outbox 0；停后端 5s 产生 3 条待发（attempts 3~5 退避）；重启后同一 outbox 启动即补传并 reassert 1 条未恢复故障，最终 outbox 0、服务端 5 实例（含复燃恢复原实例 repeat=1、reassert 合并 repeat=1）；`scripts/smoke.ts` 19/19 通过。
