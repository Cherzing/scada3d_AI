import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { SceneTextures } from './textures';
import type { SiteLayout } from './types';
import type { SiteInventory } from '@shared/protocol';
import { addInstancedBoxes, type BoxSpec } from './buildHall';
import { demoRowOccupancy } from '@shared/demo-occupancy';
import { slotKeyOf } from '@shared/rack-slots';
import { RACK_ALARM_COLOR } from './rackAlarm';

type RackPartKey = 'uprights' | 'footplates' | 'beams' | 'ties' | 'supportBars' | 'decks' | 'braces';

/** 某一排货架在某个部件 InstancedMesh 中占用的连续实例区间与原色。 */
interface RackPartEntry {
  mesh: THREE.InstancedMesh;
  start: number;
  count: number;
  baseColor: THREE.Color;
}

/**
 * 货架部件告警染色专用材质缓存。
 *
 * 实例颜色会与 material.color 相乘，所以先克隆一份材质并把 material.color 归一成白色，
 * 原色改由每个实例的 instanceColor 表达；告警时才能统一显示纯红，且不影响其他模型共用的 mats。
 * 按源材质缓存，库存刷新触发 rebuildRacks 重建时复用同一份克隆材质，不重复创建。
 */
const alertableMaterialCache = new WeakMap<THREE.Material, { material: THREE.Material; baseColor: THREE.Color }>();

function alertableRackMaterial(source: THREE.Material): { material: THREE.Material; baseColor: THREE.Color } {
  const hit = alertableMaterialCache.get(source);
  if (hit) return hit;
  const srcColor = (source as THREE.MeshStandardMaterial).color;
  const baseColor = srcColor instanceof THREE.Color ? srcColor.clone() : new THREE.Color(0xffffff);
  const material = source.clone();
  const color = (material as THREE.MeshStandardMaterial).color;
  if (color instanceof THREE.Color) color.set(0xffffff);
  material.name = `${source.name || 'rack'}-alertable`;
  material.needsUpdate = true;
  const entry = { material, baseColor };
  alertableMaterialCache.set(source, entry);
  return entry;
}

function paintAllInstances(mesh: THREE.InstancedMesh, color: THREE.Color): void {
  if (mesh.count <= 0) return;
  for (let i = 0; i < mesh.count; i += 1) mesh.setColorAt(i, color);
  if (mesh.instanceColor) {
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.needsUpdate = true;
  }
}

export interface PalletSlot {
  /** 稳定库位键：`${row.id}:${bay}:${level}:${depth}`（与点击拾取 key 同格式） */
  key: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  aisle: number;
  row: string;
  bay: number;
  level: number;
  depth: number;
  tint: number;
}

export interface RackBuild {
  group: THREE.Group;
  signs: THREE.Mesh[];
  slots: PalletSlot[];
  occupied: number;
  total: number;
  /**
   * 按排设置/还原货架结构告警色（rowIds 为 RackRow.id）。
   * 只改写这些排各部件实例的 instanceColor，不影响同批次其他排和共享材质。
   */
  setRowsAlert: (rowIds: Iterable<string>, on: boolean) => void;
}

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 把后端下发的 base64 位图解码成 rackId → Uint8Array。
 *
 * 位序必须与 server/sources/visu-source.ts 的 packBits 严格对称：
 *   idx = level * bayCount + bay，idx 0 → byte0 的 bit0（低位在前）。
 *
 * 返回 null 表示"没有可用的真实数据"（未接入 / stale / 无 racks），
 * 调用方据此回退到演示填充率。
 *
 * 注意：只要 inventory 有效，**占用为 0 的排也要返回全 0 位图**——
 * 之前用 occupied>0 过滤掉空排，会让该排回退到演示占用（真实空排被画成有货，数据错误）。
 * 真实库位由 WCS 位图逐位决定；整库为空是合法状态，不再用演示值掩盖。
 */
function decodeInventory(
  inventory: SiteInventory | null | undefined,
): Map<string, Uint8Array> | null {
  if (!inventory || inventory.stale) return null;
  if (!Array.isArray(inventory.racks) || inventory.racks.length === 0) return null;
  if (!(inventory.positionsTotal > 0)) return null;
  const out = new Map<string, Uint8Array>();
  for (const rack of inventory.racks) {
    if (!rack || typeof rack.bits !== 'string') continue;
    const bytes = base64ToBytes(rack.bits);
    if (bytes.length === 0) continue;
    out.set(rack.id, bytes);
  }
  return out.size > 0 ? out : null;
}

function base64ToBytes(text: string): Uint8Array {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

function isBitSet(bytes: Uint8Array, idx: number, totalBits: number): boolean {
  if (idx < 0 || idx >= totalBits) return false;
  const byte = bytes[idx >> 3];
  if (byte === undefined) return false;
  return (byte >> (idx & 7)) % 2 === 1;
}

export function buildRacks(
  layout: SiteLayout,
  mats: SceneMaterials,
  _tex: SceneTextures,
  inventory?: SiteInventory | null,
): RackBuild {
  const group = new THREE.Group();
  group.name = 'racks';
  const signs: THREE.Mesh[] = [];

  const uprights: BoxSpec[] = [];
  const footplates: BoxSpec[] = [];
  const beams: BoxSpec[] = [];
  const ties: BoxSpec[] = [];
  const supportBars: BoxSpec[] = [];
  const decks: BoxSpec[] = [];
  const braces: BoxSpec[] = [];
  /** 排 id → 该排在 7 个部件数组里的连续区间起点。 */
  const rowRanges = new Map<string, Partial<Record<RackPartKey, { start: number; count: number }>>>();

  const L = layout.site.rack.levels;
  const rowH = layout.site.rack.baseY + L * layout.site.rack.levelH + 0.32;
  const rackX1 = layout.site.rack.x1;
  const gantryY = layout.rails[0]?.gantryY ?? rowH + 1.3;

  for (const row of layout.racks) {
    const B = row.bayCount;
    const bayW = (row.x1 - row.x0) / B;
    const halfD = row.depth / 2;
    const zFront = row.z - halfD + 0.09;
    const zBack = row.z + halfD - 0.09;
    const rowStart: Record<RackPartKey, number> = {
      uprights: uprights.length,
      footplates: footplates.length,
      beams: beams.length,
      ties: ties.length,
      supportBars: supportBars.length,
      decks: decks.length,
      braces: braces.length,
    };
    // 内排（面向本组堆垛机巷道）标签贴在朝巷道一侧横梁；外排与内排背靠背，标签贴外侧横梁。

    // 立柱
    for (let i = 0; i <= B; i++) {
      const x = row.x0 + i * bayW;
      uprights.push({ p: [x, rowH / 2 + 0.07, zFront], s: [0.135, rowH, 0.16] });
      uprights.push({ p: [x, rowH / 2 + 0.07, zBack], s: [0.135, rowH, 0.16] });
      footplates.push({ p: [x, 0.035, zFront], s: [0.34, 0.07, 0.4] });
      footplates.push({ p: [x, 0.035, zBack], s: [0.34, 0.07, 0.4] });
    }
    // 每层横梁 / 拉杆 / 支撑 / 层板 / 标签
    for (let l = 0; l < L; l++) {
      const levelBase = row.baseY + 0.13 + l * row.levelH;
      const beamY = levelBase - 0.06;
      for (let i = 0; i < B; i++) {
        const cx = row.x0 + (i + 0.5) * bayW;
        beams.push({ p: [cx, beamY, row.z - halfD + 0.06], s: [bayW - 0.05, 0.13, 0.07] });
        beams.push({ p: [cx, beamY, row.z + halfD - 0.06], s: [bayW - 0.05, 0.13, 0.07] });
        // 货位支撑梁（沿 Z）
        supportBars.push({ p: [cx - 0.29, levelBase - 0.012, row.z], s: [0.05, 0.045, row.depth - 0.2] });
        supportBars.push({ p: [cx + 0.29, levelBase - 0.012, row.z], s: [0.05, 0.045, row.depth - 0.2] });
        // 层板
        decks.push({ p: [cx, levelBase + 0.008, row.z], s: [bayW - 0.085, 0.022, row.depth - 0.16] });
      }
      for (let i = 0; i <= B; i += 2) {
        const x = row.x0 + i * bayW;
        ties.push({ p: [x, beamY, row.z], s: [0.06, 0.1, row.depth - 0.14] });
      }
    }
    // 背侧交叉斜撑（每 4 跨一组）
    for (let start = 2; start < B - 4; start += 8) {
      for (let seg = 0; seg < 2; seg++) {
        const x1 = row.x0 + (start + seg * 2) * bayW;
        const x2 = x1 + 2 * bayW;
        for (const [z, dz] of [
          [row.z - halfD - 0.015, -0.085],
          [row.z + halfD + 0.015, 0.085],
        ] as [number, number][]) {
          for (const l0 of [0, 3, 6]) {
            const y1 = row.baseY + 0.35 + l0 * row.levelH;
            const y2 = y1 + 3 * row.levelH - 0.22;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy);
            const ang = Math.atan2(dy, dx) * (seg % 2 === 0 ? 1 : -1);
            braces.push({ p: [(x1 + x2) / 2, (y1 + y2) / 2, z + dz], s: [len, 0.055, 0.05], rz: ang });
            braces.push({ p: [(x1 + x2) / 2, (y1 + y2) / 2, z + dz], s: [len, 0.055, 0.05], rz: -ang });
          }
        }
      }
    }

    rowRanges.set(row.id, {
      uprights: { start: rowStart.uprights, count: uprights.length - rowStart.uprights },
      footplates: { start: rowStart.footplates, count: footplates.length - rowStart.footplates },
      beams: { start: rowStart.beams, count: beams.length - rowStart.beams },
      ties: { start: rowStart.ties, count: ties.length - rowStart.ties },
      supportBars: { start: rowStart.supportBars, count: supportBars.length - rowStart.supportBars },
      decks: { start: rowStart.decks, count: decks.length - rowStart.decks },
      braces: { start: rowStart.braces, count: braces.length - rowStart.braces },
    });
  }

  // 结构件统一走告警可染色材质（白色底 + 逐实例原色），并把每个实例的原色写入 instanceColor；
  // 导轨/天轨仍用原共享材质，不参与货架告警染色。
  const partMeshes: { key: RackPartKey; mesh: THREE.InstancedMesh; baseColor: THREE.Color }[] = [];
  const addAlertablePart = (
    key: RackPartKey,
    source: THREE.Material,
    specs: BoxSpec[],
    opts: { cast?: boolean; name: string },
  ): void => {
    const { material, baseColor } = alertableRackMaterial(source);
    const mesh = addInstancedBoxes(group, material, specs, opts);
    paintAllInstances(mesh, baseColor);
    partMeshes.push({ key, mesh, baseColor });
  };

  addAlertablePart('uprights', mats.rackBlue, uprights, { name: 'rack-uprights' });
  addAlertablePart('footplates', mats.steelDark, footplates, { cast: false, name: 'rack-footplates' });
  addAlertablePart('beams', mats.rackOrange, beams, { name: 'rack-beams' });
  addAlertablePart('ties', mats.rackOrange, ties, { cast: false, name: 'rack-ties' });
  addAlertablePart('supportBars', mats.rackOrange, supportBars, { cast: false, name: 'rack-support-bars' });
  addAlertablePart('decks', mats.wireDeck, decks, { cast: false, name: 'rack-decks' });
  addAlertablePart('braces', mats.rackBlueDark, braces, { cast: false, name: 'rack-braces' });

  const rowEntries = new Map<string, RackPartEntry[]>();
  for (const [rowId, ranges] of rowRanges) {
    const list: RackPartEntry[] = [];
    for (const part of partMeshes) {
      const range = ranges[part.key];
      if (!range || range.count <= 0) continue;
      list.push({ mesh: part.mesh, start: range.start, count: range.count, baseColor: part.baseColor });
    }
    rowEntries.set(rowId, list);
  }
  const rackAlertColor = new THREE.Color(RACK_ALARM_COLOR);
  const setRowsAlert = (rowIds: Iterable<string>, on: boolean): void => {
    const touched = new Set<THREE.InstancedMesh>();
    for (const rowId of rowIds) {
      const list = rowEntries.get(rowId);
      if (!list) continue;
      for (const entry of list) {
        const color = on ? rackAlertColor : entry.baseColor;
        for (let i = 0; i < entry.count; i += 1) entry.mesh.setColorAt(entry.start + i, color);
        touched.add(entry.mesh);
      }
    }
    for (const mesh of touched) {
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  };


  // 顶部导向轨 / 天轨（位于堆垛机顶）+ 地面行走轨
  const railBeams: BoxSpec[] = [];
  const railPosts: BoxSpec[] = [];
  const floorRails: BoxSpec[] = [];
  const floorRailPlates: BoxSpec[] = [];
  for (const a of layout.aisles) {
    const rail = layout.rails.find((r) => r.aisle === a.no) ?? layout.rails[0];
    const rackX0 = Math.min(...a.rows.map((r) => r.x0));
    const railLen = rail ? rail.x1 - rail.x0 : (rackX1 - rackX0) + 1.2;
    const railCenter = rail ? (rail.x0 + rail.x1) / 2 : (rackX0 + rackX1) / 2;
    railBeams.push({ p: [railCenter, gantryY, a.centerZ], s: [railLen, 0.12, 0.16] });
    railPosts.push({ p: [rail ? rail.x0 + 0.5 : rackX0 - 1.3, gantryY - 0.22, a.centerZ], s: [0.12, 0.5, 0.12] });
    railPosts.push({ p: [rail ? rail.x1 - 0.5 : rackX1 + 1.3, gantryY - 0.22, a.centerZ], s: [0.12, 0.5, 0.12] });
    // 地面轨：DWG 平面块里堆垛机骑在一条居巷道中心线的单根地轨上（块内 y=675 居中），
    // 而不是两侧各一条。轨面 290 mm 宽 + 100 mm 高，与 GLB 里 FloorRail 的剖面一致。
    floorRails.push({ p: [railCenter, 0.05, a.centerZ], s: [railLen, 0.10, 0.29] });
    // 压板 / 锚栓底座每 0.75 m 一组
    const plateCount = Math.max(2, Math.round(railLen / 0.75));
    for (let i = 0; i <= plateCount; i++) {
      const px = railCenter - railLen / 2 + (railLen * i) / plateCount;
      floorRailPlates.push({ p: [px, 0.008, a.centerZ], s: [0.3, 0.016, 0.4] });
    }
  }
  addInstancedBoxes(group, mats.structureDark, railPosts, { cast: false, name: 'rack-sign-supports' });
  addInstancedBoxes(group, mats.steelDark, railBeams, { cast: false, name: 'rack-top-rails' });
  addInstancedBoxes(group, mats.steelLight, floorRails, { cast: false, name: 'crane-floor-rails' });
  addInstancedBoxes(group, mats.steelDark, floorRailPlates, { cast: false, name: 'crane-rail-plates' });

  /* ---------------- 货位占用与装载 ---------------- */
  const slots: PalletSlot[] = [];
  // 真实占用位图：rackId → 解码后的 Uint8Array；null 表示本排没有真实数据。
  const occupancy = decodeInventory(inventory);
  for (const row of layout.racks) {
    const B = row.bayCount;
    const positionsDeep = row.positionsDeep ?? layout.site.rack.positionsDeep ?? 1;
    const bayW = (row.x1 - row.x0) / B;
    const rowBits = occupancy?.get(row.id) ?? null;
    // 无真实位图：用 shared/demo-occupancy 的确定性演示占用（与后端 KPI 的 palletsStored 同源）。
    const demoBits = rowBits ? null : demoRowOccupancy({ ...row, positionsDeep });
    const rnd = mulberry32(hashStr(row.id) ^ 0x9e3779b9); // 仅用于摆放微扰
    let k = 0;
    for (let bay = 0; bay < B; bay++) {
      for (let l = 0; l < L; l++) {
        for (let depth = 0; depth < positionsDeep; depth++) {
          // 有真实位图：逐货位按库存决定（idx 与后端 VisuSource.packBits 对称）；
          // 无真实位图：按演示占用位图决定（索引与 demoRowOccupancy 的遍历顺序一致）。
          const occupied = rowBits ? isBitSet(rowBits, l * B + bay, B * L) : demoBits![k] === 1;
          k++;
          if (!occupied) continue;
          // 成品库只存一种货：恒安抽纸成品箱托盘。逐托只保留亮度/色温微扰，
          // 避免上万托同一张印刷完全同色形成“贴图墙”。
          const y = row.baseY + 0.13 + l * row.levelH + 0.052;
          const z = positionsDeep === 1 ? row.z : row.z + (depth === 0 ? -0.555 : 0.555);
          const x = row.x0 + (bay + 0.5) * bayW;
          slots.push({
            key: slotKeyOf(row.id, bay, l, depth),
            x: x + (rnd() - 0.5) * 0.045,
            y,
            z: z + (rnd() - 0.5) * 0.03,
            yaw: (rnd() - 0.5) * 0.045,
            aisle: row.aisle,
            row: row.id,
            bay,
            level: l,
            depth,
            tint: 0.82 + rnd() * 0.24,
          });
        }
      }
    }
  }

  const total = layout.racks.reduce(
    (n, r) => n + r.bayCount * r.levels * (r.positionsDeep ?? layout.site.rack.positionsDeep ?? 1),
    0,
  );
  return { group, signs, slots, occupied: slots.length, total, setRowsAlert };
}
