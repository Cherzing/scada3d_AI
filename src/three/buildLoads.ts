import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { PalletSlot, PalletVariant, RackBuild } from './buildRacks';
import { instanceModel } from './modelUtil';
import type { ModelMap } from './models';

interface LoadPart {
  mesh: THREE.InstancedMesh;
  local: THREE.Matrix4;
}

export interface LoadsBuild {
  group: THREE.Group;
  occupied: number;
  meshes: THREE.Mesh[];
}

function composeMatrix(x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

const RACK_BOX = new THREE.BoxGeometry(1, 1, 1);
const RACK_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);

/** 货架内 1.3 万个托盘的轻量 LOD：纸箱/纸卷 + 木托 + 缠绕膜，合计 <80 tris/托 */
function buildRackLoadParts(variant: PalletVariant, count: number, mats: SceneMaterials): LoadPart[] {
  const parts: LoadPart[] = [];
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, local: THREE.Matrix4, cast = false) => {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    // 1.3 万货架内托盘的阴影对画面贡献很小，却会让 shadow pass 多出数百万三角形；
    // 高模 staging 托盘仍正常投影。
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.material = mat;
    parts.push({ mesh, local });
  };
  // 木托盘：底板 + 三根纵梁 + 面板
  add(RACK_BOX, mats.wood, composeMatrix(0, 0.045, 0, 0, 1.15, 0.07, 1.0));
  for (const dz of [-0.39, 0, 0.39]) {
    add(RACK_BOX, mats.wood, composeMatrix(0, 0.105, dz, 0, 1.13, 0.06, 0.12));
  }
  add(RACK_BOX, mats.wood, composeMatrix(0, 0.145, 0, 0, 1.15, 0.025, 1.0), false);

  if (variant === 'roll') {
    // 大卷纸：三卷横向叠放（圆柱），外包牛皮纸
    const rollLocal = (x: number, y: number, z: number, r: number, len: number) => {
      const m = new THREE.Matrix4();
      m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), new THREE.Vector3(r * 2, len, r * 2));
      return m;
    };
    add(RACK_CYL, mats.boxKraft, rollLocal(0, 0.5, -0.3, 0.23, 0.97), true);
    add(RACK_CYL, mats.boxKraft, rollLocal(0, 0.5, 0.31, 0.23, 0.97), true);
    add(RACK_CYL, mats.boxKraft, rollLocal(0, 0.93, 0, 0.22, 0.97), true);
  } else {
    const main = variant === 'tissue' ? mats.boxTissueBlue : mats.boxKraft;
    const alt = variant === 'tissue' ? mats.boxTissueGold : mats.boxKraft;
    // 三层纸箱堆叠（中间层错色，贴近真实成品混码）
    add(RACK_BOX, main, composeMatrix(0, 0.34, 0, 0, 1.06, 0.35, 0.94), true);
    add(RACK_BOX, alt, composeMatrix(0, 0.72, 0, 0, 1.06, 0.35, 0.94), true);
    add(RACK_BOX, main, composeMatrix(-0.265, 1.1, 0, 0, 0.51, 0.33, 0.94));
    add(RACK_BOX, alt, composeMatrix(0.265, 1.1, 0, 0, 0.51, 0.33, 0.94));
  }
  // 缠绕膜：半透明高光罩（独立透明实例，不投影）
  const film = mats.glass.clone();
  film.color.set('#E9EEF0');
  film.opacity = 0.2;
  film.roughness = 0.1;
  film.metalness = 0.0;
  add(RACK_BOX, film, composeMatrix(0, 0.83, 0, 0, 1.16, 1.36, 1.03), false);
  return parts;
}

export function buildLoads(
  layout: { arms: { id: string; x: number; y: number; z: number }[] },
  mats: SceneMaterials,
  rackBuild: RackBuild,
  models: ModelMap,
): LoadsBuild {
  const group = new THREE.Group();
  group.name = 'loads';

  /* ---------------- 货架内托盘：轻量程序化 LOD，1.3 万实例 ---------------- */
  const byVariant: Record<PalletVariant, PalletSlot[]> = { tissue: [], kraft: [], roll: [] };
  for (const s of rackBuild.slots) byVariant[s.variant].push(s);

  const meshes: THREE.Mesh[] = [];
  for (const variant of ['tissue', 'kraft', 'roll'] as PalletVariant[]) {
    const slots = byVariant[variant];
    if (!slots.length) continue;
    const parts = buildRackLoadParts(variant, slots.length, mats);
    for (const part of parts) {
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const root = composeMatrix(s.x, s.y, s.z, s.yaw, 1, 1, 1);
        part.mesh.setMatrixAt(i, root.multiply(part.local));
        const c = new THREE.Color().setRGB(
          s.tint * (0.95 + ((i * 17) % 7) * 0.012),
          s.tint * (0.95 + ((i * 11) % 5) * 0.012),
          s.tint * (0.92 + ((i * 13) % 6) * 0.012),
        );
        part.mesh.setColorAt(i, c);
      }
      part.mesh.instanceMatrix.needsUpdate = true;
      if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true;
      part.mesh.computeBoundingSphere();
      group.add(part.mesh);
      meshes.push(part.mesh);
    }
  }

  /* ---------------- 码垛工段后方缓存托盘：GLB 高模，仅 8 托 ---------------- */
  const staging: { variant: PalletVariant; x: number; z: number; yaw: number }[] = [];
  const armXs = layout.arms.map((a) => a.x);
  const stageY = 12;
  const stageZ = 69.8;
  const variants: PalletVariant[] = ['tissue', 'kraft', 'tissue', 'tissue', 'kraft', 'roll', 'tissue', 'kraft'];
  armXs.forEach((x, i) => {
    staging.push({ variant: variants[i % variants.length], x: x + 0.15, z: stageZ, yaw: (i % 2 === 0 ? 1 : -1) * 0.06 });
  });
  // 按变体分组
  for (const variant of ['tissue', 'kraft', 'roll'] as PalletVariant[]) {
    const slots = staging.filter((s) => s.variant === variant);
    if (!slots.length) continue;
    const key = variant === 'tissue' ? 'pallet_tissue' : variant === 'kraft' ? 'pallet_kraft' : 'pallet_roll';
    const model = models[key];
    if (model) {
      const parts = instanceModel(model, slots.length, { cast: true, receive: true });
      for (const part of parts) {
        for (let i = 0; i < slots.length; i++) {
          const s = slots[i];
          const root = composeMatrix(s.x, stageY + 0.05, s.z, s.yaw);
          part.mesh.setMatrixAt(i, root.multiply(part.local));
        }
        part.mesh.instanceMatrix.needsUpdate = true;
        part.mesh.computeBoundingSphere();
        group.add(part.mesh);
        meshes.push(part.mesh);
      }
    } else {
      const fallback = buildRackLoadParts(variant, slots.length, mats);
      for (const part of fallback) {
        for (let i = 0; i < slots.length; i++) {
          const s = slots[i];
          const root = composeMatrix(s.x, stageY + 0.05, s.z, s.yaw);
          part.mesh.setMatrixAt(i, root.multiply(part.local));
        }
        part.mesh.instanceMatrix.needsUpdate = true;
        part.mesh.computeBoundingSphere();
        group.add(part.mesh);
        meshes.push(part.mesh);
      }
    }
  }

  return { group, occupied: rackBuild.occupied + staging.length, meshes };
}
