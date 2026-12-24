"""一次性把 global.css 的深色硬编码色值转成双主题 token 体系。

设计：
  * 亮色为默认（:root），深色保留为 :root[data-theme='dark'] 覆盖层；
  * 所有「往亮处提」的白透明 → rgb(var(--elev-rgb) / α)，亮色下自动变成压暗；
  * 琥珀族 → rgb(var(--accent-rgb) / α)，亮色下自动变成 teal；
  * 语义色（红/琥珀警告/绿/青）各自一组 rgb 变量；
  * 一次性硬编码 hex 按语义归类映射。

只改 CSS 文本，不改选择器结构。运行后需人工 review diff。
"""
import os
import re
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))

report = []


def sub(text, pattern, repl, label, expect=None):
    new, n = re.subn(pattern, repl, text)
    report.append((label, n, expect))
    return new


def main():
    text = open(CSS, encoding='utf-8').read()
    orig = text

    # ---------------------------------------------------------------- 1. token 块
    old_root_start = text.index(':root {')
    old_root_end = text.index('}', text.index('--focus-color')) + 1
    new_root = """:root {
  /* ---- 主题模式：亮色为默认，深色用 [data-theme='dark'] 覆盖 ---- */
  color-scheme: light;

  /* ---- 框架面（页面底 / 卡片 / 内嵌 / 轨道）---- */
  --shell: #E8EDF3;
  --bg: var(--shell);
  --surface-1: #FFFFFF;
  --surface-2: #F7F9FC;
  --surface-3: #EDF1F6;

  /* ---- 描边 ---- */
  --line: #D9E1EA;
  --line-1: #E4E9F0;
  --line-2: #CFD8E3;

  /* ---- 文字 ---- */
  --ink: #0F172A;
  --ink-2: #475569;
  --ink-3: #5A6675;
  --ink-4: #7C8798;

  /* ---- 交互色（唯一）：teal ---- */
  --accent: #0F766E;
  --accent-hi: #115E59;
  --accent-soft: rgb(var(--accent-rgb) / 0.10);
  --accent-line: rgb(var(--accent-rgb) / 0.28);
  --accent-ink: #FFFFFF;
  --accent-rgb: 15 118 110;

  /* ---- 品牌色：只用于 logo 与「重庆三期」徽标 ---- */
  --brand: #B45309;
  --brand-soft: rgb(var(--brand-rgb) / 0.10);
  --brand-line: rgb(var(--brand-rgb) / 0.26);
  --brand-rgb: 180 83 9;

  /* ---- 语义色（只表意，不参与交互态）---- */
  --red: #B91C1C;
  --red-deep: #991B1B;
  --red-rgb: 185 28 28;
  --warning: #B45309;
  --warning-rgb: 180 83 9;
  --green: #15803D;
  --green-rgb: 21 128 61;
  --cyan: #1D4ED8;
  --cyan-rgb: 29 78 216;
  --blue: #1D4ED8;
  --blue-rgb: 29 78 216;

  /* ---- 方向性变量：深色下白=提亮，亮色下深=压暗 ---- */
  --elev-rgb: 15 23 42;
  --sunken-rgb: 15 23 42;
  --inset-hi: #FFFFFF;

  /* ---- 阴影（亮色用低 alpha 中性投影）---- */
  --shadow-1: 0 1px 2px rgb(15 23 42 / 0.04), 0 8px 24px -14px rgb(15 23 42 / 0.18);
  --shadow-2: 0 2px 6px rgb(15 23 42 / 0.06), 0 18px 40px -20px rgb(15 23 42 / 0.26);
  --shadow-pop: 0 8px 28px -10px rgb(15 23 42 / 0.22);

  --font-ui: 'Manrope Variable', 'Noto Sans SC Variable', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
  --font-cn: 'Noto Sans SC Variable', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif;
  --font-display: 'Barlow Condensed', 'Arial Narrow', 'Noto Sans SC Variable', sans-serif;
  --font-mono: 'JetBrains Mono Variable', 'Cascadia Code', Consolas, monospace;
  --radius: 12px;
  --radius-s: 8px;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --focus-color: var(--accent);

  /* ---- 框架尺寸（改这里即改全局）---- */
  --top-h: 56px;
  --bot-h: 40px;
  --rail-l-w: 264px;
  --rail-r-w: 340px;
  --frame-pad: 10px;
  --canvas-pad: 8px;
}

/* ==========================================================================
   深色主题：保留原有黄昏视口观感，切 [data-theme='dark'] 即整体回退
   ========================================================================== */
:root[data-theme='dark'] {
  color-scheme: dark;

  --shell: #07090b;
  --bg: var(--shell);
  --surface-1: linear-gradient(155deg, rgb(21 25 30 / 0.97), rgb(11 14 17 / 0.96));
  --surface-2: linear-gradient(160deg, rgb(21 25 30 / 0.98), rgb(11 14 17 / 0.97));
  --surface-3: rgb(14 17 21 / 0.94);

  --line: rgb(255 255 255 / 0.085);
  --line-1: rgb(255 255 255 / 0.07);
  --line-2: rgb(255 255 255 / 0.12);

  --ink: #f1ece3;
  --ink-2: #bdb8ae;
  --ink-3: #8a867e;
  --ink-4: #8a867e;

  --accent: #f0a13c;
  --accent-hi: #ffc46e;
  --accent-soft: rgb(var(--accent-rgb) / 0.14);
  --accent-line: rgb(var(--accent-rgb) / 0.28);
  --accent-ink: #1a1207;
  --accent-rgb: 240 161 60;

  --brand: #f0a13c;
  --brand-soft: rgb(var(--brand-rgb) / 0.14);
  --brand-line: rgb(var(--brand-rgb) / 0.26);
  --brand-rgb: 240 161 60;

  --red: #ff5f4c;
  --red-deep: #ff4630;
  --red-rgb: 255 95 76;
  --warning: #ffb648;
  --warning-rgb: 255 182 72;
  --green: #6be4b1;
  --green-rgb: 107 228 177;
  --cyan: #76cde8;
  --cyan-rgb: 118 205 232;
  --blue: #86a8ff;
  --blue-rgb: 134 168 255;

  --elev-rgb: 255 255 255;
  --sunken-rgb: 0 0 0;
  --inset-hi: rgb(255 255 255 / 0.05);

  --shadow-1: 0 12px 32px -8px rgb(0 0 0 / 0.55);
  --shadow-2: 0 18px 40px -12px rgb(0 0 0 / 0.55);
  --shadow-pop: 0 12px 28px rgb(0 0 0 / 0.45);
}"""
    text = text[:old_root_start] + new_root + text[old_root_end:]

    # ------------------------------------------------- 2. inset 顶部高光（先于白透明处理）
    text = sub(text,
               r'inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*[\d.]+\)',
               'inset 0 1px 0 var(--inset-hi)',
               'inset 顶部高光 → --inset-hi')

    # ------------------------------------------------- 3. 白透明 → elev
    text = sub(text,
               r'rgba\(255,\s*255,\s*255,\s*([\d.]+)\)',
               r'rgb(var(--elev-rgb) / \1)',
               'rgba(255,255,255,α) → elev-rgb')

    # ------------------------------------------------- 4. 琥珀族 → accent
    text = sub(text,
               r'rgba\(240,\s*161,\s*60,\s*([\d.]+)\)',
               r'rgb(var(--accent-rgb) / \1)',
               'rgba(240,161,60,α) → accent-rgb')

    # ------------------------------------------------- 5. 警告琥珀 → warning
    text = sub(text, r'rgba\(255,\s*182,\s*72,\s*([\d.]+)\)', r'rgb(var(--warning-rgb) / \1)',
               'rgba(255,182,72,α) → warning-rgb')
    text = sub(text, r'rgba\(255,\s*176,\s*66,\s*([\d.]+)\)', r'rgb(var(--warning-rgb) / \1)',
               'rgba(255,176,66,α) → warning-rgb')

    # ------------------------------------------------- 6. 红族
    for pat in (r'rgba\(255,\s*95,\s*76,\s*([\d.]+)\)',
                r'rgba\(255,\s*70,\s*48,\s*([\d.]+)\)',
                r'rgba\(255,\s*78,\s*56,\s*([\d.]+)\)',
                r'rgba\(255,\s*92,\s*72,\s*([\d.]+)\)',
                r'rgba\(255,\s*79,\s*58,\s*([\d.]+)\)',
                r'rgba\(255,\s*111,\s*88,\s*([\d.]+)\)'):
        text = sub(text, pat, r'rgb(var(--red-rgb) / \1)', 'red 族 rgba → red-rgb')

    # ------------------------------------------------- 7. 绿族 / 青族
    text = sub(text, r'rgba\(107,\s*228,\s*177,\s*([\d.]+)\)', r'rgb(var(--green-rgb) / \1)',
               'rgba(107,228,177,α) → green-rgb')
    for pat in (r'rgba\(118,\s*205,\s*232,\s*([\d.]+)\)',
                r'rgba\(102,\s*196,\s*238,\s*([\d.]+)\)'):
        text = sub(text, pat, r'rgb(var(--cyan-rgb) / \1)', 'cyan 族 rgba → cyan-rgb')

    # ------------------------------------------------- 8. 黑色填充底（7 处）改实体面
    black_fill = {
        'background: rgb(0 0 0 / 0.22);': 'background: var(--surface-3);',
        'background: rgba(0, 0, 0, 0.22);': 'background: var(--surface-3);',
        'background: rgba(0, 0, 0, 0.2);': 'background: var(--surface-3);',
        'background: rgba(0, 0, 0, 0.13);': 'background: var(--surface-2);',
        'background: rgba(0, 0, 0, 0.16);': 'background: var(--surface-2);',
        'background: rgba(0, 0, 0, 0.18);': 'background: var(--surface-3);',
        'background: rgba(0, 0, 0, 0.3);': 'background: var(--surface-3);',
    }
    for k, v in black_fill.items():
        if k in text:
            text = text.replace(k, v)
            report.append((f'黑色填充底 {k} → {v}', text.count(v), None))

    # ------------------------------------------------- 9. 深色实底浮层 → 亮色面
    solid_dark = {
        # .topnav 胶囊底
        'background: rgba(11, 14, 18, 0.56);': 'background: var(--surface-1);',
        'background: rgb(11 14 18 / 0.56);': 'background: var(--surface-1);',
        # .focus-chip
        'background: rgba(11, 14, 18, 0.94);': 'background: var(--surface-1);',
        # .link-strip:hover
        'background: rgba(22, 26, 31, 0.98);': 'background: var(--surface-2);',
        # .toast
        'background: rgba(13, 16, 20, 0.97);': 'background: var(--surface-1);',
        # .hover-tip / .alarm-pin__card 保留深色（压在 3D 上）
        # .demo-pop
        'background: linear-gradient(165deg, rgba(24, 26, 29, 0.97), rgba(11, 13, 16, 0.97));':
            'background: var(--surface-1);',
        # .overlay-backdrop
        'background: rgba(3, 5, 7, 0.62);': 'background: rgb(15 23 42 / 0.42);',
        # .boot-error-backdrop
        'background: rgba(5, 7, 9, 0.92);': 'background: rgb(15 23 42 / 0.55);',
        # .boot-error-card
        'background: linear-gradient(160deg, rgba(24, 20, 20, 0.96), rgba(11, 12, 14, 0.96));':
            'background: var(--surface-1);',
    }
    for k, v in solid_dark.items():
        if k in text:
            n = text.count(k)
            text = text.replace(k, v)
            report.append((f'深色实底 → {v}', n, None))

    # ------------------------------------------------- 10. 一次性 hex → 语义 token
    hex_map = {
        # token 自身（旧值残留）
        '#f0a13c': 'var(--accent)',
        '#ffc46e': 'var(--accent-hi)',
        '#ff5f4c': 'var(--red)',
        '#ff4630': 'var(--red-deep)',
        '#ffb648': 'var(--warning)',
        '#6be4b1': 'var(--green)',
        '#76cde8': 'var(--cyan)',
        '#86a8ff': 'var(--blue)',
        '#f1ece3': 'var(--ink)',
        '#bdb8ae': 'var(--ink-2)',
        '#8a867e': 'var(--ink-3)',
        '#07090b': 'var(--shell)',

        # 琥珀实心块 + 深字
        '#f7b255': 'var(--accent)',
        '#e99a33': 'var(--accent)',
        '#f7b658': 'var(--accent)',
        '#f8b659': 'var(--accent-hi)',
        '#ffc06b': 'var(--accent-hi)',
        '#b97526': 'var(--accent)',
        '#1a1207': 'var(--accent-ink)',
        '#1b1308': 'var(--accent-ink)',
        '#221706': 'var(--accent-ink)',
        '#26190a': 'var(--accent-ink)',

        # 状态文字（深色下的浅色 → 亮色下的深色）
        '#ffb7ad': 'var(--red)',
        '#ffd8d1': 'var(--red)',
        '#ffd0c8': 'var(--red)',
        '#ffad9f': 'var(--red)',
        '#ffb4a7': 'var(--red)',
        '#ffb5a8': 'var(--red)',
        '#ffb6ab': 'var(--red)',
        '#ff8f7f': 'var(--red)',
        '#ffb1a4': 'var(--red)',
        '#ff988a': 'var(--red)',
        '#ffd3cc': 'var(--red)',

        '#ffe1b2': 'var(--warning)',
        '#ffe1ad': 'var(--warning)',
        '#ffe2b3': 'var(--warning)',
        '#ffe1b1': 'var(--warning)',
        '#ffe1b0': 'var(--warning)',
        '#ffe0ad': 'var(--warning)',
        '#ffe2b4': 'var(--warning)',
        '#ffe4be': 'var(--warning)',
        '#ffcc8d': 'var(--warning)',
        '#fff3df': 'var(--warning)',
        '#f7e4c9': 'var(--warning)',

        '#b6f3da': 'var(--green)',
        '#c9f4e2': 'var(--green)',
        '#baf4dd': 'var(--green)',
        '#b8f4dc': 'var(--green)',
        '#a6f2d1': 'var(--green)',
        '#a9eed1': 'var(--green)',
        '#d5f7e8': 'var(--green)',
        '#eafaf2': 'var(--ink)',

        '#c6ecff': 'var(--cyan)',
        '#c4edff': 'var(--cyan)',
        '#c2ecff': 'var(--cyan)',
        '#c3edff': 'var(--cyan)',
        '#cce7ff': 'var(--cyan)',
        '#a7c7e7': 'var(--cyan)',

        # 深色底上的近白文字
        '#fff9ef': 'var(--ink)',
        '#fff7ec': 'var(--ink)',
        '#fbf6ec': 'var(--ink)',
        '#f6f1e7': 'var(--ink)',
        '#f5f1e8': 'var(--ink)',
        '#b9b4ac': 'var(--ink-3)',

        # 原生控件 / 表头深底
        '#11151a': 'var(--surface-2)',
        '#12161a': 'var(--surface-1)',

        # 设备类型色（六类可辨，亮底压深）
        '#97a9d9': '#3B4E8C',
        '#d8a878': '#8A5A22',
        '#d9bc7d': '#7A6414',
        '#7fb0c2': '#1F6A78',
        '#a89fd6': '#5B4A9E',
        '#adb8c4': '#5A6773',
    }
    for k, v in hex_map.items():
        pat = re.compile(re.escape(k), re.I)
        text, n = pat.subn(v, text)
        if n:
            report.append((f'{k} → {v}', n, None))

    # 设备类型底：rgba 深色族 → accent-tint 风格（用同色相低 alpha）
    type_bgs = {
        r'rgba\(112,\s*136,\s*202,\s*([\d.]+)\)': r'rgb(59 78 140 / 0.10)',
        r'rgba\(214,\s*158,\s*96,\s*([\d.]+)\)': r'rgb(138 90 34 / 0.10)',
        r'rgba\(214,\s*182,\s*102,\s*([\d.]+)\)': r'rgb(122 100 20 / 0.10)',
        r'rgba\(106,\s*166,\s*190,\s*([\d.]+)\)': r'rgb(31 106 120 / 0.10)',
        r'rgba\(150,\s*134,\s*214,\s*([\d.]+)\)': r'rgb(91 74 158 / 0.10)',
        r'rgba\(168,\s*182,\s*196,\s*([\d.]+)\)': r'rgb(90 103 115 / 0.10)',
    }
    for pat, repl in type_bgs.items():
        text = sub(text, pat, repl, '设备类型底 → 同色相低 alpha')

    # ------------------------------------------------- 11. 其余 rgba(0,0,0,α) 全是阴影，降 alpha（亮色不刺眼）
    def soften_shadow(m):
        a = float(m.group(1))
        return f'rgb(15 23 42 / {round(min(a, 0.30) * 0.55, 3)})'
    text, n = re.subn(r'rgba\(0,\s*0,\s*0,\s*(0\.[\d]+)\)', soften_shadow, text)
    report.append(('rgba(0,0,0,α) 阴影 → 中性低 alpha', n, None))

    open(CSS, 'w', encoding='utf-8', newline='\n').write(text)

    print(f'写入 {CSS}')
    print(f'字节: {len(orig)} → {len(text)}')
    print()
    print(f"{'规则':<58}{'命中':>6}")
    print('-' * 66)
    for label, n, _ in report:
        print(f'{label:<58}{n:>6}')

    # 残留检查
    print()
    print('=' * 66)
    print('残留检查（应为 0，除注释与本脚本说明）')
    print('=' * 66)
    checks = {
        'rgba(240, 161, 60': r'rgba\(240,\s*161,\s*60',
        'rgba(255, 255, 255': r'rgba\(255,\s*255,\s*255',
        'rgba(0, 0, 0': r'rgba\(0,\s*0,\s*0',
        '#f0a13c': r'#f0a13c',
        '#07090b': r'#07090b',
    }
    bad = False
    for name, pat in checks.items():
        n = len(re.findall(pat, text, re.I))
        print(f'  {name:<22} {n}')
        if n:
            bad = True
    print('  → ' + ('仍有残留，需人工处理' if bad else 'clean'))


if __name__ == '__main__':
    main()
