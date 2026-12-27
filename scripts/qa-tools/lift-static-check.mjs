import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('.tmp/lift-fix-qa');
fs.mkdirSync(outDir, { recursive: true });
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!edge) throw new Error('Edge executable not found');
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push('[console.error] ' + m.text()); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
const shot = async (name) => { const p = path.join(outDir, name); await page.screenshot({ path: p }); console.log('saved', p); };

// 默认使用已构建的 8787 静态页面；避免还在运行的旧 Vite 进程缓存修改前的布局。
const url = process.argv[2] || 'http://127.0.0.1:8787/?post=off&ao=off';
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForFunction(() => window.__twinnStore?.getState().wsStatus === 'live', null, { timeout: 30000 });
await page.waitForTimeout(1500);

const scene = await page.evaluate(() => {
  const found = [];
  window.__twinDebug.getScene().traverse((o) => {
    if (o.name === 'lift-carriage') {
      const sub = o.parent;
      const pos = sub.getWorldPosition(sub.position.clone());
      const box = new (o.position.constructor)();
      // 用几何 bounding box 的近量：记录模型静态分组位置、高度（从几何取）
      let minY = Infinity, maxY = -Infinity, nMesh = 0;
      sub.updateMatrixWorld(true);
      sub.traverse((m) => {
        if (!m.isMesh || !m.geometry) return; nMesh++;
        const posAttr = m.geometry.attributes.position;
        if (!posAttr) return;
        const tmp = new (o.position.constructor)();
        for (let i = 0; i < posAttr.count; i++) {
          tmp.fromBufferAttribute(posAttr, i).applyMatrix4(m.matrixWorld);
          if (tmp.y < minY) minY = tmp.y; if (tmp.y > maxY) maxY = tmp.y;
        }
      });
      found.push({
        name: sub.name, deviceId: sub.userData.deviceId, kind: sub.userData.kind,
        staticModel: !!sub.userData.staticModel, parent: sub.parent?.name,
        x: +pos.x.toFixed(3), y: +pos.y.toFixed(3), z: +pos.z.toFixed(3),
        minY: +minY.toFixed(3), maxY: +maxY.toFixed(3), nMesh,
        floorMarks: sub.userData.servedFloors, carriageY: +(o.getWorldPosition(o.position.clone()).y - pos.y).toFixed(3),
        _dummy: box.isVector3,
      });
    }
  });
  return found.sort((a, b) => b.z - a.z).map(({ _dummy, ...rest }) => rest);
});
console.log('scene lifts', JSON.stringify(scene));
check('exactly 2 lift static models in scene', scene.length === 2, `found ${scene.length}`);
check('old worst-placeholder D-LF02 absent', !scene.some((l) => l.deviceId === 'D-LF02' || Math.abs(l.x - 12.33) < 0.1));
check('wrong 3× continuous lifts at east end absent', !scene.some((l) => l.x > 200 || /^CL-2F-/.test(l.deviceId ?? '')));
for (const [i, id, z] of [[0, 'HT1', 116.712], [1, 'HT2', 39.641]]) {
  const l = scene[i] || {};
  check(`${id} at DWG 1F–3F entrance (5.28, ${z})`, l.name === `lift-${id}` && Math.abs(l.x - 5.28) < 0.01 && Math.abs(l.z - z) < 0.01 && Math.abs(l.y) < 0.01 && l.staticModel === true, JSON.stringify(l));
  check(`${id} spans three floor elevations (0→12+)`, l.minY <= 0.1 && l.maxY >= 12.5, `minY=${l.minY} maxY=${l.maxY}`);
  check(`${id} attached to props root for cross-floor visibility`, l.parent === 'props' && l.kind === 'lift');
}

// 真实 UI 楼层按钮逐层切换：HT1/HT2 在三层视图和全楼都必须仍可见（贯穿）。
const visibility = {};
for (const f of ['1F', '2F', '3F', 'all']) {
  if (f === 'all') await page.locator('.floor-row').filter({ hasText: 'ALL' }).first().click();
  else await page.locator('.floor-row').filter({ hasText: new RegExp(`^\\s*${f}`) }).first().click();
  await page.waitForTimeout(1100);
  visibility[f] = await page.evaluate(() => {
    const s = window.__twinDebug.getScene();
    const lifts = []; s.traverse((o) => { if (o.userData?.kind === 'lift') lifts.push({ id: o.userData.deviceId, vis: o.visible, ancestryVisible: (() => { let p = o, ok = true; while (p) { if (!p.visible) ok = false; p = p.parent; } return ok; })() }); });
    const fg = []; s.traverse((o) => { if (/^props-(1F|2F|3F)$/.test(o.name) || /^aux-(1F|2F|3F)$/.test(o.name)) fg.push([o.name, o.visible]); });
    return { floor: window.__twinnStore.getState().floorFilter, lifts, fg };
  });
  check(`${f} view keeps HT1/HT2 visible (through lift)`, visibility[f].floor === f && visibility[f].lifts.length === 2 && visibility[f].lifts.every((l) => l.vis && l.ancestryVisible), JSON.stringify(visibility[f].lifts));
}
check('floor filters still hide other floors props groups', ['1F', '2F', '3F'].every((f) => { const g = Object.fromEntries(visibility[f].fg); return g[`props-${f}`] === true && ['1F', '2F', '3F'].filter((x) => x !== f).every((x) => g[`props-${x}`] === false); }), JSON.stringify(visibility['1F'].fg));

// 2F 楼板在 HT1/HT2 处应留出井道贯通孔，不在提升机上方封一块实心板。
// 用 floorSlabOpen(): 取名为 floor-slab-top-2F 的 Mesh 的世界包围盒，验证与提升机占地范围相交的板块不存在（以中点/角/地块点采样）。
const slabs = await page.evaluate(() => {
  const s = window.__twinDebug.getScene(); const tops = [];
  s.updateMatrixWorld(true);
  s.traverse((o) => {
    if (o.name !== 'floor-slab-top-2F') return;
    const g = o.geometry; if (!g.attributes.position) return;
    const pos = g.attributes.position; const m = o.matrixWorld; const xs = [], zs = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      xs.push(m.elements[0] * x + m.elements[4] * y + m.elements[12]);
      zs.push(m.elements[2] * x + m.elements[6] * y + m.elements[14]);
    }
    tops.push({ minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) });
  });
  return tops;
});
const insideAny = (x, z) => slabs.some((r) => x > r.minX + 0.01 && x < r.maxX - 0.01 && z > r.minZ + 0.01 && z < r.maxZ - 0.01);
check('2F display floor open at both shafts', [39.641, 116.712].every((z) => !insideAny(5.28, z) && !insideAny(5.28 + 1.0, z) && !insideAny(5.28 - 1.0, z)), JSON.stringify(slabs.map((r)=>[+r.minX.toFixed(2),+r.minZ.toFixed(2),+r.maxX.toFixed(2),+r.maxZ.toFixed(2)])));
console.log('2F slab rects', JSON.stringify(slabs));

// 2F 相机特写：从西侧看 HT2、再从西侧看 HT1（UI 隐藏的纯场景）。
await page.locator('.floor-row').filter({ hasText: /^\s*2F/ }).first().click();
await page.waitForTimeout(1200);
await page.evaluate(() => window.__twinDebug.setUiVisible(false));
await page.evaluate(() => window.__twinDebug.setCamera([-24, 9, 40], [5.28, 6, 39.64], 43));
await page.waitForTimeout(1300);
const poseOf = () => page.evaluate(() => {
  // mergeStaticMeshes 已把静止载货台几何合入父组；用组/载货台/合并网格的 world matrix 校验真正静止。
  const s = window.__twinDebug.getScene(); let ht = null;
  s.traverse((o) => { if (o.name === 'lift-HT2') ht = o; });
  ht.updateMatrixWorld(true);
  const matrices = {};
  ht.traverse((o) => { matrices[o.name || o.uuid] = Array.from(o.matrixWorld.elements).map((x) => +x.toFixed(5)); });
  return { matrices, y: +ht.children.find((c) => c.name === 'lift-carriage')?.position.y.toFixed(5) };
});
const before = JSON.stringify(await poseOf());
await shot('02-HT2-three-floor-shaft.png');
await page.waitForTimeout(900);
const after = JSON.stringify(await poseOf());
check('HT2 static: carriage group and merged meshes do not move over time', before === after, before.slice(0, 260));
await shot('02-HT2-three-floor-shaft.png');
await page.waitForTimeout(900);
await page.evaluate(() => window.__twinDebug.setCamera([-24, 9, 117], [5.28, 6, 116.71], 43));
await page.waitForTimeout(1300);
await shot('03-HT1-three-floor-shaft.png');
await page.evaluate(() => window.__twinDebug.setCamera([-24, 10, 74], [5.28, 5.8, 78], 52));
await page.waitForTimeout(1300);
await shot('01-both-shafts-from-west.png');

// 恢复 UI，点击 HT2；确认面板“提升机 / HT2 / 1F–3F / 静态模型 · 未接数据”，不出现伪状态数值。
await page.evaluate(() => window.__twinDebug.setUiVisible(true));
await page.waitForTimeout(700);
await page.evaluate(() => window.__twinnStore.getState().selectDevice('HT2', { fromScene: false, kind: 'lift' }));
await page.waitForTimeout(3000);
const sel = await page.evaluate(() => ({ id: window.__twinnStore.getState().selectedDeviceId, kind: window.__twinnStore.getState().selectedDeviceKind, panel: document.querySelector('.device-panel')?.innerText ?? '', status: document.querySelector('.device-panel .device-status')?.textContent?.replace(/\s+/g, ' ').trim() ?? '', telemetryEmpty: document.querySelector('.device-panel .telemetry-empty')?.textContent?.replace(/\s+/g, ' ').trim() ?? '', hasLiveTelemetry: !!document.querySelector('.device-panel .telemetry') }));
console.log('panel state', JSON.stringify({ id: sel.id, kind: sel.kind, status: sel.status, telemetryEmpty: sel.telemetryEmpty }));
check('panel: HT2 kind lift, floors 1F–3F, static model no telemetry', sel.id === 'HT2' && sel.kind === 'lift' && sel.panel.includes('提升机') && sel.panel.includes('1F–3F') && sel.status === '静态模型 · 未接数据' && /未接入电控数据/.test(sel.telemetryEmpty) && !sel.hasLiveTelemetry, JSON.stringify({ status: sel.status, telemetryEmpty: sel.telemetryEmpty }));
await page.evaluate(() => window.__twinDebug.setCamera([-25, 16, 43], [5.28, 5.4, 39.64], 42));
await page.waitForTimeout(1500);
await shot('04-HT2-panel-selected.png');

const telemetry = await page.evaluate(() => { const t = window.__twinnStore.getState().telemetry; return { lifts: t?.lifts ?? null, synthetic: t?.synthetic, deviceLift: window.__twinnStore.getState().devices.some((d) => d.type === 'lift') }; });
check('live telemetry still has 0 lifts and devices has no lift registration', Array.isArray(telemetry.lifts) && telemetry.lifts.length === 0 && telemetry.deviceLift === false, JSON.stringify(telemetry));
check('no browser errors', logs.length === 0, logs.join(' || ').slice(0, 600));

fs.writeFileSync(path.join(outDir, 'ui-check-results.json'), JSON.stringify({ results, scene, visibility, slabs, telemetry, logs }, null, 2));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
