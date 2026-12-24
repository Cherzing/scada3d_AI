import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import layoutJson from '@/data/site-layout.json';
import type { SiteLayout } from './types';
import { loadSceneTextures, type SceneTextures } from './textures';
import { createMaterials, type SceneMaterials } from './materials';
import { buildHall, type HallBuild } from './buildHall';
import { buildRacks, type RackBuild } from './buildRacks';
import { buildConveyors } from './buildConveyors';
import { buildProps } from './buildProps';
import { buildEquipment, type EquipmentBuild } from './buildEquipment';
import { buildLoads } from './buildLoads';
import { loadAllModels, type ModelMap } from './models';
import { useAppStore, type SiteWithScenarios, type CameraIntent } from '@/lib/store';
import type { AlarmRecord, DeviceConfig, FloorId, TelemetrySnapshot } from '@shared/protocol';

export const SITE_LAYOUT = layoutJson as unknown as SiteLayout;

type FloorFilter = 'all' | FloorId;

export interface SceneStats {
  fps: number;
  calls: number;
  triangles: number;
  points: number;
  activeAlarms: number;
  loadedModels: number;
  totalModels: number;
}

export interface WarehouseSceneOptions {
  container: HTMLElement;
  onHover?: (deviceId: string | null, x: number, y: number) => void;
  onStats?: (stats: SceneStats) => void;
  onModelStatus?: (loaded: number, total: number) => void;
}

interface AlarmVisual {
  deviceId: string;
  group: THREE.Group;
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  beam: THREE.Mesh;
  beamMat: THREE.MeshBasicMaterial;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  phase: number;
}

const FLOOR_ELEV: Record<FloorId, number> = { '1F': 0, '2F': 6, '3F': 12 };
const SEV_COLOR: Record<string, string> = {
  critical: '#FF4B35',
  warning: '#FFB23F',
  info: '#6AC8FF',
};

/** 程序化黄昏天空（equirectangular，360° 无缝背景） */
function makeDuskSkyTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < H; y++) {
    const v = y / H;
    const elev = (0.5 - v) * Math.PI;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const az = u * Math.PI * 2;
      let r: number, g: number, b: number;
      if (elev >= 0) {
        const h = Math.min(1, elev / (Math.PI * 0.5));
        const k1 = smooth(0.0, 0.22, h);
        const k2 = smooth(0.18, 0.72, h);
        r = mix(22, 13, k1);
        g = mix(23, 21, k1);
        b = mix(30, 38, k1);
        r = mix(r, 2, k2);
        g = mix(g, 5, k2);
        b = mix(b, 12, k2);
        // 西偏北方向的余晖（与总览/拣选机位朝向一致），在低空形成一条温暖的天际线
        const du = Math.min(Math.abs(u - 0.36), 1 - Math.abs(u - 0.36));
        const glow = Math.exp(-((du / 0.15) ** 2)) * Math.exp(-(((h - 0.05) / 0.09) ** 2));
        r += glow * 46;
        g += glow * 25;
        b += glow * 12;
        const band = Math.exp(-(((h - 0.18) / 0.1) ** 2));
        const cloud = (Math.sin(az * 3 + h * 32) * 0.5 + Math.sin(az * 7 - h * 22 + 1.7) * 0.3 + Math.sin(az * 11 + h * 55) * 0.2) * band;
        r += cloud * 9;
        g += cloud * 8;
        b += cloud * 8;
      } else {
        const t = Math.min(1, -elev / (Math.PI * 0.5));
        r = mix(13, 7, t);
        g = mix(15, 9, t);
        b = mix(19, 11, t);
      }
      const i = (y * W + x) * 4;
      data[i] = Math.max(0, Math.min(255, Math.round(r)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function floorOfDevice(dev: DeviceConfig | undefined): FloorId {
  return dev?.floor ?? '1F';
}

export async function createWarehouseScene(opts: WarehouseSceneOptions): Promise<{ dispose: () => void }> {
  const { container } = opts;
  const params = new URLSearchParams(window.location.search);
  const quality = params.get('quality') ?? 'high';
  // 默认走干净的 ACES + PCF 阴影渲染；?post=on 可开启 GTAO + bloom 电影感后期
  const usePost = params.get('post') === 'on';
  const useAo = params.get('ao') !== 'off' && quality !== 'low';
  const useBloom = params.get('bloom') !== 'off' && quality !== 'low';
  const layout = SITE_LAYOUT;
  const store = useAppStore.getState();
  const site = store.site as SiteWithScenarios | null;
  const devices = store.devices;

  /* ------------------------------ 渲染器 / 场景 ------------------------------ */
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', alpha: false, stencil: false });
  const dprParam = Number(params.get('dpr') ?? '');
  const dprExplicit = Number.isFinite(dprParam) && dprParam > 0.4;
  const dprCap = dprExplicit ? Math.min(2, dprParam) : quality === 'low' ? 0.8 : 1.6;
  const baseDpr = Math.min(window.devicePixelRatio || 1, dprCap);
  // 自适应分辨率：低帧率时小幅降低像素比，恢复后再抬回；?dpr= 显式指定或 ?adaptive=off 时关闭
  const adaptiveDpr = !dprExplicit && quality !== 'low' && params.get('adaptive') !== 'off';
  let dprScale = 1;
  renderer.setPixelRatio(baseDpr * dprScale);
  renderer.setSize(container.clientWidth, container.clientHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.24;
  // 默认保留阴影；?quality=low 或 ?shadows=off 可关掉 shadow pass 换帧率。
  renderer.shadowMap.enabled = quality !== 'low' && params.get('shadows') !== 'off';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 阴影贴图低频刷新（约 10Hz）：动态投影物只有缓慢移动的堆垛机/AGV/机械臂，
  // 逐帧重绘 2048² 阴影图没有可见收益，却让每帧多跑一遍全部投影物。
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.setClearColor('#080a0d', 1);
  renderer.domElement.classList.add('twin-canvas');
  renderer.domElement.setAttribute('aria-label', '恒安重庆三期立体库三维数字孪生场景');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const skyTexture = makeDuskSkyTexture();
  scene.background = skyTexture;
  scene.backgroundIntensity = 1.0;
  scene.fog = new THREE.FogExp2('#080a0d', 0.00155);

  const width = Math.max(320, container.clientWidth);
  const height = Math.max(240, container.clientHeight);
  const camera = new THREE.PerspectiveCamera(36, width / height, 0.25, 700);
  const defaultCam = site?.cameras?.find((c) => c.id === 'overview') ?? {
    position: [-62, 54, 136] as [number, number, number],
    target: [38, 5, 2] as [number, number, number],
    fov: 34,
  };
  camera.position.set(...defaultCam.position);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...defaultCam.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.52;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.8;
  controls.screenSpacePanning = false;
  controls.minDistance = 6;
  controls.maxDistance = 260;
  controls.minPolarAngle = 0.05;
  controls.maxPolarAngle = Math.PI * 0.492;
  controls.autoRotateSpeed = 0.32;
  controls.update();

  /* ------------------------------ 环境光照 ------------------------------ */
  let envTex: THREE.Texture | null = null;
  try {
    const hdr = await new RGBELoader().loadAsync('/env/warehouse.hdr');
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    const pmrem = new THREE.PMREMGenerator(renderer);
    envTex = pmrem.fromEquirectangular(hdr).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.7;
    hdr.dispose();
    pmrem.dispose();
  } catch (e) {
    console.warn('[scene] HDR environment missing, using RoomEnvironment', e);
    const pmrem = new THREE.PMREMGenerator(renderer);
    envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.35;
    pmrem.dispose();
  }

  const hemi = new THREE.HemisphereLight('#ADC8EA', '#3A2F24', 0.88);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight('#FFE4C2', 3.35);
  keyLight.position.set(-52, 92, 74);
  keyLight.target.position.set(34, 2, 2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(quality === 'low' ? 1024 : 2048, quality === 'low' ? 1024 : 2048);
  const sc = keyLight.shadow.camera;
  sc.left = -82;
  sc.right = 104;
  sc.top = 98;
  sc.bottom = -112;
  sc.near = 10;
  sc.far = 270;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.06;
  keyLight.shadow.radius = 2.2;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const fill = new THREE.DirectionalLight('#8CB6FF', 0.9);
  fill.position.set(130, 56, -110);
  fill.target.position.set(30, 6, 10);
  scene.add(fill);
  scene.add(fill.target);

  const rim = new THREE.DirectionalLight('#FFD2A0', 0.48);
  rim.position.set(-100, 34, -60);
  rim.target.position.set(36, 8, 20);
  scene.add(rim);
  scene.add(rim.target);

  // 工位聚光（机器人码垛区 & 2F 拣选区）
  const spotArm = new THREE.SpotLight('#FFE0B8', 1150, 62, 0.72, 0.78, 1.4);
  spotArm.position.set(179, 19.0, 74);
  spotArm.target.position.set(180, 12, 60);
  scene.add(spotArm);
  scene.add(spotArm.target);
  const spotPick = new THREE.SpotLight('#D6E8FF', 950, 54, 0.8, 0.85, 1.45);
  spotPick.position.set(-14, 13.2, 42);
  spotPick.target.position.set(-16, 6, 30);
  scene.add(spotPick);
  scene.add(spotPick.target);
  const spotOut = new THREE.SpotLight('#FFE1BE', 680, 46, 0.82, 0.85, 1.45);
  spotOut.position.set(-4, 15.5, 46);
  spotOut.target.position.set(-8, 0, 34);
  scene.add(spotOut);
  scene.add(spotOut.target);

  /* ------------------------------ 材质 / 几何构建 ------------------------------ */
  const tex: SceneTextures = await loadSceneTextures(renderer.capabilities.getMaxAnisotropy());
  // 地坪贴图平铺
  tex.concreteAlbedo.wrapS = tex.concreteAlbedo.wrapT = THREE.RepeatWrapping;
  tex.wallPanel.wrapS = tex.wallPanel.wrapT = THREE.RepeatWrapping;
  tex.hazard.wrapS = tex.hazard.wrapT = THREE.RepeatWrapping;
  tex.belt.wrapS = tex.belt.wrapT = THREE.RepeatWrapping;
  const mats: SceneMaterials = createMaterials(tex);

  const hall: HallBuild = buildHall(layout, mats, tex);
  scene.add(hall.group);

  const racks: RackBuild = buildRacks(layout, mats, tex);
  scene.add(racks.group);

  // 设备到逻辑输送线的映射（用于 3D 点击）
  const sceneNodeOf = (d: DeviceConfig) => d.sceneNode ?? d.id;
  const floorCoords: { id: string; floor: FloorId; x: number; z: number }[] = [];
  for (const d of devices) {
    if (d.type !== 'conveyor') continue;
    const node =
      layout.conveyors.find((c) => c.id === sceneNodeOf(d) && c.floor === d.floor) ?? layout.conveyors.find((c) => c.id === sceneNodeOf(d));
    if (node) {
      // 以设备声明的楼层为准：个别 sceneNode（如 CP32 的 P02002）在布局里被标成 1F，
      // 若沿用节点楼层会把 2F 设备塞进 1F 候选，导致 1F 输送线点出 2F 设备
      floorCoords.push({ id: d.id, floor: d.floor, x: node.x, z: node.z });
    } else if (d.focus) floorCoords.push({ id: d.id, floor: d.floor, x: d.focus[0], z: d.focus[2] });
  }

  const conveyors = buildConveyors(layout, mats, tex, floorCoords);
  scene.add(conveyors.group);

  const props = buildProps(layout, mats, tex);
  scene.add(props.group);

  // 加载 GLB（并行；缺失时使用兜底程序化模型）
  let models: ModelMap = {};
  let loadedModels = 0;
  // 货架/缓存区只使用一种成品托盘（pallet_tissue）；pallet_kraft / pallet_roll 不再加载，
  // 避免为已弃用的货型多下载 8 MB GLB。
  const modelKeys = ['crane_single', 'crane_dual', 'agv_c10', 'agv_e10tc', 'agv_e10th', 'robot_arm', 'pallet_tissue'] as const;
  try {
    models = await loadAllModels();
    loadedModels = modelKeys.filter((k) => !!models[k]).length;
    opts.onModelStatus?.(loadedModels, modelKeys.length);
  } catch (e) {
    console.warn('[scene] model load failed; using fallback geometry', e);
  }

  const equipment: EquipmentBuild = buildEquipment(layout, mats, models);
  scene.add(equipment.group);
  // 让 AGV / 机械臂等在 floorGroups 中，堆垛机在全局组中
  // buildEquipment 已把 cranes 放在 group 中，AGV/机械臂在 floorGroups 中

  const loads = buildLoads(
    {
      arms: layout.arms.map((a) => ({ id: a.id, x: a.x, y: a.y, z: a.z })),
    },
    mats,
    racks,
    models,
  );
  scene.add(loads.group);

  // 为射线拾取补充 userData
  const pickables: THREE.Object3D[] = [];
  for (const p of [...conveyors.pickables]) {
    p.mesh.userData.instanceDevices = p.instanceDevices;
    pickables.push(p.mesh);
  }
  for (const o of equipment.pickables) pickables.push(o);
  for (const o of props.pickables) pickables.push(o);

  /* ------------------------------ 报警可视化 ------------------------------ */
  const fxGroup = new THREE.Group();
  fxGroup.name = 'alarm-fx';
  scene.add(fxGroup);
  const alarmVisuals = new Map<string, AlarmVisual>();
  let alarmSig = '';

  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(1.15, 1.42, 48),
    new THREE.MeshBasicMaterial({ color: '#FFE2B0', transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }),
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.visible = false;
  selectionRing.renderOrder = 8;
  scene.add(selectionRing);
  const selectionInner = new THREE.Mesh(
    new THREE.RingGeometry(0.45, 0.52, 32),
    new THREE.MeshBasicMaterial({ color: '#FFE2B0', transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }),
  );
  selectionInner.rotation.x = -Math.PI / 2;
  selectionInner.visible = false;
  scene.add(selectionInner);
  // 输送线选中/聚焦的落点覆盖：逻辑设备只代表整条线，地面选中环与镜头都对准被点中的那一段
  let selectionPoint: { id: string; pos: [number, number, number]; baseY: number; floor: FloorId } | null = null;

  /* ------------------------------ DOM 标注 ------------------------------ */
  const markerLayer = document.createElement('div');
  markerLayer.className = 'scene-markers';
  markerLayer.setAttribute('aria-hidden', 'false');
  container.appendChild(markerLayer);
  const markerEls = new Map<string, { el: HTMLButtonElement; alarmId: string; label: string; code: string; sev: string }>();
  let markerSig = '';
  const _v = new THREE.Vector3();

  function projectAnchor(anchor: { pos: [number, number, number] }, out: { x: number; y: number; visible: boolean }) {
    _v.set(anchor.pos[0], anchor.pos[1], anchor.pos[2]);
    _v.project(camera);
    const w = container.clientWidth;
    const h = container.clientHeight;
    out.x = (_v.x * 0.5 + 0.5) * w;
    out.y = (-_v.y * 0.5 + 0.5) * h;
    out.visible = _v.z < 1 && _v.z > -1 && out.x > -40 && out.x < w + 40 && out.y > -40 && out.y < h + 40;
  }

  /* ------------------------------ 静态锚点 ------------------------------ */
  interface Anchor {
    pos: [number, number, number];
    floor: FloorId | 'ALL';
    radius: number;
    baseY: number;
  }
  const staticAnchors = new Map<string, Anchor>();
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  for (const dev of devices) {
    const node = sceneNodeOf(dev);
    const lift = layout.lifts.find((l) => l.id === node || l.id === dev.id);
    if (lift) {
      staticAnchors.set(dev.id, { pos: [lift.x, 14.2, lift.z], floor: '1F', radius: 1.4, baseY: 0 });
      continue;
    }
    const wrapper = layout.wrappers.find((w) => w.id === node || w.id === dev.id);
    if (wrapper) {
      staticAnchors.set(dev.id, { pos: [wrapper.x, wrapper.y + 3.4, wrapper.z], floor: wrapper.floor, radius: 2.1, baseY: wrapper.y });
      continue;
    }
    if (dev.type === 'conveyor') {
      const seg = layout.conveyors.find((c) => c.id === node) ?? layout.conveyors.find((c) => c.floor === dev.floor && Math.abs(c.x - (dev.focus?.[0] ?? 0)) < 6 && Math.abs(c.z - (dev.focus?.[2] ?? 0)) < 6);
      if (seg) {
        staticAnchors.set(dev.id, { pos: [seg.x, seg.y + seg.deckHeight + 1.25, seg.z], floor: seg.floor, radius: 1.2, baseY: seg.y });
      } else if (dev.focus) {
        staticAnchors.set(dev.id, { pos: [dev.focus[0], dev.focus[1] + 1.25, dev.focus[2]], floor: dev.floor, radius: 1.2, baseY: FLOOR_ELEV[dev.floor] });
      }
    }
  }

  function resolveAnchor(deviceId: string): Anchor | null {
    const dyn = equipment.getAnchor(deviceId);
    if (dyn) {
      const dev = deviceById.get(deviceId);
      const type = dev?.type;
      let baseY = FLOOR_ELEV[dyn.floor === 'ALL' ? (dev?.floor ?? '1F') : dyn.floor];
      if (type === 'stacker') baseY = 0;
      else if (type === 'arm') baseY = 12;
      else if (type === 'agv') baseY = Math.max(0, dyn.pos[1] - 1.55);
      return { ...dyn, baseY };
    }
    const st = staticAnchors.get(deviceId);
    if (st) return st;
    const dev = deviceById.get(deviceId);
    if (dev?.focus) {
      return { pos: [dev.focus[0], dev.focus[1] + 1.5, dev.focus[2]], floor: dev.floor, radius: 1.5, baseY: FLOOR_ELEV[dev.floor] };
    }
    return null;
  }

  /* ------------------------------ 报警特效 / 标注构建 ------------------------------ */
  const beamGeo = new THREE.CylinderGeometry(0.14, 0.5, 7.6, 14, 1, true);
  const ringGeo = new THREE.RingGeometry(0.72, 1.02, 48);
  const coreGeo = new THREE.SphereGeometry(0.17, 16, 12);

  function rebuildAlarmVisuals() {
    const { alarms } = useAppStore.getState();
    const active = alarms.filter((a) => a.status === 'active' || a.status === 'acknowledged');
    // 每个设备仅取最严重的一条
    const byDevice = new Map<string, AlarmRecord>();
    for (const a of active) {
      const prev = byDevice.get(a.deviceId);
      if (!prev || (prev.severity !== 'critical' && a.severity === 'critical')) byDevice.set(a.deviceId, a);
    }
    const sig = [...byDevice.entries()].map(([d, a]) => `${d}:${a.severity}:${a.id}`).sort().join('|');
    if (sig === alarmSig) return;
    alarmSig = sig;

    for (const v of alarmVisuals.values()) {
      fxGroup.remove(v.group);
      v.ringMat.dispose();
      v.beamMat.dispose();
      v.coreMat.dispose();
    }
    alarmVisuals.clear();

    let idx = 0;
    for (const [deviceId, alarm] of byDevice) {
      const anchor = resolveAnchor(deviceId);
      if (!anchor) continue;
      const color = SEV_COLOR[alarm.severity] ?? SEV_COLOR.warning;
      const g = new THREE.Group();
      const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(anchor.pos[0], anchor.baseY + 0.08, anchor.pos[2]);
      ring.renderOrder = 9;
      g.add(ring);
      const beamMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(anchor.pos[0], anchor.baseY + 3.84, anchor.pos[2]);
      beam.renderOrder = 7;
      g.add(beam);
      const coreMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.set(anchor.pos[0], anchor.pos[1], anchor.pos[2]);
      g.add(core);
      fxGroup.add(g);
      alarmVisuals.set(deviceId, { deviceId, group: g, ring, ringMat, beam, beamMat, core, coreMat, phase: idx * 0.37 });
      idx++;
    }

    // DOM 标注：与 3D 特效一致（每设备一条）
    markerLayer.innerHTML = '';
    markerEls.clear();
    const currentFloor = useAppStore.getState().floorFilter;
    for (const [deviceId, alarm] of byDevice) {
      const anchor = resolveAnchor(deviceId);
      if (!anchor) continue;
      if (currentFloor !== 'all' && anchor.floor !== 'ALL' && anchor.floor !== currentFloor) continue;
      const dev = deviceById.get(deviceId);
      const title = dev?.name ?? alarm.deviceName ?? deviceId;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `alarm-pin alarm-pin--${alarm.severity}`;
      btn.dataset.deviceId = deviceId;
      btn.dataset.alarmId = alarm.id;
      btn.setAttribute('aria-label', `${title} ${alarm.label}`);
      btn.innerHTML = `
        <span class="alarm-pin__dot"></span>
        <span class="alarm-pin__stem"></span>
        <span class="alarm-pin__card">
          <span class="alarm-pin__meta"><span class="alarm-pin__dev">${escapeHtml(deviceId)}</span><span class="alarm-pin__sev">${alarm.severity === 'critical' ? '紧急' : alarm.severity === 'warning' ? '警告' : '提示'}</span></span>
          <span class="alarm-pin__label">${escapeHtml(alarm.label)}</span>
        </span>`;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        useAppStore.getState().selectDevice(deviceId, { alarmId: alarm.id });
      });
      markerLayer.appendChild(btn);
      markerEls.set(deviceId, { el: btn, alarmId: alarm.id, label: alarm.label, code: alarm.code, sev: alarm.severity });
    }
    markerSig = sig + '|' + currentFloor;
  }

  function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
  }

  /* ------------------------------ 相机动画 ------------------------------ */
  // 镜头飞行：注视点沿起点→终点直线缓动；相机相对注视点的偏移按球坐标插值（半径几何缩放、方向走最短弧）。
  // 关键在半径用几何（对数）缩放：拉近到近景时最后几米如果按直线匀速走，屏幕上会占掉大半行程，
  // 低帧率下最后一两帧就变成“突然贴脸出现”；几何缩放让推拉在视觉上匀速，收尾不会被放大成一跳。
  let flying = false;
  let flyDur = 1.35;
  let flyElapsed = 0;
  let flyStartPos = new THREE.Vector3();
  let flyStartTarget = new THREE.Vector3();
  let flyEndTarget = new THREE.Vector3();
  let flyEndPos = new THREE.Vector3();
  let flyStartFov = camera.fov;
  let flyEndFov = camera.fov;
  let flySpherical = { r0: 1, theta0: 0, phi0: 0, r1: 1, theta1: 0, phi1: 0 };
  let dprHoldWindows = 0; // 飞行中及刚结束的统计窗口内不做自适应分辨率切换（重建缓冲会造成卡顿）
  let focusFollow: { id: string; posDx: number; posDy: number; posDz: number; tgtDx: number; tgtDy: number; tgtDz: number } | null = null;

  // 五次缓动：两端加速度为 0（C2 连续），峰值速度只有平均速度的 1.875 倍（三次缓动是 3 倍，中段会“窜”一下）
  function smootherstep(t: number): number {
    const x = Math.min(1, Math.max(0, t));
    return x * x * x * (x * (x * 6 - 15) + 10);
  }

  const _off = new THREE.Vector3();
  function sphericalOf(pos: THREE.Vector3, target: THREE.Vector3) {
    _off.subVectors(pos, target);
    const r = Math.max(0.001, _off.length());
    return { r, theta: Math.atan2(_off.x, _off.z), phi: Math.acos(THREE.MathUtils.clamp(_off.y / r, -1, 1)) };
  }

  function flyTo(pos: [number, number, number], target: [number, number, number], fov = 36, duration = 1.35) {
    // 先吸收上一段交互残留的 OrbitControls 阻尼，避免起飞/降落瞬间出现轻微位移
    if (!flying) controls.update();
    flyStartPos.copy(camera.position);
    flyStartTarget.copy(controls.target);
    flyEndTarget.set(...target);
    flyEndPos.set(...pos);
    flyStartFov = camera.fov;
    flyEndFov = fov;
    const s = sphericalOf(camera.position, flyStartTarget);
    const e = sphericalOf(flyEndPos, flyEndTarget);
    // 方位角取最短路径，避免绕一整圈
    let dTheta = e.theta - s.theta;
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;
    flySpherical = { r0: s.r, theta0: s.theta, phi0: s.phi, r1: e.r, theta1: s.theta + dTheta, phi1: e.phi };
    // 时长按“位移 + 缩放倍率”估算：拉近倍率越大越要给足时间，低帧率下才有足够帧数把收尾铺开
    const travel = flyStartPos.distanceTo(flyEndPos);
    const zoom = Math.abs(Math.log(e.r / s.r));
    flyDur = THREE.MathUtils.clamp(duration * (0.75 + travel / 200 + zoom * 0.35), 1.0, 2.0);
    flyElapsed = 0;
    focusFollow = null;
    flying = true;
    controls.enabled = false;
    controls.autoRotate = false;
  }

  function cancelFly() {
    if (!flying) return;
    flying = false;
    focusFollow = null;
    controls.enabled = true;
    controls.autoRotate = useAppStore.getState().autoRotate;
  }

  function applyPreset(id: string, duration = 1.45) {
    const cam = site?.cameras?.find((c) => c.id === id) ?? site?.cameras?.[0];
    if (!cam) return;
    flyTo(cam.position, cam.target, cam.fov ?? 36, duration);
  }

  function focusDevice(deviceId: string, duration = 1.25, focusPoint?: [number, number, number] | null) {
    const dev = deviceById.get(deviceId);
    const anchor = resolveAnchor(deviceId);
    if (!anchor) return;
    const [x, y, z] = anchor.pos;
    // 场景里有 146 台 AGV，只有 22 台登记为逻辑设备；未登记的按场景归属推断类型，保证双击也能用对应近景机位
    const type =
      dev?.type ??
      (equipment.agvs.has(deviceId) ? 'agv' : equipment.cranes.has(deviceId) ? 'stacker' : equipment.arms.has(deviceId) ? 'arm' : 'conveyor');
    const floorY = anchor.baseY;
    let pos: [number, number, number];
    let target: [number, number, number];
    let fov = 34;
    if (type === 'conveyor' && focusPoint) {
      // 输送线：740 段共用 7 个逻辑设备，锚点只代表整条线的一个点。
      // 聚焦时对准“被点中的那一段”（focusPoint），沿当前视线方向拉近，而不是飞回逻辑设备的固定锚点。
      const [px, py, pz] = focusPoint;
      const dx = camera.position.x - px;
      const dy = camera.position.y - py;
      const dz = camera.position.z - pz;
      // 水平方向沿用当前视线，俯角收敛到 18°~54°：既保持原视角方向，又不会超出 OrbitControls 极角限制（避免降落瞬间被夹回）
      const hLen = Math.hypot(dx, dz) || 1;
      const elev = THREE.MathUtils.clamp(Math.atan2(Math.max(dy, 0), hLen), 0.32, 0.95);
      const dist = 9;
      pos = [
        px + (dx / hLen) * Math.cos(elev) * dist,
        Math.max(floorY + 2.2, py + Math.sin(elev) * dist),
        pz + (dz / hLen) * Math.cos(elev) * dist,
      ];
      target = [px, py + 0.25, pz];
      fov = 36;
      flyTo(pos, target, fov, Math.min(duration, 1.05));
      return;
    }
    if (type === 'stacker') {
      // 站在巷道中线的前方看向堆垛机：避免被相邻货架遮挡，同时保留两侧货架纵深
      target = [x, 9.6, z];
      pos = [x - 24.5, 13.4, z + 1.15];
      fov = 47;
    } else if (type === 'arm') {
      // 近景英雄机位：机械臂占画面约一半；仍高于 1.5m 工位围栏、低于屋面桁架
      target = [x, floorY + 2.45, z - 0.7];
      pos = [x - 5.6, floorY + 4.1, z + 7.8];
      fov = 40;
    } else if (type === 'agv') {
      target = [x, floorY + 0.65, z];
      pos = [x - 6.4, floorY + 5.2, z + 7.2];
      fov = 35;
    } else if (type === 'conveyor') {
      target = [x, floorY + 1.0, z];
      pos = [x - 13, floorY + 8.5, z + 13];
      fov = 36;
    } else if (type === 'lift') {
      target = [x, 7.2, z];
      pos = [x - 17, 11, z + 19];
      fov = 37;
    } else if (type === 'wrapper') {
      target = [x, floorY + 1.4, z];
      pos = [x - 8.5, floorY + 5.6, z + 10.5];
      fov = 35;
    } else {
      target = [x, y, z];
      pos = [x - 12, y + 6, z + 14];
      fov = 36;
    }
    // 避免相机进入地面以下
    pos[1] = Math.max(pos[1], 2.2);
    flyTo(pos, target, fov, duration);
    if (type === 'stacker' || type === 'arm' || type === 'agv') {
      // 跟随运动中的设备修正落点（仅在飞行过程中），确保镜头落到设备当前所在位置
      focusFollow = {
        id: deviceId,
        posDx: pos[0] - x, posDy: pos[1], posDz: pos[2] - z,
        tgtDx: target[0] - x, tgtDy: target[1], tgtDz: target[2] - z,
      };
    }
  }

  let handledNonce = -1;
  function handleCameraIntent(intent: CameraIntent | null) {
    if (!intent || intent.nonce === handledNonce) return;
    handledNonce = intent.nonce;
    if (intent.kind === 'preset') {
      applyPreset(intent.id);
    } else if (intent.kind === 'device') {
      focusDevice(intent.id, undefined, intent.focus ?? null);
    } else if (intent.kind === 'floor') {
      const map: Record<string, string> = { '1F': 'agv', '2F': 'picking', '3F': 'inbound', all: 'overview' };
      applyPreset(map[intent.id] ?? 'overview');
    }
  }

  /* ------------------------------ 楼层过滤 ------------------------------ */
  let appliedFloor: FloorFilter | null = null;
  function applyFloorFilter(filter: FloorFilter) {
    if (appliedFloor === filter) return;
    appliedFloor = filter;
    for (const f of ['1F', '2F', '3F'] as FloorId[]) {
      const show = filter === 'all' || f === filter;
      hall.floorGroups[f].visible = show;
      conveyors.floorGroups[f].visible = show;
      props.floorGroups[f].visible = show;
      equipment.floorGroups[f].visible = show;
    }
    // 3F 东区码垛工段在“全楼”西侧机位与 1F/2F 机位中会被高架库完全遮挡：
    // 不参与本帧绘制，节省 8 台机械臂的 600+ draw calls。
    for (const a of equipment.arms.values()) a.root.visible = filter === '3F';
    // 隐藏不在当前楼层的堆垛机？堆垛机贯穿全楼，保留。3F 时不以 3F 之外的载货台为目标。
    alarmSig = '\u0000force';
    rebuildAlarmVisuals();
  }

  /* ------------------------------ 后处理 ------------------------------ */
  let composer: EffectComposer | null = null;
  let gtaoPass: GTAOPass | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  if (usePost) {
    const renderTarget = new THREE.WebGLRenderTarget(Math.floor(width * renderer.getPixelRatio()), Math.floor(height * renderer.getPixelRatio()), {
      type: THREE.HalfFloatType,
      samples: quality === 'low' ? 0 : 4,
    });
    composer = new EffectComposer(renderer, renderTarget);
    composer.addPass(new RenderPass(scene, camera));
    if (useAo) {
      gtaoPass = new GTAOPass(scene, camera, width * renderer.getPixelRatio(), height * renderer.getPixelRatio());
      gtaoPass.output = GTAOPass.OUTPUT.Default;
      gtaoPass.blendIntensity = 0.78;
      gtaoPass.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.1, thickness: 1.4, scale: 1.0, samples: 16, distanceFallOff: 1.0 });
      gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
      composer.addPass(gtaoPass);
    }
    if (useBloom) {
      bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.26, 0.62, 0.92);
      composer.addPass(bloomPass);
    }
    composer.addPass(new OutputPass());
    composer.setSize(width, height);
  }

  /* ------------------------------ 交互：悬停 / 点击 ------------------------------ */
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let hoverRaf = 0;
  let lastHoverId: string | null = null;
  let downPos = { x: 0, y: 0 };
  let downAt = 0;
  let pointerActive = false;
  // 双击判定：同一设备、两次 pointerup 间隔 ≤360ms 且位移 ≤8px
  let lastClick = { deviceId: '', kind: null as string | null, point: null as [number, number, number] | null, at: 0, x: 0, y: 0 };

  function isVisible(obj: THREE.Object3D): boolean {
    let o: THREE.Object3D | null = obj;
    while (o) {
      if (!o.visible) return false;
      o = o.parent;
    }
    return true;
  }

  function hitDevice(list: THREE.Object3D[], clientX: number, clientY: number): { deviceId: string; alarmId?: string; kind?: string; point?: [number, number, number] } | null {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const targets = list.filter((o) => isVisible(o));
    const hits = raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const o = hit.object;
      let deviceId: string | undefined;
      if (o.userData.instanceIds && hit.instanceId != null) {
        deviceId = (o.userData.instanceIds as string[])[hit.instanceId];
      } else if (o.userData.instanceDevices && hit.instanceId != null) {
        deviceId = (o.userData.instanceDevices as string[])[hit.instanceId];
      } else {
        let p: THREE.Object3D | null = o;
        while (p && !deviceId) {
          deviceId = p.userData?.deviceId as string | undefined;
          p = p.parent;
        }
      }
      if (deviceId) {
        const active = useAppStore.getState().alarms.find((a) => a.deviceId === deviceId && (a.status === 'active' || a.status === 'acknowledged'));
        // 代理盒上带 kind（agv / crane / arm / conveyor），供未登记设备在详情面板回退显示正确类型；
        // point 为射线命中的世界坐标（输送线聚焦到被点中的那一段用）
        return {
          deviceId,
          alarmId: active?.id,
          kind: o.userData.kind as string | undefined,
          point: hit.point ? [hit.point.x, hit.point.y, hit.point.z] : undefined,
        };
      }
    }
    return null;
  }

  function onPointerMove(ev: PointerEvent) {
    if (pointerActive || ev.buttons !== 0) return;
    const { clientX, clientY } = ev;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      if (flying) return; // 飞行途中不做悬停射线检测，避免抢占帧时间
      // 悬停时只用代理/设备级对象，避免每帧对 2 万个实例做射线检测
      const hoverList = pickables.filter((o) => o.userData?.kind === 'agv' || o.userData?.instanceIds || o.userData?.deviceId || o.parent?.userData?.deviceId);
      const hit = hitDevice(hoverList, clientX, clientY);
      const id = hit?.deviceId ?? null;
      if (id !== lastHoverId) {
        lastHoverId = id;
        renderer.domElement.style.cursor = id ? 'pointer' : 'grab';
        opts.onHover?.(id, clientX, clientY);
      } else if (id) {
        opts.onHover?.(id, clientX, clientY);
      }
    });
  }
  function onPointerLeave() {
    lastHoverId = null;
    renderer.domElement.style.cursor = 'grab';
    opts.onHover?.(null, 0, 0);
  }
  function onPointerDown(ev: PointerEvent) {
    downPos = { x: ev.clientX, y: ev.clientY };
    downAt = performance.now();
    pointerActive = true;
    cancelFly();
  }
  function onPointerUp(ev: PointerEvent) {
    pointerActive = false;
    const dist = Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y);
    if (dist > 5 || performance.now() - downAt > 520) return;
    if (ev.button !== 0) return;
    const hit = hitDevice(pickables, ev.clientX, ev.clientY);
    const st = useAppStore.getState();
    const now = performance.now();
    const inDoubleWindow = now - lastClick.at <= 360 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) <= 8;
    if (hit) {
      // 输送线：聚焦/选中环都落在被点中的那一段（hit.point），而不是逻辑设备的固定锚点
      const pt = hit.kind === 'conveyor' && hit.point ? hit.point : null;
      const isDouble = lastClick.deviceId === hit.deviceId && inDoubleWindow;
      if (isDouble) {
        lastClick = { deviceId: '', kind: null, point: null, at: 0, x: 0, y: 0 };
        // 双击模型：选中并拉近镜头聚焦放大（复用设备聚焦机位 + 运动跟随）
        st.selectDevice(hit.deviceId, { alarmId: hit.alarmId ?? null, fromScene: false, kind: hit.kind ?? null, focus: pt });
      } else {
        lastClick = { deviceId: hit.deviceId, kind: hit.kind ?? null, point: pt, at: now, x: ev.clientX, y: ev.clientY };
        st.selectDevice(hit.deviceId, { alarmId: hit.alarmId ?? null, fromScene: true, kind: hit.kind ?? null });
      }
      if (pt) {
        const floor = deviceById.get(hit.deviceId)?.floor ?? '1F';
        selectionPoint = { id: hit.deviceId, pos: pt, baseY: FLOOR_ELEV[floor], floor };
      } else {
        selectionPoint = null;
      }
    } else if (lastClick.deviceId && inDoubleWindow) {
      // 第二击落空（移动中的模型刚好移开几厘米）：仍按首击命中的同一设备做双击聚焦，避免“双击没反应”
      const id = lastClick.deviceId;
      const kind = lastClick.kind;
      const focus = lastClick.point;
      lastClick = { deviceId: '', kind: null, point: null, at: 0, x: 0, y: 0 };
      st.selectDevice(id, { fromScene: false, kind, focus });
    } else {
      lastClick = { deviceId: '', kind: null, point: null, at: 0, x: 0, y: 0 };
      st.clearSelection();
    }
  }
  function onWheel() {
    cancelFly();
  }

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);
  // pointerdown / wheel 用捕获阶段：飞行途中用户一按/一滚就能先取消飞行并启用 OrbitControls，
  // 否则 OrbitControls 的监听先执行（此时还处于禁用态）会把这次操作吞掉，必须再操作一次才有反应。
  renderer.domElement.addEventListener('pointerdown', onPointerDown, true);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: true, capture: true });
  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.style.touchAction = 'none';

  /* ------------------------------ 订阅状态 ------------------------------ */
  let latestTelemetry: TelemetrySnapshot | null = useAppStore.getState().telemetry;
  let selectedDeviceId: string | null = useAppStore.getState().selectedDeviceId;
  const unsubscribe = useAppStore.subscribe((state, prev) => {
    latestTelemetry = state.telemetry ?? latestTelemetry;
    if (state.cameraIntent !== prev.cameraIntent) handleCameraIntent(state.cameraIntent);
    if (state.selectedDeviceId !== prev.selectedDeviceId) {
      selectedDeviceId = state.selectedDeviceId;
      if (selectionPoint && selectionPoint.id !== selectedDeviceId) selectionPoint = null;
      if (state.selectedDeviceId && state.cameraIntent === prev.cameraIntent) {
        // 从 3D 点击选择：不移动镜头
      }
    }
    if (state.floorFilter !== prev.floorFilter) {
      applyFloorFilter(state.floorFilter);
      if (state.cameraIntent === prev.cameraIntent) {
        // 直接改 floorFilter（无相机意图）时只切可见性
      }
    }
    if (state.autoRotate !== prev.autoRotate) {
      controls.autoRotate = state.autoRotate;
    }
    if (state.alarms !== prev.alarms) {
      rebuildAlarmVisuals();
    }
  });

  // 初始化
  applyFloorFilter(useAppStore.getState().floorFilter);
  rebuildAlarmVisuals();
  if (useAppStore.getState().cameraIntent) handleCameraIntent(useAppStore.getState().cameraIntent);
  controls.autoRotate = useAppStore.getState().autoRotate;

  /* ------------------------------ 自适应 ------------------------------ */
  function resize() {
    const w = Math.max(320, container.clientWidth);
    const h = Math.max(240, container.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(baseDpr * dprScale);
    renderer.setSize(w, h, false);
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
      if (gtaoPass) gtaoPass.setSize(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
      if (bloomPass) bloomPass.setSize(w, h);
    }
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  window.addEventListener('resize', resize);

  /* ------------------------------ 帧循环 ------------------------------ */
  let raf = 0;
  let disposed = false;
  const clock = new THREE.Clock();
  let t = 0;
  let fpsAcc = 0;
  let fpsFrames = 0;
  let fpsTimer = 0;
  let lastStatsAt = 0;
  let currentFps = 60;
  const proj = { x: 0, y: 0, visible: false };
  let shadowFrames = 0;
  let dprCooldown = 0;
  let dprBadWindows = 0;
  let dprGoodWindows = 0;

  // 初始相机路径：从略高处缓慢进入（仅首屏一次）
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!reduceMotion) {
    camera.position.add(new THREE.Vector3(-18, 9, 16));
    flyTo(defaultCam.position, defaultCam.target, defaultCam.fov ?? 34, 2.2);
  }

  function updateAlarmFx(dt: number) {
    for (const v of alarmVisuals.values()) {
      const anchor = resolveAnchor(v.deviceId);
      if (!anchor) {
        v.group.visible = false;
        continue;
      }
      const dev = deviceById.get(v.deviceId);
      const filter = useAppStore.getState().floorFilter;
      const visible = filter === 'all' || anchor.floor === 'ALL' || anchor.floor === filter;
      v.group.visible = visible;
      v.ring.position.set(anchor.pos[0], anchor.baseY + 0.08, anchor.pos[2]);
      v.beam.position.set(anchor.pos[0], anchor.baseY + 3.84, anchor.pos[2]);
      v.core.position.set(anchor.pos[0], anchor.pos[1], anchor.pos[2]);
      const p = ((t * 0.62 + v.phase) % 1 + 1) % 1;
      const sc = 0.82 + p * 1.25;
      v.ring.scale.set(sc, sc, sc);
      v.ringMat.opacity = 0.72 * (1 - p) + 0.1;
      v.beamMat.opacity = 0.11 + 0.07 * Math.sin(t * 3.4 + v.phase * 5);
      v.core.scale.setScalar(0.9 + 0.18 * Math.sin(t * 5 + v.phase * 3));
      void dev;
      void dt;
      // 堆垛机运动时位置每帧已更新
    }
    // 选中设备地面环
    if (selectedDeviceId) {
      const override = selectionPoint && selectionPoint.id === selectedDeviceId ? selectionPoint : null;
      const anchor = override
        ? { pos: override.pos, baseY: override.baseY, floor: override.floor as FloorId | 'ALL' }
        : resolveAnchor(selectedDeviceId);
      if (anchor) {
        const dev = deviceById.get(selectedDeviceId);
        const filter = useAppStore.getState().floorFilter;
        const visible = filter === 'all' || anchor.floor === 'ALL' || anchor.floor === filter;
        const y = anchor.baseY + 0.1;
        selectionRing.visible = visible;
        selectionInner.visible = visible;
        selectionRing.position.set(anchor.pos[0], y, anchor.pos[2]);
        selectionInner.position.set(anchor.pos[0], y, anchor.pos[2]);
        const s = 1 + 0.06 * Math.sin(t * 3.2);
        selectionRing.scale.set(s, s, s);
        void dev;
      } else {
        selectionRing.visible = false;
        selectionInner.visible = false;
      }
    } else {
      selectionRing.visible = false;
      selectionInner.visible = false;
    }
  }

  function updateMarkers() {
    const filter = useAppStore.getState().floorFilter;
    for (const [deviceId, entry] of markerEls) {
      const anchor = resolveAnchor(deviceId);
      if (!anchor) {
        entry.el.style.display = 'none';
        continue;
      }
      const allowed = filter === 'all' || anchor.floor === 'ALL' || anchor.floor === filter;
      // “全楼剖视”机位在西侧时，3F 东区码垛车间被高架库遮挡：不要显示悬空的告警气泡
      const inViewZones = !(filter === 'all' && anchor.floor === '3F' && camera.position.x < 100);
      if (!allowed || !inViewZones) {
        entry.el.style.display = 'none';
        continue;
      }
      projectAnchor(anchor, proj);
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      // 避让顶部栏、左右面板与底部 dock：宁可不显示气泡，也不让标签被裁掉或压住按钮
      const leftSafe = cw > 1100 ? 338 : 14;
      const rightSafe = cw > 1100 ? 410 : 14;
      const topSafe = cw > 1100 ? 86 : 78;
      const bottomSafe = cw > 1100 ? 92 : 70;
      if (!proj.visible || proj.x < leftSafe || proj.x > cw - rightSafe || proj.y < topSafe || proj.y > ch - bottomSafe) {
        entry.el.style.display = 'none';
        continue;
      }
      entry.el.style.display = '';
      entry.el.style.transform = `translate3d(${proj.x.toFixed(1)}px, ${proj.y.toFixed(1)}px, 0)`;
    }
  }

  function animate() {
    if (disposed) return;
    raf = requestAnimationFrame(animate);
    // 动画/物理使用钳位 dt；FPS 必须使用真实墙钟 dt，否则低帧率会被“钳”成至少 ~16.7 FPS
    const rawDt = clock.getDelta();
    const dt = Math.min(0.06, rawDt);
    t += dt;

    if (flying) {
      // 按帧累加（单帧最多计 80ms）：偶发卡顿只会让飞行略微延长，不会一帧“瞬移”一大段
      flyElapsed += Math.min(rawDt, 0.08);
      const t01 = Math.min(1, flyElapsed / flyDur);
      // 注视点比推近更早到位（62% 行程内完成转向，剩余行程只做推近）：
      // 先“转头对准目标”再“推近”，避免拉近时目标横穿画面造成的甩镜。
      const kT = smootherstep(Math.min(1, t01 / 0.62));
      const kR = smootherstep(t01);
      if (focusFollow) {
        const anchorNow = resolveAnchor(focusFollow.id);
        if (anchorNow) {
          flyEndPos.set(anchorNow.pos[0] + focusFollow.posDx, focusFollow.posDy, anchorNow.pos[2] + focusFollow.posDz);
          flyEndTarget.set(anchorNow.pos[0] + focusFollow.tgtDx, focusFollow.tgtDy, anchorNow.pos[2] + focusFollow.tgtDz);
        }
      }
      // 注视点缓动平移；相机位置由相对注视点的球坐标偏移还原（半径几何缩放 → 推拉视觉匀速）
      controls.target.lerpVectors(flyStartTarget, flyEndTarget, kT);
      const sp = flySpherical;
      const r = sp.r0 * Math.pow(sp.r1 / sp.r0, kR);
      const theta = sp.theta0 + (sp.theta1 - sp.theta0) * kT;
      const phi = sp.phi0 + (sp.phi1 - sp.phi0) * kT;
      const sinPhi = Math.sin(phi);
      camera.position.set(
        controls.target.x + r * sinPhi * Math.sin(theta),
        controls.target.y + r * Math.cos(phi),
        controls.target.z + r * sinPhi * Math.cos(theta),
      );
      camera.fov = flyStartFov + (flyEndFov - flyStartFov) * kR;
      camera.updateProjectionMatrix();
      if (t01 >= 1) {
        flying = false;
        focusFollow = null;
        dprHoldWindows = 2;
        shadowFrames = 999; // 落地立即补一帧阴影，避免飞行期间暂停阴影造成滞后
        controls.enabled = true;
        controls.autoRotate = useAppStore.getState().autoRotate;
        controls.update();
      }
    } else {
      controls.update();
    }

    hall.update(t, dt);
    props.update(t, dt);
    conveyors.update(t, dt, true);
    equipment.update(t, dt, latestTelemetry, camera.position);
    updateAlarmFx(dt);
    updateMarkers();

    // 阴影图低频刷新：高帧率时约 12Hz，低帧率时每 2 帧一次（100ms 内慢速设备阴影位移不可见）
    // 镜头飞行期间暂停：每次刷新都要把全场景投影物再画一遍，低帧率下会周期性地把某一帧拉长一倍，
    // 正是飞行时“顿一下再冲一下”的来源；落地帧会立即补刷。
    if (renderer.shadowMap.enabled && !flying) {
      shadowFrames += 1;
      const every = currentFps >= 30 ? 5 : 2;
      if (shadowFrames >= every) {
        shadowFrames = 0;
        renderer.shadowMap.needsUpdate = true;
      }
    }

    if (composer) composer.render();
    else renderer.render(scene, camera);

    fpsAcc += rawDt;
    fpsFrames += 1;
    fpsTimer += rawDt;
    if (fpsTimer >= 0.6) {
      currentFps = fpsFrames / fpsAcc;
      fpsAcc = 0;
      fpsFrames = 0;
      fpsTimer = 0;
      // 自适应分辨率（保守策略：连续 2 个统计窗口 <32 FPS 才降一档，最低 0.8×；连续 4 个窗口 >52 FPS 才抬回）
      if (adaptiveDpr) {
        if (dprCooldown > 0) {
          dprCooldown -= 1;
        } else if (flying || dprHoldWindows > 0) {
          // 镜头飞行期间冻结自适应分辨率：中途切 DPR 会重建渲染缓冲，表现为飞行卡顿
          if (!flying && dprHoldWindows > 0) dprHoldWindows -= 1;
          dprBadWindows = 0;
          dprGoodWindows = 0;
        } else if (currentFps < 32) {
          dprBadWindows += 1;
          dprGoodWindows = 0;
        } else if (currentFps > 52) {
          dprGoodWindows += 1;
          dprBadWindows = 0;
        } else {
          dprBadWindows = 0;
          dprGoodWindows = 0;
        }
        if (dprBadWindows >= 2 && dprScale > 0.8) {
          dprScale = Math.max(0.8, dprScale * 0.88);
          dprBadWindows = 0;
          dprCooldown = 3;
          resize();
        } else if (dprGoodWindows >= 4 && dprScale < 1) {
          dprScale = Math.min(1, dprScale * 1.1);
          dprGoodWindows = 0;
          dprCooldown = 3;
          resize();
        }
      }
      const now = performance.now();
      if (now - lastStatsAt > 700) {
        lastStatsAt = now;
        opts.onStats?.({
          fps: Math.round(currentFps),
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          points: renderer.info.render.points,
          activeAlarms: alarmVisuals.size,
          loadedModels,
          totalModels: modelKeys.length,
        });
      }
    }
  }

  // 先编译着色器并渲染首帧（避免首帧全黑）。首帧渲染会确定阴影贴图/环境贴图状态，
  // 之后必须再编译一次，补齐“接收阴影”等材质变体（首次 compile 漏掉的 AGV 高模 5 个程序）——
  // 否则首次拉近到 AGV 触发高 LOD 时会现场编译着色器，实测卡顿 1.5~2.3 秒。
  // 注意：首帧渲染前必须先跑一次设备更新，把代理盒实例矩阵写好——否则渲染管线会在矩阵还是单位阵时
  // 缓存 InstancedMesh 的包围球（落在原点、半径 0.9），后续射线拾取全部落空（点 AGV/堆垛机/机械臂无反应）。
  equipment.update(0, 0, latestTelemetry, camera.position);
  conveyors.update(0, 0, true);
  // 高 LOD AGV 组与机械臂默认不可见，首帧渲染不会碰到它们；这里临时打开让首帧顺带完成
  // 着色器编译与顶点缓冲上传，否则首次拉近到 AGV（触发 LOD 切换）或切到 3F 时现场做，实测卡顿 0.3~2 秒。
  const warmRestore: THREE.Object3D[] = [];
  equipment.group.traverse((o) => {
    if (!o.visible && (/^agvs-hi-/.test(o.name) || /^arm-/.test(o.name))) {
      warmRestore.push(o);
      o.visible = true;
    }
  });
  renderer.compile(scene, camera);
  renderer.render(scene, camera);
  renderer.compile(scene, camera);
  for (const o of warmRestore) o.visible = false;
  animate();

  // 调试 / 自动化调机接口：用于相机与曝光的快速迭代、最终截图脚本
  const debugApi = {
    setCamera(pos: [number, number, number], target: [number, number, number], fov = 36) {
      flying = false;
      controls.enabled = true;
      camera.position.set(...pos);
      controls.target.set(...target);
      // OrbitControls 会把相机夹到 minDistance 之外；调机/截图需要真正贴近目标，
      // 因此这里按请求距离临时放宽下限（不小于 0.4 m）。
      const dist = camera.position.distanceTo(controls.target);
      controls.minDistance = Math.max(0.4, Math.min(6, dist * 0.6));
      camera.fov = fov;
      camera.updateProjectionMatrix();
      controls.update();
    },
    setExposure(v: number) {
      renderer.toneMappingExposure = v;
    },
    setKey(v: number) {
      keyLight.intensity = v;
    },
    setHemi(v: number) {
      hemi.intensity = v;
    },
    setEnv(v: number) {
      scene.environmentIntensity = v;
    },
    setFog(v: number) {
      (scene.fog as THREE.FogExp2).density = v;
    },
    getCamera() {
      return { position: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov };
    },
    getScene() {
      return scene;
    },
    getRenderer() {
      return renderer;
    },
    setUiVisible(v: boolean) {
      document.querySelectorAll<HTMLElement>('.topbar,.left-rail,.right-rail,.bottom-dock-wrap,.corner-hint,.bottom-stats,.toast-stack,.scene-markers,.stage-scrim,.stage-vignette').forEach((el) => {
        el.style.display = v ? '' : 'none';
      });
    },
    stats() {
      return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
    },
    profile() {
      let meshes = 0;
      let instanced = 0;
      let instances = 0;
      let triangles = 0;
      scene.traverseVisible((o) => {
        if (!(o as THREE.Mesh).isMesh) return;
        meshes += 1;
        const m = o as THREE.Mesh;
        if ((m as THREE.InstancedMesh).isInstancedMesh) {
          instanced += 1;
          instances += (m as THREE.InstancedMesh).count;
        }
        const g = m.geometry;
        triangles += g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0;
      });
      const s = debugApi.stats();
      return { meshes, instanced, instances, geometryTriangles: Math.round(triangles), calls: s.calls, triangles: s.triangles };
    },
  };
  (window as unknown as { __twinDebug?: typeof debugApi }).__twinDebug = debugApi;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    if (hoverRaf) cancelAnimationFrame(hoverRaf);
    unsubscribe();
    ro.disconnect();
    window.removeEventListener('resize', resize);
    renderer.domElement.removeEventListener('pointermove', onPointerMove);
    renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
    renderer.domElement.removeEventListener('pointerdown', onPointerDown, true);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    renderer.domElement.removeEventListener('wheel', onWheel, true);
    controls.dispose();
    markerLayer.remove();
    composer?.dispose();
    renderer.dispose();
    for (const v of alarmVisuals.values()) {
      v.ringMat.dispose();
      v.beamMat.dispose();
      v.coreMat.dispose();
    }
    envTex?.dispose();
    skyTexture.dispose();
    if ((window as unknown as { __twinDebug?: typeof debugApi }).__twinDebug === debugApi) {
      delete (window as unknown as { __twinDebug?: typeof debugApi }).__twinDebug;
    }
    renderer.domElement.remove();
  };

  return { dispose };
}
