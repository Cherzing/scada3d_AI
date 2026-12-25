// 本地验证用构建脚本：直接调用 esbuild CLI（沙箱内 vite 的 config 加载会被 spawn EPERM 拦住）。
// 仅用于本机截图验证，不写入仓库产物（输出到 .tmp/）。
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync, copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const out = path.join(root, '.tmp', 'preview');
mkdirSync(out, { recursive: true });

const esbuild = path.join(root, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');

const args = [
  'src/main.tsx',
  '--bundle',
  `--outfile=${path.join(out, 'app.js')}`,
  '--format=esm',
  '--target=es2022',
  '--jsx=automatic',
  '--loader:.woff2=file',
  '--loader:.woff=file',
  '--loader:.ttf=file',
  '--loader:.glb=file',
  '--loader:.hdr=file',
  '--loader:.jpg=file',
  '--loader:.png=file',
  '--loader:.svg=file',
  '--asset-names=[name]-[hash]',
  '--alias:@=./src',
  '--alias:@shared=./shared',
  '--define:process.env.NODE_ENV="production"',
  '--minify',
  '--log-level=warning',
];
execFileSync(esbuild, args, { cwd: root, stdio: 'inherit' });

// esbuild 的 css 产物是 app.css（与 outfile 同名）
const cssSrc = path.join(out, 'app.css');
if (!existsSync(cssSrc)) throw new Error('缺少 app.css');
console.log('built app.js + app.css');

// 生成预览 html：直接指向后端 8787（server 已在跑，静态与 API 同源）
const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>preview · 恒安纸业</title>
<link rel="stylesheet" href="./app.css"/>
</head>
<body><div id="root"></div>
<script type="module" src="./app.js"></script>
</body></html>`;
writeFileSync(path.join(out, 'index.html'), html, 'utf8');

const files = readdirSync(out);
console.log(`preview 目录: ${out}  文件数 ${files.length}`);
