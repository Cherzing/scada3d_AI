/**
 * 货架货位几何纯函数（前端 3D 与测试共用；无 three.js 依赖）。
 * 与 buildRacks 的货位坐标 / Slot key 口径保持一致。
 */

export const PALLET_BOX = { w: 1.12, h: 1.26, d: 0.98 } as const;
/** 货位底面相对 `row.baseY` 的偏移（与 buildRacks 的 y 公式一致）。 */
const SLOT_Y_OFFSET = 0.13 + 0.052;

export interface RackRowLike {
  id: string;
  aisle: number;
  inner?: boolean;
  positionsDeep?: number;
  x0: number;
  x1: number;
  z: number;
  bayCount: number;
  levels: number;
  baseY: number;
  levelH: number;
}

export interface CraneAisleLike {
  aisle: number;
  z: number;
}

export interface SlotPose {
  /** 托盘中心 X（米） */
  x: number;
  /** 托盘底面 Y（米） */
  y: number;
  /** 托盘中心 Z（米） */
  z: number;
  yaw: number;
  tint: number;
}

export function slotKeyOf(rowId: string, bay: number, level: number, depth = 0): string {
  return `${rowId}:${bay}:${level}:${depth}`;
}

/**
 * 货位标准位姿（无 buildRacks 的随机微扰）。
 * 用于"空货位放货"或本地覆盖时计算托盘落位；已占用货位优先复用 buildRacks 的原始 slot 位姿。
 */
export function canonicalSlotPose(row: RackRowLike, bay: number, level: number, depth = 0): SlotPose {
  const B = row.bayCount;
  const D = row.positionsDeep ?? 1;
  const bayW = (row.x1 - row.x0) / B;
  const y = row.baseY + SLOT_Y_OFFSET + level * row.levelH;
  const z = D === 1 ? row.z : row.z + (depth === 0 ? -0.555 : 0.555);
  const x = row.x0 + (bay + 0.5) * bayW;
  return { x, y, z, yaw: 0, tint: 1 };
}

export interface ResolvedCraneSlot {
  key: string;
  pose: SlotPose;
  side: 1 | -1;
  row: RackRowLike;
  /** 巷道中心到该内排货位中心的 Z 偏移（米，正数，约 1.35 m） */
  rowOffset: number;
  bay: number;
  level: number;
  depth: number;
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

/**
 * 由堆垛机停靠位置反推目标货位（PLC 未提供地址解析时的兜底）：
 *  - side: 货叉方向 +1 = 场景 +Z（南侧内排），-1 = 场景 -Z（北侧内排）；
 *  - bay: 由堆垛机行走 x 取最近货格中心；
 *  - level: 由载货台 lift（含叉面高度）取最近层位。
 */
export function resolveCraneSlot(
  layout: { racks: readonly RackRowLike[] },
  crane: CraneAisleLike,
  x: number,
  lift: number,
  forkTopOffsetWorld: number,
  side: 1 | -1,
): ResolvedCraneSlot | null {
  const rows = layout.racks.filter((r) => r.aisle === crane.aisle && r.inner === true);
  const row = rows.find((r) => Math.sign(r.z - crane.z) === side) ?? rows.find((r) => (r.z - crane.z) * side > 0);
  if (!row) return null;
  const bayW = (row.x1 - row.x0) / row.bayCount;
  const bay = clampInt((x - row.x0) / bayW - 0.5, 0, row.bayCount - 1);
  const baseBottom = row.baseY + SLOT_Y_OFFSET;
  const level = clampInt((lift + forkTopOffsetWorld - baseBottom) / row.levelH, 0, row.levels - 1);
  return {
    key: slotKeyOf(row.id, bay, level, 0),
    pose: canonicalSlotPose(row, bay, level, 0),
    side,
    row,
    rowOffset: Math.abs(row.z - crane.z),
    bay,
    level,
    depth: 0,
  };
}
