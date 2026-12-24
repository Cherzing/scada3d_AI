#!/usr/bin/env node
/**
 * 由 CAD 派生数据生成三维场景布局。
 *
 * 数据来源（已归档在 data-source/）：
 *  - cad_1f_floorplan.html  : 由现场 DWG《重庆恒安编号图纸.dwg》提取的 1F 设备/托盘/提升机坐标；
 *  - hengan_2f.json / hengan_3f.json : 2F、3F 的设备坐标（Y 为楼面标高 6m / 12m）。
 *
 * 处理策略：
 *  - 以 DWG《重庆恒安编号图纸.dwg》平面块 A$C13AE4415 内的 12 条巷道、每巷道 4 排货架（共 48 排）、12 台堆垛机作为全场统一的核心坐标；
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
// DWG《重庆恒安编号图纸.dwg》块 A$C13AE4415 内实测的 12 组货架（RACK 双工位 / xhs），
// 每组 4 排（两排背靠背 + 中间堆垛机巷道 + 两排背靠背），由 scripts 外一次性从原 DWG 提取。
const asrsDwg = loadJson(path.join(SRC, 'dwg_asrs_racks.json'));

/* ------------------------------------------------------------------ */
/* 2. 核心：货架 / 巷道 / 堆垛机 / 轨道（DWG 四排一组 × 12 巷道）        */
/* ------------------------------------------------------------------ */

// 坐标映射（A$C13AE4415 块内局部 mm → three.js 场景 m，全程 1:1 刚体变换，不缩放排距）：
//  - X：DWG +X（货架长向、向东）→ 场景 +X；以 RACK 双工位西端线 99445.5 mm 锚定到场景 x=6.0 m。
//  - Z：DWG +Y（向北）→ 场景 -Z（+Z 向南）；z = SCENE_Z_REF_M - y_dwg_mm/1000。
//    取 SCENE_Z_REF_M = 54.0 时，48 排货架覆盖场景 z ∈ [-32.39, +52.37]（组中 ≈ +10 m），
//    与既有剖切大厅、西侧接驳线、相机机位和 ASRS 小地图范围兼容。
const RACK_X0 = 6.0;
const DWG_REF_RACK_X0_MM = 99445.5;
const SCENE_X_FROM_DWG = RACK_X0 - DWG_REF_RACK_X0_MM / 1000; // -93.4455 m
const SCENE_Z_FROM_DWG = 54.0; // m

// DWG 命名块「RACK 双工位」/「xhs」实测：每组每排 49 个 2.4 m 双工位 = 117.6 m，
// 每个 2.4 m 双工位内并排放 2 个 1000×1200 mm 托盘 → 沿长向 98 个托盘位（1.2 m 节距）。
const RACK_LENGTH = 117.6;
const RACK_X1 = RACK_X0 + RACK_LENGTH;
const RACK_BAYS = 98;
const RACK_LEVELS = 9;
// DWG 平面实测单排进深 1200 mm；背靠背两排中心距 1300 mm（背隙 100 mm）。
// 存储双深由“两排背靠背”实现，而不是在单排里塞两个深度货位：每排 1 深。
const RACK_DEPTH = 1.2;
const RACK_POSITIONS_DEEP = 1;
// DWG「RACK L」立面块：9 个 2.25 m 层间、总高 21.4 m。
const RACK_BASE_Y = 0.8;
const RACK_LEVEL_H = 2.25;
const RACK_BEAM_H = 0.14;

const APRON_UNIT_GAP_M = (apronDwg.unitGapMm ?? 20) / 1000;
const APRON_DECK_HEIGHT = 0.72;

if (!Array.isArray(asrsDwg.strips) || asrsDwg.strips.length !== 12) {
  throw new Error(`DWG asrs strips should be 12, got ${asrsDwg.strips?.length}`);
}

// 由南到北（场景 Z 大 → 小）对应 UL01..UL12：最南组（DWG 局部 Y 最小）为 UL01。
const stripsSorted = [...asrsDwg.strips].sort(
  (a, b) => (SCENE_Z_FROM_DWG - a.aisleCenterYmm / 1000) > (SCENE_Z_FROM_DWG - b.aisleCenterYmm / 1000) ? -1 : 1,
);

const aisles = stripsSorted.map((s, idx) => {
  const no = String(idx + 1).padStart(2, '0');
  if (s.ulNo !== idx + 1 || s.craneId !== `UL${no}`) {
    throw new Error(`DWG strip UL numbering mismatch at idx ${idx}: got ulNo=${s.ulNo}, craneId=${s.craneId}`);
  }
  if (!Array.isArray(s.rows) || s.rows.length !== 4) {
    throw new Error(`${s.craneId} should have 4 rack rows from DWG, got ${s.rows?.length}`);
  }
  let centerZ = round(SCENE_Z_FROM_DWG - s.aisleCenterYmm / 1000, 3);
  // 按场景 Z 降序排列（南外排 → 南内排 → 北内排 → 北外排）
  const rows = [...s.rows].map((r, j) => {
    const z = round(SCENE_Z_FROM_DWG - r.y_mm / 1000, 3);
    const x0 = round(r.x0_mm / 1000 + SCENE_X_FROM_DWG, 3);
    const x1 = round(x0 + RACK_LENGTH, 3);
    const isInner = Math.abs(z - centerZ) < 2.0;
    return {
      id: `R-R${no}-${j + 1}`,
      side: z >= centerZ ? 'S' : 'N',
      inner: isInner,
      positionsDeep: RACK_POSITIONS_DEEP,
      x0,
      x1,
      z,
      bayCount: RACK_BAYS,
      levels: RACK_LEVELS,
      depth: RACK_DEPTH,
      baseY: RACK_BASE_Y,
      levelH: RACK_LEVEL_H,
      beamH: RACK_BEAM_H,
      dwgBlock: s.sourceBlock,
      dwgYmm: r.y_mm,
    };
  }).sort((a, b) => b.z - a.z).map((r, j) => ({ ...r, id: `R-R${no}-${j + 1}`, side: r.z >= centerZ ? 'S' : 'N' }));
  // 巷道中心取两内排中点（3 位小数），保证 centerZ、两内排中点与 crane.z 完全一致
  const centerZExact = centerZ;
  centerZ = round((rows[1].z + rows[2].z) / 2, 3);
  if (Math.abs(centerZ - centerZExact) > 0.002) {
    throw new Error(`${s.craneId} centerZ drift too large`);
  }
  // 几何自检：背靠背 1.3 m / 巷道两侧 2.7 m / 背靠背 1.3 m，且巷道中心在两内排正中
  const dz01 = rows[0].z - rows[1].z;
  const dz12 = rows[1].z - rows[2].z;
  const dz23 = rows[2].z - rows[3].z;
  if (Math.abs(dz01 - 1.3) > 0.005 || Math.abs(dz12 - 2.7) > 0.005 || Math.abs(dz23 - 1.3) > 0.005) {
    throw new Error(`${aisleLabel(no)} row pitch mismatch: ${dz01}, ${dz12}, ${dz23}`);
  }
  if (Math.abs((rows[1].z + rows[2].z) / 2 - centerZ) > 0.002) {
    throw new Error(`${s.craneId} centerZ is not midpoint of inner rows`);
  }
  const minX0 = Math.min(...rows.map((r) => r.x0));
  const maxX1 = Math.max(...rows.map((r) => r.x1));
  return {
    id: `A${no}`,
    no: idx + 1,
    craneId: `UL${no}`,
    zone: s.zone,
    sourceBlock: s.sourceBlock,
    centerZ,
    x0: minX0,
    x1: maxX1,
    rows,
  };
});

function aisleLabel(no) {
  return `A${String(no).padStart(2, '0')}`;
}

const allRackRowZs = aisles.flatMap((a) => a.rows.map((r) => r.z));

const cranes = aisles.map((a) => ({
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
// 与货架采用同一套 1:1 刚体坐标变换（x_scene = x_local_mm/1000 + SCENE_X_FROM_DWG，
// z_scene = SCENE_Z_FROM_DWG - y_local_mm/1000）：
//  - 保留 DWG 真实 ax0_mm 西端对齐与 20 mm 单元间隙（不再人为把东端拉齐到 5.85 m）；
//  - 每排输送线 Z 直接落在它所对接的货架排 Z 上（DWG 中两者 Y 差 ≤0.4 mm）。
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
    const rawZ = SCENE_Z_FROM_DWG - row.row_y_mm / 1000;
    // 吸附到对应的 DWG 货架排 Z（保证输送机与所服务的货架排精确共线）
    let bestZ = null;
    for (const rz of allRackRowZs) {
      if (Math.abs(rz - rawZ) < 0.02 && (bestZ === null || Math.abs(rz - rawZ) < Math.abs(bestZ - rawZ))) bestZ = rz;
    }
    if (bestZ === null) {
      throw new Error(`DWG apron row Y=${row.row_y_mm} does not match any of the 48 DWG rack rows (z=${rawZ})`);
    }
    const z = bestZ;
    for (const u of units) {
      const length = round(u.length_mm / 1000, 3);
      const width = round(u.width_mm / 1000, 3);
      const westX = u.ax0_mm / 1000 + SCENE_X_FROM_DWG;
      addConveyor({
        id: legacyApronIds[unitIndex++],
        floor: '1F',
        x: round(westX + length / 2, 3),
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
        dwgAx0Mm: u.ax0_mm,
      });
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
  { id: 'ASRS', label: '高架立体库', floor: 'all', x0: 5, x1: 124, z0: -34, z1: 54, tone: 'blue' },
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
  rowsPerAisle: 4,
  rackBays: aisles.reduce((n, a) => n + a.rows.length * RACK_BAYS, 0),
  rackDoubleBays: aisles.reduce((n, a) => n + a.rows.length * (RACK_BAYS / 2), 0),
  positions: aisles.reduce((n, a) => n + a.rows.length * RACK_BAYS * RACK_LEVELS * RACK_POSITIONS_DEEP, 0),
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
      'data-source/dwg_asrs_racks.json（DWG A$C13AE4415 内 RACK 双工位与 xhs 实测：12 个四排货架组、48 排货架、12 条堆垛机巷道，含双工位堆垛机位置）',
      'data-source/cad_1f_floorplan.html（1F CAD 提取：输送线、AGV、围栏、控制柜原始锚点）',
      'data-source/hengan_2f.json（2F：输送线、AGV、缠膜机）',
      'data-source/hengan_3f.json（3F：输送线、AGV、机械臂、缠膜机）',
    ],
    notes: [
      '货架/巷道改为 DWG 实测 12 个四排货架组：12 条巷道、每条巷道两侧各 2 排背靠背货架（共 4 排/巷道、48 排总排数）；',
      '单排进深 1.2 m（DWG 平面 1200 mm），背靠背两排中心距 1.3 m（背隙 0.1 m），堆垛机巷道两侧内排距中心 ±1.35 m（净巷宽 1.5 m）；',
      '巷道内排距组外相邻组外排之间留 0.3 m 隔离带（DWG 4h 纤维增强硅酸盐板防火隔墙/墙15 位置），南北三大防火分区之间为约 2.0 m 横向通道与 150 mm 防火墙；',
      '货架长 117.6 m（49×2.4 m 双工位 = 98 个托盘位）× 9 层（层距 2.25 m、总高 21.4 m）；每排单深、两排背靠背成组，总货位 48×98×9 = 42,336；',
      '堆垛机 UL01–UL12 由南向北布置于 12 个实测巷道中心：UL01–04 南组单立柱、UL05–08 中组双立柱（DWG RACK 双工位内嵌双工位堆垛机）、UL09–12 北组单立柱；',
      '1F 西端靠货架 48 段为 DWG Murata 双链单元：与货架共用 A$C13AE4415 1:1 刚体坐标变换，保留 ax0_mm 西端对齐、20 mm 间隙与真实排距，逐排对齐到所服务的货架排；',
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
      positionsDeep: RACK_POSITIONS_DEEP, rowsPerAisle: 4, aisleCount: aisles.length, rowCount: 48,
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
