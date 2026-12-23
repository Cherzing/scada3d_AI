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

  // 行按 DWG Ay 降序（北/南）与场景 z 降序一致；逐行逐单元长度、宽度、顺序和20mm间隙完整保留。
  const rows = [...dwg.rows].sort((a: any, b: any) => b.row_y_mm - a.row_y_mm);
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
      // 布局坐标保留 4 位小数，π 落盘为 3.1416
      assert.ok(Math.abs(u.yaw) < 1e-3 || Math.abs(u.yaw - Math.PI) < 1e-3);
      if (k > 0) {
        const prev = units[k - 1];
        assert.ok(Math.abs(u.x - u.length / 2 - (prev.x + prev.length / 2) - 0.02) < 2e-3, '20mm inter-unit gap');
      }
    });
    const span = units.at(-1).x + units.at(-1).length / 2 - (units[0].x - units[0].length / 2);
    assert.ok(Math.abs(span - row.total_length_mm / 1000) < 2e-3, 'row total envelope');
    // 东端面统一对齐到货架西端线前0.15m，不再出现 5.8 / 7.05 / 7.8 跳变。
    const eastMost = units.at(-1);
    assert.ok(Math.abs(eastMost.x + eastMost.length / 2 - 5.85) < 2e-3, 'east face aligned');
    assert.ok(units.every((u: any) => u.x - u.length / 2 >= 0), 'west face inside scene bounds');
  });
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

test('DWG 货架长、高保持 117.6m / 21.4m，未回退', () => {
  assert.equal(layout.site.rack.x1 - layout.site.rack.x0, 117.6);
  assert.equal(layout.site.rack.levels, 9);
  assert.equal(layout.site.rack.levelH, 2.25);
  assert.equal(Math.round((layout.site.rack.baseY + layout.site.rack.levels * layout.site.rack.levelH + 0.32) * 100) / 100, 21.37);
  assert.equal(layout.racks.length, 24);
  assert.equal(layout.racks.every((r: any) => r.x1 - r.x0 === 117.6), true);
});
