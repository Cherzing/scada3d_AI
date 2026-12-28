// Build data-source/dwg_wrappers.json — every 缠膜机 (stretch wrapper) drawn in the DWG.
//
// Same local pipeline as scripts/extract-dwg-truth.mjs (no AutoCAD / no ODA):
//   LibreDWG 0.15 dwg2dxf → .tmp/cad/geom-all.json (block graph) + entities.json (model-space INSERTs).
//
// DWG 里与缠膜机有关的块名有 4 个：
//   离线缠膜            组合块：缠膜机 + 滚筒线 *U4253 + 2 个载货托盘 0608p2，外廓 6.89×4.22 m；
//                        只出现在立库设备详图块 A$C13AE4415 / A$C5D1E604B / A$C33A00683 内，每层 1 个；
//   缠膜机              离线缠膜 的子块（2.74×4.22 m）；图框 YHQ0314-A1U 内另有 5×2 个（不在立库范围，见 excluded）；
//   缠膜机（带护栏）     独立机型（2.22×4.09 m）：2F设备 / 3F设备 里各 1 个，与同层 离线缠膜 是同一台的另一种画法；
//   缠膜机（带护栏）_2   3F设备 里的第 2 台（旋转 90°，4.09×2.22 m）——即 Lorhar 现场地图的“3F-辅助车间2号缠膜机”；
//
// 计数规则：
//   - 每个 离线缠膜 实例 = 1 台（外廓取组合块 bbox）；
//   - 缠膜机（带护栏）* 若与同层某个 离线缠膜 中心相距 < 3 m → 同一台的重复画法，记入 alsoDrawnAs，不重复计数；
//   - 其余 缠膜机（带护栏）* 实例各自 = 1 台（3F 后道车间 2 号）；
//   - 裸 缠膜机 块实例不单独计数：离线缠膜 内的属子部件；YHQ0314-A1U 图框内的按统一配准落在 3F 厂房外 → excluded。
//
// 输出坐标口径与 dwg_truth.json 一致：先扣掉楼层 Y 偏移（1F +0 / 2F +270000 / 3F +540000），
// x/y = 世界轴向 bbox 中心、w/h = 世界轴向 bbox 尺寸（mm）；build-layout.mjs 再套 registration
// （dx +144668.9 / dy -11383.8）与场景映射。plan = 配准后的立库平面坐标（mm），inFootprint 对
// dwg_truth.json 的 footprintBBox 判定。
//
// Usage: node scripts/extract-dwg-wrappers.mjs   (工作目录取环境变量 DWG_WORK_DIR，默认 D:/Work/Program/01_git_project/.tmp/cad)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'data-source', 'dwg_wrappers.json');
const WORK = process.env.DWG_WORK_DIR || 'D:/Work/Program/01_git_project/.tmp/cad';
const need = (f) => {
  const p = path.join(WORK, f);
  if (!fs.existsSync(p)) throw new Error(`missing DXF artefact: ${p}\n先运行 scripts/dwg-to-dxf.ps1 / 块图提取生成 geom-all.json 与 entities.json。`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
};

const G = need('geom-all.json');
const ents = need('entities.json');
const truth = JSON.parse(fs.readFileSync(path.join(ROOT, 'data-source', 'dwg_truth.json'), 'utf8'));

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const instM = (parent, px, py, sx, sy, rot, base) => {
  const c = Math.cos(rot), s = Math.sin(rot);
  return mul(mul(mul(mul(parent, [1, 0, 0, 1, px, py]), [c, s, -s, c, 0, 0]), [sx, 0, 0, sy, 0, 0]), [1, 0, 0, 1, -base[0], -base[1]]);
};
const R = (v) => Math.round(v * 10) / 10;

// Block-local bbox (same flattening as extract-dwg-truth.mjs).
const cache = new Map();
function localBox(name, depth = 0) {
  if (cache.has(name)) return cache.get(name);
  const b = G[name];
  if (!b || depth > 18) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  const add = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  const scan = (nm, m, d) => {
    const q = G[nm];
    if (!q || d > 18) return;
    for (const e of q.e) {
      const k = e[0];
      if (k === 3) for (let i = 3; i + 1 < e.length; i += 2) { add(m[0] * e[i] + m[2] * e[i + 1] + m[4], m[1] * e[i] + m[3] * e[i + 1] + m[5]); n++; }
      else if (k === 0) {
        add(m[0] * e[2] + m[2] * e[3] + m[4], m[1] * e[2] + m[3] * e[3] + m[5]);
        add(m[0] * e[4] + m[2] * e[5] + m[4], m[1] * e[4] + m[3] * e[5] + m[5]); n++;
      } else if (k === 2) {
        const r = e[4];
        add(m[0] * (e[2] - r) + m[2] * (e[3] - r) + m[4], m[1] * (e[2] - r) + m[3] * (e[3] - r) + m[5]);
        add(m[0] * (e[2] + r) + m[2] * (e[3] + r) + m[4], m[1] * (e[2] + r) + m[3] * (e[3] + r) + m[5]); n++;
      } else if (k === 4 || k === 5 || k === 6) { add(m[0] * e[2] + m[2] * e[3] + m[4], m[1] * e[2] + m[3] * e[3] + m[5]); n++; }
    }
    for (const k of q.k) {
      const ch = G[k[0]];
      if (!ch) continue;
      scan(k[0], instM(m, k[2], k[3], k[4], k[5], k[6], ch.base || [0, 0]), d + 1);
    }
  };
  scan(name, [1, 0, 0, 1, 0, 0], 0);
  const r = isFinite(x0) ? { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, n } : null;
  cache.set(name, r);
  return r;
}

function worldBox(blockName, M) {
  const lb = localBox(blockName);
  if (!lb) return null;
  const corners = [[lb.x0, lb.y0], [lb.x1, lb.y0], [lb.x1, lb.y1], [lb.x0, lb.y1]]
    .map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x0, y0, x1, y1, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

// Floor roots. dy = floor Y offset in the DWG model space (same convention as extract-dwg-truth.mjs).
const ROOTS = [
  { block: 'A$C13AE4415', floor: '1F', dy: 0, role: 'asrs-detail' },
  { block: 'A$C5D1E604B', floor: '2F', dy: 270000, role: 'asrs-detail' },
  { block: 'A$C33A00683', floor: '3F', dy: 540000, role: 'asrs-detail' },
  { block: '2F设备', floor: '2F', dy: 270000, role: 'workshop' },
  { block: '3F设备', floor: '3F', dy: 540000, role: 'workshop' },
  { block: 'YHQ0314-A1U', floor: '3F', dy: 540000, role: 'other-sheet' },
];

const WRAPPER_RE = /^离线缠膜$|^缠膜机（带护栏）/;
const found = [];   // candidate wrapper instances (composite or guarded machine)
const sheets = [];  // bare 缠膜机 inside non-ASRS sheets (YHQ0314-A1U)

for (const root of ROOTS) {
  const g = G[root.block];
  if (!g) { console.warn('missing root block', root.block); continue; }
  for (const ins of ents.filter((e) => e.type === 'INSERT' && e.block === root.block)) {
    // Same root transform as extract-dwg-truth.mjs: model-space INSERT translation, floor Y removed.
    const rootM = instM([1, 0, 0, 1, ins.x, ins.y - root.dy], 0, 0, 1, 1, 0, g.base || [0, 0]);
    const walk = (name, M, depth) => {
      if (depth > 16) return;
      for (const k of G[name].k) {
        const ch = G[k[0]];
        if (!ch) continue;
        const cm = instM(M, k[2], k[3], k[4], k[5], k[6], ch.base || [0, 0]);
        if (WRAPPER_RE.test(k[0]) || k[0] === '缠膜机') {
          const box = worldBox(k[0], cm);
          if (!box) continue;
          const rotDeg = R((Math.atan2(cm[1], cm[0]) * 180) / Math.PI);
          if (root.role === 'other-sheet') {
            sheets.push({ floor: root.floor, root: root.block, insAt: [R(ins.x), R(ins.y)], block: k[0], layer: k[1], rot: rotDeg, ...box });
          } else {
            found.push({ root: root.block, role: root.role, floor: root.floor, block: k[0], layer: k[1], rot: rotDeg, ...box });
          }
          // 离线缠膜 / 缠膜机* 的子块只是子部件（缠膜机、dgfd、*U4253、0608p2…），不再向下找
          continue;
        }
        walk(k[0], cm, depth + 1);
      }
    };
    walk(root.block, rootM, 0);
  }
}

// ---- merge: 离线缠膜 = 1 台；缠膜机（带护栏）* 与同层 离线缠膜 相距 < 3 m → 同一台的另一画法 ----
const DEDUPE_MM = 3000;
const FLOOR_ORDER = ['1F', '2F', '3F'];
const composites = found.filter((f) => f.block === '离线缠膜');
const machines = found.filter((f) => f.block !== '离线缠膜');
const wrappers = [];
const seqByFloor = {};
const nextId = (floor) => `F${floor[0]}-WRAP${(seqByFloor[floor] = (seqByFloor[floor] || 0) + 1)}`;

const reg = truth.floors['1F'].registration;
const emit = (floor, rec) => {
  const fp = truth.floors[floor].footprintBBox;
  const px = rec.x + reg.dx, py = rec.y + reg.dy;
  return {
    id: nextId(floor),
    floor,
    dwgBlock: rec.block,
    dwgRoot: rec.root,
    dwgLayer: rec.layer,
    dwgRotDeg: rec.rot,
    x: R(rec.x), y: R(rec.y), w: R(rec.w), h: R(rec.h),
    bbox: [R(rec.x0), R(rec.y0), R(rec.x1), R(rec.y1)],
    plan: [R(px), R(py)],
    inFootprint: px >= fp[0] && px <= fp[2] && py >= fp[1] && py <= fp[3],
    partOfAsrsDetail: rec.role === 'asrs-detail',
  };
};

for (const floor of FLOOR_ORDER) {
  // 离线缠膜（组合块）先编号，保证现有 F1/F2/F3-WRAP1 不变
  for (const c of composites.filter((x) => x.floor === floor)) {
    const twins = machines.filter((m) => m.floor === floor && Math.hypot(m.x - c.x, m.y - c.y) < DEDUPE_MM);
    const e = emit(floor, c);
    if (twins.length) e.alsoDrawnAs = twins.map((t) => ({ dwgBlock: t.block, dwgRoot: t.root, dwgLayer: t.layer, x: R(t.x), y: R(t.y) }));
    wrappers.push(e);
  }
  for (const m of machines.filter((x) => x.floor === floor)) {
    if (composites.some((c) => c.floor === floor && Math.hypot(m.x - c.x, m.y - c.y) < DEDUPE_MM)) continue; // already noted in alsoDrawnAs
    wrappers.push(emit(floor, m));
  }
}

// excluded：YHQ0314-A1U 图框（2 份拷贝）里的裸 缠膜机 —— 按统一配准算出的 scene x，按拷贝分别列范围。
const sheetSceneX = sheets.map((s) => (s.x + reg.dx) / 1000 - 40);
const xMin = sheetSceneX.length ? Math.min(...sheetSceneX) : NaN;
const xMax = sheetSceneX.length ? Math.max(...sheetSceneX) : NaN;
const xByCopy = new Map();
for (const s of sheets) {
  const k = s.insAt[0];
  if (!xByCopy.has(k)) xByCopy.set(k, []);
  xByCopy.get(k).push((s.x + reg.dx) / 1000 - 40);
}
const copyRanges = [...xByCopy.values()].map((v) => `${Math.min(...v).toFixed(1)}–${Math.max(...v).toFixed(1)}`).join('、');

const out = {
  version: 1,
  source: 'DWG 重庆恒安编号图纸.dwg → LibreDWG 0.15 dwg2dxf → .tmp/cad/geom-all.json 块图 + entities.json 模型空间 INSERT 遍历',
  generatedAt: new Date().toISOString(),
  method: 'scripts/extract-dwg-wrappers.mjs',
  note: '缠膜机全量清单（DWG 块图）：离线缠膜 组合块 ×3（1F/2F/3F 立库设备详图各 1，场景建模 F1/F2/F3-WRAP1）+ 3F设备 内 缠膜机（带护栏）_2 ×1（= 现场 AGV 地图 3F-辅助车间2号缠膜机，在立库统一展示底面之外，partOfAsrsDetail=false；2026-12-28 按用户要求不进 3D 场景——无底面依托会浮空——仅保留记录，build-layout 跳过它）。坐标口径同 dwg_truth.json：已扣楼层 Y 偏移，未加 registration；plan = +registration 后的立库平面 mm。',
  registration: reg,
  counts: Object.fromEntries(FLOOR_ORDER.map((f) => [f, wrappers.filter((w) => w.floor === f).length])),
  wrappers,
  excluded: [
    {
      reason: `图框 YHQ0314-A1U（${xByCopy.size} 份拷贝，每份 5 个裸 缠膜机 块）不是立库设备详图；按统一配准后落在 scene x ${xMin.toFixed(1)}–${xMax.toFixed(1)} m（各拷贝 ${copyRanges}），超出 3F 建筑外轮廓（x ≤ 135.7 m），按立库展示范围排除。同块里的 7 台 ABB-Q1 机械臂已按原口径建在场景内（同样在厂房界外），是否实物产线待现场确认。`,
      instances: sheets.map((s) => ({ dwgBlock: s.block, floor: s.floor, root: s.root, x: R(s.x), y: R(s.y), w: R(s.w), h: R(s.h), dwgRotDeg: s.rot })),
    },
  ],
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', OUT);
for (const w of wrappers) {
  console.log(
    w.id.padEnd(9), w.floor, w.dwgBlock.padEnd(12), 'root', w.dwgRoot.padEnd(12),
    'truth', w.x, w.y, `${(w.w / 1000).toFixed(2)}x${(w.h / 1000).toFixed(2)}m`,
    'plan', w.plan.join(','), 'inFootprint', w.inFootprint, 'asrsDetail', w.partOfAsrsDetail,
    w.alsoDrawnAs ? `alsoDrawnAs:${w.alsoDrawnAs.map((a) => a.dwgBlock + '@' + a.dwgRoot).join('|')}` : '',
  );
}
console.log('excluded bare 缠膜机 in sheets:', sheets.length);
