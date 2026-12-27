import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalSlotPose, resolveCraneSlot, slotKeyOf } from '../../shared/rack-slots.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const layout = JSON.parse(readFileSync(path.join(ROOT, 'src', 'data', 'site-layout.json'), 'utf8')) as { racks: any[]; cranes: any[] };

const FORK_TOP_WORLD = 0.4635 * (22 / 19.55);

test('rackSlots：货位标准位姿与堆垛机停靠位置反推（bay/level/side）', () => {
  const crane = layout.cranes.find((c) => c.id === 'UL01')!;
  assert.equal(crane.aisle, 1);
  // 巷道中心 Z = 117.385；南侧内排 R-R01-2 z = 118.735（+Z → side=+1），北侧内排 R-R01-3 z = 116.035
  const south = resolveCraneSlot(layout, crane, 23.467, 0.982 + 2.25 * 3 - FORK_TOP_WORLD, FORK_TOP_WORLD, 1);
  assert.ok(south);
  assert.equal(south!.row.id, 'R-R01-2');
  assert.equal(south!.bay, 1);
  assert.equal(south!.level, 3);
  assert.equal(south!.key, slotKeyOf('R-R01-2', 1, 3, 0));
  assert.ok(Math.abs(south!.rowOffset - 1.35) < 1e-6);
  assert.equal(south!.pose.x, canonicalSlotPose(south!.row, 1, 3, 0).x);
  assert.ok(Math.abs(south!.pose.y - (0.982 + 2.25 * 3)) < 1e-6);

  const north = resolveCraneSlot(layout, crane, 137.47, 0.982 + 2.25 * 8 - FORK_TOP_WORLD, FORK_TOP_WORLD, -1);
  assert.ok(north);
  assert.equal(north!.row.id, 'R-R01-3');
  assert.equal(north!.bay, 96);
  assert.equal(north!.level, 8);
  assert.ok(Math.abs(north!.row.z - 116.035) < 1e-6);

  // 双工位堆垛机 UL05 巷道 5：货架行号 R-R05-*
  const crane5 = layout.cranes.find((c) => c.id === 'UL05')!;
  const r5 = resolveCraneSlot(layout, crane5, 60, 10, FORK_TOP_WORLD, 1);
  assert.ok(r5);
  assert.equal(r5!.row.aisle, 5);
  assert.match(r5!.row.id, /^R-R05-/);
});
