"""补充核算：上一轮深色方案里的 accent #5EC8E5 在亮底上是否可用。"""
def srgb(c):
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

def lum(h):
    h = h.lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b)

def ratio(a, b):
    la, lb = lum(a), lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)

checks = [
    ('#5EC8E5', '#FFFFFF', '上一轮深色 accent 放白底'),
    ('#5EC8E5', '#F1F4F8', '上一轮深色 accent 放页面底'),
    ('#0F766E', '#FFFFFF', '本轮 accent 放白底'),
    ('#0F766E', '#F1F4F8', '本轮 accent 放页面底'),
    ('#B91C1C', '#FFFFFF', 'critical'),
    ('#15803D', '#FFFFFF', 'ok'),
    ('#1D4ED8', '#FFFFFF', 'info'),
    ('#B45309', '#FFFFFF', 'warn'),
]
for fg, bg, use in checks:
    r = ratio(fg, bg)
    print(f'{fg}  on {bg}  {r:6.2f}:1  {"PASS" if r >= 4.5 else "FAIL"}  {use}')
