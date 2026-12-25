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
  // 不再建墙/柱/屋面桁架/楼板等建筑构件 → 设备清单里不应有机械臂/提升机/围栏/控制柜
  assert.equal(layout.arms.length, 0);
  assert.equal(layout.lifts.length, 0);
  assert.equal(layout.fences.length, 0);
  assert.equal(layout.controlCases.length, 0);
  // 离线缠膜机 3 台（1F 1 / 2F 1 / 3F 1，DWG 详图实测）
  assert.deepEqual(layout.wrappers.map((w: any) => w.id), ['F1-WRAP1', 'F2-WRAP1', 'F3-WRAP1']);
  assert.deepEqual(layout.wrappers.map((w: any) => w.floor), ['1F', '2F', '3F']);

  // 地面 = DWG 1F 立库详图外轮廓（x -12.15..151.55、z 34.25..122.25）+ 西侧空托盘垛附区
  assert.equal(layout.structure.ground.y, 0);
  assert.deepEqual(layout.structure.ground.rects[0], [-12.15, 34.25, 151.55, 122.25]);
  assert.deepEqual(layout.structure.ground.rects[1], [-18.3, 40.5, -12.15, 117]);

  // 2F/3F 只铺设备承托平台，不铺整层楼板（不穿货架）
  assert.deepEqual(layout.structure.workDecks.map((w: any) => w.floor), ['2F', '3F']);
  for (const wd of layout.structure.workDecks) {
    assert.ok(wd.rects.length > 0);
    for (const r of wd.rects) {
      const overlapX = r[0] < 140.15 && r[2] > 21.67;
      const overlapZ = r[1] < 120.03 && r[3] > 36.47;
      assert.ok(!(overlapX && overlapZ), `${wd.floor} workDeck ${r} overlaps rack footprint`);
    }
  }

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

test('楼层过滤保留：1F 48 / 2F 3 / 3F 63 段 Murata 输送 + 77 台 AGV（1F 56 / 3F 21）+ 199 个详图配套', () => {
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

  // AGV：1F 西翼 56 台（E10D 静态符号）+ 3F 充电位 6 台 + 3F 潜伏式 15 台
  assert.equal(layout.agvs.length, 77);
  assert.deepEqual(layout.stats.agvsByFloor, { '1F': 56, '2F': 0, '3F': 21 });
  assert.equal(layout.agvs.filter((a: any) => a.floor === '1F').length, 56);
  assert.equal(layout.agvs.filter((a: any) => a.floor === '3F').length, 21);
  for (const a of layout.agvs) {
    if (a.floor === '1F') {
      assert.ok(a.x >= -12.15 && a.x <= 17.15 && a.z >= 34.25 && a.z <= 122.25, `${a.id} in west wing`);
    } else {
      assert.ok(wd3.rects.some((r: number[]) => a.x >= r[0] && a.x <= r[2] && a.z >= r[1] && a.z <= r[3]), `${a.id} on 3F deck`);
    }
  }
  // 与 devices.yaml 对齐的 16 台 AGV 编号（1F 7 + 3F 9）
  for (const id of ['404', '414', '429', '440', '918', '962', '988', '12101', '12106', '12112', '12151', '12163', '12236', '901', '909', '999']) {
    assert.ok(layout.agvs.some((a: any) => a.id === id), `AGV ${id} exists`);
  }

  // 详图配套（西翼 + 2F/3F 端头）：199 个，按 kind 计数
  assert.equal(layout.aux.length, 199);
  assert.deepEqual(layout.stats.auxByKind, {
    station: 19,
    chain: 7,
    palletLine: 9,
    shaper: 2,
    transfer: 10,
    roller: 3,
    camera: 18,
    palletStack: 54,
    fixture: 10,
    guard: 10,
    charger: 22,
    placeholder: 31,
    forklift: 4,
  });
  assert.deepEqual(layout.stats.auxByFloor, { '1F': 154, '2F': 13, '3F': 32 });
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
  // 所有 aux 都在详图范围内（1F 含西侧空托盘垛附区 x -18.3..；2F/3F 端头在 z 11.7..13.1 的北侧条带）
  for (const a of layout.aux) {
    if (a.floor === '1F') {
      assert.ok(a.x >= -18.3 && a.x <= 151.6 && a.z >= 34 && a.z <= 122.3, `${a.id} out of 1F envelope (${a.x}, ${a.z})`);
    } else {
      assert.ok(a.x >= 16 && a.x <= 151.6 && a.z >= 9 && a.z <= 122.3, `${a.id} out of ${a.floor} envelope (${a.x}, ${a.z})`);
    }
  }
});
