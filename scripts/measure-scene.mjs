// 只读测量：统计场景各顶层组的网格/实例/三角面占比，用于评估"砍掉建筑构件"的收益。
import { chromium } from 'playwright';
import fs from 'node:fs';

const candidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const exe = candidates.find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(1500);

const report = await page.evaluate(() => {
  const scene = window.__twinDebug.getScene();
  const rows = [];
  const tri = (g) => (g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0);
  const walk = (o, acc) => {
    if (o.isMesh) {
      acc.meshes += 1;
      const inst = o.isInstancedMesh ? o.count : 1;
      acc.instances += inst;
      acc.geo += tri(o.geometry);
      acc.tris += tri(o.geometry) * inst;
    }
    for (const c of o.children) walk(c, acc);
  };
  for (const top of scene.children) {
    const acc = { name: top.name || top.type, meshes: 0, instances: 0, geo: 0, tris: 0 };
    walk(top, acc);
    if (acc.meshes) rows.push(acc);
  }
  // hall 内部拆分
  const hall = scene.getObjectByName('hall');
  const hallParts = [];
  if (hall) {
    for (const c of hall.children) {
      const acc = { name: c.name || c.type, meshes: 0, instances: 0, geo: 0, tris: 0 };
      walk(c, acc);
      if (acc.meshes) hallParts.push(acc);
    }
    // 顶层直接挂的 mesh 名字聚合
    const byName = new Map();
    for (const c of hall.children) {
      if (!c.isMesh) continue;
      const k = c.name || '(unnamed)';
      const cur = byName.get(k) || { name: k, meshes: 0, instances: 0, geo: 0, tris: 0 };
      cur.meshes += 1; cur.instances += c.isInstancedMesh ? c.count : 1;
      cur.geo += tri(c.geometry); cur.tris += tri(c.geometry) * (c.isInstancedMesh ? c.count : 1);
      byName.set(k, cur);
    }
    hallParts.push(...byName.values());
  }
  return { rows, hallParts };
});

const fmt = (r) => `${r.name.padEnd(26)} meshes=${String(r.meshes).padStart(4)} inst=${String(r.instances).padStart(7)} tris=${(r.tris / 1e6).toFixed(2)}M`;
console.log('--- 顶层组 ---');
for (const r of report.rows.sort((a, b) => b.tris - a.tris)) console.log(fmt(r));
console.log('--- hall 分部 ---');
for (const r of report.hallParts.sort((a, b) => b.tris - a.tris)) console.log(fmt(r));
await browser.close();
