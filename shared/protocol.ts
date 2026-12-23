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
  mode: 'simulator' | 'mqtt' | 'redis-streams' | 'http';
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
  craneRunning: number;
  craneTotal: number;
  agvActive: number;
  agvTotal: number;
  armWorking: number;
  armTotal: number;
  conveyorRunning: number;
  conveyorTotal: number;
  alarmFreeMinutes: number;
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

export interface ConveyorTelemetry {
  floor: FloorId;
  running: boolean;
  speed: number;
  /** 0..1 流速相位，用于驱动滚筒/货物动画 */
  phase: number;
}

export interface TelemetrySnapshot {
  cranes: CraneTelemetry[];
  agvs: AgvTelemetry[];
  arms: ArmTelemetry[];
  conveyors: ConveyorTelemetry[];
  conveyorPhase: number;
  ts: string;
  /** 本轮遥测是否为演示动画（非真实现场） */
  synthetic: boolean;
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
    mode: 'simulator' | 'http' | 'mqtt' | 'redis-streams';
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
