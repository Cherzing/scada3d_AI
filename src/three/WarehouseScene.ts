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

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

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
  const dprCap = Number.isFinite(dprParam) && dprParam > 0.4 ? Math.min(2, dprParam) : quality === 'low' ? 0.8 : 1.6;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(container.clientWidth, container.clientHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.24;
  // 默认保留阴影；?quality=low 或 ?shadows=off 可关掉 shadow pass 换帧率。
  renderer.shadowMap.enabled = quality !== 'low' && params.get('shadows') !== 'off';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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
    const node = layout.conveyors.find((c) => c.id === sceneNodeOf(d));
    if (node) floorCoords.push({ id: d.id, floor: node.floor, x: node.x, z: node.z });
    else if (d.focus) floorCoords.push({ id: d.id, floor: d.floor, x: d.focus[0], z: d.focus[2] });
  }

  const conveyors = buildConveyors(layout, mats, tex, floorCoords);
  scene.add(conveyors.group);

  const props = buildProps(layout, mats, tex);
  scene.add(props.group);

  // 加载 GLB（并行；缺失时使用兜底程序化模型）
  let models: ModelMap = {};
  let loadedModels = 0;
  const modelKeys = ['crane_single', 'crane_dual', 'agv_c10', 'agv_e10tc', 'agv_e10th', 'robot_arm', 'pallet_tissue', 'pallet_kraft', 'pallet_roll'] as const;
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
  let flying = false;
  let flyT = 0;
  let flyDur = 1.35;
  let flyStartMs = 0;
  let flyStartPos = new THREE.Vector3();
  let flyEndPos = new THREE.Vector3();
  let flyStartTarget = new THREE.Vector3();
  let flyEndTarget = new THREE.Vector3();
  let flyStartFov = camera.fov;
  let flyEndFov = camera.fov;
  let focusFollow: { id: string; posDx: number; posDy: number; posDz: number; tgtDx: number; tgtDy: number; tgtDz: number } | null = null;

  function flyTo(pos: [number, number, number], target: [number, number, number], fov = 36, duration = 1.35) {
    flyStartPos.copy(camera.position);
    flyStartTarget.copy(controls.target);
    flyEndPos.set(...pos);
    flyEndTarget.set(...target);
    flyStartFov = camera.fov;
    flyEndFov = fov;
    flyT = 0;
    flyDur = duration;
    flyStartMs = performance.now();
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

  function focusDevice(deviceId: string, duration = 1.25) {
    const dev = deviceById.get(deviceId);
    const anchor = resolveAnchor(deviceId);
    if (!anchor) return;
    const [x, y, z] = anchor.pos;
    const type = dev?.type ?? 'conveyor';
    const floorY = anchor.baseY;
    let pos: [number, number, number];
    let target: [number, number, number];
    let fov = 34;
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
      focusDevice(intent.id);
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

  function isVisible(obj: THREE.Object3D): boolean {
    let o: THREE.Object3D | null = obj;
    while (o) {
      if (!o.visible) return false;
      o = o.parent;
    }
    return true;
  }

  function hitDevice(list: THREE.Object3D[], clientX: number, clientY: number): { deviceId: string; alarmId?: string } | null {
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
        return { deviceId, alarmId: active?.id };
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
      // 悬停时只用代理/设备级对象，避免每帧对 2 万个实例做射线检测
      const hoverList = pickables.filter((o) => o.userData?.kind === 'agv' || o.userData?.deviceId || o.parent?.userData?.deviceId);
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
    if (hit) {
      st.selectDevice(hit.deviceId, { alarmId: hit.alarmId ?? null, fromScene: true });
    } else {
      st.clearSelection();
    }
  }
  function onWheel() {
    cancelFly();
  }

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: true });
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
    renderer.setSize(w, h, false);
    if (composer) {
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

  // 初始相机路径：从略高处缓慢进入（仅首屏一次）
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!reduceMotion) {
    const cam0 = camera.position.clone().add(new THREE.Vector3(-18, 9, 16));
    flyStartPos.copy(cam0);
    camera.position.copy(cam0);
    flyStartTarget.copy(controls.target);
    flyEndTarget.copy(controls.target);
    flyEndPos.set(...defaultCam.position);
    flyStartFov = camera.fov;
    flyEndFov = defaultCam.fov ?? 34;
    flyT = 0;
    flyDur = 2.2;
    flying = true;
    controls.enabled = false;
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
      const anchor = resolveAnchor(selectedDeviceId);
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
      // 使用真实时间而非被 clamp 的 dt：低帧率下镜头也按约定时长到达
      flyT = (performance.now() - flyStartMs) / (flyDur * 1000);
      const k = easeInOutCubic(Math.min(1, flyT));
      if (focusFollow) {
        const anchorNow = resolveAnchor(focusFollow.id);
        if (anchorNow) {
          flyEndPos.set(anchorNow.pos[0] + focusFollow.posDx, focusFollow.posDy, anchorNow.pos[2] + focusFollow.posDz);
          flyEndTarget.set(anchorNow.pos[0] + focusFollow.tgtDx, focusFollow.tgtDy, anchorNow.pos[2] + focusFollow.tgtDz);
        }
      }
      camera.position.lerpVectors(flyStartPos, flyEndPos, k);
      controls.target.lerpVectors(flyStartTarget, flyEndTarget, k);
      camera.fov = flyStartFov + (flyEndFov - flyStartFov) * k;
      camera.updateProjectionMatrix();
      if (flyT >= 1) {
        flying = false;
        focusFollow = null;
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
        });
      }
    }
  }

  // 等一帧让 shader 编译；先渲染一次，避免首帧全黑
  renderer.compile(scene, camera);
  animate();

  // 调试 / 自动化调机接口：用于相机与曝光的快速迭代、最终截图脚本
  const debugApi = {
    setCamera(pos: [number, number, number], target: [number, number, number], fov = 36) {
      flying = false;
      controls.enabled = true;
      camera.position.set(...pos);
      controls.target.set(...target);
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
    renderer.domElement.removeEventListener('pointerdown', onPointerDown);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    renderer.domElement.removeEventListener('wheel', onWheel);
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
