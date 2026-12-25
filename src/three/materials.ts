import * as THREE from 'three';
import type { SceneTextures } from './textures';

export interface SceneMaterials {
  floor: THREE.MeshPhysicalMaterial;
  concreteDeck: THREE.MeshStandardMaterial;
  slabEdge: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
  /** 立体库模式下的防火墙（DWG 防火分隔墙；带警示色，便于区分普通墙体） */
  fireWall: THREE.MeshStandardMaterial;
  structure: THREE.MeshStandardMaterial;
  structureDark: THREE.MeshStandardMaterial;
  structureMid: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  steelDark: THREE.MeshStandardMaterial;
  steelLight: THREE.MeshStandardMaterial;
  galvanized: THREE.MeshStandardMaterial;
  rackBlue: THREE.MeshStandardMaterial;
  rackBlueDark: THREE.MeshStandardMaterial;
  rackOrange: THREE.MeshStandardMaterial;
  convBlue: THREE.MeshStandardMaterial;
  convBlueDark: THREE.MeshStandardMaterial;
  /** 现场输送机台面：蓝色花纹钢板 */
  convDeck: THREE.MeshStandardMaterial;
  /** 减速电机铸铁本色（现场为未喷漆的灰铸铁蜗轮蜗杆减速机） */
  motorGray: THREE.MeshStandardMaterial;
  /** 机架上被漆雾罩住的镀锌压条/过渡条（比新鲜镀锌暗，避免出现发白边框） */
  convKerb: THREE.MeshStandardMaterial;
  /** 现场双排滚子链：发黑合金钢，链板侧缘被磨亮 */
  chainSteel: THREE.MeshStandardMaterial;
  /** 链轮/销轴：渗碳后磨亮的合金钢，比链条亮得多 */
  sprocketSteel: THREE.MeshStandardMaterial;
  /** 驱动站凹槽两侧的黄色聚氨酯护垫（现场是饱和的桔黄，不是警示漆的黄） */
  padYellow: THREE.MeshStandardMaterial;
  /** 台面折弯压筋/无贴图的蓝漆面：与花纹板同色同粗糙度，避免出现一块发亮的"贴片" */
  convPaint: THREE.MeshStandardMaterial;
  wireDeck: THREE.MeshStandardMaterial;
  safetyYellow: THREE.MeshStandardMaterial;
  safetyRed: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  glass: THREE.MeshPhysicalMaterial;
  belt: THREE.MeshStandardMaterial;
  fence: THREE.MeshBasicMaterial;
  hazard: THREE.MeshStandardMaterial;
  grating: THREE.MeshStandardMaterial;
  lineWhite: THREE.MeshBasicMaterial;
  lineYellow: THREE.MeshBasicMaterial;
  lineGrey: THREE.MeshBasicMaterial;
  wood: THREE.MeshStandardMaterial;
  boxTissueBlue: THREE.MeshStandardMaterial;
  boxTissueGold: THREE.MeshStandardMaterial;
  boxKraft: THREE.MeshStandardMaterial;
  emissiveWarm: THREE.MeshStandardMaterial;
  emissiveCool: THREE.MeshStandardMaterial;
  emissiveRed: THREE.MeshStandardMaterial;
  emissiveAmber: THREE.MeshStandardMaterial;
  emissiveGreen: THREE.MeshStandardMaterial;
  beaconRed: THREE.MeshStandardMaterial;
  beaconAmber: THREE.MeshStandardMaterial;
  beaconGreen: THREE.MeshStandardMaterial;
}

export function createMaterials(tex: SceneTextures): SceneMaterials {
  const floorAlbedo = tex.concreteAlbedo.clone();
  const floorRough = tex.concreteRough.clone();
  const floorNormal = tex.concreteNormal.clone();
  for (const t of [floorAlbedo, floorRough, floorNormal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(34, 22);
    t.needsUpdate = true;
  }
  const deckAlbedo = tex.concreteAlbedo.clone();
  const deckNormal = tex.concreteNormal.clone();
  for (const t of [deckAlbedo, deckNormal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(5, 5);
    t.needsUpdate = true;
  }
  tex.belt.wrapS = tex.belt.wrapT = THREE.RepeatWrapping;

  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);

  return {
    floor: new THREE.MeshPhysicalMaterial({
      map: floorAlbedo,
      roughnessMap: floorRough,
      normalMap: floorNormal,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughness: 0.72,
      metalness: 0.03,
      clearcoat: 0.32,
      clearcoatRoughness: 0.36,
      envMapIntensity: 0.85,
      color: new THREE.Color('#E5DFD2'),
    }),
    concreteDeck: std({
      map: deckAlbedo,
      normalMap: deckNormal,
      normalScale: new THREE.Vector2(0.3, 0.3),
      roughness: 0.82,
      metalness: 0.02,
      color: new THREE.Color('#AFB4BA'),
      envMapIntensity: 0.55,
    }),
    slabEdge: std({ color: '#2C3035', roughness: 0.88, metalness: 0.08, envMapIntensity: 0.4 }),
    wall: std({
      map: tex.wallPanel,
      roughness: 0.62,
      metalness: 0.32,
      color: new THREE.Color('#9CA8B5'),
      envMapIntensity: 0.55,
      side: THREE.DoubleSide,
    }),
    fireWall: std({ color: '#8C5A3C', roughness: 0.86, metalness: 0.04, envMapIntensity: 0.35 }),
    structure: std({ color: '#343B43', roughness: 0.6, metalness: 0.35, envMapIntensity: 0.7 }),
    structureDark: std({ color: '#1D2228', roughness: 0.7, metalness: 0.25, envMapIntensity: 0.45 }),
    structureMid: std({ color: '#434B54', roughness: 0.56, metalness: 0.35, envMapIntensity: 0.75 }),
    steel: std({ color: '#9AA1A8', roughness: 0.4, metalness: 0.82, envMapIntensity: 1.1 }),
    steelDark: std({ color: '#343B43', roughness: 0.5, metalness: 0.65, envMapIntensity: 0.85 }),
    steelLight: std({ color: '#C2C7CB', roughness: 0.34, metalness: 0.85, envMapIntensity: 1.15 }),
    galvanized: std({ color: '#AEB6BD', roughness: 0.48, metalness: 0.78, envMapIntensity: 0.95 }),
    rackBlue: std({
      color: '#234B7D',
      roughness: 0.4,
      metalness: 0.42,
      roughnessMap: tex.concreteRough,
      envMapIntensity: 0.95,
    }),
    rackBlueDark: std({ color: '#1B385B', roughness: 0.46, metalness: 0.4, envMapIntensity: 0.8 }),
    rackOrange: std({ color: '#D26A34', roughness: 0.38, metalness: 0.35, envMapIntensity: 0.95 }),
    // 现场照片：输送机纵梁/端座为工业钢蓝，中央台面为蓝色花纹钢板，链条为发黑合金钢
    // 深钢蓝：现场照片取样 #2A5A78 / #1E4666，渲染里环境光会把亮度抬上去，
    // 所以基色要比取样值再暗一档，最终成像才落到照片的区间。
    convBlue: std({ color: '#0C3456', roughness: 0.48, metalness: 0.22, envMapIntensity: 0.55 }),
    convBlueDark: std({ color: '#08243A', roughness: 0.52, metalness: 0.3, envMapIntensity: 0.55 }),
    convDeck: std({
      map: tex.convDeck,
      roughnessMap: tex.convDeckRough,
      normalMap: tex.convDeckNormal,
      normalScale: new THREE.Vector2(0.72, 0.72),
      color: new THREE.Color('#FFFFFF'),
      // 现场是喷蓝漆的花纹钢板：漆膜基本不导电，高光必须压住底色，
      // 否则在这种近距离机位下花纹板会发白、看起来像未喷漆的镀锌板。
      roughness: 0.72,
      metalness: 0.06,
      envMapIntensity: 0.3,
    }),
    // 现场减速电机是灰绿色铸铁漆（照片取样 #5B686E / #545F63），不是浅灰塑料。
    // 凹槽里还有台面反射的补光，基色必须压到中灰偏暗，成像才不会发白。
    motorGray: std({ color: '#48525A', roughness: 0.55, metalness: 0.4, envMapIntensity: 0.45 }),
    convKerb: std({ color: '#6E7A82', roughness: 0.55, metalness: 0.55, envMapIntensity: 0.6 }),
    // 现场链条是发黑的滚子链（不是不锈钢），整体压暗才能和蓝漆台面拉开层次；
    // 链轮轴头/销轴是机加工面，明显更亮，负责在暗链条里点出节奏。
    chainSteel: std({ color: '#333130', roughness: 0.46, metalness: 0.82, envMapIntensity: 0.7 }),
    sprocketSteel: std({ color: '#8A877F', roughness: 0.34, metalness: 0.9, envMapIntensity: 0.85 }),
    // 现场护垫是芥末琥珀色聚氨酯（照片取样 #CD9C56 / #B29045），不是柠檬黄。
    // 凹槽口朝上、被台面反光打亮，env 必须压到很低，否则会烧成 #F3D470 那种塑料黄。
    padYellow: std({ color: '#A2690C', roughness: 0.66, metalness: 0.02, envMapIntensity: 0.14 }),
    convPaint: std({ color: '#0D3352', roughness: 0.7, metalness: 0.06, envMapIntensity: 0.3 }),
    wireDeck: std({ color: '#4A525B', roughness: 0.55, metalness: 0.58, envMapIntensity: 0.7 }),
    safetyYellow: std({ color: '#E9B12F', roughness: 0.44, metalness: 0.22, envMapIntensity: 0.85 }),
    safetyRed: std({ color: '#B92B22', roughness: 0.44, metalness: 0.32, envMapIntensity: 0.85 }),
    rubber: std({ color: '#141619', roughness: 0.86, metalness: 0.05, envMapIntensity: 0.3 }),
    // 玻璃/包膜：禁止使用 transmission —— 只要场景里存在 transmission>0 的材质，
    // three 每帧会把全部不透明物体再渲染进一张全分辨率 HalfFloat MSAA 离屏 RT。
    // 用 clearcoat + 低粗糙度 + 透明混合近似玻璃高光，观感接近，渲染成本降一个数量级。
    glass: new THREE.MeshPhysicalMaterial({
      color: '#BFD7E8',
      roughness: 0.08,
      metalness: 0.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      envMapIntensity: 1.35,
    }),
    belt: std({
      map: tex.belt,
      color: new THREE.Color('#A7ACB0'),
      roughness: 0.6,
      metalness: 0.45,
      envMapIntensity: 0.7,
    }),
    fence: new THREE.MeshBasicMaterial({
      map: tex.fenceMesh,
      transparent: true,
      alphaTest: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      color: new THREE.Color('#F2D681'),
      toneMapped: false,
    }),
    hazard: std({ map: tex.hazard, roughness: 0.58, metalness: 0.15 }),
    grating: std({
      map: tex.grating,
      transparent: true,
      alphaTest: 0.45,
      roughness: 0.5,
      metalness: 0.62,
      color: '#9AA3AC',
      side: THREE.DoubleSide,
    }),
    lineWhite: new THREE.MeshBasicMaterial({ color: '#D9D6CC', transparent: true, opacity: 0.64, depthWrite: false, toneMapped: false }),
    lineYellow: new THREE.MeshBasicMaterial({ color: '#DDA532', transparent: true, opacity: 0.86, depthWrite: false, toneMapped: false }),
    lineGrey: new THREE.MeshBasicMaterial({ color: '#1E2226', transparent: true, opacity: 0.68, depthWrite: false }),
    wood: std({ color: '#A37C50', roughness: 0.82, metalness: 0.02, envMapIntensity: 0.45 }),
    boxTissueBlue: std({ map: tex.boxTissueBlue, roughness: 0.62, metalness: 0.0, envMapIntensity: 0.45 }),
    boxTissueGold: std({ map: tex.boxTissueGold, roughness: 0.62, metalness: 0.0, envMapIntensity: 0.45 }),
    boxKraft: std({ map: tex.boxKraft, roughness: 0.7, metalness: 0.0, envMapIntensity: 0.4 }),
    emissiveWarm: std({ color: '#1A1A18', emissive: new THREE.Color('#FFE1B0'), emissiveIntensity: 5.5, roughness: 0.4 }),
    emissiveCool: std({ color: '#101418', emissive: new THREE.Color('#C8E2FF'), emissiveIntensity: 4.2, roughness: 0.4 }),
    emissiveRed: std({ color: '#1A0705', emissive: new THREE.Color('#FF3B2F'), emissiveIntensity: 5, roughness: 0.4 }),
    emissiveAmber: std({ color: '#1A1204', emissive: new THREE.Color('#FFB13B'), emissiveIntensity: 4.5, roughness: 0.4 }),
    emissiveGreen: std({ color: '#04130C', emissive: new THREE.Color('#52F2A8'), emissiveIntensity: 4.2, roughness: 0.4 }),
    beaconRed: std({ color: '#3A0A06', emissive: new THREE.Color('#FF3A2B'), emissiveIntensity: 2.2, roughness: 0.25, metalness: 0.1 }),
    beaconAmber: std({ color: '#3A2606', emissive: new THREE.Color('#FFAE2E'), emissiveIntensity: 1.6, roughness: 0.25, metalness: 0.1 }),
    beaconGreen: std({ color: '#062A1B', emissive: new THREE.Color('#35EFA0'), emissiveIntensity: 1.5, roughness: 0.25, metalness: 0.1 }),
  };
}
