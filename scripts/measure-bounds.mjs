import { chromium } from 'playwright';
import fs from 'node:fs';
const exe = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(1500);
const out = await page.evaluate(() => {
  const scene = window.__twinDebug.getScene();
  const res = {};
  for (const name of ['props', 'hall', 'racks', 'loads', 'conveyors', 'equipment']) {
    const g = scene.getObjectByName(name);
    if (!g) continue;
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9, minz = 1e9, maxz = -1e9;
    g.updateWorldMatrix(true, true);
    g.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      const inst = o.isInstancedMesh ? o.count : 1;
      const m = new (o.matrixWorld.constructor)();
      for (let i = 0; i < inst; i++) {
        if (o.isInstancedMesh) o.getMatrixAt(i, m); else m.identity();
        const mm = new (o.matrixWorld.constructor)().multiplyMatrices(o.matrixWorld, m);
        const corners = [
          [bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y, bb.max.z],
          [bb.min.x, bb.max.y, bb.max.z], [bb.max.x, bb.min.y, bb.min.z],
          [bb.min.x, bb.min.y, bb.max.z], [bb.max.x, bb.max.y, bb.min.z],
        ];
        for (const c of corners) {
          const v = { x: c[0], y: c[1], z: c[2] };
          const e = mm.elements;
          const x = e[0] * v.x + e[4] * v.y + e[8] * v.z + e[12];
          const y = e[1] * v.x + e[5] * v.y + e[9] * v.z + e[13];
          const z = e[2] * v.x + e[6] * v.y + e[10] * v.z + e[14];
          minx = Math.min(minx, x); maxx = Math.max(maxx, x);
          miny = Math.min(miny, y); maxy = Math.max(maxy, y);
          minz = Math.min(minz, z); maxz = Math.max(maxz, z);
        }
      }
    });
    res[name] = { x: [+minx.toFixed(1), +maxx.toFixed(1)], y: [+miny.toFixed(1), +maxy.toFixed(1)], z: [+minz.toFixed(1), +maxz.toFixed(1)] };
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
