"""Crop 2F/3F plan east side (scene x 125..160, z 0..125) to see what geometry lies east of the wall-derived footprint."""
import json
import os
from PIL import Image, ImageDraw

CAD = r"D:\Work\Program\01_git_project\.tmp\cad"
OUT = r"D:\Work\Program\01_git_project\scada3d_new\.tmp\overlay"
OFF_X, OFF_Z = -40.0, 120.0
DY = {"2F": 270000.0, "3F": 540000.0}


def sx(mm):
    return mm / 1000 + OFF_X


def sz(mm):
    return OFF_Z - mm / 1000


def main():
    for floor in ["2F", "3F"]:
        p = json.load(open(os.path.join(CAD, f"plan-{floor}.json"), encoding="utf-8"))
        L = p["lines"]
        dy = DY[floor]
        x0, x1, z0, z1 = 120.0, 165.0, 0.0, 125.0
        W = 1600
        scale = W / (x1 - x0)
        H = int((z1 - z0) * scale)
        img = Image.new("RGB", (W, H), "white")
        dr = ImageDraw.Draw(img)

        def px(x, z):
            return ((x - x0) * scale, (z - z0) * scale)

        cnt = {}
        for i in range(0, len(L), 5):
            layer = L[i]
            a = sx(L[i + 1]); b = sz(L[i + 2] - dy); c = sx(L[i + 3]); d = sz(L[i + 4] - dy)
            if max(a, c) < x0 or min(a, c) > x1 or max(b, d) < z0 or min(b, d) > z1:
                continue
            cnt[layer] = cnt.get(layer, 0) + 1
            color = (210, 210, 210)
            if layer == "WALL":
                color = (160, 0, 0)
            elif layer == "COLUMN":
                color = (0, 0, 0)
            elif layer == "AXIS":
                color = (245, 190, 190)
            elif layer == "STAIR":
                color = (0, 140, 0)
            elif layer == "0":
                color = (0, 0, 220)
            dr.line([px(a, b), px(c, d)], fill=color, width=2 if layer in ("WALL", "0", "STAIR") else 1)

        os.makedirs(OUT, exist_ok=True)
        out = os.path.join(OUT, f"{floor}-east-crop.png")
        img.save(out)
        print("saved", out, img.size, "layers:", sorted(cnt.items(), key=lambda kv: -kv[1])[:10])


if __name__ == "__main__":
    main()
