import { chromium } from 'playwright';
import fs from 'node:fs';

const candidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const exe = candidates.find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(2500);

// 1) 分组三角形统计（全部可见）
const groups = await page.evaluate(() => {
  const scene = window.__twinDebug.getScene();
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
  const rows = [];
  for (const top of scene.children) {
    if (top.name === 'alarm-fx') continue;
    const acc = { name: top.name || top.type, meshes: 0, instances: 0, geo: 0, tris: 0 };
    walk(top, acc);
    if (acc.meshes) rows.push(acc);
  }
  // equipment 内部细分
  const eq = scene.getObjectByName('equipment');
  const eqParts = [];
  if (eq) {
    for (const c of eq.children) {
      const acc = { name: c.name || c.type, meshes: 0, instances: 0, tris: 0 };
      walk(c, acc);
      if (acc.meshes) eqParts.push(acc);
    }
  }
  const hall = scene.getObjectByName('hall');
  const hallParts = [];
  if (hall) {
    for (const c of hall.children) {
      const acc = { name: c.name || c.type, meshes: 0, instances: 0, tris: 0 };
      walk(c, acc);
      if (acc.meshes) hallParts.push(acc);
    }
  }
  return { rows, eqParts, hallParts };
});
const fmt = (r) => `${r.name.padEnd(22)} meshes=${String(r.meshes).padStart(4)} inst=${String(r.instances).padStart(7)} tris=${(r.tris / 1e6).toFixed(2)}M`;
console.log('==== 顶层组 ====');
for (const r of groups.rows) console.log(fmt(r));
console.log('==== equipment 细分 ====');
for (const r of groups.eqParts) if (r.tris > 1000) console.log(fmt(r));
console.log('==== hall 细分 ====');
for (const r of groups.hallParts) if (r.tris > 100) console.log(fmt(r));

// 2) 分组开关后的 FPS / 三角形
const fps = async (label) => {
  const r = await page.evaluate(async () => {
    const t0 = performance.now();
    let n = 0;
    await new Promise((res) => {
      const loop = () => {
        n++;
        if (performance.now() - t0 > 4000) return res();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    return { frames: n, secs: (performance.now() - t0) / 1000, stats: window.__twinDebug.stats(), profile: window.__twinDebug.profile() };
  });
  console.log(
    label.padEnd(28),
    'fps=', (r.frames / r.secs).toFixed(1).padStart(5),
    'draw=', String(r.stats.calls).padStart(4),
    'tris=', (r.stats.triangles / 1e6).toFixed(2) + 'M',
    'inst=', r.profile.instances,
  );
};

await page.evaluate(() => {
  window.__twinDebug.setCamera([173, 62, 196], [16, 8, 18], 44);
  const s = window.__twinDebug.getScene();
  window.__grp = {
    hall: s.getObjectByName('hall'),
    racks: s.getObjectByName('racks'),
    loads: s.getObjectByName('loads'),
    conveyors: s.getObjectByName('conveyors'),
    equipment: s.getObjectByName('equipment'),
    props: s.getObjectByName('props'),
  };
});
await page.waitForTimeout(1500);
await fps('baseline(全部)');
const toggles = [
  ['关 hall(建筑)', ['hall']],
  ['关 loads(货位托盘)', ['loads']],
  ['关 conveyors(输送线)', ['conveyors']],
  ['关 equipment(设备)', ['equipment']],
  ['关 props', ['props']],
  ['只留 racks+loads', ['hall', 'conveyors', 'equipment', 'props']],
  ['只留 racks', ['hall', 'conveyors', 'equipment', 'props', 'loads']],
];
for (const [label, keys] of toggles) {
  await page.evaluate((keys) => {
    for (const k of Object.keys(window.__grp)) window.__grp[k].visible = !keys.includes(k);
  }, keys);
  await page.waitForTimeout(900);
  await fps(label);
}
await page.evaluate(() => {
  for (const k of Object.keys(window.__grp)) window.__grp[k].visible = true;
});

await browser.close();
