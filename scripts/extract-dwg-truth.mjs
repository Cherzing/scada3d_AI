// Build data-source/dwg_truth.json from the DWG.
//
// Pipeline (no AutoCAD / no ODA, pure local tooling):
//   1. LibreDWG 0.15  dwg2dxf  →  huge ASCII DXF (723 MB)
//   2. stream-index the DXF (sections / block definitions / entity layer)
//   3. parse BLOCKS into a block-graph (children + insert transforms + base points)
//   4. flatten the three floor shells and the three equipment detail blocks
//   5. group rack bays (2400×1200 mm) into 48 rack rows / 12 aisle groups
//
// Everything is emitted in DWG plan millimetres, normalised per floor by removing that
// floor's own Y offset (1F +0 / 2F +270000 / 3F +540000) so all three levels share one
// plan origin; the 3D scene stacks them at y = 0 / 6 / 12 m.
//
// Usage:  node scripts/extract-dwg-truth.mjs [--dxf <path>]   (requires the DXF index files)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'data-source', 'dwg_truth.json');

// Working directory holding the derived DXF artefacts (not shipped with the repo).
const WORK = process.env.DWG_WORK_DIR || 'D:/Work/Program/01_git_project/.tmp/cad';
const need = (f) => {
  const p = path.join(WORK, f);
  if (!fs.existsSync(p)) throw new Error(`missing DXF artefact: ${p}\n先运行 scripts/dwg-to-dxf.ps1 生成 DXF 与索引。`);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
};

const G = need('geom-all.json');       // block geometry with base points
const ents = need('entities.json');    // model-space entities

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const instM = (parent, px, py, sx, sy, rot, base) => {
  const c = Math.cos(rot), s = Math.sin(rot);
  return mul(mul(mul(mul(parent, [1, 0, 0, 1, px, py]), [c, s, -s, c, 0, 0]), [sx, 0, 0, sy, 0, 0]), [1, 0, 0, 1, -base[0], -base[1]]);
};
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const R = (v) => Math.round(v * 10) / 10;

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

const FLOORS = {
  '1F': { shell: '1f', equip: 'A$C13AE4415', elevation: 0, dy: 0 },
  '2F': { shell: '2F', equip: 'A$C5D1E604B', elevation: 6, dy: 270000 },
  '3F': { shell: '3F', equip: 'A$C33A00683', elevation: 12, dy: 540000 },
};

const out = {
  generatedAt: new Date().toISOString(),
  units: 'mm',
  source: 'DWG 重庆恒安编号图纸.dwg (AutoCAD AC1032) → LibreDWG 0.15 dwg2dxf → block-graph flatten',
  note: '坐标已按楼层去掉各层 Y 偏移（1F +0 / 2F +270000 / 3F +540000），三层共用同一平面原点。',
  floors: {},
};

for (const [floor, spec] of Object.entries(FLOORS)) {
  const shIns = ents.find((e) => e.type === 'INSERT' && e.block === spec.shell);
  const eqIns = ents.find((e) => e.type === 'INSERT' && e.block === spec.equip);
  if (!shIns || !eqIns) throw new Error(`${floor}: missing root insert (${spec.shell} / ${spec.equip})`);
  const shellM = instM([1, 0, 0, 1, shIns.x, shIns.y - spec.dy], 0, 0, 1, 1, 0, G[spec.shell].base);
  const equipM = instM([1, 0, 0, 1, eqIns.x, eqIns.y - spec.dy], 0, 0, 1, 1, 0, G[spec.equip].base);

  const walls = [], columns = [];
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  const accB = (x, y) => { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); };
  const walkShell = (name, M, depth) => {
    const d = G[name];
    if (!d || depth > 16) return;
    for (const e of d.e) {
      if ((e[1] === 'WALL' || e[1] === 'WALL-MOVE') && e[0] === 0) {
        const a = ap(M, e[2], e[3]), b = ap(M, e[4], e[5]);
        walls.push([R(a[0]), R(a[1]), R(b[0]), R(b[1])]); accB(a[0], a[1]); accB(b[0], b[1]);
      } else if ((e[1] === 'WALL' || e[1] === 'WALL-MOVE') && e[0] === 3) {
        const pts = [];
        for (let i = 3; i + 1 < e.length; i += 2) pts.push(ap(M, e[i], e[i + 1]));
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          walls.push([R(a[0]), R(a[1]), R(b[0]), R(b[1])]); accB(a[0], a[1]);
        }
      }
      if (e[0] === 3 && ['COLU', '砼柱', 'COLUMN'].includes(e[1])) {
        const xs = [], ys = [];
        for (let i = 3; i + 1 < e.length; i += 2) { const p = ap(M, e[i], e[i + 1]); xs.push(p[0]); ys.push(p[1]); }
        if (xs.length) columns.push({
          x: R((Math.min(...xs) + Math.max(...xs)) / 2), y: R((Math.min(...ys) + Math.max(...ys)) / 2),
          w: R(Math.max(...xs) - Math.min(...xs)), h: R(Math.max(...ys) - Math.min(...ys)),
        });
      }
    }
    for (const k of d.k) { const ch = G[k[0]]; walkShell(k[0], instM(M, k[2], k[3], k[4], k[5], k[6], ch ? ch.base : [0, 0]), depth + 1); }
  };
  walkShell(spec.shell, shellM, 0);

  const bays = [], cranes = [];
  const walkEq = (name, M, depth) => {
    const d = G[name];
    if (!d || depth > 16) return;
    for (const e of d.e) {
      if (e[0] !== 3) continue;
      const pts = [];
      for (let i = 3; i + 1 < e.length; i += 2) pts.push(ap(M, e[i], e[i + 1]));
      if (pts.length < 4) continue;
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
      if (Math.abs(bw - 2400) < 200 && Math.abs(bh - 1200) < 200) {
        bays.push([R(Math.min(...xs)), R(Math.min(...ys)), R(Math.max(...xs)), R(Math.max(...ys))]);
      }
    }
    for (const k of d.k) {
      const ch = G[k[0]];
      const cm = instM(M, k[2], k[3], k[4], k[5], k[6], ch ? ch.base : [0, 0]);
      if (k[0] === '双工位堆垛机') cranes.push({ x: R(cm[4]), y: R(cm[5]), rot: R((k[6] * 180) / Math.PI) });
      walkEq(k[0], cm, depth + 1);
    }
  };
  walkEq(spec.equip, equipM, 0);

  const unitsByLayer = {};
  const conveyors = [], agvs = [], routes = [], stacks = [];
  for (const k of G[spec.equip].k) {
    const ch = G[k[0]];
    const cm = instM(equipM, k[2], k[3], k[4], k[5], k[6], ch ? ch.base : [0, 0]);
    const lb = localBox(k[0]);
    if (!lb) continue;
    const corners = [[lb.x0, lb.y0], [lb.x1, lb.y0], [lb.x1, lb.y1], [lb.x0, lb.y1]]
      .map(([x, y]) => [cm[0] * x + cm[2] * y + cm[4], cm[1] * x + cm[3] * y + cm[5]]);
    const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
    const bbox = [R(Math.min(...xs)), R(Math.min(...ys)), R(Math.max(...xs)), R(Math.max(...ys))];
    const rec = {
      block: k[0], layer: k[1], rot: R((k[6] * 180) / Math.PI),
      x: R((bbox[0] + bbox[2]) / 2), y: R((bbox[1] + bbox[3]) / 2),
      w: R(bbox[2] - bbox[0]), h: R(bbox[3] - bbox[1]), bbox,
    };
    (unitsByLayer[k[1] || '(none)'] ||= []).push(rec);
    if (k[0] === 'xhs' || k[0] === 'RACK 双工位') stacks.push(rec);
    else if (/AGV路线/.test(k[1])) routes.push(rec);
    else if (/TUSK-潜伏|TUSK-E|充电桩/i.test(k[0])) agvs.push(rec);
    else if (rec.w > 300 && rec.h > 300 && rec.w < 9000 && rec.h < 4000) conveyors.push(rec);
  }

  // AGV route polylines + floor labels
  const routeGeom = [], labels = [];
  const walkExtra = (name, M, depth) => {
    const d = G[name];
    if (!d || depth > 16) return;
    for (const e of d.e) {
      if (e[1] === 'TUSK--AGV路线' || e[1] === 'TUSK--AGV路线计算') {
        if (e[0] === 0) {
          const a = ap(M, e[2], e[3]), c = ap(M, e[4], e[5]);
          routeGeom.push({ seg: [[R(a[0]), R(a[1])], [R(c[0]), R(c[1])]] });
        } else if (e[0] === 3) {
          const pts = [];
          for (let j = 3; j + 1 < e.length; j += 2) { const p = ap(M, e[j], e[j + 1]); pts.push([R(p[0]), R(p[1])]); }
          if (pts.length > 1) routeGeom.push({ poly: pts });
        }
      }
      if ((e[0] === 4 || e[0] === 5) && e[6]) {
        const t = String(e[6]).replace(/\\[A-Za-z][^;]*;/g, '').trim();
        if (t && /成品出库口|空托盘入库口|拣货区域|成品库|托盘位|缠膜|码垛|提升机|拣选|入库口|出库口|空托盘跺/.test(t)) {
          const p = ap(M, e[2], e[3]);
          labels.push({ t: t.slice(0, 24), x: R(p[0]), y: R(p[1]), h: e[4] });
        }
      }
    }
    for (const k of d.k) { const ch = G[k[0]]; walkExtra(k[0], instM(M, k[2], k[3], k[4], k[5], k[6], ch ? ch.base : [0, 0]), depth + 1); }
  };
  walkExtra(spec.equip, equipM, 0);

  out.floors[floor] = {
    elevation: spec.elevation, shellBlock: spec.shell, equipBlock: spec.equip,
    bbox: [R(bx0), R(by0), R(bx1), R(by1)],
    walls, columns,
    rackBayCount: bays.length,
    cranes, conveyors, agvs, agvRoutes: routes, strips: stacks,
    unitsByLayer, agvRouteGeom: routeGeom, labels,
  };

  // 48 rack rows from the 2400×1200 bay footprints. The bays of one physical row can be jittered
  // by ~50 mm in Y, so cluster with a 300 mm tolerance, then merge clusters closer than 600 mm
  // and keep only real rack rows (≈49 bays over 117.6 m). Other 2.4×1.2 m equipment footprints
  // (transfer tables) would otherwise create phantom rows.
  const rawGroups = new Map();
  for (const b of bays) {
    const key = Math.round(((b[1] + b[3]) / 2) / 300) * 300;
    if (!rawGroups.has(key)) rawGroups.set(key, []);
    rawGroups.get(key).push(b);
  }
  const merged = [...rawGroups.values()]
    .map((arr) => ({
      y: arr.reduce((s, b) => s + (b[1] + b[3]) / 2, 0) / arr.length,
      n: arr.length,
      bays: arr,
      x0: Math.min(...arr.map((b) => b[0])), x1: Math.max(...arr.map((b) => b[2])),
      y0: Math.min(...arr.map((b) => b[1])), y1: Math.max(...arr.map((b) => b[3])),
    }))
    .sort((a, b) => a.y - b.y);
  const rowAcc = [];
  for (const g of merged) {
    const last = rowAcc[rowAcc.length - 1];
    if (last && Math.abs(g.y - last.y) < 600) {
      last.y = (last.y * last.n + g.y * g.n) / (last.n + g.n);
      last.n += g.n;
      last.bays = (last.bays || []).concat(g.bays || []);
      last.x0 = Math.min(last.x0, g.x0); last.x1 = Math.max(last.x1, g.x1);
      last.y0 = Math.min(last.y0, g.y0); last.y1 = Math.max(last.y1, g.y1);
    } else rowAcc.push({ ...g, bays: g.bays || [] });
  }
  // Keep only the longest contiguous run of 2.4 m bays inside each row: a row can also contain a
  // 2400×1200 transfer-car footprint just west of the strip, which must not extend the rack.
  function longestRun(rowBays) {
    const xs = [...rowBays].sort((a, b) => a[0] - b[0]);
    let best = null, run = [];
    for (const b of xs) {
      if (run.length && b[0] - run[run.length - 1][0] > 2600) {
        if (!best || run.length > best.length) best = run;
        run = [];
      }
      run.push(b);
    }
    if (!best || run.length > best.length) best = run;
    return best;
  }
  const rows = rowAcc
    .map((r) => {
      const run = longestRun(r.bays || []);
      if (!run || run.length < 40) return null;
      return {
        y: R(run.reduce((s, b) => s + (b[1] + b[3]) / 2, 0) / run.length),
        n: run.length,
        x0: R(Math.min(...run.map((b) => b[0]))), x1: R(Math.max(...run.map((b) => b[2]))),
        y0: R(Math.min(...run.map((b) => b[1]))), y1: R(Math.max(...run.map((b) => b[3]))),
      };
    })
    .filter(Boolean);

  // 12 aisle groups of 4 rows, pitch 1.3 / 2.7 / 1.3 m
  const aisles2 = [];
  {
    let i = 0;
    while (i + 3 < rows.length) {
      const q = rows.slice(i, i + 4);
      const d1 = q[1].y - q[0].y, d2 = q[2].y - q[1].y, d3 = q[3].y - q[2].y;
      if (Math.abs(d1 - 1300) < 80 && Math.abs(d2 - 2700) < 80 && Math.abs(d3 - 1300) < 80) {
        aisles2.push({ no: aisles2.length + 1, aisleY: R((q[1].y + q[2].y) / 2), rows: q });
        i += 4;
      } else i++;
    }
  }

  out.floors[floor].rackRows = rows;
  out.floors[floor].rackAisles = aisles2;
  console.log(
    floor.padEnd(3),
    'walls', String(walls.length).padStart(5),
    'cols', String(columns.length).padStart(4),
    'rows', String(rows.length).padStart(3),
    'aisles', String(aisles2.length).padStart(2),
    'bays', String(bays.length).padStart(5),
    'cranes', String(cranes.length).padStart(2),
    'conv', String(conveyors.length).padStart(4),
    'agv', String(agvs.length).padStart(2),
    'bbox', out.floors[floor].bbox.join(','),
  );
}

/* ------------------------------------------------------------------ */
/* Post-process: building footprint + detail-to-plan registration       */
/* ------------------------------------------------------------------ */

// Interior footprint of each floor, derived from its wall segments:
// 1 m raster → dilate (closes door/window gaps) → flood-fill outside → erode → merge cells to rects.
const CELL = 1000, DILATE = 3;
function footprintRects(walls) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x1, y1, x2, y2] of walls) {
    minx = Math.min(minx, x1, x2); maxx = Math.max(maxx, x1, x2);
    miny = Math.min(miny, y1, y2); maxy = Math.max(maxy, y1, y2);
  }
  const pad = DILATE + 2;
  minx -= pad * CELL; miny -= pad * CELL; maxx += pad * CELL; maxy += pad * CELL;
  const nx = Math.ceil((maxx - minx) / CELL), ny = Math.ceil((maxy - miny) / CELL);
  const wall = new Uint8Array(nx * ny);
  for (const [x1, y1, x2, y2] of walls) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (CELL / 2)));
    for (let i = 0; i <= steps; i++) {
      const gx = Math.floor((x1 + ((x2 - x1) * i) / steps - minx) / CELL);
      const gy = Math.floor((y1 + ((y2 - y1) * i) / steps - miny) / CELL);
      if (gx >= 0 && gy >= 0 && gx < nx && gy < ny) wall[gy * nx + gx] = 1;
    }
  }
  let d = wall;
  for (let it = 0; it < DILATE; it++) {
    const nd = new Uint8Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      if (!d[y * nx + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (xx >= 0 && yy >= 0 && xx < nx && yy < ny) nd[yy * nx + xx] = 1;
      }
    }
    d = nd;
  }
  const seen = new Uint8Array(nx * ny);
  const st = [];
  for (let x = 0; x < nx; x++) st.push([x, 0], [x, ny - 1]);
  for (let y = 0; y < ny; y++) st.push([0, y], [nx - 1, y]);
  while (st.length) {
    const [x, y] = st.pop();
    if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
    const k = y * nx + x;
    if (seen[k] || d[k]) continue;
    seen[k] = 1;
    st.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  let m = new Uint8Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) m[i] = d[i] ? 0 : (seen[i] ? 0 : 1);
  for (let i = 0; i < nx * ny; i++) if (d[i] && !seen[i]) m[i] = 1;
  for (let it = 0; it < DILATE; it++) {
    const nm = new Uint8Array(nx * ny);
    for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
      if (!m[y * nx + x]) continue;
      let ok = true;
      for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) if (!m[(y + dy) * nx + x + dx]) { ok = false; break; }
      if (ok) nm[y * nx + x] = 1;
    }
    m = nm;
  }
  // greedy rectangle merge
  const used = new Uint8Array(nx * ny);
  const rects = [];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const k = y * nx + x;
    if (!m[k] || used[k]) continue;
    let w = 1;
    while (x + w < nx && m[y * nx + x + w] && !used[y * nx + x + w]) w++;
    let h = 1;
    grow: while (y + h < ny) {
      for (let i = 0; i < w; i++) {
        const kk = (y + h) * nx + x + i;
        if (!m[kk] || used[kk]) break grow;
      }
      h++;
    }
    for (let dy = 0; dy < h; dy++) for (let i = 0; i < w; i++) used[(y + dy) * nx + x + i] = 1;
    if (w * h >= 40) rects.push([minx + x * CELL, miny + y * CELL, minx + (x + w) * CELL, miny + (y + h) * CELL]);
  }
  rects.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]));
  return rects;
}

// Detail-sheet → building-plan registration. The equipment detail block is drawn beside the
// plan on the sheet, so it needs a translation. Anchor: the ASRS rack strips, which must sit in
// the same hall on every floor. Target: rack west edge x = 61667 mm, UL01 aisle centre y = 2615 mm.
const TARGET_RACK_X0 = 61667;
const TARGET_UL01_Y = 2615;

for (const [floor, f] of Object.entries(out.floors)) {
  const rects = footprintRects(f.walls);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
  for (const q of rects) {
    x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[2]); y1 = Math.max(y1, q[3]);
    area += (q[2] - q[0]) * (q[3] - q[1]);
  }
  f.footprintRects = rects.map((q) => q.map((v) => Math.round(v)));
  f.footprintAreaM2 = Math.round(area / 1e6);
  f.footprintBBox = [x0, y0, x1, y1].map((v) => Math.round(v));
  if (f.rackRows?.length && f.rackAisles?.length) {
    const rackX0 = Math.min(...f.rackRows.map((r) => r.x0));
    const ul01 = f.rackAisles[0].aisleY;
    f.registration = { dx: R(TARGET_RACK_X0 - rackX0), dy: R(TARGET_UL01_Y - ul01) };
  }
  console.log(floor, 'footprint', f.footprintAreaM2, 'm2, rects', rects.length,
    'bbox', f.footprintBBox.join(','), 'reg', JSON.stringify(f.registration));
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('\nwrote', path.relative(ROOT, OUT), (fs.statSync(OUT).size / 1048576).toFixed(2) + ' MB');

