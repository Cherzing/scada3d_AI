#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从现场点位表生成 config/io.yaml（整块采集配置）。

数据来源（2026-12-26 用户确认）：
  - 输送机：tutorial/输送机/PL32.xlsx、tmp_agent/PL33.xlsx、tmp_agent/PL34.xlsx
            （注意：tutorial/输送机/PL33.xlsx、PL34.xlsx 是旧版，不要用）
  - 堆垛机：tutorial/堆垛机/UL01.xlsx（仅用于字段/偏移校验；实际布局以 TIA 截图《堆垛机信息.png》为准）
  - IP：t_bas_equipment.host_name（scada3d_new/.tmp/sql_extract/t_bas_equipment.sql）：
        UL01–UL12 = 172.16.15.11 / .21 / ... / .121
        CP32/33/34 = 172.16.13.51 / .101 / .151
  - DB 号：堆垛机 DB1000；输送机 DB7000（用户 2026-12-26 确认）。

用法：
  python scripts/gen-io-config.py            # 生成 config/io.yaml（若 generated:false 则拒绝覆盖）
  python scripts/gen-io-config.py --check    # 只做布局校验，不写文件

说明：现场手改 IP 后请把 io.yaml 里的 generated 改成 false，脚本将拒绝覆盖。
"""
import argparse
import re
import sys
from pathlib import Path

import openpyxl

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
WORKSPACE = ROOT.parent
OUT = ROOT / "config" / "io.yaml"

# 堆垛机 IP：t_bas_equipment.host_name
STACKER_HOSTS = {
    "UL01": "172.16.15.11",
    "UL02": "172.16.15.21",
    "UL03": "172.16.15.31",
    "UL04": "172.16.15.41",
    "UL05": "172.16.15.51",
    "UL06": "172.16.15.61",
    "UL07": "172.16.15.71",
    "UL08": "172.16.15.81",
    "UL09": "172.16.15.91",
    "UL10": "172.16.15.101",
    "UL11": "172.16.15.111",
    "UL12": "172.16.15.121",
}
# 输送机：用户给定 / t_bas_equipment 一致（PL32=CP32, PL33=CP33, PL34=CP34）
CONVEYOR_PLCS = [
    {
        "id": "PLC-CP32",
        "host": "172.16.13.51",
        "cpu": "CPU 1513-1 PN",
        "xlsx": WORKSPACE / "tutorial" / "输送机" / "PL32.xlsx",
    },
    {
        "id": "PLC-CP33",
        "host": "172.16.13.101",
        "cpu": "CPU 1510SP-1 PN",
        "xlsx": WORKSPACE / "tmp_agent" / "PL33.xlsx",
    },
    {
        "id": "PLC-CP34",
        "host": "172.16.13.151",
        "cpu": "CPU 1510SP-1 PN",
        "xlsx": WORKSPACE / "tmp_agent" / "PL34.xlsx",
    },
]

CONVEYOR_BLOCK_BYTES = 64
STACKER_BLOCK_BYTES = 238

# 期望的输送机字段顺序（以《输送机字段参考.png》为准）
CONVEYOR_FIELD_ORDER = [
    "plcName", "deviceName", "deviceMode", "deviceStatus", "motorDriver",
    "commStatus", "Location", "containerNo", "isAbnormal", "abnormalTime",
    "abnormalCode", "abnormalDesc",
]
# 每字段在 64 字节块内的固定偏移
CONVEYOR_FIELD_OFFSETS = {
    "plcName": 0, "deviceName": 6, "deviceMode": 14, "deviceStatus": 16,
    "motorDriver": 18, "commStatus": 20, "Location": 22, "containerNo": 24,
    "isAbnormal": 36, "abnormalTime": 38, "abnormalCode": 60, "abnormalDesc": 62,
}


def parse_conveyor_xlsx(path: Path):
    """返回 [(device_id, offset)]，并校验每台 12 个字段/偏移与期望一致。"""
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(min_row=2, values_only=True))
    devices = {}
    for row in rows:
        tag = str(row[0] or "")
        m = re.match(r"^CONV_([A-Z0-9]+)_(.+)$", tag)
        if not m:
            continue
        dev, field = m.group(1), m.group(2)
        addr = str(row[4] or "")
        am = re.match(r"^DB(\d+)\.(\d+)$", addr)
        if not am:
            raise SystemExit(f"{path.name}: 地址格式异常 {tag} -> {addr}")
        db, offset = int(am.group(1)), int(am.group(2))
        if db != 7000:
            raise SystemExit(f"{path.name}: {tag} 的 DB 不是 7000（{db}）")
        devices.setdefault(dev, {"offset": offset, "fields": {}})["fields"][field] = offset
    out = []
    for i, (dev, info) in enumerate(devices.items()):
        expected = i * CONVEYOR_BLOCK_BYTES
        if info["offset"] != expected:
            raise SystemExit(f"{path.name}: {dev} 起始偏移 {info['offset']} != {expected}（设备需按顺序连续）")
        for f, off in CONVEYOR_FIELD_OFFSETS.items():
            actual = info["fields"].get(f)
            if actual != info["offset"] + off:
                raise SystemExit(f"{path.name}: {dev}.{f} 偏移 {actual} != {info['offset'] + off}")
        out.append((dev, info["offset"]))
    return out


def parse_stacker_xlsx(path: Path):
    """UL01.xlsx 仅做偏移核对：返回 {field: offset}；exceptionTime 缺失是已知的（TIA 截图有 DTL）。"""
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb.active
    fields = {}
    for row in ws.iter_rows(min_row=2, values_only=True):
        tag = str(row[0] or "")
        m = re.match(r"^SRM_UL\d+_(.+)$", tag)
        if not m:
            continue
        addr = str(row[4] or "")
        am = re.match(r"^DB(\d+)\.(\d+)(?:\.(\d+))?$", addr)
        if not am:
            continue
        if int(am.group(1)) != 1000:
            raise SystemExit(f"{path.name}: {tag} 的 DB 不是 1000")
        fields[m.group(1)] = int(am.group(2))
    return fields


def yaml_str(s):
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def build_yaml():
    lines = []
    lines.append("# =============================================================================")
    lines.append("#  恒安重庆三期 · S7 整块采集配置（config/io.yaml）")
    lines.append("# -----------------------------------------------------------------------------")
    lines.append("#  由 scripts/gen-io-config.py 生成；现场改了 host 之后请把 generated 改成 false，")
    lines.append("#  防止再次运行生成脚本覆盖手改。")
    lines.append("#")
    lines.append("#  规模：15 台 PLC / 48 台设备 = 12 台堆垛机（UL01–UL12，各一台独立 PLC）")
    lines.append("#        + 36 台输送机（CP32:13 / CP33:11 / CP34:12，3 台 PLC，全部 3F）")
    lines.append("#  DB：堆垛机 DB1000（238 B/台）；输送机 DB7000（64 B/台，offset = 64 × 序号）")
    lines.append("#  IP：来自 t_bas_equipment.host_name（UL → 172.16.15.x；CP32/33/34 → 172.16.13.51/.101/.151）")
    lines.append("#  端口：S7comm TCP 102（t_bas_equipment.port=2000 是 WCS 自己的端口，不是 S7 端口）")
    lines.append("#  rack/slot：S7-1200/1500 默认 0 / 1，按 TIA 实际组态确认")
    lines.append("#")
    lines.append("#  ⚠ 明确未知（代码只透传原值，不猜语义）：")
    lines.append("#    - 输送机 deviceMode / deviceStatus / motorDriver 的数值字典；")
    lines.append("#    - 输送机 abnormalCode 故障码表（告警侧用 CONV-<raw> 兜底码）；")
    lines.append("#    - 输送机 abnormalDesc 的 int 语义（1/2 各代表一种含义，表未提供）；")
    lines.append("#    - P/R 设备 → 3D CV3F 段的逐段映射（用户确认按“整线报红”处理：任一 P/R 异常 → 整条 CP32/33/34 红）。")
    lines.append("#")
    lines.append("#  ⚠ TIA 侧必须：① 允许来自远程对象的 PUT/GET 通信访问；② DB1000/DB7000 关闭“优化的块访问”；")
    lines.append("#     ③ 允许新增并行 S7 连接（旧 BatchCoreTest 可继续跑）。详见 docs/GATEWAY_S7.md 第 7 节。")
    lines.append("# =============================================================================")
    lines.append("version: 1")
    lines.append("generated: true")
    lines.append("generatedBy: scripts/gen-io-config.py")
    lines.append("defaults:")
    lines.append("  pollMs: 200")
    lines.append("  timeoutMs: 3000")
    lines.append("  debouncePolls: 2")
    lines.append("  failThreshold: 3")
    lines.append("  backoffBaseMs: 500")
    lines.append("  backoffMaxMs: 30000")
    lines.append("  statePushMs: 500")
    lines.append("plcs:")

    # ---- 堆垛机 ----
    for n in range(1, 13):
        ul = f"UL{n:02d}"
        lines.append(f"  # ------------------------------ 堆垛机 {ul}（独立 PLC，DB1000，238 B） ------------------------------")
        lines.append(f"  - id: PLC-{ul}")
        lines.append(f"    host: {STACKER_HOSTS[ul]}")
        lines.append("    rack: 0")
        lines.append("    slot: 1")
        lines.append("    cpu: CPU 1214C DC/DC/DC")
        lines.append("    kind: stacker")
        lines.append("    db: 1000")
        lines.append(f"    blockBytes: {STACKER_BLOCK_BYTES}")
        lines.append("    pollMs: 200")
        lines.append("    timeoutMs: 3000")
        lines.append("    devices:")
        lines.append(f"      - {{ id: {ul}, offset: 0 }}")

    # ---- 输送机 ----
    conv_summary = []
    for plc in CONVEYOR_PLCS:
        devs = parse_conveyor_xlsx(plc["xlsx"])
        block = len(devs) * CONVEYOR_BLOCK_BYTES
        conv_summary.append((plc["id"], plc["host"], len(devs), block))
        lines.append("")
        lines.append(f"  # ------------------------------ 输送机 {plc['id'].replace('PLC-', '')}（{plc['cpu']}，DB7000，{len(devs)} 台 × 64 B = {block} B） ------------------------------")
        lines.append(f"  - id: {plc['id']}")
        lines.append(f"    host: {plc['host']}")
        lines.append("    rack: 0")
        lines.append("    slot: 1")
        lines.append(f"    cpu: {plc['cpu']}")
        lines.append("    kind: conveyor")
        lines.append("    db: 7000")
        lines.append(f"    blockBytes: {block}")
        lines.append("    pollMs: 200")
        lines.append("    timeoutMs: 3000")
        lines.append("    floor: 3F")
        lines.append("    devices:")
        for dev, off in devs:
            lines.append(f"      - {{ id: {dev}, offset: {off} }}")

    return "\n".join(lines) + "\n", conv_summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只校验，不写文件")
    args = ap.parse_args()

    # 堆垛机布局校验（UL01.xlsx 与 TIA 截图字段偏移一致；exceptionTime 在 xlsx 缺行是已知的）
    sf = parse_stacker_xlsx(WORKSPACE / "tutorial" / "堆垛机" / "UL01.xlsx")
    expected = {"deviceName": 0, "deviceMode": 6, "deviceStatus": 10, "xPos": 14, "yPos": 18,
                "commStatus": 38, "exceptionCode": 180, "exceptionDesc": 184,
                "forkLongStatus_Front": 228, "platformHasGoods_Back": 236}
    for k, off in expected.items():
        if sf.get(k) != off:
            raise SystemExit(f"UL01.xlsx 字段 {k} 偏移 {sf.get(k)} != {off}")

    text, conv = build_yaml()
    # 输送机字段布局核对
    for plc in CONVEYOR_PLCS:
        devs = parse_conveyor_xlsx(plc["xlsx"])
        assert len(devs) > 0

    if args.check:
        print("布局校验通过：输送机 36 台 / 堆垛机 12 台")
        for pid, host, n, block in conv:
            print(f"  {pid}: {host}  {n} 台  block={block} B")
        return

    if OUT.exists():
        old = OUT.read_text(encoding="utf-8")
        if re.search(r"^generated:\s*false\s*$", old, re.M):
            print(f"拒绝覆盖：{OUT} 已标记 generated: false（现场手改过）。如确认要重新生成，请先删除该文件。")
            sys.exit(1)
    OUT.write_text(text, encoding="utf-8")
    print(f"已生成 {OUT}（{len(text)} 字节）")
    print("布局校验通过：输送机 36 台 / 堆垛机 12 台")
    for pid, host, n, block in conv:
        print(f"  {pid}: {host}  {n} 台  block={block} B")


if __name__ == "__main__":
    main()
