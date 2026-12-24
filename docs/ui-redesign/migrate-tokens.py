"""把旧 --amber* token 引用接到新体系上。

规则：
  1) .brand__phase 的三行（color/background/border）→ --brand*，保留暖琥珀品牌识别；
  2) 其余 var(--amber) → var(--accent)，var(--amber-hi) → var(--accent-hi)，
     var(--amber-soft) → var(--accent-soft)；
  3) 检查是否还有 --amber 残留（应为 0）。
"""
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))

BRAND_BLOCK = """.brand__phase {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: var(--brand);
  background: var(--brand-soft);
  border: 1px solid var(--brand-line);
  padding: 2px 5px;
  border-radius: 4px;
  transform: translateY(-2px);
}"""

text = open(CSS, encoding='utf-8').read()

# 1) 先精确替换 .brand__phase 整块（跨行）
m = re.search(r'\.brand__phase \{[^}]*\}', text)
if not m:
    raise SystemExit('未找到 .brand__phase 规则块')
print('原 .brand__phase:')
print(m.group(0))
text = text[:m.start()] + BRAND_BLOCK + text[m.end():]
print('\n新 .brand__phase 已写入（品牌琥珀保留）')

# 2) 其余 amber → accent
n1 = len(re.findall(r'var\(--amber-hi\)', text))
text = text.replace('var(--amber-hi)', 'var(--accent-hi)')
n2 = len(re.findall(r'var\(--amber-soft\)', text))
text = text.replace('var(--amber-soft)', 'var(--accent-soft)')
n3 = len(re.findall(r'var\(--amber\)', text))
text = text.replace('var(--amber)', 'var(--accent)')

open(CSS, 'w', encoding='utf-8', newline='\n').write(text)

print(f'\nvar(--amber-hi)  → var(--accent-hi)   {n1} 处')
print(f'var(--amber-soft)→ var(--accent-soft) {n2} 处')
print(f'var(--amber)     → var(--accent)      {n3} 处')

left = re.findall(r'var\(--amber[^)]*\)', text)
print(f'\n残留 --amber 引用: {len(left)} {left[:5]}')
