import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';

export interface LoadedModel {
  key: string;
  gltf: GLTF;
  root: THREE.Object3D;
  triangleCount: number;
  meshCount: number;
  size: THREE.Vector3;
}

const loader = new GLTFLoader();

export async function loadModel(key: string, url: string): Promise<LoadedModel | null> {
  try {
    const gltf = await loader.loadAsync(url);
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    let tri = 0;
    let meshes = 0;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        meshes++;
        const g = m.geometry;
        const count = g.index ? (g.index as THREE.BufferAttribute).count : (g.attributes.position as THREE.BufferAttribute)?.count ?? 0;
        tri += Math.floor(count / 3);
        if (m.material) {
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            const std = mat as THREE.MeshStandardMaterial;
            if (std.isMeshStandardMaterial) {
              std.envMapIntensity = std.envMapIntensity ?? 0.9;
              if (std.map) std.map.anisotropy = 8;
            }
          }
        }
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    return { key, gltf, root, triangleCount: tri, meshCount: meshes, size };
  } catch (e) {
    console.warn(`[models] ${url} not available, using fallback`, e);
    return null;
  }
}

export interface GLBInstancedPart {
  mesh: THREE.InstancedMesh;
  local: THREE.Matrix4;
  name: string;
}

/**
 * 把 GLB 中的每个 Mesh 转成 InstancedMesh：用于 1.4 万个托盘与 146 台 AGV。
 * 返回的部件已在 root 空间中（相对 gltf 根节点）。
 */
export function instanceModel(model: LoadedModel, count: number, opts: { cast?: boolean; receive?: boolean } = {}): GLBInstancedPart[] {
  const root = model.root;
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const parts: GLBInstancedPart[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const local = inv.clone().multiply(mesh.matrixWorld);
    const im = new THREE.InstancedMesh(mesh.geometry, mesh.material as THREE.Material | THREE.Material[], count);
    im.castShadow = opts.cast ?? true;
    im.receiveShadow = opts.receive ?? true;
    im.frustumCulled = false;
    im.name = `${model.key}-${mesh.name}`;
    parts.push({ mesh: im, local, name: mesh.name });
  });
  return parts;
}

/** 应用节点矩阵到 GLB 克隆（用于 12 台堆垛机 / 8 台机械臂） */
export function cloneModel(model: LoadedModel): THREE.Object3D {
  const c = model.root.clone(true);
  c.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  return c;
}

export function disposeModel(model: LoadedModel | null) {
  model?.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry?.dispose();
    }
  });
}
