#!/usr/bin/env python3
"""
把《重庆恒安堆垛机故障代码及文本映射表.xlsx》写入 config/devices.yaml：
- 单工位故障码 1..128 → alarmProfiles.stacker
- 双工位故障码 1001..1128 → alarmProfiles.stacker_dual
- UL05–UL08（双立柱）使用 stacker_dual，其余堆垛机使用 stacker
- 同步 site.yaml 的演示剧本到真实故障码（短叉出叉超时）
可重复执行：只替换 alarmProfiles.stacker / stacker_dual 段与设备 profile 字段，不改其它告警字典。
"""
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
XLSX = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(r"D:\Work\Program\01_git_project\tutorial\堆垛机\重庆恒安堆垛机故障代码及文本映射表.xlsx")
DEVICES = ROOT / "config" / "devices.yaml"
SITE = ROOT / "config" / "site.yaml"

SPARE_WORDS = ("spare", "static")


def norm_code(v):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def classify(label: str) -> str:
    s = label.lower()
    if any(w in s for w in SPARE_WORDS):
        return "info"
    critical_words = (
        "急停", "安全销", "安全钳", "安全继电器", "限位", "过速", "超速", "超限",
        "溜车", "松绳", "钢丝绳", "张力传感器", "变频器", "抱闸", "制动",
        "通讯失败", "网络中断", "网络异常", "IO设备掉站", "主接触器", "读码失败",
        "突出", "超高", "障碍物", "超速保护", "超时", "定位偏差", "目标超限",
        "编码器", "激光测距", "滞后误差", "检测元件安装错误",
    )
    warning_words = (
        "超温警告", "偏差", "相位", "校验不一致", "不在中央", "空货异常", "有货",
        "强制模式", "载荷光电", "不具备执行条件", "指令错误", "学习值",
        "滞后", "检测", "读码", "存放", "取货", "放货",
    )
    if any(w in s for w in critical_words):
        return "critical"
    if any(w.lower() in s for w in warning_words):
        return "warning"
    return "warning"


def advice(label: str) -> str:
    s = label
    if any(w in s for w in ("spare", "Static")):
        return "厂家预留/未定义告警位；若持续出现，请联系设备厂家核对 PLC 定义。"
    if "急停" in s:
        return "检查控制柜/按钮盒急停回路与安全继电器，确认现场无人员后复位。"
    if "安全销" in s:
        return "检查安全销是否拔出及网络连接，确认人员撤离、安全销复位后重启。"
    if "安全钳" in s:
        return "检查安全钳、限位与钢丝绳状态，禁止短接；联系维保确认后复位。"
    if any(w in s for w in ("上限位", "下限位", "前限位", "后限位", "软限位")):
        return "检查限位开关/软限位参数与机械位置，手动退出限位区后复位。"
    if any(w in s for w in ("过速", "超速", "溜车")):
        return "检查编码器、变频器参数与抱闸，排除机械卡阻/溜车后复位。"
    if "钢丝绳" in s or "松绳" in s or "张力" in s:
        return "检查钢丝绳松紧、张力传感器与绳槽，禁止带病运行，联系维保处理。"
    if "变频器" in s:
        return "查看变频器故障码，检查电机、抱闸、负载与供电后复位。"
    if "抱闸" in s:
        return "检查抱闸电源、反馈与机械释放间隙，复位后低速测试。"
    if "制动电阻" in s:
        return "检查制动电阻通风/温度与制动频率，降温后复位。"
    if any(w in s for w in ("激光测距", "编码器")):
        return "检查测距/编码器供电、通信线缆与安装位置，清洁后重新标定。"
    if "IO" in s or "io" in s:
        return "检查 IO 分站供电与总线连接，确认掉站恢复后复位。"
    if any(w in s for w in ("通讯", "网络")):
        return "检查交换机/网线/无线漫游与通信负载，确认连接恢复后复位。"
    if "定位" in s and ("超时" in s or "偏差" in s):
        return "检查激光测距、定位标记与行走机构，重新定位并核对偏差。"
    if "货叉" in s or "叉" in s:
        return "检查货叉限位、编码器、变频器与目标位置，排除卡阻后低速试运行。"
    if "取货" in s or "放货" in s:
        return "核对目标货位/托盘状态，检查货叉与光电，排除卡阻后复位。"
    if "托盘码" in s or "读码" in s:
        return "清洁读码器/检查标签，人工核对托盘码与 WCS 数据后处理。"
    if "突出" in s or "超高" in s:
        return "整理货物/托盘，确认尺寸与重心不超限后复位。"
    if "障碍物" in s:
        return "清理巷道内人员/障碍物，确认安全后复位。"
    if "载荷" in s:
        return "核对载荷光电与实物重量，检查光电遮挡后复位。"
    if "强制模式" in s:
        return "确认强制模式原因并关闭强制，恢复自动后复位。"
    if "学习值" in s:
        return "核对列/层学习值与实际位置，重新标定后复位。"
    if "指令" in s or "执行条件" in s:
        return "核对 WCS 在线/离线指令与设备当前状态，重新下发有效指令。"
    if "有货" in s or "空货" in s:
        return "核对货位库存与实物，人工盘点/纠错后再恢复作业。"
    return "按现场 SOP 检查该故障相关检测元件/执行机构，确认安全后复位；反复出现请联系设备厂家。"


def read_entries(ws, col_code, col_label):
    out = []
    for row in ws.iter_rows(min_row=3, values_only=True):
        code = norm_code(row[col_code])
        label = row[col_label]
        if not code or label is None:
            continue
        out.append((code, str(label).strip()))
    return out


def block(name: str, comment: str, entries, indent="  "):
    lines = [f"{indent}{name}:"]
    if comment:
        lines.insert(0, f"{indent}{comment}")
    for code, label in entries:
        sev = classify(label)
        adv = advice(label)
        lines.append(f"{indent}  - code: '{code}'")
        lines.append(f"{indent}    label: '{label.replace(chr(39), chr(39)*2)}'")
        lines.append(f"{indent}    severity: {sev}")
        lines.append(f"{indent}    advice: '{adv.replace(chr(39), chr(39)*2)}'")
    return lines


def main():
    wb = openpyxl.load_workbook(XLSX, data_only=True)
    ws = wb["Sheet1"]
    single = read_entries(ws, 0, 1)
    dual = read_entries(ws, 3, 4)
    print(f"单工位 {len(single)} 条，双工位 {len(dual)} 条")

    text = DEVICES.read_text(encoding="utf-8")
    lines = text.splitlines()
    try:
        start = next(i for i, l in enumerate(lines) if l == "  stacker:")
        end = next(i for i, l in enumerate(lines[start + 1:], start + 1) if re.match(r"^  [A-Za-z_]+:$", l))
    except StopIteration:
        raise SystemExit("devices.yaml 中找不到 alarmProfiles.stacker 段")

    new_block = []
    new_block.append("  # 来源：重庆恒安堆垛机故障代码及文本映射表.xlsx（单工位 1–128）")
    new_block += block("stacker", None, single)
    new_block.append("  # 双工位故障码 1001–1128（双立柱堆垛机 UL05–UL08；前/后工位独立）")
    new_block += block("stacker_dual", None, dual)
    lines[start:end] = new_block
    text = "\n".join(lines) + "\n"

    # 切换 UL05–UL08 的 profile（只改 devices 段内对应块）
    result = []
    in_devices = False
    current_id = None
    dual_ids = {"UL05", "UL06", "UL07", "UL08"}
    for line in text.splitlines():
        if line.startswith("devices:"):
            in_devices = True
        m = re.match(r"^  - id: (\S+)$", line)
        if in_devices and m:
            current_id = m.group(1)
        if in_devices and current_id in dual_ids and line == "    profile: stacker":
            line = "    profile: stacker_dual"
        result.append(line)
    DEVICES.write_text("\n".join(result) + "\n", encoding="utf-8")

    # 演示剧本改为真实故障码（单工位 20 = 短叉出叉超时）
    st = SITE.read_text(encoding="utf-8")
    st = st.replace("label: 堆垛机货叉超时", "label: 堆垛机短叉出叉超时")
    st = st.replace("code: SRM-122", "code: '20'")
    st = st.replace("code: SRM-118", "code: '37'")
    SITE.write_text(st, encoding="utf-8")
    print(f"已写入 {DEVICES}；同步演示剧本 {SITE}")


if __name__ == "__main__":
    main()
