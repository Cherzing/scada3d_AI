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
import { buildRacks, type PalletSlot, type RackBuild } from './buildRacks';
import { alarmRowIdsForTelemetry, rackAlarmPhaseOn } from './rackAlarm';
import { buildConveyors } from './buildConveyors';
import { buildProps } from './buildProps';
import { buildAux } from './buildAux';
import { buildEquipment, type EquipmentBuild } from './buildEquipment';
import { buildLoads } from './buildLoads';
import type { SlotPose } from '@shared/rack-slots';
import { loadAllModels, type ModelMap } from './models';
import { useAppStore, type SiteWithScenarios, type CameraIntent } from '@/lib/store';
import type { AlarmRecord, DeviceConfig, FloorId, SiteInventory, TelemetrySnapshot } from '@shared/protocol';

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

/* ------------------------------ 光照 / 背景预设（?look=day|dusk） ------------------------------ */
/**
 * 两套观感，用 `?look=` 切换：
 * - day（默认）：亮色日光 —— 虚空/雾/清屏统一为 #F7F9FC，主光转中性白、环境提亮；
 * - dusk：原有黄昏观感（数值与改动前逐项一致），`?look=dusk` 可一键回退。
 *
 * 注意：清屏色、雾色、纯色背景三者都**不吃色调映射**——
 *   · 天空贴图是 sRGB，background shader 的 toneMapped=false；
 *   · 雾在 colorspace 转换之后混合（fogColor 用 getUnlitUniformColorSpace）；
 *   · 清屏是直接写 framebuffer。
 * 所以这里的 `void` 就是屏幕上的显示值，三处必须填同一个值，否则远处会露接缝。
 */
interface LookPreset {
  /** 虚空底色（清屏色 / 雾色 / 纯色背景，三处共用） */
  void: string;
  fogDensity: number;
  exposure: number;
  envIntensity: number;
  envIntensityFallback: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  keyColor: string;
  keyIntensity: number;
  fillColor: string;
  fillIntensity: number;
  rimColor: string;
  rimIntensity: number;
  spotArm: number;
  spotPick: number;
  spotOut: number;
  shadowRadius: number;
  /** 是否用程序化黄昏天空贴图（day 用纯色虚空，省一张 1024×512 canvas） */
  useSkyTexture: boolean;
  /**
   * ?post=on 的 bloom 参数。day 的虚空亮度（#F7F9FC 线性 ≈ 0.945）高于原阈值 0.92，
   * 不抬阈值会让**整块背景**成为泛光源、整屏发白；day 下阈值抬到 1.05（高于纯白），
   * 相当于日光下只保留极弱的辉光。
   */
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
}

const LOOK: Record<'day' | 'dusk', LookPreset> = {
  day: {
    void: '#F7F9FC',
    fogDensity: 0.0007,
    exposure: 1.28,
    envIntensity: 0.95,
    envIntensityFallback: 0.5,
    hemiSky: '#EAF2FF',
    hemiGround: '#C9C2B4',
    hemiIntensity: 1.0,
    keyColor: '#FFF6E6',
    keyIntensity: 3.3,
    fillColor: '#C4D8FF',
    fillIntensity: 0.75,
    rimColor: '#FFE8CC',
    rimIntensity: 0.42,
    spotArm: 700,
    spotPick: 600,
    spotOut: 420,
    shadowRadius: 1.4,
    useSkyTexture: false,
    bloomStrength: 0.18,
    bloomRadius: 0.4,
    bloomThreshold: 1.05,
  },
  dusk: {
    void: '#080a0d',
    fogDensity: 0.00155,
    exposure: 1.24,
    envIntensity: 0.7,
    envIntensityFallback: 0.35,
    hemiSky: '#ADC8EA',
    hemiGround: '#3A2F24',
    hemiIntensity: 0.88,
    keyColor: '#FFE4C2',
    keyIntensity: 3.35,
    fillColor: '#8CB6FF',
    fillIntensity: 0.9,
    rimColor: '#FFD2A0',
    rimIntensity: 0.48,
    spotArm: 1150,
    spotPick: 950,
    spotOut: 680,
    shadowRadius: 2.2,
    useSkyTexture: true,
    bloomStrength: 0.26,
    bloomRadius: 0.62,
    bloomThreshold: 0.92,
  },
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
  // 观感预设：默认 day（亮色日光）；?look=dusk 回退到原黄昏观感
  const lookId: 'day' | 'dusk' = params.get('look') === 'dusk' ? 'dusk' : 'day';
  const look = LOOK[lookId];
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
  renderer.toneMappingExposure = look.exposure;
  // 默认保留阴影；?quality=low 或 ?shadows=off 可关掉 shadow pass 换帧率。
  renderer.shadowMap.enabled = quality !== 'low' && params.get('shadows') !== 'off';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 阴影贴图低频刷新（约 10Hz）：动态投影物只有缓慢移动的堆垛机/AGV/机械臂，
  // 逐帧重绘 2048² 阴影图没有可见收益，却让每帧多跑一遍全部投影物。
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.setClearColor(look.void, 1);
  renderer.domElement.classList.add('twin-canvas');
  renderer.domElement.setAttribute('aria-label', '恒安重庆三期立体库三维数字孪生场景');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // day：纯色虚空（显示值精确 = look.void，且不额外占一张 1024×512 贴图）；
  // dusk：保留原程序化黄昏天空（可见地平线余晖）。
  const skyTexture: THREE.CanvasTexture | null = look.useSkyTexture ? makeDuskSkyTexture() : null;
  scene.background = skyTexture ?? new THREE.Color(look.void);
  scene.backgroundIntensity = 1.0;
  scene.fog = new THREE.FogExp2(look.void, look.fogDensity);

  const width = Math.max(320, container.clientWidth);
  const height = Math.max(240, container.clientHeight);
  const camera = new THREE.PerspectiveCamera(36, width / height, 0.25, 1400);
  const defaultCam = site?.cameras?.find((c) => c.id === 'overview') ?? {
    position: [205, 112, 222] as [number, number, number],
    target: [80, 8, 78] as [number, number, number],
    fov: 42,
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
  controls.maxDistance = 620;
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
    scene.environmentIntensity = look.envIntensity;
    hdr.dispose();
    pmrem.dispose();
  } catch (e) {
    console.warn('[scene] HDR environment missing, using RoomEnvironment', e);
    const pmrem = new THREE.PMREMGenerator(renderer);
    envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = look.envIntensityFallback;
    pmrem.dispose();
  }

  const hemi = new THREE.HemisphereLight(look.hemiSky, look.hemiGround, look.hemiIntensity);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(look.keyColor, look.keyIntensity);
  // 立体库模式：保持原主光方向（东南高角度打向西北），只把照射中心/阴影范围移到货架区
  keyLight.position.set(-90, 150, 228);
  keyLight.target.position.set(80, 2, 78);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(quality === 'low' ? 1024 : 2048, quality === 'low' ? 1024 : 2048);
  const sc = keyLight.shadow.camera;
  sc.left = -120;
  sc.right = 120;
  sc.top = 120;
  sc.bottom = -120;
  sc.near = 10;
  sc.far = 520;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.06;
  keyLight.shadow.radius = look.shadowRadius;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const fill = new THREE.DirectionalLight(look.fillColor, look.fillIntensity);
  fill.position.set(230, 76, -170);
  fill.target.position.set(80, 6, 78);
  scene.add(fill);
  scene.add(fill.target);

  const rim = new THREE.DirectionalLight(look.rimColor, look.rimIntensity);
  rim.position.set(-200, 44, -120);
  rim.target.position.set(80, 8, 78);
  scene.add(rim);
  scene.add(rim.target);

  // 立体库模式工位聚光：3F 入库输送带 / 2F 输送带 / 1F 库端输送
  const spotArm = new THREE.SpotLight('#FFE0B8', look.spotArm, 90, 0.72, 0.78, 1.4);
  spotArm.position.set(150, 30, 86);
  spotArm.target.position.set(143, 12, 64);
  scene.add(spotArm);
  scene.add(spotArm.target);
  const spotPick = new THREE.SpotLight('#D6E8FF', look.spotPick, 80, 0.8, 0.85, 1.45);
  spotPick.position.set(138, 20, 0);
  spotPick.target.position.set(147.5, 6.6, 13);
  scene.add(spotPick);
  scene.add(spotPick.target);
  const spotOut = new THREE.SpotLight('#FFE1BE', look.spotOut, 70, 0.82, 0.85, 1.45);
  spotOut.position.set(2, 18, 98);
  spotOut.target.position.set(20, 0.5, 78);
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

  // 货位占用：config/visu.yaml enabled 时用 WCS 真实位图逐货位建托盘；否则回退演示填充率。
  // racks / loads 用 let：WCS 首轮快照晚于场景初始化到达时（或刷新后占用变化时）整体重建。
  let racks: RackBuild = buildRacks(layout, mats, tex, store.inventory);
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

  // 立体库详图配套：西翼库前/库后区、2F/3F 端头占位块、离线缠膜机、地面标注
  const aux = buildAux(layout, mats, tex);
  scene.add(aux.group);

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

  let loads = buildLoads(
    {
      arms: layout.arms.map((a) => ({ id: a.id, x: a.x, y: a.y, z: a.z })),
    },
    mats,
    racks,
    models,
  );
  scene.add(loads.group);

  /**
   * 堆垛机取/放货驱动的本地货位覆盖（PLC platformHasGoods 边沿 → pick/place）：
   *  - 取货：源货位托盘隐藏（visible=false）；
   *  - 放货：目标货位显示/动态放置托盘（visible=true）；
   *  - WCS 库存快照刷新重建 racks/loads 时保留尚未被服务端快照追上的本地覆盖。
   */
  interface RackOverride {
    visible: boolean;
    pose: SlotPose;
  }
  const rackOverrides = new Map<string, RackOverride>();
  function applyRackOverride(key: string, visible: boolean, pose: SlotPose): void {
    rackOverrides.set(key, { visible, pose });
    loads.applyOverride(key, visible, pose);
  }
  function syncRackOverridesAfterRebuild(): void {
    for (const [key, ov] of [...rackOverrides.entries()]) {
      // 新的基础占用已与本地期望一致：覆盖完成，交由库存真值接管
      if (ov.visible === loads.hasBaseSlot(key)) {
        rackOverrides.delete(key);
        continue;
      }
      loads.applyOverride(key, ov.visible, ov.pose);
    }
  }
  function drainCraneRackOps(): void {
    for (const op of equipment.drainCraneRackOps()) {
      applyRackOverride(op.slotKey, op.type === 'place', op.pose);
    }
  }

  /**
   * 当前场景实际采用的占用签名（只看内容，不含 updatedAt）：仅当占用发生变化时才重建，
   * 避免每次 5 分钟定时刷新都重建 2 万多个托盘实例。
   */
  const inventorySignature = (inv: SiteInventory | null): string => {
    if (!inv || inv.stale || !inv.racks?.length) return '';
    let h = 2166136261;
    for (const r of inv.racks) {
      const text = `${r.id}:${r.occupied}:${r.bits}`;
      for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
    }
    return `${inv.positionsTotal}:${inv.palletsStored}:${h >>> 0}`;
  };
  let occupancySig = inventorySignature(store.inventory);

  /**
   * 用最新 WCS 货位快照重建 racks / loads。
   * 说明：货架结构本身（立柱/横梁/层板）与占用无关，但 buildRacks 把结构和占用位一起生成，
   * 因此这里整体重建；旧实例释放时只释放独占的几何/材质（标牌），实例化网格复用共享 unitBox 与 mats。
   */
  function rebuildRacks(inv: SiteInventory | null): void {
    const oldRacks = racks;
    const oldLoads = loads;
    const nextRacks = buildRacks(layout, mats, tex, inv);
    const nextLoads = buildLoads(
      { arms: layout.arms.map((a) => ({ id: a.id, x: a.x, y: a.y, z: a.z })) },
      mats,
      nextRacks,
      models,
    );
    scene.remove(oldRacks.group);
    scene.remove(oldLoads.group);
    scene.add(nextRacks.group);
    scene.add(nextLoads.group);
    racks = nextRacks;
    loads = nextLoads;
    syncRackOverridesAfterRebuild();
    // 释放旧标牌（独占几何+材质+canvas 贴图）与旧货箱（独占几何+材质）；共享实例化资源不释放。
    for (const sign of oldRacks.signs) {
      sign.geometry.dispose();
      const m = sign.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
    }
    for (const mesh of oldLoads.meshes) {
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat.dispose();
    }
    // 选中的库位仍按坐标存在；但货箱实例已换，旧的拾取引用作废（下次点击重新生成）。
  }

  /* ------------------------------ 堆垛机异常 → 两侧货架闪烁 ------------------------------ */
  // 与参考项目 scada3d 的 rack_alarm_helper 同口径：state==='alarm' 的堆垛机 → 其巷道两排内排货架，
  // 500ms 红 / 500ms 原色，全场景共用一个相位；重复遥测不重置相位，恢复正常的排立即还原原色。
  let rackAlertRows = new Set<string>();
  let rackAlertOn = false;
  let rackAlertPhaseStart = 0;
  let rackAlertRacks: RackBuild | null = null;

  function syncRackAlarms(nowS: number, telemetry: TelemetrySnapshot | null): void {
    const nextRows = alarmRowIdsForTelemetry(layout, telemetry);

    // 库存刷新会整体重建 racks：新网格默认原色，需要把仍处于告警的排按当前相位重新涂上。
    if (rackAlertRacks !== racks) {
      rackAlertRacks = racks;
      if (rackAlertRows.size > 0) racks.setRowsAlert(rackAlertRows, rackAlertOn);
    }

    // 已恢复正常的排：无论当前处于亮/灭相位都显式还原原色，避免残留告警色。
    const removed: string[] = [];
    for (const rowId of rackAlertRows) if (!nextRows.has(rowId)) removed.push(rowId);
    if (removed.length > 0) racks.setRowsAlert(removed, false);

    const hadActive = rackAlertRows.size > 0;
    if (nextRows.size === 0) {
      rackAlertRows = nextRows;
      rackAlertOn = false;
      return;
    }

    if (!hadActive) {
      // 从无告警到有告警：立即亮红，相位从此刻开始计时。
      rackAlertPhaseStart = nowS;
      rackAlertOn = true;
      rackAlertRows = nextRows;
      racks.setRowsAlert(nextRows, true);
      return;
    }

    // 已有告警在闪：新加入的排对齐当前相位，不重启计时器。
    const added: string[] = [];
    for (const rowId of nextRows) if (!rackAlertRows.has(rowId)) added.push(rowId);
    rackAlertRows = nextRows;
    if (added.length > 0) racks.setRowsAlert(added, rackAlertOn);

    const nextOn = rackAlarmPhaseOn(nowS, rackAlertPhaseStart);
    if (nextOn !== rackAlertOn) {
      rackAlertOn = nextOn;
      racks.setRowsAlert(rackAlertRows, rackAlertOn);
    }
  }

  // 为射线拾取补充 userData
  const pickables: THREE.Object3D[] = [];
  for (const p of [...conveyors.pickables]) {
    p.mesh.userData.instanceDevices = p.instanceDevices;
    pickables.push(p.mesh);
  }
  for (const o of equipment.pickables) pickables.push(o);
  for (const o of props.pickables) pickables.push(o);
  for (const o of aux.pickables) pickables.push(o);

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
      staticAnchors.set(dev.id, { pos: [lift.x, lift.y + lift.modelHeight + 0.35, lift.z], floor: lift.floor, radius: 1.4, baseY: lift.y });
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
    // 静态机械臂 / HT1、HT2 提升机尚未登记进 devices.yaml（无电控数据），但场景中可点击、可双击聚焦。
    // 锚点直接取布局坐标，避免“看得到却定位不到”。
    const armSt = layout.arms.find((a) => a.id === deviceId);
    if (armSt) return { pos: [armSt.x, armSt.y + 2.4, armSt.z], floor: '3F', radius: 1.8, baseY: armSt.y };
    const liftSt = layout.lifts.find((l) => l.id === deviceId);
    if (liftSt) return { pos: [liftSt.x, liftSt.y + liftSt.modelHeight / 2, liftSt.z], floor: 'ALL', radius: 1.5, baseY: liftSt.y };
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
  // 落地后继续跟着选中的设备平移镜头（堆垛机在 42–54 s 周期里以数 m/s 行走，落点后不再跟随就会
  // 让刚对准的机位在 1–2 秒内变成一条空巷道）。任何手动相机操作 / 取消选中 / 机位切换都会终止跟随。
  const focusLast = new THREE.Vector3();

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

  /**
   * 近景机位：沿“当前相机 → 焦点”的水平方向后退到 dist 米，俯角收敛到 18°~54°。
   * 既保持原视角方向，又不会超出 OrbitControls 极角限制（避免降落瞬间被夹回），且 dist 不小于 minDistance(6)。
   * 焦点必须是射线命中点（hit.point）：库位货箱在货架内紧密排列，overview 下是掠射角，
   * 若以箱体中心为焦点，视线会被相邻货箱/立柱挡住（实测 31/36 被挡）；改取命中点后 36/36 无遮挡。
   */
  function focusNearPoint(p: [number, number, number], opts: { dist: number; fov?: number; duration?: number; floorY?: number }) {
    const [px, py, pz] = p;
    const dx = camera.position.x - px;
    const dy = camera.position.y - py;
    const dz = camera.position.z - pz;
    const hLen = Math.hypot(dx, dz) || 1;
    const elev = THREE.MathUtils.clamp(Math.atan2(Math.max(dy, 0), hLen), 0.32, 0.95);
    const floorY = opts.floorY ?? 0;
    const pos: [number, number, number] = [
      px + (dx / hLen) * Math.cos(elev) * opts.dist,
      Math.max(floorY + 2.2, py + Math.sin(elev) * opts.dist),
      pz + (dz / hLen) * Math.cos(elev) * opts.dist,
    ];
    const target: [number, number, number] = [px, py + 0.25, pz];
    flyTo(pos, target, opts.fov ?? 36, opts.duration ?? 1.05);
  }

  function focusDevice(deviceId: string, duration = 1.25, focusPoint?: [number, number, number] | null) {
    const dev = deviceById.get(deviceId);
    const anchor = resolveAnchor(deviceId);
    if (!anchor) return;
    const [x, y, z] = anchor.pos;
    // 场景里有 146 台 AGV，只有 22 台登记为逻辑设备；未登记的按场景归属推断类型，保证双击也能用对应近景机位
    const type =
      dev?.type ??
      (equipment.agvs.has(deviceId) ? 'agv' : equipment.cranes.has(deviceId) ? 'stacker' : equipment.arms.has(deviceId) ? 'arm' : layout.lifts.some((l) => l.id === deviceId) ? 'lift' : 'conveyor');
    const floorY = anchor.baseY;
    let pos: [number, number, number];
    let target: [number, number, number];
    let fov = 34;
    if (type === 'conveyor' && focusPoint) {
      // 输送线：740 段共用 7 个逻辑设备，锚点只代表整条线的一个点。
      // 聚焦时对准“被点中的那一段”（focusPoint），沿当前视线方向拉近，而不是飞回逻辑设备的固定锚点。
      focusNearPoint(focusPoint, { dist: 9, fov: 36, duration: Math.min(duration, 1.05), floorY });
      return;
    }
    if (type === 'stacker') {
      // 站在巷道内、巷道中线附近看向堆垛机：保留两侧货架纵深。
      // 巷道净宽只有 1.5 m（内排面距中线 0.75 m），相机横向偏移必须 < 0.6 m，
      // 否则会落进货架实体里 —— 旧值 z + 1.15 m 就会穿进货架、画面被托盘糊死。
      // 纵向：机高 22 m，在 26 m 距离用 fov 50 才勉强框满（2·26·tan25° ≈ 24.2 m）。
      target = [x, 8.9, z];
      pos = [x - 26, 12.4, z + 0.45];
      fov = 50;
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
      const liftSt = layout.lifts.find((l) => l.id === deviceId);
      if (!liftSt) return;
      // 贯通三层：从西侧看去，保留整个竖井及各楼层标高（不仅取1F载货台）。
      target = [x, liftSt.y + Math.min(5.6, liftSt.modelHeight * 0.5), z];
      pos = [x - 13.8, liftSt.y + 9.4, z + 10.2];
      fov = 42;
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
      // 飞行中修正落点，落地后继续跟随（见 animate 的 else 分支）
      focusFollow = {
        id: deviceId,
        posDx: pos[0] - x, posDy: pos[1], posDz: pos[2] - z,
        tgtDx: target[0] - x, tgtDy: target[1], tgtDz: target[2] - z,
      };
      focusLast.set(x, 0, z);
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
    } else if (intent.kind === 'slot') {
      // 库位货箱：对准点击命中点，沿当前视线退到 7 m（实测该位姿 36/36 无遮挡、不落入货架内部）
      if (intent.focus) focusNearPoint(intent.focus, { dist: 7, fov: 36, duration: 1.05 });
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
      aux.floorGroups[f].visible = show;
      equipment.floorGroups[f].visible = show;
    }
    // 恢复的 7 台机械臂在东侧后道 3F 平台；只在 3F 或全楼视图显示，1F/2F 下隐藏。
    for (const a of equipment.arms.values()) a.root.visible = filter === '3F' || filter === 'all';
    // HT1/HT2 贯穿 1F–3F：不能挂单个 floorGroup，任何楼层或全楼视图都必须保留。
    props.group.traverse((o) => {
      if (o.userData?.kind === 'lift' && o.userData?.staticModel) o.visible = true;
    });
    // 隐藏不在当前楼层的堆垛机？堆垛机贯穿全楼，保留。3F 时不以 3F 之外的载货台为目标。
    // 与堆垛机同理，HT1/HT2 的贯穿立柱/高架部分在三层任一视图保留；各层的输送、AGV、aux 仍按原楼层过滤。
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
      bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), look.bloomStrength, look.bloomRadius, look.bloomThreshold);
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
  interface DevicePick {
    deviceId: string;
    alarmId?: string;
    kind?: string;
    point?: [number, number, number];
  }
  interface SlotPick {
    /** 货位唯一键：排:列:层:深 */
    key: string;
    slot: PalletSlot;
    /** 射线命中的货箱表面世界坐标（不是箱体中心） */
    point: [number, number, number];
  }
  type ScenePick = { type: 'device'; hit: DevicePick } | { type: 'slot'; hit: SlotPick };
  // 双击判定：同一目标（设备 id 或货位 key）、两次 pointerup 间隔 ≤360ms 且位移 ≤8px
  interface LastClick {
    deviceId: string;
    slotKey: string;
    kind: string | null;
    point: [number, number, number] | null;
    at: number;
    x: number;
    y: number;
  }
  const emptyLastClick = (): LastClick => ({ deviceId: '', slotKey: '', kind: null, point: null, at: 0, x: 0, y: 0 });
  let lastClick: LastClick = emptyLastClick();

  function isVisible(obj: THREE.Object3D): boolean {
    let o: THREE.Object3D | null = obj;
    while (o) {
      if (!o.visible) return false;
      o = o.parent;
    }
    return true;
  }

  function setRay(clientX: number, clientY: number) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
  }

  function resolveDeviceHit(hit: THREE.Intersection): DevicePick | null {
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
    if (!deviceId) return null;
    const active = useAppStore.getState().alarms.find((a) => a.deviceId === deviceId && (a.status === 'active' || a.status === 'acknowledged'));
    // 代理盒上带 kind（agv / crane / arm / conveyor）；静态提升机的 deviceId/kind 在组上，
    // 命中合并后的子 Mesh 时需向上找，不能让未登记设备回退成“输送机”。
    let kind = o.userData.kind as string | undefined;
    for (let p: THREE.Object3D | null = o.parent; !kind && p; p = p.parent) kind = p.userData?.kind as string | undefined;
    // point 为射线命中的世界坐标（输送线聚焦到被点中的那一段用）
    return {
      deviceId,
      alarmId: active?.id,
      kind,
      point: hit.point ? [hit.point.x, hit.point.y, hit.point.z] : undefined,
    };
  }

  function hitDevice(list: THREE.Object3D[], clientX: number, clientY: number): DevicePick | null {
    setRay(clientX, clientY);
    const targets = list.filter((o) => isVisible(o));
    const hits = raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const dev = resolveDeviceHit(hit);
      if (dev) return dev;
    }
    return null;
  }

  /** 半透明几何（玻璃罩 / 透明贴片，opacity < 0.5）不参与点击遮挡 */
  function isTranslucent(o: THREE.Object3D): boolean {
    const mat = (o as THREE.Mesh).material;
    if (!mat) return false;
    const list = Array.isArray(mat) ? mat : [mat];
    return list.length > 0 && list.every((m) => m.transparent && m.opacity < 0.5);
  }

  function isRackPart(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === racks.group) return true;
    return false;
  }

  /**
   * 场景点击拾取：库位货箱 + 设备拾取物 + 货架结构，按距离取最近命中。
   * - 命中货箱（userData.kind==='slot'）→ slot，instanceId 即 racks.slots 下标
   * - 命中带设备标记的网格 → device（沿用 hitDevice 的解析规则）
   * - 先命中货架结构 / 其他几何体 → null：它会挡住后方的设备与库位，不再穿透
   * 只用于 pointerup 点击（pointermove 悬停仍走 hitDevice，成本要低）。
   */
  function pickScene(clientX: number, clientY: number): ScenePick | null {
    setRay(clientX, clientY);
    const targets: THREE.Object3D[] = [];
    for (const o of pickables) if (isVisible(o)) targets.push(o);
    for (const o of loads.meshes) if (isVisible(o)) targets.push(o);
    for (const o of racks.group.children) if (isVisible(o) && !isTranslucent(o)) targets.push(o);
    const hits = raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const o = hit.object;
      if (o.userData.kind === 'slot') {
        const slot = hit.instanceId != null ? racks.slots[hit.instanceId] : undefined;
        if (!slot) continue;
        return {
          type: 'slot',
          hit: {
            key: `${slot.row}:${slot.bay}:${slot.level}:${slot.depth}`,
            slot,
            point: [hit.point.x, hit.point.y, hit.point.z],
          },
        };
      }
      const dev = resolveDeviceHit(hit);
      if (dev) return { type: 'device', hit: dev };
      if (isRackPart(o)) return null;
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
    focusFollow = null;
  }
  function onPointerUp(ev: PointerEvent) {
    pointerActive = false;
    const dist = Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y);
    if (dist > 5 || performance.now() - downAt > 520) return;
    if (ev.button !== 0) return;
    const pick = pickScene(ev.clientX, ev.clientY);
    const st = useAppStore.getState();
    const now = performance.now();
    const inDoubleWindow = now - lastClick.at <= 360 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) <= 8;
    if (pick?.type === 'slot') {
      const { key, point, slot } = pick.hit;
      if (lastClick.slotKey === key && inDoubleWindow) {
        lastClick = emptyLastClick();
        // 双击库位：只发库位聚焦指令。不调用 selectDevice —— 不选设备、不自动展开右栏（避免画布重排导致双击错位）、不切楼层过滤
        st.focusSlot(key, point);
      } else {
        lastClick = { deviceId: '', slotKey: key, kind: null, point, at: now, x: ev.clientX, y: ev.clientY };
        // 单击库位：右侧展开「库位详情」面板（WCS 按坐标查询），不移动镜头；双击再聚焦拉近。
        st.selectSlot({ rackId: slot.row, bay: slot.bay, level: slot.level, depth: slot.depth });
      }
      selectionPoint = null;
      return;
    }
    if (pick?.type === 'device') {
      const hit = pick.hit;
      // 输送线：聚焦/选中环都落在被点中的那一段（hit.point），而不是逻辑设备的固定锚点
      const pt = hit.kind === 'conveyor' && hit.point ? hit.point : null;
      const isDouble = lastClick.deviceId === hit.deviceId && inDoubleWindow;
      if (isDouble) {
        lastClick = emptyLastClick();
        // 双击模型：选中并拉近镜头聚焦放大（复用设备聚焦机位 + 运动跟随）
        st.selectDevice(hit.deviceId, { alarmId: hit.alarmId ?? null, fromScene: false, kind: hit.kind ?? null, focus: pt });
      } else {
        lastClick = { deviceId: hit.deviceId, slotKey: '', kind: hit.kind ?? null, point: pt, at: now, x: ev.clientX, y: ev.clientY };
        st.selectDevice(hit.deviceId, { alarmId: hit.alarmId ?? null, fromScene: true, kind: hit.kind ?? null });
      }
      if (pt) {
        const floor = deviceById.get(hit.deviceId)?.floor ?? '1F';
        selectionPoint = { id: hit.deviceId, pos: pt, baseY: FLOOR_ELEV[floor], floor };
      } else {
        selectionPoint = null;
      }
      return;
    }
    // 未命中可交互对象（空白处 / 被货架结构挡住 / 非设备拾取物）
    if (lastClick.slotKey && inDoubleWindow) {
      // 第二击落空（例如在两格货位之间的立柱上松开）：仍按首击的库位做双击聚焦
      const key = lastClick.slotKey;
      const focus = lastClick.point;
      lastClick = emptyLastClick();
      if (focus) st.focusSlot(key, focus);
    } else if (lastClick.deviceId && inDoubleWindow) {
      // 第二击落空（移动中的模型刚好移开几厘米）：仍按首击命中的同一设备做双击聚焦，避免“双击没反应”
      const id = lastClick.deviceId;
      const kind = lastClick.kind;
      const focus = lastClick.point;
      lastClick = emptyLastClick();
      st.selectDevice(id, { fromScene: false, kind, focus });
    } else {
      lastClick = emptyLastClick();
      st.clearSelection();
    }
  }
  function onWheel() {
    cancelFly();
    focusFollow = null;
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
  /**
   * S7 整块采集（真实模式）的 3D 语义：
   *  - 输送机运行字典未提供 → 真实模式 3F 链轮默认不转（只按告警染色），不伪造运行态；
   *  - 告警粒度是“整条线”：CP32/CP33/CP34 任一 P/R 设备 isAbnormal → 3F 整条线报红
   *    （用户 2026-12-26 确认；P/R → CV3F 段逐段映射未提供，按整线处理）。
   */
  const conveyorLineAlarm = (t: TelemetrySnapshot | null): boolean => {
    if (!t || t.synthetic) return false;
    if ((t.conveyorStates?.length ?? 0) > 0) return t.conveyorStates!.some((s) => s.isAbnormal === true);
    if ((t.conveyors?.length ?? 0) > 0) return t.conveyors.some((c) => c.floor === '3F' && c.alarm === true);
    // 兜底：仅收到事件（如重放/单独事件）时，按 P/R 设备活跃告警判断
    return useAppStore
      .getState()
      .alarms.some((a) => (a.status === 'active' || a.status === 'acknowledged') && /^(P3[234]\d{3}|R130[234]\d)$/.test(a.deviceId));
  };
  const conveyorFloorRunning = (t: TelemetrySnapshot | null): Partial<Record<FloorId, boolean>> => {
    if (!t) return {};
    if (t.synthetic) return { '1F': true, '2F': true, '3F': true };
    const out: Partial<Record<FloorId, boolean>> = {};
    for (const c of t.conveyors ?? []) if (c.running) out[c.floor] = true;
    return out;
  };
  let latestTelemetry: TelemetrySnapshot | null = useAppStore.getState().telemetry;
  let selectedDeviceId: string | null = useAppStore.getState().selectedDeviceId;
  const unsubscribe = useAppStore.subscribe((state, prev) => {
    latestTelemetry = state.telemetry ?? latestTelemetry;
    if (state.cameraIntent !== prev.cameraIntent) handleCameraIntent(state.cameraIntent);
    if (state.selectedDeviceId !== prev.selectedDeviceId) {
      selectedDeviceId = state.selectedDeviceId;
      if (selectionPoint && selectionPoint.id !== selectedDeviceId) selectionPoint = null;
      // 取消选中或换了一台设备：立即停止跟随（新的设备聚焦会重新设置 focusFollow）
      if (!state.selectedDeviceId || state.selectedDeviceId !== focusFollow?.id) focusFollow = null;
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
      conveyors.setLineAlarm(conveyorLineAlarm(latestTelemetry));
    }
    if (state.inventory !== prev.inventory) {
      const nextSig = inventorySignature(state.inventory);
      if (nextSig !== occupancySig) {
        occupancySig = nextSig;
        rebuildRacks(state.inventory);
        // 货位重建后旧选中槽位可能已无货；保留选中面板但清掉旧拾取环。
        selectionPoint = null;
      }
    }
  });

  // 初始化
  applyFloorFilter(useAppStore.getState().floorFilter);
  rebuildAlarmVisuals();
  conveyors.setLineAlarm(conveyorLineAlarm(latestTelemetry));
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
        if (focusFollow) {
          const anchorNow = resolveAnchor(focusFollow.id);
          if (anchorNow) focusLast.set(anchorNow.pos[0], 0, anchorNow.pos[2]);
          else focusFollow = null;
        }
        dprHoldWindows = 2;
        shadowFrames = 999; // 落地立即补一帧阴影，避免飞行期间暂停阴影造成滞后
        controls.enabled = true;
        controls.autoRotate = useAppStore.getState().autoRotate;
        controls.update();
      }
    } else {
      // 落地后的运动跟随：按设备锚点位移同步平移相机与注视点（不改变用户拉好的距离/角度）。
      // 只在选中设备与跟随目标一致时生效；拖拽/滚轮/切机位/取消选中都会清掉 focusFollow。
      if (focusFollow) {
        const sel = useAppStore.getState().selectedDeviceId;
        const anchorNow = sel === focusFollow.id ? resolveAnchor(focusFollow.id) : null;
        if (!anchorNow) {
          focusFollow = null;
        } else {
          const dx = anchorNow.pos[0] - focusLast.x;
          const dz = anchorNow.pos[2] - focusLast.z;
          if (dx !== 0 || dz !== 0) {
            camera.position.x += dx;
            camera.position.z += dz;
            controls.target.x += dx;
            controls.target.z += dz;
            focusLast.set(anchorNow.pos[0], 0, anchorNow.pos[2]);
          }
        }
      }
      controls.update();
    }

    hall.update(t, dt);
    props.update(t, dt);
    aux.update(t, dt);
    // 真实整块采集：输送机运行字典未提供 → 不按真实 running 转动（默认停）；演示模式照旧全转。
    conveyors.update(t, dt, conveyorFloorRunning(latestTelemetry));
    conveyors.setLineAlarm(conveyorLineAlarm(latestTelemetry));
    equipment.update(t, dt, latestTelemetry, camera.position);
    drainCraneRackOps();
    syncRackAlarms(t, latestTelemetry);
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
  drainCraneRackOps();
  conveyors.update(0, 0, conveyorFloorRunning(latestTelemetry));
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
      focusFollow = null;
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
    /** 当前观感预设（?look=day|dusk）；验收脚本用 */
    getLook() {
      return {
        id: lookId,
        void: look.void,
        fog: { color: `#${(scene.fog as THREE.FogExp2).color.getHexString()}`, density: (scene.fog as THREE.FogExp2).density },
        exposure: renderer.toneMappingExposure,
        background: scene.background instanceof THREE.Color ? `#${scene.background.getHexString()}` : 'texture',
        environmentIntensity: scene.environmentIntensity,
        skyTexture: !!skyTexture,
      };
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
    skyTexture?.dispose();
    if ((window as unknown as { __twinDebug?: typeof debugApi }).__twinDebug === debugApi) {
      delete (window as unknown as { __twinDebug?: typeof debugApi }).__twinDebug;
    }
    renderer.domElement.remove();
  };

  return { dispose };
}
