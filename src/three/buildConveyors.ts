import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { SceneMaterials } from './materials';
import type { SceneTextures } from './textures';
import type { Conveyor, SiteLayout } from './types';

interface MatrixSpec {
  p: [number, number, number];
  s: [number, number, number];
  yaw?: number;
}

interface ConveyorBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  /** 可被射线拾取的实例网格；instanceDevices[i] 是逻辑设备 id */
  pickables: { mesh: THREE.InstancedMesh; instanceDevices: string[] }[];
  update: (t: number, dt: number, running: boolean) => void;
}

function buildInstanced(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  specs: MatrixSpec[],
  opts: { cast?: boolean; receive?: boolean; name?: string } = {},
): THREE.InstancedMesh | null {
  if (!specs.length) return null;
  const mesh = new THREE.InstancedMesh(geometry, material, specs.length);
  mesh.name = opts.name ?? '';
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  const dummy = new THREE.Object3D();
  specs.forEach((s, i) => {
    dummy.position.set(s.p[0], s.p[1], s.p[2]);
    dummy.rotation.set(0, s.yaw ?? 0, 0);
    dummy.scale.set(s.s[0], s.s[1], s.s[2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
  return mesh;
}

function composeLocal(
  c: Conveyor,
  local: [number, number, number],
  size: [number, number, number],
  yawOffset = 0,
): MatrixSpec {
  // 局部 X 沿输送方向，局部 Z 为宽度方向；yaw 为绕 Y 旋转
  const cos = Math.cos(c.yaw);
  const sin = Math.sin(c.yaw);
  const lx = local[0];
  const lz = local[2];
  return {
    p: [c.x + lx * cos + lz * sin, c.y + local[1], c.z - lx * sin + lz * cos],
    s: size,
    yaw: c.yaw + yawOffset,
  };
}

export function buildConveyors(
  layout: SiteLayout,
  mats: SceneMaterials,
  tex: SceneTextures,
  deviceLocations: { id: string; floor: FloorId; x: number; z: number }[],
): ConveyorBuild {
  const group = new THREE.Group();
  group.name = 'conveyors';
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[f].name = `conveyors-${f}`;
    group.add(floorGroups[f]);
  }
  const pickables: { mesh: THREE.InstancedMesh; instanceDevices: string[] }[] = [];

  const beltGeo = new THREE.BoxGeometry(1, 1, 1);

  for (const floor of ['1F', '2F', '3F'] as FloorId[]) {
    const g = floorGroups[floor];
    const items = layout.conveyors.filter((c) => c.floor === floor);
    const candidates = deviceLocations.filter((d) => d.floor === floor);
    const logical = (c: Conveyor): string | null => {
      if (!candidates.length) return null;
      let best: { id: string; d: number } | null = null;
      for (const d of candidates) {
        const dist = Math.hypot(d.x - c.x, d.z - c.z);
        if (!best || dist < best.d) best = { id: d.id, d: dist };
      }
      return best?.id ?? null;
    };
    const instanceDevices = items.map((c) => logical(c) ?? '');

    const belts: MatrixSpec[] = [];
    const frames: MatrixSpec[] = [];
    const guides: MatrixSpec[] = [];
    const legs: MatrixSpec[] = [];
    const motors: MatrixSpec[] = [];
    const feet: MatrixSpec[] = [];
    const cartonsBlue: MatrixSpec[] = [];
    const cartonsGold: MatrixSpec[] = [];
    const cartonsKraft: MatrixSpec[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const c = items[idx];
      const L = c.length;
      const w = c.width;
      const h = c.deckHeight;
      // 皮带/链条面
      belts.push(composeLocal(c, [0, h + 0.025, 0], [L, 0.035, w * 0.8]));
      // 侧梁（左右各一）
      frames.push(composeLocal(c, [0, h - 0.06, w / 2 - 0.03], [L, 0.16, 0.06]));
      frames.push(composeLocal(c, [0, h - 0.06, -w / 2 + 0.03], [L, 0.16, 0.06]));
      // 底部纵梁
      frames.push(composeLocal(c, [0, h - 0.22, w / 2 - 0.09], [L - 0.1, 0.07, 0.055]));
      frames.push(composeLocal(c, [0, h - 0.22, -w / 2 + 0.09], [L - 0.1, 0.07, 0.055]));
      // 黄色护栏条
      guides.push(composeLocal(c, [0, h + 0.14, w / 2 - 0.045], [Math.max(0.4, L - 0.16), 0.075, 0.035]));
      guides.push(composeLocal(c, [0, h + 0.14, -w / 2 + 0.045], [Math.max(0.4, L - 0.16), 0.075, 0.035]));
      // 支腿
      const legH = Math.max(0.22, h - 0.14);
      for (const lx of [-(L / 2 - Math.min(0.16, L * 0.2)), L / 2 - Math.min(0.16, L * 0.2)]) {
        for (const lz of [-(w / 2 - 0.08), w / 2 - 0.08]) {
          legs.push(composeLocal(c, [lx, legH / 2, lz], [0.06, legH, 0.06]));
          feet.push(composeLocal(c, [lx, 0.022, lz], [0.18, 0.044, 0.18]));
        }
      }
      // 驱动电机（部分段）
      if (idx % 5 === 2) {
        motors.push(composeLocal(c, [L * 0.22, h - 0.1, w / 2 + 0.12], [0.34, 0.22, 0.22]));
      }
      // 少数货物箱（在皮带上）
      const shouldPlace =
        L >= 0.95 &&
        w >= 0.8 &&
        (c.zone === 'PICK' || c.zone === 'EAST' || c.zone === 'INBOUND') &&
        idx % 13 === 4;
      if (shouldPlace) {
        const variant = idx % 3;
        const spec = composeLocal(c, [0, h + 0.045 + 0.22, 0.03], variant === 2 ? [0.6, 0.42, 0.5] : [0.52, 0.38, 0.46], (idx % 7) * 0.015);
        if (variant === 0) cartonsBlue.push(spec);
        else if (variant === 1) cartonsGold.push(spec);
        else cartonsKraft.push(spec);
      }
    }

    const beltMesh = buildInstanced(g, beltGeo, mats.belt, belts, { name: `belt-${floor}`, cast: false });
    if (beltMesh) pickables.push({ mesh: beltMesh, instanceDevices });
    const frameMesh = buildInstanced(g, beltGeo, mats.galvanized, frames, { name: `conv-frame-${floor}` });
    if (frameMesh) pickables.push({ mesh: frameMesh, instanceDevices });
    const guideMesh = buildInstanced(g, beltGeo, mats.safetyYellow, guides, { name: `conv-guides-${floor}` });
    if (guideMesh) pickables.push({ mesh: guideMesh, instanceDevices });
    const legMesh = buildInstanced(g, beltGeo, mats.steelDark, legs, { name: `conv-legs-${floor}` });
    if (legMesh) pickables.push({ mesh: legMesh, instanceDevices });
    buildInstanced(g, beltGeo, mats.steelDark, motors, { name: `conv-motors-${floor}` });
    buildInstanced(g, beltGeo, mats.steelDark, feet, { name: `conv-feet-${floor}`, cast: false });

    // 纸箱（成品箱）——使用独立材质与实例
    const place = (specs: MatrixSpec[], mat: THREE.Material, name: string) => {
      if (!specs.length) return;
      const m = buildInstanced(g, beltGeo, mat, specs, { name: `${name}-${floor}` });
      if (m) pickables.push({ mesh: m, instanceDevices: specs.map(() => candidates[0]?.id ?? '') });
    };
    // 对于纸箱的拾取映射，用最近的逻辑输送线；重新构造逐实例映射（顺序与 specs 一致）
    const placeMapped = (specs: MatrixSpec[], mat: THREE.Material, name: string) => {
      if (!specs.length) return;
      const m = buildInstanced(g, beltGeo, mat, specs, { name: `${name}-${floor}` });
      if (!m) return;
      const ids = specs.map((s) => {
        if (!candidates.length) return '';
        let best = candidates[0];
        let bd = Infinity;
        for (const d of candidates) {
          const dd = Math.hypot(d.x - s.p[0], d.z - s.p[2]);
          if (dd < bd) {
            bd = dd;
            best = d;
          }
        }
        return best.id;
      });
      pickables.push({ mesh: m, instanceDevices: ids });
    };
    placeMapped(cartonsBlue, mats.boxTissueBlue, 'carton-blue');
    placeMapped(cartonsGold, mats.boxTissueGold, 'carton-gold');
    placeMapped(cartonsKraft, mats.boxKraft, 'carton-kraft');
    void place;
  }

  let phase = 0;
  return {
    group,
    floorGroups,
    pickables,
    update(_t, dt, running) {
      phase = (phase + dt * 0.33) % 1;
      tex.belt.offset.x = running ? -phase * 0.85 : 0;
    },
  };
}
