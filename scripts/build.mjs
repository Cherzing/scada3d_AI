#!/usr/bin/env node
/**
 * 一键构建：类型检查 → Vite 前端 → esbuild 服务端 bundle。
 * 将临时目录指向项目内，避免部分 Windows 环境的 %TEMP% 权限/占用导致 esbuild 失败。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { build as esbuild } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const tmp = path.join(root, '.tmp');
fs.mkdirSync(tmp, { recursive: true });
process.env.TEMP = tmp;
process.env.TMP = tmp;

const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
for (const project of ['tsconfig.json', 'server/tsconfig.json']) {
  console.log(`\n[build] typecheck ${project}`);
  const r = spawnSync(process.execPath, [tsc, '-p', project, '--noEmit'], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

console.log('\n[build] vite build');
await viteBuild({ root });

console.log('\n[build] esbuild server');
await esbuild({
  entryPoints: [path.join(root, 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  outfile: path.join(root, 'server', 'dist', 'index.js'),
  sourcemap: false,
  logLevel: 'info',
});
console.log('\n[build] done');
