// Audit: compare src/data/site-layout.json against DWG truth (dwg_truth.json + dwg_asrs_racks.json).
import fs from 'node:fs';
const ROOT = 'D:/Work/Program/01_git_project/scada3d_new';
const L = JSON.parse(fs.readFileSync(`${ROOT}/src/data/site-layout.json`, 'utf8'));
const T = JSON.parse(fs.readFileSync(`${ROOT}/data-source/dwg_truth.json`, 'utf8'));
const A = JSON.parse(fs.readFileSync(`${ROOT}/data-source/dwg_asrs_racks.json`, 'utf8'));

const m = (v) => Math.round(v * 1000) / 1000;
const bad = [];
const ok = [];
const chk = (name, cond, detail) => (cond ? ok : bad).push(`${cond ? 'OK  ' : 'DIFF'} ${name}${detail ? '  ' + detail : ''}`);

// ---- ASRS: racks ----
chk('aisle count 12', L.aisles.length === 12, `scene ${L.aisles.length}`);
chk('rack rows 48', L.racks.length === 48, `scene ${L.racks.length}`);
chk('rows per aisle 4', L.aisles.every((a) => a.rows.length === 4));
chk('rack bays 98/row', L.racks.every((r) => r.bayCount === 98), `scene ${[...new Set(L.racks.map((r) => r.bayCount))]}`);
chk('rack levels 9', L.racks.every((r) => r.levels === 9));
chk('rack depth 1.2 m', L.racks.every((r) => Math.abs(r.depth - 1.2) < 1e-6), `scene ${[...new Set(L.racks.map((r) => r.depth))]}`);
chk('rack length 117.6 m', L.racks.every((r) => Math.abs((r.x1 - r.x0) - 117.6) < 0.01), `scene ${[...new Set(L.racks.map((r) => m(r.x1 - r.x0)))]}`);
chk('cranes 12', L.cranes.length === 12);
chk('positions 42336', L.stats.positions === 42336, `scene ${L.stats.positions}`);

// rack row Z / X from DWG strips
const dwgRows = A.strips.flatMap((s) => s.rows.map((r) => ({ y: r.y_mm, x0: r.x0_mm, x1: r.x1_mm, ul: s.ulNo })));
// 详图局部坐标 → 场景坐标：scene_x = local_x/1000 - 76.8165 ; scene_z = 122.2618 - local_y/1000
const lx = (mm) => mm / 1000 - 76.8165;
const lz = (mm) => 122.2618 - mm / 1000;
const dwgZ = dwgRows.map((r) => m(lz(r.y))).sort((a, b) => b - a);
const scnZ = [...new Set(L.racks.map((r) => m(r.z)))].sort((a, b) => b - a);
let maxDz = 0;
for (let i = 0; i < Math.min(dwgZ.length, scnZ.length); i++) maxDz = Math.max(maxDz, Math.abs(dwgZ[i] - scnZ[i]));
// 布局的排位 z 取货位矩形聚类中心（DWG 货位 y 有 ±50mm 抖动），与条块行中心允许 ≤0.1m 偏差
chk('rack row Z == DWG (<=0.1m)', maxDz < 0.1, `max Δ ${(maxDz * 1000).toFixed(0)} mm over ${scnZ.length} rows`);

const dwgX0 = [...new Set(dwgRows.map((r) => m(lx(r.x0))))].sort((a, b) => a - b);
const scnX0 = [...new Set(L.racks.map((r) => m(r.x0)))].sort((a, b) => a - b);
const x0Delta = Math.max(...scnX0.map((x) => Math.min(...dwgX0.map((d) => Math.abs(d - x)))));
chk('rack x0 == DWG (<=0.1m)', x0Delta < 0.1, `max Δ ${(x0Delta * 1000).toFixed(0)} mm (DWG ${dwgX0} vs scene ${scnX0})`);

// aisle centres
const dwgAisleZ = A.strips.map((s) => m(lz(s.aisleCenterYmm))).sort((a, b) => b - a);
const scnAisleZ = L.aisles.map((a) => m(a.centerZ)).sort((a, b) => b - a);
let maxDa = 0;
for (let i = 0; i < 12; i++) maxDa = Math.max(maxDa, Math.abs(dwgAisleZ[i] - scnAisleZ[i]));
chk('aisle centres == DWG (<=0.1m)', maxDa < 0.1, `max Δ ${(maxDa * 1000).toFixed(0)} mm`);

// crane kind: 8 single + 4 dual
const kinds = L.cranes.map((c) => c.kind);
chk('8 single + 4 dual', kinds.filter((k) => k === 'single').length === 8 && kinds.filter((k) => k === 'dual').length === 4, kinds.join(','));

// ---- ASRS compartment firewalls from DWG detail walls (local mm -> scene m) ----
// scene_x = local_x/1000 - 76.8165 ; scene_z = 122.2618 - local_y/1000
const fw = L.structure.fireWalls;
chk('fireWalls 2', fw.length === 2, `scene ${fw.length}`);
chk('FW-AB z == 92.655', Math.abs(fw[0].z - lz(29606.8)) < 0.01, `scene ${fw[0].z} vs ${m(lz(29606.8))}`);
chk('FW-BC z == 63.855', Math.abs(fw[1].z - lz(58406.8)) < 0.01, `scene ${fw[1].z} vs ${m(lz(58406.8))}`);
chk('firewall thickness 0.15', fw.every((w) => Math.abs(w.thickness - 0.15) < 1e-6));
chk('firewall x range == detail wall', Math.abs(fw[0].segments[0][0] - lx(93965.6)) < 0.02 && Math.abs(fw[0].segments[0][1] - lx(227685.6)) < 0.02,
  `scene ${fw[0].segments[0]} vs ${[m(lx(93965.6)), m(lx(227685.6))]}`);
// 旧版穿货架的两道建筑平面墙不应再出现
chk('no stale shell walls (x=78.38 / z=110.95)', !fw.some((w) => (w.axis === 'z' && Math.abs((w.x ?? 0) - 78.38) < 0.5) || (w.axis === 'x' && Math.abs((w.z ?? 0) - 110.95) < 0.5)));
// firewall does not intersect any rack row
let fwHit = 0;
for (const w of fw) for (const r of L.racks) if (Math.abs(r.z - w.z) < r.depth / 2 + 0.05) fwHit++;
chk('firewalls clear of rack rows', fwHit === 0, `hits ${fwHit}`);

// ---- ground envelope ----
chk('ground envelope == detail (x -12.15..151.55, z 34.25..122.25)', JSON.stringify(L.structure.ground.rects[0]) === JSON.stringify([-12.15, 34.25, 151.55, 122.25]), JSON.stringify(L.structure.ground.rects[0]));
chk('ground west annex for pallet stacks', L.structure.ground.rects.some((r) => r[0] < -18 && r[2] === -12.15));

// ---- detail equipment (aux / wrappers / AGVs) ----
const reg = T.floors['1F'].registration;
const sx = (mm) => m((mm + reg.dx) / 1000 - 40);
const sz = (mm) => m(120 - (mm + reg.dy) / 1000);
const units = (floor, re) => Object.values(T.floors[floor].unitsByLayer).flat().filter((u) => re.test(u.block));

const stationDwg = units('1F', /^\*X7953$/);
chk('station count == DWG 19', L.aux.filter((a) => a.kind === 'station').length === stationDwg.length, `${L.aux.filter((a) => a.kind === 'station').length} vs ${stationDwg.length}`);
const stMax = Math.max(...stationDwg.map((u) => Math.abs(sx(u.x) - L.aux.find((a) => a.kind === 'station' && Math.abs(a.z - sz(u.y)) < 0.02).x)));
chk('station x == DWG (<=1cm)', stMax < 0.01, `max Δ ${(stMax * 1000).toFixed(1)} mm`);

const chainDwg = units('1F', /^\*X79(65|69|73|77|81|89|94)$/);
const plDwg = units('1F', /^\*X79(60|63|67|71|75|79|84|87|92)$/);
chk('chain 7 + palletLine 9', L.aux.filter((a) => a.kind === 'chain').length === chainDwg.length && L.aux.filter((a) => a.kind === 'palletLine').length === plDwg.length);
const phDwg = [
  ...units('2F', /^\*X791[4-7]$/),
  ...units('3F', /^\*X788[6-9]$/),
  ...units('3F', /^(\*X788[0-5]|\*X789[2-6])$/),
];
const phScn = L.aux.filter((a) => a.kind === 'placeholder');
chk('placeholder 31 == DWG', phScn.length === phDwg.length && phDwg.length === 31, `${phScn.length} vs ${phDwg.length}`);
let phMax = 0;
for (const u of phDwg) {
  const cx = sx(u.x), cz = sz(u.y);
  let best = Infinity;
  for (const a of phScn) best = Math.min(best, Math.hypot(a.x - cx, a.z - cz));
  phMax = Math.max(phMax, best);
}
chk('placeholder centres == DWG (<=1cm)', phMax < 0.01, `max Δ ${(phMax * 1000).toFixed(1)} mm`);

const camDwg = units('1F', /^Farseer相机$/);
chk('camera 18 == DWG', L.aux.filter((a) => a.kind === 'camera').length === camDwg.length);
const stackDwg = units('1F', /^\*X7957$/);
chk('palletStack 54 == DWG', L.aux.filter((a) => a.kind === 'palletStack').length === stackDwg.length);

// AGVs: 1F 56 (E10D static symbols) + 3F 6 chargers + 3F 15 latent
const agv1Dwg = units('1F', /^\*X(7959|7991|7958|7996)$/);
const agv3Dwg = units('3F', /^(TUSK-E系列充电桩|TUSK-潜伏式)$/);
chk('AGV 1F 56 == DWG', L.agvs.filter((a) => a.floor === '1F').length === agv1Dwg.length && agv1Dwg.length === 56, `${L.agvs.filter((a) => a.floor === '1F').length} vs ${agv1Dwg.length}`);
chk('AGV 3F 21 == DWG', L.agvs.filter((a) => a.floor === '3F').length === agv3Dwg.length && agv3Dwg.length === 21, `${L.agvs.filter((a) => a.floor === '3F').length} vs ${agv3Dwg.length}`);

// wrappers: 3 离线缠膜
const wrapDwg = ['1F', '2F', '3F'].flatMap((f) => units(f, /^离线缠膜$/));
chk('wrappers 3 == DWG 离线缠膜', L.wrappers.length === wrapDwg.length && wrapDwg.length === 3, `${L.wrappers.length} vs ${wrapDwg.length}`);

// ---- every device sceneNode / id resolves to a scene object (no orphans) ----
const yaml = fs.readFileSync(`${ROOT}/config/devices.yaml`, 'utf8');
const ids = new Set([
  ...L.cranes.map((c) => c.id),
  ...L.conveyors.map((c) => c.id),
  ...L.agvs.map((a) => a.id),
  ...L.wrappers.map((w) => w.id),
  ...L.aux.map((a) => a.id),
]);
const devIds = [...yaml.matchAll(/^\s*- (?:id: |\{ id: )'?([^',\s}]+)'?/gm)].map((x) => x[1]);
const devNodes = [...yaml.matchAll(/sceneNode: '?([^',\s}]+)'?/g)].map((x) => x[1]);
// 设备场景节点：优先 sceneNode，缺省用 id；AGV/缠膜/堆垛机按 id 解析、输送线按 sceneNode 解析
const missing = devNodes.filter((id) => !ids.has(id));
chk('devices.yaml sceneNode all resolve in layout', missing.length === 0 && devIds.length === devNodes.length, missing.length ? `missing: ${missing.join(',')}` : `${devIds.length} devices / ${devNodes.length} sceneNodes`);

console.log('=== PASS ===');
for (const s of ok) console.log(' ' + s);
console.log('\n=== FAIL ===');
for (const s of bad) console.log(' ' + s);
console.log(`\n${ok.length} pass / ${bad.length} diff`);
