import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { FloorId } from '@shared/protocol';
import type { SiteLayout } from './types';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 12);

export interface BoxSpec {
  p: [number, number, number];
  s: [number, number, number];
  ry?: number;
  rx?: number;
  rz?: number;
}

export function addBox(
  parent: THREE.Object3D,
  material: THREE.Material,
  size: [number, number, number],
  pos: [number, number, number],
  opts: { cast?: boolean; receive?: boolean; name?: string; ry?: number } = {},
): THREE.Mesh {
  const m = new THREE.Mesh(unitBox, material);
  m.scale.set(size[0], size[1], size[2]);
  m.position.set(pos[0], pos[1], pos[2]);
  if (opts.ry) m.rotation.y = opts.ry;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (opts.name) m.name = opts.name;
  parent.add(m);
  return m;
}

export function addCylinder(
  parent: THREE.Object3D,
  material: THREE.Material,
  radius: number,
  height: number,
  pos: [number, number, number],
  axis: 'x' | 'y' | 'z' = 'y',
  opts: { cast?: boolean; receive?: boolean; radial?: number } = {},
): THREE.Mesh {
  const geo = opts.radial ? new THREE.CylinderGeometry(radius, radius, height, opts.radial) : unitCylinder;
  const m = new THREE.Mesh(geo, material);
  if (!opts.radial) m.scale.set(radius, height, radius);
  m.position.set(pos[0], pos[1], pos[2]);
  if (axis === 'x') m.rotation.z = Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  parent.add(m);
  return m;
}

export function addInstancedBoxes(
  parent: THREE.Object3D,
  material: THREE.Material,
  specs: BoxSpec[],
  opts: { cast?: boolean; receive?: boolean; name?: string } = {},
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(unitBox, material, specs.length);
  mesh.name = opts.name ?? '';
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  const dummy = new THREE.Object3D();
  specs.forEach((s, i) => {
    dummy.position.set(s.p[0], s.p[1], s.p[2]);
    dummy.scale.set(s.s[0], s.s[1], s.s[2]);
    dummy.rotation.set(s.rx ?? 0, s.ry ?? 0, s.rz ?? 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
  return mesh;
}

/** 线性渐变天空/窗景纹理 */
function makeWindowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#243a5e');
  grad.addColorStop(0.42, '#5c7ea3');
  grad.addColorStop(0.7, '#d9b490');
  grad.addColorStop(0.9, '#f4c78e');
  grad.addColorStop(1, '#d29b6a');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 256);
  // 云层横纹
  g.globalAlpha = 0.14;
  for (let i = 0; i < 14; i++) {
    g.fillStyle = i % 2 ? '#ffffff' : '#18243a';
    g.fillRect(0, 40 + i * 9, 64, 2 + (i % 3));
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function floorLine(
  parent: THREE.Object3D,
  mat: THREE.Material,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  width: number,
  y: number,
  name = '',
): THREE.Mesh {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  const m = new THREE.Mesh(unitBox, mat);
  m.scale.set(len, 0.012, width);
  m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
  m.rotation.y = -Math.atan2(dz, dx);
  m.receiveShadow = false;
  m.castShadow = false;
  m.name = name;
  m.renderOrder = 2;
  parent.add(m);
  return m;
}

function dashedLine(
  parent: THREE.Object3D,
  mat: THREE.Material,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  width: number,
  y: number,
  dash = 1.3,
  gap = 1.1,
) {
  const total = Math.hypot(x1 - x0, z1 - z0);
  const ux = (x1 - x0) / total;
  const uz = (z1 - z0) / total;
  let t = 0;
  while (t < total) {
    const t2 = Math.min(total, t + dash);
    floorLine(parent, mat, x0 + ux * t, z0 + uz * t, x0 + ux * t2, z0 + uz * t2, width, y);
    t += dash + gap;
  }
}

function outlineRect(
  parent: THREE.Object3D,
  mat: THREE.Material,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  width: number,
  y: number,
) {
  floorLine(parent, mat, x0, z0, x1, z0, width, y);
  floorLine(parent, mat, x1, z0, x1, z1, width, y);
  floorLine(parent, mat, x1, z1, x0, z1, width, y);
  floorLine(parent, mat, x0, z1, x0, z0, width, y);
}

export interface HallBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  lightsGroup: THREE.Group;
  windowGlow: THREE.Mesh[];
  update: (t: number, dt: number) => void;
}

export function buildHall(layout: SiteLayout, mats: SceneMaterials, tex: { wallPanel: THREE.Texture }): HallBuild {
  const group = new THREE.Group();
  group.name = 'hall';
  const westHall = layout.structure.westHall;
  const eastHall = layout.structure.eastHall;
  const WEST_W = westHall.x1 - westHall.x0;
  const WEST_CX = (westHall.x0 + westHall.x1) / 2;
  const WEST_ROOF = westHall.roof;
  const EAST_W = eastHall.x1 - eastHall.x0;
  const EAST_CX = (eastHall.x0 + eastHall.x1) / 2;
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const id of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[id].name = `floor-${id}`;
    group.add(floorGroups[id]);
  }
  const lightsGroup = new THREE.Group();
  lightsGroup.name = 'lights-fixtures';
  group.add(lightsGroup);
  const windowGlow: THREE.Mesh[] = [];

  /* ---------------- 地台 / 地坪 ---------------- */
  addBox(group, mats.structureDark, [268, 0.9, 194], [90, -0.48, -10], { cast: false, receive: false });
  // 前沿细金属压条
  addBox(group, mats.steelDark, [262, 0.06, 0.35], [90, -0.045, 82.0], { cast: false });
  addBox(group, mats.safetyYellow, [262, 0.025, 0.045], [90, 0.0, 82.2], { cast: false, receive: false });

  const floorGeo = new THREE.PlaneGeometry(256, 176);
  const floor = new THREE.Mesh(floorGeo, mats.floor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(90, 0.004, -10);
  floor.receiveShadow = true;
  floor.name = 'concrete-floor';
  group.add(floor);

  // 伸缩缝（按 6m 网格）
  const joints: BoxSpec[] = [];
  for (let x = -36; x <= 216; x += 6) joints.push({ p: [x, 0.013, -10], s: [0.025, 0.004, 172] });
  for (let z = -96; z <= 78; z += 6) joints.push({ p: [90, 0.013, z], s: [252, 0.004, 0.025] });
  addInstancedBoxes(group, mats.lineGrey, joints, { cast: false, receive: false, name: 'floor-joints' });

  /* ---------------- 背墙 & 窗 ---------------- */
  // 西侧高架库背墙
  const westWallMat = mats.wall.clone();
  westWallMat.map = tex.wallPanel.clone();
  westWallMat.map.wrapS = westWallMat.map.wrapT = THREE.RepeatWrapping;
  westWallMat.map.repeat.set(18, 4.6);
  westWallMat.map.needsUpdate = true;
  addBox(group, westWallMat, [WEST_W, WEST_ROOF, 0.5], [WEST_CX, WEST_ROOF / 2, -96.6], { cast: false });
  // 东侧后道车间背墙
  const eastWallMat = mats.wall.clone();
  eastWallMat.map = tex.wallPanel.clone();
  eastWallMat.map.wrapS = eastWallMat.map.wrapT = THREE.RepeatWrapping;
  eastWallMat.map.repeat.set(24, 3.7);
  eastWallMat.map.needsUpdate = true;
  addBox(group, eastWallMat, [EAST_W, 19.0, 0.5], [EAST_CX, 9.5, -98.2], { cast: false });
  // 墙脚勒脚
  addBox(group, mats.structureDark, [256, 1.3, 0.35], [90, 0.65, -96.15], { cast: false });
  // 压顶线
  addBox(group, mats.structure, [WEST_W, 0.35, 0.75], [WEST_CX, WEST_ROOF + 0.05, -96.6], { cast: false });
  addBox(group, mats.structure, [EAST_W, 0.3, 0.75], [EAST_CX, 19.05, -98.2], { cast: false });

  // 西侧半剖外墙（高 12.6m）：为 2F 拣选与 1F 接驳视角提供围合，同时不遮挡总览俯瞰
  const westFacadeMat = mats.wall.clone();
  westFacadeMat.map = tex.wallPanel.clone();
  westFacadeMat.map.wrapS = westFacadeMat.map.wrapT = THREE.RepeatWrapping;
  westFacadeMat.map.repeat.set(14, 2.2);
  westFacadeMat.map.needsUpdate = true;
  addBox(group, westFacadeMat, [0.55, 12.6, 178], [-38.35, 6.3, -10], { cast: false });
  addBox(group, mats.structure, [0.8, 0.35, 178], [-38.35, 12.65, -10], { cast: false });
  addBox(group, mats.structureDark, [0.7, 1.2, 178], [-38.28, 0.6, -10], { cast: false });
  for (let z = -90; z <= 70; z += 16) {
    addBox(group, mats.structure, [0.35, 12.2, 0.42], [-37.95, 6.3, z], { cast: false });
  }

  // 东侧外墙（高 19.2m）：码垛车间山墙
  const eastFacadeMat = mats.wall.clone();
  eastFacadeMat.map = tex.wallPanel.clone();
  eastFacadeMat.map.wrapS = eastFacadeMat.map.wrapT = THREE.RepeatWrapping;
  eastFacadeMat.map.repeat.set(14, 3.3);
  eastFacadeMat.map.needsUpdate = true;
  addBox(group, eastFacadeMat, [0.55, 19.2, 178], [218.2, 9.6, -10], { cast: false });
  addBox(group, mats.structure, [0.8, 0.35, 178], [218.2, 19.25, -10], { cast: false });
  addBox(group, mats.structureDark, [0.7, 1.2, 178], [218.12, 0.6, -10], { cast: false });
  for (let z = -90; z <= 70; z += 16) {
    addBox(group, mats.structure, [0.35, 18.8, 0.42], [217.8, 9.6, z], { cast: false });
  }

  // 西侧高窗
  const winTex = makeWindowTexture();
  const winMat = new THREE.MeshBasicMaterial({ map: winTex, toneMapped: false, fog: true });
  const westWindows = [-28, -16, -4, 8, 20, 32, 44, 56, 68, 80, 92, 104, 116];
  for (const x of westWindows) {
    addBox(group, mats.structureDark, [6.2, 5.4, 0.16], [x, 17.1, -96.28], { cast: false, receive: false });
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(5.7, 4.8), winMat);
    pane.position.set(x, 17.15, -96.18);
    pane.name = 'window';
    group.add(pane);
    windowGlow.push(pane);
    // 窗框竖梃
    for (const dx of [-1.9, 0, 1.9]) addBox(group, mats.structureDark, [0.12, 4.9, 0.1], [x + dx, 17.15, -96.12], { cast: false, receive: false });
    for (const dy of [-1.6, 0, 1.6]) addBox(group, mats.structureDark, [5.8, 0.09, 0.1], [x, 17.15 + dy, -96.12], { cast: false, receive: false });
  }
  // 东侧高窗
  for (const x of [132, 148, 164, 180, 196, 211]) {
    addBox(group, mats.structureDark, [6.4, 5.2, 0.16], [x, 15.7, -97.9], { cast: false, receive: false });
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(5.9, 4.6), winMat);
    pane.position.set(x, 15.75, -97.8);
    group.add(pane);
    windowGlow.push(pane);
    for (const dx of [-1.9, 0, 1.9]) addBox(group, mats.structureDark, [0.12, 4.7, 0.1], [x + dx, 15.75, -97.74], { cast: false, receive: false });
    for (const dy of [-1.5, 0, 1.5]) addBox(group, mats.structureDark, [6.0, 0.09, 0.1], [x, 15.75 + dy, -97.74], { cast: false, receive: false });
  }

  /* ---------------- 结构柱 ---------------- */
  const colBoxes: BoxSpec[] = [];
  const flangeBoxes: BoxSpec[] = [];
  const plinthBoxes: BoxSpec[] = [];
  const hazardBands: BoxSpec[] = [];
  function addColumn(x: number, z: number, h: number, near = false) {
    colBoxes.push({ p: [x, h / 2, z], s: [0.34, h, 0.44] });
    flangeBoxes.push({ p: [x, h / 2, z - 0.25], s: [0.58, h, 0.06] });
    flangeBoxes.push({ p: [x, h / 2, z + 0.25], s: [0.58, h, 0.06] });
    flangeBoxes.push({ p: [x - 0.21, h / 2, z], s: [0.06, h, 0.56] });
    flangeBoxes.push({ p: [x + 0.21, h / 2, z], s: [0.06, h, 0.56] });
    plinthBoxes.push({ p: [x, 0.35, z], s: [0.78, 0.7, 0.82] });
    if (near) hazardBands.push({ p: [x, 1.25, z], s: [0.6, 0.55, 0.66] });
  }
  // 西大厅：后墙 + 西侧 + 东侧分界
  for (let x = -36; x <= westHall.x1; x += 12) addColumn(x, -96.0, WEST_ROOF);
  // 西侧边柱由半剖外墙承担，主视角不再放置遮挡画面的独立高柱
  for (let z = -72; z <= 72; z += 24) addColumn(westHall.x1, z, WEST_ROOF, z > 40);
  // 夹层支撑柱（利用西侧边柱与东侧短柱，避免在拣选/AGV 主通道中央立柱）
  for (const z of [-72]) addColumn(4.6, z, 12.4, false);
  // 东大厅
  for (let x = eastHall.x0; x <= 216; x += 12) addColumn(x, -98.0, 19.0);
  for (let z = -72; z <= 72; z += 24) addColumn(216, z, 19.0, true);
  // 东侧后道车间采用大跨度夹层：仅保留后墙与东侧山墙柱，不在机械臂作业区中央立柱
  addColumn(eastHall.x0 + 2, -94, 19.0);
  addColumn(eastHall.x0 + 2, 74, 19.0);
  addColumn(214, 74, 19.0, true);
  addInstancedBoxes(group, mats.structure, colBoxes, { name: 'structure-columns' });
  addInstancedBoxes(group, mats.structureMid, flangeBoxes, { name: 'column-flanges' });
  addInstancedBoxes(group, mats.concreteDeck, plinthBoxes, { name: 'column-plinths' });
  addInstancedBoxes(group, mats.hazard, hazardBands, { cast: false, name: 'column-hazard' });

  /* ---------------- 夹层平台 / 护栏 / 钢梁 ---------------- */
  const railPosts: Record<FloorId, BoxSpec[]> = { '1F': [], '2F': [], '3F': [] };
  const railBars: Record<FloorId, BoxSpec[]> = { '1F': [], '2F': [], '3F': [] };
  const edgeStrips: Record<FloorId, BoxSpec[]> = { '1F': [], '2F': [], '3F': [] };
  const underBeams: Record<FloorId, BoxSpec[]> = { '1F': [], '2F': [], '3F': [] };
  const guardLine = (floor: FloorId, ax: number, az: number, bx: number, bz: number, y: number) => {
    const len = Math.hypot(bx - ax, bz - az);
    const ry = -Math.atan2(bz - az, bx - ax);
    const cx = (ax + bx) / 2;
    const cz = (az + bz) / 2;
    railBars[floor].push({ p: [cx, y + 1.08, cz], s: [len, 0.055, 0.055], ry });
    railBars[floor].push({ p: [cx, y + 0.56, cz], s: [len, 0.04, 0.04], ry });
    const n = Math.max(2, Math.round(len / 2));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      railPosts[floor].push({ p: [ax + (bx - ax) * t, y + 0.55, az + (bz - az) * t], s: [0.06, 1.1, 0.06] });
    }
  };

  for (const deck of layout.structure.decks) {
    const g = floorGroups[deck.floor];
    const w = deck.x1 - deck.x0;
    const d = deck.z1 - deck.z0;
    const cx = (deck.x0 + deck.x1) / 2;
    const cz = (deck.z0 + deck.z1) / 2;
    // 主体板
    addBox(g, mats.slabEdge, [w, 0.17, d], [cx, deck.y - 0.085, cz], { receive: true });
    // 面层
    const top = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.1, d - 0.1), mats.concreteDeck);
    top.rotation.x = -Math.PI / 2;
    top.position.set(cx, deck.y + 0.008, cz);
    top.receiveShadow = true;
    g.add(top);
    // 周边黄色包边
    edgeStrips[deck.floor].push({ p: [cx, deck.y - 0.08, deck.z0 + 0.07], s: [w, 0.16, 0.14] });
    edgeStrips[deck.floor].push({ p: [cx, deck.y - 0.08, deck.z1 - 0.07], s: [w, 0.16, 0.14] });
    edgeStrips[deck.floor].push({ p: [deck.x0 + 0.07, deck.y - 0.08, cz], s: [0.14, 0.16, d] });
    edgeStrips[deck.floor].push({ p: [deck.x1 - 0.07, deck.y - 0.08, cz], s: [0.14, 0.16, d] });
    // 底部主梁
    for (let z = deck.z0 + 3; z < deck.z1; z += 6) {
      underBeams[deck.floor].push({ p: [cx, deck.y - 0.36, z], s: [w - 0.3, 0.34, 0.16] });
    }
    underBeams[deck.floor].push({ p: [cx, deck.y - 0.36, deck.z0 + 0.16], s: [w - 0.2, 0.34, 0.18] });
    underBeams[deck.floor].push({ p: [cx, deck.y - 0.36, deck.z1 - 0.16], s: [w - 0.2, 0.34, 0.18] });
    // 护栏：三边（不挡观众一侧）
    guardLine(deck.floor, deck.x0 + 0.14, deck.z0 + 0.14, deck.x1 - 0.14, deck.z0 + 0.14, deck.y);
    guardLine(deck.floor, deck.x0 + 0.14, deck.z1 - 0.14, deck.x1 - 0.14, deck.z1 - 0.14, deck.y);
    guardLine(deck.floor, deck.x0 + 0.14, deck.z0 + 0.14, deck.x0 + 0.14, deck.z1 - 0.14, deck.y);
    if (deck.id === '2F-E' || deck.id === '3F-E') {
      guardLine(deck.floor, deck.x1 - 0.14, deck.z0 + 0.14, deck.x1 - 0.14, deck.z1 - 0.14, deck.y);
    }
    // 边缘下沿警示条（前侧）
    addBox(g, mats.hazard, [w - 0.3, 0.1, 0.02], [cx, deck.y - 0.17, deck.z1 + 0.086], { cast: false, receive: false });
  }
  for (const floor of ['1F', '2F', '3F'] as FloorId[]) {
    if (railPosts[floor].length) addInstancedBoxes(floorGroups[floor], mats.safetyYellow, railPosts[floor], { name: `guardrail-posts-${floor}` });
    if (railBars[floor].length) addInstancedBoxes(floorGroups[floor], mats.safetyYellow, railBars[floor], { name: `guardrail-bars-${floor}` });
    if (underBeams[floor].length) addInstancedBoxes(floorGroups[floor], mats.structureDark, underBeams[floor], { name: `deck-underbeams-${floor}` });
    if (edgeStrips[floor].length) addInstancedBoxes(floorGroups[floor], mats.safetyYellow, edgeStrips[floor], { cast: false, name: `deck-edge-trim-${floor}` });
  }

  /* ---------------- 屋面桁架（剖切展示，仅保留结构逻辑） ---------------- */
  const truss: BoxSpec[] = [];
  const trussX = [0, 16, 32, 48, 64, 80, 96, 112, 124];
  for (const x of trussX) {
    // 上弦 / 下弦
    truss.push({ p: [x, WEST_ROOF - 0.18, -9], s: [0.18, 0.2, 174] });
    truss.push({ p: [x, WEST_ROOF - 1.18, -9], s: [0.18, 0.18, 174] });
    for (let z = -94; z <= 76; z += 8) {
      truss.push({ p: [x, WEST_ROOF - 0.68, z], s: [0.11, 0.98, 0.12] });
      const ang = (z / 8) % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;
      truss.push({ p: [x, WEST_ROOF - 0.67, z + 4], s: [0.085, 5.7, 0.085], rx: ang });
    }
  }
  // 纵向檩条
  for (const z of [-94, -70, -46, -22, 2, 26, 50, 74]) {
    truss.push({ p: [WEST_CX, WEST_ROOF + 0.06, z], s: [WEST_W - 4, 0.13, 0.13] });
  }
  addInstancedBoxes(group, mats.structure, truss, { cast: false, receive: false, name: 'roof-truss' });

  // 消防主管（红色）
  for (const z of [-84, -60, -36, -12, 12, 36, 60]) {
    addCylinder(group, mats.safetyRed, 0.075, WEST_W - 6, [WEST_CX, WEST_ROOF - 1.45, z], 'x', { cast: false, receive: false });
  }

  /* ---------------- 东侧后道车间屋面（仅 3F 码垛区；从室内机位可见天窗与桁架） ---------------- */
  {
    // 屋面板
    addBox(group, mats.structureDark, [EAST_W, 0.28, 176.5], [EAST_CX, 19.3, -10], { cast: false, receive: false });
    addBox(group, mats.structure, [EAST_W, 0.16, 0.55], [EAST_CX, 19.22, 78], { cast: false, receive: false });
    // 屋面下弦桁架
    const eastTruss: BoxSpec[] = [];
    for (const z of [-72, -36, 0, 36, 72]) {
      eastTruss.push({ p: [EAST_CX, 18.42, z], s: [EAST_W - 2, 0.16, 0.16] });
      eastTruss.push({ p: [EAST_CX, 18.95, z], s: [EAST_W - 2, 0.14, 0.14] });
      for (let x = eastHall.x0 + 4; x <= 216; x += 8) {
        eastTruss.push({ p: [x, 18.68, z], s: [0.1, 0.55, 0.12] });
        eastTruss.push({ p: [x + 4, 18.68, z], s: [0.08, 5.65, 0.08], rz: ((x - eastHall.x0 - 4) / 8) % 2 === 0 ? Math.PI / 4 : -Math.PI / 4 });
      }
    }
    addInstancedBoxes(group, mats.structureMid, eastTruss, { cast: false, receive: false, name: 'east-roof-truss' });

    // 天窗采光带
    const skyMat = new THREE.MeshBasicMaterial({ color: '#C9D9E7', toneMapped: true, fog: true });
    for (const x of [130, 154, 178, 202]) {
      for (const z of [-66, -34, -2, 30, 62]) {
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(15, 6.2), skyMat);
        pane.rotation.x = Math.PI / 2;
        pane.position.set(x, 19.13, z);
        group.add(pane);
        // 天窗框
        addBox(group, mats.structureDark, [15.6, 0.14, 0.22], [x, 19.1, z - 3.2], { cast: false, receive: false });
        addBox(group, mats.structureDark, [15.6, 0.14, 0.22], [x, 19.1, z + 3.2], { cast: false, receive: false });
        for (const dx of [-3.8, 0, 3.8]) addBox(group, mats.structureDark, [0.16, 0.14, 6.4], [x + dx, 19.1, z], { cast: false, receive: false });
      }
    }
  }

  /* ---------------- 楼层 2F/3F 的地面标线 ---------------- */
  for (const floor of ['1F', '2F', '3F'] as FloorId[]) {
    const g = floorGroups[floor];
    const yl = (floor === '1F' ? 0 : floor === '2F' ? 6 : 12) + 0.02;
    if (floor !== '3F') {
      outlineRect(g, mats.lineYellow, -34.2, -82.5, 5.0, 75.5, 0.14, yl);
      // 拣选/接驳区白色虚线导引
      dashedLine(g, mats.lineWhite, -22, -79, -22, 74, 0.09, yl, 1.4, 1.2);
      dashedLine(g, mats.lineWhite, -12.5, -79, -12.5, 74, 0.09, yl, 1.4, 1.2);
    }
    if (floor === '1F') {
      // AGV 主通道
      dashedLine(g, mats.lineWhite, -30, 0, 3, 0, 0.11, yl, 1.6, 1.2);
      // 巷道入口导向（12 条）
      for (const a of layout.aisles) {
        floorLine(g, mats.lineYellow, 5.45, a.centerZ - 1.5, 5.45, a.centerZ + 1.5, 0.14, yl);
      }
    }
    if (floor === '2F' || floor === '3F') {
      // 楼层边缘警示带
      const deck = layout.structure.decks.find((d) => d.floor === floor && d.id.endsWith('-W'));
      if (deck) addBox(g, mats.hazard, [deck.x1 - deck.x0, 0.012, 0.32], [(deck.x0 + deck.x1) / 2, yl, deck.z1 - 0.25], { cast: false, receive: false });
      const deckE = layout.structure.decks.find((d) => d.floor === floor && d.id.endsWith('-E'));
      if (deckE) {
        outlineRect(g, mats.lineYellow, deckE.x0 + 0.6, deckE.z0 + 0.6, deckE.x1 - 0.6, deckE.z1 - 0.6, 0.12, yl);
        if (floor === '3F') {
          // 码垛工段地面黄色工位框
          for (const arm of layout.arms) {
            outlineRect(g, mats.lineYellow, arm.x - 2.7, arm.z - 2.2, arm.x + 2.7, arm.z + 2.2, 0.09, yl);
          }
        }
      }
    }
  }

  /* ---------------- 顶部高天棚灯 ---------------- */
  const fixtureHousings: BoxSpec[] = [];
  const fixtureStrips: BoxSpec[] = [];
  const cables: BoxSpec[] = [];
  const westLampPoints: [number, number, number][] = [];
  for (const a of layout.aisles) {
    for (const x of [18, 46, 74, 102]) {
      fixtureHousings.push({ p: [x, WEST_ROOF - 3.5, a.centerZ], s: [7.0, 0.15, 0.42] });
      fixtureStrips.push({ p: [x, WEST_ROOF - 3.59, a.centerZ], s: [6.4, 0.035, 0.26] });
      cables.push({ p: [x - 2.8, WEST_ROOF - 3.03, a.centerZ], s: [0.025, 0.8, 0.025] });
      cables.push({ p: [x + 2.8, WEST_ROOF - 3.03, a.centerZ], s: [0.025, 0.8, 0.025] });
    }
    westLampPoints.push([18, WEST_ROOF - 4.05, a.centerZ], [46, WEST_ROOF - 4.05, a.centerZ], [74, WEST_ROOF - 4.05, a.centerZ], [102, WEST_ROOF - 4.05, a.centerZ]);
  }
  // 东厅工位灯
  const eastLampPoints: [number, number, number][] = [];
  for (const x of [126, 146, 166, 186, 202]) {
    for (const z of [52, 28]) {
      fixtureHousings.push({ p: [x, 16.55, z], s: [5.2, 0.13, 0.36] });
      fixtureStrips.push({ p: [x, 16.47, z], s: [4.7, 0.03, 0.22] });
      cables.push({ p: [x - 2, 17.0, z], s: [0.025, 0.85, 0.025] });
      cables.push({ p: [x + 2, 17.0, z], s: [0.025, 0.85, 0.025] });
      eastLampPoints.push([x, 15.9, z]);
    }
  }
  addInstancedBoxes(group, mats.structureDark, fixtureHousings, { cast: false, receive: false, name: 'fixture-housings' });
  addInstancedBoxes(group, mats.emissiveWarm, fixtureStrips, { cast: false, receive: false, name: 'fixture-strips' });
  addInstancedBoxes(group, mats.structureDark, cables, { cast: false, receive: false, name: 'fixture-cables' });

  // 实际点光源：控制数量与强度，避免性能崩坏
  const pickLampIdx = Array.from({ length: Math.min(12, Math.ceil(westLampPoints.length / 4)) }, (_, i) => i * 4);
  for (const i of pickLampIdx) {
    const [x, y, z] = westLampPoints[i];
    const l = new THREE.PointLight('#FFD8A8', 140, 30, 1.7);
    l.position.set(x, y, z);
    l.castShadow = false;
    lightsGroup.add(l);
  }
  for (const i of [0, 4, 8]) {
    const [x, y, z] = eastLampPoints[i];
    const l = new THREE.PointLight('#FFE0BB', 160, 28, 1.7);
    l.position.set(x, y, z);
    l.castShadow = false;
    lightsGroup.add(l);
  }

  /* ---------------- 室外远景（防穿帮） ---------------- */
  // 深色地平圆盘
  const groundDisc = new THREE.Mesh(
    new THREE.CircleGeometry(420, 48),
    new THREE.MeshBasicMaterial({ color: '#07090b', fog: true }),
  );
  groundDisc.rotation.x = -Math.PI / 2;
  groundDisc.position.set(70, -1.2, -10);
  group.add(groundDisc);

  return {
    group,
    floorGroups,
    lightsGroup,
    windowGlow,
    update(t) {
      // 窗面极轻微呼吸，避免完全死板（幅度极小）
      const k = 0.94 + Math.sin(t * 0.12) * 0.03;
      for (const m of windowGlow) {
        (m.material as THREE.MeshBasicMaterial).color.setScalar(k);
      }
    },
  };
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
