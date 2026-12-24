import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { PalletSlot, RackBuild } from './buildRacks';
import { instanceModel } from './modelUtil';
import type { ModelMap } from './models';

/** 轻量 LOD 的一个部件：几何 + 材质 + 相对托盘根节点的局部矩阵 */
interface LoadPart {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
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

/**
 * 货架内托盘的轻量 LOD：木托 + 3 只恒安抽纸成品箱（蓝色/金色印刷带交替）+ 缠绕膜。
 * 现场成品库只存这一种货，因此不再按 SKU 派生箱型/纸卷；逐托只保留亮度微扰，
 * 让上万托实例看起来是同一批印刷箱在库，而不是一片花色拼贴。
 */
function buildRackLoadParts(mats: SceneMaterials): LoadPart[] {
  const parts: LoadPart[] = [];
  const add = (mat: THREE.Material, local: THREE.Matrix4) => parts.push({ geo: RACK_BOX, mat, local });
  // 木托盘：底板 + 三根纵梁 + 面板
  add(mats.wood, composeMatrix(0, 0.045, 0, 0, 1.15, 0.07, 1.0));
  for (const dz of [-0.39, 0, 0.39]) {
    add(mats.wood, composeMatrix(0, 0.105, dz, 0, 1.13, 0.06, 0.12));
  }
  add(mats.wood, composeMatrix(0, 0.145, 0, 0, 1.15, 0.025, 1.0));
  // 三层成品箱：蓝 / 金 / 蓝（与现场成品箱印刷带一致）
  add(mats.boxTissueBlue, composeMatrix(0, 0.335, 0, 0, 1.06, 0.35, 0.96));
  add(mats.boxTissueGold, composeMatrix(0, 0.715, 0, 0, 1.06, 0.35, 0.96));
  add(mats.boxTissueBlue, composeMatrix(0, 1.095, 0, 0, 1.06, 0.35, 0.96));
  // 缠绕膜：半透明高光罩（独立透明实例，不投影）
  // 不能用带 transmission 的物理材质（会触发整场景二次渲染）；标准材质 + 低粗糙度环境反射
  // 足以保留货架里那层薄膜的泛白高光，且没有 clearcoat 的额外光照开销。
  const film = new THREE.MeshStandardMaterial({
    color: '#E9EEF0',
    roughness: 0.1,
    metalness: 0.0,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    envMapIntensity: 1.25,
  });
  add(film, composeMatrix(0, 0.83, 0, 0, 1.16, 1.36, 1.03));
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
  const meshes: THREE.Mesh[] = [];

  const instantiate = (parts: LoadPart[], count: number, name: string): THREE.InstancedMesh[] => {
    const out = parts.map((p) => {
      const mesh = new THREE.InstancedMesh(p.geo, p.mat, count);
      // 1.3 万货架内托盘的阴影对画面贡献很小，却会让 shadow pass 多出数百万三角形；
      // 高模 staging 托盘仍正常投影。
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.name = name;
      group.add(mesh);
      meshes.push(mesh);
      return mesh;
    });
    return out;
  };

  /* ---------------- 货架内托盘：单一货型（恒安抽纸成品箱）的轻量程序化 LOD ---------------- */
  const slots: PalletSlot[] = rackBuild.slots;
  if (slots.length) {
    const parts = buildRackLoadParts(mats);
    const ims = instantiate(parts, slots.length, 'rack-load');
    const tmp = new THREE.Matrix4();
    const color = new THREE.Color();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const root = composeMatrix(s.x, s.y, s.z, s.yaw);
      // 逐托亮度/色温微扰：既有同一批印刷箱的统一感，又不至于成为“贴图墙”
      color.setRGB(
        s.tint * (0.95 + ((i * 17) % 7) * 0.012),
        s.tint * (0.95 + ((i * 11) % 5) * 0.012),
        s.tint * (0.92 + ((i * 13) % 6) * 0.012),
      );
      for (let p = 0; p < parts.length; p++) {
        tmp.multiplyMatrices(root, parts[p].local);
        ims[p].setMatrixAt(i, tmp);
        ims[p].setColorAt(i, color);
      }
    }
    for (const im of ims) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
    }
  }

  /* ---------------- 码垛工段后方缓存托盘：GLB 高模，仅 8 托，同一种货 ---------------- */
  const stageY = 12;
  const stageZ = 69.8;
  const staging = layout.arms.map((a, i) => ({ x: a.x + 0.15, z: stageZ, yaw: (i % 2 === 0 ? 1 : -1) * 0.06 }));
  if (staging.length) {
    const model = models.pallet_tissue;
    if (model) {
      const parts = instanceModel(model, staging.length, { cast: true, receive: true });
      for (const part of parts) {
        for (let i = 0; i < staging.length; i++) {
          const s = staging[i];
          part.mesh.setMatrixAt(i, composeMatrix(s.x, stageY + 0.05, s.z, s.yaw).multiply(part.local));
        }
        part.mesh.instanceMatrix.needsUpdate = true;
        part.mesh.computeBoundingSphere();
        group.add(part.mesh);
        meshes.push(part.mesh);
      }
    } else {
      const parts = buildRackLoadParts(mats);
      const ims = instantiate(parts, staging.length, 'staging-load');
      for (let i = 0; i < staging.length; i++) {
        const s = staging[i];
        const root = composeMatrix(s.x, stageY + 0.05, s.z, s.yaw);
        for (let p = 0; p < parts.length; p++) ims[p].setMatrixAt(i, root.clone().multiply(parts[p].local));
      }
      for (const im of ims) {
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
      }
    }
  }

  return { group, occupied: rackBuild.occupied + staging.length, meshes };
}
