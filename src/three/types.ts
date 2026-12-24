import type { FloorId } from '@shared/protocol';

export interface RackRow {
  id: string;
  side: 'N' | 'S';
  /** 是否为本巷道朝向堆垛机巷道的内排（false 为与内排背靠背的外排） */
  inner?: boolean;
  /** 本排沿进深方向货位层数：DWG 四排一组为单排单深（1），双深由背靠背两排实现 */
  positionsDeep?: number;
  x0: number;
  x1: number;
  z: number;
  bayCount: number;
  levels: number;
  depth: number;
  baseY: number;
  levelH: number;
  beamH: number;
  aisle: number;
  centreZ: number;
}

export interface Aisle {
  id: string;
  no: number;
  craneId: string;
  centerZ: number;
  x0: number;
  x1: number;
  rows: { id: string; side: string; x0: number; x1: number; z: number }[];
}

export interface Crane {
  id: string;
  aisle: number;
  kind: 'single' | 'dual';
  z: number;
  x: number;
  x0: number;
  x1: number;
  height: number;
  mastHeight: number;
}

export interface Conveyor {
  id: string;
  floor: FloorId;
  x: number;
  z: number;
  y: number;
  length: number;
  width: number;
  yaw: number;
  kind: 'chain' | 'roller';
  deckHeight: number;
  zone: string;
  /** DWG 成套输送单元模板；缺省为通用实例链/辊道 */
  template?: 'murata';
  /** 单元规格：DWG Murata 大/中/短单元 */
  unitType?: 'large' | 'medium' | 'short';
  /** 双链输送机的并行链条数（现场为 2） */
  chainCount?: number;
  /** 托盘框平面尺寸 [沿长向, 沿宽向]（m） */
  palletFrame?: [number, number];
  /** 溯源：DWG 匿名块 INSERT handle / 块定义 handle / 所在排 Ay（mm） */
  dwgHandle?: string;
  dwgBlock?: string;
  dwgRowY?: number;
}

export interface Agv {
  id: string;
  kind: 'c10' | 'e10tc' | 'e10th';
  model?: string;
  floor: FloorId;
  x: number;
  z: number;
  y: number;
  yaw: number;
  zone: string;
  area?: string;
}

export interface Arm {
  id: string;
  floor: FloorId;
  x: number;
  z: number;
  y: number;
  yaw: number;
}

export interface Wrapper {
  id: string;
  floor: FloorId;
  x: number;
  z: number;
  y: number;
  yaw: number;
}

export interface Lift {
  id: string;
  x: number;
  z: number;
  y: number;
  top: number;
  yaw: number;
}

export interface Fence {
  id: string;
  floor: FloorId;
  x: number;
  z: number;
  yaw: number;
  length: number;
  height: number;
}

export interface ControlCase {
  id: string;
  floor: FloorId;
  x: number;
  z: number;
  yaw: number;
}

export interface Deck {
  id: string;
  floor: FloorId;
  y: number;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface FloorLabel {
  id: string;
  text: string;
  floor: FloorId;
  x: number;
  z: number;
  yaw: number;
  tone: string;
  size: number;
}

export interface SiteLayout {
  meta: Record<string, unknown>;
  site: {
    bounds: { x0: number; x1: number; z0: number; z1: number };
    levels: number[];
    roof: { west: number; east: number };
    rack: { x0: number; x1: number; bayCount: number; levels: number; depth: number; baseY: number; levelH: number; beamH: number; positionsDeep?: number; rowsPerAisle?: number; aisleCount?: number; rowCount?: number };
  };
  aisles: Aisle[];
  racks: RackRow[];
  cranes: Crane[];
  rails: { id: string; aisle: number; z: number; x0: number; x1: number; y: number; gantryY: number }[];
  lifts: Lift[];
  conveyors: Conveyor[];
  agvs: Agv[];
  arms: Arm[];
  wrappers: Wrapper[];
  fences: Fence[];
  controlCases: ControlCase[];
  structure: {
    westHall: { x0: number; x1: number; z0: number; z1: number; ground: number; roof: number };
    eastHall: { x0: number; x1: number; z0: number; z1: number; ground: number; roof: number };
    slabs: { level: string; y: number; x0: number; x1: number; z0: number; z1: number }[];
    decks: Deck[];
    columnGrid: { x: number[]; z: number[] };
  };
  floorLabels: FloorLabel[];
  zones: { id: string; label: string; floor: string; x0: number; x1: number; z0: number; z1: number; tone: string }[];
  stats: Record<string, unknown>;
}

export interface DeviceAnchor {
  position: [number, number, number];
  radius: number;
  topY: number;
  floor: FloorId | 'ALL';
}
