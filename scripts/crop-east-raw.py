"""Crop 1F east area x 128..155, z 0..125 to see if there is an east annex building."""
import json, os
from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X, OFF_Z = -40.0, 120.0


def main():
    plan = json.load(open(os.path.join(CAD, "plan-1F.json"), encoding="utf-8"))
    L = plan["lines"]
    x0, x1, z0, z1 = 126.0, 160.0, 0.0, 125.0
    dx0 = (x0 - OFF_X) * 1000.0
    dx1 = (x1 - OFF_X) * 1000.0
    dy1 = (OFF_Z - z0) * 1000.0
    dy0 = (OFF_Z - z1) * 1000.0
    W = 1400
    scale = W / (dx1 - dx0)
    H = int((dy1 - dy0) * scale)
    img = Image.new("RGB", (W, H), "white")
    dr = ImageDraw.Draw(img)

    def px(x, y):
        return ((x - dx0) * scale, (dy1 - y) * scale)

    cnt = {}
    for i in range(0, len(L), 5):
        layer = L[i]
        ax, ay, bx, by = L[i + 1], L[i + 2], L[i + 3], L[i + 4]
        if max(ax, bx) < dx0 or min(ax, bx) > dx1 or max(ay, by) < dy0 or min(ay, by) > dy1:
            continue
        cnt[layer] = cnt.get(layer, 0) + 1
        color = (225, 225, 225)
        w = 1
        if layer == "WALL":
            color = (200, 0, 0); w = 2
        elif layer == "COLUMN":
            color = (0, 0, 0); w = 3
        elif layer == "AXIS":
            color = (250, 200, 200)
        elif layer == "STAIR":
            color = (0, 150, 0)
        elif layer == "0":
            color = (0, 0, 230)
        dr.line([px(ax, ay), px(bx, by)], fill=color, width=w)

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, "1f-east-raw.png")
    img.save(out)
    print("saved", out, img.size)
    print("layers:", sorted(cnt.items(), key=lambda kv: -kv[1])[:12])


if __name__ == "__main__":
    main()
