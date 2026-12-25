"""诊断图：ASRS 区域内 DWG 1F 各图层线（WALL 红 / COLUMN 黑 / 其他浅灰）与 layout 货架（蓝框）对照。"""
import json
import os

from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
LAYOUT = r"D:\Work\Program\01_git_project\scada3d_new\src\data\site-layout.json"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X = -40.0
OFF_Z = 120.0
CX0, CX1 = 18.0, 145.0
CZ0, CZ1 = 33.0, 123.0


def to_dwg(x, z):
    return (x - OFF_X) * 1000.0, (OFF_Z - z) * 1000.0


def main():
    plan = json.load(open(os.path.join(CAD, "plan-1F.json"), encoding="utf-8"))
    layout = json.load(open(LAYOUT, encoding="utf-8"))
    lines = plan["lines"]
    dx0, dy1 = to_dwg(CX0, CZ0)
    dx1, dy0 = to_dwg(CX1, CZ1)
    W = 2400
    scale = W / (dx1 - dx0)
    H = int((dy1 - dy0) * scale)
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)

    def px(x, y):
        return ((x - dx0) * scale, (dy1 - y) * scale)

    def in_crop(x, y):
        return dx0 - 300 <= x <= dx1 + 300 and dy0 - 300 <= y <= dy1 + 300

    counts = {}
    for i in range(0, len(lines) - 4, 5):
        layer = lines[i]
        x1, y1, x2, y2 = lines[i + 1], lines[i + 2], lines[i + 3], lines[i + 4]
        if not (in_crop(x1, y1) or in_crop(x2, y2)):
            continue
        counts[layer] = counts.get(layer, 0) + 1
        width = 1
        if layer == "WALL":
            color = (220, 0, 0)
            width = 3
        elif layer == "COLUMN":
            color = (0, 0, 0)
            width = 3
        elif layer == "AXIS":
            color = (255, 170, 170)
        elif layer in ("PUB_HATCH", "HATCH"):
            color = (235, 235, 235)
        else:
            color = (200, 200, 200)
        dr.line([px(x1, y1), px(x2, y2)], fill=color, width=width)

    for a in layout["aisles"]:
        for r in a["rows"]:
            p0 = to_dwg(r["x0"], r["z"] - r["depth"] / 2)
            p1 = to_dwg(r["x1"], r["z"] + r["depth"] / 2)
            q0, q1 = px(*p0), px(*p1)
            dr.rectangle([min(q0[0], q1[0]), min(q0[1], q1[1]), max(q0[0], q1[0]), max(q0[1], q1[1])],
                         outline=(0, 90, 220), width=2)
    for a in layout["aisles"]:
        q = px(*to_dwg((a["x0"] + a["x1"]) / 2, a["centerZ"]))
        dr.text((q[0] - 12, q[1] - 8), a["id"], fill=(0, 120, 0))

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, "asrs-layers.png")
    img.save(out)
    print("saved", out, img.size)
    print("layer counts in crop:", json.dumps(sorted(counts.items(), key=lambda kv: -kv[1])[:12], ensure_ascii=False))


if __name__ == "__main__":
    main()
