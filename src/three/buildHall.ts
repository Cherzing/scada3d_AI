import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { FloorId } from '@shared/protocol';
import type { SiteLayout } from './types';
import { mergeStaticMeshes } from './mergeStatic';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 12);

export interface BoxSpec {
  p: [number, number, number];
  s: [number, number, number];
  ry?: number;
  rx?: number;
  rz?: number;
}

export function addBox(
  parent: THREE.Object3D,
  material: THREE.Material,
  size: [number, number, number],
  pos: [number, number, number],
  opts: { cast?: boolean; receive?: boolean; name?: string; ry?: number } = {},
): THREE.Mesh {
  const m = new THREE.Mesh(unitBox, material);
  m.scale.set(size[0], size[1], size[2]);
  m.position.set(pos[0], pos[1], pos[2]);
  if (opts.ry) m.rotation.y = opts.ry;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (opts.name) m.name = opts.name;
  parent.add(m);
  return m;
}

export function addCylinder(
  parent: THREE.Object3D,
  material: THREE.Material,
  radius: number,
  height: number,
  pos: [number, number, number],
  axis: 'x' | 'y' | 'z' = 'y',
  opts: { cast?: boolean; receive?: boolean; radial?: number } = {},
): THREE.Mesh {
  const geo = opts.radial ? new THREE.CylinderGeometry(radius, radius, height, opts.radial) : unitCylinder;
  const m = new THREE.Mesh(geo, material);
  if (!opts.radial) m.scale.set(radius, height, radius);
  m.position.set(pos[0], pos[1], pos[2]);
  if (axis === 'x') m.rotation.z = Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  parent.add(m);
  return m;
}

export function addInstancedBoxes(
  parent: THREE.Object3D,
  material: THREE.Material,
  specs: BoxSpec[],
  opts: { cast?: boolean; receive?: boolean; name?: string } = {},
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(unitBox, material, specs.length);
  mesh.name = opts.name ?? '';
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  const dummy = new THREE.Object3D();
  specs.forEach((s, i) => {
    dummy.position.set(s.p[0], s.p[1], s.p[2]);
    dummy.scale.set(s.s[0], s.s[1], s.s[2]);
    dummy.rotation.set(s.rx ?? 0, s.ry ?? 0, s.rz ?? 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
  return mesh;
}

export interface HallBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  lightsGroup: THREE.Group;
  windowGlow: THREE.Mesh[];
  update: (t: number, dt: number) => void;
}

/** 立体库模式里的防火墙数据（由 scripts/build-layout.mjs 生成）。 */
export interface FireWallSpec {
  id: string;
  /** 'z' = 沿 z 走向（南北向），'x' = 沿 x 走向（东西向） */
  axis: 'z' | 'x';
  /** axis='z' 时的 x 坐标；axis='x' 时的 z 坐标 */
  x?: number;
  z?: number;
  /** 沿走向的实体分段（洞口已剔除），单位米 */
  segments: [number, number][];
  height: number;
  thickness: number;
}

/**
 * 立体库场景（asrs-only）：只建 1F 地面 + 两道 DWG 贯通的防火分隔墙。
 *
 * 用户确认（2026-12-24）：
 *   1. 只保留立体库（货架 / 堆垛机 / 库端输送 / 输送机）；
 *   2. 地面与 DWG 一致（1F 墙线栅格化轮廓 footprintRects）；
 *   3. 保留 DWG 里两道贯通防火墙；
 *   4. 不做墙、柱、屋面桁架、楼板、窗、灯具等建筑构件。
 */
export function buildHall(layout: SiteLayout, mats: SceneMaterials, _tex?: { wallPanel: THREE.Texture }): HallBuild {
  const group = new THREE.Group();
  group.name = 'hall';

  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const id of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[id].name = `floor-${id}`;
    group.add(floorGroups[id]);
  }
  const lightsGroup = new THREE.Group();
  lightsGroup.name = 'lights-fixtures';
  group.add(lightsGroup);
  const windowGlow: THREE.Mesh[] = [];

  /* ---------------- 地面：DWG 1F 轮廓（只此一张，不铺整厂楼板） ---------------- */
  const ground = (layout.structure as unknown as { ground?: { rects: [number, number, number, number][] } }).ground;
  const groundRects: [number, number, number, number][] =
    ground?.rects?.length ? ground.rects : layout.structure.floors['1F'].rects;
  for (const r of groundRects) {
    const w = r[2] - r[0], d = r[3] - r[1];
    if (w < 0.5 || d < 0.5) continue;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mats.floor);
    m.rotation.x = -Math.PI / 2;
    m.position.set((r[0] + r[2]) / 2, 0.004, (r[1] + r[3]) / 2);
    m.receiveShadow = true;
    m.name = 'asrs-ground';
    floorGroups['1F'].add(m);
  }
  // 地坪厚度（薄基座，避免俯视看到地面像一张纸）
  const baseSpecs: BoxSpec[] = groundRects.map((r) => ({
    p: [(r[0] + r[2]) / 2, -0.09, (r[1] + r[3]) / 2],
    s: [r[2] - r[0], 0.18, r[3] - r[1]],
  }));
  addInstancedBoxes(floorGroups['1F'], mats.structureDark, baseSpecs, { cast: false, receive: false, name: 'asrs-ground-base' });

  /* ---------------- 2F/3F 设备承托平台（只铺设备所在区域，不铺整层楼板） ---------------- */
  const workDecks =
    ((layout.structure as unknown as { workDecks?: { floor: FloorId; y: number; rects: [number, number, number, number][] }[] })
      .workDecks ?? []);
  for (const wd of workDecks) {
    const g = floorGroups[wd.floor];
    for (const r of wd.rects) {
      const w = r[2] - r[0], d = r[3] - r[1];
      if (w < 0.5 || d < 0.5) continue;
      addBox(g, mats.slabEdge, [w, 0.17, d], [(r[0] + r[2]) / 2, wd.y - 0.085, (r[1] + r[3]) / 2], {
        receive: true,
        name: `work-deck-${wd.floor}`,
      });
      const top = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.1, d - 0.1), mats.concreteDeck);
      top.rotation.x = -Math.PI / 2;
      top.position.set((r[0] + r[2]) / 2, wd.y + 0.008, (r[1] + r[3]) / 2);
      top.receiveShadow = true;
      top.name = `work-deck-top-${wd.floor}`;
      g.add(top);
    }
  }

  /* ---------------- 防火墙：DWG 1F 两道贯通墙（洞口按图面断口保留） ---------------- */
  const fireWalls =
    ((layout.structure as unknown as { fireWalls?: FireWallSpec[] }).fireWalls ?? []) as FireWallSpec[];
  const fireWallSpecs: BoxSpec[] = [];
  for (const fw of fireWalls) {
    for (const [a, b] of fw.segments) {
      const len = b - a;
      if (len < 0.2) continue;
      if (fw.axis === 'z') {
        fireWallSpecs.push({ p: [fw.x ?? 0, fw.height / 2, (a + b) / 2], s: [fw.thickness, fw.height, len] });
      } else {
        fireWallSpecs.push({ p: [(a + b) / 2, fw.height / 2, fw.z ?? 0], s: [len, fw.height, fw.thickness] });
      }
    }
  }
  if (fireWallSpecs.length) {
    addInstancedBoxes(group, mats.fireWall, fireWallSpecs, { cast: true, receive: true, name: 'fire-walls' });
  }

  // 只合并组级静态 mesh（防火墙），floorGroups 内的地面/平台必须保留层级以支持楼层过滤。
  const floorGroupSet = new Set<THREE.Object3D>([floorGroups['1F'], floorGroups['2F'], floorGroups['3F']]);
  mergeStaticMeshes(group, {
    skip: (mesh) => {
      let p: THREE.Object3D | null = mesh.parent;
      while (p && p !== group) {
        if (floorGroupSet.has(p)) return true;
        p = p.parent;
      }
      return false;
    },
  });

  return {
    group,
    floorGroups,
    lightsGroup,
    windowGlow,
    update(_t: number) {
      /* 无动态建筑构件 */
    },
  };
}
