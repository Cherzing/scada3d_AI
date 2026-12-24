"""冷青改造：替换候选的对比度逐项验证。

核心问题：琥珀的 6 种角色，能不能都用同一个 teal 值？
"""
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

W, S2, APP = '#FFFFFF', '#F7F9FC', '#F1F4F8'

print('=' * 96)
print('一、琥珀的 6 种角色 → 能否共用一个 teal 值')
print('=' * 96)
roles = [
    ('① 品牌（.brand__phase）',      '#B45309', 'brand-amber 压深', 4.5, W),
    ('② 选中态文字/图标',            '#0F766E', 'teal-700',        4.5, W),
    ('③ 选中态浅底（tint）',         '#E6F4F1', 'teal-50',         None, None),
    ('④ 主按钮实心底（白字）',       '#0F766E', 'teal-700',        4.5, W),
    ('⑤ 进度条/度量填充',            '#0F766E', 'teal-700',        3.0, W),
    ('⑥ 焦点环',                     '#0F766E', 'teal-700',        3.0, W),
    ('⑦ 强调文字（amber-hi 22 处）', '#0F766E', 'teal-700',        4.5, W),
    ('⑧ 深字 on 实心（原 #1a1207）', '#FFFFFF', 'teal-700 上改白字', 4.5, '#0F766E'),
]
for name, fg, note, thr, bg in roles:
    if thr is None:
        print(f'  {name:<32} {fg:<9} {note:<20} (底色，不做对比度要求)')
        continue
    r = ratio(fg, bg)
    print(f'  {name:<32} {fg:<9} on {bg}  {r:5.2f}:1  {note:<20} {"PASS" if r >= thr else "FAIL"} ({thr})')

print()
print('=' * 96)
print('二、关键陷阱：原琥珀实心按钮里的深字 #1a1207 放 teal 上会怎样')
print('=' * 96)
for fg, bg, note in [
    ('#1A1207', '#0F766E', '原深字 on teal（若不改文字色）'),
    ('#FFFFFF', '#0F766E', '白字 on teal（推荐）'),
    ('#04201C', '#5EC8E5', '深字 on 浅青（不可用，浅青本身在白底失效）'),
]:
    r = ratio(fg, bg)
    print(f'  {fg} on {bg}  {r:5.2f}:1  {"PASS" if r >= 4.5 else "FAIL"}  {note}')

print()
print('=' * 96)
print('三、teal 系列候选（选一个主色 + 一个 hover/深浅）')
print('=' * 96)
cands = ['#0F766E', '#0D9488', '#115E59', '#134E4A', '#0F5F58', '#146E66']
for c in cands:
    print(f'  {c}  on white {ratio(c, W):5.2f}:1   on S2 {ratio(c, S2):5.2f}:1   '
          f'on APP {ratio(c, APP):5.2f}:1   白字反向 {ratio(W, c):5.2f}:1')

print()
print('=' * 96)
print('四、3D 选中环 #FFE2B0 若跟 UI 改 teal，在深色场景里还亮不亮')
print('=' * 96)
for c, note in [('#FFE2B0', '现状（暖白，AdditiveBlending）'),
                ('#5EEAD4', 'teal-300'),
                ('#2DD4BF', 'teal-400'),
                ('#14B8A6', 'teal-500')]:
    # 场景底约 #0b0f13 ～ #1c252e
    r1 = ratio(c, '#0B0F13')
    r2 = ratio(c, '#1C252E')
    print(f'  {c}  vs 场景暗部 #0B0F13: {r1:5.2f}:1   vs #1C252E: {r2:5.2f}:1   {note}')
