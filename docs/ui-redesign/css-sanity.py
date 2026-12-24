"""CSS 语法健全性检查：括号平衡、空声明、连续分号、未闭合规则。只读。"""
import os
import re

BASE = os.path.dirname(os.path.abspath(__file__))
CSS = os.path.abspath(os.path.join(BASE, '..', '..', 'src', 'styles', 'global.css'))
t = open(CSS, encoding='utf-8').read()

print(f'文件: {CSS}')
print(f'字符数: {len(t)}  行数: {t.count(chr(10)) + 1}')
print()

# 去掉注释再查括号（注释里可能有花括号）
stripped = re.sub(r'/\*.*?\*/', '', t, flags=re.S)
print(f'花括号: {{ {stripped.count("{")}  }} {stripped.count("}")}  → {"平衡" if stripped.count("{") == stripped.count("}") else "不平衡"}')
print(f'圆括号: ( {stripped.count("(")}  ) {stripped.count(")")}  → {"平衡" if stripped.count("(") == stripped.count(")") else "不平衡"}')
print()

bad_decl = re.findall(r'([a-z-]+):\s*;', stripped)
print(f'空属性声明  : {len(bad_decl)}  {bad_decl[:6]}')

double_semi = re.findall(r';\s*;', stripped)
print(f'连续分号    : {len(double_semi)}')

empty_rule = re.findall(r'([^{}\n][^{}]*?)\{\s*\}', stripped)
print(f'空规则块    : {len(empty_rule)}  {[e.strip() for e in empty_rule[:6]]}')

# 属性名合法性（粗略）：冒号前应是标识符或自定义属性
odd = re.findall(r'(?m)^\s*([^:\s{};]{0,3}):\s', stripped)
print(f'可疑短属性名: {len(odd)}  {odd[:6]}')

# 变量定义与引用
# 定义侧必须排除 BEM 修饰符：`.flow-node--blue::before` / `.btn--primary:hover` 里
# 的 `--blue:` `--primary:` 也是「--x 后紧跟冒号」，会被误判成自定义属性声明。
# 自定义属性前面只可能是行首、空白或 `{ ; ( ,`，绝不会是标识符字符或连字符。
defined = set(re.findall(r'(?<![\w-])(--[\w-]+)\s*:', stripped))
used = set(re.findall(r'var\((--[\w-]+)', stripped))
undefined = sorted(used - defined)
print()
print(f'已定义变量: {len(defined)}   被引用: {len(used)}')
print(f'引用但未定义: {len(undefined)}  {undefined}')
unused = sorted(defined - used)
print(f'定义但未引用: {len(unused)}  {unused[:14]}')
