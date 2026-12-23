import * as THREE from 'three';
import type { SceneTextures } from './textures';

export interface SceneMaterials {
  floor: THREE.MeshPhysicalMaterial;
  concreteDeck: THREE.MeshStandardMaterial;
  slabEdge: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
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
    // 现场照片：输送机纵梁/端座为工业钢蓝，中央台面略深，链条为发黑合金钢
    convBlue: std({ color: '#1D5F9B', roughness: 0.36, metalness: 0.48, envMapIntensity: 0.95 }),
    convBlueDark: std({ color: '#17466F', roughness: 0.42, metalness: 0.45, envMapIntensity: 0.85 }),
    wireDeck: std({ color: '#4A525B', roughness: 0.55, metalness: 0.58, envMapIntensity: 0.7 }),
    safetyYellow: std({ color: '#E9B12F', roughness: 0.44, metalness: 0.22, envMapIntensity: 0.85 }),
    safetyRed: std({ color: '#B92B22', roughness: 0.44, metalness: 0.32, envMapIntensity: 0.85 }),
    rubber: std({ color: '#141619', roughness: 0.86, metalness: 0.05, envMapIntensity: 0.3 }),
    glass: new THREE.MeshPhysicalMaterial({
      color: '#BFD7E8',
      roughness: 0.08,
      metalness: 0.0,
      transmission: 0.6,
      thickness: 0.15,
      transparent: true,
      opacity: 0.55,
      envMapIntensity: 1.2,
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
