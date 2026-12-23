# 堆垛机告警字典（来自现场 Excel）

## 1. 来源

- 原始表：`D:\Work\Program\01_git_project\tutorial\堆垛机\重庆恒安堆垛机故障代码及文本映射表.xlsx`
- 工作表：`Sheet1`，列结构为「单工位：故障代码 / 故障内容」+「双工位：故障代码 / 故障内容」
- 本仓库落地：
  - `config/devices.yaml → alarmProfiles.stacker`：单工位 **1–128**，共 128 条
  - `config/devices.yaml → alarmProfiles.stacker_dual`：双工位 **1001–1128**，共 128 条
- 生成脚本：`scripts/apply-stacker-dictionary.py`（可重复执行，仅替换这两段与 UL05–08 的 profile）

## 2. 设备映射

| 设备 | 立柱形式 | 使用 profile | 码段 |
| --- | --- | --- | --- |
| UL01–UL04 | 单立柱 | `stacker` | 1–128 |
| UL05–UL08 | 双立柱 | `stacker_dual` | 1001–1128 |
| UL09–UL12 | 单立柱 | `stacker` | 1–128 |

> 双工位表含「前工位 / 后工位」独立码（例如 1020 短叉出叉超时_前工位、1072 长叉抱闸响应超时_后工位），因此 UL05–08 不能用单工位表。

## 3. 字典统计

| profile | 总数 | critical | warning | info（Spare/Static 预留） |
| --- | --- | --- | --- | --- |
| `stacker` | 128 | 69 | 31 | 28 |
| `stacker_dual` | 128 | 67 | 36 | 25 |

- `code` 统一为**字符串**（避免 YAML 把 001 解析成 1），与 PLC 原始告警字直接按字符串匹配；如现场 PLC 需要「原始数值 → 字符串码」的二次映射，可在条目上增加 `s7Value`（例如 `code: '20'`、`s7Value: 20`）。
- `severity` 是根据故障语义做的初版分级（急停/限位/超速/通讯/安全钳/钢丝绳/变频器/抱闸/目标超限/突出/超高/障碍物等为 critical；偏差/读码/空货/有货等为 warning；spare/Static 为 info）。**请现场电气/设备工程师按实际风险等级复核**，特别是「上限位/下限位/前限位/后限位」这类是否要降为 warning。
- `advice` 是处置建议初稿，按故障类别生成；请按甲方 SOP/维保手册改写。
- 演示剧本 `site.yaml → crane-fork` 已改为 `UL03 / code 20（短叉出叉超时）`，与真实字典一致；`scripts/smoke.ts`、E2E、渲染脚本也同步使用该码。

## 4. 示例

```yaml
alarmProfiles:
  stacker:
    - code: '20'
      label: '短叉出叉超时'
      severity: critical
      advice: '检查货叉限位、编码器、变频器与目标位置，排除卡阻后低速试运行。'
    - code: '1'
      label: '控制柜急停'
      severity: critical
      advice: '检查控制柜/按钮盒急停回路与安全继电器，确认现场无人员后复位。'
  stacker_dual:
    - code: '1020'
      label: '短叉出叉超时_前工位'
      severity: critical
      advice: '检查货叉限位、编码器、变频器与目标位置，排除卡阻后低速试运行。'
```

## 5. 如何复核/更新

```powershell
# 1) 修改 Excel 后重新生成两段 profile（保留其它告警字典）
python scripts/apply-stacker-dictionary.py "D:\Work\Program\01_git_project\tutorial\堆垛机\重庆恒安堆垛机故障代码及文本映射表.xlsx"

# 2) 校验配置
npm run gateway -- --dry-run

# 3) 热重载
curl -X POST http://127.0.0.1:8787/api/admin/reload -H "Content-Type: application/json" -d "{}"
```

或直接编辑 `config/devices.yaml` 后执行 `POST /api/admin/reload`；重复 code 会被配置校验拒绝。

## 6. 需要现场确认

- Excel 只给出「码 + 文本」，**没有 severity/处置建议**；当前分级与建议是工程初稿，不是厂家标准。
- 表中 `spare*`/`Static_*` 是否为厂家保留位、是否会实际上报，需要现场 PLC 程序确认；当前统一按 `info` 预留，避免误报为紧急故障。
- 若现场 PLC 的「告警字」不是单码而是位图/多码组合，需要按 PLC 程序约定拆分码值；本字典只处理单码字符串。
- 单/双工位的归属（UL05–08 用双工位表）是按「双立柱 + 双工位」推断；如现场双立柱仍为单工位，请把 UL05–08 的 `profile` 改回 `stacker`。
