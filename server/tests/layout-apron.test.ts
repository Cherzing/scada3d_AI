import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * 立体库布局回归（asrs-only，2026-12-25 完整立库版：1F + 2F + 3F 详图全套）。
 *
 * 数据来源：scripts/build-layout.mjs ← data-source/dwg_truth.json（DWG 实测）。
 * 场景：货架 / 堆垛机 / 库端输送 / 库前库后配套（西翼 + 2F/3F 端头）+ 详图外轮廓地坪 + 两道分区防火墙。
 */
const root = process.cwd();
const layout = JSON.parse(readFileSync(path.join(root, 'src/data/site-layout.json'), 'utf8'));

test('立体库模式：不建墙/柱/楼板，保留详图外轮廓地坪 + A/B/C 两道分区防火墙 + 详图配套设备', () => {
  assert.equal(layout.structure.mode, 'asrs-only');
  // 2026-12-25 完整立库恢复：旧完整布局带入 8 台机械臂 + 无冲突的 1 台提升机，指向新版货架坐标。
  // 无冲突的旧 81 段围栏（与 1F aux/AGV 多处重叠）不回灌；安全围栏/光栅按机械臂工位生成。
  assert.equal(layout.arms.length, 7);
  assert.equal(layout.lifts.length, 2);
  assert.equal(layout.fences.length, 0);
  assert.equal(layout.controlCases.length, 0);
  assert.equal(layout.stats.arms, 7);
  assert.equal(layout.stats.lifts, 2);
  assert.ok(layout.arms.every((a: any) => a.floor === '3F'));
  assert.ok(layout.arms.every((a: any) => a.id.startsWith('PL')));
  // 2026-12-26: 7 DWG ABB-Q1 arms (3F YHQ0314-A1U copy 0), scene x 182.83..240.58, z 115.67
  assert.ok(layout.arms.every((a: any) => a.source === 'dwg_abb_q1'));
  assert.ok(Math.abs(layout.arms[0].x - 182.83) < 0.05 && Math.abs(layout.arms[6].x - 240.58) < 0.05);
  // 2026-12-27 修正：目标是 DWG HT1/HT2 两台 1F–3F 贯通提升机。平面依据是设备详图 A$C0618425C
  // 在 HT1/HT2 房间处的 2F/3F 实例（2.300×2.300 m）；1F 设备详图同柱位是两个匿名简化块。
  // 旧的 D-LF01/02 主平面井道占位及上一轮误选的 2F 东端 CL-2F-01/02/03 都不得存在。
  const lifts = layout.lifts;
  assert.deepEqual(lifts.map((l: any) => l.id), ['HT1', 'HT2']);
  assert.ok(lifts.every((l: any) => l.floor === '1F' && Math.abs(l.y) < 1e-9 && Math.abs(l.top - 13.1) < 1e-9));
  assert.ok(lifts.every((l: any) => l.source === 'dwg_ht2_device_lift' && l.dwgBlock === 'A$C0618425C'));
  assert.deepEqual(lifts.map((l: any) => l.dwgSide), ['HT1', 'HT2']);
  for (const [i, z] of [116.712, 39.641].entries()) {
    assert.ok(Math.abs(lifts[i].x - 5.28) < 0.002, `HT lift x ${lifts[i].x}`);
    assert.ok(Math.abs(lifts[i].z - z) < 0.002, `HT lift z ${lifts[i].z} expected ${z}`);
  }
  assert.ok(lifts.every((l: any) => !('telemetryStatus' in l) && !('state' in l) && !('carriageY' in l)), 'static geometry only, no telemetry fields');
  assert.ok(lifts.every((l: any) => Math.abs(l.width - 2.3) < 0.001 && Math.abs(l.depth - 2.3) < 0.001));
  assert.ok(lifts.every((l: any) => l.modelHeight >= 12 && l.top >= 12), 'HT1/HT2 span the three floor slabs');
  assert.ok(!lifts.some((l: any) => l.id === 'D-LF01' || l.id === 'D-LF02'));
  assert.ok(!lifts.some((l: any) => Math.hypot(l.x - 12.33, l.z + 0.55) < 0.01), 'old main-plan shaft placeholder removed');
  assert.ok(!lifts.some((l: any) => Math.hypot(l.x - 245.151, l.z - 96.3) < 25), 'wrong 2F-east continuous-lift models removed');
  assert.ok(!JSON.stringify(lifts).includes('连续提升机_2'), 'no stale continuous-lift source');
  // 两台提升机在立库西翼入口、靠近货架西端之前；不是 2F 东端（东端另有其他设备）。
  for (const l of lifts) {
    assert.ok(l.x < 17.15 && l.x > 0 && l.z > 34 && l.z < 120, `${l.id} at 1F west wing entrance`);
    assert.ok(l.x < Math.min(...layout.racks.map((r: any) => r.x0)), `${l.id} before rack west end`);
  }
  // 两台互不相邻，不与1F/2F/3F现有输送/AGV/其余配套占地和货架碰撞；
  // 1F 两个老匿名占位（A$C4a1e9515 / A$C09786945）不再作为 fixture 留在 layout。
  assert.ok(!layout.aux.some((a: any) => ['A$C4a1e9515', 'A$C09786945'].includes(a.block)), '1F old lift-placeholder fixture blocks removed');
  const liftEnvelope = (l: any) => [l.x - l.width / 2, l.z - l.depth / 2, l.x + l.width / 2, l.z + l.depth / 2];
  const boxesTouch = (a: number[], b: number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  for (const l of lifts) {
    const lb = liftEnvelope(l);
    for (const c of layout.conveyors) {
      assert.ok(!boxesTouch(lb, [c.x - c.length / 2, c.z - c.width / 2, c.x + c.length / 2, c.z + c.width / 2]), `${l.id} clear of ${c.id}`);
    }
    for (const a of layout.agvs) {
      assert.ok(!(a.x > lb[0] && a.x < lb[2] && a.z > lb[1] && a.z < lb[3]), `${l.id} clear of AGV ${a.id}`);
    }
    for (const a of layout.aux) {
      assert.ok(!boxesTouch(lb, [a.x - a.w / 2, a.z - a.d / 2, a.x + a.w / 2, a.z + a.d / 2]), `${l.id} clear of ${a.id}`);
    }
    for (const r of layout.racks) {
      assert.ok(!boxesTouch(lb, [r.x0, r.z - r.depth / 2, r.x1, r.z + r.depth / 2]), `${l.id} clear of ${r.id}`);
    }
  }
  // 两台都在统一展示底面内、位于货架洞之外（x 小于货架洞西界）。
  for (const l of lifts) {
    const lb = liftEnvelope(l);
    assert.ok(lb[0] >= layout.structure.displayBase[0] && lb[1] >= layout.structure.displayBase[1] && lb[2] <= layout.structure.displayBase[2] && lb[3] <= layout.structure.displayBase[3], `${l.id} footprint inside displayBase`);
    assert.ok(lb[2] < layout.structure.rackHole[0], `${l.id} before rack-hole west boundary`);
  }
  // 2026-12-27 本轮删除上一轮误选3台(CL-2F)与1F旧fixture后，底面不再向东/北外扩。
  assert.deepEqual(layout.structure.displayBase, [-81.76, 10.38, 243.58, 146.13]);
  // 缠膜机 4 台（1F 1 / 2F 1 / 3F 2，DWG 块图实测 data-source/dwg_wrappers.json）：
  // F1/F2/F3-WRAP1 = 立库设备详图内 离线缠膜 组合块；F3-WRAP2 = 3F设备（后道车间）内 缠膜机（带护栏）_2，
  // 位于立库统一展示底面之外：不撑大 displayBase，单独在 3F 铺局部底板（structure.pads）。
  assert.deepEqual(layout.wrappers.map((w: any) => w.id), ['F1-WRAP1', 'F2-WRAP1', 'F3-WRAP1', 'F3-WRAP2']);
  assert.deepEqual(layout.wrappers.map((w: any) => w.floor), ['1F', '2F', '3F', '3F']);
  const wrap2 = layout.wrappers[3];
  assert.ok(Math.abs(wrap2.x - 106.94) < 0.01 && Math.abs(wrap2.z + 35.616) < 0.01, `F3-WRAP2 at DWG (106.94, -35.616), got (${wrap2.x}, ${wrap2.z})`);
  assert.ok(Math.abs(wrap2.w - 4.09) < 0.01 && Math.abs(wrap2.d - 2.219) < 0.01, `F3-WRAP2 footprint ${wrap2.w}x${wrap2.d}`);
  assert.equal(layout.stats.wrappers, 4);
  assert.deepEqual(layout.structure.pads.map((p: any) => p.id), ['F3-WRAP2-pad']);
  const pad = layout.structure.pads[0];
  assert.equal(pad.floor, '3F');
  assert.equal(pad.y, 12);
  assert.equal(pad.deviceId, 'F3-WRAP2');
  assert.ok(pad.rect[0] <= wrap2.x - wrap2.w / 2 && pad.rect[2] >= wrap2.x + wrap2.w / 2 && pad.rect[1] <= wrap2.z - wrap2.d / 2 && pad.rect[3] >= wrap2.z + wrap2.d / 2, 'pad covers F3-WRAP2 footprint');
  assert.ok(pad.rect[3] < layout.structure.displayBase[1], 'F3-WRAP2 pad lies north of (outside) the unified display base');
  for (const w of layout.wrappers.slice(0, 3)) {
    assert.ok(w.x >= layout.structure.displayBase[0] && w.x <= layout.structure.displayBase[2] && w.z >= layout.structure.displayBase[1] && w.z <= layout.structure.displayBase[3], `${w.id} inside displayBase`);
  }

  // 2026-12-26 evening (user decision): unified ASRS display base, same rectangle for all 3 floors,
  // centered on the racks; NOT a DWG building slab. 2F/3F get a rack hole cut at render time.
  assert.equal(layout.structure.ground.y, 0);
  assert.equal(layout.structure.ground.rects.length, 1);
  const db = layout.structure.displayBase;
  assert.equal(db.length, 4);
  assert.deepEqual(layout.structure.ground.rects[0], db);
  assert.deepEqual(layout.structure.workDecks.map((w: any) => w.floor), ['2F', '3F']);
  for (const wd of layout.structure.workDecks) {
    assert.equal(wd.rects.length, 1);
    assert.deepEqual(wd.rects[0], db, `${wd.floor} must use the same unified display base as 1F`);
  }
  // display base must be symmetric around the rack bbox centre
  const rMinX = Math.min(...layout.racks.map((r: any) => r.x0));
  const rMaxX = Math.max(...layout.racks.map((r: any) => r.x1));
  const rMinZ = Math.min(...layout.racks.map((r: any) => r.z - r.depth / 2));
  const rMaxZ = Math.max(...layout.racks.map((r: any) => r.z + r.depth / 2));
  assert.ok(Math.abs((db[0] + db[2]) / 2 - (rMinX + rMaxX) / 2) < 0.01, 'display base X centered on racks');
  assert.ok(Math.abs((db[1] + db[3]) / 2 - (rMinZ + rMaxZ) / 2) < 0.01, 'display base Z centered on racks');
  // rack hole exists and lies inside display base
  const hole = layout.structure.rackHole;
  assert.ok(hole && hole[0] >= db[0] && hole[1] >= db[1] && hole[2] <= db[2] && hole[3] <= db[3]);
  // 2026-12-26 evening: user asked to remove the columns from the scene; dwgColumns stays as traceability data only.
  // It must still be filtered (inside display base, not intersecting rack rows).
  const cols = layout.structure.dwgColumns;
  assert.ok(Array.isArray(cols), 'dwgColumns traceability data present');
  for (const c of cols) {
    assert.ok(c.x >= db[0] && c.x <= db[2] && c.z >= db[1] && c.z <= db[3], `${c.id} inside display base`);
    const inRack = layout.racks.some((r: any) => c.x >= r.x0 - 0.3 && c.x <= r.x1 + 0.3 && c.z >= r.z - r.depth / 2 - 0.3 && c.z <= r.z + r.depth / 2 + 0.3);
    assert.ok(!inRack, `${c.id} must not pierce a rack row`);
  }
  // no fabricated support columns
  assert.deepEqual(layout.structure.supports, { columns: [], beams: [] });

  // 两道分区防火墙（沿 X 通长，厚 150 mm）：z≈92.66（A|B）、z≈63.86（B|C），不再是从建筑平面取来穿货架的 x=78.4 / z=110.95
  const fw = layout.structure.fireWalls;
  assert.equal(fw.length, 2);
  assert.deepEqual(fw.map((w: any) => w.id), ['FW-AB', 'FW-BC']);
  for (const w of fw) {
    assert.equal(w.axis, 'x');
    assert.ok(w.height > 20 && Math.abs(w.thickness - 0.15) < 1e-6);
    assert.equal(w.segments.length, 1);
    assert.ok(w.segments[0][0] >= 17.1 && w.segments[0][0] <= 17.2);
  }
  assert.ok(Math.abs(fw[0].z - 92.655) < 0.01, `FW-AB z=${fw[0].z}`);
  assert.ok(Math.abs(fw[1].z - 63.855) < 0.01, `FW-BC z=${fw[1].z}`);
  assert.ok(fw[0].segments[0][1] > 150.8 && fw[0].segments[0][1] < 151.0);
  assert.ok(fw[1].segments[0][1] > 151.2 && fw[1].segments[0][1] < 151.4);
  // 防火墙落在 4 排货架组之间的通道里：不穿过任何一排货架（z ± 0.6 m 范围内无货架排中心）
  for (const w of fw) {
    for (const r of layout.racks) {
      assert.ok(Math.abs(r.z - w.z) > 0.6 + r.depth / 2, `${r.id} z=${r.z} hits firewall z=${w.z}`);
    }
  }
  // 分区：A=UL01-04（南）/ B=UL05-08 / C=UL09-12（北）
  assert.deepEqual(layout.aisles.slice(0, 4).map((a: any) => a.craneId), ['UL01', 'UL02', 'UL03', 'UL04']);
  assert.ok(layout.aisles.slice(0, 4).every((a: any) => a.centerZ > fw[0].z));
  assert.ok(layout.aisles.slice(4, 8).every((a: any) => a.centerZ < fw[0].z && a.centerZ > fw[1].z));
  assert.ok(layout.aisles.slice(8, 12).every((a: any) => a.centerZ < fw[1].z));
});

test('库端输送 = DWG 1F 48 段 Murata 双链单元，贴货架西端 22 排', () => {
  const c1 = layout.conveyors.filter((c: any) => c.floor === '1F');
  assert.equal(c1.length, 48);
  assert.ok(c1.every((c: any) => c.template === 'murata' && c.floor === '1F'));
  // 48 段分 22 个 z 排：14 排 2 单元 + 6 排 3 单元 + 2 排 1 单元
  // （同排单元 z 有 ±1 mm 级浮点差，按 0.01 m 归并）
  const byZ = new Map<number, any[]>();
  for (const c of c1) {
    const k = Math.round(c.z * 100) / 100;
    byZ.set(k, [...(byZ.get(k) ?? []), c]);
  }
  assert.equal(byZ.size, 22);
  assert.deepEqual(
    [...byZ.values()].reduce((a: Record<number, number>, v) => ((a[v.length] = (a[v.length] ?? 0) + 1), a), {}),
    { 1: 2, 2: 14, 3: 6 },
  );
  // 全部在货架西端（x 17.05..22.63），沿 z 与货架排对齐（DWG 设备详图实测，允许 ~0.1 m 排位偏差）
  for (const c of c1) {
    assert.ok(c.x - c.length / 2 >= 16.9 && c.x + c.length / 2 <= 22.8, `${c.id} x ${c.x}`);
    assert.ok(c.z >= 36.4 && c.z <= 117.2, `${c.id} z ${c.z}`);
  }
  const rackZs = layout.racks.map((r: any) => r.z);
  const aligned = [...byZ.keys()].filter((z) => rackZs.some((rz: number) => Math.abs(rz - z) < 0.15)).length;
  assert.ok(aligned >= 20, `apron rows aligned with rack rows: ${aligned}/22`);
  // 单元长度来自 DWG 外廓（2.52/1.82/1.26 m 等），不做人为拉齐
  assert.ok(c1.some((c: any) => Math.abs(c.length - 2.52) < 0.01));
  assert.ok(c1.some((c: any) => Math.abs(c.length - 1.82) < 0.01));
});

test('DWG 货架：12 巷道 × 4 排 = 48 排，98 位 × 9 层 = 42336 货位，高 21.4m、深 1.2m 背靠背', () => {
  assert.equal(layout.aisles.length, 12);
  assert.equal(layout.racks.length, 48);
  assert.equal(layout.stats.positions, 42336);
  assert.equal(layout.site.rack.levels, 9);
  assert.equal(layout.site.rack.levelH, 2.25);
  assert.equal(layout.site.rack.depth, 1.2);
  assert.equal(layout.site.rack.height, 21.4);
  // 货架长向来自 DWG 2400×1200 货位矩形聚类（当前实测 118.48 m，不再用旧的人为 117.6 m）
  assert.ok(Math.abs(layout.site.rack.x1 - layout.site.rack.x0 - 118.482) < 0.01);
  assert.equal(layout.site.rack.bayCount, 98);
  assert.ok(layout.racks.every((r: any) => r.bayCount === 98 && r.levels === 9 && r.depth === 1.2));

  // 每个巷道组：南外排 —(1.3m 背靠背)— 南内排 —(2.7m 中心距 / 1.5m 净巷)— 北内排 —(1.3m 背靠背)— 北外排
  for (const a of layout.aisles) {
    assert.equal(a.rows.length, 4, `${a.id} has 4 rows`);
    const zs = a.rows.map((r: any) => r.z).sort((x: number, y: number) => y - x);
    assert.ok(Math.abs(zs[0] - zs[1] - 1.3) < 1e-6, `${a.id} south back-to-back pitch`);
    assert.ok(Math.abs(zs[1] - zs[2] - 2.7) < 1e-6, `${a.id} aisle center-to-center pitch`);
    assert.ok(Math.abs(zs[2] - zs[3] - 1.3) < 1e-6, `${a.id} north back-to-back pitch`);
    assert.ok(Math.abs(a.centerZ - (zs[1] + zs[2]) / 2) < 2e-3, `${a.id} centerZ between inner rows`);
    const crane = layout.cranes.find((c: any) => c.id === a.craneId);
    assert.ok(crane && Math.abs(crane.z - a.centerZ) < 1e-6, `${a.craneId} sits at aisle center`);
  }
  // UL05–UL08 双立柱、其余单立柱保持与告警字典一致
  assert.deepEqual(layout.cranes.filter((c: any) => c.kind === 'dual').map((c: any) => c.id), ['UL05', 'UL06', 'UL07', 'UL08']);
});

test('楼层过滤保留：1F 48 / 2F 3 / 3F 63 段 Murata 输送 + 93 台 AGV（1F 48 / 2F 32 / 3F 13）+ 206 个详图配套', () => {
  const byFloor: Record<string, number> = {};
  for (const c of layout.conveyors) byFloor[c.floor] = (byFloor[c.floor] ?? 0) + 1;
  assert.deepEqual(byFloor, { '1F': 48, '2F': 3, '3F': 63 });
  assert.equal(layout.conveyors.length, 114);

  // 2F 输送线位于 2F 设备承托平台内
  const wd2 = layout.structure.workDecks.find((w: any) => w.floor === '2F');
  for (const c of layout.conveyors.filter((c: any) => c.floor === '2F')) {
    assert.ok(wd2.rects.some((r: number[]) => c.x >= r[0] && c.x <= r[2] && c.z >= r[1] && c.z <= r[3]), `${c.id} on 2F deck`);
  }
  // 3F 输送线 + AGV 位于 3F 设备承托平台内
  const wd3 = layout.structure.workDecks.find((w: any) => w.floor === '3F');
  for (const c of layout.conveyors.filter((c: any) => c.floor === '3F')) {
    assert.ok(wd3.rects.some((r: number[]) => c.x >= r[0] && c.x <= r[2] && c.z >= r[1] && c.z <= r[3]), `${c.id} on 3F deck`);
  }
  // 机械臂已恢复到东侧后道 3F 平台；每个臂都落在承托面内，且围栏外廓不越出恢复平台。
  for (const a of layout.arms) {
    assert.ok(wd3.rects.some((r: number[]) => a.x >= r[0] && a.x <= r[2] && a.z >= r[1] && a.z <= r[3]), `${a.id} on 3F deck`);
  }
  // unified display base must cover all 7 arms' safety perimeter (x±3, z±3): east strip after rack hole
  for (const a of layout.arms) {
    for (const dx of [-3, 3]) for (const dz of [-3, 3]) {
      assert.ok(wd3.rects.some((r: number[]) => a.x + dx >= r[0] && a.x + dx <= r[2] && a.z + dz >= r[1] && a.z + dz <= r[3]), `${a.id} safety perimeter on 3F deck`);
    }
  }
  // 恢复的设备有数据化钢柱/梁支撑，避免 3F 平台在画面上无承托而悬空。
  assert.equal(layout.structure.supports.columns.length, 0);
  assert.equal(layout.structure.supports.beams.length, 0);
  // 旧提升机 D-LF01 会与新版 DWG 的 AGV 920 重叠，必须不恢复；三台 2F 连续提升机也须离 AGV 920 足够远。
  assert.ok(!layout.lifts.some((l: any) => l.id === 'D-LF01'));
  const agv920 = layout.agvs.find((a: any) => a.id === '920');
  assert.ok(agv920);
  for (const l of layout.lifts) {
    assert.ok(Math.hypot(l.x - agv920.x, l.z - agv920.z) > 3, 'static lifts must not collide with AGV 920');
  }

  // AGV：DWG 重解析 102 个唯一车位（1F 48 / 2F 41 / 3F 13），按 Excel 台账落位 93 台
  // （1F 48 E10TC；2F 21 E10TC + 11 E10TH；3F 9 C10 + 4 E10TH），1 车位 1 台、不堆叠。
  assert.equal(layout.agvs.length, 93);
  assert.deepEqual(layout.stats.agvsByFloor, { '1F': 48, '2F': 32, '3F': 13 });
  assert.equal(layout.agvs.filter((a: any) => a.kind === 'e10tc').length, 69);
  assert.equal(layout.agvs.filter((a: any) => a.kind === 'e10th').length, 15);
  assert.equal(layout.agvs.filter((a: any) => a.kind === 'c10').length, 9);
  assert.equal(new Set(layout.agvs.map((a: any) => `${a.floor}:${a.x.toFixed(2)}:${a.z.toFixed(2)}`)).size, layout.agvs.length);
  for (const a of layout.agvs) {
    if (a.floor === '1F') {
      assert.ok(a.x >= -12.15 && a.x <= 17.15 && a.z >= 34.25 && a.z <= 122.25, `${a.id} in west wing`);
    } else {
      const wd = a.floor === '2F' ? wd2 : wd3;
      assert.ok(wd.rects.some((r: number[]) => a.x >= r[0] && a.x <= r[2] && a.z >= r[1] && a.z <= r[3]), `${a.id} on ${a.floor} deck`);
    }
  }
  // 与 devices.yaml 对齐的 16 台 AGV 编号（1F 7 + 3F 9）
  for (const id of ['404', '414', '429', '440', '918', '962', '988', '12101', '12106', '12112', '12151', '12163', '12236', '901', '909', '999']) {
    assert.ok(layout.agvs.some((a: any) => a.id === id), `AGV ${id} exists`);
  }

  // 详图配套（西翼 + 2F/3F 端头）：206 个（含 33 个充电桩），按 kind 计数。
  // 旧 210 里少了 4 个 1F 匿名 fixture（A$C4a1e9515/A$C09786945）——它们是 HT1/HT2 的旧占位，已由 lift 模型代表。
  assert.equal(layout.aux.length, 206);
  assert.deepEqual(layout.stats.auxByKind, {
    station: 19,
    chain: 7,
    palletLine: 9,
    shaper: 2,
    transfer: 10,
    roller: 3,
    camera: 18,
    palletStack: 54,
    fixture: 6,
    guard: 10,
    charger: 33,
    placeholder: 31,
    forklift: 4,
  });
  assert.deepEqual(layout.stats.auxByFloor, { '1F': 150, '2F': 24, '3F': 32 });
  // 1F 西翼：19 个接驳口在 x≈16.2（墙内侧）、16 条横向线在 x≈1.9、离线整形/缠膜在 x≈0
  const st = layout.aux.filter((a: any) => a.kind === 'station');
  assert.equal(st.length, 19);
  assert.ok(st.every((a: any) => Math.abs(a.x - 16.16) < 0.1 && a.z >= 37 && a.z <= 117));
  const lines = layout.aux.filter((a: any) => a.kind === 'chain' || a.kind === 'palletLine');
  assert.equal(lines.length, 16);
  assert.ok(lines.every((a: any) => Math.abs(a.x - 1.87) < 0.1 && Math.abs(a.w - (a.kind === 'chain' ? 13.2 : 14.2)) < 0.15));
  // 2F/3F 占位块：2F 9 个（西端）+ 3F 9 个（西端）+ 13 个（东端）
  assert.equal(layout.aux.filter((a: any) => a.kind === 'placeholder' && a.floor === '2F').length, 9);
  assert.equal(layout.aux.filter((a: any) => a.kind === 'placeholder' && a.floor === '3F').length, 22);
  // 所有 aux 都在详图范围内（1F 含西侧空托盘垛附区 x -18.3..；2F 含西翼两排充电桩 x 8.4..14.0；2F/3F 端头在 z 11.7..13.1 的北侧条带）
  for (const a of layout.aux) {
    if (a.floor === '1F') {
      assert.ok(a.x >= -18.3 && a.x <= 151.6 && a.z >= 34 && a.z <= 122.3, `${a.id} out of 1F envelope (${a.x}, ${a.z})`);
    } else if (a.floor === '2F') {
      assert.ok(a.x >= -6 && a.x <= 151.6 && a.z >= 9 && a.z <= 122.3, `${a.id} out of 2F envelope (${a.x}, ${a.z})`);
    } else {
      assert.ok(a.x >= 16 && a.x <= 151.6 && a.z >= 9 && a.z <= 122.3, `${a.id} out of ${a.floor} envelope (${a.x}, ${a.z})`);
    }
  }
});
