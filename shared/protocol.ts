/**
 * 恒安 · 纸品立体库数字孪生
 * 实时协议（前后端 / 边缘网关 / 浏览器共用）
 *
 * 设计原则：
 *  1. 告警是「事件」而不是「轮询快照」，每个事件都有稳定 eventId 与单调 seq；
 *  2. 断线重连携带 lastSeq，可从服务端短期环形缓冲续传；超出缓冲则回退到 snapshot；
 *  3. 遥测与告警分流：告警低频、强一致；遥测高频、可合并（仅影响运动动画，不参与告警判定）。
 */

export const PROTOCOL_VERSION = 1 as const;

export type FloorId = '1F' | '2F' | '3F';
export type DeviceType = 'stacker' | 'conveyor' | 'agv' | 'arm' | 'lift' | 'wrapper';
export type Severity = 'critical' | 'warning' | 'info';
export type AlarmStatus = 'active' | 'acknowledged' | 'cleared' | 'suppressed';
export type EventSource = 'simulator' | 's7' | 'lothar' | 'http' | 'mqtt' | 'replay';
export type AlarmAction = 'raised' | 'updated' | 'acknowledged' | 'cleared' | 'suppressed' | 'restored';

export interface AlarmRecord {
  /** 当前告警实例 id：同一设备同一 code 持续期间保持不变 */
  id: string;
  eventId: string;
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  floor: FloorId;
  zone: string;
  code: string;
  label: string;
  severity: Severity;
  status: AlarmStatus;
  raisedAt: string;
  updatedAt: string;
  clearedAt?: string;
  ackedAt?: string;
  ackedBy?: string;
  source: EventSource;
  sourceTs?: string;
  advice?: string;
  location?: string;
  /** 同一实例重复上报次数（用于抖动/抑制展示） */
  repeatCount: number;
  /** 服务端全局序号（最后一条相关事件） */
  seq: number;
}

export type AlarmOp =
  | { op: 'upsert'; record: AlarmRecord }
  | { op: 'remove'; id: string; seq: number };

export interface AlarmEventInput {
  eventId?: string;
  deviceId: string;
  code: string;
  /** raised = 进入异常；cleared = 恢复；heartbeat = 仅保活 */
  state: 'raised' | 'cleared';
  /** 设备侧发生时间（毫秒时间戳或 ISO 字符串）；缺失时使用服务端时间 */
  sourceTs?: string | number;
  source?: EventSource;
  /** 边缘侧单调序号（用于幂等与乱序判断） */
  edgeSeq?: number;
  label?: string;
  value?: string | number | boolean;
  quality?: 'good' | 'bad' | 'uncertain';
}

export interface AlarmMetrics {
  active: number;
  critical: number;
  warning: number;
  info: number;
  acknowledged: number;
  clearedToday: number;
  raisedToday: number;
  mttrSeconds: number;
}

export interface LinkMetrics {
  connected: boolean;
  mode: 'simulator' | 'mqtt' | 'redis-streams' | 'http' | 'visu';
  transportLabel: string;
  edgeLatencyMs: number;
  eventsPerMinute: number;
  lastEventAt: string | null;
  lastSeq: number;
  duplicatesDropped: number;
  outOfOrderHandled: number;
  replayedEvents: number;
  wsClients: number;
  uptimeSeconds: number;
  bufferDepth: number;
  bufferCapacity: number;
  /** 链路演示：人为暂停消费（仅演示模式） */
  paused: boolean;
}

export interface SiteMetrics {
  positionsTotal: number;
  palletsStored: number;
  occupancyPct: number;
  inboundToday: number;
  outboundToday: number;
  throughputPerHour: number;
  /** 已接入堆垛机遥测中处于运行态的数量；null 表示尚未接入遥测，并不等于 0 台运行。 */
  craneRunning: number | null;
  craneTotal: number;
  /** 已接入 AGV 遥测中处于运行态的数量；null 表示尚未接入 AGV 遥测，并不等于 0 台运行。 */
  agvActive: number | null;
  agvTotal: number;
  /** 已接入机械臂遥测中处于运行态的数量；null 表示尚无遥测，并不等于 0 台运行。 */
  armWorking: number | null;
  armTotal: number;
  conveyorRunning: number;
  conveyorTotal: number;
  alarmFreeMinutes: number;
  /* ---- 整块采集补充口径（真实模式；演示模式为 0/空）---- */
  /** 已接入的逐台输送机状态数（现场 36 台） */
  conveyorReported?: number;
  /** 已接入的逐台输送机在线数（commStatus === 0x7004） */
  conveyorOnline?: number;
  /** 已接入的逐台输送机异常数（isAbnormal） */
  conveyorAbnormal?: number;
  /** 逐线（CP32/CP33/CP34）整线告警汇总：任一 P/R 异常 → 整线 alarm */
  conveyorLines?: Array<{ id: string; floor: FloorId; alarm: boolean; total: number; online: number; abnormal: number; running: boolean }>;
  /** 已接入的逐台堆垛机状态数（现场 12 台） */
  stackerReported?: number;
  /** 堆垛机在线数（commStatus === 0x7004） */
  stackerOnline?: number;
  /** 堆垛机异常数（isException 或 deviceStatus === 3） */
  stackerAlarm?: number;
}

/* --------------------------- 货位占用快照（WCS） --------------------------- */

/**
 * 单排货位占用位图。
 *
 * 位序约定（与 src/three/buildRacks.ts 的 slots 生成顺序严格一致）：
 *   idx = level * bayCount + bay
 *   bay   = 0..bayCount-1，由西向东（DB xpos 1..98 → bay 0..97）
 *   level = 0..levels-1，由低到高（DB ypos 1..9 → level 0..8）
 * 位为 1 表示该货位有货，0 表示空。
 */
export interface RackOccupancy {
  /** 排 id，与 site-layout.json 的 racks[].id 一致，例如 "R-R01-1" */
  id: string;
  /** 巷道号 1..12（便于前端按巷道聚合，避免再解析 id） */
  aisle: number;
  /** 该排货位总数 = bayCount × levels */
  total: number;
  /** 已占用数（位图中 1 的个数） */
  occupied: number;
  /** 位图 base64；解码后长度 = ceil(total / 8) 字节 */
  bits: string;
}

/**
 * 货位占用快照（来自 WCS 后端 /visu/visual3d/getLocView）。
 *
 * 设计要点：22.7k 条托盘记录逐条下发约 300 KB，聚合成 48 排位图后约 7 KB（base64）。
 * 前端在首帧建场景时一次消费，不做运行时重建。
 */
export interface SiteInventory {
  /** 每排占用位图（48 条，按 aisle 升序、巷内按 outer-S→inner-S→inner-N→outer-N） */
  racks: RackOccupancy[];
  /** 货位总数（与三维布局一致：42,336） */
  positionsTotal: number;
  /** 已占用货位数（按库位去重后） */
  palletsStored: number;
  /** 占用率（0..100，1 位小数） */
  occupancyPct: number;
  /** 快照生成时间（ISO 8601） */
  updatedAt: string;
  /** true = 后端不可达或解析失败，本快照为兜底值，前端应回退到演示填充率 */
  stale: boolean;
  /** 兜底原因（仅 stale=true 时有值，便于排查） */
  staleReason?: string;
}

/* ------------------------- 库位详情 / 托盘（WCS） ------------------------- */

/** 库位上的物料明细（来自 WCS getLocViewDetailByLocId / getDetailByCoordinate）。 */
export interface LocationMaterial {
  materialId: string | null;
  materialCode: string | null;
  materialName: string | null;
  specifications: string | null;
  uom: string | null;
  qty: number;
  receiveTime: string | null;
}

/** 库位上的托盘（一个库位可能挂多个托盘）。 */
export interface LocationPallet {
  leId: string;
  palletCode: string;
  leType: string;
  storageTime: string | null;
  materials: LocationMaterial[];
}

/** 库位详情（字段与 WCS LocViewDetailVo 对齐，原值透传 + 可选字典翻译）。 */
export interface LocationDetail {
  locId: string;
  locCode: string;
  locType: string;
  /** 设备可用状态原值：AVAILABLE / LOCKED / FAULT… */
  locStatus: string | null;
  /** 出入库业务状态原值：IN_AND_OUT / IN_ONLY / OUT_ONLY… */
  locBusinessStatus: string | null;
  objectState: string | null;
  gang: number;
  rowNo: number;
  xPos: number;
  yPos: number;
  depth: number;
  occupied: boolean;
  pallets: LocationPallet[];
  /** 中文展示（来自 visu.yaml inventory.dictionary；未命中时回退原值） */
  locStatusLabel?: string;
  locBusinessStatusLabel?: string;
  /** 数据来源与查询时间（本系统附加，便于排障） */
  fetchedAt?: string;
}

/** 输送线上托盘（getPalletDetail）。 */
export interface ConveyorPallet {
  id: string;
  leType: string | null;
  leLocationCode: string | null;
  leLocation: string | null;
  leNextCode: string | null;
  leNext: string | null;
}

/** 托盘业务信息（getPalletInfoByPalletId，输送线上的托盘）。 */
export interface PalletInfo {
  id: string;
  palletCode: string | null;
  currentLocation: string | null;
  desLocation: string | null;
  orderNo: string | null;
  orderLine: string | null;
  businessType: string | null;
  currentRelatedTask: string | null;
  relatedTaskStatus: string | null;
}

/** 托盘所在库位信息（getPalletLocationInfoByPalletId）。 */
export interface PalletLocationInfo {
  id: string;
  palletCode: string | null;
  leNumber: string | null;
  stockStatus: string | null;
  desLocation: string | null;
  orderNo: string | null;
  orderLine: string | null;
  currentRelatedTask: string | null;
  relatedTaskStatus: string | null;
}

export interface CraneTelemetry {
  id: string;
  x: number;
  lift: number;
  fork: number;
  load: boolean;
  moving: boolean;
  velocity: number;
  state: 'running' | 'idle' | 'alarm';
  aisle: number;
  /* ---- S7 DB1000 原始任务字段（整块网关派生，可选：只有现场模式才有） ---- */
  /** 前/后工位载台有货（未合并的原始标志；load = loadFront || loadBack） */
  loadFront?: boolean;
  loadBack?: boolean;
  /** 当前步：1 工位1取 / 2 工位2取 / 3 工位1放 / 4 工位2放 / 5 工位12同取 / 6 工位12同放 */
  step?: number;
  /** 前/后工位当前动作（旧 srmFormat 1–12） */
  actionFront?: number;
  actionBack?: number;
  taskStart?: boolean;
  taskFinish?: boolean;
  /** 前/后工位容器码与取放货地址（原样透传，用于面板/任务定位） */
  containerCodeFront?: string;
  containerCodeBack?: string;
  startPosFront?: string;
  targetPosFront?: string;
  startPosBack?: string;
  targetPosBack?: string;
}

export interface AgvTelemetry {
  id: string;
  x: number;
  z: number;
  yaw: number;
  y: number;
  load: boolean;
  state: 'running' | 'idle' | 'charging' | 'alarm';
  battery: number;
  speed: number;
}

export interface ArmTelemetry {
  id: string;
  /** 0..1 关节相位；前端据此驱动骨骼动画 */
  phase: number;
  state: 'running' | 'idle' | 'alarm';
  cycles: number;
}

/**
 * 提升机遥测的最小接入契约。当前现场没有点位表，因此默认不产生任何模拟值。
 * carriageY 为载货台标高（场景 Y，米）；door 未接入时可省略。
 */
export interface LiftTelemetry {
  id: string;
  carriageY: number;
  state: 'running' | 'idle' | 'alarm';
  door?: 'open' | 'closed';
}

export interface ConveyorTelemetry {
  floor: FloorId;
  running: boolean;
  speed: number;
  /** 0..1 流速相位，用于驱动滚筒/货物动画 */
  phase: number;
  /** 真实模式：CP32/CP33/CP34（3F 三条入库线）；演示模式缺省 */
  id?: string;
  /** 整线告警：该线任一 P/R 设备 isAbnormal（真实模式；演示模式缺省） */
  alarm?: boolean;
  /** 该线设备总数（真实模式；演示模式缺省） */
  total?: number;
  /** 该线在线设备数 */
  online?: number;
  /** 该线异常设备数 */
  abnormal?: number;
  ts?: string;
}

/**
 * 堆垛机原始点位状态（S7 整块采集，DB1000 238 字节，每台独立 PLC）。
 * 字段名与 `shared/s7-block.ts` 的 STACKER_FIELDS 解码输出一致；数值语义见
 * STACKER_DEVICE_MODE_LABEL / STACKER_DEVICE_STATUS_LABEL 等字典。
 */
export interface StackerState {
  id: string;
  plcId?: string;
  ts?: string;
  /** commStatus === 0x7004 且最近一轮读取成功 */
  online?: boolean;
  plcName?: string;
  deviceName?: string;
  deviceMode?: number;
  deviceStatus?: number;
  xPos?: number;
  yPos?: number;
  zLongPosFront?: number;
  zShortPosFront?: number;
  zLongPosBack?: number;
  zShortPosBack?: number;
  commStatus?: number;
  containerCodeFront?: string;
  startPosFront?: string;
  targetPosFront?: string;
  containerCodeBack?: string;
  startPosBack?: string;
  targetPosBack?: string;
  taskStart?: boolean;
  taskFinish?: boolean;
  currStep?: number;
  currActionFront?: number;
  currActionBack?: number;
  isException?: boolean;
  /** DTL 解码：YYYY-MM-DD HH:mm:ss.SSS（PLC 本地时间） */
  exceptionTime?: string;
  exceptionCode?: number;
  exceptionDesc?: string;
  forkLongStatusFront?: number;
  forkShortStatusFront?: number;
  forkLongStatusBack?: number;
  forkShortStatusBack?: number;
  platformHasGoodsFront?: boolean;
  platformHasGoodsBack?: boolean;
}

/**
 * 输送机原始点位状态（S7 整块采集，DB7000 每台 64 字节）。
 * 注意：deviceMode / deviceStatus / motorDriver / abnormalDesc 的数值语义尚未获得现场字典，
 * 前端只展示原始数值；running 当前不推导（见 shared/s7-block.ts deriveConveyorRunning）。
 */
export interface ConveyorState {
  id: string;
  plcId?: string;
  ts?: string;
  online?: boolean;
  /** 所属线：CP32/CP33/CP34（3F） */
  line?: string;
  floor?: FloorId;
  plcName?: string;
  deviceName?: string;
  deviceMode?: number;
  deviceStatus?: number;
  motorDriver?: number;
  commStatus?: number;
  /** 是否有托盘（TIA 注释） */
  location?: boolean;
  containerNo?: string;
  isAbnormal?: boolean;
  abnormalTime?: string;
  abnormalCode?: number;
  abnormalDesc?: number;
}

export interface TelemetrySnapshot {
  cranes: CraneTelemetry[];
  agvs: AgvTelemetry[];
  arms: ArmTelemetry[];
  lifts?: LiftTelemetry[];
  conveyors: ConveyorTelemetry[];
  conveyorPhase: number;
  ts: string;
  /** 本轮遥测是否为演示动画（非真实现场） */
  synthetic: boolean;
  /** S7 整块采集的逐台堆垛机原始状态（真实模式；演示模式缺省） */
  stackerStates?: StackerState[];
  /** S7 整块采集的逐台输送机原始状态（真实模式；演示模式缺省） */
  conveyorStates?: ConveyorState[];
}

export interface AlarmEventMessage {
  type: 'alarm';
  seq: number;
  ts: string;
  op: 'raised' | 'updated' | 'acknowledged' | 'cleared' | 'suppressed' | 'restored';
  record: AlarmRecord;
}

export type ServerMessage =
  | {
      type: 'hello';
      protocolVersion: number;
      serverTime: string;
      epoch: string;
      seq: number;
      mode: LinkMetrics['mode'];
    }
  | {
      type: 'snapshot';
      seq: number;
      serverTime: string;
      alarms: AlarmRecord[];
      activeIds: string[];
      metrics: { alarms: AlarmMetrics; site: SiteMetrics; link: LinkMetrics };
      telemetry: TelemetrySnapshot;
      /** 当前配置版本摘要，用于提示配置热更新 */
      configVersion: string;
      /** 当前货位占用快照（WCS 库位接入启用时才有值；null 表示未启用/未加载） */
      inventory?: SiteInventory | null;
    }
  | AlarmEventMessage
  | {
      type: 'telemetry';
      seq: number;
      ts: string;
      delta: TelemetrySnapshot;
    }
  | {
      type: 'metrics';
      seq: number;
      ts: string;
      alarms: AlarmMetrics;
      site: SiteMetrics;
      link: LinkMetrics;
    }
  | {
      /** 货位占用快照刷新（WCS getLocView 聚合结果；低频、可丢，下次刷新会重发） */
      type: 'inventory';
      seq: number;
      ts: string;
      inventory: SiteInventory;
    }
  | {
      type: 'config.reloaded';
      seq: number;
      ts: string;
      configVersion: string;
      devices: number;
    }
  | {
      type: 'demo.event';
      seq: number;
      ts: string;
      kind: 'link.paused' | 'link.resumed' | 'burst' | 'reset';
      detail?: string;
    }
  | { type: 'resync.required'; seq: number; reason: string }
  | { type: 'pong'; ts: string; echo?: number };

export type ClientMessage =
  | { type: 'hello'; lastSeq?: number; client?: string }
  | { type: 'resync' }
  | { type: 'ping'; ts: number };

export interface CommandRequest {
  action: 'ack' | 'clear' | 'reset' | 'silence' | 'test-alarm';
  alarmId?: string;
  deviceId?: string;
  code?: string;
  operator?: string;
  note?: string;
}

/* ----------------------------- 配置模型 ----------------------------- */

export interface AlarmProfileItem {
  code: string;
  label: string;
  severity: Severity;
  advice?: string;
  /** 可选的 S7 原始码（未填时按 code 匹配） */
  s7Value?: number | string;
}

export interface DeviceConfig {
  id: string;
  name: string;
  type: DeviceType;
  floor: FloorId;
  zone: string;
  sceneNode?: string;
  /** 场景中的定位点（配置值优先于 layout） */
  focus?: [number, number, number];
  profile?: string;
  plc?: string;
  enabled?: boolean;
  model?: string;
  /** 展示顺序权重（越小越靠前） */
  priority?: number;
  description?: string;
}

export interface SiteConfig {
  site: {
    id: string;
    brand: string;
    name: string;
    shortName: string;
    subtitle: string;
    phase: string;
    timezone: string;
    demo: boolean;
    contact: string;
  };
  floors: {
    id: FloorId;
    label: string;
    name: string;
    elevation: number;
    description: string;
    accent: string;
  }[];
  cameras: {
    id: string;
    label: string;
    description: string;
    position: [number, number, number];
    target: [number, number, number];
    fov?: number;
    floor?: FloorId | 'all';
  }[];
  zones: { id: string; label: string; color?: string }[];
}

export interface PipelineConfig {
  server: { port: number; host: string; publicUrl?: string };
  storage: { dir: string; sqliteFile: string; retentionDays: number };
  alarm: {
    /** 防止抖动：同设备同码 cleared 需持续多久才确认（毫秒） */
    clearDebounceMs: number;
    /** 同一实例重复 raised 合并窗口（毫秒） */
    repeatMergeMs: number;
    /** 告警自动恢复（演示模式）最短/最长秒数 */
    autoClearMinSeconds: number;
    autoClearMaxSeconds: number;
    /** 是否允许演示脚本自动生成告警 */
    autoSimulate: boolean;
    /** 模拟故障注入频率（每秒每设备概率） */
    injectRatePerDevice: number;
    /** 是否允许清除/确认指令 */
    allowAck: boolean;
  };
  push: {
    wsPath: string;
    heartbeatMs: number;
    replayBufferSize: number;
    telemetryHz: number;
    metricsHz: number;
  };
  source: {
    mode: 'simulator' | 'http' | 'mqtt' | 'redis-streams' | 'visu';
    edgeToken: string;
    mqtt?: {
      url: string;
      topic: string;
      username?: string;
      password?: string;
      clientId?: string;
      qos?: 0 | 1 | 2;
    };
    redis?: {
      url: string;
      stream: string;
      group: string;
      consumer: string;
      blockMs: number;
      batch: number;
    };
  };
}

export interface DevicesFile {
  version: number;
  alarmProfiles: Record<string, AlarmProfileItem[]>;
  devices: DeviceConfig[];
}

export interface PlcConfig {
  id: string;
  host: string;
  rack: number;
  slot: number;
  protocol: 's7';
  pollMs: number;
  timeoutMs?: number;
  devices: {
    id: string;
    tags: {
      alarmFlag?: string;
      alarmCode?: string;
      heartbeat?: string;
      running?: string;
      alarmText?: string;
      posX?: string;
      liftY?: string;
      forkZ?: string;
      load?: string;
    };
  }[];
}

export interface PlcsFile {
  version: number;
  plcs: PlcConfig[];
}

/* ----------------------------- 默认值 / 辅助 ----------------------------- */

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

export const TYPE_LABEL: Record<DeviceType, string> = {
  stacker: '堆垛机',
  conveyor: '输送机',
  agv: 'AGV',
  arm: '机械臂',
  lift: '提升机',
  wrapper: '缠膜机',
};

export const FLOOR_LABEL: Record<FloorId, string> = {
  '1F': '一层',
  '2F': '二层',
  '3F': '三层',
};

export const STATUS_LABEL: Record<AlarmStatus, string> = {
  active: '未处理',
  acknowledged: '已确认',
  cleared: '已恢复',
  suppressed: '已抑制',
};

export const OP_LABEL: Record<AlarmEventMessage['op'], string> = {
  raised: '触发',
  updated: '持续',
  acknowledged: '已确认',
  cleared: '恢复',
  suppressed: '抑制',
  restored: '重新触发',
};
