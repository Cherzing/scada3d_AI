"""列出 var(--amber*) / var(--focus-color) 的全部消费点，按选择器归类。

只读脚本。输出用于「冷青改造」的影响面清单。
"""
import json
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))


def find_selector(lines, idx):
    depth = 0
    for i in range(idx, -1, -1):
        depth += lines[i].count('}') - lines[i].count('{')
        if '{' in lines[i] and depth <= 0:
            return lines[i].split('{')[0].strip() or '(multi-line)'
    return '(root)'


def main():
    lines = open(CSS, encoding='utf-8').read().split('\n')
    pats = {
        'amber': re.compile(r'var\(--amber\b'),
        'amber-hi': re.compile(r'var\(--amber-hi\)'),
        'amber-soft': re.compile(r'var\(--amber-soft\)'),
        'focus': re.compile(r'var\(--focus-color\)'),
        'warning': re.compile(r'var\(--warning\)'),
    }
    groups = {k: [] for k in pats}
    for i, line in enumerate(lines):
        for k, p in pats.items():
            if p.search(line):
                groups[k].append({
                    'line': i + 1,
                    'selector': find_selector(lines, i),
                    'text': line.strip(),
                })

    for k in groups:
        print('=' * 100)
        print(f'var(--{k})   —— {len(groups[k])} 处')
        print('=' * 100)
        for h in groups[k]:
            print(f"  L{h['line']:<5} {h['selector'][:42]:<44} {h['text'][:62]}")
        print()

    total = sum(len(v) for v in groups.values())
    print(f'合计 {total} 处')
    out = os.path.join(BASE, 'token-consumers.json')
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump({k: v for k, v in groups.items()}, fh, ensure_ascii=False, indent=2)
    print(f'JSON -> {out}')


if __name__ == '__main__':
    main()
