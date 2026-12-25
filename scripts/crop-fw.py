"""Crop 1F plan around the z=110.9 horizontal wall and the x=78.4 vertical wall, with rack rows overlay."""
import json, os
from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
LAYOUT = r"D:\Work\Program\01_git_project\scada3d_new\src\data\site-layout.json"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X, OFF_Z = -40.0, 120.0


def to_dwg(x, z):
    return (x - OFF_X) * 1000.0, (OFF_Z - z) * 1000.0


def main():
    plan = json.load(open(os.path.join(CAD, "plan-1F.json"), encoding="utf-8"))
    layout = json.load(open(LAYOUT, encoding="utf-8"))
    L = plan["lines"]
    # window: scene x 20..95, z 104..121
    x0, x1, z0, z1 = 20.0, 95.0, 104.0, 121.0
    dx0, dy1 = to_dwg(x0, z0)
    dx1, dy0 = to_dwg(x1, z1)
    W = 2000
    scale = W / (dx1 - dx0)
    H = int((dy1 - dy0) * scale)
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)

    def px(x, y):
        return ((x - dx0) * scale, (dy1 - y) * scale)

    for i in range(0, len(L), 5):
        layer = L[i]
        ax, ay, bx, by = L[i + 1], L[i + 2], L[i + 3], L[i + 4]
        if max(ax, bx) < dx0 or min(ax, bx) > dx1 or max(ay, by) < dy0 or min(ay, by) > dy1:
            continue
        color = (215, 215, 215)
        w = 1
        if layer == "WALL":
            color = (200, 0, 0); w = 2
        elif layer == "COLUMN":
            color = (0, 0, 0); w = 3
        elif layer == "AXIS":
            color = (250, 190, 190)
        dr.line([px(ax, ay), px(bx, by)], fill=color, width=w)

    for a in layout["aisles"]:
        for r in a["rows"]:
            p0 = to_dwg(r["x0"], r["z"] - r["depth"] / 2)
            p1 = to_dwg(r["x1"], r["z"] + r["depth"] / 2)
            q0, q1 = px(*p0), px(*p1)
            dr.rectangle([min(q0[0], q1[0]), min(q0[1], q1[1]), max(q0[0], q1[0]), max(q0[1], q1[1])],
                         outline=(0, 90, 220), width=2)
    for a in layout["aisles"]:
        q = px(*to_dwg((a["x0"] + a["x1"]) / 2, a["centerZ"]))
        dr.text((q[0] - 12, q[1] - 8), a["id"], fill=(0, 130, 0))

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, "fw-zoom-1f.png")
    img.save(out)
    print("saved", out, img.size)


if __name__ == "__main__":
    main()
