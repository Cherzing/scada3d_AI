# 堆垛机数据接入指南（S7 整块采集）

> 适用范围：`scada3d_new` 的 **12 台堆垛机 UL01–UL12**，各自一台独立 S7-1200 PLC，读 **DB1000 / 238 字节**整块。
> 版本：2026-12-26，`feat/full-asrs-restore` 工作区版本（改动尚未提交 git）。
> 相关文档：[S7 整块采集总览与上线步骤](S7_BLOCK_COLLECTION.md)、[堆垛机 256 条真实告警字典](STACKER_ALARM_DICTIONARY.md)。

---

## 0. 先看当前状态

| 项 | 当前值 | 说明 |
|---|---|---|
| 采集代码 | 已实现 | `gateway/block-index.ts` + `gateway/block-reader.ts` + `shared/s7-block.ts` + `shared/s7-map.ts` |
| `config/io.yaml` | **已填好** 12 台堆垛机 + 3 台输送机 PLC | host 是 `t_bas_equipment.host_name` 的真实 IP，不再是占位地址 |
| 后台 `source.mode` | **仍是 `simulator`** | `config/pipeline.yaml` 未改；此时 `/api/ingest/state` 返回 `applied:false`，真实状态不生效 |
| 整块采集网关 | **尚未正式运行** | `data/runtime/gateway-blocks-outbox.sqlite` 还不存在（`--dry-run` / `--observe` 不会创建它） |
| 现场 PLC 实读 | **没有做过** | 目前只验证了合成字节、假 nodes7 和离线 HTTP；TIA 设置、IP 连通性、真实 DB 读取都待现场确认 |
| 本轮 8787 实例实测 | `mode=simulator`、`synthetic=true`、`stackerStates=0`、`cranes=0` | 模拟器已删除堆垛机演示运动：画面中的 12 台堆垛机保持静态，不是现场数据；接入网关并切 `http` 后才会跟随 PLC |

一句话：**堆垛机的“配置和代码”已经就绪，缺的是切 `http` 模式、启动 `gateway:blocks` 和现场联调。** 下面的章节就是完整操作手册。

---

## 1. 数据链路

```
每台堆垛机一台 S7-1200（TCP 102）
        │  DB1000，238 字节
        │  nodes7：DB1000,BYTE0.200 + DB1000,BYTE200.38（每 200 ms）
        ▼
gateway/block-index.ts
   ├─ decodePlcBlock()  →  StackerState（原始 31 个字段）
   ├─ stackerToCraneTelemetry()  →  CraneTelemetry（3D 的 x/lift/fork/moving/state/load）
   │        └─ POST /api/ingest/state  （x-edge-token，内存快照，可丢）→ WS 4 Hz → 3D/面板/KPI
   └─ isException + exceptionCode → EdgeEngine（2 次去抖 → 边沿 → SQLite outbox）
            └─ POST /api/ingest/events  → 告警事实库 → /api/alarms / 3D 告警针
```

- **状态**走 `/api/ingest/state`，是“最新值快照”，不进 outbox，丢了下一帧补。
- **告警**走 `/api/ingest/events`，进 SQLite outbox（默认 `data/runtime/gateway-blocks-outbox.sqlite`），断网续传，至少一次交付。
- 网关**只读** PLC，不写 PLC、不发复位/控制指令，也不写 Redis。

---

## 2. 现场前置（每台堆垛机 PLC 都要做）

### 2.1 TIA Portal 必做设置

| # | 设置 | 路径 | 不做会怎样 |
|---|---|---|---|
| 1 | **允许 PUT/GET 通信访问** | TIA → 选中 PLC → 属性 → 常规 → 保护与安全 → 连接机制 → 勾选「允许来自远程对象的 PUT/GET 通信访问」 | 连得上但读不到 DB / `anythingBad` |
| 2 | **DB1000 关闭“优化的块访问”** | 程序块 → DB1000 → 属性 → 属性 → 取消「优化的块访问」→ 编译 → 下载 | 绝对偏移不固定，按 `DB1000.BYTE0.200` 读不到正确数据 |
| 3 | 核对 DB 号 = **1000**、块长 = **238 字节**、字段偏移 = 第 4 节 | TIA 的 DB 编辑器 / 监控表 | 解码错位或读取失败 |
| 4 | 核对 `rack` / `slot` | TIA 硬件组态（S7-1200 通常 0 / 1） | 连接被拒或找不到 CPU |
| 5 | 网络放行 TCP **102** | 从**网关所在机器**测到 PLC 的 102 | 连不上 |

补充：

- `t_bas_equipment.port = 2000` 是旧 WCS 的端口，**不是 S7 端口**。S7comm 端口在 [gateway/block-reader.ts](../gateway/block-reader.ts) 里写死 `102`，`io.yaml` 没有 port 字段。
- 每台 PLC 建议先单独确认可达：PowerShell `Test-NetConnection 172.16.15.11 -Port 102`。
- 允许同时新增并行 S7 连接（现场已确认）；S7-1200 连接资源有限，建议先 1 台 → 全部，并观察 CPU 负载。
- PUT/GET 是明文、无强认证的，只让网关主机访问，不要暴露到办公网/互联网。

### 2.2 堆垛机 IP 对照（`config/io.yaml` 已填）

| 设备 | host | 设备 | host |
|---|---|---|---|
| UL01 | 172.16.15.11 | UL07 | 172.16.15.71 |
| UL02 | 172.16.15.21 | UL08 | 172.16.15.81 |
| UL03 | 172.16.15.31 | UL09 | 172.16.15.91 |
| UL04 | 172.16.15.41 | UL10 | 172.16.15.101 |
| UL05 | 172.16.15.51 | UL11 | 172.16.15.111 |
| UL06 | 172.16.15.61 | UL12 | 172.16.15.121 |

来源：`t_bas_equipment.host_name`（快照 [t_bas_equipment.sql](../.tmp/sql_extract/t_bas_equipment.sql)）。如果现场有变更，先改 `io.yaml`，不要回来改代码。

---

## 3. 配置文件与职责

| 文件 | 要不要改 | 作用 |
|---|---|---|
| [config/io.yaml](../config/io.yaml) | **按需改 host / rack / slot** | 12 台堆垛机 PLC 的采集配置；`gateway:blocks` 唯一读取的采集配置 |
| [config/devices.yaml](../config/devices.yaml) | 现有 12 台**不用改** | 设备台账 + `profile` 决定告警字典（UL01–04、UL09–12 = `stacker`；**UL05–08 = `stacker_dual`**） |
| [src/data/site-layout.json](../src/data/site-layout.json) | 现有 12 台**不用改** | 3D 堆垛机几何 `cranes[]`（id / aisle / x0 / x1）；新增第 13 台才需要 |
| [config/pipeline.yaml](../config/pipeline.yaml) | **必须改** | `source.mode: simulator` → `http`；`edgeToken` 换成强随机值（或设 `EDGE_TOKEN` 环境变量） |
| [config/site.yaml](../config/site.yaml) | 可选 | `site.demo: true → false`（关闭演练接口） |
| `config/plcs.yaml` | **不要改** | 旧的逐点位演示网关（`gateway/index.ts`，DB120 等占位地址）。新整块网关不读它 |

### 3.1 `config/io.yaml` 结构

顶层：

```yaml
version: 1
generated: true                 # 手改过 host 后请改成 false，防止生成脚本覆盖
generatedBy: scripts/gen-io-config.py
defaults:
  pollMs: 200
  timeoutMs: 3000
  debouncePolls: 2
  failThreshold: 3
  backoffBaseMs: 500
  backoffMaxMs: 30000
  statePushMs: 500
plcs: [...]
```

堆垛机示例（`config/io.yaml` 中 UL01 的真实内容）：

```yaml
  - id: PLC-UL01
    host: 172.16.15.11
    rack: 0
    slot: 1
    cpu: CPU 1214C DC/DC/DC
    kind: stacker
    db: 1000
    blockBytes: 238
    pollMs: 200
    timeoutMs: 3000
    devices:
      - { id: UL01, offset: 0 }
```

| 字段 | 必填 | 取值 / 说明 |
|---|---|---|
| `id` | 是 | PLC 标识，如 `PLC-UL01`。全文件唯一。用于日志、`setPlcDown` 链路丢失去重 |
| `host` | 是 | PLC IP；现有值见上表 |
| `rack` / `slot` | 否（默认 0 / 1） | 与 TIA 硬件组态一致 |
| `cpu` | 否 | **仅备注**，代码不读（我核对过没有任何 `.cpu` 用法） |
| `kind` | 是 | `stacker` → 用 DB1000 解码器；写错会按输送机校验直接报 error |
| `db` | 是 | 堆垛机**必须 1000**（写别的值 `io-config` 直接报 error） |
| `blockBytes` | 是 | 堆垛机**必须 238** |
| `pollMs` | 否 | 覆盖 `defaults.pollMs`（200 ms），下限 20 |
| `timeoutMs` | 否 | 覆盖 `defaults.timeoutMs`（3000 ms），连接/读取各再加 1.5 s 本地超时保护，下限 200 |
| `floor` | **不要写** | 堆垛机贯穿三层；写了会给 warning“已忽略” |
| `devices` | 是 | **必须只有 1 条**：`{ id: ULxx, offset: 0 }`。offset 必须 0 |

校验（[gateway/io-config.ts](../gateway/io-config.ts)）硬性 error：

- PLC id 重复 / 设备 id 重复；
- 堆垛机 `db !== 1000`、`blockBytes !== 238`、设备数 ≠ 1、`offset !== 0`；
- 字段布局自洽（偏移不重叠、不越界）；
- 写占位地址（192.0.2.x 等）或堆垛机总数 ≠ 12 只会 warn，不阻止启动。

### 3.2 `devices.yaml`（现有 12 台不用动）

- 设备 `id` 必须与 `io.yaml` 里 `devices[].id` 一致：`UL01` … `UL12`。同名才能用对告警 profile、3D 几何、设备面板。
- `profile: stacker`（1–128）用于 UL01–04、UL09–12；`profile: stacker_dual`（1001–1128）用于 UL05–08。**已配好，不要改。**
- `devices.yaml` 里堆垛机还留着 `plc: PLC-SRM-01…03`，那是旧 `plcs.yaml` 用的引用；新整块网关**不读这个字段**，不改没问题。
- `profile` 的告警字典在 `devices.yaml → alarmProfiles.stacker / stacker_dual`（共 256 条），告警文案见 [STACKER_ALARM_DICTIONARY.md](STACKER_ALARM_DICTIONARY.md)。

### 3.3 3D 几何（现有 12 台不用动）

`src/data/site-layout.json` 的 `cranes[]` 每条形如：

```json
{"id":"UL05","aisle":5,"kind":"dual","z":88.397,"x":22.549,"x0":24.349,"x1":138.349,"height":22.2,"mastHeight":22}
```

- 网关只读 `id / aisle / x0 / x1`（[gateway/block-index.ts](../gateway/block-index.ts) 的 `loadCraneGeometry`），用来把编码器值映射到 3D 米制坐标。
- 没有该 id 时按 `fallbackCraneGeometry` 兜底（UL01–04/09–12：x0 23.467 / x1 137.47；UL05–08：24.349 / 138.349）。
- `site-layout.json` 是 [scripts/build-layout.mjs](../scripts/build-layout.mjs) 从 `data-source/dwg_truth.json` 生成的，**手改 JSON 会在下次重建布局时被覆盖**；新增堆垛机要从源数据/布局构建改起。

### 3.4 服务端配置（必须）

`config/pipeline.yaml`：

```yaml
source:
  mode: http                      # 现在是 simulator；改成 http
  edgeToken: <换成强随机值>        # 仓库里的值只能当演示 token
```

- `source.mode` **必须重启 server 才生效**（`/api/admin/reload` 只会返回 `restartRequired`）；除改 `config/pipeline.yaml` 外，也支持环境变量 `PIPELINE_SOURCE_MODE=http`（取值 `simulator|http|mqtt|redis-streams|visu`）。网关若收到后端返回 `applied=false`（后端仍是 simulator），会明确报错提示，避免"接入了 PLC 却看不到堆垛机运动"。
- 也可以不改文件里的 token，服务器和网关都设同一个 `EDGE_TOKEN` 环境变量即可（`EDGE_TOKEN` 对两端都生效；网关另有 `GATEWAY_TOKEN` / `--token` 优先级更高）。
- 端口 / 主机：`server.host` 默认 `127.0.0.1:8787`。网关与服务端不在一台机器时， `server.host` 改 `0.0.0.0`、`publicUrl` 改成网关能访问的地址，或给网关 `--backend` / `GATEWAY_BACKEND`。

---

## 4. DB1000 字段布局（238 字节，每台堆垛机相同）

偏移单位字节；Bool 写成“字节.位”。全部大端序。字段表源：[shared/s7-block.ts](../shared/s7-block.ts) 的 `STACKER_FIELDS`。

| 偏移 | 长度 | 字段 | S7 类型 | 说明 |
|---:|---:|---|---|---|
| 0 | 6 | `plcName` | String[4] | 2B 头 + 4B 字符；PLC 编号（解码结果同时补 `deviceName` 别名同值） |
| 6 | 4 | `deviceMode` | DInt | 设备模式：6 在线自动 / 3 离线自动 / 9 离线手动 / 其他未启动 |
| 10 | 4 | `deviceStatus` | DInt | 0 不具备接货条件 / 1 空闲 / 2 忙碌 / 3 故障执行中止 |
| 14 | 4 | `xPos` | DInt | 行走编码器原值 |
| 18 | 4 | `yPos` | DInt | 起升编码器原值 |
| 22 | 4 | `zLongPosFront` | DInt | 前工位长叉 Z 位置 |
| 26 | 4 | `zShortPosFront` | DInt | 前工位短叉 Z 位置 |
| 30 | 4 | `zLongPosBack` | DInt | 后工位长叉 Z 位置 |
| 34 | 4 | `zShortPosBack` | DInt | 后工位短叉 Z 位置 |
| 38 | 2 | `commStatus` | Word | 通信状态；**`0x7004`（28676）表示已连接** |
| 40 | 24 | `containerCodeFront` | String[22] | 前工位容器码 |
| 64 | 16 | `startPosFront` | String[14] | 前工位取货地址 |
| 80 | 16 | `targetPosFront` | String[14] | 前工位放货地址 |
| 96 | 24 | `containerCodeBack` | String[22] | 后工位容器码 |
| 120 | 16 | `startPosBack` | String[14] | 后工位取货地址 |
| 136 | 16 | `targetPosBack` | String[14] | 后工位放货地址 |
| 152.0 | 1 bit | `taskStart` | Bool | 任务开始 |
| 152.1 | 1 bit | `taskFinish` | Bool | 任务结束 |
| 154 | 4 | `currStep` | DInt | 当前步：1 工位1取 / 2 工位2取 / 3 工位1放 / 4 工位2放 / 5 工位12同取 / 6 工位12同放 |
| 158 | 4 | `currActionFront` | DInt | 前工位当前动作（1–12，见下） |
| 162 | 4 | `currActionBack` | DInt | 后工位当前动作 |
| 166.0 | 1 bit | `isException` | Bool | **是否异常（告警判定的唯一 flag）** |
| 168 | 12 | `exceptionTime` | DTL | 异常发生时间；PLC 本地时间，不换算时区；解码输出 `YYYY-MM-DD HH:mm:ss.SSS`，全 0/非法日期输出空串 |
| 180 | 4 | `exceptionCode` | DInt | 异常代码（**只在 isException=true 时当告警码使用**；不要用“非 0”判异常） |
| 184 | 44 | `exceptionDesc` | WString[20] 或 String[42] | 44 B 槽位，网关自动识别：4B 头 `max=20` 且 `actual≤20` → WString[20]（4B 头 + 40B UTF-16BE，中文可正常解）；否则按 S7 String[42]（2B 头 + 42 个单字节 ASCII，现场实读 DB1000 为英文标识串，如 `GoodsRightProtrude…Err`）。两种定义同为 44 B，后续偏移 228 不变 |
| 228 | 2 | `forkLongStatusFront` | Int | 前工位长货叉状态（**是状态码**：1 中 / 2 左 / 3 右） |
| 230 | 2 | `forkShortStatusFront` | Int | 前工位短货叉状态 |
| 232 | 2 | `forkLongStatusBack` | Int | 后工位长货叉状态 |
| 234 | 2 | `forkShortStatusBack` | Int | 后工位短货叉状态 |
| 236.0 | 1 bit | `platformHasGoodsFront` | Bool | 前工位载台有货 |
| 236.1 | 1 bit | `platformHasGoodsBack` | Bool | 后工位载台有货 |

要点：

- String 长度含 2 字节头（`String[4]` 占 6B）；WString 含 4 字节头（`WString[20]` 占 44B）。**Excel“长度”列不是字符数。**
- `exceptionDesc` 现场实读为 S7 `String[42]`（2B 头 + 单字节英文，原文档按 `WString[20]` 假设）；按 WString 解会把每两个 ASCII 字节拼成一个码点显示为乱码。`shared/s7-block.ts` 的 `decodeStackerExceptionDesc()` 会按头部自动识别两种格式，`decodeStackerDevice()` 已使用它；字段表 `STACKER_FIELDS` 的 `wstring/20` 仅用于 44 B 布局校验与偏置计算。
- 现场 PLC 的 String 会用 `.`（0x2E）/ 空格补齐到固定长度且计入 actual 长度：`containerCode*`、`startPos*`、`targetPos*` 与输送机 `containerNo` 在设备解码结果里经 `trimS7StringPadding()` 裁剪尾部 `.`/空白（如 `6115017255........` → `6115017255`），避免面板与悬停提示出现假省略号；`decodeS7String` 本身与 `abnormalTime`、`exceptionDesc` 等字段保持原文。
- `exceptionTime DTL` 在 UL01.xlsx 里缺行，但 TIA 截图与后续字段偏移一致（`exceptionCode=180`、`exceptionDesc=184`、`fork…=228`）——按 168 开始的 12 字节解，后面的偏移不用动。
- `currAction*` 字典：1 取货循环、2 取货定位中、3 取货定位完成、4 取货出叉中、5 取货出叉完成、6 取货低高切换中、7 取货低高切换完成、8 取货收叉中、9 取货收叉完成、10 取货完成、11 放货循环、12 放货定位中。未知值 UI 显示原值与 `—`。
- DTL 的 weekday 字节不参与显示；毫秒只取低三位（`ms % 1000`）。
- `online` 不是 DB 字段，是从 `commStatus === 0x7004` 派生的（PLC 通信失败时网关还会把快照里的 `online` 强制置 false）。

---

## 5. 业务口径与 3D 映射

### 5.1 状态 / 运行 / 载货

| 量 | 规则 |
|---|---|
| `online` | `commStatus === 0x7004`；读取失败达到阈值后网关强制 false |
| `alarm`（3D state） | `isException === true` **或** `deviceStatus === 3` |
| `moving` | `online && !alarm && deviceStatus === 2`（忙碌） |
| `state` | `alarm → 'alarm'`；`moving → 'running'`；否则 `'idle'` |
| `load` | `platformHasGoodsFront || platformHasGoodsBack` |

### 5.2 位置标定（`shared/s7-map.ts` 的 `STACKER_CALIBRATION`，旧 WCS 实测常数）

| 项 | 常数 |
|---|---|
| 行走 xPos | 起点 120525 → 终点 1575（递减） |
| 起升 yPos | 起点 226 → 终点 18306（递增） |
| 货叉中位 | 60000，死区 ±500 |
| 长叉 | 左深 33690 / 右深 86110 |
| 短叉 | 左浅 44530 / 右浅 75170 |
| 3D 起升范围 | 1.2 m – 20.6 m |

映射公式（`mapStackerPosition`）：

- **x**：`p = normalizeProgress(xPos, 120525, 1575)；x = x0 + p*(x1-x0)`（x0/x1 取 `site-layout.json` 该 id 的 `cranes[]`）。
- **lift**：`p = normalizeProgress(yPos, 226, 18306)；lift = 1.2 + p*(20.6-1.2)`。
- `normalizeProgress`：先把 actual 夹到 [`min(start,dest)`, `max(start,dest)`]，再按 `(clamped-start)/(dest-start)`，最后夹 0..1；`actual=0` 视为未启动 → 0。
- **fork**：不要拿 4 个 `fork*Status*` 状态码做比例（它们是 1/2/3 的档位）。按优先级 `zLongPosFront → zShortPosFront → zLongPosBack → zShortPosBack`，取第一个 `|zPos-60000| > 500` 的值归一化到 −1..1（0=中位，负=左，正=右）。都不在动作 → 0。
- **velocity**：相邻两次推送的 `|Δx|/Δt`，夹 0..10 m/s；首次为 0。`aisle` 取几何的 `aisle`。

> 标定常数目前是硬编码（不是 `io.yaml` 配置项）。若现场发现两端/中位对不上，需要改 `shared/s7-map.ts`（或先确认是 xPos/yPos 方向/量程问题，别直接改 UI）。

### 5.3 传送给前端的字段

- 原始状态：`telemetry.stackerStates[]`（`StackerState`，字段名与 DB1000 一致，另外有 `id / plcId / ts / online / deviceName` 别名）。
- 状态通道：`cranes` 已随位置一起透传 DB1000 任务字段（`loadFront/loadBack/step/actionFront/actionBack/taskStart/taskFinish/containerCode*/startPos*/targetPos*`）；3D 用 `cranes.load`（= `platformHasGoodsFront || platformHasGoodsBack`）的 0→1 / 1→0 边沿驱动"货叉取货→载货台→放货上架"的托盘动画，并按堆垛机停靠的 x/lift + 货叉方向反推南/北内排货位（取货隐藏源货位，放货显示/动态放置目标货位）。
- KPI：`metrics.site.stackerReported`（=stackerStates 数）、`stackerOnline`、`stackerAlarm`（`isException || deviceStatus===3`）。
- 面板（[src/components/DevicePanel.tsx](../src/components/DevicePanel.tsx)）在堆垛机分支显示 `S7 整块采集 · DB1000（238 B）` 原始字段表；没有 `crane` 遥测时显示“尚未接入现场数据，保持静态”，不再回退演示位置/状态。
- WS 遥测广播频率：`config/pipeline.yaml` 的 `push.telemetryHz`，默认 4 Hz（250 ms）；状态快照包含原始 states，量大时可考虑降频。

---

## 6. 告警链路（和状态分开）

1. 每个成功轮询的 PLC 解码后，每台设备生成一条读数：
   `{ deviceId: 'UL01', flagRaw: isException===true, codeRaw: exceptionCode }`。
2. `EdgeEngine.ingestReadings()`：
   - `debouncePolls`（默认 2，200 ms 轮询 ≈ 400 ms）连续一致的 `(flag, code)` 才确认；
   - `isException` 上升沿 → `raised`，`exceptionCode` → 通过 `devices.yaml` 的 `profile` 映射成告警码；
   - 同一次异常里 code 变化 → 先 `cleared` 旧码，再 `raised` 新码；
   - 连续 2 次 flag=false → `cleared`；
   - 事件写 SQLite outbox → `OutboxUploader` 每 500 ms 批量 POST `/api/ingest/events`（`x-edge-token`），失败指数退避 500 ms→30 s，服务端按 `eventId` 幂等。
3. 告警码映射：
   - UL01–04 / UL09–12：`profile: stacker` → `exceptionCode` 1–128；
   - **UL05–08：`profile: stacker_dual` → 1001–1128**；
   - 字典里没有的原始码 → `ALM-<raw>`（UI 显示“未登记告警”）；
   - `flag=false` 时 `exceptionCode` 是什么都不产生告警；`exceptionCode` 残留不会误报。
4. **链路丢失**：某台 PLC 连续 `failThreshold`（默认 3）次读取失败 → `engine.setPlcDown(plcId, true)` → 该 PLC 下设备产生 `LINK-001` raised；同时快照中这些设备 `online=false` 并立即推送。下次成功读取 → `setPlcDown(false)`、`LINK-001` cleared，随后按 `isException` 重新去抖。
   - 失败一次可能包含 1.5 s+ 的连接/读取超时和退避，所以“3 次失败”不一定刚好是 `3×200ms`。
   - 整块网关没有给设备配心跳标签（`ioToPlcsFile` 故意不带 `heartbeat`），所以**不会**因为心跳超时误报；链路丢失只看读取失败。
5. 启动时 `reassertOnStartup()` 会把 outbox 里仍 active 的告警重新 raise（服务端幂等）。**没有“首轮只登记不落库”的基线模式**：新 outbox 第一次启动时，如果现场已有 `isException=true`，约 2 个轮询后会 raised，注意告警列表会刷出一批存量异常。
6. outbox 默认路径：`data/runtime/gateway-blocks-outbox.sqlite`（`--outbox` / `GATEWAY_BLOCKS_OUTBOX` 可改）。**不要删**——里面还有 `edgeSeq`、已 raised 状态；删掉等于清告警基线/去重状态，重启会把现有故障当新告警再发一轮。

### ⚠ 已知口径不一致（需现场/产品确认）

- 告警事件只看 `isException`（`gateway/block-index.ts` 的 `decodePlcBlock`）。
- 但 `stackerToCraneTelemetry` 和 `stackerAlarm` KPI 把 `deviceStatus===3` 也算异常。
- 结果：如果出现 `deviceStatus=3` 且 `isException=false`，**3D 堆垛机会变 alarm、KPI 也计异常，但 `/api/alarms` 不会有记录**。
- 现场如果两者总是一起为 true 则无影响；否则要先统一口径（代码只改一处不算，还要同步文档/测试）。

---

## 7. 如何新增一台堆垛机（或改已有 PLC 配置）

### 7.1 改已有 12 台的 IP / rack / slot

1. 编辑 `config/io.yaml` 中对应 `PLC-ULxx` 的 `host` / `rack` / `slot`；
2. 文件头 `generated: true` 改成 **`generated: false`**（否则跑 `scripts/gen-io-config.py` 会用脚本里写死的地址整个覆盖）；
3. 重启 `gateway:blocks`（配置是启动时读的）；
4. `--dry-run` → `--observe` → 正式运行。

> 如果要重新生成 io.yaml：脚本的 `STACKER_HOSTS` 在 `scripts/gen-io-config.py` 里，先改那里，然后删除 `generated: false` 的 io.yaml 再运行（脚本检测到 `generated:false` 会拒绝覆盖）。

### 7.2 新增第 13 台（例如 UL13）要动的地方

1. **`config/io.yaml` 的 `plcs:` 追加一条**（示例，按实际改）：

   ```yaml
     - id: PLC-UL13
       host: 172.16.15.131        # 实际 IP
       rack: 0
       slot: 1
       kind: stacker
       db: 1000
       blockBytes: 238
       devices:
         - { id: UL13, offset: 0 }
   ```

   当前 `validateIoConfig` 里 `db` 必须 1000、`blockBytes` 必须 238、只能 1 台设备且 offset 0 —— 这三项是硬校验。若新 PLC 布局不同，需要先改代码/字段表，不能只改 YAML。新堆垛机数 ≠12 只会 warning，不阻止启动。
2. **`config/devices.yaml` 加设备**（否则设备台账里选不到、告警显示未登记设备；现有 12 台已有不用动）：

   ```yaml
     - id: UL13
       name: 13 号堆垛机
       type: stacker
       floor: 1F
       zone: '<实际区域>'
       sceneNode: UL13
       profile: stacker            # 双工位用 stacker_dual
       priority: 1
       description: 'S7 整块采集 · DB1000'
   ```

   - `id` 必须与 `io.yaml` 的 `devices[].id` 相同。
   - 新 PLC 是双工位就改 `profile: stacker_dual`（1001–1128）；新告警码不在现有 256 条里的话，要在 `alarmProfiles.stacker` / `stacker_dual` 里补 `code/label/severity/advice`，否则显示 `ALM-<raw>` / 未登记。
   - 新加设备**不要写 `plc:`**（那个字段只给旧的 `plcs.yaml` 网关；写一个旧表里不存在的 PLC 会多一条 `DEVICE_PLC_MISSING` 警告）。
3. **3D 几何**：给 `src/data/site-layout.json` 的 `cranes[]` 增加 `{id:'UL13', aisle:13, kind:'single'|'dual', z, x, x0, x1, ...}`。
   - 只加 io.yaml 而不加 layout：`loadCraneGeometry` 找不到 → `fallbackCraneGeometry('UL13')` 按 id 数字算（数字不在 1–12 时 **aisle 会退回 1**，x0/x1 用单/双工位默认），而且 3D 场景本身按 `layout.cranes` 建模型 —— 等于画面里没有这台，位置也不对。
   - `site-layout.json` 由 `scripts/build-layout.mjs` 从 `data-source/dwg_truth.json` 生成，正确的做法是改源数据/构建脚本后重建，别只手改 JSON。
4. **告警字典**：参考 `docs/STACKER_ALARM_DICTIONARY.md`，把新码补到对应 profile。
5. **数量口径**：文档/测试/校验里的“12 台堆垛机 / 15 PLC / 48 设备”等固定断言要按需同步（`validateIoConfig` 只是 warning；测试可能硬断言 12）。
6. `npm run gateway:blocks -- --dry-run` 看是否只多了“数量 ≠ 12”的 warning；重启网关；按第 9 节验收。

> 若只是“新增一台堆垛机的配置”但**不新增物理设备**，只改 `io.yaml` 里现有条目即可（IP/rack/slot）。不要重复添加同一台 ULxx 的设备条目（重复设备 id 会 error）。

---

## 8. 启动 / 停止

环境：Node ≥ 22.5（`node:sqlite` 依赖）。首次 `npm ci`。

```powershell
cd D:\Work\Program\01_git_project\scada3d_new

# 1) 先确认服务端配置改好：config/pipeline.yaml → source.mode: http
#    并设置两端一致的强随机 token
$env:EDGE_TOKEN = '<强随机 token>'

# 2) 编译并启动服务端（如果已有 dist 且没改代码可跳过 build）
npm run build
npm start                         # 或 npx tsx server/index.ts
#   → 启完后确认 GET http://127.0.0.1:8787/api/state 的 data.mode === "http"

# 3) 网关只读预检（另外一个终端，同样要带 token）
npm run gateway:blocks -- --dry-run
npm run gateway:blocks -- --observe --duration 60

# 4) 正式采集（常驻；Ctrl+C 优雅退出）
npm run gateway:blocks
```

- **先改 mode 再起网关**：`source.mode=simulator` 时 `/api/ingest/state` 会收下覆盖但 `applied:false`，`getSnapshot` 仍返回模拟数据（页面上看不到真数据）。改 mode 后必须**重启** server，`/api/admin/reload` 不生效。
- 网关参数：`--dry-run`（只校验配置、不连 PLC、不写 outbox）、`--observe`（只读探针，连接 PLC 打印原始字段，不发告警、不推状态，不需要 token）、`--duration <秒>`、`--config-dir <dir>`、`--backend <url>`、`--token <token>`、`--outbox <path>`、`--debounce-polls`、`--fail-threshold`、`--backoff-base-ms`、`--backoff-max-ms`、`--state-push-ms`。
- 相关环境变量：`EDGE_TOKEN`（server + gateway 共用，实际是读取 `pipeline.source.edgeToken` 时覆盖）、`GATEWAY_TOKEN`（网关 token，优先级高于上面）、`GATEWAY_BACKEND`、`BLOCK_CONFIG_DIR`、`GATEWAY_BLOCKS_OUTBOX`。
- 网关默认从 `pipeline.server.publicUrl`（`http://127.0.0.1:8787`）取后端地址；网关/服务端不同机时用 `--backend http://<server>:8787` 并改 `server.host`。
- 建议用 NSSM / Windows 任务计划 / systemd 常驻；**同一份 outbox 不要起两个网关进程**。
- 旧 `npm run gateway`（逐点标签演示）**不要与 `gateway:blocks` 同时跑**：两者都可能对同一 ULxx 发告警事件，造成重复告警（旧配置还是 `192.168.10.x` 的占位地址，本来就该停用）。旧 BatchCoreTest 是写 Redis 的另一条链路，可并行。
- 停止：`Ctrl+C` → 网关停止轮询，会尝试最后上传一次 outbox，退出摘要里看 `outbox 待发`。重启后自动续传并 `reassertOnStartup`。

---

## 9. 验收清单

### 9.1 只读探针（`--observe`）

日志应出现每台 PLC 的：
`[PLC-UL01] UL01 online=true mode=6(在线自动模式) status=1(空闲（准备好接任务）) xPos=… yPos=… exc=false code=… desc=…`

逐项核对：`online=true`（commStatus 0x7004）、`xPos/yPos` 在标定范围内、`isException/exceptionCode/exceptionDesc(与 TIA 监控表一致、不乱码)/exceptionTime` 与 TIA 监控表一致。

### 9.2 服务端 / 前端

```powershell
$s = (Invoke-RestMethod 'http://127.0.0.1:8787/api/state').data
$s.mode                                  # "http"
$s.telemetry.synthetic                   # false
$s.telemetry.stackerStates.Count         # 12
$s.telemetry.cranes.Count                # 12
$s.metrics.site.stackerReported          # 12
$s.metrics.site.stackerOnline            # 在线数
$s.metrics.site.stackerAlarm             # isException 或 deviceStatus===3 的台数
$s.telemetry.stackerStates[0]            # 应带 xPos/yPos/deviceMode/... online
```

- 左栏 / 设备台账能看到 UL01–UL12（`devices=70` 包含 36 台 P/R 输送机）；选 UL01 面板出现「S7 整块采集 · DB1000（238 B）」完整原始字段。
- 3D：按真实 `xPos/yPos/z*` 移动/起升/出叉；`load` 跟 `platformHasGoods*`；`state` 按 `deviceStatus` / `isException`。
- 告警：触发一个已知 `exceptionCode`（UL01 单工位 1 = 控制柜急停）→ `/api/alarms` 出现对应文案；UL05–08 用 1001–1128 的码。
- 拔线：停一台 PLC 网络 → 连续 3 次读取失败后该 PLC 下设备出现 `LINK-001`，状态 `online=false`；恢复后自动 cleared。
- 网关日志应有 `已连接 172.16.15.11:102，开始按 200ms 轮询（DB1000 / 238B / 1 台）`；无持续 `anythingBad`/重连；`data/runtime/gateway-blocks-outbox.sqlite` 出现。
- 回归（开发侧）：`npm run typecheck`、`npm run test:server`（当前记录 86 条）、`npm run build`。测试不连真实 PLC。

### 9.3 若还显示模拟数据，按顺序排查

1. `GET /api/state` 的 `data.mode` 是否 `http`？（不是 → 改 pipeline.yaml 并重启）
2. `POST /api/ingest/state` 无 token 是否 401？→ token 不一致；用 x-edge-token 或 Authorization Bearer。
3. 网关日志是否已连接？`--dry-run`/`--observe` 先验证。
4. `stackerStates` 有但全 `online=false` → 查 PLC 的 `commStatus` 是否为 0x7004。
5. `synthetic` 仍 true → 还在 simulator；注意 `/api/admin/reload` 不会切 mode。

---

## 10. 常见问题

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 启动报 `config/io.yaml 校验失败` | DB≠1000、块长≠238、设备数≠1、offset≠0、id 重复 | 按第 3.1 节改；error 会阻止启动 |
| `--dry-run` 提示“堆垛机 PLC 数 13 ≠ 12” | 只新增了一台 | 只是 warning，可继续；需要同步数量断言/文档 |
| `--observe` 连不上 / 连接超时 | IP/网段/防火墙/VLAN、PLC 没开 PUT/GET、rack/slot 不对 | `Test-NetConnection IP -Port 102`；对 TIA 设置 |
| 能连但 `PLC 返回质量不良 anythingBad=true` | DB 不存在/DB 号不对/优化块访问没关/偏移越界 | TIA 核对 DB1000、关优化块访问并下载 |
| 解码出来字段值明显错乱 | 布局/偏移不同、优化块访问没关、字节序 | 对照第 4 节；先 `--observe` 与 TIA 监控表比 |
| `stackerStates` 有，`online` 全 false | PLC 的 `commStatus ≠ 0x7004` | 查 DB1000 偏移 38 的字；确认 PLC 侧通信状态 |
| 3D 堆垛机不动 | `moving` 要求 `online && !alarm && deviceStatus===2`；或 `xPos` 为 0/超范围被夹 | 看 state 的 deviceStatus、isException、xPos；`--observe` 对比 |
| 位置不跟现场 | 标定常数（x0/x1 或 xPos/yPos 量程）不对；`site-layout.json` id/x0/x1 不对 | 对比两端限位；改 `shared/s7-map.ts` / layout |
| 告警不出现 | `isException=false`（只有 deviceStatus=3）；或 code 无字典；或提前确认去抖不够 | 见第 6 节；用 `--observe` 看 isException/exceptionCode |
| 告警文案“未登记告警 ALM-123” | `devices.yaml` 没该设备或 profile 里没该码 | 加设备/告警字典；确认 profile 是 `stacker` / `stacker_dual` |
| 同一条告警重复出现 | 同时跑了旧 `npm run gateway`（已发过一次） | 停掉旧链路，只保留 `gateway:blocks`；查 outbox 是否有重复未清事件 |
| 网关日志 `状态推送失败` | 后端地址不对、服务未起、token 不对、HTTP 不可达 | 看错误码；401→token；连接失败→backend/host |
| 网关掉线后页面仍显示在线 | 状态快照没有 TTL；网关进程死掉不会触发 LINK-001 | 已知限制；需进程守护 + 监控 `gateway-blocks-outbox.sqlite`/日志 |
| `gateway:blocks` 退出后 outbox 里还有事件 | 断网/后端失败 | 正常：持久化，重启动续传 |
| 重启网关后告警重复 | 服务端幂等合并，同设备同码不会新建；换服务端数据库后 reassert 会重建 | 正常 |
| 打开 `/api/io/status` 404 | 没有这个接口（当前未实现） | 看 `/api/state` 与 metrics、告警列表、网关日志 |

---

## 11. 已知限制 / 注意事项（务必看）

1. **现场 PLC 尚未实读**。所有“已通过”都是合成字节/假 nodes7/离线测试；`commStatus`、DB 布局、TIA 设置、nodes7 分段读的真实行为需现场确认。
2. **`source.mode` 仍是 simulator**（`site.demo: true`）。不切 `http` 并重启，真实数据不生效。
3. **`isException` 与 `deviceStatus===3` 口径不一致**：告警事件只认 `isException`，3D/KPI 两者都算（见第 6 节）。
4. **状态快照没有过期时间**：网关进程退出/机器断电时，服务端 overlay 会一直保留最后一次状态（`telemetry.ts` 存了 `receivedAtMs` 但没有按时间判 stale）。网关在运行时拔网线会发 `LINK-001`，但网关自己挂了不会。
5. **没有首轮基线模式**：第一次上线对现场已有 `isException=true` 会在 2 次轮询后产生一批 raised 告警。
6. **未登记的故障码**只会显示 `ALM-<raw>`（“未登记告警”），不是真实故障名称。
7. **`exceptionTime` DTL 是 PLC 本地时间**，不做时区换算；全 0/非法日期解码为空串。
8. **告警是边缘事件 + outbox**，`exceptionCode` 的值只在 `isException` 为真时有意义；不要用 `exceptionCode != 0` 判异常。
9. **状态里 `ts` 是网关时钟**（ISO 字符串）；`/api/state` 的 `telemetry.ts` 是 payload 的 `ts`；服务端 `receivedAtMs` 仅内部记录。
10. **不要改 `config/plcs.yaml`** 来做堆垛机现场配置；那是旧的逐点演示链路，单位地址都不对。
11. **`generated: true` 时重跑生成脚本会覆盖 `io.yaml` 的手改**；手动改过先改 `false`。
12. **`deviceId` 必须三处一致**：`io.yaml` 的 `devices[].id`、`devices.yaml` 的 `id`、`site-layout.json` 的 `cranes[].id`（现有 12 台都已经是 `UL01…UL12`）。
13. 采集只读；**不对 PLC 做任何写操作**，不在页面做“复位/启动”。（旧 WCS 的 `ScadaConveyorActionController` 也不属本链路。）
14. 所有 S7 改动尚在工作区未提交（branch `feat/full-asrs-restore`）；部署前确认带着这些文件。
15. 旧 BatchCoreTest 写 Redis 可并行；确认新链路稳定且旧 WCS 不再依赖后再停（不属本次范围）。

---

## 12. 回滚

1. 停 `gateway:blocks`（不影响旧网关/旧 WCS/Redis）。
2. 把 `config/pipeline.yaml` 的 `source.mode` 改回 `simulator` 并重启 server（或切回旧数据源）。
3. `config/io.yaml` 恢复备份即可；`config/plcs.yaml`、`devices.yaml` 的旧字段未动。
4. **不要随手删** `data/runtime/gateway-blocks-outbox.sqlite`（保留了 edgeSeq/告警 raised 状态）；确需清理先备份。
5. 回滚后服务端回到演示数据；`/api/state` 的 `synthetic` 应为 `true`。

---

## 13. 相关文件索引

| 文件 | 内容 |
|---|---|
| [config/io.yaml](../config/io.yaml) | 15 PLC / 48 设备的整块采集配置（UL01–12 + CP32/33/34） |
| [gateway/block-index.ts](../gateway/block-index.ts) | 整块网关主循环、`decodePlcBlock`、`buildStatePayload`、`pushState`、`--observe` |
| [gateway/block-reader.ts](../gateway/block-reader.ts) | nodes7 分段读 `DB,d BYTE offset.len`、组装校验 |
| [gateway/io-config.ts](../gateway/io-config.ts) | `io.yaml` 的 zod schema + 校验 + `ioToPlcsFile` |
| [gateway/edge-state.ts](../gateway/edge-state.ts) | `EdgeEngine`（去抖/边沿/换码/LINK-001）、outbox、上传 |
| [shared/s7-block.ts](../shared/s7-block.ts) | DB1000/DB7000 字段表、String/WString/DTL 解码、堆垛机字典、布局自检 |
| [shared/s7-map.ts](../shared/s7-map.ts) | 位置标定、`stackerToCraneTelemetry`、输送机汇总 |
| [gateway/block-index.ts `decodePlcBlock`](../gateway/block-index.ts) | `flagRaw` / `codeRaw` 的取值处（只 `isException`） |
| [server/app.ts](../server/app.ts) | `/api/ingest/state`、`/api/ingest/events` 等 |
| [server/telemetry.ts](../server/telemetry.ts) | `stackerStates` schema / 覆盖 / KPI |
| [shared/protocol.ts](../shared/protocol.ts) | `StackerState` / `CraneTelemetry` / `TelemetrySnapshot` 类型 |
| [src/components/DevicePanel.tsx](../src/components/DevicePanel.tsx) | DB1000 原始字段面板 |
| [src/data/site-layout.json](../src/data/site-layout.json) | 3D 堆垛机几何 `cranes[]` |
| [docs/STACKER_ALARM_DICTIONARY.md](STACKER_ALARM_DICTIONARY.md) | 256 条堆垛机告警字典 |
| [docs/S7_BLOCK_COLLECTION.md](S7_BLOCK_COLLECTION.md) | 含输送机在内的整块采集上线/验收/回滚 |
| `server/tests/s7-block.test.ts` 等 | 合成字节与映射单测（不连真实 PLC） |
