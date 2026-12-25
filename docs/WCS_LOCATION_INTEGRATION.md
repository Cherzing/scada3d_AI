# WCS 库位 / 托盘数据接入说明

> 目标：把既有 WCS 后端 `hengan_cq_wcs_backend` 的库位、托盘、物料数据真正接进数字孪生，并确保数据与现场库一致。
> 约束：不修改 WCS 任何 Java 代码；只读接入，不写回；**数据接入与业务代码分离，全部放配置**。

## 1. 接入了什么

WCS 源码：`hengan_cq_wcs_backend/wes-modules/wes-visu/.../Visual3dController.java`（`@RequestMapping("/visu/visual3d")`，`@SaIgnore`）。

| 旧 scada3d | 本次是否接入 | 本服务接口 | 用途 |
|---|---|---|---|
| `getLocView` | ✅ | 适配器内部轮询 → `bootstrap.inventory` / WS `snapshot.inventory` / WS·SSE `inventory` | 全量货位占用 → 48 排位图 |
| `getLocViewDetailByLocId` | ✅ | `GET /api/locations/:locId` | 库位详情（按主键） |
| `getDetailByCoordinate` | ✅ | `GET /api/locations/detail?...`、`GET /api/locations/slot?...` | 库位详情（按坐标 / 按三维货位） |
| `getPalletDetail` | ✅ | `GET /api/pallets/conveyor` | 输送线上托盘（当前位 → 下一位） |
| `getPalletInfoByPalletId` | ✅ | `GET /api/pallets/:palletId/info` | 托盘业务信息 |
| `getPalletLocationInfoByPalletId` | ✅ | `GET /api/pallets/:palletId/location` | 托盘所在库位信息 |
| `getPalletDetail` 30s 轮询 | ❌ 未启用 | — | 旧版仅用于输送线托盘动画；当前三维场景未使用输送线托盘动画，接口已备好 |
| `PUT /pallets/{palletId}/location` | ❌ 不接 | — | **写接口**，不改现场托盘位置 |
| `ScadaController` 的 `listbinbyrow` 等 | ❌ 不接 | — | 依赖的 `BasLocMapper` 在源码中已不存在 |

> 旧 scada3d 中 `getPalletInfoByPalletId` 被命名为 `getPalletConveyorInfoByPalletId`，实际 URL 相同。

## 2. 配置化（核心）

**`config/visu.yaml`** 是唯一需要维护的文件：

```yaml
enabled: true                 # 库位/托盘接入独立开关（与 source.mode 解耦）
baseUrl: http://127.0.0.1:8080
timeoutMs: 5000
authorization: ''
schedule: { alarmPollMs: 10000, inventoryRefreshMs: 300000, detailCacheMs: 5000 }
endpoints: { alarmCurrent, locView, locDetailById, locDetailByCoord, palletDetail, palletInfo, palletLocationInfo }
inventory:
  countTypes: [PRODUCT_PALLET, EMPTY_PALLET]
  ranges: { gang: [1,12], rowno: [1,24], depth: [1,2], xpos: [1,98], ypos: [1,9] }
  fields: { locId: loc_id, locCode: loc_code, locType: loc_type, palletCode: le_nummer, leType: le_type, gang, rowno, xpos, ypos, depth }
  dictionary: { locStatus: {...}, locBusinessStatus: {...}, leType: {...} }
rackMap:
  rowsPerAisle: 4
  baysPerRow: 98
  levels: 9
  sideSlots: { south: { inner: 2, outer: 1 }, north: { inner: 3, outer: 4 } }
```

- 改地址：`baseUrl` 或 `VISU_BASE_URL`。
- 换 WCS 版本/字段名：只改 `endpoints` / `inventory.fields`。
- 换坐标口径：只改 `inventory.ranges` / `rackMap`。
- 换状态文案：只改 `inventory.dictionary`。
- `server/sources/visu-source.ts` 是通用适配器：轮询、重试、缓存、字段归一化、位图打包、`rackMap` 映射；**没有写死的 URL、字段名、坐标范围或字典**。
- 告警源与库位源解耦：`source.mode=simulator`（演练告警）时，`visu.yaml enabled=true` 仍会拉真实 WCS 货位；`source.mode=visu` 时由同一个 `VisuSource` 同时轮询告警 + 货位。`enabled=false` 时完全不访问 WCS。
- 修改 `visu.yaml` 后 `POST /api/admin/reload` 会返回 `restartRequired: ["visu"]`（运行态保持旧值，重启生效）。

## 3. 关键数据口径（在 `hengan_cq` 实测）

数据库：本机 SQL Server `127.0.0.1:1433`，`hengan_cq`（与 WCS `application-dev.yml` 的 `jdbc:sqlserver://127.0.0.1:1433;databaseName=hengan_cq` 一致）。

| 事实 | 数值 |
|---|---|
| `t_bas_loc type='BIN'` | 43,201 |
| 合法坐标（gang1..12, rowno1..24, depth1..2, xpos1..98, ypos1..9） | 42,336 库位，与 `src/data/site-layout.json` 的 48 排 × 98 × 9 完全一致 |
| 非法坐标 | 865 个（xpos99 59 + xpos100 66 + gang=0/rowno=0 1） |
| `v_le_with_location`（getLocView） | 22,858 行 / 22,857 loc；**只含「有托盘」的 BIN**（托盘驱动 LEFT JOIN） |
| 同一 loc 多托盘 | 有（如 `loc_id=1030193` 同时挂 EMPTY_PALLET + PRODUCT_PALLET），聚合按 `loc_id` 去重 |
| xpos 99/100 行 | 125 行（WMS 多配的空列，物理不存在）→ 丢弃 |
| `le_type` | 全量：PRODUCT 24,606 / EMPTY 176 / DEFAULT 70；落在合法坐标内的 DEFAULT 1 行 → `countTypes` 丢弃 |
| **聚合结果** | **22,732 占用 / 42,336 = 53.7%**，48 排 |
| 每巷占用 | 1:2932 2:1431 3:2777 4:1614 5:2325 6:2384 7:1754 8:1996 9:1552 10:1518 11:1237 12:1212 |
| `v_loc_stock_summary`（getLocViewDetailByLocId） | 43,202 行 / 43,201 loc，**含全部 BIN（空库位也在）**；le_id NULL 20,344 |
| 库位状态 | AVAILABLE empty 19,624 / AVAILABLE has_le 22,792 / LOCKED empty 720 / LOCKED has_le 66 |
| `loc_business_status` | 全部 `IN_AND_OUT` |
| `object_state` | 全部 NULL |
| `le_type`（summary 口径） | PRODUCT_PALLET 22,688 / EMPTY_PALLET 170 |
| 物料 | 覆盖 22,844 / 22,858 行，26 种；EMPTY_PALLET 有 159 行带物料 |
| `storage_time` | **全为 NULL**（`v_loc_stock_summary` 取 `le.le_storage_time`，现场表里就是空）→ 不是解析丢失 |
| `receive_time` | 有值（`MIN(sd.receive_time)`） |
| 输送线托盘（getPalletDetail） | 1,924 条（旧接口返回 2.4 万条，已由 WCS 自己改为排除 BIN） |
| 旧 `getLocView` 性能 | 22,858 行约 2.3MB；本服务聚合成 48 排位图 ≈ 7KB base64 |

**为什么不能只用 getLocView 查详情**：`v_le_with_location` 是托盘驱动，空库位不在里面；点击一个空货位会查不到。因此详情统一走 `getLocViewDetailByLocId` / `getDetailByCoordinate`（`v_loc_stock_summary`，覆盖全部 BIN）。

**坐标 → 排位**（`rackMap`）：`rowno` 全局 1..24，每巷 2 个业务排（奇=南侧、偶=北侧）；`depth=1` 靠巷道 inner、`depth=2` 外侧 outer；`R-R01-1`=南 outer、`R-R01-2`=南 inner、`R-R01-3`=北 inner、`R-R01-4`=北 outer（与 `site-layout.json` 的 `side/inner` 字段一致）。`coordFromSlot` 是它的逆运算，42336 个货位双射已单测。

## 4. 前端

- **单击库位货箱** → `store.selectSlot({rackId,bay,level,depth})` → 右栏 `LocationPanel` → `GET /api/locations/slot?rackId&bay&level` → 展示 locCode / locId / 库位状态 / 出入库业务 / 托盘 / 物料 / 原始字段；支持刷新（`fresh=1` 绕过 5s 缓存）。
- **双击库位货箱** → 保留原有聚焦拉近（`focusSlot`）。
- **空库位**也能点：`occupied=false, pallets=[]`，面板显示「该库位当前为空」。
- 货位占用：`bootstrap.inventory` 首屏 + WS `snapshot.inventory`；定时刷新后 WS/SSE 推送 `inventory` 消息；`WarehouseScene` 仅在位图内容变化时重建 `racks/loads`。
- **修正一个真实数据 bug**：原 `decodeInventory` 会跳过 `occupied<=0` 的排，导致「整排空」时回退成演示占用（真实空排被画成有货）。现在只要 inventory 有效就逐位信任真实位图（包括全 0 位图）；整库为空不再回退演示值。
- `LinkPanel` 的 mode 文案补了 `visu: 'WCS 后端轮询'`。

## 5. 验证记录

### 5.1 自动化测试（`server/tests/visu-source.test.ts`，8 项）

- `visu.yaml` 独立加载 / 结构 / 默认值 / env 覆盖 / overrides / 内容哈希 / 非法配置报错。
- `aggregate`：字段映射、范围过滤、`countTypes`、loc 去重、48 排固定输出、位序（idx=level*98+bay）、末位。
- `rackIdOf` / `coordFromSlot`：42336 货位双射，与 `site-layout.json` 的 48 个 rack id 对齐。
- 详情归一化：驼峰 `rowNo/xPos/yPos`、字典翻译、空库位透传、`R.fail → null`、TTL 缓存命中。
- HTTP 代理：`/api/locations/{id,detail,slot}`、`/api/pallets/*`、`/api/visu/status`、非法参数 400、不存在 404、无写接口（PUT 404）。
- `enabled=false`：库位接口 503，inventory null。
- WS：snapshot 带 inventory；刷新推 `inventory` 消息；seq 严格递增。

全量服务端测试：**57 项通过**（原 49 + 新 8），无回归。

### 5.2 真实数据端到端（hengan_cq 导出 → 本地 mock WCS → twin）

因本机 8080 上没有运行中的 WCS，且 WCS 无法离线启动（本地缺 `spring-boot-maven-plugin:3.15.15`，且此前 `mvn compile` 曾因内存不足 JVM 崩溃），采用**真实数据回放**验证：

1. 用只读 SQL 从 `hengan_cq` 导出与 WCS controller 相同查询的数据到 `_diag/db/wcs_real/{locview,locsummary,conveyor}.tsv`（22,858 / 43,202 / 1,924 行）。
2. `_diag/db/wcs_real/mock-wcs.mjs` 按 WCS `LogisticsLeServiceImpl.getLocViewDetailByLocId` 的逻辑组装详情（含 `occupied = pallets.size>0`、多托盘合并、`le_id==null` 空库位行跳过），提供与 WCS 同形的 JSON。
3. 启动本服务（`VISU_BASE_URL=http://127.0.0.1:18080`，`source.mode=simulator` 不变）核对：

```
REAL inventory: {"racks":48,"total":42336,"pallets":22732,"pct":53.7,"stale":false}
mode: simulator | site metrics pallets: 22732 | pct: 53.7
occupied by aisle: {"1":2932,"2":1431,"3":2777,"4":1614,"5":2325,"6":2384,"7":1754,"8":1996,"9":1552,"10":1518,"11":1237,"12":1212}
detail by coord: locCode R0110010101 可用 可入可出 occupied=true pallets=1 物料 ADA01030 qty=80 receiveTime=2026-11-26 10:39:54
empty detail: locCode R0110030101 可用 可入可出 occupied=false pallets=0
slot detail: rackId R-R01-1 bay 0 level 0 → R0110010102 occupied=true
by id: R0110010102
conveyor pallets: 1924
stats: inventoryPallets=22732, inventoryStale=false
```

4. 浏览器（Edge/Chromium）实测：首屏「在库托盘 22,732 / 使用率 53.7%」；`rack-load-box` InstancedMesh 实例数 = 22,732；点击货箱 → 右栏「库位详情」面板正确显示 `R0110010902`（locId 1024512，可用，可入可出，1 托，物料 ADA00839 qty 25，WCS 坐标 gang1 rowNo1 xPos1 yPos9 depth2）；空库位返回 `occupied=false`。
5. 模拟占用变化（把 `R-R01-1` 整排置空）→ `inventory` 更新后 `rack-load-box` 实例数从 22,732 变为 21,866（= 22,732 − 866），空排不再回退演示占用（修复后验证）。

### 5.2b 真实 WCS 8080 联调（已打通，并修掉两个真实兼容问题）

最终把真实 WCS 跑起来了（`mvn -pl ruoyi-admin -am -DskipTests install` 在线构建 20 个模块成功；随后 `mvn -o -pl ruoyi-admin spring-boot:run` 启动，端口 8080）。真实接口联调发现两处 mock 没暴露的问题：

1. **`getLocView` 太慢，5s 超时必失败**：真实 WCS 返回 22,858 行 / **5.7MB**，单次耗时 **约 37–39 秒**（SQL Server 全表 join + 序列化）；而 `visu.yaml timeoutMs: 5000` 用于告警/详情。新增 `schedule.inventoryTimeoutMs: 120000`（+ env `VISU_INVENTORY_TIMEOUT_MS`），只给全量货位拉取用。修复前 twin 日志：`货位快照加载失败：This operation was aborted / fetch failed`；修复后：
   ```
   WCS 库位接入启动：http://127.0.0.1:8080（货位 300000ms，仅库位/托盘）
   货位快照：22732/42336 占用（53.7%），48 排
   ```
2. **详情坐标 JSON 键名大小写**：真实 `LocViewDetailVo` 没有 `@JsonProperty`，Lombok `getXPos()/getYPos()` 经 Jackson 默认命名输出为 **小写 `xpos/ypos`**（`rowNo` 仍是驼峰）。修复前归一化读 `raw.xPos` 得到 `xPos:0 / yPos:0`（面板坐标显示为 0）。`normalizeLocationDetail` 现同时兼容 `raw.xPos ?? raw.xpos`、`raw.yPos ?? raw.ypos`（单测已补小写样例）。

真实 WCS 端到端核对（8787 上 twin → 8080 真 WCS → hengan_cq）：

```
bootstrap inventory: {"racks":48,"pallets":22732,"pct":53.7,"stale":false,"total":42336}
site metrics: pallets 22732 pct 53.7
detail by coord gang=1&rowNo=1&xPos=1&yPos=1&depth=1 → R0110010101 可用 可入可出 occupied=true pallets=1 qty=80 ADA01030 xPos=1 yPos=1 rowNo=1
by locId 1023604 → R0110010101 xPos 1 yPos 1
by slot R-R01-1 bay0 level8 → R0110010902 coord gang1 rowNo1 xPos1 yPos9 depth2 occupied=true pallets=1
conveyor → 1924 条
pallet info 2112181041153585152 → palletCode 6115009082, currentLocation P01005, desLocation P00181
pallet location → leNumber P01005, desLocation P00181, currentRelatedTask Lothar任务, relatedTaskStatus RECEIVED
missing loc 999999999 → 404 库位不存在
浏览器：在库托盘 22,732 / 使用率 53.7% / rack-load-box 22,732 实例；点击货箱 → 右栏「库位详情」R0110010902，坐标 gang1 rowNo1 xPos1 yPos9 depth2，物料 ADA00839 qty25
```

真实 WCS 的 `getLocViewDetailByLocId` 响应里 `qty` 是**字符串** `"80.0000"`（BigDecimal 序列化），适配器 `Number(mr.qty)` 已正确处理为 `80`。`storageTime` 为 `null`（视图原值）。

### 5.3 未完成 / 需现场确认

- **真实 WCS 已联调通过（本机 8080）**：`mvn install` + `spring-boot:run` 启动；若现场地址/端口不同改 `visu.yaml baseUrl` 或 `VISU_BASE_URL`。注意全量 `getLocView` 约 37–39s，`inventoryRefreshMs` 建议保持 ≥300000（5 分钟），首次加载需等待 ~40s（此时 `inventory.stale=true`，前端回退演示占用，加载完成后 WS 推送 `inventory` 自动切到真实位图）。
- 现场 WCS 若走网关/鉴权，需在 `visu.yaml` 填 `authorization` 或反代。
- 旧 scada3d 的「输送线托盘 30s 轮询动画」未在本项目启用（接口已就绪）；当前三维场景不展示输送线托盘。
- 库位详情的 `storageTime` 现场为 NULL（视图原值），如需入库时间请用 `receiveTime` 或改 WCS 视图。
- 货位状态 `LOCKED` 的库位在三维场景中仍按「有托盘/无托盘」显示，未单独着色（数据已在详情面板展示）。
- 本次未改 WCS 代码，也未修改其 git 工作区。

## 6. 复现步骤

```powershell
# 1) 测试（编译后用 node 运行；本机 tsx/esbuild spawn 受限）
npx tsc -p server/tsconfig.json --noEmit false --outDir .tmp/tbuild
node .tmp/tbuild/server/tests/visu-source.test.js

# 2) 构建（需要允许 esbuild 子进程）
npm run build

# 3) 现场接入：确认 WCS 8080 已起，然后重启 twin
#    config/visu.yaml baseUrl 默认 http://127.0.0.1:8080
npm start
curl http://127.0.0.1:8787/api/visu/status
curl http://127.0.0.1:8787/api/locations/slot?rackId=R-R01-1&bay=0&level=0

# 4) 本地回放验证（可选）
node _diag/db/wcs_real/mock-wcs.mjs 18080
$env:PORT=8799; $env:VISU_BASE_URL='http://127.0.0.1:18080'; node server/dist/index.js
```
