# AGV 告警字典（来自现场 Excel）

## 1. 来源

- 原始表：`D:\Work\Program\01_git_project\tutorial\AGV\alarm5.9（含告警建议）.xlsx`
- 工作表：`alarm5.7`，列：`key / description / lev / impact / category / reason / suggestion`
- 数据：**312 条** AGV/充电桩等告警（key 唯一），加 1 条本项目边缘网关的 `LINK-001`，共 **313 条**
- 落地：`config/devices.yaml → alarmProfiles.agv`
- 生成脚本：`scripts/apply-agv-dictionary.py`（只替换 `alarmProfiles.agv` 段，不影响其它字典）

## 2. 字段映射

| 原始列 | 配置字段 | 说明 |
| --- | --- | --- |
| `key` | `code` | 原样保留（`A0124`、`G1000`、`S0172` 等） |
| `description` | `label` | 原样保留 |
| `suggestion` | `advice` | 优先使用现场建议；缺失时按 `category/label` 生成通用处置建议 |
| `lev` / `impact` | `severity` | `lev=3 → critical`；`lev=2 → warning`；`lev=1` 且 `impact=1 → warning`；否则 `info` |
| `category` / `reason` | 未单独落地 | 表中为「硬件/软件/网络/其他」与故障原因；如需在 UI 展示，可再扩展 |

> 说明：Excel 的 `lev` 与 `impact` 不是本系统三档 severity；这里按 **lev 数值越大越严重** 映射，并保留 `impact=1` 对 lev=1 的升级。**这个映射需要现场设备工程师复核**（尤其 `C0001 与服务器失联` lev=1/impact=0 被映射为 info，而 `C0011` impact=1 映射为 warning）。
>
> Excel 没有 `LINK-001`，但边缘网关把「AGV 无线/网关心跳丢失」作为系统级告警，因此额外保留一条 `LINK-001 边缘采集心跳丢失 / warning`。

## 3. 分级统计

| 条数 | critical | warning | info |
| --- | --- | --- | --- |
| 313（含 LINK-001） | 150 | 136 | 27 |

- `critical` 主要是碰撞、急停、安全 PLC、电机/编码器/IMU/激光雷达/相机、叉臂机构、任务执行失败等。
- `warning` 主要是 `lev=2` 的一般故障、电量/充电提示、任务参数异常、托盘识别失败等。
- `info` 主要是 `lev=1 impact=0` 的提示类（照明亮度、显示屏离线、声音模块离线、等待同步等）。

## 4. 示例

```yaml
alarmProfiles:
  agv:
    - code: 'G1000'
      label: '急停触发'
      severity: critical
      advice: '1、请检查机器人的所有急停按钮是否被按下…；2、如果有急停按钮被按下…；3、请按一下复位按钮…'
    - code: 'A0401'
      label: '左叉臂碰撞告警'
      severity: critical
      advice: '1、将叉臂碰撞到的物体挪开后，请拍下急停按钮后松开急停按钮，并按复位按钮，消除告警；'
    - code: 'A0701'
      label: '叉臂移动遇障'
      severity: warning
      advice: '按现场 SOP 检查相关部件与任务状态…'
    - code: 'LINK-001'
      label: '边缘采集心跳丢失'
      severity: warning
      advice: '检查 AGV 无线漫游与边缘网关链路；恢复后事件自动补传，必要时人工确认。'
```

## 5. 演示与预留

- `config/site.yaml → agv-estop` 已改为 **12112 / G1000（急停触发）**；`scripts/final-renders.mjs`、E2E、smoke、WCS bridge 示例已同步。
- 旧数字码 `129–132` 不再作为 `code`；为兼容旧采集，`G1000`（急停触发）上加了 `s7Value: 129`（gateway 会把原始数字 `129` 映射成 `G1000`）。其它旧码 130–132 如需兼容，在对应条目添加 `s7Value`，或
  - 在 WCS bridge 的 `mapping.code` / 数据源适配器里做映射；
  - 不要同时保留两套 `code`，否则同一故障会出现两个实例。
- `LINK-001` 是系统级合成码，不属于 AGV 厂家表；WCS/AGV 适配器不应重复上报。

## 6. 复核/更新

```powershell
python scripts/apply-agv-dictionary.py "D:\Work\Program\01_git_project\tutorial\AGV\alarm5.9（含告警建议）.xlsx"
npm run gateway -- --dry-run
curl -X POST http://127.0.0.1:8787/api/admin/reload -H "Content-Type: application/json" -d "{}"
```

## 7. 需要现场确认

- `lev/impact → severity` 的映射（见 §2）是否符合甲方风险分级；当前 `info/warning/critical` 是工程初稿。
- `suggestion` 已按原文保留，部分条目很长；UI 会做省略，完整内容可在设备面板/配置文件中查看。
- Excel 未给出的旧数字码（129–132）与 Lothar 实际报文的对应关系；首联调请抓一条真实报文。
- 充电桩/手操器/相机等 312 条里包含大量工况提示；是否全部进入「实时告警」还是只保留故障级，需要按现场运维习惯裁剪（可把非关键条目改为 `info` 或在 WCS 端过滤）。
- 313 条字典的文件体积与配置热重载时间已通过验证；如果现场还要再扩大，建议按 profile 拆分。
