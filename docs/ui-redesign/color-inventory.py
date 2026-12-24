"""列出 global.css 里所有颜色字面量，按「族」分组，供改色映射表用。只读。"""
import os
import re
from collections import Counter, defaultdict

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))
lines = open(CSS, encoding='utf-8').read().split('\n')


def sel_of(idx):
    depth = 0
    for i in range(idx, -1, -1):
        depth += lines[i].count('}') - lines[i].count('{')
        if '{' in lines[i] and depth <= 0:
            return lines[i].split('{')[0].strip()[:40] or '(multi)'
    return '(root)'


hexpat = re.compile(r'#[0-9a-fA-F]{3,8}\b')
rgbapat = re.compile(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)')

hexcount = Counter()
hexwhere = defaultdict(list)
rgbagroup = Counter()
rgbwhere = defaultdict(list)

for i, ln in enumerate(lines):
    for m in hexpat.findall(ln):
        h = m.lower()
        hexcount[h] += 1
        hexwhere[h].append((i + 1, sel_of(i)))

for i, ln in enumerate(lines):
    for m in rgbapat.finditer(ln):
        r, g, b, a = m.groups()
        key = f'rgb({r},{g},{b})'
        rgbagroup[key] += 1
        rgbwhere[key].append((i + 1, sel_of(i), a))

print('=' * 100)
print('A. 十六进制色值（按出现次数）')
print('=' * 100)
for h, n in hexcount.most_common():
    wheres = hexwhere[h][:4]
    ws = '; '.join(f'L{w[0]} {w[1]}' for w in wheres)
    print(f'{h:<10} {n:>3}  {ws}')

print()
print('=' * 100)
print('B. rgba 颜色（不含 alpha=.0x 的白色/黑色大族，单列）')
print('=' * 100)
for k, n in rgbagroup.most_common():
    if k in ('rgb(255,255,255)', 'rgb(0,0,0)'):
        continue
    wheres = rgbwhere[k][:4]
    ws = '; '.join(f'L{w[0]} {w[1]} a={w[2]}' for w in wheres)
    print(f'{k:<18} {n:>3}  {ws}')

print()
print(f'白色 rgba 变体数: {len(hexcount)} 个 hex / 白 rgba 档位: {len([k for k in rgbagroup if k=="rgb(255,255,255)"])}')
print('白色 alpha 档位:', sorted({w[2] for w in rgbwhere["rgb(255,255,255)"]}))
print('黑色 alpha 档位:', sorted({w[2] for w in rgbwhere["rgb(0,0,0)"]}))
print()
print('白 rgba 总数:', rgbagroup['rgb(255,255,255)'])
print('黑 rgba 总数:', rgbagroup['rgb(0,0,0)'])
