import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface MergeStaticOptions {
  /** 返回 true 的 Mesh 不参与合并（逐帧动画、拾取对象、动态几何等） */
  skip?: (mesh: THREE.Mesh) => boolean;
  /** 至少多少个同材质 Mesh 才值得合并，默认 2 */
  minCount?: number;
}

/**
 * 把 root 子树内的静态普通 Mesh 按「材质 + 顶点属性布局 + renderOrder」分桶合并，
 * 每桶合成一个 Mesh，几何变换到 root 局部空间，材质保持同一对象引用。
 *
 * 只做一件事：减少 draw call。不改变任何像素、材质或层级语义：
 * - 跳过 InstancedMesh、多材质 Mesh、带子节点的 Mesh、以及 skip 回调命中的 Mesh；
 * - 合并后的 Mesh 挂回 root，原 Mesh 从各自父级移除。
 */
export function mergeStaticMeshes(root: THREE.Object3D, opts: MergeStaticOptions = {}): number {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  interface Bucket {
    material: THREE.Material;
    geos: THREE.BufferGeometry[];
    meshes: THREE.Mesh[];
    cast: boolean;
    receive: boolean;
    renderOrder: number;
  }
  const buckets = new Map<string, Bucket>();
  const rel = new THREE.Matrix4();

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
    if (!mesh.geometry || !mesh.material || Array.isArray(mesh.material)) return;
    if (mesh.children.length > 0) return;
    if (opts.skip?.(mesh)) return;
    const mat = mesh.material as THREE.Material;
    const geo = mesh.geometry.clone();
    rel.multiplyMatrices(invRoot, mesh.matrixWorld);
    geo.applyMatrix4(rel);
    const key = `${mat.uuid}|${geo.index ? 'i' : 'n'}|${geo.attributes.uv ? 'uv' : 'no'}|${geo.attributes.color ? 'c' : 'nc'}|${mesh.renderOrder}`;
    let b = buckets.get(key);
    if (!b) {
      b = { material: mat, geos: [], meshes: [], cast: false, receive: false, renderOrder: mesh.renderOrder };
      buckets.set(key, b);
    }
    b.geos.push(geo);
    b.meshes.push(mesh);
    b.cast ||= mesh.castShadow;
    b.receive ||= mesh.receiveShadow;
  });

  let saved = 0;
  const minCount = opts.minCount ?? 2;
  for (const b of buckets.values()) {
    if (b.geos.length < minCount) {
      b.geos.forEach((g) => g.dispose());
      continue;
    }
    const merged = mergeGeometries(b.geos, false);
    b.geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.material);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.receive;
    mesh.renderOrder = b.renderOrder;
    mesh.name = `merged-${b.material.name || b.material.type}`;
    root.add(mesh);
    for (const m of b.meshes) m.parent?.remove(m);
    saved += b.meshes.length - 1;
  }
  return saved;
}
