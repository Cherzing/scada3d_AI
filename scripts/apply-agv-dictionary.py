#!/usr/bin/env python3
"""
把《alarm5.9（含告警建议）.xlsx》写入 config/devices.yaml 的 alarmProfiles.agv：
- code 使用 Excel key（A0124 / G1000 ...）
- label 使用 description
- severity：lev 3→critical、lev 2→warning、lev 1→impact=1?warning:info
- advice：优先使用 suggestion；缺失时按 category/label 给通用建议
- 额外追加边缘网关自有的 LINK-001（Excel 没有，但链路丢失需要保留）
同时把 site.yaml 的 agv-estop 剧本切到真实码 G1000。
只替换 alarmProfiles.agv 段，不改其它 profile。
"""
from pathlib import Path
import re
import sys
import openpyxl

ROOT = Path(__file__).resolve().parent.parent
XLSX = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(r"D:\Work\Program\01_git_project\tutorial\AGV\alarm5.9（含告警建议）.xlsx")
DEVICES = ROOT / "config" / "devices.yaml"
SITE = ROOT / "config" / "site.yaml"


def clean(v):
    if v is None:
        return ""
    return re.sub(r"\s+", " ", str(v)).strip()


def q(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def severity(lev, impact):
    if lev >= 3:
        return "critical"
    if lev == 2:
        return "warning"
    return "warning" if impact == 1 else "info"


def generic_advice(label: str, category: str, reason: str) -> str:
    if reason:
        return reason
    s = label
    cat = category or ""
    if any(w in s for w in ("失联", "离线", "通信", "网络", "连接")):
        return "检查网络/无线信号、交换机与供电；重启对应模块，确认连接恢复后复位；反复出现请联系技术支持。"
    if any(w in s for w in ("急停", "碰撞", "障碍", "安全PLC", "限位")):
        return "确认现场人员与障碍物安全，检查安全回路/急停按钮/碰撞条，复位后低速试运行。"
    if any(w in s for w in ("电量", "电池", "充电")):
        return "检查电量/充电桩状态与充电接触器，安排充电后复位；电池异常请联系维保。"
    if any(w in s for w in ("电机", "编码器", "IMU", "雷达", "相机", "传感器")):
        return "检查对应部件供电、线缆与安装，清洁/重新标定后重启；如仍异常请更换备件。"
    if any(w in s for w in ("任务", "路径", "定位", "地图", "地码", "二维码", "库位", "托盘", "叉臂")):
        return "核对任务/库位/托盘与定位状态，排除卡阻后重新下发任务或复位；必要时人工介入。"
    if any(w in s for w in ("软件", "服务", "接口", "模块", "程序", "日志")):
        return "查看机器人日志与后台服务状态，重启相应服务/模块；反复出现请导出日志联系技术支持。"
    if cat == "软件":
        return "查看机器人日志与后台服务状态，重启相应服务/模块；反复出现请导出日志联系技术支持。"
    if cat == "网络":
        return "检查网络/无线信号、交换机与供电；确认连接恢复后复位。"
    return "按现场 SOP 检查相关部件与任务状态，确认安全后复位；反复出现请联系设备厂家。"


def main():
    wb = openpyxl.load_workbook(XLSX, data_only=True)
    ws = wb["alarm5.7"]
    rows = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        key = clean(r[0])
        if not key:
            continue
        desc = clean(r[1])
        try:
            lev = int(r[2]) if r[2] is not None else 1
        except Exception:
            lev = 1
        try:
            impact = int(r[3]) if r[3] is not None else 0
        except Exception:
            impact = 0
        category = clean(r[4])
        reason = clean(r[5])
        suggestion = clean(r[6])
        sev = severity(lev, impact)
        adv = suggestion or generic_advice(desc, category, reason)
        rows.append((key, desc, sev, adv, lev, impact, category))
    print(f"AGV 告警 {len(rows)} 条")

    lines = []
    lines.append("  # 来源：tutorial/AGV/alarm5.9（含告警建议）.xlsx → alarm5.7 工作表")
    lines.append("  # severity 映射：lev 3→critical；lev 2→warning；lev 1→(impact=1 ? warning : info)")
    lines.append("  agv:")
    for key, desc, sev, adv, lev, impact, category in rows:
        lines.append(f"    - code: {q(key)}")
        lines.append(f"      label: {q(desc)}")
        lines.append(f"      severity: {sev}")
        # 兼容旧数字码：旧系统/适配器可能仍上报 129=急停
        if key == "G1000":
            lines.append("      s7Value: 129")
        lines.append(f"      advice: {q(adv)}")
    lines.append("    # 本项目边缘网关的系统级告警（Excel 厂家表没有，但链路语义必须保留）")
    lines.append("    - code: 'LINK-001'")
    lines.append("      label: '边缘采集心跳丢失'")
    lines.append("      severity: warning")
    lines.append("      advice: '检查 AGV 无线漫游与边缘网关链路；恢复后事件自动补传，必要时人工确认。'")

    text = DEVICES.read_text(encoding="utf-8")
    ls = text.splitlines()
    try:
        start = next(i for i, l in enumerate(ls) if l == "  agv:")
        end = next(i for i, l in enumerate(ls[start + 1:], start + 1) if re.match(r"^  [A-Za-z_]+:$", l))
    except StopIteration:
        raise SystemExit("devices.yaml 中找不到 alarmProfiles.agv 段")
    ls[start:end] = lines
    DEVICES.write_text("\n".join(ls) + "\n", encoding="utf-8", newline="\n")

    # 演示剧本：AGV 急停 → G1000
    st = SITE.read_text(encoding="utf-8")
    st = st.replace("code: '129'", "code: 'G1000'")
    SITE.write_text(st, encoding="utf-8", newline="\n")
    print(f"已写入 {DEVICES}；同步 AGV 演示剧本 {SITE}")


if __name__ == "__main__":
    main()
