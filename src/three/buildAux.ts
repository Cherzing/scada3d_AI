import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { SceneMaterials } from './materials';
import type { SceneTextures } from './textures';
import { makeStencilTexture } from './textures';
import type { AuxItem, SiteLayout, Wrapper } from './types';
import { addBox, addInstancedBoxes, type BoxSpec } from './buildHall';
import { mergeStaticMeshes } from './mergeStatic';

export interface AuxBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  pickables: THREE.Object3D[];
  update: (t: number, dt: number) => void;
}

const FLOOR_Y: Record<FloorId, number> = { '1F': 0, '2F': 6, '3F': 12 };

/** 按材质分桶的实例化盒收集器（每层每种材质合一个 InstancedMesh）。 */
class BoxBucket {
  private map = new Map<THREE.Material, BoxSpec[]>();
  add(mat: THREE.Material, p: [number, number, number], s: [number, number, number], o?: { ry?: number; rx?: number; rz?: number }) {
    let arr = this.map.get(mat);
    if (!arr) {
      arr = [];
      this.map.set(mat, arr);
    }
    arr.push({ p, s, ...o });
  }
  flush(parent: THREE.Group, name: string) {
    for (const [mat, specs] of this.map) {
      if (specs.length) addInstancedBoxes(parent, mat, specs, { name, cast: false, receive: true });
    }
  }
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

/**
 * 立体库详图配套设备（2026-12-25 起）：
 *  - 1F 西翼库前/库后区：19 个出库/空托盘接驳口、7 条 13.2m 链式线、9 条 14.2m 双排托盘线、
 *    离线整形 2、顶升移栽 6、过渡滚筒 3、Farseer 相机 18、空托盘垛 54、护栏/光栅 10、立柱/操作台 10、充电桩 16；
 *  - 2F/3F 端头：31 个低模占位框架（DWG 内为单矩形）、3F 充电桩 6、牙叉落地机 4、移栽 4；
 *  - 离线缠膜机 3 台（layout.wrappers，F1-WRAP1 / F2-WRAP1 / F3-WRAP1，转盘缓慢旋转）；
 *  - 1F 地面标注（成品出库口 / 空托盘入库口 / 空托盘跺）。
 * 全部走实例化盒合批，挂 floorGroups 以支持楼层过滤。
 */
export function buildAux(layout: SiteLayout, mats: SceneMaterials, _tex?: SceneTextures): AuxBuild {
  const group = new THREE.Group();
  group.name = 'aux';
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[f].name = `aux-${f}`;
    group.add(floorGroups[f]);
  }
  const pickables: THREE.Object3D[] = [];
  const turrets: { obj: THREE.Group; phase: number }[] = [];

  const buckets: Record<FloorId, BoxBucket> = { '1F': new BoxBucket(), '2F': new BoxBucket(), '3F': new BoxBucket() };
  const aux = layout.aux ?? [];

  /* ---------------- 配套设备（按 kind 生成低模） ---------------- */
  for (const it of aux) {
    const B = buckets[it.floor];
    const y0 = FLOOR_Y[it.floor];
    buildItem(B, mats, it, y0);
  }

  /* ---------------- 离线缠膜机（layout.wrappers） ---------------- */
  for (const w of layout.wrappers) buildWrapper(floorGroups[w.floor], mats, w, turrets, pickables);

  /* ---------------- 1F 地面标注（成品出库口 / 空托盘入库口 / 空托盘跺） ---------------- */
  const g1 = floorGroups['1F'];
  for (const label of layout.floorLabels) {
    if (label.floor !== '1F') continue;
    if (label.x < -18.1 || label.x > 151.2 || label.z < 34.4 || label.z > 122.1) continue; // 库外/图面注记不铺
    const t = makeStencilTexture(label.text, { width: 1024, height: 256, weight: 800, spacing: 12 });
    const mat = new THREE.MeshBasicMaterial({
      map: t,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      toneMapped: false,
      color: label.tone === 'amber' ? '#E7A94F' : label.tone === 'cyan' ? '#7AC8DC' : '#D8D2C5',
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(label.size * 4.2, label.size * 1.05), mat);
    plane.rotation.x = -Math.PI / 2;
    plane.rotation.z = -label.yaw;
    plane.position.set(label.x, y0For(label.floor) + 0.024, label.z);
    plane.renderOrder = 3;
    plane.name = 'aux-floor-label';
    g1.add(plane);
  }

  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    buckets[f].flush(floorGroups[f], `aux-${f}`);
    mergeStaticMeshes(floorGroups[f], {
      skip: (mesh) => {
        let p: THREE.Object3D | null = mesh.parent;
        while (p && p !== floorGroups[f]) {
          if (p.userData?.deviceId) return true;
          p = p.parent;
        }
        return false;
      },
    });
  }

  return {
    group,
    floorGroups,
    pickables,
    update(_t: number, dt: number) {
      for (const tt of turrets) tt.obj.rotation.y += dt * 0.18;
    },
  };
}

function y0For(floor: FloorId): number {
  return FLOOR_Y[floor];
}

/* ------------------------------------------------------------------ */
/* 各 kind 的低模几何                                                   */
/* ------------------------------------------------------------------ */

function buildItem(B: BoxBucket, mats: SceneMaterials, it: AuxItem, y0: number) {
  const { x, z, w, d } = it;
  const hw = w / 2;
  const hd = d / 2;
  switch (it.kind) {
    case 'station': {
      // 出库 / 空托盘入库接驳口：四腿 + 侧梁 + 台面 + 端部辊筒 + 减速电机
      const legX = hw - 0.14;
      const legZ = hd - 0.14;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        B.add(mats.steelDark, [x + sx * legX, y0 + 0.34, z + sz * legZ], [0.09, 0.68, 0.09]);
        B.add(mats.steelDark, [x + sx * legX, y0 + 0.02, z + sz * legZ], [0.16, 0.04, 0.16]);
      }
      B.add(mats.convBlue, [x, y0 + 0.64, z - hd + 0.06], [w, 0.14, 0.08]);
      B.add(mats.convBlue, [x, y0 + 0.64, z + hd - 0.06], [w, 0.14, 0.08]);
      B.add(mats.convDeck, [x, y0 + 0.7, z], [w - 0.14, 0.05, d - 0.2]);
      for (const sx of [-1, 1]) B.add(mats.galvanized, [x + sx * (hw - 0.12), y0 + 0.74, z], [0.1, 0.09, d - 0.24]);
      B.add(mats.motorGray, [x + hw - 0.16, y0 + 0.42, z], [0.24, 0.22, 0.22]);
      B.add(mats.safetyYellow, [x - hw + 0.06, y0 + 0.58, z], [0.05, 0.1, d - 0.12]);
      break;
    }
    case 'chain': {
      // 13.2 m 链式输送线（12 × 1.2 m 节）：侧梁 + 台面 + 双链 + 腿 + 两端驱动
      B.add(mats.convBlue, [x, y0 + 0.62, z - hd + 0.06], [w, 0.16, 0.1]);
      B.add(mats.convBlue, [x, y0 + 0.62, z + hd - 0.06], [w, 0.16, 0.1]);
      B.add(mats.convDeck, [x, y0 + 0.69, z], [w - 0.16, 0.05, d - 0.26]);
      for (const sz of [-1, 1]) B.add(mats.chainSteel, [x, y0 + 0.725, z + sz * 0.3], [w - 0.24, 0.035, 0.12]);
      const bays = Math.max(1, Math.round(w / 1.2));
      for (let i = 0; i <= bays; i++) {
        const px = x - hw + 0.18 + ((w - 0.36) * i) / bays;
        for (const sz of [-1, 1]) {
          B.add(mats.steelDark, [px, y0 + 0.31, z + sz * (hd - 0.16)], [0.08, 0.62, 0.08]);
          B.add(mats.steelDark, [px, y0 + 0.02, z + sz * (hd - 0.16)], [0.15, 0.04, 0.15]);
        }
      }
      for (const sx of [-1, 1]) {
        B.add(mats.convBlueDark, [x + sx * (hw - 0.02), y0 + 0.6, z], [0.16, 0.3, d - 0.1]);
        B.add(mats.motorGray, [x + sx * (hw - 0.22), y0 + 0.42, z + hd - 0.26], [0.24, 0.22, 0.22]);
      }
      break;
    }
    case 'palletLine': {
      // 14.2 m 双排托盘线：输送床 + 2×12 / 1×12 托盘位
      B.add(mats.convBlue, [x, y0 + 0.62, z - hd + 0.07], [w, 0.16, 0.12]);
      B.add(mats.convBlue, [x, y0 + 0.62, z + hd - 0.07], [w, 0.16, 0.12]);
      B.add(mats.convDeck, [x, y0 + 0.69, z], [w - 0.16, 0.05, d - 0.3]);
      const bays = Math.max(1, Math.round(w / 1.2));
      for (let i = 0; i <= bays; i++) {
        const px = x - hw + 0.2 + ((w - 0.4) * i) / bays;
        for (const sz of [-1, 1]) B.add(mats.steelDark, [px, y0 + 0.31, z + sz * (hd - 0.2)], [0.09, 0.62, 0.09]);
      }
      const rows = d >= 4 ? [-1.45, 1.45] : [0];
      const rnd = mulberry32(Math.floor(x * 31 + z * 17));
      for (const rz of rows) {
        for (let i = 0; i < bays; i++) {
          const px = x - hw + 0.65 + i * ((w - 1.3) / Math.max(1, bays - 1));
          const pz = z + rz;
          B.add(mats.wood, [px, y0 + 0.8, pz], [1.02, 0.14, 1.02]);
          if (rnd() < 0.72) {
            const h = 0.72 + rnd() * 0.2;
            B.add(mats.boxTissueBlue, [px, y0 + 0.87 + h / 2, pz], [0.92, h, 0.92]);
          }
        }
      }
      break;
    }
    case 'shaper': {
      // 离线整形机：底座 + 四立柱 + 顶框 + 压板 + 油缸
      B.add(mats.structureDark, [x, y0 + 0.06, z], [w, 0.12, d]);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        B.add(mats.steelDark, [x + sx * (hw - 0.14), y0 + 1.15, z + sz * (hd - 0.14)], [0.16, 2.2, 0.16]);
      }
      for (const sz of [-1, 1]) B.add(mats.steelDark, [x, y0 + 2.22, z + sz * (hd - 0.14)], [w, 0.16, 0.16]);
      for (const sx of [-1, 1]) B.add(mats.steelDark, [x + sx * (hw - 0.14), y0 + 2.22, z], [0.16, 0.16, d]);
      B.add(mats.steelLight, [x, y0 + 1.75, z], [w - 1.1, 0.12, d - 1.4]);
      B.add(mats.steelLight, [x, y0 + 1.55, z], [0.3, 0.5, 0.3]);
      B.add(mats.steelLight, [x, y0 + 2.45, z], [0.42, 0.4, 0.42]);
      B.add(mats.safetyYellow, [x, y0 + 1.2, z - hd + 0.02], [w - 0.4, 0.08, 0.04]);
      B.add(mats.safetyYellow, [x, y0 + 1.2, z + hd - 0.02], [w - 0.4, 0.08, 0.04]);
      B.add(mats.emissiveAmber, [x - hw + 0.14, y0 + 2.36, z - hd + 0.14], [0.09, 0.12, 0.09]);
      break;
    }
    case 'transfer': {
      // 顶升移栽：底座 + 顶板 + 移栽梁 + 电机
      B.add(mats.steelDark, [x, y0 + 0.1, z], [w - 0.04, 0.2, d - 0.04]);
      B.add(mats.galvanized, [x, y0 + 0.42, z], [w - 0.06, 0.05, d - 0.06]);
      for (const sz of [-1, 1]) B.add(mats.steelLight, [x, y0 + 0.47, z + sz * (d / 2 - 0.1)], [w - 0.12, 0.05, 0.06]);
      B.add(mats.motorGray, [x, y0 + 0.26, z + hd + 0.12], [0.22, 0.2, 0.2]);
      break;
    }
    case 'roller': {
      // 托盘过渡滚筒机（0.8 × 0.21）
      B.add(mats.convBlue, [x, y0 + 0.6, z - hd + 0.03], [w, 0.1, 0.04]);
      B.add(mats.convBlue, [x, y0 + 0.6, z + hd - 0.03], [w, 0.1, 0.04]);
      for (let i = 0; i < 4; i++) B.add(mats.galvanized, [x - hw + 0.12 + i * ((w - 0.24) / 3), y0 + 0.66, z], [0.08, 0.07, d - 0.06]);
      for (const sx of [-1, 1]) B.add(mats.steelDark, [x + sx * (hw - 0.08), y0 + 0.3, z], [0.07, 0.6, 0.07]);
      break;
    }
    case 'camera': {
      // Farseer 视觉相机：立柱 + 相机盒 + 镜头 + 底座
      B.add(mats.steelDark, [x, y0 + 0.03, z], [0.22, 0.06, 0.22]);
      B.add(mats.steelDark, [x, y0 + 0.9, z], [0.07, 1.8, 0.07]);
      B.add(mats.steelLight, [x, y0 + 1.86, z], [0.2, 0.14, 0.16]);
      B.add(mats.emissiveCool, [x + 0.11, y0 + 1.86, z], [0.03, 0.08, 0.08]);
      break;
    }
    case 'palletStack': {
      // 空托盘垛：8 片木托盘叠放（1.2 × 1.0）
      const rnd = mulberry32(Math.floor(x * 53 + z * 29));
      const layers = 8;
      for (let k = 0; k < layers; k++) {
        const jx = (rnd() - 0.5) * 0.04;
        const jz = (rnd() - 0.5) * 0.04;
        B.add(mats.wood, [x + jx, y0 + 0.075 + k * 0.15, z + jz], [w - 0.04, 0.13, d - 0.04]);
      }
      break;
    }
    case 'fixture': {
      // 操作台 / 控制柜 / 小设备：底座 + 柜体 + 顶盖 + 指示
      const big = w > 1.5 || d > 1.5;
      const h = big ? 1.35 : 1.0;
      B.add(mats.steelDark, [x, y0 + 0.05, z], [w - 0.1, 0.1, d - 0.1]);
      B.add(mats.steelLight, [x, y0 + 0.1 + (h - 0.1) / 2, z], [w - 0.24, h - 0.1, d - 0.24]);
      B.add(mats.steelDark, [x, y0 + h + 0.02, z], [w - 0.16, 0.06, d - 0.16]);
      B.add(mats.emissiveGreen, [x, y0 + h + 0.09, z + (d - 0.24) / 2], [0.1, 0.05, 0.04]);
      break;
    }
    case 'guard': {
      // 安全光栅 / 护栏：长条 → 光栅面板；短条 → 立柱
      if (w >= 0.8) {
        for (const sx of [-1, 1]) B.add(mats.steelDark, [x + sx * (hw - 0.04), y0 + 0.62, z], [0.07, 1.24, 0.07]);
        B.add(mats.safetyYellow, [x, y0 + 0.72, z], [w - 0.16, 0.96, 0.035]);
        B.add(mats.emissiveAmber, [x - hw + 0.04, y0 + 1.28, z], [0.05, 0.05, 0.05]);
      } else {
        B.add(mats.steelDark, [x, y0 + 0.55, z], [Math.max(0.1, w), 1.1, Math.max(0.1, d)]);
        B.add(mats.safetyYellow, [x, y0 + 0.86, z], [Math.max(0.1, w) + 0.02, 0.08, Math.max(0.1, d) + 0.02]);
      }
      break;
    }
    case 'charger': {
      // 充电桩：底座 + 桩体 + 指示灯
      B.add(mats.steelDark, [x, y0 + 0.04, z], [0.46, 0.08, 0.46]);
      B.add(mats.steelLight, [x, y0 + 0.46, z], [0.38, 0.78, 0.38]);
      B.add(mats.emissiveGreen, [x, y0 + 0.9, z + 0.19], [0.2, 0.06, 0.03]);
      B.add(mats.emissiveAmber, [x, y0 + 0.9, z - 0.19], [0.2, 0.06, 0.03]);
      break;
    }
    case 'placeholder': {
      // 2F/3F 端头占位块（DWG 仅空矩形）：底座 + 四角立柱 + 顶框 + 腰梁 + 标牌
      B.add(mats.concreteDeck, [x, y0 + 0.035, z], [w, 0.07, d]);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        B.add(mats.steelDark, [x + sx * (hw - 0.12), y0 + 1.15, z + sz * (hd - 0.12)], [0.14, 2.2, 0.14]);
      }
      for (const sz of [-1, 1]) B.add(mats.steelDark, [x, y0 + 2.24, z + sz * (hd - 0.12)], [w, 0.14, 0.14]);
      for (const sx of [-1, 1]) B.add(mats.steelDark, [x + sx * (hw - 0.12), y0 + 2.24, z], [0.14, 0.14, d]);
      for (const sz of [-1, 1]) B.add(mats.steel, [x, y0 + 1.1, z + sz * (hd - 0.12)], [w - 0.2, 0.09, 0.09]);
      for (const sx of [-1, 1]) B.add(mats.steel, [x + sx * (hw - 0.12), y0 + 1.1, z], [0.09, 0.09, d - 0.2]);
      B.add(mats.safetyYellow, [x, y0 + 2.42, z - hd + 0.12], [Math.min(1.6, w * 0.5), 0.3, 0.05]);
      break;
    }
    case 'forklift': {
      // 牙叉落地机：底座 + 门架 + 货叉 + 载货台
      B.add(mats.steelDark, [x, y0 + 0.14, z], [w - 0.3, 0.28, d - 0.5]);
      B.add(mats.steelDark, [x - hw + 0.3, y0 + 1.05, z], [0.22, 1.9, d - 0.5]);
      B.add(mats.steelLight, [x - hw + 0.3, y0 + 1.1, z], [0.3, 0.5, 0.5]);
      for (const sz of [-1, 1]) B.add(mats.steelLight, [x + 0.25, y0 + 0.3, z + sz * 0.42], [1.7, 0.08, 0.16]);
      B.add(mats.emissiveAmber, [x - hw + 0.3, y0 + 2.06, z], [0.12, 0.1, 0.12]);
      break;
    }
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* 离线缠膜机（3 台）：底座 + 转盘 + 托盘货物 + 膜架 + 上下料辊道          */
/* ------------------------------------------------------------------ */

function buildWrapper(parent: THREE.Group, mats: SceneMaterials, w: Wrapper, turrets: { obj: THREE.Group; phase: number }[], pickables: THREE.Object3D[]) {
  const sub = new THREE.Group();
  sub.name = `wrapper-${w.id}`;
  sub.position.set(w.x, w.y + 0.02, w.z);
  sub.rotation.y = w.yaw ?? 0;
  sub.userData.deviceId = w.id;
  parent.add(sub);

  const fw = w.w ?? 6.9;
  const fd = w.d ?? 4.2;
  // 底座
  addBox(sub, mats.steelDark, [Math.min(4.3, fw - 1.2), 0.16, Math.min(3.5, fd - 0.6)], [0, 0.08, 0], { cast: false });
  // 转盘
  const turret = new THREE.Group();
  turret.position.y = 0.17;
  sub.add(turret);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.36, 0.12, 36), mats.steelDark);
  disc.position.y = 0.06;
  disc.castShadow = false;
  disc.receiveShadow = true;
  turret.add(disc);
  addBox(turret, mats.wood, [1.14, 0.14, 0.96], [0, 0.19, 0], { cast: false });
  addBox(turret, mats.boxTissueBlue, [1.0, 0.4, 0.84], [0, 0.47, 0], { cast: false });
  addBox(turret, mats.boxTissueBlue, [1.0, 0.4, 0.84], [0, 0.88, 0], { cast: false });
  addBox(turret, mats.boxTissueGold, [0.46, 0.3, 0.84], [-0.25, 1.23, 0], { cast: false });
  addBox(turret, mats.boxTissueGold, [0.46, 0.3, 0.84], [0.25, 1.23, 0], { cast: false });
  // 立式膜架
  const mx = 1.72;
  addBox(sub, mats.steelDark, [0.22, 2.5, 0.26], [mx, 1.26, 0], { cast: false });
  addBox(sub, mats.steelLight, [0.34, 0.46, 0.34], [mx - 0.06, 2.05, 0], { cast: false });
  addBox(sub, mats.emissiveAmber, [0.07, 0.1, 0.07], [mx, 2.62, 0], { cast: false, receive: false });
  // 上下料辊道（补足 DWG 外廓长度）
  const cw = Math.max(1.0, fw / 2 - 2.15);
  for (const sx of [-1, 1]) {
    addBox(sub, mats.galvanized, [cw, 0.12, 1.15], [sx * (fw / 2 - cw / 2), 0.66, 0], { cast: false });
    for (const sz of [-1, 1]) addBox(sub, mats.convBlue, [cw, 0.14, 0.08], [sx * (fw / 2 - cw / 2), 0.58, sz * 0.58], { cast: false });
    for (const sz of [-1, 1]) addBox(sub, mats.steelDark, [0.08, 0.6, 0.08], [sx * (fw / 2 - 0.12), 0.3, sz * 0.5], { cast: false });
  }
  // 三面安全围栏
  for (const sz of [-1, 1]) {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(2.4, fw - 3.6), 1.5), mats.fence);
    panel.position.set(0, 0.86, sz * (fd / 2 - 0.25));
    panel.castShadow = false;
    sub.add(panel);
  }
  // 操作屏
  addBox(sub, mats.steelDark, [0.38, 1.05, 0.22], [-mx, 0.55, fd / 2 - 0.5], { cast: false });
  addBox(sub, mats.emissiveCool, [0.26, 0.18, 0.03], [-mx, 0.86, fd / 2 - 0.38], { cast: false, receive: false });

  pickables.push(sub);
  turrets.push({ obj: turret, phase: (w.x + w.z) * 0.13 });
}
