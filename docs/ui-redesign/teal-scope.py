"""冷青改造：精确统计改动面（不含警告琥珀）。

只读脚本。给出「必须改 / 可选改 / 不要改」三类计数与行号。
"""
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))
text = open(CSS, encoding='utf-8').read()
lines = text.split('\n')

# --- 精确的 token 消费者 ---
tokens = {
    'var(--amber)': re.compile(r'var\(--amber\)'),
    'var(--amber-hi)': re.compile(r'var\(--amber-hi\)'),
    'var(--amber-soft)': re.compile(r'var\(--amber-soft\)'),
    'var(--focus-color)': re.compile(r'var\(--focus-color\)'),
    'var(--warning)': re.compile(r'var\(--warning\)'),
}
print('一、token 消费点精确计数')
print('-' * 70)
tot = 0
for name, p in tokens.items():
    n = len(p.findall(text))
    tot += n
    line_nos = [i + 1 for i, ln in enumerate(lines) if p.search(ln)]
    print(f'{name:<22} {n:>4} 处  行号: {line_nos[:14]}{" ..." if len(line_nos) > 14 else ""}')
print(f'{"合计":<22} {tot:>4} 处')

# --- 硬编码琥珀族（rgba / hex）---
print()
print('二、硬编码琥珀族（CSS 内）')
print('-' * 70)
amber_rgba = re.compile(r'rgba\(\s*240\s*,\s*161\s*,\s*60')
print(f'rgba(240,161,60,…)   {len(amber_rgba.findall(text)):>4} 处（其中 1 处在 :root 定义 --amber-soft / --focus-color）')
amber_hexes = ['#f0a13c', '#ffc46e', '#f7b658', '#f8b659', '#e99a33', '#f7b255', '#ffc06b', '#b97526']
tot_hex = 0
for h in amber_hexes:
    n = len(re.findall(re.escape(h), text, re.I))
    if n:
        tot_hex += n
        print(f'{h:<12} {n:>4} 处')
print(f'{"hex 小计":<12} {tot_hex:>4} 处')

warn_rgba = re.compile(r'rgba\(\s*255\s*,\s*182\s*,\s*72')
print()
print(f'rgba(255,182,72,…)   {len(warn_rgba.findall(text)):>4} 处  ← 警告琥珀，属于语义色，不在本次 accent 替换内')

# --- TSX / three 里的硬编码 ---
print()
print('三、CSS 之外（组件与 3D 场景）')
print('-' * 70)
targets = {
    'LeftRail.tsx': ['#FFD08A', '#E99631'],
    'Logo.tsx': ['#FFC067', '#E9952C', '#F2A33A', '#0D1115'],
    'DevicePanel.tsx': ['#F2A33A', '#FF6B4F', '#6BE4B1'],
    'AlarmPanel.tsx': ['#64E0AE', '#78E8BC', '#08110E'],
    'WarehouseScene.ts': ['#FFE2B0', '#FFB23F', '#FF4B35', '#6AC8FF'],
}
root = os.path.abspath(os.path.join(BASE, '..', '..'))
for fname, colors in targets.items():
    for sub in ('src/components', 'src/three'):
        p = os.path.join(root, sub, fname)
        if os.path.exists(p):
            body = open(p, encoding='utf-8').read()
            hits = []
            for c in colors:
                n = len(re.findall(re.escape(c), body, re.I))
                if n:
                    hits.append(f'{c}×{n}')
            print(f'{sub}/{fname:<22} {", ".join(hits) if hits else "(无)"}')

# --- 类名带 amber 的（改名成本）---
print()
print('四、类名/BEM 修饰符里带 amber 的（改色不必改名，但语义上已不符）')
print('-' * 70)
for i, ln in enumerate(lines):
    if re.search(r'--amber|\.mini-stat--amber|flow-node--amber', ln):
        print(f'  L{i + 1:<6} {ln.strip()[:90]}')
