import * as THREE from 'three';
import type { SceneMaterials } from './materials';
import type { FloorId } from '@shared/protocol';
import type { SiteLayout } from './types';
import { mergeStaticMeshes } from './mergeStatic';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCylinder = new THREE.CylinderGeometry(1, 1, 1, 12);
/**
 * 去掉顶面（+Y，materialIndex = 2）的盒子。
 * 展示地坪（`floor-slab-top-*` / `asrs-ground`）是不透明的平面，盒子只负责厚度与侧边；
 * 若盒子同时保留顶面，顶面与地坪平面仅差 8mm（1F 为 4mm），远景深度精度不足会互相抢深度（z-fighting 频闪）。
 * 去掉顶面后每个位置只有一张可见表面，彻底消除共面冲突。
 */
const unitBoxOpenTop: THREE.BoxGeometry = (() => {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  // 注意：单材质 Mesh/InstancedMesh 渲染时 three 会忽略 geometry.groups，整份索引都会画；
  // 必须把顶面的索引真正从索引缓冲里剔除，只保留侧面 + 底面。
  const src = geo.index!.array;
  const keep: number[] = [];
  for (const g of geo.groups) {
    if (g.materialIndex === 2) continue; // 2 = +Y 顶面
    for (let i = g.start; i < g.start + g.count; i += 1) keep.push(src[i]);
  }
  geo.setIndex(keep);
  geo.clearGroups();
  return geo;
})();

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
  opts: { cast?: boolean; receive?: boolean; name?: string; geometry?: THREE.BufferGeometry } = {},
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(opts.geometry ?? unitBox, material, specs.length);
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
 * 立体库场景（asrs-only）。
 * 2026-12-26 晚用户确认口径：
 *  - 三层统一 ASRS 展示底面（displayBase，同尺寸、以货架为中心；非 DWG 建筑楼板）；
 *  - 2026-12-26 晚用户要求去掉场景中的柱：不再渲染 dwgColumns（仅保留溯源数据）；
 *  - 不再生成手写钢柱/梁/柱脚；仍保留 DWG 详图两道贯通防火墙。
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

  /* ---------------- 三层统一 ASRS 展示底面（displayBase；同尺寸、以货架为中心） ---------------- */
  const ground = (layout.structure as unknown as { ground?: { rects: [number, number, number, number][] } }).ground;
  const groundRects: [number, number, number, number][] =
    ground?.rects?.length ? ground.rects : layout.structure.floors['1F'].rects;

  // 地面/楼板顶面/设备底板统一铺设：同一 mats.floor 材质 + 世界坐标 UV（每 GROUND_TILE_M 米一个贴图循环）。
  // 2F/3F 楼板被货架贯穿区、提升机井道切成多块，pad 尺寸又各不相同；若沿用 PlaneGeometry 的 0..1 UV，
  // 每块花纹的尺度/朝向都不同（拼缝两侧对不上，大块被拉成巨幅斑块）。改为按世界 x/z 直接写 UV 后，
  // 任意大小、任意切割的块都共享同一套连续的世界贴图坐标，拼缝两侧天然对齐。
  const GROUND_TILE_M = 9;
  const uvOrigin: [number, number] =
    ((layout.structure as unknown as { displayBase?: [number, number, number, number] }).displayBase ?? groundRects[0] ?? [0, 0])
      .slice(0, 2) as [number, number];
  const addGroundPlane = (
    parent: THREE.Object3D,
    r: [number, number, number, number],
    y: number,
    name: string,
  ): void => {
    const w = r[2] - r[0], d = r[3] - r[1];
    const cx = (r[0] + r[2]) / 2, cz = (r[1] + r[3]) / 2;
    const geo = new THREE.PlaneGeometry(w, d);
    // 平面局部 XY 绕 X 转 -90° 后落位：世界 x = cx + 局部x，世界 z = cz − 局部y
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const wx = cx + pos.getX(i);
      const wz = cz - pos.getY(i);
      uv.setXY(i, (wx - uvOrigin[0]) / GROUND_TILE_M, (wz - uvOrigin[1]) / GROUND_TILE_M);
    }
    uv.needsUpdate = true;
    const m = new THREE.Mesh(geo, mats.floor);
    m.rotation.x = -Math.PI / 2;
    m.position.set(cx, y, cz);
    m.receiveShadow = true;
    m.name = name;
    parent.add(m);
  };

  for (const r of groundRects) {
    const w = r[2] - r[0], d = r[3] - r[1];
    if (w < 0.5 || d < 0.5) continue;
    addGroundPlane(floorGroups['1F'], r, 0.004, 'asrs-ground');
  }
  // 地坪厚度（薄基座，避免俯视看到地面像一张纸）。
  // 基座用去顶面的盒子：顶面由上面的 asrs-ground 平面负责，避免 4mm 间距在远景下 z-fighting。
  // 基座顶沿与地坪平面齐平（y=0.004），侧面严丝合缝。
  const baseSpecs: BoxSpec[] = groundRects.map((r) => ({
    p: [(r[0] + r[2]) / 2, 0.004 - 0.09, (r[1] + r[3]) / 2],
    s: [r[2] - r[0], 0.18, r[3] - r[1]],
  }));
  addInstancedBoxes(floorGroups['1F'], mats.structureDark, baseSpecs, { cast: false, receive: false, name: 'asrs-ground-base', geometry: unitBoxOpenTop });

  /* ---------------- 2F/3F 统一展示底面（与 1F 同矩形；以货架中心为中心对称） ---------------- */
  const workDecks =
    ((layout.structure as unknown as { workDecks?: { floor: FloorId; y: number; rects: [number, number, number, number][] }[] })
      .workDecks ?? []);
  // 货架贯穿区（21.4m 高，贯穿三层）：2F/3F 展示底面在此开洞，避免板穿货架。
  // 三层外轮廓仍完全一致（同一 displayBase），只是上层在货架区挖空。
  const rackHole = (layout.structure as unknown as { rackHole?: [number, number, number, number] }).rackHole;
  const splitAroundHole = (r: [number, number, number, number], h: [number, number, number, number]): [number, number, number, number][] => {
    const [x0, z0, x1, z1] = r;
    const [hx0, hz0, hx1, hz1] = h;
    if (hx1 <= x0 || hx0 >= x1 || hz1 <= z0 || hz0 >= z1) return [r];
    const out: [number, number, number, number][] = [];
    if (z0 < hz0) out.push([x0, z0, x1, Math.min(z1, hz0)]);            // 北侧整条
    if (z1 > hz1) out.push([x0, Math.max(z0, hz1), x1, z1]);            // 南侧整条
    if (x0 < hx0) out.push([x0, Math.max(z0, hz0), Math.min(x1, hx0), Math.min(z1, hz1)]); // 西侧
    if (x1 > hx1) out.push([Math.max(x0, hx1), Math.max(z0, hz0), x1, Math.min(z1, hz1)]); // 东侧
    return out.filter((q) => q[2] - q[0] > 0.3 && q[3] - q[1] > 0.3);
  };
  for (const wd of workDecks) {
    const g = floorGroups[wd.floor];
    const rects = rackHole ? wd.rects.flatMap((r) => splitAroundHole(r, rackHole)) : wd.rects;
    for (const r of rects) {
      const w = r[2] - r[0], d = r[3] - r[1];
      if (w < 0.5 || d < 0.5) continue;
      // HT1/HT2 是贯穿井道，2F/3F 展示楼板在井道平面位置留出贯通孔（不盖住提升机）：
      // 只留几何外廓原位，不是实测结构开洞；底面无锯齿分割，便于逐层看清提升机。
      const shafts = layout.lifts.map((l) => [l.x - l.width / 2, l.z - l.depth / 2, l.x + l.width / 2, l.z + l.depth / 2] as [number, number, number, number]);
      const rectsWithoutShafts = shafts.reduce((rs, sxz) => rs.flatMap((q) => splitAroundHole(q, sxz)), [r] as [number, number, number, number][]);
      for (const q of rectsWithoutShafts) {
        const qw = q[2] - q[0], qd = q[3] - q[1];
        if (qw < 0.05 || qd < 0.05) continue;
        // 楼板盒用去顶面的几何（只有侧面+底面）：顶面交给 floor-slab-top 平面唯一绘制。
        // 之前盒顶在 wd.y、平面在 wd.y+0.008，仅隔 8mm，远视角下（视距 ≳180m）深度精度不足，
        // 整块地坪会在两张面之间成片翻转闪烁（z-fighting）。盒子顶沿与平面齐平（wd.y+0.008）。
        const slab = new THREE.Mesh(unitBoxOpenTop, mats.slabEdge);
        slab.scale.set(qw, 0.17, qd);
        slab.position.set((q[0] + q[2]) / 2, wd.y + 0.008 - 0.085, (q[1] + q[3]) / 2);
        slab.castShadow = true;
        slab.receiveShadow = true;
        slab.name = `floor-slab-${wd.floor}`;
        g.add(slab);
        // 顶面平面与楼板同尺寸（不再内缩 0.1m，否则去掉盒顶后边缘会露出一圈空隙）
        addGroundPlane(g, q, wd.y + 0.008, `floor-slab-top-${wd.floor}`);
      }
    }
  }

  /* ---------------- 立库展示底面之外的设备局部底板（structure.pads） ----------------
   * 目前只有 3F 后道车间 2 号缠膜机 F3-WRAP2（在立库统一展示底面北界外 ~46 m）：单独铺一块小底板，
   * 不让统一展示底面为它整体外扩（2026-12-27 用户确认底面不外扩）。 */
  for (const pd of layout.structure.pads ?? []) {
    const g = floorGroups[pd.floor];
    const [x0, z0, x1, z1] = pd.rect;
    const pw = x1 - x0, pdepth = z1 - z0;
    if (pw < 0.5 || pdepth < 0.5) continue;
    const slab = new THREE.Mesh(unitBoxOpenTop, mats.slabEdge);
    slab.scale.set(pw, 0.17, pdepth);
    slab.position.set((x0 + x1) / 2, pd.y + 0.008 - 0.085, (z0 + z1) / 2);
    slab.castShadow = true;
    slab.receiveShadow = true;
    slab.name = `floor-pad-${pd.id}`;
    g.add(slab);
    addGroundPlane(g, pd.rect, pd.y + 0.008, `floor-pad-top-${pd.id}`);
  }

  /* ---------------- 2026-12-26：用户要求去掉场景中的柱（DWG 柱位渲染已移除） ---------------- */
  // 不再渲染 dwg-columns-*；structure.dwgColumns 仅保留为溯源数据（不参与画面）。

  // 人为柱梁已全部移除：不再生成 arm-deck-support-* 或 1F 柱脚垫板。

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
