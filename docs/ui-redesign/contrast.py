"""亮色改版 · 对比度核算（最终）。只读脚本，不参与构建。

结论要点：
1) 现行琥珀 #F0A13C 在白底只有 2.0:1 —— 亮色下**不能**继续当交互色/文字色；
2) 深色方案里 4 项「好看」的浅色（#FFC46E / #6BE4B1 / #FF5F4C / #76CDE8）在白底全部 < 2:1；
3) 亮色 token 必须整体压深 2-3 个明度档，并改用「tint 底 + 深字」而不是「深底 + 亮字」。
"""
import json

def srgb(c):
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

def lum(h):
    h = h.lstrip('#')
    if len(h) == 3:
        h = ''.join(ch * 2 for ch in h)
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b)

def ratio(a, b):
    la, lb = lum(a), lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)

def table(title, rows):
    print()
    print('=' * 92)
    print(title)
    print('=' * 92)
    print(f"{'FG':<9} {'BG':<9} {'RATIO':>8}  {'THR':>4}  {'OK':<4} USE")
    print('-' * 92)
    bad = []
    out = []
    for fg, bg, use, thr in rows:
        r = ratio(fg, bg)
        ok = r >= thr
        if not ok:
            bad.append((fg, bg, round(r, 2), thr, use))
        out.append({'fg': fg, 'bg': bg, 'ratio': round(r, 2), 'thr': thr, 'pass': ok, 'use': use})
        print(f"{fg:<9} {bg:<9} {r:>7.2f}:1  {thr:>4.1f}  {'PASS' if ok else 'FAIL':<4} {use}")
    print(f"  -> FAIL {len(bad)}")
    for b in bad:
        print('     ', b)
    return out, bad

# ---------- 1. 现行深色 token 直接搬到白底：为什么不行 ----------
carry = [
    ('#F0A13C', '#FFFFFF', '现行 --amber 当交互色文字', 4.5),
    ('#F0A13C', '#F1F4F8', '现行 --amber / 页面底', 4.5),
    ('#FFC46E', '#FFFFFF', '现行 --amber-hi', 4.5),
    ('#FF5F4C', '#FFFFFF', '现行 --red', 4.5),
    ('#FFB648', '#FFFFFF', '现行 --warning', 4.5),
    ('#6BE4B1', '#FFFFFF', '现行 --green', 4.5),
    ('#76CDE8', '#FFFFFF', '现行 --cyan', 4.5),
    ('#86A8FF', '#FFFFFF', '现行 --blue', 4.5),
    ('#F1ECE3', '#FFFFFF', '现行 --ink（象牙白）', 4.5),
    ('#8A867E', '#FFFFFF', '现行 --ink-3', 4.5),
    ('#F0A13C', '#FFFFFF', '现行 --amber 当图形/焦点环', 3.0),
    ('#6BE4B1', '#FFFFFF', '现行 --green 当状态点', 3.0),
    ('#FFB648', '#FFFFFF', '现行 --warning 当状态点', 3.0),
]
carry_out, carry_bad = table('一、现行深色色值直接放白底（说明为何必须整体重定）', carry)

# ---------- 2. 亮色最终 token ----------
S1, S2, APP = '#FFFFFF', '#F7F9FC', '#F1F4F8'
MUT = '#F1F4F8'
final = [
    ('#0F172A', S1, 'ink 主文字 / 卡片', 4.5),
    ('#0F172A', APP, 'ink 主文字 / 页面底', 4.5),
    ('#475569', S1, 'ink-2 次级 / 卡片', 4.5),
    ('#475569', MUT, 'ink-2 次级 / 灰底', 4.5),
    ('#5A6675', S1, 'ink-3 元信息 / 卡片', 4.5),
    ('#5A6675', MUT, 'ink-3 元信息 / 灰底', 4.5),
    ('#0F766E', S1, 'accent 交互 / 卡片', 4.5),
    ('#0F766E', APP, 'accent 交互 / 页面底', 4.5),
    ('#FFFFFF', '#0F766E', '白字 on accent 实心按钮', 4.5),
    ('#0B5A54', '#E6F4F1', 'accent-ink on accent-tint（选中态）', 4.5),
    ('#334155', S1, '主按钮底 slate / 白字', 4.5),
    ('#FFFFFF', '#334155', '白字 on slate 主按钮', 4.5),
    ('#B45309', S1, 'brand/warning 文字 / 卡片', 4.5),
    ('#B45309', '#FFFBEB', 'warning 文字 / warn-tint', 4.5),
    ('#C2410C', S1, 'safety 橙文字 / 卡片', 4.5),
    ('#B91C1C', S1, 'critical 文字 / 卡片', 4.5),
    ('#B91C1C', '#FEF2F2', 'critical 文字 / crit-tint', 4.5),
    ('#FFFFFF', '#B91C1C', '白字 on critical 实心徽标', 4.5),
    ('#15803D', S1, 'ok 文字 / 卡片', 4.5),
    ('#15803D', '#ECFDF5', 'ok 文字 / ok-tint', 4.5),
    ('#1D4ED8', S1, 'info 文字 / 卡片', 4.5),
    ('#1D4ED8', '#EFF6FF', 'info 文字 / info-tint', 4.5),
    ('#0F172A', '#FDE68A', '深字 on 琥珀 badge 实心', 4.5),
    ('#0F172A', '#CBD5E1', '深字 on 中性 chip 底', 4.5),
]
final_out, final_bad = table('二、亮色最终 token（全部需 4.5:1）', final)

# ---------- 3. 非文字：图形 / 边框 / 焦点 ----------
gfx = [
    ('#334155', S1, '焦点环（2px）', 3.0),
    ('#0F766E', S1, '进度条填充 / 卡片', 3.0),
    ('#94A3B8', S1, '进度条轨道（装饰，可 <3:1）', 1.0),
    ('#CFD8E3', S1, 'line-2 卡片描边（装饰，可 <3:1）', 1.0),
    ('#E4E9F0', S1, 'line-1 分隔线（装饰，可 <3:1）', 1.0),
    ('#B91C1C', S1, 'critical 状态点', 3.0),
    ('#B45309', S1, 'warning 状态点', 3.0),
    ('#15803D', S1, 'ok 状态点', 3.0),
    ('#1D4ED8', S1, 'info 状态点', 3.0),
]
gfx_out, gfx_bad = table('三、图形与边框（3:1；标注 1.0 的为纯装饰，不受 3:1 约束）', gfx)

# ---------- 4. 画布内浮层：必须保持深色（背景是深色 3D） ----------
oncanvas = [
    ('#FFFFFF', 'rgba', '跳过', 0),
]
print()
print('=' * 92)
print('四、画布内浮层（告警 pin / hover tip）仍用深色玻璃')
print('=' * 92)
for fg, bg, use, thr in [
    ('#F1F5F9', '#141A22', 'pin 标签文字 on 深色玻璃（保持）', 4.5),
    ('#CBD5E1', '#141A22', 'pin 次要文字 on 深色玻璃（保持）', 4.5),
    ('#FF6B5A', '#141A22', 'pin 严重色点 on 深色玻璃（保持）', 3.0),
]:
    r = ratio(fg, bg)
    print(f"{fg:<9} {bg:<9} {r:>7.2f}:1  {thr:>4.1f}  {'PASS' if r >= thr else 'FAIL':<4} {use}")

with open('contrast.json', 'w', encoding='utf-8') as fh:
    json.dump({
        'carry_over_fails': carry_out,
        'final': final_out,
        'graphics': gfx_out,
        'summary': {
            'carry_fail_count': len(carry_bad),
            'final_fail_count': len(final_bad),
            'graphic_fail_count': len(gfx_bad),
        },
    }, fh, ensure_ascii=False, indent=2)

print()
print('=' * 92)
print(f"汇总：现行色直搬 FAIL {len(carry_bad)} 项 / 亮色 token FAIL {len(final_bad)} 项 / 图形 FAIL {len(gfx_bad)} 项")
print('=' * 92)
