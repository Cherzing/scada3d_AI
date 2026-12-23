import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { Agv, Arm, Crane, SiteLayout } from './types';
import type { SceneMaterials } from './materials';
import { cloneModel, instanceModel, type GLBInstancedPart } from './modelUtil';
import type { ModelMap } from './models';
import type { AgvTelemetry, ArmTelemetry, CraneTelemetry, TelemetrySnapshot } from '@shared/protocol';

interface CraneState {
  cfg: Crane;
  root: THREE.Object3D;
  carriage: THREE.Object3D | null;
  fork: THREE.Object3D | null;
  carriageBaseY: number;
  initialLift: number;
  forkBaseZ: number;
  cur: { x: number; lift: number; fork: number };
  target: { x: number; lift: number; fork: number };
  hasTelemetry: boolean;
  load: boolean;
}

interface ArmState {
  cfg: Arm;
  root: THREE.Object3D;
  joints: { name: string; obj: THREE.Object3D; base: THREE.Quaternion; axis: 'x' | 'y' | 'z'; amp: number; phase: number; speed: number; initialDeg: number }[];
  curPhase: number;
  lastRaw: number;
  offset: number;
  state: 'running' | 'idle' | 'alarm';
  worldX: number;
  worldZ: number;
  glb: boolean;
  idxOffset: number;
}

interface AgvState {
  cfg: Agv;
  cur: { x: number; y: number; z: number; yaw: number };
  target: { x: number; y: number; z: number; yaw: number };
  battery: number;
  load: boolean;
  state: 'running' | 'idle' | 'charging' | 'alarm';
  speed: number;
  groupKey: string;
  index: number;
}

interface AgvPartGroup {
  parts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[];
  lowParts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[];
  glbGroup: THREE.Group | null;
  lowGroup: THREE.Group | null;
  center: THREE.Vector3;
  ids: string[];
  proxy: THREE.InstancedMesh;
  labels: THREE.Mesh | null;
  states: AgvState[];
  moving: boolean;
  kind: Agv['kind'];
}

const AGV_KIND_INFO: Record<Agv['kind'], { model: 'agv_c10' | 'agv_e10tc' | 'agv_e10th'; L: number; W: number; H: number; labelX: number; labelY: number; labelW: number; labelH: number }> = {
  c10: { model: 'agv_c10', L: 1.1475, W: 1.035, H: 0.2558, labelX: 0.17, labelY: 0.108, labelW: 0.42, labelH: 0.055 },
  e10tc: { model: 'agv_e10tc', L: 1.2836, W: 1.069, H: 0.1695, labelX: -0.17, labelY: 0.110, labelW: 0.44, labelH: 0.050 },
  e10th: { model: 'agv_e10th', L: 1.394, W: 1.102, H: 1.8804, labelX: -0.17, labelY: 0.113, labelW: 0.46, labelH: 0.052 },
};

/**
 * 全部 AGV 编号放在一张纹理图集里，全部编号牌合成一个动态 Mesh。
 * 每台车左右两侧各一块；编号来自 Excel 的现场车辆编号，不是车型。
 */
function makeAgvNumberAtlas(ids: string[]): { material: THREE.MeshBasicMaterial; cell: Map<string, number>; cols: number; rows: number } {
  const cols = 16;
  const rows = Math.max(1, Math.ceil(ids.length / cols));
  const cw = 160;
  const ch = 40;
  const canvas = document.createElement('canvas');
  canvas.width = cols * cw;
  canvas.height = rows * ch;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const cell = new Map<string, number>();
  ids.forEach((id, i) => {
    cell.set(id, i);
    const x = (i % cols) * cw;
    const y = Math.floor(i / cols) * ch;
    ctx.fillStyle = '#f6f6ef';
    ctx.beginPath();
    ctx.roundRect(x + 4, y + 3, cw - 8, ch - 6, 6);
    ctx.fill();
    ctx.strokeStyle = '#17355a';
    ctx.lineWidth = 2;
    ctx.stroke();
    // 编号：现场车辆编号（例如 404 / 12101），不写车型名
    ctx.fillStyle = '#101820';
    ctx.font = '900 31px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(id, x + cw * 0.54, y + ch * 0.53);
    ctx.fillStyle = '#d64a27';
    ctx.fillRect(x + 10, y + ch * 0.35, 4, ch * 0.30);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    fog: true,
  });
  return { material, cell, cols, rows };
}

function makeAgvLabels(
  kind: Agv['kind'],
  ids: string[],
  atlas: { material: THREE.MeshBasicMaterial; cell: Map<string, number>; cols: number; rows: number },
): THREE.Mesh {
  const info = AGV_KIND_INFO[kind];
  const hw = info.labelW / 2;
  const hh = info.labelH / 2;
  const zz = info.W / 2 + 0.007;
  const positions = new Float32Array(ids.length * 8 * 3);
  const uvs = new Float32Array(ids.length * 8 * 2);
  const indices: number[] = [];
  const cols = atlas.cols;
  const rows = atlas.rows;
  ids.forEach((id, i) => {
    const cell = atlas.cell.get(id) ?? 0;
    const col = cell % cols;
    const row = Math.floor(cell / cols);
    const u0 = col / cols + 0.02 / cols;
    const u1 = (col + 1) / cols - 0.02 / cols;
    const vTop = 1 - row / rows - 0.02 / rows;
    const vBottom = 1 - (row + 1) / rows + 0.02 / rows;
    // 两个侧面各四个角。−Z 侧 U 反向，保证从背面看字不镜像。
    const u = i * 16;
    uvs.set([u0, vBottom, u1, vBottom, u1, vTop, u0, vTop], u);
    uvs.set([u0, vBottom, u1, vBottom, u1, vTop, u0, vTop], u + 8);
    const b = i * 8;
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3, b + 4, b + 5, b + 6, b + 4, b + 6, b + 7);
  });
  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  const mesh = new THREE.Mesh(geo, atlas.material);
  mesh.name = `agv-labels-${kind}`;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.userData.labelGeom = { hw, hh, x: info.labelX, y: info.labelY, zz };
  return mesh;
}

/** 每帧按车辆当前位姿更新两块编号牌的 8 个顶点（纯 JS，无自定义 shader）。 */
function updateAgvLabels(mesh: THREE.Mesh, states: AgvState[]): void {
  const geo = mesh.geometry;
  const attr = geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  const { hw, hh, x, y, zz } = mesh.userData.labelGeom as { hw: number; hh: number; x: number; y: number; zz: number };
  for (let i = 0; i < states.length; i++) {
    const st = states[i];
    const c = Math.cos(st.cur.yaw);
    const s = Math.sin(st.cur.yaw);
    const cy = st.cur.y + y;
    const b = i * 24;
    const set = (k: number, lx: number, ly: number, lz: number) => {
      arr[b + k * 3] = st.cur.x + lx * c + lz * s;
      arr[b + k * 3 + 1] = cy + ly;
      arr[b + k * 3 + 2] = st.cur.z - lx * s + lz * c;
    };
    // +Z 侧（由内向外看 u0→u1）
    set(0, x - hw, -hh, zz); set(1, x + hw, -hh, zz); set(2, x + hw, hh, zz); set(3, x - hw, hh, zz);
    // −Z 侧：X 反向，U 仍按几何顺序排，保证文字可读
    set(4, x + hw, -hh, -zz); set(5, x - hw, -hh, -zz); set(6, x - hw, hh, -zz); set(7, x + hw, hh, -zz);
  }
  attr.needsUpdate = true;
}

export interface EquipmentBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  pickables: THREE.Object3D[];
  cranes: Map<string, CraneState>;
  arms: Map<string, ArmState>;
  agvs: Map<string, AgvState>;
  agvGroups: AgvPartGroup[];
  getAnchor: (deviceId: string) => { pos: [number, number, number]; floor: FloorId | 'ALL'; radius: number } | null;
  update: (t: number, dt: number, telemetry: TelemetrySnapshot | null, cameraPos?: THREE.Vector3) => void;
}

const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
const unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 16);
const invisibleMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true, opacity: 0 });
const shadowProxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, color: 0x000000 });

/** 只投影、不参与主画面着色的轻量代理，替代高模逐材质投影 */
function addShadowProxy(parent: THREE.Object3D, size: [number, number, number], pos: [number, number, number]): THREE.Mesh {
  const m = new THREE.Mesh(unitBoxGeo, shadowProxyMat);
  m.scale.set(size[0], size[1], size[2]);
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = true;
  m.receiveShadow = false;
  m.userData.isShadowProxy = true;
  parent.add(m);
  return m;
}

function box(parent: THREE.Object3D, mat: THREE.Material, size: [number, number, number], pos: [number, number, number], name?: string): THREE.Mesh {
  const m = new THREE.Mesh(unitBoxGeo, mat);
  m.scale.set(size[0], size[1], size[2]);
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  if (name) m.name = name;
  parent.add(m);
  return m;
}
function cyl(parent: THREE.Object3D, mat: THREE.Material, r: number, h: number, pos: [number, number, number], axis: 'x' | 'y' | 'z' = 'y'): THREE.Mesh {
  const m = new THREE.Mesh(unitCylGeo, mat);
  m.scale.set(r, h, r);
  m.position.set(pos[0], pos[1], pos[2]);
  if (axis === 'x') m.rotation.z = Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/* ---------------------------- 兜底模型（GLB 未就绪时） ---------------------------- */

function fallbackCrane(kind: 'single' | 'dual', mats: SceneMaterials): {
  root: THREE.Group;
  carriage: THREE.Object3D;
  fork: THREE.Object3D;
  carriageBaseY: number;
  initialLift: number;
  forkBaseZ: number;
} {
  const root = new THREE.Group();
  const dark = mats.structureMid;
  const blue = mats.rackBlueDark;
  const yellow = mats.safetyYellow;
  // 地轨行走机构
  box(root, dark, [2.3, 0.42, 1.55], [0, 0.42, 0]);
  box(root, yellow, [2.5, 0.15, 1.7], [0, 0.22, 0]);
  for (const x of [-0.8, 0.8]) for (const z of [-0.55, 0.55]) {
    cyl(root, mats.rubber, 0.22, 0.16, [x, 0.25, z], 'z');
  }
  box(root, mats.steelDark, [0.45, 0.65, 0.8], [1.05, 0.72, 0]);
  // 立柱
  if (kind === 'single') {
    box(root, blue, [0.42, 18.8, 0.52], [0, 9.8, 0]);
    box(root, dark, [0.62, 18.8, 0.14], [0, 9.8, 0.29]);
    box(root, dark, [0.62, 18.8, 0.14], [0, 9.8, -0.29]);
    for (let y = 1.2; y < 18.8; y += 2.4) box(root, mats.steelDark, [0.56, 0.1, 0.62], [0, y, 0]);
  } else {
    for (const z of [-0.62, 0.62]) {
      box(root, blue, [0.4, 18.8, 0.42], [0, 9.8, z]);
      box(root, dark, [0.62, 18.8, 0.12], [0, 9.8, z + (z > 0 ? 0.24 : -0.24)]);
      for (let y = 1.4; y < 18.6; y += 2.6) {
        box(root, mats.steelDark, [0.52, 0.09, 0.5], [0, y, z]);
      }
    }
    for (let y = 2.7; y < 19; y += 5.4) {
      box(root, mats.steelDark, [0.18, 0.12, 1.35], [0, y, 0]);
    }
  }
  // 天梁
  box(root, dark, [0.36, 0.36, 2.1], [0, 19.15, 0]);
  box(root, yellow, [0.9, 0.32, 0.6], [0, 19.35, 0]);
  // 顶部导轮
  for (const z of [-0.72, 0.72]) cyl(root, mats.steelDark, 0.16, 0.12, [0, 19.5, z], 'x');
  // 载货台
  const carriage = new THREE.Group();
  carriage.position.set(0, 3.2, 0);
  carriage.name = 'Carriage';
  root.add(carriage);
  box(carriage, yellow, [1.62, 0.2, 2.15], [0, 0.05, 0]);
  box(carriage, dark, [1.8, 0.5, 0.12], [0, 0.3, 1.05]);
  box(carriage, dark, [1.8, 0.5, 0.12], [0, 0.3, -1.05]);
  box(carriage, mats.steelDark, [1.72, 0.16, 0.16], [0, 0.52, 0.95]);
  box(carriage, mats.steelDark, [1.72, 0.16, 0.16], [0, 0.52, -0.95]);
  box(carriage, mats.steel, [0.2, 0.55, 0.2], [0.8, 0.28, 0]);
  // 提升导向轮
  for (const z of [0.65, -0.65]) cyl(carriage, mats.rubber, 0.13, 0.1, [0.15, 0.55, z], 'z');
  // 伸缩货叉
  const fork = new THREE.Group();
  fork.name = 'Fork';
  fork.position.set(0, 0.36, 0);
  carriage.add(fork);
  box(fork, mats.steel, [1.35, 0.11, 0.22], [0, 0.02, 0]);
  for (const x of [-0.52, 0.52]) {
    box(fork, mats.steel, [0.17, 0.09, 2.25], [x, 0.08, 0]);
    box(fork, yellow, [0.18, 0.05, 0.35], [x, 0.13, 1.1]);
  }
  return { root, carriage, fork, carriageBaseY: 3.2, initialLift: 3.5, forkBaseZ: 0 };
}

function fallbackArm(mats: SceneMaterials): { root: THREE.Group; joints: ArmState['joints'] } {
  const root = new THREE.Group();
  box(root, mats.structureDark, [1.1, 0.26, 1.1], [0, 0.13, 0]);
  box(root, mats.steelDark, [0.8, 0.22, 0.8], [0, 0.37, 0]);
  const joints: ArmState['joints'] = [];
  const addJoint = (obj: THREE.Object3D, axis: 'x' | 'y' | 'z', amp: number, phase: number, speed: number) => {
    joints.push({ name: obj.name, obj, base: obj.quaternion.clone(), axis, amp, phase, speed, initialDeg: 0 });
  };
  const j1 = new THREE.Group();
  j1.name = 'J1';
  j1.position.y = 0.5;
  root.add(j1);
  box(j1, mats.safetyYellow, [0.72, 0.52, 0.72], [0, 0.26, 0]);
  addJoint(j1, 'y', 0.42, 0, 1);
  const j2 = new THREE.Group();
  j2.name = 'J2';
  j2.position.set(0, 0.58, 0);
  j1.add(j2);
  const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 16), mats.structureMid);
  shoulder.castShadow = true;
  j2.add(shoulder);
  box(j2, mats.safetyYellow, [0.38, 1.42, 0.42], [0, 0.7, 0]);
  addJoint(j2, 'z', 0.16, 0.2, 1);
  const j3 = new THREE.Group();
  j3.name = 'J3';
  j3.position.set(0, 1.42, 0);
  j2.add(j3);
  const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.26, 20, 16), mats.structureMid);
  elbow.castShadow = true;
  j3.add(elbow);
  box(j3, mats.safetyYellow, [1.42, 0.34, 0.36], [0.7, 0, 0]);
  addJoint(j3, 'z', 0.28, 0.6, 1);
  const j4 = new THREE.Group();
  j4.name = 'J4';
  j4.position.set(1.4, 0, 0);
  j3.add(j4);
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.34, 18), mats.structureMid);
  wrist.rotation.z = Math.PI / 2;
  wrist.castShadow = true;
  j4.add(wrist);
  addJoint(j4, 'x', 0.5, 0.1, 1);
  const j5 = new THREE.Group();
  j5.name = 'J5';
  j5.position.set(0.3, 0, 0);
  j4.add(j5);
  box(j5, mats.safetyYellow, [0.3, 0.28, 0.3], [0.13, 0, 0]);
  addJoint(j5, 'z', 0.25, 0.5, 2);
  const j6 = new THREE.Group();
  j6.name = 'J6';
  j6.position.set(0.32, 0, 0);
  j5.add(j6);
  box(j6, mats.steelDark, [0.42, 0.36, 0.42], [0.14, 0, 0]);
  addJoint(j6, 'x', 0.4, 0.9, 2);
  // 吸盘夹具
  const grip = new THREE.Group();
  grip.name = 'Gripper';
  grip.position.set(0.36, 0, 0);
  j6.add(grip);
  box(grip, mats.steel, [0.12, 0.08, 0.74], [0, 0, 0]);
  for (const z of [-0.33, 0.33]) {
    box(grip, mats.rubber, [0.18, 0.14, 0.18], [0.08, -0.1, z]);
    box(grip, mats.boxTissueBlue, [0.5, 0.34, 0.36], [0.32, -0.32, z * 0.7]);
  }
  return { root, joints };
}

function fallbackAgvParts(kind: Agv['kind'], count: number, mats: SceneMaterials): { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[] {
  const parts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[] = [];
  const m = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    const mat = new THREE.Matrix4();
    mat.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
    return mat;
  };
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, local: THREE.Matrix4, cast = true) => {
    const im = new THREE.InstancedMesh(geo, mat, count);
    im.castShadow = cast;
    im.receiveShadow = true;
    im.frustumCulled = false;
    parts.push({ mesh: im, local });
  };
  const { L, W, H } = AGV_KIND_INFO[kind];
  // 远景轻量代理使用 DWG 实车尺寸：C10/E10TC 低平台，E10TH 带高门架
  add(unitBoxGeo, mats.structureDark, m(0, Math.max(0.08, H * 0.42), 0, L * 0.88, Math.max(0.16, H * 0.72), W));
  if (kind === 'e10tc') {
    add(unitBoxGeo, mats.rubber, m(-0.19, 0.152, 0, 0.80, 0.03, W * 0.80), false);
    for (const z of [-0.27, 0.27]) add(unitBoxGeo, mats.rubber, m(0.42, 0.126, z, 0.44, 0.045, 0.13), false);
    add(unitBoxGeo, mats.emissiveCool, m(-0.64, 0.13, 0, 0.02, 0.02, W * 0.32), false);
  } else if (kind === 'e10th') {
    add(unitBoxGeo, mats.structureDark, m(-0.545, 0.96, 0, 0.12, 1.78, 0.46), false);
    add(unitBoxGeo, mats.rubber, m(0.19, 0.245, 0, 1.02, 0.045, W * 0.52), false);
    add(unitBoxGeo, mats.emissiveCool, m(-0.545, 1.875, 0, 0.16, 0.04, 0.30), false);
  } else {
    add(unitBoxGeo, mats.rubber, m(0.04, 0.245, 0, 0.94, 0.036, W * 0.76), false);
    add(unitBoxGeo, mats.emissiveCool, m(-0.578, 0.138, 0, 0.02, 0.02, W * 0.27), false);
    add(unitBoxGeo, mats.emissiveCool, m(0.578, 0.138, 0, 0.02, 0.02, W * 0.27), false);
  }
  return parts;
}

function findNode(root: THREE.Object3D, names: string[]): THREE.Object3D | null {
  for (const n of names) {
    const o = root.getObjectByName(n);
    if (o) return o;
  }
  let hit: THREE.Object3D | null = null;
  root.traverse((o) => {
    if (!hit && names.some((n) => o.name.toLowerCase().includes(n.toLowerCase()))) hit = o;
  });
  return hit;
}

/* ---------------------------- 构建主体 ---------------------------- */

export function buildEquipment(layout: SiteLayout, mats: SceneMaterials, models: ModelMap): EquipmentBuild {
  const group = new THREE.Group();
  group.name = 'equipment';
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[f].name = `equipment-${f}`;
    group.add(floorGroups[f]);
  }
  const pickables: THREE.Object3D[] = [];
  const cranes = new Map<string, CraneState>();
  const arms = new Map<string, ArmState>();
  const agvs = new Map<string, AgvState>();
  const agvGroups: AgvPartGroup[] = [];

  /* ---------- 堆垛机 ---------- */
  layout.cranes.forEach((cfg, idx) => {
    const model = models[cfg.kind === 'dual' ? 'crane_dual' : 'crane_single'];
    let root: THREE.Object3D;
    let carriage: THREE.Object3D | null;
    let fork: THREE.Object3D | null;
    let carriageBaseY = 0;
    let initialLift = 4.2;
    let forkBaseZ = 0;
    if (model) {
      root = cloneModel(model);
      // GLB 基准高 19.5 m；DWG 货架高 21.4 m，按布局的 mastHeight 等比拉高。
      root.scale.y = cfg.mastHeight / 19.5;
      const candidate = new THREE.Group();
      candidate.add(root);
      candidate.updateMatrixWorld(true);
      carriage = findNode(root, ['Carriage', 'carriage']);
      fork = findNode(root, ['Fork', 'fork']);
      if (carriage) {
        const wp = new THREE.Vector3();
        carriage.getWorldPosition(wp);
        carriageBaseY = carriage.position.y;
        initialLift = wp.y;
      }
      if (fork) forkBaseZ = fork.position.z;
      candidate.remove(root);
      // 高模不直接参与 shadow pass：用 6 个低面数代理投影，DC 减半以上
      root.traverse((o) => {
        const mm = o as THREE.Mesh;
        if (mm.isMesh) {
          mm.castShadow = false;
          mm.receiveShadow = true;
        }
      });
      addShadowProxy(root, [2.5, 0.85, 1.7], [0, 0.42, 0]);
      addShadowProxy(root, [0.68, 18.7, 0.8], [0, 9.6, 0]);
      addShadowProxy(root, [1.0, 0.5, 2.1], [0, 19.15, 0]);
      if (carriage) {
        addShadowProxy(carriage, [1.85, 1.35, 2.2], [0, 0.5, 0]);
      }
      if (fork) addShadowProxy(fork, [1.35, 0.1, 2.4], [0, 0.36, 0]);
    } else {
      const fb = fallbackCrane(cfg.kind, mats);
      root = fb.root;
      root.scale.y = cfg.mastHeight / 19.5;
      carriage = fb.carriage;
      fork = fb.fork;
      carriageBaseY = fb.carriageBaseY;
      initialLift = fb.initialLift;
      forkBaseZ = fb.forkBaseZ;
    }
    root.name = `crane-${cfg.id}`;
    root.userData.deviceId = cfg.id;
    root.traverse((o) => {
      o.userData.deviceId = cfg.id;
    });
    // 初始位置分散在巷道中，避免 12 台整齐停在原点
    const travel = Math.max(1, cfg.x1 - cfg.x0 - 4);
    const curX = cfg.x0 + 2 + ((idx * 17.3) % travel);
    const curLift = 3.2 + (idx % 4) * 3.4;
    root.position.set(curX, 0, cfg.z);
    group.add(root);
    pickables.push(root);
    if (carriage) carriage.position.y = carriageBaseY + (curLift - initialLift);
    if (fork) fork.position.z = forkBaseZ;
    cranes.set(cfg.id, {
      cfg, root, carriage, fork, carriageBaseY, initialLift, forkBaseZ,
      cur: { x: curX, lift: curLift, fork: 0 },
      target: { x: curX, lift: curLift, fork: 0 },
      hasTelemetry: false,
      load: false,
    });
  });

  /* ---------- 机械臂（3F 码垛工段；Z 向避让输送线 4.3m 防穿插） ---------- */
  const ARM_Z = 65.2;
  layout.arms.forEach((cfg, idx) => {
    const model = models.robot_arm;
    const az = ARM_Z;
    let root: THREE.Object3D;
    let joints: ArmState['joints'] = [];
    let glbArm = false;
    if (model) {
      root = cloneModel(model);
      glbArm = true;
      const defs: { name: string; axis: 'x' | 'y' | 'z'; initialDeg: number }[] = [
        { name: 'J1', axis: 'y', initialDeg: 0 },
        { name: 'J2', axis: 'z', initialDeg: 62 },
        { name: 'J3', axis: 'z', initialDeg: -52 },
        { name: 'J4', axis: 'x', initialDeg: 0 },
        { name: 'J5', axis: 'z', initialDeg: 8 },
        { name: 'J6', axis: 'x', initialDeg: 0 },
      ];
      joints = [];
      for (const d of defs) {
        const obj = root.getObjectByName(d.name) ?? findNode(root, [d.name]);
        if (obj) joints.push({ name: d.name, obj, base: obj.quaternion.clone(), axis: d.axis, amp: 0, phase: 0, speed: 1, initialDeg: d.initialDeg });
      }
      root.traverse((o) => {
        const mm = o as THREE.Mesh;
        if (mm.isMesh) {
          mm.castShadow = false;
          mm.receiveShadow = true;
        }
      });
      addShadowProxy(root, [1.25, 0.55, 1.25], [0, 0.28, 0]);
      for (const [jn, size, pos] of [
        ['J1', [0.72, 0.7, 0.72], [0, 0.35, 0]],
        ['J2', [0.5, 1.45, 0.5], [0, 0.72, 0]],
        ['J3', [1.45, 0.42, 0.46], [0.72, 0, 0]],
        ['J6', [0.55, 0.42, 0.72], [0.15, 0, 0]],
      ] as [string, [number, number, number], [number, number, number]][]) {
        const joint = root.getObjectByName(jn);
        if (joint) addShadowProxy(joint, size, pos);
      }
      // 未找到标准关节名时，退化为整体轻微摆动，至少保证不静止
    } else {
      const fb = fallbackArm(mats);
      root = fb.root;
      joints = fb.joints;
    }
    root.name = `arm-${cfg.id}`;
    root.userData.deviceId = cfg.id;
    root.traverse((o) => (o.userData.deviceId = cfg.id));
    root.position.set(cfg.x, cfg.y, az);
    // 面向输送线：模型前向 +X → 绕 Y 旋转 +90° 后面向 -Z（输送线位于机械臂南侧 2.5m）
    root.rotation.y = Math.PI / 2;
    // 3F 东区平台 y=12；若模型自带底座，保持原点落地
    floorGroups['3F'].add(root);
    pickables.push(root);
    arms.set(cfg.id, {
      cfg, root, joints, curPhase: idx * 0.17, lastRaw: 0, offset: 0, state: 'running', worldX: cfg.x, worldZ: az, glb: glbArm, idxOffset: idx * 0.139,
    });
  });

  // 码垛工位防护栏 + 安全光栅立柱（每台机械臂前后）
  const ARM_FLOOR_Y = 12;
  // 工位网片较宽（5.6m），单独重复贴图，避免菱形网孔被拉成巨大格子
  const armFenceMat = mats.fence.clone();
  if (armFenceMat.map) {
    armFenceMat.map = armFenceMat.map.clone();
    armFenceMat.map.wrapS = armFenceMat.map.wrapT = THREE.RepeatWrapping;
    armFenceMat.map.repeat.set(7, 2);
    armFenceMat.map.needsUpdate = true;
  }
  for (const cfg of layout.arms) {
    const zFront = ARM_Z - 2.5;
    const zBack = ARM_Z + 2.7;
    for (const x of [cfg.x - 2.8, cfg.x + 2.8]) {
      box(floorGroups['3F'], mats.safetyYellow, [0.09, 1.6, 0.09], [x, ARM_FLOOR_Y + 0.8, zBack]);
      box(floorGroups['3F'], mats.safetyYellow, [0.09, 1.6, 0.09], [x, ARM_FLOOR_Y + 0.8, zFront]);
      box(floorGroups['3F'], mats.safetyYellow, [0.07, 0.07, 5.2], [x, ARM_FLOOR_Y + 1.58, (zFront + zBack) / 2]);
      box(floorGroups['3F'], mats.safetyYellow, [0.06, 0.06, 5.2], [x, ARM_FLOOR_Y + 0.92, (zFront + zBack) / 2]);
    }
    // 后侧网片
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 1.5), armFenceMat);
    panel.position.set(cfg.x, ARM_FLOOR_Y + 0.86, zBack + 0.05);
    floorGroups['3F'].add(panel);
    // 光栅立柱（后方）
    for (const dx of [-2.2, 2.2]) {
      box(floorGroups['3F'], mats.structureDark, [0.07, 1.35, 0.07], [cfg.x + dx, ARM_FLOOR_Y + 0.7, zFront - 0.08]);
      box(floorGroups['3F'], mats.emissiveRed, [0.03, 0.8, 0.03], [cfg.x + dx, ARM_FLOOR_Y + 0.78, zFront - 0.115]);
    }
  }

  /* ---------- AGV（按楼层 + 型号合并实例化） ---------- */
  const agvByFloorKind = new Map<string, Agv[]>();
  const agvNumberAtlas = makeAgvNumberAtlas(layout.agvs.map((a) => a.id));
  for (const a of layout.agvs) {
    const key = `${a.floor}:${a.kind}`;
    if (!agvByFloorKind.has(key)) agvByFloorKind.set(key, []);
    agvByFloorKind.get(key)!.push(a);
  }
  for (const [key, list] of agvByFloorKind) {
    const floor = list[0].floor;
    const kind = list[0].kind;
    const parent = floorGroups[floor];
    const sub = new THREE.Group();
    sub.name = `agvs-${key}`;
    parent.add(sub);
    const labelMesh = makeAgvLabels(kind, list.map((a) => a.id), agvNumberAtlas);
    sub.add(labelMesh);
    const model = models[AGV_KIND_INFO[kind].model];
    let parts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[];
    let lowParts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[] = [];
    let glbGroup: THREE.Group | null = null;
    let lowGroup: THREE.Group | null = null;
    if (model) {
      const loaded = instanceModel(model, list.length, { cast: false, receive: true });
      parts = loaded.map((p: GLBInstancedPart) => ({ mesh: p.mesh, local: p.local }));
      glbGroup = new THREE.Group();
      glbGroup.name = `agvs-hi-${key}`;
      for (const p of parts) glbGroup.add(p.mesh);
      sub.add(glbGroup);
      // 远景轻量 LOD：避免总览时 146 × 3.2 万三角形把 GPU 压垮
      lowParts = fallbackAgvParts(kind, list.length, mats);
      for (const p of lowParts) p.mesh.castShadow = false;
      lowGroup = new THREE.Group();
      lowGroup.name = `agvs-lo-${key}`;
      for (const p of lowParts) lowGroup.add(p.mesh);
      sub.add(lowGroup);
    } else {
      parts = fallbackAgvParts(kind, list.length, mats);
      for (const p of parts) sub.add(p.mesh);
    }
    const agvInfo = AGV_KIND_INFO[kind];
    const proxyH = Math.max(agvInfo.H + 0.06, kind === 'e10th' ? 1.88 : 0.46);
    const proxyGeo = new THREE.BoxGeometry(agvInfo.L, proxyH, agvInfo.W);
    const proxy = new THREE.InstancedMesh(proxyGeo, invisibleMat, list.length);
    proxy.name = `agv-proxy-${key}`;
    proxy.frustumCulled = false;
    proxy.castShadow = true;
    proxy.userData.instanceIds = list.map((a) => a.id);
    proxy.userData.kind = 'agv';
    sub.add(proxy);
    pickables.push(proxy);

    const states: AgvState[] = list.map((cfg, index) => {
      // CAD 车位是整齐的停机位；加一点确定性的停放偏移/角度，避免 146 台排成“小火车”
      const seed = Array.from(cfg.id).reduce((n, ch) => n + ch.charCodeAt(0), 0) + index * 17;
      const ox = (((seed * 37) % 100) / 100 - 0.5) * 0.72;
      const oz = (((seed * 71 + 13) % 100) / 100 - 0.5) * 0.55;
      const oyaw = (((seed * 53 + 7) % 100) / 100 - 0.5) * 0.3;
      const y0 = cfg.y;
      const x0 = cfg.x + ox;
      const z0 = cfg.z + oz;
      const yaw0 = cfg.yaw + oyaw;
      const st: AgvState = {
        cfg,
        cur: { x: x0, y: y0, z: z0, yaw: yaw0 },
        target: { x: x0, y: y0, z: z0, yaw: yaw0 },
        battery: 38 + ((index * 17 + Math.floor(cfg.x * 3)) % 60),
        load: false,
        state: index % 7 === 0 ? 'idle' : 'running',
        speed: 0,
        groupKey: key,
        index,
      };
      agvs.set(cfg.id, st);
      return st;
    });
    const cx = list.reduce((s, a) => s + a.x, 0) / list.length;
    const cz = list.reduce((s, a) => s + a.z, 0) / list.length;
    agvGroups.push({ parts, lowParts, glbGroup, lowGroup, center: new THREE.Vector3(cx, floor === '3F' ? 12 : floor === '2F' ? 6 : 0, cz), ids: list.map((a) => a.id), proxy, labels: labelMesh, states, moving: false, kind });
  }

  /* ---------- 更新循环 ---------- */
  const craneT = new Map<string, CraneTelemetry>();
  const armT = new Map<string, ArmTelemetry>();
  const agvT = new Map<string, AgvTelemetry>();
  const rootM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpP = new THREE.Vector3();
  const tmpS = new THREE.Vector3(1, 1, 1);
  const upAxis = new THREE.Vector3(0, 1, 0);
  const proxyLocal = new THREE.Matrix4();
  const partM = new THREE.Matrix4();

  function update(t: number, dt: number, telemetry: TelemetrySnapshot | null, cameraPos?: THREE.Vector3) {
    craneT.clear();
    armT.clear();
    agvT.clear();
    if (telemetry) {
      for (const c of telemetry.cranes ?? []) craneT.set(c.id, c);
      for (const a of telemetry.arms ?? []) armT.set(a.id, a);
      for (const a of telemetry.agvs ?? []) agvT.set(a.id, a);
    }
    const kC = 1 - Math.exp(-dt * 2.6);
    const kA = 1 - Math.exp(-dt * 2.2);
    const kAgv = 1 - Math.exp(-dt * 2.4);

    // 堆垛机
    for (const st of cranes.values()) {
      const tt = craneT.get(st.cfg.id);
      if (tt) {
        st.hasTelemetry = true;
        st.target.x = THREE.MathUtils.clamp(tt.x, st.cfg.x0, st.cfg.x1);
        st.target.lift = THREE.MathUtils.clamp(tt.lift, 1.2, 20.6);
        st.target.fork = THREE.MathUtils.clamp(tt.fork, -1.1, 1.1);
        st.load = !!tt.load;
      }
      st.cur.x += (st.target.x - st.cur.x) * kC;
      st.cur.lift += (st.target.lift - st.cur.lift) * kC;
      st.cur.fork += (st.target.fork - st.cur.fork) * kC;
      st.root.position.x = st.cur.x;
      if (st.carriage) {
        const scaleY = st.cfg.mastHeight / 19.5;
        st.carriage.position.y = st.cur.lift / scaleY;
      }
      if (st.fork) st.fork.position.z = st.forkBaseZ + st.cur.fork * 1.5;
    }

    // 机械臂
    for (const st of arms.values()) {
      const tt = armT.get(st.cfg.id);
      let raw: number;
      if (tt) {
        st.state = tt.state;
        raw = tt.phase;
        if (raw < st.lastRaw - 0.5) st.offset += 1;
        st.lastRaw = raw;
        const target = raw + st.offset + st.idxOffset;
        st.curPhase += (target - st.curPhase) * kA;
      } else {
        raw = (t * 0.11 + st.curPhase) % 1;
        st.curPhase += 0.11 * dt;
      }
      const s = st.curPhase * Math.PI * 2;
      if (st.glb) {
        // manifest.suggestedCycle：6.4s 码垛循环（抓取 → 提升 → 旋转 → 放置 → 复位）
        const times = [0.0, 0.8, 1.6, 2.0, 3.0, 4.0, 4.8, 5.2, 6.4];
        const tracks: Record<string, number[]> = {
          J1: [0, -28, -28, -28, 16, 36, 36, 36, 0],
          J2: [62, 46, 20, 24, 68, 42, 24, 22, 62],
          J3: [-52, -42, -78, -76, -50, -64, -78, -80, -52],
          J5: [8, 20, 30, 28, 8, 12, 24, 26, 8],
        };
        const time = (((st.curPhase % 1) + 1) % 1) * 6.4;
        let k0 = 0;
        while (k0 < times.length - 2 && times[k0 + 1] <= time) k0++;
        const span = Math.max(0.0001, times[k0 + 1] - times[k0]);
        const f = Math.min(1, Math.max(0, (time - times[k0]) / span));
        const fs = f * f * (3 - 2 * f);
        for (const j of st.joints) {
          let angle = j.initialDeg;
          const tr = tracks[j.name];
          if (tr) angle = tr[k0] + (tr[k0 + 1] - tr[k0]) * fs;
          if (j.name === 'J4') angle = Math.sin(s * 2) * 5;
          if (j.name === 'J6') angle = Math.sin(s) * 10;
          const delta = ((angle - j.initialDeg) * Math.PI) / 180;
          const q = new THREE.Quaternion().setFromAxisAngle(
            j.axis === 'x' ? new THREE.Vector3(1, 0, 0) : j.axis === 'y' ? upAxis : new THREE.Vector3(0, 0, 1),
            delta,
          );
          j.obj.quaternion.copy(j.base).multiply(q);
        }
      } else {
        for (const j of st.joints) {
          const delta = Math.sin(s * j.speed + j.phase) * j.amp;
          const q = new THREE.Quaternion().setFromAxisAngle(
            j.axis === 'x' ? new THREE.Vector3(1, 0, 0) : j.axis === 'y' ? upAxis : new THREE.Vector3(0, 0, 1),
            delta,
          );
          j.obj.quaternion.copy(j.base).multiply(q);
        }
      }
      // 轻微整体摆动，增强“作业中”的感觉（被限幅）
      st.root.position.x = st.cfg.x;
    }

    // AGV
    for (const grp of agvGroups) {
      if (grp.glbGroup && grp.lowGroup && cameraPos) {
        const dist = cameraPos.distanceTo(grp.center);
        // 1F/2F 的 AGV 在总览里也保留高模（这是主角资产）；3F 仅在拉近到码垛区时启用
        // 远距离统一轻量 LOD：总览/大场景先保帧率，近景（1F 接驳、2F 拣选、3F 码垛）再切高模。
        const useGlb = dist < (grp.center.y >= 11 ? 72 : 64);
        grp.glbGroup.visible = useGlb;
        grp.lowGroup.visible = !useGlb;
        if (grp.labels) grp.labels.visible = useGlb;
      }
      let moving = false;
      for (const st of grp.states) {
        const tt = agvT.get(st.cfg.id);
        if (tt) {
          st.target.x = tt.x;
          st.target.z = tt.z;
          // 遥测中的 y 可能是传感器安装高度（如 0.35m），三维模型以楼面标高 0/6/12 为原点
          st.target.y = st.cfg.y;
          st.target.yaw = tt.yaw;
          st.battery = tt.battery ?? st.battery;
          st.load = !!tt.load;
          st.state = tt.state;
          st.speed = tt.speed ?? 0;
          if (Math.abs(st.target.x - st.cur.x) > 0.01 || Math.abs(st.target.z - st.cur.z) > 0.01) moving = true;
        }
        st.cur.x += (st.target.x - st.cur.x) * kAgv;
        st.cur.z += (st.target.z - st.cur.z) * kAgv;
        st.cur.y += (st.target.y - st.cur.y) * kAgv;
        // 最短路径角度插值
        let dy = st.target.yaw - st.cur.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        st.cur.yaw += dy * kAgv;
        // 原地未动但处于运行状态：保持细微朝向；不做额外假动作
      }
      grp.moving = moving;
      for (let i = 0; i < grp.states.length; i++) {
        const st = grp.states[i];
        tmpP.set(st.cur.x, st.cur.y, st.cur.z);
        tmpQ.setFromAxisAngle(upAxis, st.cur.yaw);
        tmpS.set(1, 1, 1);
        rootM.compose(tmpP, tmpQ, tmpS);
        for (const part of grp.parts) {
          partM.multiplyMatrices(rootM, part.local);
          part.mesh.setMatrixAt(i, partM);
        }
        for (const part of grp.lowParts) {
          partM.multiplyMatrices(rootM, part.local);
          part.mesh.setMatrixAt(i, partM);
        }
        // 代理盒（略高于模型中心）
        const pinfo = AGV_KIND_INFO[grp.kind];
        proxyLocal.makeTranslation(0, Math.max(pinfo.H + 0.06, grp.kind === 'e10th' ? 1.88 : 0.46) / 2, 0);
        partM.multiplyMatrices(rootM, proxyLocal);
        grp.proxy.setMatrixAt(i, partM);
      }
      for (const part of grp.parts) part.mesh.instanceMatrix.needsUpdate = true;
      for (const part of grp.lowParts) part.mesh.instanceMatrix.needsUpdate = true;
      grp.proxy.instanceMatrix.needsUpdate = true;
      if (grp.labels) updateAgvLabels(grp.labels, grp.states);
    }
  }

  function getAnchor(deviceId: string): { pos: [number, number, number]; floor: FloorId | 'ALL'; radius: number } | null {
    const c = cranes.get(deviceId);
    // 告警针锚定在货架顶以上（约 20.4m），避免被高位货架遮挡，始终能在总览中看到堆垛机告警
  if (c) return { pos: [c.cur.x, c.cfg.mastHeight + 1.4, c.cfg.z], floor: 'ALL', radius: 2.4 };
    const a = arms.get(deviceId);
    if (a) return { pos: [a.worldX, 16.4, a.worldZ], floor: '3F', radius: 2.8 };
    const g = agvs.get(deviceId);
    if (g) return { pos: [g.cur.x, g.cur.y + AGV_KIND_INFO[g.cfg.kind].H + 0.35, g.cur.z], floor: g.cfg.floor, radius: 1.1 };
    return null;
  }

  return { group, floorGroups, pickables, cranes, arms, agvs, agvGroups, getAnchor, update };
}
