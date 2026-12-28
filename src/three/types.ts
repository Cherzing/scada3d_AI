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
  /** DWG 实测外廓（米）：沿 X / 沿 Z */
  w?: number;
  d?: number;
}

/** 立体库详图里的配套设备（西翼库前/库后区、2F/3F 端头占位块与配套） */
export type AuxKind =
  | 'station'
  | 'chain'
  | 'palletLine'
  | 'shaper'
  | 'transfer'
  | 'roller'
  | 'camera'
  | 'palletStack'
  | 'fixture'
  | 'guard'
  | 'charger'
  | 'placeholder'
  | 'forklift';

export interface AuxItem {
  id: string;
  floor: FloorId;
  kind: AuxKind;
  /** 外廓中心（场景米） */
  x: number;
  z: number;
  /** DWG bbox 世界轴向尺寸（米）：沿 X / 沿 Z */
  w: number;
  d: number;
  yaw?: number;
  /** 溯源：DWG 块名 / 图层 */
  block?: string;
  layer?: string;
}

/**
 * 纯静态提升机展示件：DWG 的 HT1 / HT2 两台三层贯通提升机。
 * 平面依据为 2F/3F 设备详图的 A$C0618425C 实例；1F 为对应井道的简化匿名块。
 * 不是设备台账、不是电控测点，无 telemetryStatus/state。
 */
export interface Lift {
  id: 'HT1' | 'HT2';
  floor: FloorId;
  x: number;
  z: number;
  y: number;
  top: number;
  yaw: number;
  /** DWG 平面外廓（m）：沿 X / 沿 Z */
  width: number;
  depth: number;
  /** 低模展示贯通高度（m）；按三层展示面拟合，不是 DWG 实测额定值 */
  modelHeight: number;
  /** 模型占地中心口径：x/z 为 DWG 块世界包围盒中心 */
  source: 'dwg_ht2_device_lift';
  dwgBlock: 'A$C0618425C';
  dwgSide: 'HT1' | 'HT2';
  dwgHandles: string[];
  floorInstances: Record<FloorId, string>;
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

/** 楼层平面（由 DWG 墙体/结构柱逐段实测）。场景坐标（米）。 */
export interface FloorPlan {
  elevation: number;
  /** [x0, z0, x1, z1] */
  bbox: [number, number, number, number];
  areaM2: number;
  /** 楼板轮廓矩形 [x0, z0, x1, z1] */
  rects: [number, number, number, number][];
  columns: { x: number; z: number; w: number; d: number }[];
  /** 墙线 [x1, z1, x2, z2] */
  walls: [number, number, number, number][];
}

export interface RouteLine {
  floor: FloorId;
  y: number;
  /** 扁平坐标数组 [x0, z0, x1, z1, ...] */
  pts: number[];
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
  /** 立体库详图配套设备（西翼库前/库后区 + 2F/3F 端头占位块/配套） */
  aux?: AuxItem[];
  fences: Fence[];
  controlCases: ControlCase[];
  structure: {
    /** 三层真实平面（DWG 实测） */
    floors: Record<string, FloorPlan>;
    /** 整厂 bbox { x0, x1, z0, z1 } */
    bbox: { x0: number; x1: number; z0: number; z1: number };
    westHall: { x0: number; x1: number; z0: number; z1: number; ground: number; roof: number };
    eastHall: { x0: number; x1: number; z0: number; z1: number; ground: number; roof: number };
    slabs: { level: string; y: number; x0: number; x1: number; z0: number; z1: number }[];
    decks: Deck[];
    columnGrid: { x: number[]; z: number[] };
    /** 立体库模式地面：DWG 1F 墙线栅格化轮廓（scene 米） */
    ground?: { y: number; source?: string; rects: [number, number, number, number][] };
    /** 立体库模式 2F/3F 设备承托平台（只铺设备所在区域，不铺整层楼板） */
    workDecks?: { floor: FloorId; y: number; rects: [number, number, number, number][] }[];
    /** 立库统一展示底面之外的设备局部底板（如 3F 后道车间 2 号缠膜机 F3-WRAP2） */
    pads?: { id: string; floor: FloorId; y: number; rect: [number, number, number, number]; deviceId?: string; source?: string }[];
    /** 立体库模式保留的 DWG 贯通防火墙（洞口已剔除） */
    fireWalls?: {
      id: string;
      axis: 'x' | 'z';
      x?: number;
      z?: number;
      segments: [number, number][];
      height: number;
      thickness: number;
      note?: string;
    }[];
  };
  routeLines?: RouteLine[];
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
