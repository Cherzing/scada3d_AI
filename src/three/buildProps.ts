import * as THREE from 'three';
import type { FloorId } from '@shared/protocol';
import type { SceneMaterials } from './materials';
import type { SceneTextures } from './textures';
import { makeStencilTexture } from './textures';
import type { SiteLayout } from './types';
import { addBox, addInstancedBoxes, type BoxSpec } from './buildHall';
import { mergeStaticMeshes } from './mergeStatic';

interface PropBuild {
  group: THREE.Group;
  floorGroups: Record<FloorId, THREE.Group>;
  pickables: THREE.Object3D[];
  update: (t: number, dt: number) => void;
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 把 props 里的静态 mesh 按材质合批（每层每种材质一个 draw call）。
 * 跳过有 deviceId 的静态拾取组（如提升机/缠膜机）与 InstancedMesh；合批失败的分桶保留原对象。
 */
function mergeStaticProps(floorGroups: Record<FloorId, THREE.Group>) {
  for (const fg of Object.values(floorGroups)) {
    mergeStaticMeshes(fg, {
      skip: (mesh) => {
        let p: THREE.Object3D | null = mesh.parent;
        while (p && p !== fg) {
          if (p.userData?.deviceId) return true; // 可拾取设备组不拆
          p = p.parent;
        }
        return false;
      },
    });
  }
}

export function buildProps(layout: SiteLayout, mats: SceneMaterials, tex: SceneTextures): PropBuild {
  const group = new THREE.Group();
  group.name = 'props';
  const floorGroups: Record<FloorId, THREE.Group> = {
    '1F': new THREE.Group(),
    '2F': new THREE.Group(),
    '3F': new THREE.Group(),
  };
  for (const f of ['1F', '2F', '3F'] as FloorId[]) {
    floorGroups[f].name = `props-${f}`;
    group.add(floorGroups[f]);
  }
  const pickables: THREE.Object3D[] = [];
  const lightweight = (layout.structure as unknown as { mode?: string }).mode === 'asrs-only';
  const railPosts: BoxSpec[] = [];
  const railBars: BoxSpec[] = [];
  const fencePanels: THREE.Mesh[] = [];

  /* ---------------- 1F CAD 围栏 ---------------- */
  for (const f of layout.fences) {
    const g = floorGroups[f.floor];
    const len = Math.max(0.6, f.length);
    const h = Math.min(2.05, Math.max(1.3, f.height - 0.15));
    const sub = new THREE.Group();
    sub.position.set(f.x, 0, f.z);
    sub.rotation.y = f.yaw;
    g.add(sub);
    // 网片
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(len * 0.96, h - 0.18), mats.fence);
    panel.position.set(0, 0.1 + (h - 0.18) / 2, 0);
    panel.renderOrder = 3;
    panel.castShadow = false;
    sub.add(panel);
    fencePanels.push(panel);
    // 立柱与上下横杆
    railPosts.push({ p: [f.x + Math.cos(f.yaw) * -len / 2, h / 2, f.z - Math.sin(f.yaw) * -len / 2], s: [0.07, h, 0.07] });
    railPosts.push({ p: [f.x + Math.cos(f.yaw) * len / 2, h / 2, f.z - Math.sin(f.yaw) * len / 2], s: [0.07, h, 0.07] });
    const bar = (y: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, 0.055, 0.055), mats.safetyYellow);
      m.position.set(0, y, 0);
      m.castShadow = false;
      sub.add(m);
    };
    bar(h - 0.045);
    bar(0.14);
    // 底座
    const foot = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.22), mats.steelDark);
    foot.position.set(0, 0.03, 0);
    foot.receiveShadow = true;
    sub.add(foot);
  }
  addInstancedBoxes(group, mats.safetyYellow, railPosts, { name: 'fence-posts' });
  addInstancedBoxes(group, mats.safetyYellow, railBars, { name: 'fence-rails' });

  /* ---------------- 控制柜（CAD 12 台） ---------------- */
  for (const c of layout.controlCases) {
    const g = floorGroups[c.floor];
    const sub = new THREE.Group();
    sub.position.set(c.x, 0, c.z);
    sub.rotation.y = c.yaw;
    g.add(sub);
    addBox(sub, mats.steelLight, [0.96, 2.0, 0.42], [0, 1.0, 0], { name: 'control-cabinet' });
    addBox(sub, mats.steelDark, [0.86, 1.86, 0.04], [0, 1.02, 0.225], { cast: false });
    addBox(sub, mats.steelDark, [1.04, 0.09, 0.5], [0, 2.05, 0]);
    addBox(sub, mats.structureDark, [0.98, 0.1, 0.46], [0, 0.05, 0]);
    // HMI 屏
    const hmiMat = mats.emissiveCool.clone();
    hmiMat.emissiveIntensity = 1.3;
    hmiMat.color.set('#07111c');
    addBox(sub, hmiMat, [0.46, 0.3, 0.025], [-0.12, 1.52, 0.252], { cast: false, receive: false });
    // 按钮/指示灯
    for (let i = 0; i < 4; i++) {
      const col = i === 0 ? mats.emissiveRed : i === 1 ? mats.emissiveAmber : i === 2 ? mats.emissiveGreen : mats.steelLight;
      addBox(sub, col, [0.05, 0.05, 0.02], [0.24, 1.68 - i * 0.12, 0.255], { cast: false, receive: false });
    }
    addBox(sub, mats.steelDark, [0.68, 0.24, 0.025], [0, 1.05, 0.255], { cast: false });
    addBox(sub, mats.hazard, [0.24, 0.13, 0.012], [0.27, 1.72, 0.256], { cast: false, receive: false });
    // 柜顶警示灯
    addBox(sub, mats.emissiveAmber, [0.055, 0.12, 0.055], [0.33, 2.17, 0.08], { cast: false, receive: false });
  }

  /* ---------------- 提升机：HT1 / HT2（DWG A$C0618425C，两台贯穿 1F–3F，纯静态） ----------------
   * DWG 两层设备详图给出平面外廓 2.300 × 2.300 m，并给出 1F/2F/3F 同一竖井的重复实例。
   * 这里建一个连续的低模框架（贯穿三个展示层），不再用 2F 东端「连续提升机_2」的尺寸。
   * 门架、导轨、静止载货台只是静态说明轮廓；不表示已确认的驱动/层门细节，也不绑定遥测。 */
  for (const l of layout.lifts) {
    const sub = new THREE.Group();
    const halfW = l.width / 2;
    const halfD = l.depth / 2;
    const H = l.modelHeight;
    sub.name = `lift-${l.id}`;
    sub.position.set(l.x, l.y, l.z);
    sub.rotation.y = l.yaw;
    sub.userData.deviceId = l.id;
    sub.userData.kind = 'lift';
    sub.userData.staticModel = true;
    sub.userData.servedFloors = ['1F', '2F', '3F'];
    group.add(sub); // 贯穿三层：挂在 props 根组，不能只挂 floorGroups['1F']；楼层过滤时由 WarehouseScene 显式控制
    const floorBands = [{ id: '1F', elev: 0 }, { id: '2F', elev: 6 }, { id: '3F', elev: 12 }];
    // 只给1F建底座/地沟警示边框，2F/3F 是贯通井道不重复做底
    addBox(sub, mats.steelDark, [l.width, 0.08, l.depth], [0, 0.04, 0], { name: 'lift-base' });
    addBox(sub, mats.hazard, [l.width - 0.12, 0.012, l.depth - 0.12], [0, 0.086, 0], { cast: false, receive: false, name: 'lift-base-hazard' });
    // 连续四角立柱；每个楼层标高做一圈导向横梁和门架（保留三层贯通的视觉分段）。
    for (const dx of [-halfW + 0.07, halfW - 0.07]) for (const dz of [-halfD + 0.07, halfD - 0.07]) {
      addBox(sub, mats.steelDark, [0.11, H - 0.12, 0.11], [dx, 0.08 + (H - 0.12) / 2, dz], { name: 'lift-post' });
    }
    for (const fl of floorBands) {
      const yy = fl.elev + 2.86;
      // 顶部/层间横梁
      for (const dz of [-halfD + 0.07, halfD - 0.07]) addBox(sub, mats.structureMid, [l.width - 0.14, 0.085, 0.1], [0, yy, dz], { name: 'lift-chord' });
      for (const dx of [-halfW + 0.07, halfW - 0.07]) addBox(sub, mats.structureMid, [0.1, 0.085, l.depth - 0.14], [dx, yy, 0], { name: 'lift-chord' });
      for (const dz of [-1, 1]) addBox(sub, mats.steelLight, [l.width - 0.3, 0.05, 0.065], [0, fl.elev + 0.25, dz * (halfD - 0.3)], { name: 'lift-level-sill' });
      // 每层一个简化的黄色门框（非真实门数/层门的实测复刻，仅展示停靠楼层）
      addBox(sub, mats.safetyYellow, [1.28, 0.09, 0.065], [0, fl.elev + 2.31, halfD + 0.014], { name: 'lift-landing-frame' });
      for (const dx of [-0.685, 0.685]) addBox(sub, mats.safetyYellow, [0.09, 2.3, 0.065], [dx, fl.elev + 1.19, halfD + 0.014], { name: 'lift-landing-frame' });
    }
    // 竖向主导向轨（左右两侧、两深向）
    for (const dx of [-halfW + 0.31, halfW - 0.31]) for (const dz of [-0.52, 0.52]) {
      addBox(sub, mats.steelLight, [0.055, H - 0.45, 0.055], [dx, 0.115 + (H - 0.45) / 2, dz], { cast: false, name: 'lift-guide-rail' });
    }
    // 顶部驱动与承重梁：只是静止视形，不亮灯。
    addBox(sub, mats.structureMid, [l.width - 0.14, 0.16, 0.24], [0, H - 0.2, -0.28], { name: 'lift-top-carrier' });
    addBox(sub, mats.steelLight, [0.62, 0.38, 0.52], [0, H - 0.52, -0.34], { name: 'lift-drive' });
    // 背面安全网（1F 至 3F 连续），还有层间操作侧中立柱。
    const meshH = H - 0.7;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(l.width - 0.28, meshH), mats.fence);
    mesh.position.set(0, 0.08 + meshH / 2, -halfD + 0.06);
    mesh.name = 'lift-rear-guard';
    mesh.castShadow = false;
    sub.add(mesh);
    // 静止载货台：固定在 1F 低位，不绑定任何遥测或逐帧位移。
    const carriage = new THREE.Group();
    carriage.name = 'lift-carriage';
    carriage.position.y = 0.44;
    sub.add(carriage);
    addBox(carriage, mats.safetyYellow, [l.width - 0.58, 0.12, l.depth - 0.68], [0, 0, 0], { name: 'lift-carriage-deck' });
    for (const dz of [-1, 1]) addBox(carriage, mats.steelDark, [l.width - 0.56, 0.15, 0.09], [0, 0.05, dz * (halfD - 0.38)], { name: 'lift-carriage-lip' });
    for (const dx of [-1, 1]) addBox(carriage, mats.steelDark, [0.08, 0.15, l.depth - 0.84], [dx * (halfW - 0.32), 0.05, 0], { name: 'lift-carriage-lip' });
    for (const dx of [-0.62, 0.62]) for (const dz of [-0.42, 0.42]) addBox(carriage, mats.steel, [0.085, 0.38, 0.085], [dx, 0.24, dz], { name: 'lift-carriage-guide-roller' });
    // 静态框架按材质合批；子组保留 deviceId 供单击/双击查看静态模型。
    mergeStaticMeshes(sub);
    pickables.push(sub);
  }

  // asrs-only 只启用静态提升机；缠膜机由 buildAux 建、地面标注也由 buildAux 建，
  // 其他道具（空托盘垛/锥桶/灭火器/拣选工位）仍保持不建，不引入无关的演示装饰。
  if (lightweight) {
    mergeStaticProps(floorGroups);
    return { group, floorGroups, pickables, update() {} };
  }

  /* ---------------- 缠膜机（4 台，非 asrs-only 旧完整场景分支） ---------------- */
  const turrets: { obj: THREE.Group; id: string; phase: number }[] = [];
  for (const w of layout.wrappers) {
    const g = floorGroups[w.floor];
    const sub = new THREE.Group();
    sub.name = `wrapper-${w.id}`;
    sub.position.set(w.x, w.y + 0.02, w.z);
    sub.userData.deviceId = w.id;
    g.add(sub);
    // 底座
    addBox(sub, mats.steelDark, [3.5, 0.16, 3.2], [0, 0.08, 0]);
    // 转盘
    const turret = new THREE.Group();
    turret.position.y = 0.17;
    sub.add(turret);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.42, 0.12, 40), mats.steelDark);
    disc.position.y = 0.06;
    disc.castShadow = true;
    disc.receiveShadow = true;
    turret.add(disc);
    // 托盘 + 纸品
    addBox(turret, mats.wood, [1.18, 0.14, 0.98], [0, 0.19, 0]);
    addBox(turret, mats.boxTissueBlue, [1.04, 0.38, 0.86], [0, 0.46, 0]);
    addBox(turret, mats.boxTissueGold, [1.04, 0.38, 0.86], [0, 0.85, 0]);
    addBox(turret, mats.boxTissueBlue, [0.5, 0.32, 0.86], [-0.27, 1.21, 0]);
    addBox(turret, mats.boxTissueBlue, [0.5, 0.32, 0.86], [0.27, 1.21, 0]);
    const filmMat = mats.glass.clone();
    filmMat.color.set('#E7EEF2');
    filmMat.opacity = 0.24;
    filmMat.roughness = 0.12;
    const film = addBox(turret, filmMat, [1.16, 0.98, 0.98], [0, 0.8, 0], { cast: false });
    film.renderOrder = 5;
    // 立式膜架
    addBox(sub, mats.steelDark, [0.22, 2.6, 0.26], [1.82, 1.3, 0]);
    addBox(sub, mats.structureMid, [0.16, 2.1, 0.2], [1.82, 1.25, 0]);
    addBox(sub, mats.steelLight, [0.12, 0.4, 0.12], [1.82, 0.2, 0]);
    addBox(sub, mats.steelLight, [0.36, 0.5, 0.36], [1.74, 2.15, 0.0]);
    const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.62, 20), mats.glass);
    roll.rotation.z = Math.PI / 2;
    roll.position.set(1.68, 2.0, 0.25);
    sub.add(roll);
    addBox(sub, mats.emissiveAmber, [0.07, 0.1, 0.07], [1.82, 2.72, 0.0], { cast: false, receive: false });
    // 安全围栏（三面）
    for (const side of [-1, 1]) {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.5), mats.fence);
      panel.position.set(side * 1.9, 0.85, 0.5);
      panel.rotation.y = Math.PI / 2;
      sub.add(panel);
      for (const z of [-0.7, 1.7]) addBox(sub, mats.safetyYellow, [0.06, 1.7, 0.06], [side * 1.9, 0.85, z]);
    }
    // 操作屏
    addBox(sub, mats.steelDark, [0.4, 1.1, 0.25], [-1.85, 0.55, 1.5]);
    addBox(sub, mats.emissiveCool, [0.28, 0.2, 0.03], [-1.85, 0.86, 1.63], { cast: false, receive: false });
    // 上下料衔接辊道
    addBox(sub, mats.galvanized, [2.8, 0.56, 0.9], [-2.9, 0.34, 0]);
    for (const z of [-0.38, 0.38]) addBox(sub, mats.steelDark, [2.8, 0.08, 0.06], [-2.9, 0.66, z], { cast: false });
    // 静态部分按材质合并；转盘子树逐帧旋转，单独合并且不与机身混批
    const underTurret = (mesh: THREE.Mesh) => {
      let p: THREE.Object3D | null = mesh;
      while (p && p !== sub) {
        if (p === turret) return true;
        p = p.parent;
      }
      return false;
    };
    mergeStaticMeshes(sub, { skip: underTurret });
    mergeStaticMeshes(turret);
    pickables.push(sub);
    turrets.push({ obj: turret, id: w.id, phase: (w.x + w.z) * 0.13 });
  }

  /* ---------------- 地面标识（来自 CAD 标注） ---------------- */
  for (const label of layout.floorLabels) {
    const g = floorGroups[label.floor];
    const y = (label.floor === '1F' ? 0 : label.floor === '2F' ? 6 : 12) + 0.026;
    const t = makeStencilTexture(label.text, { width: 1024, height: 256, weight: 800, spacing: 12 });
    const mat = new THREE.MeshBasicMaterial({
      map: t,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      toneMapped: false,
      color: label.tone === 'amber' ? '#E7A94F' : label.tone === 'cyan' ? '#7AC8DC' : '#D8D2C5',
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(label.size * 4.4, label.size * 1.1), mat);
    plane.rotation.x = -Math.PI / 2;
    plane.rotation.z = -label.yaw;
    plane.position.set(label.x, y, label.z);
    plane.renderOrder = 3;
    g.add(plane);
  }

  /* ---------------- 空托盘堆垛 / 锥桶（清空区散点） ---------------- */
  const occupiedByFloor: Record<FloorId, { x: number; z: number; r: number }[]> = { '1F': [], '2F': [], '3F': [] };
  for (const c of layout.conveyors) occupiedByFloor[c.floor].push({ x: c.x, z: c.z, r: Math.max(c.length / 2, c.width / 2) + 0.8 });
  for (const a of layout.agvs) occupiedByFloor[a.floor].push({ x: a.x, z: a.z, r: 1.5 });
  for (const a of layout.arms) occupiedByFloor['3F'].push({ x: a.x, z: a.z, r: 4.2 });
  for (const f of layout.fences) occupiedByFloor[f.floor].push({ x: f.x, z: f.z, r: 0.9 });
  for (const w of layout.wrappers) occupiedByFloor[w.floor].push({ x: w.x, z: w.z, r: 4.1 });
  for (const l of layout.lifts) for (const f of ['1F', '2F', '3F'] as FloorId[]) occupiedByFloor[f].push({ x: l.x, z: l.z, r: Math.max(l.width, l.depth) / 2 + 0.2 });

  const isClear = (floor: FloorId, x: number, z: number, r: number) => {
    for (const o of occupiedByFloor[floor]) {
      if (Math.hypot(o.x - x, o.z - z) < o.r + r) return false;
    }
    if (floor !== '3F' && x > 4.2) return false;
    if (floor === '3F' && x < 113) return false;
    return true;
  };
  const findSpot = (floor: FloorId, x0: number, z0: number, r: number, tries = 40): [number, number] | null => {
    const rnd = mulberry32(Math.floor(x0 * 71 + z0 * 37 + 13));
    for (let i = 0; i < tries; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = rnd() * 5;
      const x = Math.round((x0 + Math.cos(ang) * rad) * 2) / 2;
      const z = Math.round((z0 + Math.sin(ang) * rad) * 2) / 2;
      if (isClear(floor, x, z, r)) {
        occupiedByFloor[floor].push({ x, z, r });
        return [x, z];
      }
    }
    return null;
  };

  // 空托盘堆（木色，真实堆叠）
  const palletBoard: BoxSpec[] = [];
  const palletBlock: BoxSpec[] = [];
  const stackSpots: { floor: FloorId; x: number; z: number; y: number; n: number }[] = [];
  const stackRequests: [FloorId, number, number][] = [
    ['1F', -26, 36],
    ['1F', -29, 48],
    ['1F', -27, 8],
    ['1F', -25, -22],
    ['2F', -29, 58],
    ['2F', -28, 16],
    ['3F', 120, 44],
    ['3F', 148, 40],
    ['3F', 208, 36],
  ];
  for (const [floor, x0, z0] of stackRequests) {
    const spot = findSpot(floor, x0, z0, 1.25);
    if (!spot) continue;
    const n = 6 + (Math.abs(Math.round(spot[0] * 3 + spot[1])) % 5);
    stackSpots.push({ floor, x: spot[0], z: spot[1], y: floor === '1F' ? 0 : floor === '2F' ? 6 : 12, n });
  }
  for (const st of stackSpots) {
    const g = floorGroups[st.floor];
    for (let k = 0; k < st.n; k++) {
      const y0 = st.y + k * 0.155;
      // 三根纵梁
      for (const dz of [-0.38, 0, 0.38]) palletBlock.push({ p: [st.x, y0 + 0.07, st.z + dz], s: [1.15, 0.09, 0.11] });
      // 面板
      for (let b = 0; b < 5; b++) palletBoard.push({ p: [st.x - 0.48 + b * 0.24, y0 + 0.14, st.z], s: [0.19, 0.035, 0.98] });
    }
    void g;
  }
  addInstancedBoxes(group, mats.wood, palletBoard, { name: 'empty-pallet-boards' });
  addInstancedBoxes(group, mats.wood, palletBlock, { name: 'empty-pallet-blocks' });

  // 安全锥（橙色 + 反光带）—— 几何/材质全部共享，随后随楼层静态合批
  const coneGeo = new THREE.ConeGeometry(0.17, 0.62, 16);
  const coneMat = new THREE.MeshStandardMaterial({ color: '#F06A1F', roughness: 0.55, metalness: 0.05, envMapIntensity: 0.5 });
  const coneBaseMat = mats.rubber;
  const coneBaseGeo = new THREE.BoxGeometry(0.38, 0.045, 0.38);
  const coneBandGeo = new THREE.CylinderGeometry(0.115, 0.135, 0.1, 16, 1, true);
  const coneBandMat = new THREE.MeshStandardMaterial({ color: '#EDE8DC', roughness: 0.5 });
  const coneSpots: [FloorId, number, number][] = [
    ['1F', -31, 68],
    ['1F', -31, 22],
    ['1F', -16, -34],
    ['2F', -32, 68],
    ['2F', -32, 12],
    ['2F', 118, -62],
    ['3F', 118, 68],
    ['3F', 148, 68],
    ['3F', 212, 60],
    ['3F', 212, 38],
  ];
  for (const [floor, x0, z0] of coneSpots) {
    const g = floorGroups[floor];
    for (let k = 0; k < 3; k++) {
      const px = x0 + k * 0.65;
      const pz = z0 + (k % 2) * 0.35;
      const y = floor === '1F' ? 0 : floor === '2F' ? 6 : 12;
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(px, y + 0.33, pz);
      cone.castShadow = true;
      g.add(cone);
      const base = new THREE.Mesh(coneBaseGeo, coneBaseMat);
      base.position.set(px, y + 0.025, pz);
      base.receiveShadow = true;
      g.add(base);
      const band = new THREE.Mesh(coneBandGeo, coneBandMat);
      band.position.set(px, y + 0.4, pz);
      g.add(band);
    }
  }

  // 少量灭火器 / 工具柜（墙边）
  // 2F 拣选工位：HMI 操作台 + 周转箱，让拣选层不只是输送线
  const pickStations: [number, number][] = [
    [-19, 47],
    [-17, 19],
    [-21, 1],
    [-9.5, 57],
  ];
  for (const [sx, sz] of pickStations) {
    const spot = findSpot('2F', sx, sz, 1.3);
    if (!spot) continue;
    const g = floorGroups['2F'];
    const sub = new THREE.Group();
    sub.position.set(spot[0], 6.0, spot[1]);
    g.add(sub);
    addBox(sub, mats.steelDark, [0.62, 0.07, 0.55], [0, 0.035, 0]);
    addBox(sub, mats.steel, [0.09, 1.02, 0.09], [0, 0.55, 0]);
    const head = new THREE.Group();
    head.position.set(0, 1.2, 0.02);
    head.rotation.x = -0.3;
    sub.add(head);
    addBox(head, mats.steelDark, [0.68, 0.46, 0.055], [0, 0, 0]);
    addBox(head, mats.emissiveCool, [0.56, 0.34, 0.014], [0, 0, 0.038], { cast: false, receive: false });
    addBox(sub, mats.steelDark, [0.5, 0.035, 0.24], [0, 0.96, 0.2]);
    addBox(sub, mats.emissiveAmber, [0.055, 0.045, 0.055], [0.0, 1.49, 0], { cast: false, receive: false });
    addBox(sub, mats.emissiveGreen, [0.045, 0.04, 0.045], [0.14, 1.49, 0], { cast: false, receive: false });
    // 周转箱 / 待拣纸箱
    addBox(sub, mats.boxTissueBlue, [0.48, 0.32, 0.38], [0.62, 0.16, 0.26]);
    addBox(sub, mats.boxTissueGold, [0.46, 0.3, 0.36], [0.65, 0.15, -0.25]);
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 1.55), mats.hazard);
    mat.rotation.x = -Math.PI / 2;
    mat.position.set(spot[0], 6.022, spot[1] + 0.2);
    mat.renderOrder = 2;
    g.add(mat);
  }

  // 少量灭火器 / 工具柜（墙边）—— 直接进 1F 合批组
  for (const [x, z] of [[-35, -30], [-35, 30], [70, -40], [114, -40], [214, 10]] as [number, number][]) {
    const g = floorGroups['1F'];
    addBox(g, mats.safetyRed, [0.28, 0.7, 0.28], [x, 0.35, z], { name: 'extinguisher' });
    addBox(g, mats.steelDark, [0.42, 0.04, 0.42], [x, 0.02, z]);
    addBox(g, mats.steelLight, [0.08, 0.12, 0.08], [x, 0.76, z]);
  }

  mergeStaticProps(floorGroups);

  return {
    group,
    floorGroups,
    pickables,
    update(t, dt) {
      for (const tt of turrets) {
        tt.obj.rotation.y += dt * 0.22;
      }
      // 指示灯轻微闪烁（幅度很小��
      void t;
      void tex;
    },
  };
}
