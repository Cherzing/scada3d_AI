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

/* ---------------------------- 实例化骨架（rig） ---------------------------- */

export interface RigNode {
  name: string;
  parent: number;
  /** 相对父节点的静态局部矩阵（来自 GLB 节点变换） */
  base: THREE.Matrix4;
}

export interface RigPart {
  mesh: THREE.InstancedMesh;
  node: number;
  /** 相对所属节点的局部矩阵 */
  local: THREE.Matrix4;
}

export interface InstancedRig {
  group: THREE.Group;
  nodes: RigNode[];
  parts: RigPart[];
  count: number;
  /** 按名字查找节点下标，找不到返回 -1 */
  nodeIndex(name: string): number;
  /** 给某个节点挂一份实例化代理（如阴影代理），返回创建的 InstancedMesh */
  addProxy(node: number, geometry: THREE.BufferGeometry, material: THREE.Material, local: THREE.Matrix4, opts?: { cast?: boolean; receive?: boolean; name?: string }): THREE.InstancedMesh;
  /**
   * 写入第 i 个实例的整棵骨架矩阵。
   * root 为模型根（gltf.scene 节点）的世界矩阵；override(nodeIndex) 可返回该节点的临时局部矩阵（关节动画），返回 null 用静态 base。
   */
  setInstance(i: number, root: THREE.Matrix4, override?: (nodeIndex: number) => THREE.Matrix4 | null): void;
  /** 所有实例写完后调用一次，标记实例矩阵缓冲上传 */
  commit(): void;
}

/**
 * 把带节点层级的 GLB 转成「每节点一个 InstancedMesh 部件、跨实例共享」的骨架：
 * 12 台堆垛机 / 8 台机械臂从 44 / 81 个 prim × N 台 = 数百 draw call，
 * 压到 44 / 81 个 InstancedMesh。每帧只需给每个实例写一遍节点矩阵。
 */
export function buildInstancedRig(
  model: LoadedModel,
  count: number,
  opts: { cast?: boolean; receive?: boolean; skipNodes?: readonly string[] } = {},
): InstancedRig {
  const root = model.root;
  root.updateMatrixWorld(true);
  const group = new THREE.Group();
  group.name = `rig-${model.key}`;
  const nodes: RigNode[] = [{ name: root.name || 'root', parent: -1, base: new THREE.Matrix4() }];
  const parts: RigPart[] = [];

  const skip = new Set(opts.skipNodes ?? []);
  const walk = (obj: THREE.Object3D, parentIdx: number) => {
    // skipNodes：整段子树不进入骨架（例如堆垛机 GLB 自带的 6.7 m FloorRail 会随车移动，
    // 把地轨卷进实例里；地轨由 buildRacks 按 DWG 通长铺设）。
    if (skip.has(obj.name)) return;
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      const im = new THREE.InstancedMesh(mesh.geometry, mesh.material as THREE.Material | THREE.Material[], count);
      im.castShadow = opts.cast ?? false;
      im.receiveShadow = opts.receive ?? true;
      im.frustumCulled = false;
      im.name = `${model.key}-${mesh.name || 'part'}`;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(im);
      parts.push({ mesh: im, node: parentIdx, local: mesh.matrix.clone() });
      return;
    }
    const idx = nodes.length;
    nodes.push({ name: obj.name || `node${idx}`, parent: parentIdx, base: obj.matrix.clone() });
    for (const c of obj.children) walk(c, idx);
  };
  for (const c of root.children) walk(c, 0);

  const worlds: THREE.Matrix4[] = nodes.map(() => new THREE.Matrix4());
  const tmp = new THREE.Matrix4();

  const rig: InstancedRig = {
    group,
    nodes,
    parts,
    count,
    nodeIndex(name: string) {
      for (let i = 0; i < nodes.length; i++) if (nodes[i].name === name) return i;
      for (let i = 0; i < nodes.length; i++) if (nodes[i].name.toLowerCase() === name.toLowerCase()) return i;
      return -1;
    },
    addProxy(node, geometry, material, local, o = {}) {
      const im = new THREE.InstancedMesh(geometry, material, count);
      im.castShadow = o.cast ?? true;
      im.receiveShadow = o.receive ?? false;
      im.frustumCulled = false;
      im.name = o.name || `${model.key}-proxy`;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(im);
      parts.push({ mesh: im, node, local });
      return im;
    },
    setInstance(i, rootM, override) {
      for (let n = 0; n < nodes.length; n++) {
        const node = nodes[n];
        const local = override ? override(n) ?? node.base : node.base;
        const w = worlds[n];
        if (node.parent < 0) w.multiplyMatrices(rootM, local);
        else w.multiplyMatrices(worlds[node.parent], local);
      }
      for (const p of parts) {
        tmp.multiplyMatrices(worlds[p.node], p.local);
        p.mesh.setMatrixAt(i, tmp);
      }
    },
    commit() {
      for (const p of parts) p.mesh.instanceMatrix.needsUpdate = true;
    },
  };
  return rig;
}

export function disposeModel(model: LoadedModel | null) {
  model?.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry?.dispose();
    }
  });
}
