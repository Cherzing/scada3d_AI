#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从现场《设备ID设备类型所属楼层对应表.xlsx》导出 146 台 AGV 的编号/车型/区域。

- 每列表头：区域 + AGV 车型（C10 / E10TC / E10TH）；
- 列内每一行是实车编号，而不是场景中的 AC/AL 编号；
- 场景侧按楼层/区域数量与 Excel 编号一一配对，模型按 `kind` 绑定 GLB。

用法：python scripts/generate-agv-fleet.py
输出：data-source/agv-fleet-real.json
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT.parent / "tutorial" / "AGV" / "设备ID设备类型所属楼层对应表.xlsx"
OUT = ROOT / "data-source" / "agv-fleet-real.json"


def model_of(header: str) -> str:
    match = re.search(r"(C10|E10TC|E10TH)", header, re.IGNORECASE)
    if not match:
        raise SystemExit(f"无法从表头识别车型: {header}")
    return match.group(1).upper()


def label_of(header: str, model: str) -> str:
    text = re.sub(r"\s+", "", header)
    return text.replace(model, "").strip()


def main() -> None:
    wb = openpyxl.load_workbook(SRC, data_only=True, read_only=True)
    ws = wb["Sheet1"]
    rows = list(ws.iter_rows(values_only=True))
    headers = [str(v).strip() if v is not None else "" for v in rows[0]]
    areas = []
    for header in headers:
        model = model_of(header)
        areas.append({
            "area": label_of(header, model),
            "model": model,
            "kind": model.lower(),
            "ids": [],
        })
    for row in rows[1:]:
        for i, value in enumerate(row):
            if value is None or i >= len(areas):
                continue
            text = str(value).strip()
            if text and text.lower() != "none":
                areas[i]["ids"].append(text)
    wb.close()

    for area in areas:
        if not area["ids"]:
            raise SystemExit(f"表头 {area['area']} 没有车辆编号")
        if len(set(area["ids"])) != len(area["ids"]):
            raise SystemExit(f"区域 {area['area']} 存在重复编号")

    payload = {
        "source": SRC.name,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "total": sum(len(a["ids"]) for a in areas),
        "areas": areas,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({payload['total']} AGVs)")
    for area in areas:
        print(area["area"], area["model"], len(area["ids"]))


if __name__ == "__main__":
    main()
