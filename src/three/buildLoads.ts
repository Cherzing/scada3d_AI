import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { PalletSlot, RackBuild } from './buildRacks';
import type { ModelMap } from './models';

export interface LoadsBuild {
  group: THREE.Group;
  occupied: number;
  meshes: THREE.Mesh[];
}

/**
 * 货架内托盘的轻量占位：一个长方体（1.12 × 1.26 × 0.98 m），逐托只做亮度微扰。
 *
 * 用户确认（2026-12-24）：货架内货物用简单立方体/长方体占位即可，不再用 7 部件精细托盘
 * （木托 5 件 + 3 只成品箱 + 缠绕膜）。货位数量与位置完全由 buildRacks 的 slots 决定
 * （真实库存位图优先，未接入库存时回退演示填充率），不做任何抽样/抽稀。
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

  const slots: PalletSlot[] = rackBuild.slots;
  if (slots.length) {
    const geo = new THREE.BoxGeometry(1.12, 1.26, 0.98);
    // 纯色占位材质（不带印刷贴图）：货物只用简单长方体表达，逐托亮度微扰
    const mat = new THREE.MeshStandardMaterial({
      color: '#C9D3DC',
      roughness: 0.72,
      metalness: 0.02,
      envMapIntensity: 0.4,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, slots.length);
    mesh.name = 'rack-load-box';
    // 点击拾取标记：instanceId 即 rackBuild.slots 下标（库位聚焦用）
    mesh.userData.kind = 'slot';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;

    const tmp = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const scale = new THREE.Vector3(1, 1, 1);
    const color = new THREE.Color();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      // 货位 y 是托盘底面；长方体高 1.26 → 中心抬 0.63
      pos.set(s.x, s.y + 0.63, s.z);
      quat.setFromAxisAngle(up, s.yaw);
      tmp.compose(pos, quat, scale);
      mesh.setMatrixAt(i, tmp);
      color.setRGB(s.tint, s.tint, s.tint);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    meshes.push(mesh);
  }

  // 码垛工段后方缓存托盘：layout.arms 在立体库模式下为空 → 不建。
  return { group, occupied: rackBuild.occupied, meshes };
}
