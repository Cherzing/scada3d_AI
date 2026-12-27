# S7 整块采集（gateway:blocks）— 现场/服务器上线步骤

> 2026-12-26 实施。与旧 `gateway/index.ts`（逐点位标签，config/plcs.yaml）并行，互不影响。
> 本次范围：**12 台堆垛机（UL01–UL12，各自独立 S7-1200 PLC，DB1000，238 B）+ 36 台输送机（CP32/CP33/CP34，3 台 S7-1500 PLC，DB7000，每台 64 B）**；只采这 36 台（P32 13 / P33 11 / P34 12），P31/P35–P38 不接。

## 0. 一句话链路

```
15 台 PLC ──S7comm/TCP102──▶ gateway/block-index.ts
  每台 PLC 每 200ms 读 1 个 DB 整块（238B / 832B / 704B / 768B）
   → shared/s7-block.ts 纯解码（DB1000 / DB7000 字段表）
   → 状态：cranes（12 台堆垛机位置）+ conveyors（CP32/33/34 整线告警）+ 原始 states
            POST /api/ingest/state（可丢快照，x-edge-token）
   → 告警：isException / isAbnormal → EdgeEngine 去抖/边沿 → SQLite outbox → POST /api/ingest/events（at-least-once）
```

## 1. 服务器准备

1. Node ≥ 22.5（`node:sqlite` 依赖），`npm ci`，`npm run build`。
2. 确认网关主机到 15 台 PLC 的 **TCP 102** 可达：
   - 堆垛机 UL01–UL12：`172.16.15.11 / .21 / .31 / .41 / .51 / .61 / .71 / .81 / .91 / .101 / .111 / .121`
   - 输送机 CP32/CP33/CP34：`172.16.13.51 / .101 / .151`
   - 这些来自 `t_bas_equipment.host_name`（`.tmp/sql_extract/t_bas_equipment.sql`）；表里的 `port=2000` 是 WCS 自己的端口，S7 固定 102。
3. 确认网关主机到服务端的 HTTP 可达（默认 `http://127.0.0.1:8787`）。
4. 生产把 `config/pipeline.yaml` 的 `source.mode` 改成 `http`（`site.demo: false` 可同时关演练接口），`edgeToken` 换成强随机值（`EDGE_TOKEN` 环境变量同时给 server 与 gateway）。**simulator 模式会忽略 `/api/ingest/state` 的覆盖**（返回 applied:false）。
5. 备份 `data/runtime/paperflow.sqlite` 与旧的 outbox（新网关用独立 `data/runtime/gateway-blocks-outbox.sqlite`）。
6. 旧 BatchCoreTest 可继续写 Redis（允许并行 S7 连接）；**新网关不写 Redis、不写 PLC**。

## 2. TIA Portal 侧（必须，否则读不到）

以 S7-1200/1500 为例，每台 PLC 都要设：

1. **允许 PUT/GET 通信**：TIA → 选中 PLC → 属性 → 常规 → 保护与安全 → 连接机制 → 勾选「允许来自远程对象的 PUT/GET 通信访问」。
2. **DB 关闭“优化的块访问”**：程序块 → DB1000（堆垛机）/ DB7000（输送机）→ 属性 → 属性 → 取消勾选「优化的块访问」→ 编译并下载（建议停线窗口）。
3. **rack / slot**：S7-1200/1500 一般 `rack=0, slot=1`；按 TIA 实际组态改 `config/io.yaml`。
4. **网络**：允许网关主机访问 TCP 102；PUT/GET 是明文、无强认证，请只放行网关主机（VLAN/防火墙白名单），不要暴露到办公网/互联网。
5. **DB 号/布局核对**：DB1000 = 堆垛机 238 B；DB7000 = 输送机 64 B/台（CP32=832、CP33=704、CP34=768）。以 TIA 截图《堆垛机信息.png》《输送机字段参考.png》与点表为准。
6. 并行连接：S7-1200 连接资源有限，建议先 1 台堆垛机 + 1 台输送机 PLC 灰度，再全量；观察 PLC CPU 负载。

## 3. 配置

- `config/io.yaml`：15 台 PLC 的 host/rack/slot/db/blockBytes/devices；已由 `scripts/gen-io-config.py` 从点表生成（UL01–12 真实 IP + CP32/33/34 真实 IP + DB1000/DB7000）。
- 现场手改 host 后把 `io.yaml` 的 `generated: true` 改成 `false`，防止再次运行生成脚本覆盖；`python scripts/gen-io-config.py --check` 只校验不写。
- 旧 `config/plcs.yaml` 不动（旧网关/测试用）。
- `config/devices.yaml`：已追加 36 台 P/R 设备（`enabled: false`、无 `plc`、无 `sceneNode`）→ 不影响模拟器/KPI 台账，但设备台账/详情面板可看逐台原始字段。

## 4. 启动顺序

```powershell
# 1) 服务端（生产 mode=http）
#    config/pipeline.yaml: source.mode: http；或环境变量 EDGE_TOKEN=...
npm start                    # 或 npx tsx server/index.ts

# 2) 先校验配置（不连 PLC）
npm run gateway:blocks -- --dry-run

# 3) 只读探针：连接 PLC、打印原始字段，不发告警/不推状态（先跑 1 分钟）
npm run gateway:blocks -- --observe --duration 60

# 4) 正式采集（常驻）
$env:EDGE_TOKEN='<与 server 一致的 token>'
npm run gateway:blocks
# 可选参数：--debounce-polls 2 --fail-threshold 3 --state-push-ms 500 --backend http://127.0.0.1:8787
# 测试/验收：--duration 30
```

- 网关只读，不写 PLC。
- 状态推送失败只记日志，下一轮重发（可丢快照）；告警事件进 outbox，断网自动续传。
- 重启：outbox 保留未发送事件与 edgeSeq，`reassertOnStartup` 会为仍未恢复的故障重发 raised（服务端按同码合并，不重复建实例）。
- 新 outbox 路径默认 `data/runtime/gateway-blocks-outbox.sqlite`（旧网关用 `gateway-outbox.sqlite`，互不干扰）。

## 5. 口径与已知未知（代码里都标注了）

| 项 | 口径 |
|---|---|
| 堆垛机在线 | `commStatus === 0x7004`（28676） |
| 堆垛机异常 | `isException === true` 或 `deviceStatus === 3`（故障执行中止）；告警码取 `exceptionCode`，映射 `stacker`（UL01–04/09–12，1–128）/ `stacker_dual`（UL05–08，1001–1128） |
| 堆垛机位置 | 旧 WCS 标定：`xPos 120525→1575`（递减）、`yPos 226→18306`（递增）、货叉中位 60000 / 长叉 33690/86110 / 短叉 44530/75170；3D x 用 layout cranes x0..x1，lift 1.2..20.6 |
| 堆垛机 moving | `online && !alarm && deviceStatus === 2`；`load = platformHasGoodsFront || Back` |
| 输送机在线 | `commStatus === 0x7004` |
| 输送机异常 | `isAbnormal === true`（**不用 abnormalCode != 0 判定**；旧数据里可能有残留码） |
| 输送机告警粒度 | **整线**：任一 P/R 设备 isAbnormal → 该 PLC 对应整条 CP32/CP33/CP34 报红（3D 3F 输送段整线染色） |
| 输送机告警码 | 故障码表未提供 → `CONV-<原始 abnormalCode>` 兜底；告警 label 为「输送机异常（原始码 N）」，advice 注明码表未提供 |
| 输送机运行态 | deviceMode/deviceStatus/motorDriver 字典未提供 → **不推导 running**；3D 3F 链轮不转（真实模式）；面板只显示原值 |
| 输送机 Location | 是否有托盘 |
| 输送机 abnormalDesc | int 语义码（1/2 各代表一种含义），只显示原值 |
| 3D 堆垛机 | 真实 x/lift/fork/load/moving/state 驱动（equipment.update 消费 telemetry.cranes） |
| 3D 输送机 | 整线告警染色（`buildConveyors.setLineAlarm`）：3F 全部段随 CP32/33/34 任一告警变红；P/R→CV3F 逐段映射未提供，不做逐段 |
| P/R → CV3F 映射 | 未提供（DWG 编号图纸与 3F 详图坐标系不同，不能靠坐标自动匹配）；用户确认按整线报红即可 |
| 链路丢失 | 连续 `failThreshold`（默认 3）次读取失败 → 该 PLC 下设备 `LINK-001` raised；恢复后 cleared；状态里 `online=false` |
| 去抖 | `debouncePolls`（默认 2 次轮询 ≈ 400ms @200ms）；可 `--debounce-polls` 调 |

## 6. 验收

1. `npm run gateway:blocks -- --dry-run`：15 台 PLC / 48 台设备（12 堆垛机 + 36 输送机），地址/DB/块长/偏移全部校验通过。
2. `--observe`：看到 12 台堆垛机字段（xPos/yPos/isException/exceptionCode/exceptionDesc/exceptionTime）与 36 台输送机字段（plcName/deviceName/deviceMode/deviceStatus/motorDriver/commStatus/location/containerNo/isAbnormal/abnormalCode/abnormalDesc/abnormalTime）。
3. 服务端 `GET /api/state`：`telemetry.stackerStates.length===12`、`telemetry.conveyorStates.length===36`、`telemetry.cranes.length===12`、`telemetry.conveyors.length===3`、`telemetry.synthetic===false`；`metrics.site.conveyorReported=36`、`conveyorOnline`、`conveyorAbnormal`、`conveyorLines`（CP32/33/34 alarm）、`stackerReported=12`、`stackerOnline`、`stackerAlarm`。
4. 页面：左栏「输送线」显示「— / 114 段」+「S7 整块采集 · 输送机 36/36 在线 · 异常 N 台」；3F 视图 3F 输送段整线红色（任一 P/R isAbnormal）；设备台账选 P32xxx → 原始字段表；UL01 详情显示堆垛机原始字段 + 位置/速度。
5. 告警：`GET /api/alarms` 出现堆垛机 `20` →「短叉出叉超时」；输送机 `CONV-1` →「输送机异常（原始码 1）」；3D 堆垛机告警针/红环正常。
6. 断线测试：拔一台 PLC 网线 → 约 failThreshold×pollMs 内该 PLC 下设备 `LINK-001`，状态 `online=false`；恢复后自动 cleared。
7. 回归：`npm run typecheck`、`npm run test:server`（86 条）、`npm run build` 全部通过；`node scripts/audit-cad-consistency.mjs` 33 pass / 0 diff。

## 7. 回滚

- 停 `gateway:blocks` 不影响旧网关/旧页面；`source.mode` 切回 `simulator`（或旧链路）即可回退展示。
- `config/io.yaml` 删除/恢复即可；`config/plcs.yaml` 未改。
- `data/runtime/gateway-blocks-outbox.sqlite` 为边缘唯一状态（未发事件 + 告警去重基线），不要随意删。

## 8. 待现场提供（不阻塞上线，但影响体验）

1. 输送机 `deviceMode / deviceStatus / motorDriver` 数值字典 → 才能做“运行中/停止”与 3D 链轮动画；
2. 输送机 `abnormalCode` 故障码表 → 把 `CONV-<raw>` 换成真实标签（补 `alarmProfiles.conveyor` 的 `s7Value`）；
3. `abnormalDesc` 各 int 含义；
4. P/R → CV3F 逐段映射（若将来要逐段染色/动画）。
