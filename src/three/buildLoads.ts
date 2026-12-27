import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { PalletSlot, RackBuild } from './buildRacks';
import type { ModelMap } from './models';
import { PALLET_BOX, type SlotPose } from '@shared/rack-slots';

export interface LoadsBuild {
  group: THREE.Group;
  occupied: number;
  meshes: THREE.Mesh[];
  /** 基础占用位图里是否存在该货位（点此货位的托盘实例） */
  hasBaseSlot(key: string): boolean;
  /**
   * 本地货位覆盖（由堆垛机取/放货事件驱动）：
   *  - visible=true：显示该货位；有基础实例则恢复显示，否则在动态层放置一个托盘；
   *  - visible=false：隐藏该货位（静态实例缩到 0 / 动态实例释放）。
   */
  applyOverride(key: string, visible: boolean, pose: SlotPose): void;
  /** 基础占用里存在但当前被隐藏的货位数（调试/测试用） */
  hiddenCount(): number;
  /** 动态放置层当前实例数（调试/测试用） */
  dynamicCount(): number;
}

const DYNAMIC_CAPACITY = 512;

function slotMatrix(slot: Pick<PalletSlot, 'x' | 'y' | 'z' | 'yaw'>, out: THREE.Matrix4): THREE.Matrix4 {
  const pos = new THREE.Vector3(slot.x, slot.y + PALLET_BOX.h / 2, slot.z);
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), slot.yaw);
  return out.compose(pos, quat, new THREE.Vector3(1, 1, 1));
}

/**
 * 货架内托盘的轻量占位：一个长方体（1.12 × 1.26 × 0.98 m），逐托只做亮度微扰。
 *
 * 用户确认（2026-12-24）：货架内货物用简单立方体/长方体占位即可，不再用 7 部件精细托盘
 * （木托 5 件 + 3 只成品箱 + 缠绕膜）。货位数量与位置完全由 buildRacks 的 slots 决定
 * （真实库存位图优先，未接入库存时回退演示填充率），不做任何抽样/抽稀。
 *
 * 2026-12-27：增加货位动态覆盖 —— 堆垛机取货时隐藏源货位托盘，放货时在目标货位
 * （可能是基础位图里没有实例的空库位）显示托盘，供 PLC 原始状态驱动的取放货动画使用。
 */
export function buildLoads(
  _layout: { arms: { id: string; x: number; y: number; z: number }[] },
  _mats: SceneMaterials,
  rackBuild: RackBuild,
  _models: ModelMap,
): LoadsBuild {
  const group = new THREE.Group();
  group.name = 'loads';
  const meshes: THREE.Mesh[] = [];

  const baseSlots = rackBuild.slots;
  const baseIndex = new Map<string, number>();
  for (let i = 0; i < baseSlots.length; i++) {
    if (baseSlots[i].key) baseIndex.set(baseSlots[i].key, i);
  }
  const hiddenBase = new Set<number>();
  let staticMesh: THREE.InstancedMesh | null = null;
  const tmp = new THREE.Matrix4();
  const zeroM = new THREE.Matrix4().makeScale(0, 0, 0);

  if (baseSlots.length) {
    const geo = new THREE.BoxGeometry(PALLET_BOX.w, PALLET_BOX.h, PALLET_BOX.d);
    // 纯色占位材质（不带印刷贴图）：货物只用简单长方体表达，逐托亮度微扰
    const mat = new THREE.MeshStandardMaterial({
      color: '#C9D3DC',
      roughness: 0.72,
      metalness: 0.02,
      envMapIntensity: 0.4,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, baseSlots.length);
    mesh.name = 'rack-load-box';
    // 点击拾取标记：instanceId 即 rackBuild.slots 下标（库位聚焦用）
    mesh.userData.kind = 'slot';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;

    const color = new THREE.Color();
    for (let i = 0; i < baseSlots.length; i++) {
      const s = baseSlots[i];
      // 货位 y 是托盘底面；长方体高 1.26 → 中心抬 0.63
      slotMatrix(s, tmp);
      mesh.setMatrixAt(i, tmp);
      color.setRGB(s.tint, s.tint, s.tint);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    meshes.push(mesh);
    staticMesh = mesh;
  }

  // 动态放置层：容量固定，默认全部零缩放隐藏；用于"空库位放货"与本地覆盖。
  const dynGeo = new THREE.BoxGeometry(PALLET_BOX.w, PALLET_BOX.h, PALLET_BOX.d);
  const dynMat = new THREE.MeshStandardMaterial({
    color: '#C9D3DC',
    roughness: 0.72,
    metalness: 0.02,
    envMapIntensity: 0.4,
  });
  const dynMesh = new THREE.InstancedMesh(dynGeo, dynMat, DYNAMIC_CAPACITY);
  dynMesh.name = 'rack-dynamic-load-box';
  dynMesh.castShadow = false;
  dynMesh.receiveShadow = true;
  dynMesh.frustumCulled = false;
  for (let i = 0; i < DYNAMIC_CAPACITY; i++) dynMesh.setMatrixAt(i, zeroM);
  dynMesh.instanceMatrix.needsUpdate = true;
  group.add(dynMesh);
  meshes.push(dynMesh);
  const dynFree: number[] = [];
  for (let i = DYNAMIC_CAPACITY - 1; i >= 0; i--) dynFree.push(i);
  const dynByKey = new Map<string, number>();

  function setDynamic(key: string, pose: SlotPose | null): void {
    const existing = dynByKey.get(key);
    if (pose === null) {
      if (existing === undefined) return;
      dynMesh.setMatrixAt(existing, zeroM);
      dynMesh.instanceMatrix.needsUpdate = true;
      dynByKey.delete(key);
      dynFree.push(existing);
      return;
    }
    let index = existing;
    if (index === undefined) {
      const next = dynFree.pop();
      if (next === undefined) return; // 容量耗尽：保留静态/原有状态，避免越界
      index = next;
      dynByKey.set(key, index);
    }
    slotMatrix(pose, tmp);
    dynMesh.setMatrixAt(index, tmp);
    const color = new THREE.Color();
    color.setRGB(pose.tint, pose.tint, pose.tint);
    dynMesh.setColorAt(index, color);
    dynMesh.instanceMatrix.needsUpdate = true;
    if (dynMesh.instanceColor) dynMesh.instanceColor.needsUpdate = true;
  }

  function hideBase(key: string): void {
    const idx = baseIndex.get(key);
    if (idx === undefined || !staticMesh || hiddenBase.has(idx)) return;
    hiddenBase.add(idx);
    staticMesh.setMatrixAt(idx, zeroM);
    staticMesh.instanceMatrix.needsUpdate = true;
  }

  function showBase(key: string): void {
    const idx = baseIndex.get(key);
    if (idx === undefined || !staticMesh || !hiddenBase.has(idx)) return;
    hiddenBase.delete(idx);
    slotMatrix(baseSlots[idx], tmp);
    staticMesh.setMatrixAt(idx, tmp);
    staticMesh.instanceMatrix.needsUpdate = true;
  }

  function applyOverride(key: string, visible: boolean, pose: SlotPose): void {
    const inBase = baseIndex.has(key);
    if (visible) {
      if (inBase) {
        showBase(key);
        setDynamic(key, null);
      } else {
        setDynamic(key, pose);
      }
    } else {
      hideBase(key);
      setDynamic(key, null);
    }
  }

  // 码垛工段后方缓存托盘：layout.arms 在立体库模式下为空 → 不建。
  return {
    group,
    occupied: rackBuild.occupied,
    meshes,
    hasBaseSlot: (key) => baseIndex.has(key),
    applyOverride,
    hiddenCount: () => hiddenBase.size,
    dynamicCount: () => dynByKey.size,
  };
}
