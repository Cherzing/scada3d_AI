"""把 global.css 里每一处「琥珀族」颜色定位到它的选择器与属性，输出改色清单底稿。

用法：python amber-map.py            -> 打印分类明细
      python amber-map.py --json     -> 只输出 JSON
只读脚本，不修改任何文件。
"""
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))

# 琥珀族：accent amber + 它的高亮/加深/前景/描边变体
AMBER_TOKENS = [
    '--amber', '--amber-hi', '--amber-soft',
]
AMBER_HEX = [
    '#f0a13c', '#ffc46e', '#f7b658', '#f8b659', '#e99a33', '#ffd08a', '#e99631',
    '#f7b255', '#ffc06b', '#b97526', '#f2a33a', '#ffc067', '#e9952c', '#f5c878',
    '#f5b94f', '#1a1207', '#1b1308', '#221706', '#26190a', '#f7e4c9', '#ffe4be',
]
AMBER_RGBA = [
    'rgba(240, 161, 60', 'rgba(240,161,60',
    'rgba(255, 196, 110', 'rgba(255,196,110',
    'rgba(255, 176, 66', 'rgba(255,176,66',
]
# 警告琥珀（语义色，不属于 accent）
WARN_RGBA = ['rgba(255, 182, 72', 'rgba(255,182,72']


def find_selector(lines, idx):
    """向上找最近的 '{' 所在规则的选择器（简单但够用：CSS 是本文件唯一的块结构）。"""
    depth = 0
    for i in range(idx, -1, -1):
        line = lines[i]
        depth += line.count('}') - line.count('{')
        if '{' in line and depth <= 0:
            sel = line.split('{')[0].strip()
            # 处理跨行选择器
            j = i - 1
            while not sel and j >= 0:
                sel = lines[j].strip() + ' ' + sel
                j -= 1
            return sel.strip() or '(unknown)'
    return '(root)'


def main():
    with open(CSS, encoding='utf-8') as fh:
        lines = fh.read().split('\n')

    hits = []
    for i, line in enumerate(lines):
        low = line.lower()
        kind = None
        token = None
        for t in AMBER_TOKENS:
            if t in line:
                kind, token = 'token', t
                break
        if kind is None:
            for t in AMBER_RGBA:
                if t.lower() in low:
                    kind, token = 'rgba', t
                    break
        if kind is None:
            for t in AMBER_HEX:
                if t in low:
                    kind, token = 'hex', t
                    break
        warn = None
        for t in WARN_RGBA:
            if t in low:
                warn = t
                break
        if kind is None and warn is None:
            continue
        hits.append({
            'line': i + 1,
            'selector': find_selector(lines, i),
            'text': line.strip(),
            'kind': kind or 'warn-amber',
            'token': token or warn,
            'is_warn': warn is not None,
        })

    # 分类
    def bucket(h):
        s = h['selector']
        t = h['text']
        if h['is_warn']:
            return 'W 警告琥珀(语义,保留琥珀但压深)'
        if h['line'] <= 45:
            return 'T token 定义'
        if '.brand' in s or 'logo' in s.lower():
            return 'B 品牌(保留琥珀)'
        if 'focus' in t or 'focus-visible' in s:
            return 'F 焦点环(→accent)'
        if 'fleet-bar' in s or 'ops-ring' in s or 'ring' in s.lower():
            return 'P 进度/度量(→accent)'
        if 'is-active' in s or 'is-open' in s or 'is-selected' in s or 'checked' in s:
            return 'S 选中态(→accent)'
        if 'btn' in s or 'badge' in s or 'demo' in s or 'chip' in s:
            return 'C CTA/徽标(→accent 或语义)'
        if 'border' in t or 'outline' in t or 'shadow' in t or 'background' in t:
            return 'D 描边/底/光(→accent 或中性)'
        return 'O 其他'

    from collections import Counter, defaultdict
    grouped = defaultdict(list)
    for h in hits:
        h['bucket'] = bucket(h)
        grouped[h['bucket']].append(h)

    if '--json' in sys.argv:
        print(json.dumps({'total': len(hits), 'hits': hits}, ensure_ascii=False, indent=2))
        return

    print(f'文件: {CSS}')
    print(f'命中总数: {len(hits)}')
    print()
    for b in sorted(grouped):
        rows = grouped[b]
        print('=' * 110)
        print(f'{b}   —— {len(rows)} 处')
        print('=' * 110)
        for h in rows:
            print(f"  L{h['line']:<5} {h['selector'][:44]:<46} {h['text'][:70]}")
        print()

    print('=' * 110)
    print('按 kind 汇总')
    print('=' * 110)
    for k, v in Counter(h['kind'] for h in hits).items():
        print(f'  {k:<12} {v}')

    out = os.path.join(BASE, 'amber-map.json')
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump({'total': len(hits), 'hits': hits,
                   'buckets': {k: len(v) for k, v in grouped.items()}}, fh,
                  ensure_ascii=False, indent=2)
    print(f'\nJSON 已写入 {out}')


if __name__ == '__main__':
    main()
