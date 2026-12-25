"""3F 平面 + layout 设备叠加：验证 3F 设备详图配准是否把输送线放到建筑外。"""
import json
import os

from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
LAYOUT = r"D:\Work\Program\01_git_project\scada3d_new\src\data\site-layout.json"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X = -40.0
OFF_Z = 120.0
FLOOR_DY = {"1F": 0.0, "2F": 270000.0, "3F": 540000.0}


def main():
    for floor in ["2F", "3F"]:
        plan = json.load(open(os.path.join(CAD, f"plan-{floor}.json"), encoding="utf-8"))
        layout = json.load(open(LAYOUT, encoding="utf-8"))
        lines = plan["lines"]
        dy = FLOOR_DY[floor]
        pts = []
        for i in range(0, len(lines) - 4, 5):
            pts.append((lines[i], lines[i + 1], lines[i + 2] - dy, lines[i + 3], lines[i + 4] - dy))
        # 只画建筑图幅（y 去掉层偏移后应落在 1F 图幅范围附近）
        xs, ys = [], []
        keep = []
        for layer, x1, y1, x2, y2 in pts:
            if not (-60000 <= y1 <= 260000 and -60000 <= y2 <= 260000):
                continue
            keep.append((layer, x1, y1, x2, y2))
            xs += [x1, x2]
            ys += [y1, y2]
        if not xs:
            print(floor, "no geometry in range")
            continue
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        print(floor, "kept", len(keep), "bbox", round(x0), round(y0), round(x1), round(y1))
        W = 2000
        scale = W / (x1 - x0)
        H = int((y1 - y0) * scale)
        img = Image.new("RGB", (W, H), "white")
        dr = ImageDraw.Draw(img)

        def px(x, y):
            return ((x - x0) * scale, (y1 - y) * scale)

        for layer, x1_, y1_, x2_, y2_ in keep:
            color = (215, 215, 215)
            if layer == "WALL":
                color = (120, 120, 120)
            elif layer == "COLUMN":
                color = (60, 60, 60)
            elif layer == "AXIS":
                color = (245, 190, 190)
            dr.line([px(x1_, y1_), px(x2_, y2_)], fill=color, width=1)

        for c in layout["conveyors"]:
            if c["floor"] != floor:
                continue
            p = ((c["x"] - OFF_X) * 1000.0, (OFF_Z - c["z"]) * 1000.0)
            q = px(*p)
            dr.ellipse([q[0] - 5, q[1] - 5, q[0] + 5, q[1] + 5], outline=(0, 90, 220), width=2)
        for a in layout["agvs"]:
            if a["floor"] != floor:
                continue
            p = ((a["x"] - OFF_X) * 1000.0, (OFF_Z - a["z"]) * 1000.0)
            q = px(*p)
            dr.ellipse([q[0] - 7, q[1] - 7, q[0] + 7, q[1] + 7], outline=(0, 160, 70), width=2)
        for a in layout["aisles"]:
            for r in a["rows"]:
                p0 = ((r["x0"] - OFF_X) * 1000.0, (OFF_Z - (r["z"] - r["depth"] / 2)) * 1000.0)
                p1 = ((r["x1"] - OFF_X) * 1000.0, (OFF_Z - (r["z"] + r["depth"] / 2)) * 1000.0)
                q0, q1 = px(*p0), px(*p1)
                dr.rectangle([min(q0[0], q1[0]), min(q0[1], q1[1]), max(q0[0], q1[0]), max(q0[1], q1[1])],
                             outline=(220, 40, 40), width=2)

        os.makedirs(OUT, exist_ok=True)
        out = os.path.join(OUT, f"{floor}-equip-overlay.png")
        img.save(out)
        print("saved", out, img.size)


if __name__ == "__main__":
    main()
