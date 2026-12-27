import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { SceneMaterials } from './materials';
import type { SceneTextures } from './textures';
import type { Conveyor, SiteLayout } from './types';

/**
 * 现场双链托盘输送机（HENGAN 重庆三期 1F ASRS 靠货架带）重建。
 *
 * 依据：现场照片（红色塑料托盘堆垛、蓝色花纹钢板台面、双排链道、端部链轮、
 * 中置蜗轮蜗杆减速电机 + 双黄护垫）与两段巡检视频逐帧取景。
 *
 * 与旧模型的差别（旧模型是"整张皮带 + 细高支腿 + 悬浮黄条"）：
 *   1. 台面改为**满宽蓝色花纹钢板**（现场是花纹钢板，不是皮带）；链条只是两侧沟槽里的两条链；
 *   2. 侧梁改为**深腹蓝色槽形梁**（0.30 m 高），紧贴地面短支腿 + 调试地脚 —— 现场是重型机架，不是细高腿；
 *   3. 链道两端**外露链轮 + 轴承座支架**，链节绕轮缠绕；链节分内外链板两种，交替排布；
 *   4. 驱动单元改为**台面凹槽内的卧式减速电机**（电机筒 + 蜗轮箱 + 风扇罩 + 接线盒 + 黑色电缆环），
 *      凹槽两侧一对黄色护垫，凹槽边缘镀锌压板带螺栓 —— 与照片逐项对应；
 *   5. 取消两侧悬浮黄护栏（现场没有），改为端部光电支架与镀锌过渡压条。
 */

interface MatrixSpec {
  p: [number, number, number];
  s: [number, number, number];
  yaw?: number;
  /** 绕局部 Z 轴的滚转（链节绕过端部链轮时用）；先滚转再次偏航，顺序为 YXZ */
  roll?: number;
  /** 该实例归属的逻辑设备 id（逐实例映射，长度必须与 specs 一致） */
  dev?: string;
}

interface ConveyorBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  /** 可被射线拾取的实例网格；instanceDevices[i] 是逻辑设备 id */
  pickables: { mesh: THREE.InstancedMesh; instanceDevices: string[] }[];
  update: (t: number, dt: number, running: boolean | Partial<Record<FloorId, boolean>>) => void;
  /**
   * 3F 整线告警染色（CP32/CP33/CP34）：任一 P/R 设备 isAbnormal → 3F 整条线报红。
   * P/R → CV3F 段的逐段映射未提供，按用户确认的口径“整线报红”，3F 全部段一起染。
   * alarm=true 时叠加红色自发光/色调；false 时恢复原材质。
   */
  setLineAlarm: (alarm: boolean) => void;
}

/* ------------------------------- 剖面常量 ------------------------------- */
// 各段沿宽度方向的占位（从外缘往里）：侧梁 95 mm、链道沟槽 105 mm、镀锌压条 30 mm，其余为台面。
const BEAM_Z = 0.095;
const GUTTER_Z = 0.105;
const KERB_Z = 0.03;
const EDGE_Z = BEAM_Z + GUTTER_Z + KERB_Z; // 0.23 m
const BEAM_H = 0.3;
const DECK_T = 0.022;
const CHAIN_W = 0.058;
/** 链板高度（竖直方向）：2.5" 滚子链链板高约 30 mm */
const CHAIN_H = 0.03;
/** 链板厚度（横向），现场是 5 mm 冲压钢板 */
const PLATE_T = 0.006;
/** 滚子直径/长度：现场滚子直径约 17 mm */
const ROLLER_R = 0.0085;
const ROLLER_L = 0.029;
/** 现场链节节距约 63.5 mm（2.5"），链板比节距略长，串起来才连贯。 */
const LINK_PITCH = 0.0635;
/** 链条顶面比台面高 12 mm：托盘压在链上，不是压在台面上。 */
const CHAIN_LIFT = 0.014;
const SPROCKET_R = 0.052;

function buildInstanced(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  specs: MatrixSpec[],
  opts: { cast?: boolean; receive?: boolean; name?: string } = {},
): THREE.InstancedMesh | null {
  if (!specs.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, specs.length);
  mesh.name = opts.name ?? '';
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  const dummy = new THREE.Object3D();
  specs.forEach((s, i) => {
    dummy.position.set(s.p[0], s.p[1], s.p[2]);
    dummy.rotation.set(0, s.yaw ?? 0, s.roll ?? 0, 'YXZ');
    dummy.scale.set(s.s[0], s.s[1], s.s[2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
  return mesh;
}

function composeLocal(
  c: Conveyor,
  local: [number, number, number],
  size: [number, number, number],
  yawOffset = 0,
  dev = '',
  roll = 0,
): MatrixSpec {
  // 局部 X 沿输送方向，局部 Z 为宽度方向；yaw 为绕 Y 旋转
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  const lx = local[0];
  const lz = local[2];
  return {
    p: [c.x + lx * cos + lz * sin, c.y + local[1], c.z - lx * sin + lz * cos],
    s: size,
    yaw: c.yaw + yawOffset,
    roll,
    dev,
  };
}

/**
 * 链轮几何：13 齿，齿顶比节圆高 12%、齿根低 12%，
 * 沿 Z 拉伸后作为 InstancedMesh 的共享几何（一次建好，192 个实例复用）。
 */
function sprocketGeometry(r: number, teeth: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const n = teeth * 2;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = i % 2 === 0 ? r * 1.14 : r * 0.86;
    const x = Math.cos(a) * rr;
    const y = Math.sin(a) * rr;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.translate(0, 0, -thickness / 2);
  return geo;
}

/** 逐实例逻辑设备映射：每个实例（台面/侧梁/链板/支腿/链轮…）都必须拿到自己的设备 id，
 *  否则点击该实例会解析不到设备而穿透到后面的模型（表现为“点 A 选中 B”）。 */
function devicesOf(specs: MatrixSpec[]): string[] {
  return specs.map((s) => s.dev ?? '');
}

/**
 * 花纹钢板台面按实际尺寸分组：贴图 1 m 见方，
 * 用 material.map.repeat 把花纹还原到真实密度（每米 9 格菱纹）。
 */
function deckMaterial(
  mats: SceneMaterials,
  key: string,
  length: number,
  width: number,
  cache: Map<string, THREE.MeshStandardMaterial>,
): THREE.MeshStandardMaterial {
  const rounded = `${length.toFixed(2)}x${width.toFixed(2)}`;
  const hit = cache.get(rounded);
  if (hit) return hit;
  const mat = mats.convDeck.clone();
  const map = mat.map?.clone() ?? null;
  if (map) {
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(Math.max(0.5, length), Math.max(0.5, width));
    map.anisotropy = 8;
    map.needsUpdate = true;
    mat.map = map;
  }
  const rough = mat.roughnessMap?.clone() ?? null;
  if (rough) {
    rough.wrapS = rough.wrapT = THREE.RepeatWrapping;
    rough.repeat.set(Math.max(0.5, length), Math.max(0.5, width));
    rough.needsUpdate = true;
    mat.roughnessMap = rough;
  }
  const normal = mat.normalMap?.clone() ?? null;
  if (normal) {
    normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
    normal.repeat.set(Math.max(0.5, length), Math.max(0.5, width));
    normal.needsUpdate = true;
    mat.normalMap = normal;
  }
  mat.name = `convDeck-${key}-${rounded}`;
  mat.needsUpdate = true;
  cache.set(rounded, mat);
  return mat;
}

export function buildConveyors(
  layout: SiteLayout,
  mats: SceneMaterials,
  tex: SceneTextures,
  deviceLocations: { id: string; floor: FloorId; x: number; z: number }[],
): ConveyorBuild {
  const group = new THREE.Group();
  group.name = 'conveyors';
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[f].name = `conveyors-${f}`;
    group.add(floorGroups[f]);
  }
  const pickables: { mesh: THREE.InstancedMesh; instanceDevices: string[] }[] = [];

  void tex; // 台面已改用真实花纹钢板贴图；旧皮带贴图不再参与输送线

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  // 链轮/电机筒：圆柱轴线转到局部 Z（横向），与现场横向安装一致
  const cylZ = new THREE.CylinderGeometry(1, 1, 1, 20);
  cylZ.rotateX(Math.PI / 2);
  // 地脚/螺栓：轴线沿 Y
  const cylY = new THREE.CylinderGeometry(1, 1, 1, 12);
  // 电缆弯曲段：半圆环
  const cableGeo = new THREE.TorusGeometry(1, 0.09, 6, 16, Math.PI);
  // 链轮：13 齿的齿盘（单位半径/单位厚，靠实例 scale 缩到实际尺寸）
  const sprocketGeo = sprocketGeometry(1, 13, 1);

  const deckMats = new Map<string, THREE.MeshStandardMaterial>();
  /** 链轮转速相位：update() 里逐实例写回；按楼层独立（1F/2F/3F 运行态可不同） */
  const sprocketState: { specs: MatrixSpec[]; mesh: THREE.InstancedMesh | null; floor: FloorId; phase: number }[] = [];
  /** 各楼层已建实例网格：用于 3F 整线告警染色（setLineAlarm） */
  const floorMeshes: Record<FloorId, THREE.InstancedMesh[]> = { '1F': [], '2F': [], '3F': [] };
  /** 告警材质缓存（按原材质 uuid）：只用于 3F 整线告警，不改共享 mats */
  const alarmMatCache = new Map<string, THREE.MeshStandardMaterial>();
  const alarmMatFor = (base: THREE.Material): THREE.Material => {
    const hit = alarmMatCache.get(base.uuid);
    if (hit) return hit;
    const mat = (base as THREE.MeshStandardMaterial).clone() as THREE.MeshStandardMaterial;
    mat.name = `${base.name || 'conv'}-line-alarm`;
    mat.color = new THREE.Color('#c0392b');
    mat.emissive = new THREE.Color('#7a1414');
    mat.emissiveIntensity = 0.85;
    mat.roughness = Math.max(0.35, mat.roughness ?? 0.5);
    mat.needsUpdate = true;
    alarmMatCache.set(base.uuid, mat);
    return mat;
  };
  let lineAlarm = false;

  for (const floor of ['1F', '2F', '3F'] as FloorId[]) {
    const g = floorGroups[floor];
    const items = layout.conveyors.filter((c) => c.floor === floor);
    const candidates = deviceLocations.filter((d) => d.floor === floor);
    const logical = (c: Conveyor): string => {
      if (!candidates.length) return '';
      let best: { id: string; d: number } | null = null;
      for (const d of candidates) {
        const dist = Math.hypot(d.x - c.x, d.z - c.z);
        if (!best || dist < best.d) best = { id: d.id, d: dist };
      }
      return best?.id ?? '';
    };
    const addPick = (mesh: THREE.InstancedMesh | null, specs: MatrixSpec[]) => {
      if (!mesh) return;
      mesh.userData.kind = 'conveyor';
      pickables.push({ mesh, instanceDevices: devicesOf(specs) });
    };

    /* -------------------------- 实例容器（逐楼层共用） -------------------------- */
    const sideBeams: MatrixSpec[] = [];
    const beamFlanges: MatrixSpec[] = [];
    const beamBolts: MatrixSpec[] = [];
    const gutterFloors: MatrixSpec[] = [];
    const kerbs: MatrixSpec[] = [];
    const crossMembers: MatrixSpec[] = [];
    const deckRibs: MatrixSpec[] = [];
    const endPlates: MatrixSpec[] = [];
    const jointStrips: MatrixSpec[] = [];
    const legs: MatrixSpec[] = [];
    const feet: MatrixSpec[] = [];
    const footPlates: MatrixSpec[] = [];
    const chainOuter: MatrixSpec[] = [];
    const chainInner: MatrixSpec[] = [];
    const chainRollers: MatrixSpec[] = [];
    const chainPins: MatrixSpec[] = [];
    const chainWrap: MatrixSpec[] = [];
    const sprockets: MatrixSpec[] = [];
    const sprocketHubs: MatrixSpec[] = [];
    const bearingPlates: MatrixSpec[] = [];
    const motorBodies: MatrixSpec[] = [];
    const gearboxes: MatrixSpec[] = [];
    const fanCowls: MatrixSpec[] = [];
    const terminalBoxes: MatrixSpec[] = [];
    const cables: MatrixSpec[] = [];
    const yellowPads: MatrixSpec[] = [];
    const coverPlates: MatrixSpec[] = [];
    const coverBolts: MatrixSpec[] = [];
    const sensorRods: MatrixSpec[] = [];
    const sensorHeads: MatrixSpec[] = [];
    const sensorLenses: MatrixSpec[] = [];
    const deckBySize = new Map<string, { specs: MatrixSpec[]; L: number; w: number }>();
    const cartonsBlue: MatrixSpec[] = [];
    const cartonsGold: MatrixSpec[] = [];
    const cartonsKraft: MatrixSpec[] = [];

    const pushDeck = (spec: MatrixSpec, L: number, w: number) => {
      const key = `${L.toFixed(2)}x${w.toFixed(2)}`;
      let bucket = deckBySize.get(key);
      if (!bucket) {
        bucket = { specs: [], L, w };
        deckBySize.set(key, bucket);
      }
      bucket.specs.push(spec);
    };

    for (let idx = 0; idx < items.length; idx++) {
      const c = items[idx];
      const dev = logical(c);
      const full = c.template === 'murata'; // 靠货架带：完整驱动站与细节
      const L = c.length;
      const w = c.width;
      const h = c.deckHeight; // 台面上表面标高

      const faceZ = w / 2;
      const beamZ = faceZ - BEAM_Z / 2; // 侧梁中心
      const chainZ = faceZ - BEAM_Z - GUTTER_Z / 2; // 链道中心
      const kerbZ = faceZ - BEAM_Z - GUTTER_Z - KERB_Z / 2; // 镀锌压条中心
      const deckHalf = faceZ - EDGE_Z;
      const deckW = 2 * deckHalf;
      const beamTop = h + 0.016;
      const beamCY = beamTop - BEAM_H / 2;
      const sprocketX = L / 2 - 0.048;

      /* ---- 1. 蓝色花纹钢板台面（驱动站处断开，形成电机凹槽） ---- */
      // 凹槽只出现在 1.7 m 以上的驱动单元上；1.12 m 的过渡单元台面是整张的。
      const recLen = full && L >= 1.7 ? Math.min(0.95, L * 0.52) : 0;
      // 现场照片（z_pitwide / z_rot）：凹槽几乎占满台面全宽，两侧只剩一条窄边唇，
      // 所以 pitHalf 贴着 deckHalf；凹槽两端（沿输送方向）各立一块黄色护垫，不是两侧长条。
      const pitHalf = recLen > 0.1 ? Math.max(0.2, deckHalf - 0.03) : 0;
      const sideStripW = deckHalf - pitHalf;
      if (recLen > 0.1) {
        const segLen = (L - recLen) / 2;
        pushDeck(composeLocal(c, [-(recLen / 2 + segLen / 2), h - DECK_T / 2, 0], [segLen, DECK_T, deckW], 0, dev), segLen, deckW);
        pushDeck(composeLocal(c, [recLen / 2 + segLen / 2, h - DECK_T / 2, 0], [segLen, DECK_T, deckW], 0, dev), segLen, deckW);
        // 凹槽两侧的窄台面带
        for (const sz of [-1, 1]) {
          pushDeck(
            composeLocal(c, [0, h - DECK_T / 2, sz * (pitHalf + sideStripW / 2)], [recLen, DECK_T, sideStripW], 0, dev),
            recLen,
            sideStripW,
          );
        }
      } else {
        pushDeck(composeLocal(c, [0, h - DECK_T / 2, 0], [L - 0.01, DECK_T, deckW], 0, dev), L - 0.01, deckW);
      }
      // 台面横向压筋：现场台面是折弯成型的板，每 ~0.45 m 一道浅横筋，
      // 低机位掠射光下能看到一圈亮边 —— 这是"蓝漆铁板"最重要的近景特征。
      if (full) {
        const nRib = Math.max(1, Math.round(L / 0.42));
        for (let k = 0; k < nRib; k++) {
          const rx = -L / 2 + ((k + 0.5) * L) / nRib;
          if (recLen > 0.1 && Math.abs(rx) < recLen / 2 + 0.06) continue;
          // 折弯筋：只有 6 mm 高、30 mm 宽的浅折边，不能做成一条横贯的亮带
          deckRibs.push(composeLocal(c, [rx, h + 0.002, 0], [0.03, 0.007, deckW - 0.01], 0, dev));
        }
      }

      /* ---- 2. 深腹侧梁 + 上翼板 + 外露螺栓带 ---- */
      for (const sz of [-1, 1]) {
        const z = sz * beamZ;
        sideBeams.push(composeLocal(c, [0, beamCY, z], [L - 0.012, BEAM_H, BEAM_Z], 0, dev));
        beamFlanges.push(composeLocal(c, [0, beamTop - 0.007, z], [L - 0.008, 0.014, BEAM_Z + 0.024], 0, dev));
        // 现场侧梁外立面整排 M8 螺栓头（每 ~0.3 m 一颗）
        const n = Math.max(3, Math.floor((L - 0.16) / 0.3));
        for (let k = 0; k <= n; k++) {
          const bx = -L / 2 + 0.08 + (k * (L - 0.16)) / n;
          beamBolts.push(composeLocal(c, [bx, h - 0.055, sz * (faceZ + 0.004)], [0.022, 0.012, 0.022], 0, dev));
          if (full) beamBolts.push(composeLocal(c, [bx, h - 0.215, sz * (faceZ + 0.004)], [0.022, 0.012, 0.022], 0, dev));
        }
      }

      /* ---- 3. 链道沟槽底板（暗色）+ 内侧镀锌压条 ---- */
      for (const sz of [-1, 1]) {
        const z = sz * chainZ;
        gutterFloors.push(composeLocal(c, [0, h - 0.052, z], [L - 0.02, 0.03, GUTTER_Z], 0, dev));
        // 压条只比沟槽高一点，不能做成亮白边框：现场是一条被漆雾罩住的镀锌扁钢
        kerbs.push(composeLocal(c, [0, h - 0.026, sz * kerbZ], [L - 0.016, 0.036, KERB_Z], 0, dev));
      }

      /* ---- 4. 端部封板 / 单元对接镀锌压条 ---- */
      for (const sx of [-1, 1]) {
        endPlates.push(composeLocal(c, [sx * (L / 2 - 0.012), beamCY, 0], [0.024, BEAM_H - 0.02, w - 2 * KERB_Z], 0, dev));
        jointStrips.push(composeLocal(c, [sx * (L / 2 - 0.03), h + 0.004, 0], [0.05, 0.008, deckW + 0.02], 0, dev));
      }

      /* ---- 5. 横向加强撑（每 ~0.6 m 一道） ---- */
      if (full) {
        const nCross = Math.max(2, Math.round(L / 0.62));
        for (let k = 1; k < nCross; k++) {
          const cx = -L / 2 + (k * L) / nCross;
          if (recLen > 0.1 && Math.abs(cx) < recLen / 2 + 0.05) continue;
          crossMembers.push(composeLocal(c, [cx, h - DECK_T - 0.055, 0], [0.06, 0.1, deckW - 0.02], 0, dev));
        }
      }

      /* ---- 6. 链条：标准滚子链（内外链板 + 滚子 + 销轴）+ 两端绕轮 ----
       * 现场是两条 2.5" 滚子链，不是"链板平铺"：
       *   · 链板是**立着的薄钢板**（高 30 mm、厚 6 mm），分列链条两侧；
       *   · 内链板之间夹着一颗滚子（∅17 mm），滚子比链板更亮；
       *   · 销轴两端各露一个磨亮的轴头 —— 近景里链条的"节奏"全靠这排亮点。 */
      const runFirst = -L / 2 + 0.042;
      const runLast = L / 2 - 0.042;
      const nLinks = Math.max(3, Math.round((runLast - runFirst) / LINK_PITCH) + 1);
      const pitch = (runLast - runFirst) / Math.max(1, nLinks - 1);
      const chainY = h + CHAIN_LIFT - CHAIN_H / 2;
      const plateOuter = CHAIN_W / 2 - PLATE_T / 2;
      const plateInner = CHAIN_W / 2 - PLATE_T * 1.9;
      for (const sz of [-1, 1]) {
        const z = sz * chainZ;
        for (let k = 0; k < nLinks; k++) {
          const lx = runFirst + k * pitch;
          if (k % 2 === 0) {
            // 外链板：两块薄板夹在链条两侧，跨两个节距
            for (const pz of [-1, 1]) {
              chainOuter.push(composeLocal(c, [lx, chainY, z + pz * plateOuter], [pitch * 1.02, CHAIN_H, PLATE_T], 0, dev));
            }
            // 销轴头（外链板外侧露出的轴端）
            for (const pz of [-1, 1]) {
              chainPins.push(
                composeLocal(c, [lx, chainY, z + pz * (plateOuter + PLATE_T * 0.6)], [0.0045, 0.0045, 0.004], 0, dev, Math.PI / 2),
              );
            }
          } else {
            // 内链板：比外板矮一点、靠里一点
            for (const pz of [-1, 1]) {
              chainInner.push(composeLocal(c, [lx, chainY + 0.001, z + pz * plateInner], [pitch * 0.86, CHAIN_H * 0.88, PLATE_T], 0, dev));
            }
            // 滚子：横穿链条的圆柱（轴线 Z）
            chainRollers.push(composeLocal(c, [lx, chainY - 0.002, z], [ROLLER_R, ROLLER_R, ROLLER_L], 0, dev));
            // 滚子两侧的内链板销孔/轴套
            for (const pz of [-1, 1]) {
              chainPins.push(
                composeLocal(c, [lx, chainY, z + pz * (plateInner + PLATE_T * 1.2)], [0.0055, 0.0055, 0.0035], 0, dev, Math.PI / 2),
              );
            }
          }
        }
        // 端部链轮 + 轴承座 + 绕轮链节
        for (const sx of [-1, 1]) {
          const sxPos = sx * sprocketX;
          const spY = h - 0.038;
          sprockets.push(composeLocal(c, [sxPos, spY, z], [SPROCKET_R, SPROCKET_R, CHAIN_W * 0.92], 0, dev));
          sprocketHubs.push(composeLocal(c, [sxPos, spY, z], [SPROCKET_R * 0.3, SPROCKET_R * 0.3, CHAIN_W * 1.5], 0, dev));
          if (full) {
            // 轴承座支架：贴在侧梁外立面上的两块夹板
            for (const szz of [-1, 1]) {
              bearingPlates.push(
                composeLocal(c, [sxPos, h - 0.062, z + szz * (CHAIN_W / 2 + 0.012)], [0.13, 0.13, 0.02], 0, dev),
              );
            }
          }
          // 链绕过链轮的半圈（5 段近似）：链节本身要随轮面滚转，
          // 只改 yaw 会让链节保持水平姿态、在弧顶上"摆"成一片扇形。
          for (let k = 0; k < 7; k++) {
            const ang = Math.PI * (0.08 + (0.84 * k) / 6);
            const rr = SPROCKET_R + CHAIN_H * 0.5;
            const px = sxPos + sx * Math.cos(ang) * rr;
            const py = spY - Math.sin(ang) * rr;
            chainWrap.push(composeLocal(c, [px, py, z], [pitch * 0.98, CHAIN_H * 0.92, CHAIN_W * 0.86], 0, dev, sx * (Math.PI / 2 - ang)));
          }
        }
      }

      /* ---- 7. 驱动站：凹槽内的卧式蜗轮蜗杆减速电机 ----
       * 现场（照片 z_rot / c_b4）：台面中央挖一个约 0.85×0.55 m 的矩形凹槽，
       * 槽底比台面低约 0.19 m；电机横卧在槽里，轴向**沿输送方向**，
       * 一端是带散热筋的电机筒、另一端是蜗轮箱，蜗轮箱上再压一个接线盒，
       * 一根黑色电缆从接线盒绕半圈落回槽底。凹槽**沿输送方向的两端**各立一块黄色
       * 聚氨酯护垫（顶面高出台面约 85 mm，兼作端壁），凹槽两端的台面接缝上是带一排
       * 螺栓的镀锌压板。 */
      if (full && recLen > 0.1) {
        const floorY = h - 0.19; // 凹槽底板标高
        const my = floorY + 0.098; // 电机轴线标高
        // 凹槽底板（低于台面 0.19 m）+ 两侧挡板（凹槽几乎占满台面宽度，只留窄边唇）
        pushDeck(composeLocal(c, [0, floorY - DECK_T / 2, 0], [recLen - 0.016, DECK_T, pitHalf * 2], 0, dev), recLen - 0.016, pitHalf * 2);
        for (const sz of [-1, 1]) {
          gutterFloors.push(composeLocal(c, [0, floorY + 0.085, sz * (pitHalf - 0.008)], [recLen - 0.016, 0.17, 0.016], 0, dev));
        }
        for (const sx of [-1, 1]) {
          gutterFloors.push(
            composeLocal(c, [sx * (recLen / 2 - 0.008), floorY + 0.085, 0], [0.016, 0.17, pitHalf * 2], 0, dev),
          );
        }
        // 电机：整台机组要占满凹槽长度的大半（照片里电机+蜗轮箱几乎顶到两块护垫），
        // 轴线沿输送方向；cylZ 的轴在局部 Z，yaw=+90° 后尺寸按 [半径,半径,长度] 给。
        const mAz = 0.004;
        motorBodies.push(composeLocal(c, [-0.08, my, mAz], [0.084, 0.084, 0.3], 0, dev, Math.PI / 2));
        motorBodies.push(composeLocal(c, [-0.255, my, mAz], [0.092, 0.092, 0.038], 0, dev, Math.PI / 2));
        fanCowls.push(composeLocal(c, [-0.288, my, mAz], [0.088, 0.088, 0.06], 0, dev, Math.PI / 2));
        // 蜗轮箱：方形箱体 + 顶盖（顶面必须留在台面以下，现场是低矮的卧式机组）
        gearboxes.push(composeLocal(c, [0.15, my - 0.006, mAz], [0.2, 0.175, 0.2], 0, dev));
        gearboxes.push(composeLocal(c, [0.15, my + 0.084, mAz], [0.186, 0.014, 0.186], 0, dev));
        // 接线盒：挂在蜗轮箱靠光电侧的立面上
        terminalBoxes.push(composeLocal(c, [0.15, my + 0.005, mAz - 0.122], [0.1, 0.085, 0.05], 0, dev));
        // 黑色电缆：从接线盒绕半圈落到槽底（半圆环，开口朝下）
        cables.push(composeLocal(c, [0.235, my + 0.005, mAz - 0.085], [0.11, 0.11, 0.11], 0, dev, Math.PI));
        // 机组底脚：两条垫在电机/蜗轮箱下面的灰铸铁脚
        for (const fx of [-0.16, 0.13]) {
          gearboxes.push(composeLocal(c, [fx, floorY + 0.012, mAz], [0.1, 0.024, 0.22], 0, dev));
        }
        // 凹槽两端的镀锌压板 + 一排螺栓：压板躺在凹槽外的台面上（照片里就是台面上的
        // 那条亮银色带，螺栓头朝上排成一排）。
        for (const sx of [-1, 1]) {
          coverPlates.push(composeLocal(c, [sx * (recLen / 2 + 0.078), h + 0.007, 0], [0.15, 0.013, deckW - 0.03], 0, dev));
          for (let k = 0; k < 5; k++) {
            const bz = -deckW / 2 + 0.075 + (k * (deckW - 0.15)) / 4;
            coverBolts.push(composeLocal(c, [sx * (recLen / 2 + 0.078), h + 0.019, bz], [0.013, 0.013, 0.013], 0, dev));
          }
        }
        // 黄色聚氨酯护垫：立在凹槽**沿输送方向的两端**（照片 z_pitwide / z_rot 里两块黄块
        // 分居电机左右），长边横跨幅宽（略窄于槽口），顶面只比台面高约 60 mm，
        // 下面一段垂进凹槽当端壁。不是"沿台面两侧的长挡边"，也不是齐平台面的贴片。
        for (const sx of [-1, 1]) {
          const px = sx * (recLen / 2 - 0.085);
          // 主体：顶面 +60 mm，底面探进凹槽 100 mm
          yellowPads.push(composeLocal(c, [px, h - 0.02, 0], [0.17, 0.16, pitHalf * 2 * 0.95], 0, dev));
          // 顶沿一圈窄压边（现场是上沿略外翻、棱角被撞钝的聚氨酯块）
          yellowPads.push(composeLocal(c, [px, h + 0.048, 0], [0.155, 0.024, pitHalf * 2 * 0.88], 0, dev));
        }
        // 电机底下的两根槽钢底座（现场是蓝漆槽钢，和槽底同色）
        for (const bz of [-1, 1]) {
          gutterFloors.push(composeLocal(c, [0.0, floorY + 0.03, bz * 0.17], [0.5, 0.06, 0.055], 0, dev));
        }
      } else if (full) {
        // 短单元（1.12 m）：现场没有凹槽，减速机吊在台面下方的横梁上
        const my = h - 0.235;
        motorBodies.push(composeLocal(c, [-0.06, my, 0], [0.068, 0.068, 0.17], 0, dev, Math.PI / 2));
        fanCowls.push(composeLocal(c, [-0.16, my, 0], [0.072, 0.072, 0.044], 0, dev, Math.PI / 2));
        gearboxes.push(composeLocal(c, [0.075, my - 0.004, 0], [0.125, 0.135, 0.135], 0, dev));
        terminalBoxes.push(composeLocal(c, [0.075, my + 0.1, 0.01], [0.07, 0.045, 0.08], 0, dev));
      }

      /* ---- 8. 端部光电：不锈钢立杆 + 灰色光电头 ---- */
      if (full) {
        const sxSensor = (idx % 2 === 0 ? 1 : -1) * (L / 2 - 0.19);
        const szs = 1;
        sensorRods.push(composeLocal(c, [sxSensor, h + 0.12, szs * (faceZ - 0.028)], [0.018, 0.26, 0.018], 0, dev));
        sensorHeads.push(composeLocal(c, [sxSensor, h + 0.265, szs * (faceZ - 0.028)], [0.05, 0.075, 0.045], 0, dev));
        sensorLenses.push(composeLocal(c, [sxSensor - 0.026, h + 0.265, szs * (faceZ - 0.028)], [0.006, 0.028, 0.02], 0, dev));
      }

      /* ---- 9. 短支腿 + 调试地脚（现场机架贴近地面） ---- */
      const legTop = beamCY - BEAM_H / 2;
      const legH = Math.max(0.16, legTop - 0.045);
      for (const lx of [-(L / 2 - 0.27), L / 2 - 0.27]) {
        for (const sz of [-1, 1]) {
          const z = sz * beamZ;
          legs.push(composeLocal(c, [lx, legH / 2 + 0.03, z], [0.072, legH, 0.072], 0, dev));
          footPlates.push(composeLocal(c, [lx, 0.028, z], [0.11, 0.012, 0.11], 0, dev));
          feet.push(composeLocal(c, [lx, 0.018, z], [0.05, 0.036, 0.05], 0, dev));
        }
      }

      /* ---- 10. 通用段（2F/3F 拣选、入库线）上的成品箱 ---- */
      if (!full) {
        const shouldPlace = L >= 0.95 && w >= 0.8 && (c.zone === 'PICK' || c.zone === 'EAST' || c.zone === 'INBOUND') && idx % 13 === 4;
        if (shouldPlace) {
          const variant = idx % 3;
          const spec = composeLocal(c, [0, h + 0.03 + 0.21, 0.02], variant === 2 ? [0.56, 0.4, 0.46] : [0.5, 0.36, 0.44], (idx % 7) * 0.015, dev);
          if (variant === 0) cartonsBlue.push(spec);
          else if (variant === 1) cartonsGold.push(spec);
          else cartonsKraft.push(spec);
        }
      }
    }

    /* ------------------------------- 材质登记 ------------------------------- */
    const prefix = floor === '1F' ? 'murata' : 'conv';
    const nm = (part: string) => `${prefix}-${part}-${floor}`;

    // 台面：每档尺寸一个 InstancedMesh（各自独立 repeat，花纹按真实尺度铺开）
    for (const [key, bucket] of deckBySize) {
      const mat = deckMaterial(mats, key, bucket.L, bucket.w, deckMats);
      const mesh = buildInstanced(g, boxGeo, mat, bucket.specs, { name: nm(`deck-${key}`) });
      addPick(mesh, bucket.specs);
    }

    addPick(buildInstanced(g, boxGeo, mats.convBlue, sideBeams, { name: nm('side-beams') }), sideBeams);
    addPick(buildInstanced(g, boxGeo, mats.convBlue, beamFlanges, { name: nm('beam-flanges') }), beamFlanges);
    addPick(buildInstanced(g, cylY, mats.steelLight, beamBolts, { name: nm('beam-bolts'), cast: false }), beamBolts);
    addPick(buildInstanced(g, boxGeo, mats.convBlueDark, gutterFloors, { name: nm('gutter-floors') }), gutterFloors);
    addPick(buildInstanced(g, boxGeo, mats.convKerb, kerbs, { name: nm('kerbs') }), kerbs);
    addPick(buildInstanced(g, boxGeo, mats.convBlueDark, crossMembers, { name: nm('cross-members') }), crossMembers);
    addPick(buildInstanced(g, boxGeo, mats.convPaint, deckRibs, { name: nm('deck-ribs'), cast: false }), deckRibs);
    addPick(buildInstanced(g, boxGeo, mats.convBlue, endPlates, { name: nm('end-plates') }), endPlates);
    addPick(buildInstanced(g, boxGeo, mats.galvanized, jointStrips, { name: nm('joint-strips'), cast: false }), jointStrips);
    addPick(buildInstanced(g, boxGeo, mats.convBlue, legs, { name: nm('legs') }), legs);
    addPick(buildInstanced(g, boxGeo, mats.galvanized, footPlates, { name: nm('foot-plates'), cast: false }), footPlates);
    addPick(buildInstanced(g, cylY, mats.steelLight, feet, { name: nm('feet'), cast: false }), feet);
    addPick(buildInstanced(g, boxGeo, mats.chainSteel, chainOuter, { name: nm('chain-outer') }), chainOuter);
    addPick(buildInstanced(g, boxGeo, mats.chainSteel, chainInner, { name: nm('chain-inner') }), chainInner);
    addPick(buildInstanced(g, cylZ, mats.sprocketSteel, chainRollers, { name: nm('chain-rollers') }), chainRollers);
    addPick(buildInstanced(g, boxGeo, mats.sprocketSteel, chainPins, { name: nm('chain-pins'), cast: false }), chainPins);
    addPick(buildInstanced(g, boxGeo, mats.chainSteel, chainWrap, { name: nm('chain-wrap') }), chainWrap);
    const sprocketMesh = buildInstanced(g, sprocketGeo, mats.sprocketSteel, sprockets, { name: nm('sprockets') });
    addPick(sprocketMesh, sprockets);
    sprocketState.push({ specs: sprockets, mesh: sprocketMesh, floor, phase: 0 });
    addPick(buildInstanced(g, cylZ, mats.steelDark, sprocketHubs, { name: nm('sprocket-hubs'), cast: false }), sprocketHubs);
    addPick(buildInstanced(g, boxGeo, mats.convBlue, bearingPlates, { name: nm('bearing-plates') }), bearingPlates);
    addPick(buildInstanced(g, cylZ, mats.motorGray, motorBodies, { name: nm('motors') }), motorBodies);
    addPick(buildInstanced(g, boxGeo, mats.motorGray, gearboxes, { name: nm('gearboxes') }), gearboxes);
    addPick(buildInstanced(g, cylZ, mats.motorGray, fanCowls, { name: nm('fan-cowls'), cast: false }), fanCowls);
    addPick(buildInstanced(g, boxGeo, mats.structureDark, terminalBoxes, { name: nm('terminal-boxes') }), terminalBoxes);
    addPick(buildInstanced(g, cableGeo, mats.rubber, cables, { name: nm('cables'), cast: false }), cables);
    addPick(buildInstanced(g, boxGeo, mats.padYellow, yellowPads, { name: nm('yellow-pads') }), yellowPads);
    addPick(buildInstanced(g, boxGeo, mats.galvanized, coverPlates, { name: nm('cover-plates') }), coverPlates);
    addPick(buildInstanced(g, cylY, mats.steelLight, coverBolts, { name: nm('cover-bolts'), cast: false }), coverBolts);
    addPick(buildInstanced(g, boxGeo, mats.steelLight, sensorRods, { name: nm('sensor-rods'), cast: false }), sensorRods);
    addPick(buildInstanced(g, boxGeo, mats.structureDark, sensorHeads, { name: nm('sensors'), cast: false }), sensorHeads);
    addPick(buildInstanced(g, boxGeo, mats.glass, sensorLenses, { name: nm('sensor-lenses'), cast: false }), sensorLenses);

    // 成品箱（2F/3F 通用段）
    const placeCartons = (specs: MatrixSpec[], mat: THREE.Material, name: string) => {
      if (!specs.length) return;
      addPick(buildInstanced(g, boxGeo, mat, specs, { name: `${name}-${floor}` }), specs);
    };
    placeCartons(cartonsBlue, mats.boxTissueBlue, 'carton-blue');
    placeCartons(cartonsGold, mats.boxTissueGold, 'carton-gold');
    placeCartons(cartonsKraft, mats.boxKraft, 'carton-kraft');
  }

  /* ------------------------------- 动画 ------------------------------- */
  const dummy = new THREE.Object3D();
  const qYaw = new THREE.Quaternion();
  const qSpin = new THREE.Quaternion();
  const axisY = new THREE.Vector3(0, 1, 0);
  const axisZ = new THREE.Vector3(0, 0, 1);
  /** 3F 网格原始材质（整线告警染色时换回用） */
  let alarmMeshes: { mesh: THREE.InstancedMesh; base: THREE.Material | THREE.Material[] }[] | null = null;
  return {
    group,
    floorGroups,
    pickables,
    update(_t, dt, running) {
      // 链轮随运行状态转动：192 个实例/帧，写入代价可忽略；
      // 比旧版整张皮带滚动贴图更贴近现场（现场是链传动，没有皮带）。
      // running 支持布尔（全楼层）或按楼层 Partial<Record<FloorId, boolean>>；
      // 真实整块采集模式下输送机运行字典未提供 → 3F 默认不转（running=false），等现场确认后再接。
      const byFloor: Partial<Record<FloorId, boolean>> =
        typeof running === 'boolean' ? { '1F': running, '2F': running, '3F': running } : running;
      let changed = false;
      for (const entry of sprocketState) {
        if (!byFloor[entry.floor]) continue;
        const mesh = entry.mesh;
        if (!mesh) continue;
        const next = entry.phase + dt * 1.9;
        if (Math.abs(next - entry.phase) < 1e-4) continue;
        entry.phase = next % (Math.PI * 2);
        changed = true;
        for (let i = 0; i < entry.specs.length; i++) {
          const s = entry.specs[i];
          dummy.position.set(s.p[0], s.p[1], s.p[2]);
          qYaw.setFromAxisAngle(axisY, s.yaw ?? 0);
          qSpin.setFromAxisAngle(axisZ, entry.phase);
          dummy.quaternion.multiplyQuaternions(qYaw, qSpin);
          dummy.scale.set(s.s[0], s.s[1], s.s[2]);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
      }
      void changed;
    },
    setLineAlarm(alarm) {
      if (alarm === lineAlarm) return;
      lineAlarm = alarm;
      if (!alarmMeshes) {
        alarmMeshes = [];
        floorGroups['3F'].traverse((obj) => {
          const mesh = obj as THREE.InstancedMesh;
          if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) {
            alarmMeshes!.push({ mesh, base: mesh.material });
          }
        });
      }
      for (const item of alarmMeshes) {
        if (alarm) {
          item.mesh.material = Array.isArray(item.base)
            ? item.base.map((m) => alarmMatFor(m))
            : alarmMatFor(item.base);
        } else {
          item.mesh.material = item.base;
        }
      }
    },
  };
}
