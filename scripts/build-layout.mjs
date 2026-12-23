#!/usr/bin/env node
/**
 * 由 CAD 派生数据生成三维场景布局。
 *
 * 数据来源（已归档在 data-source/）：
 *  - cad_1f_floorplan.html  : 由现场 DWG《重庆恒安编号图纸.dwg》提取的 1F 设备/托盘/提升机坐标；
 *  - hengan_2f.json / hengan_3f.json : 2F、3F 的设备坐标（Y 为楼面标高 6m / 12m）。
 *
 * 处理策略：
 *  - 以 2F/3F 共有的 24 条货架、12 条轨道、12 台堆垛机作为全场统一的核心坐标；
 *  - 1F 的 282 段输送线、56 台 AGV、围栏、控制柜来自 CAD 提取的 1F 布局；
 *  - 2F/3F 的输送线、AGV、机械臂、缠膜机、提升机来自各自楼层；
 *  - 同一核心对象（货架/堆垛机/轨道）只保留一份，按三层结构复用。
 * 输出：src/data/site-layout.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data-source');
const OUT = path.join(ROOT, 'src', 'data', 'site-layout.json');
const CAD_AUDIT = path.join(ROOT, 'docs', 'cad-audit.json');

const round = (n, p = 2) => Math.round(n * 10 ** p) / 10 ** p;
const uniq = (arr) => [...new Set(arr)];
const DEG = Math.PI / 180;

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

/* ------------------------------------------------------------------ */
/* 1. 读取三份原始数据                                                  */
/* ------------------------------------------------------------------ */

const html1 = fs.readFileSync(path.join(SRC, 'cad_1f_floorplan.html'), 'utf8');
const m1 = html1.match(/const M\s*=\s*(\[[\s\S]*?\]);/);
if (!m1) throw new Error('1F CAD data not found in cad_1f_floorplan.html');
const raw1 = JSON.parse(m1[1]);
const raw2 = loadJson(path.join(SRC, 'hengan_2f.json')).prefabList;
const raw3 = loadJson(path.join(SRC, 'hengan_3f.json')).prefabList;
const rawCore = raw3.filter((p) => p?.position && p.category !== 'device' && p.category !== 'conveyor_straight' && p.category !== 'static');
// DWG「重庆恒安编号图纸.dwg」→ 1F 平面块 A$C13AE4415（handle 2660404，层 04_Murata_cv）
// 内 22 排 / 48 个 Murata 双链输送单元的实测外廓（毫米；行由北向南排列）。
const apronDwg = loadJson(path.join(SRC, 'dwg_apron_1f.json')).meta;

/* ------------------------------------------------------------------ */
/* 2. 核心：货架 / 巷道 / 堆垛机 / 轨道                                 */
/* ------------------------------------------------------------------ */

const rackRaw = raw3
  .filter((p) => p.category === 'rack')
  .map((p) => ({ id: p.name, z: p.position[2], dim: p.dim || [99, 9, 2] }))
  .sort((a, b) => a.z - b.z);

if (rackRaw.length !== 24) throw new Error(`expected 24 rack rows, got ${rackRaw.length}`);

const RACK_X0 = 6.0;
// DWG 命名块「RACK 双工位」的实测长度：49 个 2.4 m 双工位 = 117.6 m。
// 取 98 个 1.2 m 单货格与 2.4 m 双工位同宽，便于货位/动画按单列建模。
const RACK_LENGTH = 117.6;
const RACK_X1 = RACK_X0 + RACK_LENGTH;
const RACK_BAYS = 98;
const RACK_LEVELS = 9;
const RACK_DEPTH = 2.2;
// DWG「RACK L」立面块：9 个 2.25 m 层间、总高 21.4 m。
const RACK_BASE_Y = 0.8;
const RACK_LEVEL_H = 2.25;
const RACK_BEAM_H = 0.14;

// 货架西端输送机带锚点：
//  - 横向：DWG 行内单元外包络（含 20 mm 单元间隙）东端统一落在货架西端线前 0.15 m；
//  - 纵向：DWG 北端排 Ay=84486.5 落在原 1F 月台最南排 z=62.56，向南只做整体平移，不压缩排距。
const APRON_EAST_X = RACK_X0 - 0.15;
const APRON_NORTH_ANCHOR_Z = 62.56;
const APRON_NORTH_Y_MM = 84486.5;
const APRON_UNIT_GAP_M = (apronDwg.unitGapMm ?? 20) / 1000;
const APRON_DECK_HEIGHT = 0.72;

const aislePairs = [];
for (let i = 0; i < rackRaw.length; i += 2) {
  const a = rackRaw[i];
  const b = rackRaw[i + 1];
  aislePairs.push({
    centerZ: round((a.z + b.z) / 2, 3),
    rows: [
      { ...a, side: 'N' },
      { ...b, side: 'S' },
    ],
  });
}
// 由南到北（Z 最大 → 最小）对应 UL01..UL12，与现场编号一致
aislePairs.sort((a, b) => b.centerZ - a.centerZ);

const aisles = aislePairs.map((pair, idx) => {
  const no = String(idx + 1).padStart(2, '0');
  return {
    id: `A${no}`,
    no: idx + 1,
    craneId: `UL${no}`,
    centerZ: round(pair.centerZ, 3),
    x0: RACK_X0,
    x1: RACK_X1,
    rows: pair.rows.map((r, j) => ({
      id: r.id,
      side: r.side,
      x0: RACK_X0,
      x1: RACK_X1,
      z: round(r.z, 3),
      bayCount: RACK_BAYS,
      levels: RACK_LEVELS,
      depth: RACK_DEPTH,
      baseY: RACK_BASE_Y,
      levelH: RACK_LEVEL_H,
      beamH: RACK_BEAM_H,
    })),
  };
});

const cranes = aisles.map((a, idx) => ({
  id: a.craneId,
  aisle: a.no,
  kind: ['UL05', 'UL06', 'UL07', 'UL08'].includes(a.craneId) ? 'dual' : 'single',
  z: round(a.centerZ, 3),
  x: 8.2,
  x0: 8.0,
  // 货架端部 123.6 m，堆垛机保留端部安全距离
  x1: RACK_X1 - 2.0,
  // 货架 21.4 m，堆垛机需高于架顶；GLB 基准高 19.5 m，由场景按 mastHeight 等比拉高
  height: 22.2,
  mastHeight: 22.0,
}));

// 顶部轨道/天轨（与巷道同高）；底部导轨由 scene 根据 aisle 生成。
const rails = aisles.map((a, idx) => ({
  id: `RAIL-${String(idx + 1).padStart(2, '0')}`,
  aisle: a.no,
  z: round(a.centerZ, 3),
  x0: RACK_X0 - 1.8,
  x1: 124.0,
  y: 0.04,
  gantryY: 22.15,
}));

/* ------------------------------------------------------------------ */
/* 3. 楼层作业设备                                                      */
/* ------------------------------------------------------------------ */

const conveyors = [];
const agvs = [];
const fences = [];
const controlCases = [];
const arms = [];
const wrappers = [];
const seen = new Set();

function addConveyor(c) {
  const key = `${c.floor}:${c.id}`;
  if (seen.has(key)) return;
  seen.add(key);
  conveyors.push(c);
}

// --- 1F: CAD 提取数据（M）---
// 原 cad_1f_floorplan.html 的 48 个 ASRS-APRON 段是旧派生的 1~2 m 通用链条机，
// 已由下面从 DWG 原块实测的 48 个 Murata 单元取代。旧 ID 保留并顺序重绑，保证
// config/devices.yaml（如 P01004）与遥测定位连续。
const legacyApronIds = raw1
  .filter((p) => (p.type === 'Chain' || p.type === 'Roller') && p.x > 0)
  .sort((a, b) => (Math.abs(b.z - a.z) > 0.01 ? b.z - a.z : a.x - b.x))
  .map((p) => p.name);
for (const p of raw1) {
  if (p.type === 'Chain' || p.type === 'Roller') {
    if (p.x > 0) continue; // 西端靠货架带由 DWG Murata 单元重建
    addConveyor({
      id: p.name,
      floor: '1F',
      x: round(p.x),
      z: round(p.z),
      y: 0,
      length: round(p.length ?? 2),
      width: round(p.width ?? 1),
      yaw: round((p.rot_deg ?? 0) * DEG, 4),
      kind: p.type === 'Roller' ? 'roller' : 'chain',
      deckHeight: 0.68,
      zone: p.x > 0 ? 'ASRS-APRON' : 'OUTBOUND',
    });
  } else if (p.type === 'agvmover' || p.type === 'agvlift') {
    agvs.push({
      id: p.name,
      kind: p.type === 'agvlift' ? 'lift' : 'mover',
      floor: '1F',
      x: round(p.x),
      z: round(p.z),
      y: 0,
      yaw: round((p.rot_deg ?? 0) * DEG, 4),
      zone: 'OUTBOUND',
    });
  } else if (p.type === 'fence') {
    fences.push({
      id: p.name,
      floor: '1F',
      x: round(p.x),
      z: round(p.z),
      yaw: round((p.rot_deg ?? 0) * DEG, 4),
      length: round(p.length ?? 1),
      height: p.extra?.height ?? 2,
    });
  } else if (p.type === 'controlcase') {
    controlCases.push({
      id: p.name,
      floor: '1F',
      x: round(p.x),
      z: round(p.z),
      yaw: round((p.rot_deg ?? 0) * DEG, 4),
    });
  }
}

// --- 1F 西端靠货架 Murata 双链输送机带（DWG A$C13AE4415 实测）---
{
  const dwgUnits = apronDwg.rows.flatMap((row) =>
    row.units.map((u) => ({ ...u, rowY: row.row_y_mm })),
  );
  if (legacyApronIds.length !== dwgUnits.length) {
    throw new Error(`DWG apron unit count mismatch: legacy=${legacyApronIds.length}, dwg=${dwgUnits.length}`);
  }
  let unitIndex = 0;
  for (const row of apronDwg.rows) {
    const units = [...row.units].sort((a, b) => a.ax0_mm - b.ax0_mm);
    const rowLengthM = row.total_length_mm / 1000;
    let cursorX = APRON_EAST_X - rowLengthM;
    const z = round(APRON_NORTH_ANCHOR_Z - (APRON_NORTH_Y_MM - row.row_y_mm) / 1000, 3);
    for (const u of units) {
      const length = round(u.length_mm / 1000, 3);
      const width = round(u.width_mm / 1000, 3);
      addConveyor({
        id: legacyApronIds[unitIndex++],
        floor: '1F',
        x: round(cursorX + length / 2, 3),
        z,
        y: 0,
        length,
        width,
        yaw: round((u.rot_deg * DEG) % (Math.PI * 2), 4),
        kind: 'chain',
        deckHeight: APRON_DECK_HEIGHT,
        zone: 'ASRS-APRON',
        template: 'murata',
        unitType: u.unit,
        chainCount: 2,
        palletFrame: [u.pallet_frame_mm[0] / 1000, u.pallet_frame_mm[1] / 1000],
        dwgHandle: u.handle,
        dwgBlock: u.block,
        dwgRowY: row.row_y_mm,
      });
      cursorX += length + APRON_UNIT_GAP_M;
    }
  }
}

// --- 2F / 3F: 场景原数据 ---
function addFloor(floor, raw, elevation, opts = {}) {
  for (const p of raw) {
    if (!p.position || p.position[0] == null) continue;
    const [px, py, pz] = p.position;
    const yaw = p.rotation?.[1] ?? 0;

    if (p.category === 'conveyor_straight') {
      // 2F 数据中有 1 段 y=0 的残留，3F 中有 P02024 的重复项（y=6），忽略
      if (floor === '2F' && Math.abs(py - elevation) > 0.5) continue;
      if (floor === '3F' && (Math.abs(py - elevation) > 0.5 || p.name === 'P02024')) continue;
      // 3F 西侧仅有 2 段孤立短输送（F3-L3001/02），无 AGV/机械臂配套；3F 实际作业面在东侧
      // 后道车间（x>=112）。不为孤立线体建整层西侧夹层，避免遮挡 2F 拣选层并保持剖视可读性。
      if (floor === '3F' && px < 100) continue;
      addConveyor({
        id: p.name,
        floor,
        x: round(px),
        z: round(pz),
        y: elevation,
        length: round(p.length ?? 1.2),
        width: round(p.width ?? 1),
        yaw: round(yaw, 4),
        kind: p.type === 'Roller' ? 'roller' : 'chain',
        deckHeight: Math.max(0.5, Math.min(1.15, p.height ?? 0.8)),
        zone: px > 80 ? 'EAST' : floor === '2F' ? 'PICK' : 'INBOUND',
      });
    } else if (p.category === 'device' && p.type === 'agvmover') {
      if (Math.abs(py - elevation) > 0.5) continue;
      agvs.push({
        id: p.name,
        kind: 'mover',
        floor,
        x: round(px),
        z: round(pz),
        y: elevation,
        yaw: round(yaw, 4),
        zone: px > 80 ? 'EAST' : floor === '2F' ? 'PICK' : 'INBOUND',
      });
    } else if (p.category === 'device' && p.type === 'agvlift') {
      if (Math.abs(py - elevation) > 0.5) continue;
      agvs.push({
        id: p.name,
        kind: 'lift',
        floor,
        x: round(px),
        z: round(pz),
        y: elevation,
        yaw: round(yaw, 4),
        zone: px > 80 ? 'EAST' : 'INBOUND',
      });
    } else if (p.type === 'robotarm' && floor === '3F') {
      arms.push({ id: p.name, floor, x: round(px), z: round(pz), y: elevation, yaw: 0 });
    } else if (p.type === 'palletwrapper') {
      wrappers.push({
        id: p.name,
        floor,
        x: round(px),
        z: round(pz),
        y: elevation,
        yaw: round(yaw, 4),
      });
    }
    // 2F/3F 的围栏、控制柜与 1F 重复（同一现场设施在每层场景里被复制），不重复采集。
  }
  void opts;
}
addFloor('2F', raw2, 6);
addFloor('3F', raw3, 12);

// 2F 数据中 1F 已有的 F2-C2001 等无重复；AGV 唯一化
const agvSeen = new Set();
const agvsUniq = agvs.filter((a) => {
  if (agvSeen.has(a.id)) return false;
  agvSeen.add(a.id);
  return true;
});

// 现场 146 台 AGV 的编号/车型/区域（来源于《设备ID设备类型所属楼层对应表.xlsx》）。
// 车型按表头绑定：C10 / E10TC / E10TH，而不是按场景旧 AC/AL 编号猜。
const fleetFile = JSON.parse(fs.readFileSync(path.join(SRC, 'agv-fleet-real.json'), 'utf8'));
const fleetAreas = fleetFile.areas;
const agvGroupSpecs = [
  { area: fleetAreas[1], floor: '1F', zone: 'OUTBOUND', match: (a) => a.floor === '1F' },
  { area: fleetAreas[2], floor: '2F', zone: 'PICK', match: (a) => a.floor === '2F' && Number(a.id.slice(2)) <= 221 },
  { area: fleetAreas[3], floor: '2F', zone: 'EAST', match: (a) => a.floor === '2F' && Number(a.id.slice(2)) >= 222 },
  { area: fleetAreas[0], floor: '3F', zone: 'INBOUND', match: (a) => a.floor === '3F' && a.id.startsWith('AL') },
  { area: fleetAreas[4], floor: '3F', zone: 'EAST', match: (a) => a.floor === '3F' && a.id.startsWith('AC') },
];
const fleetUsed = new Set();
const agvsReal = [];
for (const spec of agvGroupSpecs) {
  const rows = agvsUniq
    .filter((a) => !fleetUsed.has(a.id) && spec.match(a))
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  if (rows.length !== spec.area.ids.length) {
    throw new Error(`AGV 分组数量不一致: ${spec.area.area} 场景 ${rows.length} / Excel ${spec.area.ids.length}`);
  }
  rows.forEach((a, i) => {
    fleetUsed.add(a.id);
    agvsReal.push({
      id: spec.area.ids[i],
      kind: spec.area.kind,
      model: spec.area.model,
      floor: spec.floor,
      x: a.x,
      z: a.z,
      y: a.y,
      yaw: a.yaw,
      zone: spec.zone,
      area: spec.area.area,
    });
  });
}
if (agvsReal.length !== 146) throw new Error(`AGV 总数应为 146，实际 ${agvsReal.length}`);

// 缠膜机去重（2F 的 F2-WRAP1 与 3F 的 F3-WRAP1 坐标相同但属于不同楼层）
const wrapperSeen = new Set();
const wrappersUniq = wrappers.filter((w) => {
  if (wrapperSeen.has(w.id)) return false;
  wrapperSeen.add(w.id);
  return true;
});

const lifts = [
  { id: 'D-LF01', x: -7.5, z: -2.21, y: 0, top: 12.6, yaw: 0 },
  { id: 'D-LF02', x: -7.4, z: -74.99, y: 0, top: 12.6, yaw: 0 },
];

/* ------------------------------------------------------------------ */
/* 4. 建筑 / 剖切楼板 / 标注                                            */
/* ------------------------------------------------------------------ */

// 剖视模型：西侧高架库大厅 + 东侧后道车间。只保留结构梁柱、局部夹层平台与背墙，
// 不封屋顶与南墙，便于从西南侧看清三层作业面。
const structure = {
  // 高架库大厅按 DWG 货架末端（x≈123.6）向东留出端部通道，西厅边界取 124 m。
  westHall: { x0: -38, x1: 124, z0: -96, z1: 78, ground: 0, roof: 24.5 },
  eastHall: { x0: 124, x1: 218, z0: -98, z1: 78, ground: 0, roof: 17.6 },
  slabs: [
    // ground floor
    { level: '1F', y: 0, x0: -38, x1: 218, z0: -98, z1: 78 },
  ],
  decks: [
    { id: '2F-W', floor: '2F', y: 6, x0: -34, x1: 6.2, z0: -84, z1: 76 },
    { id: '2F-E', floor: '2F', y: 6, x0: 124, x1: 154, z0: -96, z1: -60 },
    { id: '2F-S', floor: '2F', y: 6, x0: 112, x1: 124, z0: -96, z1: -60 },
    { id: '3F-E', floor: '3F', y: 12, x0: 124, x1: 216, z0: -96, z1: 76 },
    { id: '3F-S', floor: '3F', y: 12, x0: 112, x1: 124, z0: -96, z1: -60 },
  ],
  // 结构柱（按 12m 柱距，取与 CAD 轴网相近的排布）
  columnGrid: {
    x: [-36, -24, -12, 0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 124, 136, 152, 168, 184, 200, 216],
    z: [-96, -72, -48, -24, 0, 24, 48, 76],
  },
};

// 地面标识文字（来自 CAD 标注：成品出库口 / 空托盘入库口 / 拣货区域）
const floorLabels = [
  { id: 'L-OUT-1', text: '成品出库口', floor: '1F', x: -15, z: 34, yaw: 0, tone: 'amber', size: 1.8 },
  { id: 'L-OUT-2', text: '成品出库口', floor: '1F', x: -18, z: 58, yaw: 0, tone: 'amber', size: 1.7 },
  { id: 'L-EMPTY-1', text: '空托盘入库口', floor: '1F', x: -20, z: -20, yaw: 0, tone: 'paper', size: 1.6 },
  { id: 'L-PICK-1', text: '拣货区域', floor: '2F', x: -22, z: 32, yaw: 0, tone: 'cyan', size: 1.6 },
  { id: 'L-PICK-2', text: '拣货区域', floor: '2F', x: -22, z: -14, yaw: 0, tone: 'cyan', size: 1.6 },
  { id: 'L-PICK-3', text: '拣货区域', floor: '2F', x: -22, z: -58, yaw: 0, tone: 'cyan', size: 1.6 },
  { id: 'L-PICK-4', text: '拣货区域', floor: '2F', x: -18.5, z: 52.5, yaw: 0, tone: 'cyan', size: 2.0 },
  { id: 'L-PICK-5', text: '2F 拣选 / PICKING', floor: '2F', x: -15, z: 63, yaw: 0, tone: 'paper', size: 1.4 },
  { id: 'L-IN-1', text: '成品入库口', floor: '3F', x: 130, z: 70, yaw: 0, tone: 'amber', size: 1.6 },
  { id: 'L-PALL-1', text: '码垛工段', floor: '3F', x: 158, z: 34, yaw: 0, tone: 'amber', size: 2.0 },
  { id: 'L-WRAP-1', text: '缠膜工位', floor: '2F', x: 128, z: -58, yaw: 0, tone: 'paper', size: 1.4 },
];

// 亮点区域（用于小地图与相机）
const zones = [
  { id: 'ASRS', label: '高架立体库', floor: 'all', x0: 0, x1: 124, z0: -57, z1: 76, tone: 'blue' },
  { id: 'PICK', label: '2F 拣选线', floor: '2F', x0: -36, x1: 8, z0: -84, z1: 76, tone: 'cyan' },
  { id: 'OUTBOUND', label: '1F 出库接驳', floor: '1F', x0: -34, x1: 8, z0: -84, z1: 76, tone: 'amber' },
  { id: 'INBOUND', label: '3F 码垛 / 入库', floor: '3F', x0: 124, x1: 216, z0: -96, z1: 76, tone: 'amber' },
  { id: 'WRAP', label: '2F 缠膜', floor: '2F', x0: 124, x1: 154, z0: -96, z1: -60, tone: 'paper' },
];

/* ------------------------------------------------------------------ */
/* 5. 统计与输出                                                        */
/* ------------------------------------------------------------------ */

const stats = {
  aisles: aisles.length,
  rackRows: aisles.reduce((n, a) => n + a.rows.length, 0),
  rackBays: aisles.reduce((n, a) => n + a.rows.length * RACK_BAYS, 0),
  positions: aisles.reduce((n, a) => n + a.rows.length * RACK_BAYS * RACK_LEVELS * 2, 0),
  cranes: cranes.length,
  singleMast: cranes.filter((c) => c.kind === 'single').length,
  dualMast: cranes.filter((c) => c.kind === 'dual').length,
  conveyors: conveyors.length,
  conveyorsByFloor: Object.fromEntries(['1F', '2F', '3F'].map((f) => [f, conveyors.filter((c) => c.floor === f).length])),
  agvs: agvsReal.length,
  agvsByFloor: Object.fromEntries(['1F', '2F', '3F'].map((f) => [f, agvsReal.filter((a) => a.floor === f).length])),
  arms: arms.length,
  lifts: lifts.length,
  wrappers: wrappersUniq.length,
  fences: fences.length,
  controlCases: controlCases.length,
  bounds: {
    x: [Math.min(...conveyors.map((c) => c.x), ...agvsReal.map((a) => a.x), -38), Math.max(...conveyors.map((c) => c.x), ...agvsReal.map((a) => a.x), 218)],
    z: [Math.min(...conveyors.map((c) => c.z), ...agvsReal.map((a) => a.z), -98), Math.max(...conveyors.map((c) => c.z), ...agvsReal.map((a) => a.z), 78)],
  },
};

const out = {
  meta: {
    name: '重庆恒安纸业三期立体库',
    generatedAt: new Date().toISOString(),
    units: 'meters',
    coordinateSystem: 'three.js: +X east, +Y up, +Z south',
    sources: [
      'DWG 重庆恒安编号图纸.dwg（2,051,985 objects；核心设备层：0立库设备 / TUSK--设备 / TUSK--AGV路线 / TUSK--托盘 / TUSK--区域规划）',
      'data-source/dwg_apron_1f.json（DWG 1F 平面块 A$C13AE4415 内 Murata 双链输送带：22 排 / 48 单元，实测外廓 2500×1260 / 1800×1060 / 1120×1260 mm）',
      'data-source/cad_1f_floorplan.html（1F CAD 提取：282 段输送线、56 台 AGV、81 片围栏、12 台控制柜）',
      'data-source/hengan_2f.json（2F：274 段输送线、33 台 AGV、1 台缠膜机）',
      'data-source/hengan_3f.json（3F：188 段输送线、57 台 AGV、8 台机械臂、2 台缠膜机）',
    ],
    notes: [
      '24 条货架、12 台堆垛机、12 条轨道为三层共用核心，坐标取自 2F/3F 一致数据；',
      '货架尺寸取自 DWG 命名块：RACK 双工位长 117.6 m（49×2.4 m）、RACK L 高 21.4 m（9×2.25 m），98 单列 × 9 层 × 双深；',
      '1F 西端靠货架 48 段为 DWG Murata 双链单元：每排 1800+2500(+1120) mm、20 mm 单元间隙、双链/双黄边/每单元一套电机；东端统一收敛到货架西端线前 0.15 m，排距按 DWG 1:1 mm 还原；',
      '堆垛机编号 UL01–UL12 由南向北（Z 大→小）与现场一致，UL05–UL08 为双立柱；',
      'AGV 编号取 Excel 设备表，车型按列名绑定：1F 404–995(E10TC)、2F 411–975(E10TC)+505–983(E10TH)、3F 12101–12236(C10)+900–999(E10TH)；',
      '场景为剖切展示模型：保留夹层平台、结构柱与背墙，不封屋顶/南墙。',
    ],
  },
  site: {
    bounds: { x0: -42, x1: 222, z0: -102, z1: 82 },
    levels: [0, 6, 12],
    roof: { west: 24.5, east: 17.6 },
    rack: {
      x0: RACK_X0, x1: RACK_X1, bayCount: RACK_BAYS, levels: RACK_LEVELS,
      depth: RACK_DEPTH, baseY: RACK_BASE_Y, levelH: RACK_LEVEL_H, beamH: RACK_BEAM_H,
    },
  },
  aisles,
  racks: aisles.flatMap((a) => a.rows.map((r) => ({ ...r, aisle: a.no, centreZ: a.centerZ }))),
  cranes,
  rails,
  lifts,
  conveyors,
  agvs: agvsReal,
  arms,
  wrappers: wrappersUniq,
  fences,
  controlCases,
  structure,
  floorLabels,
  zones,
  stats,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
fs.mkdirSync(path.dirname(CAD_AUDIT), { recursive: true });
fs.writeFileSync(
  CAD_AUDIT,
  JSON.stringify(
    {
      generatedAt: out.meta.generatedAt,
      dwg: 'D:\\Work\\Program\\01_git_project\\tutorial\\AGV\\重庆恒安编号图纸.dwg',
      dwgVersion: 'AC1032 (AutoCAD 2018)',
      dwgObjectsParsed: 2051985,
      entitiesParsed: {
        LINE: 1463633, ARC: 186306, SPLINE: 124507, CIRCLE: 58845, LWPOLYLINE: 46451,
        ELLIPSE: 30340, INSERT: 29688, POINT: 13554, MTEXT: 7252, TEXT: 4563,
      },
      warehouseLayers: {
        '0立库设备': 2144, 'TUSK--设备': 10590, 'TUSK--AGV路线': 706, 'TUSK--托盘': 450,
        'TUSK--区域规划': 118, '原点侧设备': 16, '库设备': 13, 'ROBO-设备': 2,
      },
      extractedLabels: ['成品出库口', '空托盘入库口', '拣货区域', '空托盘跺', '实托盘', '上层1分3'],
      layoutStats: stats,
    },
    null,
    2,
  ),
);

console.log('site-layout written:', path.relative(ROOT, OUT));
console.log(JSON.stringify(stats, null, 2));
