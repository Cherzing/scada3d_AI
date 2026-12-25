/**
 * 演示货位占用（未接入 WCS 真实库存时）的唯一真值。
 *
 * 前端 buildRacks 用它逐货位生成托盘占位，服务端 telemetry.getSiteMetrics 用它统计
 * palletsStored / occupancyPct —— 两边共用同一套种子随机，保证 3D 画面里的托盘数与
 * 左栏 KPI 永远一致（此前服务端写死 13,784 ≈ 32.6%，而画面实际是 27,673 ≈ 65.4%）。
 */

/** 各巷道演示填充率（按 aisle 1..12 循环；内外排见 demoRowOccupancy）。 */
export const DEMO_AISLE_FILL = [0.76, 0.81, 0.72, 0.64, 0.59, 0.67, 0.74, 0.61, 0.69, 0.77, 0.65, 0.83];

export interface DemoRackRow {
  id: string;
  aisle: number;
  inner?: boolean;
  bayCount: number;
  levels: number;
  positionsDeep?: number;
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(a: number): () => number {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 单排货架的演示占用位图：索引 = ((bay * levels) + level) * depth + d（与遍历顺序一致）。
 * 规则与旧 buildRacks 完全一致：端头两跨略空（×0.72）、首层略满（×1.04）、高层略空（×0.84）。
 */
export function demoRowOccupancy(row: DemoRackRow): Uint8Array {
  const B = row.bayCount;
  const L = row.levels;
  const D = Math.max(1, row.positionsDeep ?? 1);
  const bits = new Uint8Array(B * L * D);
  const rnd = mulberry32(hashStr(row.id) ^ 0x51ed270b);
  const baseFill = DEMO_AISLE_FILL[(row.aisle - 1) % DEMO_AISLE_FILL.length];
  const fill = row.inner === false ? baseFill * 0.92 : baseFill;
  let idx = 0;
  for (let bay = 0; bay < B; bay++) {
    const endFactor = bay < 1 || bay > B - 2 ? 0.72 : 1;
    for (let l = 0; l < L; l++) {
      const levelFactor = l === 0 ? 1.04 : l >= 7 ? 0.84 : 1;
      const p = fill * endFactor * levelFactor;
      for (let depth = 0; depth < D; depth++) {
        bits[idx++] = rnd() < p ? 1 : 0;
      }
    }
  }
  return bits;
}

/** 全部货架的演示占用托盘总数（= 前端 buildRacks 生成的托盘实例数）。 */
export function demoOccupiedCount(rows: DemoRackRow[]): number {
  let n = 0;
  for (const row of rows) {
    const bits = demoRowOccupancy(row);
    for (let i = 0; i < bits.length; i++) n += bits[i];
  }
  return n;
}
