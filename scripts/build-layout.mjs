#!/usr/bin/env node
/**
 * 由 DWG 真值生成三维场景布局（src/data/site-layout.json）。
 *
 * 数据来源：data-source/dwg_truth.json
 *   由 scripts/extract-dwg-truth.mjs 从《重庆恒安编号图纸.dwg》直接提取：
 *   LibreDWG 0.15 dwg2dxf → 块图展平 → 每层建筑平面（墙/柱）+ 设备详图（货架/堆垛机/
 *   输送线/AGV/托盘/AGV 路线/标注）实测坐标。
 *
 * 坐标口径（三层统一、1:1 刚体映射、不缩放）：
 *   每层设备详图先用该层 registration(dx,dy) 平移，使 12 组货架落到建筑平面的同一大厅内：
 *     dwg_x = 详图 x + reg.dx ,  dwg_y = 详图 y + reg.dy
 *   再映射到 three.js 世界坐标（米，+X 东、+Y 上、+Z 南）：
 *     scene_x = dwg_x / 1000 + OFF_X
 *     scene_z = OFF_Z - dwg_y / 1000
 *   楼层标高：1F = 0 m、2F = 6 m、3F = 12 m。
 *
 * 输出：src/data/site-layout.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data-source');
const OUT = path.join(ROOT, 'src', 'data', 'site-layout.json');
const AUDIT = path.join(ROOT, 'docs', 'cad-audit.json');

const round = (n, p = 3) => Math.round(n * 10 ** p) / 10 ** p;

const truth = JSON.parse(fs.readFileSync(path.join(SRC, 'dwg_truth.json'), 'utf8'));
const F = truth.floors;
// 旧完整场景只保留历史围栏/操作台空数组（已无可用恢复项）；机械臂改用 DWG ABB-Q1。
// 提升机不再从旧记录恢复：DWG 里 HT1/HT2 两台竖向提升机的 2F/3F 设备详图复用块 A$C0618425C。
// 1F 同位匿名块原被错归 fixture，现由 lift 模型代表；见 data-source/dwg_lifts.json（平面位置唯一来源；不是遥测点表）。
const restorePath = path.join(SRC, 'legacy_full_restore.json');
const legacyRestore = fs.existsSync(restorePath) ? JSON.parse(fs.readFileSync(restorePath, 'utf8')) : null;
// 2026-12-26: DWG 真值机械臂（ABB-Q1，3F YHQ0314-A1U 内 7 台）替换历史 8 台 PL31-PL38。
const dwgArmsPath = path.join(SRC, 'dwg_abb_arms.json');
const dwgArms = fs.existsSync(dwgArmsPath) ? JSON.parse(fs.readFileSync(dwgArmsPath, 'utf8')) : null;
const arms = dwgArms?.arms ?? legacyRestore?.arms ?? [];
const dwgLiftsPath = path.join(SRC, 'dwg_lifts.json');
const dwgLifts = fs.existsSync(dwgLiftsPath) ? JSON.parse(fs.readFileSync(dwgLiftsPath, 'utf8')) : null;
// 仅几何/溯源字段；不建台账、不接数据、不生成遥测状态。
const staticLifts = (dwgLifts?.lifts ?? []).map((l) => ({
  id: l.id, floor: l.floor, x: l.x, z: l.z, y: l.y, top: l.top, yaw: l.yaw,
  width: l.width, depth: l.depth, modelHeight: l.modelHeight,
  source: l.source, dwgBlock: l.dwgBlock, dwgSide: l.dwgSide, dwgHandles: l.dwgHandles, floorInstances: l.floorInstances,
}));
// 1F 设备详图在同柱位置用两个匿名块作占位（被上一版归入 fixture）；已由 HT1/HT2 的竖向模型替代，移除旧 fixture 残影。
const LIFT_FIXTURE_BLOCKS = new Set(dwgLifts?.evidence?.liftFixtureBlocks ?? ['A$C4a1e9515', 'A$C09786945']);
// 缠膜机全量清单（DWG 块图遍历：离线缠膜 ×3 + 3F设备 内 缠膜机（带护栏）_2 ×1），见 scripts/extract-dwg-wrappers.mjs。
// 之前只从立库设备详图里取 离线缠膜，漏掉了 3F 后道车间的第 4 台（F3-WRAP2）。
const dwgWrappers = JSON.parse(fs.readFileSync(path.join(SRC, 'dwg_wrappers.json'), 'utf8'));

/* ------------------------------------------------------------------ */
/* 0. 坐标映射                                                          */
/* ------------------------------------------------------------------ */

// 世界原点：让整厂（x -0.3..178.1 m、y -0.77..242.6 m）居中于场景原点附近
const OFF_X = -40.0;
const OFF_Z = 120.0;
const sx = (mm) => round(mm / 1000 + OFF_X, 3);
const sz = (mm) => round(OFF_Z - mm / 1000, 3);
const sw = (mm) => round(mm / 1000, 3);          // 长度
const yawOf = (deg) => round(((-deg * Math.PI) / 180) % (Math.PI * 2), 4); // DWG 逆时针 → three.js 绕 Y

const FLOOR_IDS = ['1F', '2F', '3F'];

// 每层的设备详图 → 建筑平面 平移量（见 dwg_truth.json: floors[*].registration）
const reg = (floor) => F[floor].registration ?? { dx: 0, dy: 0 };
const dx = (floor, mm) => mm + reg(floor).dx;
const dy = (floor, mm) => mm + reg(floor).dy;

/* ------------------------------------------------------------------ */
/* 1. 建筑：柱网 / 墙体 / 楼板轮廓                                       */
/* ------------------------------------------------------------------ */

const structure = {
  // 三层共用的外轮廓（由各层墙体栅格化求出的平面轮廓矩形，单位米）
  floors: {},
  // 结构柱（真实柱位，单位米）
  columns: {},
  // 东西方向的真实跨度（用于屋面/背墙）
  bbox: null,
};

let BX0 = Infinity, BX1 = -Infinity, BZ0 = Infinity, BZ1 = -Infinity;
for (const f of FLOOR_IDS) {
  const b = F[f].footprintBBox;
  BX0 = Math.min(BX0, sx(b[0])); BX1 = Math.max(BX1, sx(b[2]));
  BZ0 = Math.min(BZ0, sz(b[3])); BZ1 = Math.max(BZ1, sz(b[1]));
}
for (const f of FLOOR_IDS) {
  const t = F[f];
  structure.floors[f] = {
    elevation: t.elevation,
    bbox: [sx(t.footprintBBox[0]), sz(t.footprintBBox[3]), sx(t.footprintBBox[2]), sz(t.footprintBBox[1])],
    areaM2: t.footprintAreaM2,
    rects: t.footprintRects.map(([x0, y0, x1, y1]) => [sx(x0), sz(y1), sx(x1), sz(y0)]),
    columns: t.columns.map((c) => ({ x: sx(c.x), z: sz(c.y), w: sw(c.w), d: sw(c.h) })),
    walls: t.walls.map(([x1, y1, x2, y2]) => [sx(x1), sz(y1), sx(x2), sz(y2)]),
  };
  structure.columns[f] = structure.floors[f].columns.length;
}
structure.bbox = { x0: BX0, x1: BX1, z0: BZ0, z1: BZ1 };

/* ------------------------------------------------------------------ */
/* 1b. 立体库模式（asrs-only）：分区防火墙 + 详图外轮廓地坪               */
/* ------------------------------------------------------------------ */

// 立体库场景不建墙/柱/屋面桁架/楼板（用户 2026-12-25 确认）；只保留：
//   - 地面：DWG 1F 立库详图（块 A$C13AE4415，图名「1F 42864 托盘位」）的外轮廓
//     x -12.15..151.55、z 34.25..122.25（西翼出库/空托盘/缠膜区 + 货架大厅 + 东侧 3F 入库线走廊）；
//   - 防火墙：详图里两道沿 X 通长的防火分区墙（厚 150 mm），把 12 条巷道分成
//     A（UL01–UL04 南 4 巷）/ B（UL05–UL08 中 4 巷）/ C（UL09–UL12 北 4 巷）。
// 旧版从 1F 建筑平面（shell `1f`）取 x≈78.4 / z≈110.9 两道墙，会穿货架，已废弃。
const FIREWALL_TOP = 22.4;
const FIREWALL_T = 0.15;

// 详图局部坐标（dwg_asrs_racks.json 的 wallsLocalMm，mm）→ 场景坐标（m）：
//   scene_x = local_x/1000 - 76.8165 ; scene_z = 122.2618 - local_y/1000
const DETAIL_X0 = 76.8165;
const DETAIL_Z0 = 122.2618;
const lx = (mm) => round(mm / 1000 - DETAIL_X0, 3);
const lz = (mm) => round(DETAIL_Z0 - mm / 1000, 3);

const detailRacks = JSON.parse(fs.readFileSync(path.join(SRC, 'dwg_asrs_racks.json'), 'utf8'));
const detailWalls = detailRacks.wallsLocalMm ?? { horizontal: [], vertical: [] };

function mergeIntervals(items, tol = 0.06) {
  const arr = items.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of arr) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + tol) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// 详图里某条横向墙（局部 y 中心，双线 y±75）在场景 x 方向的分段
function detailHorizontalWall(yCenterMm, halfBandMm = 200) {
  const segs = detailWalls.horizontal
    .filter(([y, , , layer]) => Math.abs(y - yCenterMm) <= halfBandMm && /^WALL/.test(layer))
    .map(([, x0, x1]) => [lx(Math.min(x0, x1)), lx(Math.max(x0, x1))]);
  return mergeIntervals(segs, 0.3).map(([a, b]) => [round(a, 2), round(b, 2)]);
}

const fireWalls = [
  {
    id: 'FW-AB',
    axis: 'x',
    z: lz(29606.8), // 92.655：A 区（南 4 巷）| B 区（中 4 巷）
    segments: detailHorizontalWall(29606.8),
    height: FIREWALL_TOP,
    thickness: FIREWALL_T,
    note: 'DWG 1F 立库详图 A|B 分区防火墙（局部 y=29606.8，厚 150mm，纤维增强硅酸盐板，耐火极限≥4h）',
  },
  {
    id: 'FW-BC',
    axis: 'x',
    z: lz(58406.8), // 63.855：B 区（中 4 巷）| C 区（北 4 巷）
    segments: detailHorizontalWall(58406.8),
    height: FIREWALL_TOP,
    thickness: FIREWALL_T,
    note: 'DWG 1F 立库详图 B|C 分区防火墙（局部 y=58406.8，厚 150mm）',
  },
];

// 详图外轮廓（1F 立库平面）
const DETAIL_ENVELOPE = { x0: -12.15, z0: 34.25, x1: 151.55, z1: 122.25 };

/* ------------------------------------------------------------------ */
/* 2. 立体库：12 巷道 × 4 排货架、12 台堆垛机                            */
/* ------------------------------------------------------------------ */

// 货架规格（DWG 命名块实测，三层一致）
const RACK_LENGTH = 117.6;   // 49 × 2.4 m 双工位
const RACK_BAYS = 98;        // 沿长向 98 个 1.2 m 托盘位
const RACK_LEVELS = 9;       // 9 层，层距 2.25 m
const RACK_DEPTH = 1.2;      // 单排进深
const RACK_LEVEL_H = 2.25;
const RACK_BASE_Y = 0.8;
const RACK_BEAM_H = 0.14;
const RACK_HEIGHT = 21.4;    // 总高（DWG 立面）

// 三层货架位置一致（同一物理立库），取 1F 实测值为准
const base = F['1F'];
const rackRows = base.rackRows.map((r) => ({
  y: r.y, n: r.n, x0: r.x0, x1: r.x1,
}));
const rackAisles = base.rackAisles;

const aisles = rackAisles.map((a) => {
  const no = String(a.no).padStart(2, '0');
  const rows = a.rows.map((r, j) => ({
    id: `R-R${no}-${j + 1}`,
    side: j < 2 ? 'S' : 'N',
    inner: j === 1 || j === 2,
    positionsDeep: 1,
    x0: sx(dx('1F', r.x0)),
    x1: sx(dx('1F', r.x1)),
    z: sz(dy('1F', r.y)),
    bayCount: RACK_BAYS,
    levels: RACK_LEVELS,
    depth: RACK_DEPTH,
    baseY: RACK_BASE_Y,
    levelH: RACK_LEVEL_H,
    beamH: RACK_BEAM_H,
    height: RACK_HEIGHT,
    dwgScanBayCount: r.n,
  }));
  return {
    id: `A${no}`,
    no: a.no,
    craneId: `UL${no}`,
    centerZ: sz(dy('1F', a.aisleY)),
    x0: Math.min(...rows.map((r) => r.x0)),
    x1: Math.max(...rows.map((r) => r.x1)),
    rows,
  };
});

const cranes = aisles.map((a) => ({
  id: a.craneId,
  aisle: a.no,
  // UL05–UL08 为 DWG「RACK 双工位」内嵌的双工位（双立柱）堆垛机
  kind: ['UL05', 'UL06', 'UL07', 'UL08'].includes(a.craneId) ? 'dual' : 'single',
  z: round(a.centerZ, 3),
  x: a.x0,
  x0: round(a.x0 + 1.8, 3),
  x1: round(a.x1 - 1.8, 3),
  height: 22.2,
  mastHeight: 22.0,
}));

// 天轨 / 地轨：沿每条巷道，端部留在货架两端
const rails = aisles.map((a, i) => ({
  id: `RAIL-${String(i + 1).padStart(2, '0')}`,
  aisle: a.no,
  z: round(a.centerZ, 3),
  x0: round(a.x0 - 0.6, 3),
  x1: round(a.x1 + 0.6, 3),
  y: 0.04,
  gantryY: 22.15,
}));

/* ------------------------------------------------------------------ */
/* 3. 楼层设备（输送线 / AGV / 摆轮 / 提升机 / 缠膜 / 码垛）              */
/* ------------------------------------------------------------------ */

const conveyors = [];
const agvs = [];
const routeLines = [];
const wrappers = [];
const aux = [];
const seenConv = new Set();

const CONV_LAYER = /Murata_cv|TURN-TABLE/i;

for (const floor of FLOOR_IDS) {
  const t = F[floor];
  const elev = t.elevation;
  // 输送线：DWG 设备块内 04_Murata_cv / TURN-TABLE 子块（每块 = 一节真实输送单元）
  for (const [layer, units] of Object.entries(t.unitsByLayer)) {
    if (!CONV_LAYER.test(layer)) continue;
    for (const [i, u] of units.entries()) {
      const id = `CV${floor}-${String(i + 1).padStart(3, '0')}`;
      if (seenConv.has(id)) continue;
      seenConv.add(id);
      // DWG 中 bbox 为世界轴向包围盒；取长向作 length、短向作 width
      const longSide = Math.max(u.w, u.h);
      const shortSide = Math.min(u.w, u.h);
      const rotDeg = u.rot;
      // 单元局部长轴（DWG 中多数单元沿 X 长）→ 若旋转 90/270，则长轴沿 Y
      const alongX = Math.abs(Math.cos((rotDeg * Math.PI) / 180)) >= 0.5;
      conveyors.push({
        id,
        floor,
        x: sx(dx(floor, u.x)),
        z: sz(dy(floor, u.y)),
        y: elev,
        length: sw(longSide),
        width: sw(shortSide),
        yaw: yawOf(rotDeg),
        kind: 'chain',
        deckHeight: 0.72,
        zone: alongX ? 'EAST-WEST' : 'NORTH-SOUTH',
        template: 'murata',
        dwgBlock: u.block,
        dwgLayer: layer,
        dwgSizeMm: [Math.round(u.w), Math.round(u.h)],
      });
    }
  }
  // AGV 路线（DWG TUSK--AGV路线 折线）
  for (const g of t.agvRouteGeom ?? []) {
    if (g.seg) {
      routeLines.push({
        floor,
        y: elev,
        pts: [sx(dx(floor, g.seg[0][0])), sz(dy(floor, g.seg[0][1])), sx(dx(floor, g.seg[1][0])), sz(dy(floor, g.seg[1][1]))],
      });
    } else if (g.poly) {
      const pts = [];
      for (const p of g.poly) pts.push(sx(dx(floor, p[0])), sz(dy(floor, p[1])));
      if (pts.length >= 4) routeLines.push({ floor, y: elev, pts });
    }
  }
}

/* ------------------------------------------------------------------ */
/* 3b. 详图设备：西翼库前/库后区、2F/3F 端头配套、离线缠膜、AGV 停车位     */
/* ------------------------------------------------------------------ */

// 详图（块 A$C13AE4415 等）里的设备图元：x/y 为 bbox 中心、w/h 为世界轴向 bbox 尺寸（truth mm）。
// 只取「设备/占位」类块；图框、注释、区域规划线、托盘符号等一律不进场景。
function detailUnits(floor, re) {
  const out = [];
  for (const [layer, units] of Object.entries(F[floor].unitsByLayer)) {
    for (const u of units) if (re.test(u.block)) out.push({ ...u, layer });
  }
  return out;
}
const toScene = (floor, u) => ({
  x: sx(dx(floor, u.x)),
  z: sz(dy(floor, u.y)),
  w: sw(u.w),
  d: sw(u.h),
});
let auxSeq = 0;
const addAux = (floor, kind, u, patch = {}) => {
  const s = toScene(floor, u);
  // 详图块里混有库外图元（如 2F 在 x=-66 的牙叉落地机），只收详图范围内（含西侧空托盘垛附区）的图元
  if (s.x < -19 || s.x > 152.5 || s.z < 8 || s.z > 124) return;
  // 1F 两个同柱匿名块是 HT1/HT2 提升机在 1F 设备详图中的简化占位；不保留为普通 fixture 残影。
  if (floor === '1F' && LIFT_FIXTURE_BLOCKS.has(u.block)) return;
  aux.push({
    id: `AUX-${floor}-${String(++auxSeq).padStart(3, '0')}`,
    floor,
    kind,
    x: s.x,
    z: s.z,
    w: s.w,
    d: s.d,
    yaw: 0,
    block: u.block,
    layer: u.layer,
    ...patch,
  });
};

/* ---- 1F 西翼（x -12.15..17.15）：成品出库口 / 空托盘入库口 / 缠膜整形 / 空托盘垛 / 相机 ---- */
for (const u of detailUnits('1F', /^\*X7953$/)) addAux('1F', 'station', u); // 19 个出库/空托盘入库接驳口
for (const u of detailUnits('1F', /^\*X79(65|69|73|77|81|89|94)$/)) addAux('1F', 'chain', u); // 7 条 13.2m 链式线（12×1.2m 节）
for (const u of detailUnits('1F', /^\*X79(60|63|67|71|75|79|84|87|92)$/)) addAux('1F', 'palletLine', u); // 9 条 14.2m 双排托盘线
for (const u of detailUnits('1F', /^离线整形$/)) addAux('1F', 'shaper', u);
for (const u of detailUnits('1F', /^托盘顶升移栽$/)) addAux('1F', 'transfer', u);
for (const u of detailUnits('1F', /^托盘过渡滚筒机$/)) addAux('1F', 'roller', u);
for (const u of detailUnits('1F', /^Farseer相机$/)) addAux('1F', 'camera', u);
for (const u of detailUnits('1F', /^\*X7957$/)) addAux('1F', 'palletStack', u);
for (const u of detailUnits('1F', /^(\*X7997|\*X7983|0417-q2|A\$C4a1e9515|A\$C09786945)$/)) addAux('1F', 'fixture', u); // A$C4a1e9515/A$C09786945 由 addAux 内剔除（HT1/HT2 的旧底图占位）
for (const u of detailUnits('1F', /^(RNYM05-1220-B-1|0522-1-y1)$/)) addAux('1F', 'guard', u);
// 1F 充电桩 16 个改由 data-source/agv_spots.json 的 chargers 直接落位（见下方 AGV 段）

/* ---- 2F：西端占位块（*X7914–7917，9 个）+ 东端牙叉落地机 / 移栽 ---- */
for (const u of detailUnits('2F', /^\*X791[4-7]$/)) addAux('2F', 'placeholder', u);
for (const u of detailUnits('2F', /^牙叉落地机$/)) addAux('2F', 'forklift', u);
for (const u of detailUnits('2F', /^托盘顶升移栽$/)) addAux('2F', 'transfer', u);

/* ---- 3F：西端占位块（*X7886–7889）+ 东端占位块（*X7880–7885 / *X7892–7896）
        + 充电桩 6 + 牙叉落地机 / 移栽 ---- */
for (const u of detailUnits('3F', /^\*X788[6-9]$/)) addAux('3F', 'placeholder', u);
for (const u of detailUnits('3F', /^(\*X788[0-5]|\*X789[2-6])$/)) addAux('3F', 'placeholder', u);
// 3F 充电桩 6 个改由 data-source/agv_spots.json 的 chargers 直接落位（见下方 AGV 段）
for (const u of detailUnits('3F', /^牙叉落地机$/)) addAux('3F', 'forklift', u);
for (const u of detailUnits('3F', /^托盘顶升移栽$/)) addAux('3F', 'transfer', u);

/* ---- 缠膜机 4 台（1F 1 / 2F 1 / 3F 2）→ layout.wrappers（与 devices.yaml 缠膜设备联动） ----
 * 来源 data-source/dwg_wrappers.json（scripts/extract-dwg-wrappers.mjs，DWG 块图遍历）：
 *   F1/F2/F3-WRAP1 = 立库设备详图 A$C13AE4415 / A$C5D1E604B / A$C33A00683 内 离线缠膜 组合块（6.89×4.22 m）；
 *   F3-WRAP2       = 3F设备（后道车间）内 缠膜机（带护栏）_2（4.09×2.22 m，= 现场 AGV 地图 3F-辅助车间2号缠膜机）。
 * F3-WRAP2 位于（z=-35.6）立库统一展示底面之外：不参与 displayBase 包络外扩（否则底面会向北/南各外扩 ~47 m），
 * 改在 3F 标高给它单独铺一块局部底板（structure.pads）。 */
for (const w of dwgWrappers.wrappers) {
  const floor = w.floor;
  wrappers.push({
    id: w.id,
    floor,
    x: sx(dx(floor, w.x)),
    z: sz(dy(floor, w.y)),
    y: F[floor].elevation,
    yaw: 0,
    w: sw(w.w),
    d: sw(w.h),
  });
}
const offBaseWrapIds = new Set(dwgWrappers.wrappers.filter((w) => w.partOfAsrsDetail === false).map((w) => w.id));

/* ---- AGV 车位与充电桩（DWG 重解析：data-source/agv_spots.json）----
 * 数据来源：DWG《重庆恒安编号图纸.dwg》内层 AGV 符号的世界位姿（maiyulao-cad v12.2.0
 *   query --instances）：TUSK-E10D-静态（E10 系列，叉尖 -Y）+ TUSK-潜伏式（C10，长轴 X），
 *   按 0.6 m 容差合并重叠符号 → 102 个唯一车位（1F 48 / 2F 41 / 3F 13）；充电桩 52 符号 → 33 个唯一位置。
 * 车型与编号按《设备ID设备类型所属楼层对应表.xlsx》（data-source/agv-fleet-real.json，146 台 / 5 个区域）：
 *   1F 48 台 E10TC；2F 21 台 E10TC + 11 台 E10TH；3F 9 台 C10 + 4 台 E10TH（共 93 台；53 个编号因车位不足未摆放）。
 * yaw 口径（GLB 前向 +X）：E10 符号 yaw = rot - 90°；潜伏式符号 yaw = rot（见 docs/AGV_PLACEMENT_GUIDE.md §2.5）。 */
const agvData = JSON.parse(fs.readFileSync(path.join(SRC, 'agv_spots.json'), 'utf8'));
for (const s of agvData.spots) {
  if (!s.id) continue; // 空置车位（台账编号不足，留空不伪造）
  agvs.push({
    id: s.id,
    kind: s.kind, // 'e10tc' | 'e10th' | 'c10'
    floor: s.floor,
    x: s.x,
    z: s.z,
    y: F[s.floor].elevation,
    yaw: s.yaw,
    zone: s.zone, // '1F-W' | '2F-W' | '2F-ROW' | '2F-S' | '3F-E1' | '3F-E2' | '3F-S'
    spotId: s.spotId,
    dwgBlock: s.dwgBlock,
    hasCharger: !!s.charger,
  });
}
// 充电桩（33 个唯一位置：1F 16 / 2F 11 / 3F 6），直接取 DWG 符号中心，不再用包装块 bbox 推算
for (const c of agvData.chargers) {
  aux.push({
    id: `AUX-${c.floor}-${String(++auxSeq).padStart(3, '0')}`,
    floor: c.floor,
    kind: 'charger',
    x: round(c.x, 3),
    z: round(c.z, 3),
    w: 0.506,
    d: 0.515,
    yaw: 0,
    block: 'TUSK-E系列充电桩',
    layer: 'TUSK--设备',
  });
}

/* ------------------------------------------------------------------ */
/* 4. 地面标注（来自 DWG 文字）                                          */
/* ------------------------------------------------------------------ */

const floorLabels = [];
let li = 0;
for (const floor of FLOOR_IDS) {
  const t = F[floor];
  const seenText = new Set();
  for (const lab of t.labels ?? []) {
    const text = lab.t.replace(/[{}]/g, '').trim();
    if (!text) continue;
    // 同一位置重复标注只保留一次
    const key = `${text}@${Math.round(lab.x / 500)}`;
    if (seenText.has(key)) continue;
    seenText.add(key);
    floorLabels.push({
      id: `L-${floor}-${String(++li).padStart(2, '0')}`,
      text,
      floor,
      x: sx(dx(floor, lab.x)),
      z: sz(dy(floor, lab.y)),
      yaw: 0,
      tone: /出库|入库/.test(text) ? 'amber' : /拣货|拣选/.test(text) ? 'cyan' : 'paper',
      size: 1.6,
    });
  }
}

/* ------------------------------------------------------------------ */
/* 5. 小区（用于小地图 / 相机）                                          */
/* ------------------------------------------------------------------ */

const rackX0 = Math.min(...aisles.map((a) => a.x0));
const rackX1 = Math.max(...aisles.map((a) => a.x1));
const rackZ0 = Math.min(...aisles.map((a) => a.centerZ)) - 2;
const rackZ1 = Math.max(...aisles.map((a) => a.centerZ)) + 2;

/* ------------------------------------------------------------------ */
/* 5b. 统一 ASRS 展示底面（2026-12-26 晚，按用户确认口径）                */
/* ------------------------------------------------------------------ */

// 用户确认：楼板口径只覆盖 ASRS 作业区的“统一展示底面”，三层同尺寸、以货架为中心对称。
// 这是展示用底面（displayBase），不是 DWG 建筑楼板；不再把建筑轮廓/设备包络/历史机械臂混成“假楼板”。
const allRackRows = aisles.flatMap((a) => a.rows);
const rackMinX = Math.min(...allRackRows.map((r) => r.x0));
const rackMaxX = Math.max(...allRackRows.map((r) => r.x1));
const rackMinZ = Math.min(...allRackRows.map((r) => r.z - r.depth / 2));
const rackMaxZ = Math.max(...allRackRows.map((r) => r.z + r.depth / 2));
const rackCenterX = (rackMinX + rackMaxX) / 2;
const rackCenterZ = (rackMinZ + rackMaxZ) / 2;
let eqMinX = Infinity, eqMaxX = -Infinity, eqMinZ = Infinity, eqMaxZ = -Infinity;
const growEq = (x0, z0, x1, z1) => {
  eqMinX = Math.min(eqMinX, x0); eqMaxX = Math.max(eqMaxX, x1);
  eqMinZ = Math.min(eqMinZ, z0); eqMaxZ = Math.max(eqMaxZ, z1);
};
for (const c of conveyors) growEq(c.x - c.length / 2, c.z - c.width / 2, c.x + c.length / 2, c.z + c.width / 2);
for (const a of agvs) growEq(a.x - 0.9, a.z - 0.9, a.x + 0.9, a.z + 0.9);
for (const a of aux) growEq(a.x - a.w / 2, a.z - a.d / 2, a.x + a.w / 2, a.z + a.d / 2);
for (const w of wrappers) {
  if (offBaseWrapIds.has(w.id)) continue; // F3-WRAP2 在立库展示底面外：单独铺 3F 局部底板（structure.pads），不撑大底面
  growEq(w.x - (w.w ?? 3.5) / 2, w.z - (w.d ?? 3.2) / 2, w.x + (w.w ?? 3.5) / 2, w.z + (w.d ?? 3.2) / 2);
}
for (const a of arms) growEq(a.x - 3, a.z - 3, a.x + 3, a.z + 3);
// 展示底面覆盖：提升机实测外廓外留 0.2 m 视觉余量（仅用于底面覆盖，不改设备模型位置/尺寸）。
for (const l of staticLifts) growEq(l.x - l.width / 2, l.z - l.depth / 2, l.x + l.width / 2, l.z + l.depth / 2);
const halfBaseX = Math.max(rackCenterX - eqMinX, eqMaxX - rackCenterX);
const halfBaseZ = Math.max(rackCenterZ - eqMinZ, eqMaxZ - rackCenterZ);
const displayBase = [
  round(rackCenterX - halfBaseX, 2), round(rackCenterZ - halfBaseZ, 2),
  round(rackCenterX + halfBaseX, 2), round(rackCenterZ + halfBaseZ, 2),
];

const ground = {
  y: 0,
  source: 'ASRS 作业区统一展示底面（displayBase；非 DWG 建筑楼板）',
  rects: [displayBase],
  displayOnly: true,
};
const workDecks = ['2F', '3F'].map((f) => ({ floor: f, y: F[f].elevation, rects: [displayBase] }));
structure.workDecks = workDecks;
structure.displayBase = displayBase;
// 货架贯穿区（高 21.4m 贯穿三层）：2F/3F 展示底面在此区域开洞，避免板穿货架。
structure.rackHole = [round(rackMinX - 0.2, 2), round(rackMinZ - 0.2, 2), round(rackMaxX + 0.2, 2), round(rackMaxZ + 0.2, 2)];
// 立库展示底面之外的设备局部底板（目前只有 3F 后道车间 2 号缠膜机 F3-WRAP2）：
// 机器外廓 + 1.2 m 余量，在各自楼层标高单独铺一块板，不让统一展示底面为它外扩。
structure.pads = wrappers
  .filter((w) => offBaseWrapIds.has(w.id))
  .map((w) => {
    const m = 1.2;
    return {
      id: `${w.id}-pad`,
      floor: w.floor,
      y: w.y,
      deviceId: w.id,
      rect: [round(w.x - w.w / 2 - m, 2), round(w.z - w.d / 2 - m, 2), round(w.x + w.w / 2 + m, 2), round(w.z + w.d / 2 + m, 2)],
      source: '后道车间缠膜机局部底板（DWG 外廓 + 1.2 m 余量）；立库统一展示底面不因此外扩',
    };
  });
structure.supports = { columns: [], beams: [] };

// 恢复 DWG 真实柱位：取 structure.floors[*].columns（DWG 建筑平面 COLU/砼柱 实测坐标）。
// 只保留落在 ASRS 展示底面内、且不与货架排（含柱脚板余量）、堆垛机巷道扫掠范围、输送机重叠的柱；
// 其余（配准后落进货架/巷道的）不渲染。柱高 DWG 平面图未给出：仅用楼层标高作示意。
const rackHole = structure.rackHole;
const inRackHole = (x, z) => x >= rackHole[0] && x <= rackHole[2] && z >= rackHole[1] && z <= rackHole[3];
const dwgColumns = [];
for (const f of FLOOR_IDS) {
  const floorCols = structure.floors[f].columns;
  const seen = new Set();
  for (const c of floorCols) {
    const key = `${Math.round(c.x * 100)}:${Math.round(c.z * 100)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (c.x < displayBase[0] || c.x > displayBase[2] || c.z < displayBase[1] || c.z > displayBase[3]) continue;
    // 货架排 + 柱脚板余量（脚板外伸约 0.3m），并覆盖 1.3m 背靠背缝；同时避开堆垛机巷道扫掠（半深 0.69m + 柱半宽）
    const inRack = allRackRows.some((r) => {
      const pad = Math.max(c.w, c.d) / 2 + 0.35;
      return c.x >= r.x0 - pad && c.x <= r.x1 + pad && c.z >= r.z - r.depth / 2 - pad && c.z <= r.z + r.depth / 2 + pad;
    });
    if (inRack) continue;
    const inAisle = aisles.some((a) => c.z >= a.centerZ - 0.7 - c.d / 2 && c.z <= a.centerZ + 0.7 + c.d / 2 && c.x >= a.x0 - 0.4 && c.x <= a.x1 + 0.4);
    if (inAisle) continue;
    const hitConv = conveyors.some((k) => Math.abs(k.x - c.x) < k.length / 2 + c.w / 2 && Math.abs(k.z - c.z) < k.width / 2 + c.d / 2);
    if (hitConv) continue;
    // 2F/3F 展示底面在货架区开洞：柱必须落在开洞外仍有楼板的区域
    if (f !== '1F' && inRackHole(c.x, c.z)) continue;
    dwgColumns.push({ id: `COL-${f}-${dwgColumns.length + 1}`, floor: f, x: round(c.x, 2), z: round(c.z, 2), w: c.w, d: c.d });
  }
}
structure.dwgColumns = dwgColumns;

const zones = [
  { id: 'ASRS', label: '高架立体库', floor: 'all', x0: DETAIL_ENVELOPE.x0, x1: DETAIL_ENVELOPE.x1, z0: DETAIL_ENVELOPE.z0, z1: DETAIL_ENVELOPE.z1, tone: 'blue' },
  { id: 'ZONE-A', label: 'A 区 · 南 4 巷（UL01–UL04）', floor: 'all', x0: 17.15, x1: 151.35, z0: round(fireWalls[0].z, 2), z1: 122.25, tone: 'blue' },
  { id: 'ZONE-B', label: 'B 区 · 中 4 巷（UL05–UL08）', floor: 'all', x0: 17.15, x1: 151.35, z0: round(fireWalls[1].z, 2), z1: round(fireWalls[0].z, 2), tone: 'cyan' },
  { id: 'ZONE-C', label: 'C 区 · 北 4 巷（UL09–UL12）', floor: 'all', x0: 17.15, x1: 151.35, z0: DETAIL_ENVELOPE.z0, z1: round(fireWalls[1].z, 2), tone: 'amber' },
  { id: 'WEST', label: '西翼 · 出库 / 空托盘 / 缠膜区', floor: '1F', x0: DETAIL_ENVELOPE.x0, x1: 17.15, z0: DETAIL_ENVELOPE.z0, z1: DETAIL_ENVELOPE.z1, tone: 'amber' },
];
for (const f of FLOOR_IDS) {
  const b = structure.floors[f].bbox;
  zones.push({ id: `FLOOR-${f}`, label: `${f} 作业面`, floor: f, x0: b[0], x1: b[2], z0: b[1], z1: b[3], tone: 'cyan' });
}

/* ------------------------------------------------------------------ */
/* 6. 汇总                                                              */
/* ------------------------------------------------------------------ */

const rowCount = aisles.reduce((n, a) => n + a.rows.length, 0);
const positions = rowCount * RACK_BAYS * RACK_LEVELS;

const stats = {
  aisles: aisles.length,
  rackRows: rowCount,
  rowsPerAisle: 4,
  rackBays: rowCount * RACK_BAYS,
  rackDoubleBays: rowCount * (RACK_BAYS / 2),
  positions,
  cranes: cranes.length,
  singleMast: cranes.filter((c) => c.kind === 'single').length,
  dualMast: cranes.filter((c) => c.kind === 'dual').length,
  conveyors: conveyors.length,
  conveyorsByFloor: Object.fromEntries(FLOOR_IDS.map((f) => [f, conveyors.filter((c) => c.floor === f).length])),
  agvs: agvs.length,
  agvsByFloor: Object.fromEntries(FLOOR_IDS.map((f) => [f, agvs.filter((a) => a.floor === f).length])),
  wrappers: wrappers.length,
  arms: arms.length,
  lifts: staticLifts.length,
  fences: legacyRestore?.fences?.length ?? 0,
  controlCases: legacyRestore?.controlCases?.length ?? 0,
  aux: aux.length,
  auxByFloor: Object.fromEntries(FLOOR_IDS.map((f) => [f, aux.filter((a) => a.floor === f).length])),
  auxByKind: aux.reduce((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {}),
  routeSegments: routeLines.length,
  fireWalls: fireWalls.length,
  groundRects: ground.rects.length,
  columns: Object.fromEntries(FLOOR_IDS.map((f) => [f, structure.floors[f].columns.length])),
  footprintAreaM2: Object.fromEntries(FLOOR_IDS.map((f) => [f, structure.floors[f].areaM2])),
  bounds: { x: [BX0, BX1], z: [BZ0, BZ1] },
};

const out = {
  meta: {
    name: '重庆恒安纸业三期立体库',
    generatedAt: new Date().toISOString(),
    units: 'meters',
    coordinateSystem: 'three.js: +X east, +Y up, +Z south（1:1 刚体映射，不缩放）',
    sources: [
      'DWG 重庆恒安编号图纸.dwg（AutoCAD AC1032）',
      'scripts/extract-dwg-truth.mjs（LibreDWG dwg2dxf → 块图展平 → data-source/dwg_truth.json）',
      'data-source/dwg_abb_arms.json（DWG ABB-Q1 机械臂 7 台）+ data-source/dwg_lifts.json（DWG HT1/HT2 两台三层贯通提升机，2F/3F A$C0618425C 实例）+ data-source/dwg_wrappers.json（DWG 块图缠膜机 4 台：离线缠膜 ×3 + 3F设备 内 缠膜机（带护栏）_2 ×1）；电控数据未接入',
    ],
    mapping: {
      formula: 'scene_x = (dwg_x + reg.dx)/1000 + OFF_X ; scene_z = OFF_Z - (dwg_y + reg.dy)/1000',
      OFF_X,
      OFF_Z,
      registration: Object.fromEntries(FLOOR_IDS.map((f) => [f, F[f].registration])),
      floors: Object.fromEntries(FLOOR_IDS.map((f) => [f, { elevation: F[f].elevation, shell: F[f].shellBlock, equip: F[f].equipBlock }])),
    },
    notes: [
      '货架/巷道/堆垛机：DWG 设备详图内 2400×1200 货位矩形聚类所得 48 排货架、12 条巷道，位置未做任何缩放；',
      '输送线：DWG 设备块内 04_Murata_cv 子块逐节实测外廓（1F 48 / 2F 3 / 3F 63）；',
      '西翼库前/库后区（1F x -12.15..17.15）：19 个出库/空托盘接驳口、7 条 13.2m 链式线、9 条 14.2m 双排托盘线、离线整形 2、移栽 6、过渡滚筒 3、Farseer 相机 18、空托盘垛 54、护栏/立柱 20 等，全部取自 1F 详图块；',
      '2F/3F 端头：占位块 9+9+13（DWG 内为单矩形，场景做低模框架占位）、牙叉落地机 4、移栽 4；缠膜机 4 台（1F 1 / 2F 1 / 3F 2，data-source/dwg_wrappers.json）进 layout.wrappers：F1/F2/F3-WRAP1 为立库设备详图内 离线缠膜 组合块，F3-WRAP2 为 3F设备（后道车间）内 缠膜机（带护栏）_2，位于立库统一展示底面之外，仅在 3F 铺局部底板（structure.pads），不扩大展示底面；',
      'AGV：DWG 内层符号重解析（TUSK-E10D-静态 108 + TUSK-潜伏式 51 = 159 个符号）按 0.6 m 合并重叠符号 → 102 个唯一车位（1F 48 / 2F 41 / 3F 13），见 data-source/agv_spots.json；按 Excel 台账（146 台）落位 93 台：1F 48 E10TC、2F 21 E10TC + 11 E10TH、3F 9 C10 + 4 E10TH，另有 53 个编号因车位不足未摆放、9 个 2F 车位空置；充电桩 52 符号 → 33 个唯一位置（1F 16 / 2F 11 / 3F 6）；',
      'AGV yaw：E10 符号 yaw = rot − 90°（叉尖 −Y，GLB 前向 +X）；潜伏式符号 yaw = rot；详见 docs/AGV_PLACEMENT_GUIDE.md；',
      '立体库模式（structure.mode = asrs-only）：不建墙/柱/屋面桁架等建筑构件；',
      '机械臂 = DWG 3F YHQ0314-A1U 内 ABB-Q1 块 7 台（copy0，x 182.83–240.58, z 115.67，统一配准 dx=144668.9 dy=-11383.8）；提升机 = DWG HT1/HT2 两台（2F/3F设备详图同名复用 A$C0618425C；位于2#楼梯间旁，1F立库入口两侧；场景 x=5.28，z=116.712/39.641，沿三层贯通，1F平面旧匿名占位不再当 fixture）。没有电控遥测时，不生成运行/节拍假数据。',
      '地面 = DWG 1F 立库详图外轮廓（x -12.15..151.55、z 34.25..122.25，163.7 × 88.0 m）；',
      '防火墙 = DWG 1F 立库详图两道沿 X 通长的分区墙（z≈92.66 / z≈63.86，厚 150mm），分隔 A/B/C 三区；',
      '场景为立体库专用展示模型：货架 + 堆垛机 + 库端输送 + 库前/库后配套 + 2F/3F 端头配套。',
    ],
  },
  site: {
    bounds: { x0: BX0, x1: BX1, z0: BZ0, z1: BZ1 },
    levels: [0, 6, 12],
    roof: { west: 24.5, east: 19.0 },
    rack: {
      x0: rackX0, x1: rackX1, bayCount: RACK_BAYS, levels: RACK_LEVELS,
      depth: RACK_DEPTH, baseY: RACK_BASE_Y, levelH: RACK_LEVEL_H, beamH: RACK_BEAM_H,
      height: RACK_HEIGHT, positionsDeep: 1, rowsPerAisle: 4, aisleCount: aisles.length, rowCount,
    },
  },
  aisles,
  racks: aisles.flatMap((a) => a.rows.map((r) => ({ ...r, aisle: a.no, centreZ: a.centerZ, dwgBlock: base.equipBlock }))),
  cranes,
  rails,
  lifts: staticLifts.map((l) => ({ ...l })),
  conveyors,
  agvs,
  routeLines,
  arms: arms.map((a) => ({ ...a })),
  wrappers,
  aux,
  fences: legacyRestore?.fences?.map((f) => ({ ...f })) ?? [],
  controlCases: legacyRestore?.controlCases?.map((c) => ({ ...c })) ?? [],
  structure: {
    // 立体库模式：场景只保留 立体库(货架/堆垛机) + 库端输送 + 输送机 + 1F 地面 + DWG 两道贯通防火墙
    mode: 'asrs-only',
    floors: structure.floors,
    bbox: structure.bbox,
    ground,
    workDecks,
    displayBase,
    rackHole: structure.rackHole,
    pads: structure.pads,
    fireWalls,
    dwgColumns: structure.dwgColumns,
    // 兼容旧字段
    westHall: { x0: BX0, x1: BX1, z0: BZ0, z1: BZ1, ground: 0, roof: 24.5 },
    eastHall: { x0: BX1, x1: BX1, z0: BZ0, z1: BZ1, ground: 0, roof: 19.0 },
    slabs: FLOOR_IDS.map((f) => ({ level: f, y: F[f].elevation, ...{ x0: structure.floors[f].bbox[0], x1: structure.floors[f].bbox[2], z0: structure.floors[f].bbox[1], z1: structure.floors[f].bbox[3] } })),
    decks: FLOOR_IDS.filter((f) => f !== '1F').flatMap((f) => structure.floors[f].rects.map((r, i) => ({ id: `${f}-R${i + 1}`, floor: f, y: F[f].elevation, x0: r[0], x1: r[2], z0: r[1], z1: r[3] }))),
    supports: structure.supports,
    columnGrid: {
      x: [...new Set(structure.floors['1F'].columns.map((c) => round(c.x, 0)))].sort((a, b) => a - b),
      z: [...new Set(structure.floors['1F'].columns.map((c) => round(c.z, 0)))].sort((a, b) => a - b),
    },
  },
  floorLabels,
  zones,
  stats,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
fs.writeFileSync(AUDIT, JSON.stringify({
  generatedAt: out.meta.generatedAt,
  dwg: 'D:\\Work\\Program\\01_git_project\\tutorial\\AGV\\重庆恒安编号图纸.dwg',
  dwgVersion: 'AC1032 (AutoCAD 2018)',
  extractor: 'scripts/extract-dwg-truth.mjs (LibreDWG 0.15 → DXF → block graph)',
  perFloor: Object.fromEntries(FLOOR_IDS.map((f) => [f, {
    shellBlock: F[f].shellBlock, equipBlock: F[f].equipBlock,
    walls: F[f].walls.length, columns: F[f].columns.length,
    footprintM2: F[f].footprintAreaM2,
    rackRows: F[f].rackRows.length, rackAisles: F[f].rackAisles.length,
    rackBays: F[f].rackBayCount, cranes: F[f].cranes.length,
    unitsByLayer: Object.fromEntries(Object.entries(F[f].unitsByLayer).map(([k, v]) => [k, v.length])),
    registration: F[f].registration,
  }])),
  layoutStats: stats,
}, null, 2));

console.log('site-layout written:', path.relative(ROOT, OUT));
console.log(JSON.stringify(stats, null, 2));
