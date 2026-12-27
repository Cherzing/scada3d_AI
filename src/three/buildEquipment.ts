import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { Agv, Arm, Crane, SiteLayout } from './types';
import type { SceneMaterials } from './materials';
import { buildInstancedRig, instanceModel, type GLBInstancedPart, type InstancedRig } from './modelUtil';
import { mergeStaticMeshes } from './mergeStatic';
import type { ModelMap } from './models';
import type { AgvTelemetry, ArmTelemetry, CraneTelemetry, TelemetrySnapshot } from '@shared/protocol';
import { PALLET_BOX, resolveCraneSlot, type SlotPose } from '@shared/rack-slots';

/** 堆垛机取/放货导致的货架货位变化事件（由 WarehouseScene 应用到 buildLoads）。 */
export interface CraneRackOp {
  type: 'pick' | 'place';
  slotKey: string;
  pose: SlotPose;
}

interface CranePayloadState {
  /** 本次取/放货对应货位键；首帧就载货（来源未知）时为 null */
  slotKey: string | null;
  /** 货叉伸向南侧(+1)/北侧(-1)内排 */
  side: 1 | -1;
  /** 巷道中心到内排货位中心的 Z 偏移（米） */
  rowOffset: number;
}

interface CraneState {
  cfg: Crane;
  // GLB 实例化路径：同型号堆垛机共享一套 InstancedMesh
  rig: InstancedRig | null;
  rigIndex: number;
  carriageNode: number;
  forkNode: number;
  carriageLocal: THREE.Matrix4;
  forkLocal: THREE.Matrix4;
  rootM: THREE.Matrix4;
  // 兜底路径（GLB 缺失时）
  root: THREE.Object3D | null;
  carriage: THREE.Object3D | null;
  fork: THREE.Object3D | null;
  carriageBaseY: number;
  initialLift: number;
  forkBaseZ: number;
  cur: { x: number; lift: number; fork: number };
  target: { x: number; lift: number; fork: number };
  hasTelemetry: boolean;
  load: boolean;
  /** 上一帧载货标志（PLC platformHasGoodsFront/Back 合并）；null = 尚未收到过遥测 */
  prevLoad: boolean | null;
  /** 最近一次货叉伸出的方向（取/放货事件发生后货叉可能已收回 0，需记住方向） */
  lastSide: 1 | -1;
  /** 当前载荷（载货台上/货叉上的托盘）；null = 空载 */
  payload: CranePayloadState | null;
  payloadMesh: THREE.Object3D | null;
}

interface ArmJointState {
  name: string;
  /** 实例化 rig 的节点下标；兜底路径为 -1 */
  node: number;
  obj: THREE.Object3D | null;
  base: THREE.Quaternion;
  pos: THREE.Vector3;
  scale: THREE.Vector3;
  local: THREE.Matrix4;
  axis: 'x' | 'y' | 'z';
  amp: number;
  phase: number;
  speed: number;
  initialDeg: number;
}

interface ArmState {
  cfg: Arm;
  rig: InstancedRig | null;
  rigIndex: number;
  joints: ArmJointState[];
  jointByNode: Map<number, ArmJointState>;
  rootM: THREE.Matrix4;
  /** 可见性控制：实例化时为共享 armsGroup；兜底时为自身 root */
  root: THREE.Object3D;
  curPhase: number;
  lastRaw: number;
  offset: number;
  state: 'running' | 'idle' | 'alarm';
  hasTelemetry: boolean;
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
  /** 拾取 + 投影代理盒（按车型贴合外廓，随车辆位姿更新） */
  proxyParts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[];
  labels: THREE.Mesh | null;
  states: AgvState[];
  moving: boolean;
  kind: Agv['kind'];
  floor: FloorId;
  dirty: boolean;
  lastGlb: boolean | null;
}

const AGV_KIND_INFO: Record<Agv['kind'], { model: 'agv_c10' | 'agv_e10tc' | 'agv_e10th'; L: number; W: number; H: number; labelX: number; labelY: number; labelZ: number; labelW: number; labelH: number }> = {
  // 编号牌贴在高模车体的平整侧壁：C10 珍珠白壳体、E10TC/E10TH 钴蓝壳体，
  // 都落在前后轮/门架之间的平直段，避开轮拱、检修口与品牌贴花。
  // labelZ 由 Blender 射线求交实测（.asset-cache/ref/anchors.json）：
  // 侧壳真实半宽 + 1.5 mm，贴牌不悬空、不陷入。
  c10: { model: 'agv_c10', L: 1.1475, W: 0.82, H: 0.2558, labelX: 0.0, labelY: 0.150, labelZ: 0.4030, labelW: 0.26, labelH: 0.030 },
  e10tc: { model: 'agv_e10tc', L: 1.28355, W: 1.069, H: 0.1785, labelX: -0.10, labelY: 0.075, labelZ: 0.5260, labelW: 0.26, labelH: 0.024 },
  e10th: { model: 'agv_e10th', L: 1.394, W: 1.069, H: 1.8804, labelX: -0.10, labelY: 0.075, labelZ: 0.5340, labelW: 0.26, labelH: 0.024 },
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
  const zz = info.labelZ;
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
  /** 取出自上次调用以来堆垛机取/放货产生的货位变化事件 */
  drainCraneRackOps: () => CraneRackOp[];
}

const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
const unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 16);

/**
 * 货叉侧移行程（m，按遥测 fork ∈ [-1.1, 1.1] 归一）。
 * 几何约束：货架内排面距巷道中心 0.75 m、进深 1.2 m，外缘 1.95 m；
 * 货叉静止半深 0.625 m，故叉尖位置 = 0.625 + |fork| × 行程。
 * 取 1.3 m 时最大叉尖 0.625 + 0.9 × 1.3 ≈ 1.80 m —— 既压住整托盘（0.85..1.85 m），
 * 又留在 1.95 m 外缘以内。取 1.5 m 则叉尖到 1.975 m，会捅穿货架背面 25 mm。
 */
const FORK_TRAVEL = 1.3;

/** GLB 里的整机模型高度（m）：CraneStructure 节点实测 y ∈ [-0.025, 19.525]。 */
const CRANE_MODEL_HEIGHT = 19.55;

/**
 * 货叉叉齿顶面在 GLB 节点 `Fork` 局部坐标中的高度（m，Blender Z=0.459 顶面 / glTF Y）。
 * 根节点纵向缩放 scaleY = mastHeight / 19.55 后，世界高度 = lift + local * scaleY。
 */
const CRANE_FORK_TOP_LOCAL = 0.4635;
/** 默认巷道中心到内排货位中心的 Z 偏移（m） */
const DEFAULT_ROW_OFFSET = 1.35;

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

type FallbackJoint = { name: string; obj: THREE.Object3D; base: THREE.Quaternion; axis: 'x' | 'y' | 'z'; amp: number; phase: number; speed: number; initialDeg: number };

function fallbackArm(mats: SceneMaterials): { root: THREE.Group; joints: FallbackJoint[] } {
  const root = new THREE.Group();
  box(root, mats.structureDark, [1.1, 0.26, 1.1], [0, 0.13, 0]);
  box(root, mats.steelDark, [0.8, 0.22, 0.8], [0, 0.37, 0]);
  const joints: FallbackJoint[] = [];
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
  // 同型号堆垛机共享一套实例化骨架：12 台 × 44 prim 的 528 个 draw call → 每型号 44 个 InstancedMesh。
  const craneModelKey = (cfg: Crane): 'crane_single' | 'crane_dual' => (cfg.kind === 'dual' ? 'crane_dual' : 'crane_single');
  const craneRigs = new Map<string, InstancedRig>();
  for (const key of ['crane_single', 'crane_dual'] as const) {
    const list = layout.cranes.filter((c) => craneModelKey(c) === key);
    const model = models[key];
    if (!model || !list.length) continue;
    const rig = buildInstancedRig(model, list.length, { cast: false, receive: true, skipNodes: ['FloorRail'] });
    const craneIds = list.map((c) => c.id);
    // 阴影 + 拾取共用同一组贴合外廓的低面数代理盒：挂在 rig 节点上随载货台/货叉运动，
    // 并带 instanceIds 供射线拾取。不再使用整机大包围盒（会把相邻/后方模型的点击吸走）。
    const addCraneProxy = (node: number, size: [number, number, number], pos: [number, number, number]) => {
      if (node < 0) return;
      const local = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion(), new THREE.Vector3(...size));
      const mesh = rig.addProxy(node, unitBoxGeo, shadowProxyMat, local, { cast: true, name: `crane-proxy-${key}` });
      mesh.userData.instanceIds = craneIds;
      mesh.userData.kind = 'crane';
      pickables.push(mesh);
    };
    // 高模不直接参与 shadow pass：用 5 个低面数代理投影。
    // 代理尺寸取自 GLB 实测节点包围盒（整机跨巷道 1.30 m、载货台 1.35 m、货叉 1.25 m），
    // 旧的 1.7 / 2.2 / 2.4 m 代理比实体宽一倍，既投假阴影又把相邻货架与托盘点击吸走。
    addCraneProxy(0, [5.16, 0.80, 1.30], [0, 0.40, 0]);
    addCraneProxy(0, [0.60, 18.6, 0.62], [0, 9.6, 0]);
    addCraneProxy(0, [1.0, 0.48, 1.14], [0, 19.15, 0]);
    addCraneProxy(rig.nodeIndex('Carriage'), [1.90, 1.50, 1.35], [0, 0.78, 0]);
    addCraneProxy(rig.nodeIndex('Fork'), [0.97, 0.11, 1.25], [0, 0.42, 0]);
    craneRigs.set(key, rig);
    group.add(rig.group);
  }

  const craneRigCursor = new Map<string, number>();
  // 堆垛机载荷托盘（与货架占用托盘同尺寸/同质感；载货台上、货叉上各 crane 一个实例）
  const cranePayloadGeo = new THREE.BoxGeometry(1.12, 1.26, 0.98);
  const cranePayloadMat = new THREE.MeshStandardMaterial({
    color: '#C9D3DC',
    roughness: 0.72,
    metalness: 0.02,
    envMapIntensity: 0.4,
  });
  layout.cranes.forEach((cfg, idx) => {
    const key = craneModelKey(cfg);
    const model = models[key];
    const scaleY = cfg.mastHeight / CRANE_MODEL_HEIGHT;
    // 初始位置分散在巷道中，避免 12 台整齐停在原点
    const travel = Math.max(1, cfg.x1 - cfg.x0 - 4);
    const curX = cfg.x0 + 2 + ((idx * 17.3) % travel);
    const curLift = 3.2 + (idx % 4) * 3.4;

    let rig: InstancedRig | null = null;
    let rigIndex = 0;
    let carriageNode = -1;
    let forkNode = -1;
    const carriageLocal = new THREE.Matrix4();
    const forkLocal = new THREE.Matrix4();
    let carriageBaseY = 0;
    let initialLift = 4.2;
    let forkBaseZ = 0;
    let root: THREE.Object3D | null = null;
    let carriage: THREE.Object3D | null = null;
    let fork: THREE.Object3D | null = null;

    if (model) {
      rig = craneRigs.get(key) ?? null;
      rigIndex = craneRigCursor.get(key) ?? 0;
      craneRigCursor.set(key, rigIndex + 1);
      if (rig) {
        carriageNode = rig.nodeIndex('Carriage');
        forkNode = rig.nodeIndex('Fork');
        if (carriageNode >= 0) {
          carriageLocal.copy(rig.nodes[carriageNode].base);
          carriageBaseY = carriageLocal.elements[13];
          initialLift = carriageBaseY * scaleY;
        }
        if (forkNode >= 0) {
          forkLocal.copy(rig.nodes[forkNode].base);
          forkBaseZ = forkLocal.elements[14];
        }
      }
    }
    if (!rig) {
      const fb = fallbackCrane(cfg.kind, mats);
      root = fb.root;
      root.scale.y = scaleY;
      carriage = fb.carriage;
      fork = fb.fork;
      carriageBaseY = fb.carriageBaseY;
      initialLift = fb.initialLift;
      forkBaseZ = fb.forkBaseZ;
      root.name = `crane-${cfg.id}`;
      root.userData.deviceId = cfg.id;
      root.traverse((o) => {
        o.userData.deviceId = cfg.id;
      });
      root.position.set(curX, 0, cfg.z);
      group.add(root);
      pickables.push(root);
      if (carriage) carriage.position.y = carriageBaseY + (curLift - initialLift);
      if (fork) fork.position.z = forkBaseZ;
    }
    const payloadMesh = new THREE.Mesh(cranePayloadGeo, cranePayloadMat);
    payloadMesh.name = `crane-payload-${cfg.id}`;
    payloadMesh.visible = false;
    payloadMesh.castShadow = false;
    payloadMesh.receiveShadow = true;
    payloadMesh.matrixAutoUpdate = false;
    group.add(payloadMesh);
    cranes.set(cfg.id, {
      cfg, rig, rigIndex, carriageNode, forkNode, carriageLocal, forkLocal, rootM: new THREE.Matrix4(),
      root, carriage, fork, carriageBaseY, initialLift, forkBaseZ,
      cur: { x: curX, lift: curLift, fork: 0 },
      target: { x: curX, lift: curLift, fork: 0 },
      hasTelemetry: false,
      load: false,
      prevLoad: null,
      lastSide: 1,
      payload: null,
      payloadMesh,
    });
  });

  /* ---------- 机械臂（恢复的 8 台完整场景设备；位置以 layout.arms 为准） ---------- */
  const armsGroup = new THREE.Group();
  armsGroup.name = 'arms-instanced';
  floorGroups['3F'].add(armsGroup);
  const armModel = models.robot_arm;
  let armRig: InstancedRig | null = null;
  if (armModel) {
    armRig = buildInstancedRig(armModel, layout.arms.length, { cast: false, receive: true });
    const armIds = layout.arms.map((a) => a.id);
    // 阴影 + 拾取共用：代理盒挂在各自关节节点上，随关节转动贴合机械臂真实轮廓
    const addArmProxy = (nodeName: string | null, size: [number, number, number], pos: [number, number, number], pick = true, cast = true) => {
      const node = nodeName == null ? 0 : armRig!.nodeIndex(nodeName);
      if (node < 0) return;
      const local = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion(), new THREE.Vector3(...size));
      const mesh = armRig!.addProxy(node, unitBoxGeo, shadowProxyMat, local, { cast, name: `arm-proxy-${nodeName ?? 'base'}` });
      if (pick) {
        mesh.userData.instanceIds = armIds;
        mesh.userData.kind = 'arm';
        pickables.push(mesh);
      }
    };
    addArmProxy(null, [1.25, 0.55, 1.25], [0, 0.28, 0]);
    addArmProxy('J1', [0.72, 0.7, 0.72], [0, 0.35, 0]);
    addArmProxy('J2', [0.5, 1.45, 0.5], [0, 0.72, 0]);
    addArmProxy('J3', [1.45, 0.42, 0.46], [0.72, 0, 0]);
    addArmProxy('J6', [0.55, 0.42, 0.72], [0.15, 0, 0]);
    addArmProxy('Gripper', [0.5, 0.6, 0.95], [0.22, 0.05, 0], true, false);
    armsGroup.add(armRig.group);
  }

  const ARM_JOINT_DEFS: { name: string; axis: 'x' | 'y' | 'z'; initialDeg: number }[] = [
    { name: 'J1', axis: 'y', initialDeg: 0 },
    { name: 'J2', axis: 'z', initialDeg: 62 },
    { name: 'J3', axis: 'z', initialDeg: -52 },
    { name: 'J4', axis: 'x', initialDeg: 0 },
    { name: 'J5', axis: 'z', initialDeg: 8 },
    { name: 'J6', axis: 'x', initialDeg: 0 },
  ];
  layout.arms.forEach((cfg, idx) => {
    // 2026-12-25 恢复完整场景后，机械臂位于东侧后道车间 3F 平台；不能沿用 asrs-only
    // 时期的固定 ARM_Z=65.2，否则所有机械臂堆到同一条线上。
    const az = cfg.z;
    let root: THREE.Object3D;
    const joints: ArmJointState[] = [];
    let glbArm = false;
    if (armModel && armRig) {
      root = armsGroup;
      glbArm = true;
      for (const d of ARM_JOINT_DEFS) {
        const node = armRig.nodeIndex(d.name);
        if (node < 0) continue;
        const base = armRig.nodes[node].base;
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const scale = new THREE.Vector3();
        base.decompose(pos, quat, scale);
        joints.push({
          name: d.name, node, obj: null, base: quat, pos, scale, local: base.clone(),
          axis: d.axis, amp: 0, phase: 0, speed: 1, initialDeg: d.initialDeg,
        });
      }
    } else {
      const fb = fallbackArm(mats);
      root = fb.root;
      root.position.set(cfg.x, cfg.y, az);
      // 面向输送线：模型前向 +X → 绕 Y 旋转 +90° 后面向 -Z（输送线位于机械臂南侧 2.5m）
      root.rotation.y = Math.PI / 2;
      floorGroups['3F'].add(root);
      pickables.push(root);
      for (const j of fb.joints) {
        joints.push({
          name: j.name, node: -1, obj: j.obj, base: j.base, pos: new THREE.Vector3(), scale: new THREE.Vector3(1, 1, 1),
          local: new THREE.Matrix4(), axis: j.axis, amp: j.amp, phase: j.phase, speed: j.speed, initialDeg: j.initialDeg,
        });
      }
    }
    const jointByNode = new Map<number, ArmJointState>();
    for (const j of joints) if (j.node >= 0) jointByNode.set(j.node, j);
    arms.set(cfg.id, {
      cfg, rig: armRig, rigIndex: idx, joints, jointByNode, rootM: new THREE.Matrix4(), root,
      curPhase: 0, lastRaw: 0, offset: 0, state: 'idle', hasTelemetry: false, worldX: cfg.x, worldZ: az, glb: glbArm, idxOffset: idx * 0.139,
    });
  });

  // 码垛工位防护栏 + 安全光栅立柱（每台机械臂前后）
  // 工位网片较宽（5.6m），单独重复贴图，避免菱形网孔被拉成巨大格子
  const armFenceMat = mats.fence.clone();
  if (armFenceMat.map) {
    armFenceMat.map = armFenceMat.map.clone();
    armFenceMat.map.wrapS = armFenceMat.map.wrapT = THREE.RepeatWrapping;
    armFenceMat.map.repeat.set(7, 2);
    armFenceMat.map.needsUpdate = true;
  }
  for (const cfg of layout.arms) {
    const ARM_FLOOR_Y = cfg.y;
    const zFront = cfg.z - 2.5;
    const zBack = cfg.z + 2.7;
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
  // 8 台机械臂的围栏立柱/横杆/网片/光栅按材质合并（InstancedMesh 自动跳过）
  mergeStaticMeshes(floorGroups['3F']);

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
    // 拾取 + 投影代理：按车型贴合真实外廓（e10th = 低车身 + 后部高门架；其余为低平台车）。
    // 之前整机大包围盒比车身高出一大截，会把车旁/车后的点击吸走；现在逐块贴合车体。
    const proxyParts: { mesh: THREE.InstancedMesh; local: THREE.Matrix4 }[] = [];
    const agvIds = list.map((a) => a.id);
    const addAgvProxy = (size: [number, number, number], pos: [number, number, number]) => {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(size[0], size[1], size[2]), invisibleMat, list.length);
      im.name = `agv-proxy-${key}`;
      im.frustumCulled = false;
      im.castShadow = true;
      im.userData.instanceIds = agvIds;
      im.userData.kind = 'agv';
      sub.add(im);
      pickables.push(im);
      proxyParts.push({ mesh: im, local: new THREE.Matrix4().makeTranslation(pos[0], pos[1], pos[2]) });
    };
    if (kind === 'e10th') {
      addAgvProxy([1.42, 0.34, 1.1], [0, 0.17, 0]);
      addAgvProxy([0.34, 1.9, 0.52], [-0.545, 0.95, 0]);
    } else if (kind === 'c10') {
      addAgvProxy([1.16, 0.28, 1.08], [0, 0.14, 0]);
    } else {
      addAgvProxy([1.32, 0.2, 1.08], [0, 0.1, 0]);
    }

    const states: AgvState[] = list.map((cfg, index) => {
      // 2026-12-26：DWG 车位是整齐的停机位；不再随机偏移/随机角度，不再编造电量/运行状态。
      // 初始一律用 DWG 真值坐标与朝向；state 先按 idle（无遥测时不冒充运行中），battery 用 -1 表示未知。
      const y0 = cfg.y;
      const x0 = cfg.x;
      const z0 = cfg.z;
      const yaw0 = cfg.yaw;
      const st: AgvState = {
        cfg,
        cur: { x: x0, y: y0, z: z0, yaw: yaw0 },
        target: { x: x0, y: y0, z: z0, yaw: yaw0 },
        battery: -1,
        load: false,
        state: 'idle',
        speed: 0,
        groupKey: key,
        index,
      };
      agvs.set(cfg.id, st);
      return st;
    });
    const cx = list.reduce((s, a) => s + a.x, 0) / list.length;
    const cz = list.reduce((s, a) => s + a.z, 0) / list.length;
    agvGroups.push({ parts, lowParts, glbGroup, lowGroup, center: new THREE.Vector3(cx, floor === '3F' ? 12 : floor === '2F' ? 6 : 0, cz), ids: list.map((a) => a.id), proxyParts, labels: labelMesh, states, moving: false, kind, floor, dirty: true, lastGlb: null });
  }

  /* ---------- 更新循环 ---------- */
  const craneT = new Map<string, CraneTelemetry>();
  const armT = new Map<string, ArmTelemetry>();
  const agvT = new Map<string, AgvTelemetry>();
  const rootM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpQ2 = new THREE.Quaternion();
  const tmpP = new THREE.Vector3();
  const tmpS = new THREE.Vector3(1, 1, 1);
  const upAxis = new THREE.Vector3(0, 1, 0);
  const axisX = new THREE.Vector3(1, 0, 0);
  const axisZ = new THREE.Vector3(0, 0, 1);
  const identityQ = new THREE.Quaternion();
  const armRootQ = new THREE.Quaternion().setFromAxisAngle(upAxis, Math.PI / 2);
  const partM = new THREE.Matrix4();
  const payloadM = new THREE.Matrix4();
  const payloadPos = new THREE.Vector3();
  const payloadScale = new THREE.Vector3(1, 1, 1);
  const craneRackOps: CraneRackOp[] = [];

  function drainCraneRackOps(): CraneRackOp[] {
    return craneRackOps.splice(0, craneRackOps.length);
  }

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
      const scaleY = st.cfg.mastHeight / CRANE_MODEL_HEIGHT;
      if (tt) {
        st.hasTelemetry = true;
        st.target.x = THREE.MathUtils.clamp(tt.x, st.cfg.x0, st.cfg.x1);
        st.target.lift = THREE.MathUtils.clamp(tt.lift, 1.2, 20.6);
        st.target.fork = THREE.MathUtils.clamp(tt.fork, -0.9, 0.9);
        st.load = !!tt.load;
        // 货叉方向：+ → 场景 +Z（南侧内排），- → 北侧内排；货叉收回 0 后保留最近方向
        if (Math.abs(tt.fork) > 0.02) st.lastSide = tt.fork > 0 ? 1 : -1;
        const sideNow: 1 | -1 = Math.abs(tt.fork) > 0.02 ? (tt.fork > 0 ? 1 : -1) : st.lastSide;
        const forkTopWorld = CRANE_FORK_TOP_LOCAL * scaleY;
        // 用 PLC 原始 platformHasGoodsFront/Back 合并后的 load 边沿判定取货/放货完成：
        //  - false → true：货物已从货位取到货叉/载货台 → 隐藏源货位、货叉/载货台上出现托盘；
        //  - true → false：货物已从货叉放到目标货位 → 目标货位出现托盘、载货台清空。
        if (st.prevLoad === null) {
          st.prevLoad = !!tt.load;
          if (tt.load) st.payload = { slotKey: null, side: sideNow, rowOffset: DEFAULT_ROW_OFFSET };
        } else if (!st.prevLoad && tt.load) {
          const res = resolveCraneSlot(layout, st.cfg, tt.x, tt.lift, forkTopWorld, sideNow);
          st.payload = res
            ? { slotKey: res.key, side: sideNow, rowOffset: res.rowOffset }
            : { slotKey: null, side: sideNow, rowOffset: DEFAULT_ROW_OFFSET };
          if (res) craneRackOps.push({ type: 'pick', slotKey: res.key, pose: res.pose });
          st.prevLoad = true;
        } else if (st.prevLoad && !tt.load) {
          const res = resolveCraneSlot(layout, st.cfg, tt.x, tt.lift, forkTopWorld, sideNow);
          if (res) craneRackOps.push({ type: 'place', slotKey: res.key, pose: res.pose });
          st.payload = null;
          st.prevLoad = false;
        } else {
          st.prevLoad = !!tt.load;
        }
      }
      st.cur.x += (st.target.x - st.cur.x) * kC;
      st.cur.lift += (st.target.lift - st.cur.lift) * kC;
      st.cur.fork += (st.target.fork - st.cur.fork) * kC;
      if (st.rig) {
        // 实例化路径：根矩阵 × 载货台（局部 y 覆盖）× 货叉（局部 z 覆盖）
        st.rootM.compose(tmpP.set(st.cur.x, 0, st.cfg.z), identityQ, tmpS.set(1, scaleY, 1));
        if (st.carriageNode >= 0) st.carriageLocal.elements[13] = st.cur.lift / scaleY;
        if (st.forkNode >= 0) st.forkLocal.elements[14] = st.forkBaseZ + st.cur.fork * FORK_TRAVEL;
        const cn = st.carriageNode;
        const fn = st.forkNode;
        st.rig.setInstance(st.rigIndex, st.rootM, (n) => (n === cn ? st.carriageLocal : n === fn ? st.forkLocal : null));
      } else {
        if (st.root) st.root.position.x = st.cur.x;
        if (st.carriage) st.carriage.position.y = st.cur.lift / scaleY;
        if (st.fork) st.fork.position.z = st.forkBaseZ + st.cur.fork * FORK_TRAVEL;
      }
      // 载荷托盘：载货中跟随载货台 lift/x；货叉未收回时随货叉沿巷道横向伸出/收回
      if (st.payloadMesh) {
        if (st.payload) {
          const dir = Math.abs(st.cur.fork) > 0.02 ? Math.sign(st.cur.fork) : st.payload.side;
          const ratio = Math.min(1, Math.abs(st.cur.fork) / 0.9);
          const px = st.cur.x;
          const py = st.cur.lift + CRANE_FORK_TOP_LOCAL * scaleY + PALLET_BOX.h / 2;
          const pz = st.cfg.z + dir * ratio * st.payload.rowOffset;
          payloadM.compose(payloadPos.set(px, py, pz), identityQ, payloadScale.set(1, 1, 1));
          st.payloadMesh.matrix.copy(payloadM);
          st.payloadMesh.visible = true;
        } else {
          st.payloadMesh.visible = false;
        }
      }
    }
    for (const rig of craneRigs.values()) rig.commit();

    // 机械臂
    const armsVisible = armsGroup.visible;
    let armUpdated = false;
    for (const st of arms.values()) {
      const tt = armT.get(st.cfg.id);
      st.hasTelemetry = !!tt;
      let raw: number;
      if (tt) {
        st.state = tt.state;
        raw = tt.phase;
        if (raw < st.lastRaw - 0.5) st.offset += 1;
        st.lastRaw = raw;
        const target = raw + st.offset + st.idxOffset;
        st.curPhase += (target - st.curPhase) * kA;
      } else {
        // 电控暂无机械臂点表：没有遥测时不播放演示循环、不伪造运行状态；保持静态姿态。
        raw = st.curPhase;
      }
      // 3F 以外视角实例化机械臂整组不可见：相位继续推进，但跳过矩阵写入
      if (st.rig && !armsVisible) continue;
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
          tmpQ.setFromAxisAngle(j.axis === 'x' ? axisX : j.axis === 'y' ? upAxis : axisZ, delta);
          if (j.node >= 0) {
            tmpQ2.copy(j.base).multiply(tmpQ);
            j.local.compose(j.pos, tmpQ2, j.scale);
          } else if (j.obj) {
            j.obj.quaternion.copy(j.base).multiply(tmpQ);
          }
        }
      } else {
        for (const j of st.joints) {
          const delta = Math.sin(s * j.speed + j.phase) * j.amp;
          tmpQ.setFromAxisAngle(j.axis === 'x' ? axisX : j.axis === 'y' ? upAxis : axisZ, delta);
          if (j.obj) j.obj.quaternion.copy(j.base).multiply(tmpQ);
        }
      }
      if (st.rig) {
        // 根矩阵：位置 + 面向输送线（绕 Y +90°）
        st.rootM.compose(tmpP.set(st.cfg.x, st.cfg.y, st.cfg.z), armRootQ, tmpS.set(1, 1, 1));
        st.rig.setInstance(st.rigIndex, st.rootM, (n) => {
          const j = st.jointByNode.get(n);
          return j ? j.local : null;
        });
        armUpdated = true;
      }
    }
    if (armRig && armUpdated) armRig.commit();

    // AGV
    for (const grp of agvGroups) {
      // 隐藏楼层不更新（省 CPU 与实例矩阵上传）
      if (!floorGroups[grp.floor].visible) continue;
      if (grp.glbGroup && grp.lowGroup && cameraPos) {
        // 同一楼层+车型可能横跨多个区域（如 3F E10TH 在缠膜机旁、C10 在入库线北端与后道车间东端）。
        // 若按批次平均中心切换 LOD，镜头贴近其中一台时仍可能只看到远景代理盒。
        // 改用“离镜头最近的一台”为整个实例批次切高/低模。
        let dist = Infinity;
        for (const st of grp.states) {
          const dx = cameraPos.x - st.cur.x;
          const dy = cameraPos.y - st.cur.y;
          const dz = cameraPos.z - st.cur.z;
          const d = Math.hypot(dx, dy, dz);
          if (d < dist) dist = d;
        }
        // 1F/2F 的 AGV 在总览里也保留高模（这是主角资产）；3F 仅在拉近到码垛区时启用
        // 远距离统一轻量 LOD：总览/大场景先保帧率，近景（1F 接驳、2F 拣选、3F 码垛）再切高模。
        const useGlb = dist < (grp.center.y >= 11 ? 72 : 64);
        grp.glbGroup.visible = useGlb;
        grp.lowGroup.visible = !useGlb;
        if (grp.labels) grp.labels.visible = useGlb;
      }
      const useGlb = grp.glbGroup ? grp.glbGroup.visible : true;
      const lodSwitched = grp.lastGlb !== useGlb;
      grp.lastGlb = useGlb;
      let moving = false;
      let changed = grp.dirty || lodSwitched;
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
        const dx = st.target.x - st.cur.x;
        const dz = st.target.z - st.cur.z;
        const dyv = st.target.y - st.cur.y;
        let dy = st.target.yaw - st.cur.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        if (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4 || Math.abs(dyv) > 1e-4 || Math.abs(dy) > 1e-4) changed = true;
        st.cur.x += dx * kAgv;
        st.cur.z += dz * kAgv;
        st.cur.y += dyv * kAgv;
        st.cur.yaw += dy * kAgv;
      }
      grp.moving = moving;
      if (!changed) continue; // 全部静止且 LOD 未切换：跳过矩阵重写与缓冲上传
      grp.dirty = false;
      for (let i = 0; i < grp.states.length; i++) {
        const st = grp.states[i];
        tmpP.set(st.cur.x, st.cur.y, st.cur.z);
        tmpQ.setFromAxisAngle(upAxis, st.cur.yaw);
        tmpS.set(1, 1, 1);
        rootM.compose(tmpP, tmpQ, tmpS);
        if (useGlb) {
          for (const part of grp.parts) {
            partM.multiplyMatrices(rootM, part.local);
            part.mesh.setMatrixAt(i, partM);
          }
        } else {
          for (const part of grp.lowParts) {
            partM.multiplyMatrices(rootM, part.local);
            part.mesh.setMatrixAt(i, partM);
          }
        }
        for (const part of grp.proxyParts) {
          partM.multiplyMatrices(rootM, part.local);
          part.mesh.setMatrixAt(i, partM);
        }
      }
      if (useGlb) {
        for (const part of grp.parts) part.mesh.instanceMatrix.needsUpdate = true;
        if (grp.labels) updateAgvLabels(grp.labels, grp.states);
      } else {
        for (const part of grp.lowParts) part.mesh.instanceMatrix.needsUpdate = true;
      }
      for (const part of grp.proxyParts) part.mesh.instanceMatrix.needsUpdate = true;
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

  return { group, floorGroups, pickables, cranes, arms, agvs, agvGroups, getAnchor, update, drainCraneRackOps };
}
