"""亮色主题下移除「外发光」类阴影（0 0 Npx rgba(color)），改成细描边/纯色。

深色下 0 0 Npx 是霓虹辉光；亮色下会变成一圈脏晕。
保留：0 0 0 Npx（纯环，不发光）与 inset。
"""
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))
text = open(CSS, encoding='utf-8').read()
lines_before = text.count('\n')

# 1) 单独的 `box-shadow: 0 0 Npx rgb(...);` 整行 → 删除（并删行）
pat_whole = re.compile(r'^\s*box-shadow:\s*0 0 (\d+)px rgb\(var\(--[\w-]+\) / [\d.]+\);\s*$', re.M)
removed = []


def drop_whole(m):
    removed.append(m.group(0).strip())
    return ''


text = pat_whole.sub(drop_whole, text)

# 2) 复合阴影里带 `0 0 Npx` 的，把该段摘掉，保留其余段
def strip_glow_segment(m):
    seg = m.group(0)
    if seg.strip().startswith('0 0 0 '):
        return seg  # 纯环，保留
    removed.append(seg.strip())
    return ''


# 匹配 ", 0 0 Npx rgb(...)" 或 "0 0 Npx rgb(...), "
pat_seg = re.compile(r',?\s*0 0 \d+px rgb\(var\(--[\w-]+\) / [\d.]+\)')
text = pat_seg.sub(strip_glow_segment, text)

# 3) 修掉可能残留的空段（", ," / 结尾逗号）
text = re.sub(r',\s*,', ',', text)
text = re.sub(r'box-shadow:\s*,', 'box-shadow:', text)
text = re.sub(r',\s*;', ';', text)

open(CSS, 'w', encoding='utf-8', newline='\n').write(text)

print(f'处理文件: {CSS}')
print(f'删除的发光段共 {len(removed)} 处：')
for r in removed:
    print('  -', r)
print()
print(f'行数 {lines_before} → {text.count(chr(10))}')
print()
left = re.findall(r'0 0 \d+px rgb\(', text)
print(f'残留 0 0 Npx 发光: {len(left)}')
