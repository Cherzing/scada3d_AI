"""视野占比核算：现状 vs 两套建议（纯算术，不依赖浏览器）。

口径：
  unobstructed_w = 视口宽 − 左栏占位 − 右栏占位
  unobstructed_h = 视口高 − 顶栏 − 底部 dock 占位
  area_pct       = (unobstructed_w × unobstructed_h) / (视口宽 × 视口高)
  lit_w          = unobstructed_w − 左右 scrim 压进中缝的部分（现状有，建议无 scrim）
"""

SIZES = [(1366, 768), (1530, 829), (1600, 900), (1920, 1080)]

# ---- 现状（global.css 字面值）----
def current(vw, vh):
    compact = vh <= 840          # @media (max-height:840px)
    top = 72 if compact else 84
    rail_l = 20 + 282 if vw <= 1460 else 24 + 298
    rail_r = 20 + 352 if vw <= 1460 else 24 + 374
    if vw <= 1300:
        rail_l, rail_r = 20 + 264, 20 + 330
    dock_h = 42 if compact else 46
    dock_bottom = 13 if compact else 22
    scrim_l, scrim_r = 410, 480
    w = vw - rail_l - rail_r
    h = vh - top - dock_h - dock_bottom
    lit = w - max(0, scrim_l - rail_l) - max(0, scrim_r - rail_r)
    return dict(w=w, h=h, area=w * h / (vw * vh), lit=lit,
                lit_area=lit * h / (vw * vh), scrim_pct=(scrim_l + scrim_r) / vw)

# ---- 建议：框架式（rail 在流内，画布留 8px 内边距，无 scrim/vignette）----
def proposed(vw, vh, rail_l=264, rail_r=340, top=56, bot=40, pad=8):
    w = vw - rail_l - rail_r - pad * 2
    h = vh - top - bot - pad * 2
    return dict(w=w, h=h, area=w * h / (vw * vh), lit=w,
                lit_area=w * h / (vw * vh), scrim_pct=0.0)

# ---- 备选：保留浮层（不加内边距，但收窄 rail + 去 scrim）----
def alt(vw, vh, rail_l=240, rail_r=320, top=64, dock=40, dock_bottom=12):
    w = vw - (16 + rail_l) - (16 + rail_r)
    h = vh - top - dock - dock_bottom
    return dict(w=w, h=h, area=w * h / (vw * vh), lit=w,
                lit_area=w * h / (vw * vh), scrim_pct=0.0)

print('=' * 108)
print('视野占比：现状 / 建议 A（框架式，rail 在流内）/ 建议 B（保留浮层，只收窄）')
print('=' * 108)
hdr = f"{'视口':<11} {'方案':<10} {'无遮挡宽':>9} {'宽占比':>7} {'高':>6} {'高占比':>7} {'面积占比':>8} {'全亮宽':>7} {'全亮面积':>8}"
print(hdr)
print('-' * 108)
rows = []
for vw, vh in SIZES:
    for name, d in (('现状', current(vw, vh)), ('A 框架式', proposed(vw, vh)), ('B 收窄', alt(vw, vh))):
        print(f"{f'{vw}x{vh}':<11} {name:<10} {d['w']:>9.0f} {d['w']/vw*100:>6.1f}% "
              f"{d['h']:>6.0f} {d['h']/vh*100:>6.1f}% {d['area']*100:>7.1f}% "
              f"{d['lit']:>7.0f} {d['lit_area']*100:>7.1f}%")
        rows.append(dict(size=f'{vw}x{vh}', plan=name, w=round(d['w']), h=round(d['h']),
                         w_pct=round(d['w'] / vw * 100, 1), h_pct=round(d['h'] / vh * 100, 1),
                         area_pct=round(d['area'] * 100, 1),
                         lit_pct=round(d['lit_area'] * 100, 1)))
    print('-' * 108)

print()
print('=' * 108)
print('关键对比（1530×829，与用户截图同一 CSS 视口）')
print('=' * 108)
c, a, b = current(1530, 829), proposed(1530, 829), alt(1530, 829)
for label, key in [('无遮挡宽 (px)', 'w'), ('无遮挡高 (px)', 'h'),
                   ('无遮挡面积占比', 'area'), ('全亮面积占比', 'lit_area')]:
    if key in ('area', 'lit_area'):
        print(f"{label:<18} 现状 {c[key]*100:5.1f}%   →  A {a[key]*100:5.1f}%  (+{(a[key]-c[key])*100:4.1f}pp, 相对 +{(a[key]/c[key]-1)*100:4.0f}%)"
              f"   |  B {b[key]*100:5.1f}%  (+{(b[key]-c[key])*100:4.1f}pp, 相对 +{(b[key]/c[key]-1)*100:4.0f}%)")
    else:
        print(f"{label:<18} 现状 {c[key]:5.0f}    →  A {a[key]:5.0f}  (+{a[key]-c[key]:4.0f}px, 相对 +{(a[key]/c[key]-1)*100:4.0f}%)"
              f"   |  B {b[key]:5.0f}  (+{b[key]-c[key]:4.0f}px, 相对 +{(b[key]/c[key]-1)*100:4.0f}%)")

import json, os
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'layout.json'), 'w', encoding='utf-8') as fh:
    json.dump(rows, fh, ensure_ascii=False, indent=2)
