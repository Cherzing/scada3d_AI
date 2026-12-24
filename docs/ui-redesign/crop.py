"""把两张变体的对照图从整页截图里裁出来（仅本地产物，不参与构建）。

截图坐标系：zoom 1.2484 已把 CSS 1530×829 放大成 1910×1035，
因此截图 1px == 页面 1px，不要再乘 2。
"""
from PIL import Image
import os

BASE = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(BASE, 'light-proposal.png')
im = Image.open(src)
print('full', im.size)

names = ['L1-dark-stage', 'L2-daylight']
spans = [(0, 1082), (1125, 2207)]
for i, (y0, y1) in enumerate(spans):
    y1 = min(im.height, y1)
    crop = im.crop((0, y0, im.width, y1))
    out = os.path.join(BASE, 'light-' + names[i] + '.png')
    crop.save(out)
    print(out, crop.size)
