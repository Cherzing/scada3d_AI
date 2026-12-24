"""冷青改造附加核算：设备类型色、teal 在各表面上的对比度。"""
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

W, S2, APP, TINT = '#FFFFFF', '#F7F9FC', '#F1F4F8', '#E6F4F1'

print('一、现行设备类型色（深色下的浅色）放亮底')
old = [('stacker', '#97A9D9'), ('agv', '#D8A878'), ('arm', '#D9BC7D'),
       ('conveyor', '#7FB0C2'), ('lift', '#A89FD6'), ('wrapper', '#ADB8C4')]
for name, c in old:
    print(f'  {name:<9} {c}  on white {ratio(c, W):5.2f}:1   on S2 {ratio(c, S2):5.2f}:1   '
          f'{"PASS" if ratio(c, W) >= 4.5 else "FAIL"}')

print()
print('二、建议的亮色版设备类型色（同色相压深，保持"六类可辨"）')
new = [('stacker', '#3B4E8C'), ('agv', '#8A5A22'), ('arm', '#7A6414'),
       ('conveyor', '#1F6A78'), ('lift', '#5B4A9E'), ('wrapper', '#5A6773')]
for name, c in new:
    print(f'  {name:<9} {c}  on white {ratio(c, W):5.2f}:1   on S2 {ratio(c, S2):5.2f}:1   '
          f'{"PASS" if ratio(c, W) >= 4.5 else "FAIL"}')

print()
print('三、teal #0F766E 在各表面')
for bg in (W, S2, APP, TINT):
    print(f'  #0F766E on {bg}  {ratio("#0F766E", bg):5.2f}:1  '
          f'{"PASS" if ratio("#0F766E", bg) >= 4.5 else "FAIL"}')

print()
print('四、teal 实心按钮（白字）与 tint 选中态')
for fg, bg, use in [('#FFFFFF', '#0F766E', '白字 on teal 实心'),
                    ('#0B5A54', '#CCFBF1', 'teal-ink on teal-100'),
                    ('#0F766E', '#CCFBF1', 'teal on teal-100'),
                    ('#134E4A', '#E6F4F1', 'teal-900 on accent-tint')]:
    print(f'  {fg} on {bg}  {ratio(fg, bg):5.2f}:1  {"PASS" if ratio(fg, bg) >= 4.5 else "FAIL"}  {use}')
