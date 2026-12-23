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
  // 链轮轴线沿局部 Z（横向），外缘在两端绕过纵梁——与现场 04_Murata_cv 双链单元一致。
  const sprocketGeo = new THREE.CylinderGeometry(1, 1, 1, 16);
  sprocketGeo.rotateX(Math.PI / 2);

  for (const floor of ['1F', '2F', '3F'] as FloorId[]) {
    const g = floorGroups[floor];
    const items = layout.conveyors.filter((c) => c.floor === floor);
    const legacyItems = items.filter((c) => c.template !== 'murata');
    const murataItems = items.filter((c) => c.template === 'murata');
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

    /* -------------------- 通用链/辊道/皮带（历史派生数据） -------------------- */
    const legacyDevices = legacyItems.map((c) => logical(c) ?? '');
    const belts: MatrixSpec[] = [];
    const frames: MatrixSpec[] = [];
    const guides: MatrixSpec[] = [];
    const legs: MatrixSpec[] = [];
    const motors: MatrixSpec[] = [];
    const feet: MatrixSpec[] = [];
    const cartonsBlue: MatrixSpec[] = [];
    const cartonsGold: MatrixSpec[] = [];
    const cartonsKraft: MatrixSpec[] = [];

    for (let idx = 0; idx < legacyItems.length; idx++) {
      const c = legacyItems[idx];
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
    if (beltMesh) pickables.push({ mesh: beltMesh, instanceDevices: legacyDevices });
    const frameMesh = buildInstanced(g, beltGeo, mats.galvanized, frames, { name: `conv-frame-${floor}` });
    if (frameMesh) pickables.push({ mesh: frameMesh, instanceDevices: legacyDevices });
    const guideMesh = buildInstanced(g, beltGeo, mats.safetyYellow, guides, { name: `conv-guides-${floor}` });
    if (guideMesh) pickables.push({ mesh: guideMesh, instanceDevices: legacyDevices });
    const legMesh = buildInstanced(g, beltGeo, mats.steelDark, legs, { name: `conv-legs-${floor}` });
    if (legMesh) pickables.push({ mesh: legMesh, instanceDevices: legacyDevices });
    buildInstanced(g, beltGeo, mats.steelDark, motors, { name: `conv-motors-${floor}` });
    buildInstanced(g, beltGeo, mats.steelDark, feet, { name: `conv-feet-${floor}`, cast: false });

    // 纸箱（成品箱）——使用独立材质与实例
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

    /* -------------------- 1F 西端靠货架 Murata 双链机组 -------------------- */
    if (murataItems.length) {
      const devices = murataItems.map((c) => logical(c) ?? '');
      const sideBeams: MatrixSpec[] = [];
      const endBeams: MatrixSpec[] = [];
      const crossRails: MatrixSpec[] = [];
      const decks: MatrixSpec[] = [];
      const chainBeds: MatrixSpec[] = [];
      const chainLinks: MatrixSpec[] = [];
      const sprockets: MatrixSpec[] = [];
      const guards: MatrixSpec[] = [];
      const motorBodies: MatrixSpec[] = [];
      const gearboxHousings: MatrixSpec[] = [];
      const motorFans: MatrixSpec[] = [];
      const unitLegs: MatrixSpec[] = [];
      const levelFeet: MatrixSpec[] = [];
      const sensorPosts: MatrixSpec[] = [];
      const sensors: MatrixSpec[] = [];

      const LINK_PITCH = 0.115;
      const LINK_LEN = 0.078;

      for (const c of murataItems) {
        const L = c.length;
        const w = c.width;
        const h = c.deckHeight;
        const chainZ = w / 2 - 0.135;
        const beamZ = w / 2 - 0.055;
        const deckW = Math.max(0.56, 2 * (chainZ - 0.065));
        const motorLen = Math.min(0.5, L * 0.36);

        // 现场蓝漆纵梁/端座：两根长侧梁 + 两端封板 + 底部横撑
        sideBeams.push(composeLocal(c, [0, h - 0.15, beamZ], [L - 0.02, 0.31, 0.10]));
        sideBeams.push(composeLocal(c, [0, h - 0.15, -beamZ], [L - 0.02, 0.31, 0.10]));
        endBeams.push(composeLocal(c, [-(L / 2 - 0.045), h - 0.19, 0], [0.09, 0.22, w - 0.02]));
        endBeams.push(composeLocal(c, [L / 2 - 0.045, h - 0.19, 0], [0.09, 0.22, w - 0.02]));
        for (const rx of [-L * 0.3, 0, L * 0.3]) {
          crossRails.push(composeLocal(c, [rx, h - 0.19, 0], [0.10, 0.12, w - 0.20]));
        }

        // 中央钢蓝台面（低于两侧链条面）
        decks.push(composeLocal(c, [0, h - 0.055, 0], [L - 0.11, 0.055, deckW]));

        // 左右两条链道：暗色承托条 + 逐节链板（两条链，不再是整张皮带）
        for (const sz of [-1, 1]) {
          const z = sz * chainZ;
          chainBeds.push(composeLocal(c, [0, h - 0.012, z], [L - 0.07, 0.03, 0.13]));
          const first = -L / 2 + 0.072;
          const last = L / 2 - 0.072;
          const n = Math.max(3, Math.floor((last - first) / LINK_PITCH) + 1);
          for (let k = 0; k < n; k++) {
            const lx = Math.min(last, first + k * LINK_PITCH);
            chainLinks.push(composeLocal(c, [lx, h + 0.012, z], [LINK_LEN, 0.026, 0.088]));
          }
          // 两端外露链轮
          sprockets.push(composeLocal(c, [L / 2 - 0.008, h - 0.07, z], [0.092, 0.092, 0.115]));
          sprockets.push(composeLocal(c, [-L / 2 + 0.008, h - 0.07, z], [0.092, 0.092, 0.115]));
        }

        // 驱动：每单元一套减速电机，居中卧装；黄色护边对称布置在电机两侧
        motorBodies.push(composeLocal(c, [-0.025, h + 0.105, 0], [0.30, 0.215, 0.255]));
        motorBodies.push(composeLocal(c, [0.0, h + 0.215, 0], [0.21, 0.045, 0.20]));
        gearboxHousings.push(composeLocal(c, [0.205, h + 0.085, 0], [0.18, 0.185, 0.225]));
        motorFans.push(composeLocal(c, [-0.195, h + 0.115, 0], [0.075, 0.155, 0.16]));
        for (const sz of [-1, 1]) {
          guards.push(composeLocal(c, [0.0, h + 0.032, sz * Math.min(chainZ - 0.105, 0.36)], [motorLen, 0.068, 0.085]));
        }

        // 支腿、地脚：与现场照片的落地安装一致
        const legH = Math.max(0.2, h - 0.31);
        for (const lx of [-(L / 2 - 0.24), L / 2 - 0.24]) {
          for (const sz of [-1, 1]) {
            const z = sz * (beamZ - 0.01);
            unitLegs.push(composeLocal(c, [lx, legH / 2 + 0.022, z], [0.065, legH, 0.065]));
            levelFeet.push(composeLocal(c, [lx, 0.022, z], [0.17, 0.044, 0.17]));
          }
        }

        // DWG 的 rot 0°/180° 交替：决定端部光电支架朝向（朝货架/朝外）
        sensorPosts.push(composeLocal(c, [L / 2 - 0.17, h + 0.135, beamZ + 0.018], [0.035, 0.25, 0.035]));
        sensors.push(composeLocal(c, [L / 2 - 0.17, h + 0.275, beamZ + 0.018], [0.085, 0.11, 0.065]));
      }

      const nameOf = (part: string) => `murata-${part}-${floor}`;
      const addPick = (mesh: THREE.InstancedMesh | null) => {
        if (mesh) pickables.push({ mesh, instanceDevices: devices });
      };
      addPick(buildInstanced(g, beltGeo, mats.convBlue, sideBeams, { name: nameOf('side-beams') }));
      buildInstanced(g, beltGeo, mats.convBlueDark, endBeams, { name: nameOf('end-beams') });
      buildInstanced(g, beltGeo, mats.convBlueDark, crossRails, { name: nameOf('cross-rails') });
      addPick(buildInstanced(g, beltGeo, mats.convBlueDark, decks, { name: nameOf('decks') }));
      buildInstanced(g, beltGeo, mats.steelDark, chainBeds, { name: nameOf('chain-beds') });
      buildInstanced(g, beltGeo, mats.steel, chainLinks, { name: nameOf('chain-links'), cast: false });
      buildInstanced(g, sprocketGeo, mats.steelDark, sprockets, { name: nameOf('sprockets') });
      buildInstanced(g, beltGeo, mats.safetyYellow, guards, { name: nameOf('motor-guards') });
      addPick(buildInstanced(g, beltGeo, mats.steelDark, motorBodies, { name: nameOf('motors') }));
      buildInstanced(g, beltGeo, mats.steel, gearboxHousings, { name: nameOf('gearboxes') });
      buildInstanced(g, beltGeo, mats.steelLight, motorFans, { name: nameOf('motor-fans') });
      buildInstanced(g, beltGeo, mats.convBlue, unitLegs, { name: nameOf('legs') });
      buildInstanced(g, beltGeo, mats.galvanized, levelFeet, { name: nameOf('feet'), cast: false });
      buildInstanced(g, beltGeo, mats.galvanized, sensorPosts, { name: nameOf('sensor-posts'), cast: false });
      buildInstanced(g, beltGeo, mats.structureDark, sensors, { name: nameOf('sensors'), cast: false });
    }
  }

  let phase = 0;
  return {
    group,
    floorGroups,
    pickables,
    update(_t, dt, running) {
      phase = (phase + dt * 0.33) % 1;
      // 仅通用皮带使用滚动贴图；双链机组的链板/链轮为独立实体。
      tex.belt.offset.x = running ? -phase * 0.85 : 0;
    },
  };
}
