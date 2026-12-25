"""overlay: crop ASRS region only, layout coords -> absolute DWG mm."""
import json
import os

from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
LAYOUT = r"D:\Work\Program\01_git_project\scada3d_new\src\data\site-layout.json"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X = -40.0
OFF_Z = 120.0
# scene crop (m)
CX0, CX1 = 10.0, 160.0
CZ0, CZ1 = 25.0, 130.0


def to_dwg(x, z):
    return (x - OFF_X) * 1000.0, (OFF_Z - z) * 1000.0


def main():
    plan = json.load(open(os.path.join(CAD, "plan-1F.json"), encoding="utf-8"))
    layout = json.load(open(LAYOUT, encoding="utf-8"))
    lines = plan["lines"]
    dx0, dy1 = to_dwg(CX0, CZ0)
    dx1, dy0 = to_dwg(CX1, CZ1)
    print("crop dwg mm", dx0, dy0, dx1, dy1)
    W = 2000
    scale = W / (dx1 - dx0)
    H = int((dy1 - dy0) * scale)
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)

    def px(x, y):
        return ((x - dx0) * scale, (dy1 - y) * scale)

    def in_crop(x, y):
        return dx0 - 500 <= x <= dx1 + 500 and dy0 - 500 <= y <= dy1 + 500

    for i in range(0, len(lines) - 4, 5):
        layer = lines[i]
        x1, y1, x2, y2 = lines[i + 1], lines[i + 2], lines[i + 3], lines[i + 4]
        if not (in_crop(x1, y1) or in_crop(x2, y2)):
            continue
        color = (220, 220, 220)
        if layer == "WALL":
            color = (150, 150, 150)
        elif layer == "COLUMN":
            color = (80, 80, 80)
        elif layer == "AXIS":
            color = (240, 170, 170)
        dr.line([px(x1, y1), px(x2, y2)], fill=color, width=1)

    for a in layout["aisles"]:
        for r in a["rows"]:
            p0 = to_dwg(r["x0"], r["z"] - r["depth"] / 2)
            p1 = to_dwg(r["x1"], r["z"] + r["depth"] / 2)
            q0, q1 = px(*p0), px(*p1)
            dr.rectangle([min(q0[0], q1[0]), min(q0[1], q1[1]), max(q0[0], q1[0]), max(q0[1], q1[1])],
                         outline=(220, 30, 30), width=2)
    for c in layout["cranes"]:
        q = px(*to_dwg(c["x"], c["z"]))
        dr.ellipse([q[0] - 5, q[1] - 5, q[0] + 5, q[1] + 5], outline=(0, 160, 60), width=2)
    for c in layout["conveyors"]:
        q = px(*to_dwg(c["x"], c["z"]))
        dr.ellipse([q[0] - 4, q[1] - 4, q[0] + 4, q[1] + 4], outline=(0, 90, 220), width=2)

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, "asrs-overlay.png")
    img.save(out)
    print("saved", out, img.size)


if __name__ == "__main__":
    main()
