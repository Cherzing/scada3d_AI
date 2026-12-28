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
chk('1F ground = unified ASRS display base (same as 2F/3F, not DWG building slab)', L.structure.ground.rects.length === 1 && L.structure.ground.rects[0][0] <= -12.15 && L.structure.ground.rects[0][1] <= 34.25 && L.structure.ground.rects[0][2] >= 151.55 && L.structure.ground.rects[0][3] >= 122.25, JSON.stringify(L.structure.ground.rects[0]));
chk('2F/3F same display base + DWG real columns restored + no hand-made supports', L.structure.workDecks.length === 2 && L.structure.workDecks.every((w) => w.rects.length === 1 && JSON.stringify(w.rects[0]) === JSON.stringify(L.structure.ground.rects[0])) && Array.isArray(L.structure.dwgColumns) && L.structure.dwgColumns.length > 0 && L.structure.supports.columns.length === 0 && L.structure.supports.beams.length === 0);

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

// AGVs：DWG 重解析（data-source/agv_spots.json）102 个唯一车位（1F 48 / 2F 41 / 3F 13），
// 按 Excel 台账落位 93 台（E10TC 69 / E10TH 15 / C10 9），充电桩 33 个（1F 16 / 2F 11 / 3F 6）。
const S = JSON.parse(fs.readFileSync(`${ROOT}/data-source/agv_spots.json`, 'utf8'));
const agvFloor = (f) => L.agvs.filter((a) => a.floor === f).length;
chk('AGV spots 102 == DWG unique (1F 48 / 2F 41 / 3F 13)',
  S.spots.length === 102 && S.spots.filter((s) => s.floor === '1F').length === 48 && S.spots.filter((s) => s.floor === '2F').length === 41 && S.spots.filter((s) => s.floor === '3F').length === 13,
  `${S.spots.length} spots`);
chk('AGV placed 93 == layout.agvs', L.agvs.length === S.spots.filter((s) => s.id).length && L.agvs.length === 93, `layout ${L.agvs.length} vs spots ${S.spots.filter((s) => s.id).length}`);
chk('AGV by floor 48/32/13', agvFloor('1F') === 48 && agvFloor('2F') === 32 && agvFloor('3F') === 13, `${agvFloor('1F')}/${agvFloor('2F')}/${agvFloor('3F')}`);
chk('AGV kinds E10TC 69 / E10TH 15 / C10 9',
  L.agvs.filter((a) => a.kind === 'e10tc').length === 69 && L.agvs.filter((a) => a.kind === 'e10th').length === 15 && L.agvs.filter((a) => a.kind === 'c10').length === 9,
  JSON.stringify(L.agvs.reduce((m, a) => ((m[a.kind] = (m[a.kind] || 0) + 1), m), {})));
chk('AGV positions/yaw == agv_spots.json (<=1mm / 2e-4 rad)',
  L.agvs.every((a) => { const s = S.spots.find((x) => x.spotId === a.spotId); return s && Math.abs(s.x - a.x) < 0.001 && Math.abs(s.z - a.z) < 0.001 && Math.abs(s.yaw - a.yaw) < 0.0002; }));
chk('AGV no stacked spots', new Set(L.agvs.map((a) => `${a.floor}:${a.x.toFixed(2)}:${a.z.toFixed(2)}`)).size === L.agvs.length);
const auxCh = L.aux.filter((a) => a.kind === 'charger');
chk('chargers 33 == agv_spots.json (1F 16 / 2F 11 / 3F 6)',
  auxCh.length === 33 && S.chargers.length === 33 && ['1F', '2F', '3F'].every((f) => auxCh.filter((a) => a.floor === f).length === S.chargers.filter((c) => c.floor === f).length),
  `${auxCh.length} vs ${S.chargers.length}`);
chk('chargers positions == agv_spots.json (<=1mm)',
  auxCh.every((a) => S.chargers.some((c) => c.floor === a.floor && Math.abs(c.x - a.x) < 0.001 && Math.abs(c.z - a.z) < 0.001)));

// wrappers: 4 缠膜机（data-source/dwg_wrappers.json：离线缠膜 ×3 + 3F设备 内 缠膜机（带护栏）_2 ×1）
// build-layout 与这里读的是同一份 dwg_wrappers.json，所以再用 dwg_truth.json 的 unitsByLayer（独立提取链）
// 里的 离线缠膜 单元做交叉锚点，并把 1F 1 / 2F 1 / 3F 2 的分布与展示底面外的 F3-WRAP2 写死，防“自证通过”。
const W = JSON.parse(fs.readFileSync(`${ROOT}/data-source/dwg_wrappers.json`, 'utf8'));
const expectWrap = ['F1-WRAP1@1F', 'F2-WRAP1@2F', 'F3-WRAP1@3F', 'F3-WRAP2@3F'];
const wrapIds = L.wrappers.map((w) => `${w.id}@${w.floor}`);
chk('wrappers 4 == DWG (1F 1 / 2F 1 / 3F 2)', L.wrappers.length === 4 && W.wrappers.length === 4 && L.stats.wrappers === 4, `${L.wrappers.length} vs ${W.wrappers.length}`);
chk('wrappers id/floor == expected (1F/2F/3F/3F)', JSON.stringify(wrapIds) === JSON.stringify(expectWrap) && JSON.stringify(W.wrappers.map((w) => `${w.id}@${w.floor}`)) === JSON.stringify(expectWrap), wrapIds.join(','));
const offlineWrapDwg = ['1F', '2F', '3F'].map((f) => ({ f, u: units(f, /^离线缠膜$/) }));
chk('离线缠膜 anchor: 1 per floor == dwg_truth unitsByLayer -> F?-WRAP1',
  offlineWrapDwg.every(({ f, u }) => u.length === 1 && (() => { const w = L.wrappers.find((x) => x.id === `F${f[0]}-WRAP1`); return !!w && Math.hypot(w.x - sx(u[0].x), w.z - sz(u[0].y)) < 0.01; })()),
  offlineWrapDwg.map(({ f, u }) => `${f}:${u.length}`).join(' '));
let wrapMax = 0;
for (const u of W.wrappers) {
  const b = L.wrappers.find((w) => w.id === u.id);
  wrapMax = b ? Math.max(wrapMax, Math.hypot(b.x - sx(u.x), b.z - sz(u.y)), Math.abs(b.w - u.w / 1000), Math.abs(b.d - u.h / 1000)) : Infinity;
}
chk('wrapper centres/size == DWG (<=1cm)', wrapMax < 0.01, `max Δ ${(wrapMax * 1000).toFixed(1)} mm`);
// 3F 后道车间 2 号缠膜机在统一展示底面之外：不撑大 displayBase，改铺 3F 局部底板（structure.pads）
const offBase = W.wrappers.filter((w) => w.partOfAsrsDetail === false);
chk('off-base wrapper set == [F3-WRAP2]', JSON.stringify(offBase.map((w) => w.id)) === JSON.stringify(['F3-WRAP2']), offBase.map((w) => w.id).join(',') || '(none)');
chk('off-base wrappers have local pad (not enlarging displayBase)',
  offBase.length === 1 && (L.structure.pads ?? []).length === offBase.length
    && offBase.every((u) => (L.structure.pads ?? []).some((p) => p.floor === u.floor && p.deviceId === u.id && p.rect[0] <= sx(u.x) - u.w / 2000 && p.rect[2] >= sx(u.x) + u.w / 2000 && p.rect[1] <= sz(u.y) - u.h / 2000 && p.rect[3] >= sz(u.y) + u.h / 2000))
    && !L.wrappers.some((w) => offBase.some((u) => u.id === w.id) && w.x >= L.structure.displayBase[0] && w.x <= L.structure.displayBase[2] && w.z >= L.structure.displayBase[1] && w.z <= L.structure.displayBase[3]),
  (L.structure.pads ?? []).map((p) => `${p.id} ${p.rect.join(',')}`).join(' | ') || 'none');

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
// 36 台 3F 输送机（S7 整块采集，P/R 编号）在 devices.yaml 里 enabled:false 且无 sceneNode：
// P/R → CV3F 段的逐段映射未提供，3D 按“整线告警”处理，不参与场景节点绑定。
const disabledCount = (yaml.match(/enabled: false/g) || []).length;
// 设备场景节点：优先 sceneNode，缺省用 id；AGV/缠膜/堆垛机按 id 解析、输送线按 sceneNode 解析
const missing = devNodes.filter((id) => !ids.has(id));
chk(
  'devices.yaml sceneNode all resolve in layout',
  missing.length === 0 && devIds.length - disabledCount === devNodes.length,
  missing.length ? `missing: ${missing.join(',')}` : `${devIds.length} devices (${disabledCount} enabled:false) / ${devNodes.length} sceneNodes`,
);

// ---- 提升机：DWG HT1/HT2 两台三层贯通（设备详图 A$C0618425C 实例，纯静态） ----
const liftCount = L.lifts?.length;
chk('lifts = 2 DWG HT1/HT2 三层贯通提升机', liftCount === 2 && L.stats.lifts === 2, `scene ${liftCount} stats ${L.stats.lifts}`);
chk('old D-LF01/02 shaft + wrong CL-2F continuous lifts removed',
  !L.lifts.some((l) => ['D-LF01', 'D-LF02', 'CL-2F-01', 'CL-2F-02', 'CL-2F-03'].includes(l.id) || Math.hypot(l.x - 12.33, l.z + 0.55) < 0.05 || Math.hypot(l.x - 245.151, l.z - 96.3) < 25));
chk('HT1/HT2 at 1F–3F west-wing entrance with DWG evidence',
  L.lifts.every((l) => l.floor === '1F' && Math.abs(l.y) < 1e-9 && Math.abs(l.top - 13.1) < 1e-9 && l.source === 'dwg_ht2_device_lift' && l.dwgBlock === 'A$C0618425C' && Math.abs(l.width - 2.3) < 0.001 && Math.abs(l.depth - 2.3) < 0.001) &&
  [['HT1', 116.712], ['HT2', 39.641]].every(([id, z], i) => L.lifts[i].id === id && L.lifts[i].dwgSide === id && Math.abs(L.lifts[i].x - 5.28) < 0.002 && Math.abs(L.lifts[i].z - z) < 0.002),
  L.lifts.map((l) => `${l.id}@${l.x},${l.z} ${l.y}–${l.top} m`).join(' | '));
chk('lifts geometry only (no telemetry fields)', L.lifts.every((l) => !('telemetryStatus' in l) && !('state' in l) && !('carriageY' in l)));
chk('1F old lift-placeholder fixture blocks removed', !L.aux.some((a) => ['A$C4a1e9515', 'A$C09786945'].includes(a.block)));

console.log('=== PASS ===');
for (const s of ok) console.log(' ' + s);
console.log('\n=== FAIL ===');
for (const s of bad) console.log(' ' + s);
console.log(`\n${ok.length} pass / ${bad.length} diff`);
