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
  // 找 hall 里的 mesh，用 raycast 检查 y=6 / y=12 楼板是否穿过货架区
  const THREE = window.__THREE__ || null;
  let Raycaster = null;
  // 从已有对象偷造 Raycaster：用 scene.constructor? 不行；改用 mesh.raycast + 自己构造。
  // 简便法：遍历 hall 下的 mesh，判断其世界包围盒是否覆盖 ASRS 区域且 y≈6/12。
  const res = [];
  const hall = scene.getObjectByName('hall');
  const boxes = [];
  hall.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    // 世界矩阵
    const e = o.matrixWorld.elements;
    const pts = [];
    for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
      pts.push([e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]);
    }
    const wx = pts.map((p) => p[0]), wy = pts.map((p) => p[1]), wz = pts.map((p) => p[2]);
    boxes.push({
      name: o.name || o.parent?.name || '(unnamed)',
      inst: o.isInstancedMesh ? o.count : 1,
      x: [Math.min(...wx), Math.max(...wx)],
      y: [Math.min(...wy), Math.max(...wy)],
      z: [Math.min(...wz), Math.max(...wz)],
    });
  });
  // ASRS 区域：x 21.7..140.1, z 36.5..120.0, y 0..22.2
  const A = { x0: 21.7, x1: 140.1, z0: 36.5, z1: 120.0 };
  for (const b of boxes) {
    if (b.y[0] >= 3 && b.y[1] <= 15 && b.inst === 1) {
      const ovx = Math.max(0, Math.min(b.x[1], A.x1) - Math.max(b.x[0], A.x0));
      const ovz = Math.max(0, Math.min(b.z[1], A.z1) - Math.max(b.z[0], A.z0));
      if (ovx > 5 && ovz > 5) res.push({ ...b, overlap: [Math.round(ovx), Math.round(ovz)] });
    }
  }
  return { total: boxes.length, candidates: res };
});
console.log(JSON.stringify(out, null, 1).slice(0, 4000));
await browser.close();
