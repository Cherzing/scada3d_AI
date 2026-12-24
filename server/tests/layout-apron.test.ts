import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * 1F 西端靠货架 Murata 双链机组回归。
 * 以 DWG A$C13AE4415 内 48 个 INSERT 的实测外廓为源，禁止退回旧派生的 1~2 m 链条机。
 */
const root = process.cwd();
const layout = JSON.parse(readFileSync(path.join(root, 'src/data/site-layout.json'), 'utf8'));
const dwg = JSON.parse(readFileSync(path.join(root, 'data-source/dwg_apron_1f.json'), 'utf8')).meta;

test('靠货架带 = DWG 22 排 / 48 单元，外廓与串联长度逐排一致', () => {
  const apron = layout.conveyors.filter((c: any) => c.floor === '1F' && c.zone === 'ASRS-APRON');
  assert.equal(apron.length, 48);
  assert.ok(apron.every((c: any) => c.template === 'murata' && c.chainCount === 2));
  const byZ = new Map<number, any[]>();
  for (const c of apron) {
    const list = byZ.get(c.z) ?? [];
    list.push(c);
    byZ.set(c.z, list);
  }
  assert.equal(byZ.size, 22);
  assert.equal(dwg.rows.length, 22);

  // 行按 DWG Ay 降序与场景 z 降序一致；与货架共用 A$C13AE4415 1:1 刚体映射：
  // x_scene = x_local_mm/1000 - 93.4455（RACK 双工位西端 99445.5 mm 锚定 x=6.0 m），z_scene = 54.0 - y_local_mm/1000。
  const X_OFFSET = -93.4455;
  const Z_REF = 54.0;
  // 场景 +Z 向南、DWG +Y 向北：row_y_mm 升序（由南向北）对应场景 z 降序
  const rows = [...dwg.rows].sort((a: any, b: any) => a.row_y_mm - b.row_y_mm);
  const zList = [...byZ.keys()].sort((a, b) => b - a);
  rows.forEach((row: any, i: number) => {
    const units = byZ.get(zList[i])!.sort((a: any, b: any) => a.x - b.x);
    const expected = [...row.units].sort((a: any, b: any) => a.ax0_mm - b.ax0_mm);
    assert.equal(units.length, expected.length, `row ${i} unit count`);
    assert.equal(units.length, row.chain_sequence.length);
    units.forEach((u: any, k: number) => {
      assert.equal(u.length, expected[k].length_mm / 1000);
      assert.equal(u.width, expected[k].width_mm / 1000);
      assert.equal(u.unitType, expected[k].unit);
      assert.equal(u.dwgHandle, expected[k].handle);
      assert.equal(u.dwgRowY, row.row_y_mm);
      assert.equal(u.dwgAx0Mm, expected[k].ax0_mm);
      // 布局坐标保留 4 位小数，π 落盘为 3.1416
      assert.ok(Math.abs(u.yaw) < 1e-3 || Math.abs(u.yaw - Math.PI) < 1e-3);
      // 每个单元西端面严格按 DWG ax0_mm 刚体映射（保留真实 2.5/1.8 m 组合外廓，不再人为拉齐东端）
      const expectedWest = expected[k].ax0_mm / 1000 + X_OFFSET;
      assert.ok(Math.abs((u.x - u.length / 2) - expectedWest) < 2e-3, `unit ${k} ax0 position`);
      if (k > 0) {
        const prev = units[k - 1];
        assert.ok(Math.abs(u.x - u.length / 2 - (prev.x + prev.length / 2) - 0.02) < 2e-3, '20mm inter-unit gap');
      }
    });
    // 20 条多单元排西端统一对齐在 DWG ax0≈93960.2 mm（场景 x≈0.515 m）；另 2 条单单元排 DWG ax0=95780.5 mm（场景 x≈2.335 m）。
    // 所有输送排均与某一条货架排精确共线（而非旧的人为东端拉齐 5.85 m）。
    assert.ok(units.every((u: any) => u.x - u.length / 2 >= 0), 'west face inside scene bounds');
    assert.ok(Math.abs(zList[i] - (Z_REF - row.row_y_mm / 1000)) < 0.02, 'row z near DWG Ay');
    assert.ok(layout.racks.some((r: any) => Math.abs(r.z - zList[i]) < 1e-6), 'apron row aligned with a rack row');
  });
  const minWest = Math.min(...apron.map((u: any) => u.x - u.length / 2));
  assert.ok(minWest > 0.51 && minWest < 0.52, 'global min west face aligned at DWG ax0=93960.2 mm');
});

test('DWG 中/大/短单元规格齐备，每排链路与权威表一致', () => {
  const apron = layout.conveyors.filter((c: any) => c.template === 'murata');
  const counts = apron.reduce((acc: Record<string, number>, c: any) => {
    acc[c.unitType] = (acc[c.unitType] ?? 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(counts, { large: 22, medium: 19, short: 7 });
  const rows = new Set(apron.map((c: any) => c.dwgRowY));
  assert.equal(rows.size, 22);
  assert.ok(apron.some((c: any) => c.unitType === 'large' && c.length === 2.5 && c.width === 1.26));
  assert.ok(apron.some((c: any) => c.unitType === 'medium' && c.length === 1.8 && c.width === 1.06));
  assert.ok(apron.some((c: any) => c.unitType === 'short' && c.length === 1.12 && c.width === 1.26));
  // 与旧配置绑定的 P01004 保留，并成为靠货架带的大单元
  const p01004 = apron.find((c: any) => c.id === 'P01004');
  assert.ok(p01004 && p01004.unitType === 'large');
});

test('DWG 货架为 12 巷道 × 4 排 = 48 排，长 117.6m、高 21.4m、单排深 1.2m 背靠背成组', () => {
  assert.equal(layout.site.rack.x1 - layout.site.rack.x0, 117.6);
  assert.equal(layout.site.rack.levels, 9);
  assert.equal(layout.site.rack.levelH, 2.25);
  assert.equal(Math.round((layout.site.rack.baseY + layout.site.rack.levels * layout.site.rack.levelH + 0.32) * 100) / 100, 21.37);
  assert.equal(layout.aisles.length, 12);
  assert.equal(layout.racks.length, 48);
  assert.ok(layout.racks.every((r: any) => Math.abs(r.x1 - r.x0 - 117.6) < 1e-6 && r.depth === 1.2));
  assert.equal(layout.stats.positions, 42336);

  // 每个巷道组：南外排 —(1.3m 背靠背)— 南内排 —(2.7m 中心距 / 1.5m 净巷)— 北内排 —(1.3m 背靠背)— 北外排
  for (const a of layout.aisles) {
    assert.equal(a.rows.length, 4, `${a.id} has 4 rows`);
    const zs = a.rows.map((r: any) => r.z).sort((x: number, y: number) => y - x);
    assert.ok(Math.abs((zs[0] - zs[1]) - 1.3) < 1e-6, `${a.id} south back-to-back pitch`);
    assert.ok(Math.abs((zs[1] - zs[2]) - 2.7) < 1e-6, `${a.id} aisle center-to-center pitch`);
    assert.ok(Math.abs((zs[2] - zs[3]) - 1.3) < 1e-6, `${a.id} north back-to-back pitch`);
    assert.ok(Math.abs(a.centerZ - (zs[1] + zs[2]) / 2) < 2e-3, `${a.id} centerZ between inner rows`);
    const crane = layout.cranes.find((c: any) => c.id === a.craneId);
    assert.ok(crane && Math.abs(crane.z - a.centerZ) < 1e-6, `${a.craneId} sits at aisle center`);
  }
  // UL05–UL08 双立柱、其余单立柱保持与告警字典一致
  assert.deepEqual(layout.cranes.filter((c: any) => c.kind === 'dual').map((c: any) => c.id), ['UL05', 'UL06', 'UL07', 'UL08']);
});
