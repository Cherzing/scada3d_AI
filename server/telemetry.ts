/**
 * 遥测与站点指标。
 *
 * 遥测（TelemetrySnapshot）：
 *  - source.mode === 'simulator'：由设备清单生成确定性的演示运动（synthetic=true）。
 *      · 堆垛机：x ∈ [8.2, 121.6] m 往返、lift ∈ [1.0, 20.6] m、fork ∈ [-0.9, 0.9] m、load 布尔、alarm 时 state=alarm；
 *      · AGV：按楼层安全走廊给每条 AGV 固定 z 车道，并在各自锚点附近做小幅 x 往返
 *        （1F x -20..-2 / z -70..-8；2F x -22..-10 / z -75..60；3F x 126..202 / z 44..58），y = 楼面标高 0/6/12（不含模型贴地偏移）；
 *      · 机械臂：phase ∈ [0,1) 循环；cycles 为“今日循环数”，自站点时区 00:00 起从 0 递增；
 *      · 输送机：按楼层汇总为一条（1F/2F/3F），有该楼层输送机告警时 running=false、speed=0。
 *  - 其他模式：不伪造运动；返回 POST /api/ingest/telemetry 覆盖的真实遥测（synthetic=false），
 *    未收到时为空的数组。前端可据此区分“演示动画”与“现场位置”。
 *
 * 站点指标里的库存/出入库/吞吐为演示估算（未接 WMS），告警相关计数来自事实库。
 */
import { z } from 'zod';
import type {
  AgvTelemetry,
  ArmTelemetry,
  ConveyorTelemetry,
  CraneTelemetry,
  FloorId,
  SiteInventory,
  SiteMetrics,
  TelemetrySnapshot,
} from '../shared/protocol.js';
import type { AlarmCatalog } from './catalog.js';
import { clamp, round, secondsSinceStartOfDay } from './time-utils.js';

/** 立体库货位总数（DWG A$C13AE4415：12 巷道 × 4 排 = 48 排，48 排 × 98 托盘位 × 9 层（单排单深、背靠背两排成组）= 42336）。 */
export const TOTAL_POSITIONS = 42_336;

/** 现场布局设备总数（devices.yaml 只列出已接入演示的子集；总量与整厂设备台账一致）。 */
export const LAYOUT_DEVICE_TOTALS = {
  crane: 12,
  arm: 8,
  agv: 146,
  conveyor: 740,
} as const;

/** 演示模式下各楼层 AGV 的小幅往返参数（锚点 + 摆幅，均落在安全走廊范围内）。 */
export const AGV_FLOOR_MOTION: Record<FloorId, { centerX: number; spacingX: number; amplitudeX: number }> = {
  '1F': { centerX: -11, spacingX: 1.6, amplitudeX: 2.6 },
  '2F': { centerX: -16, spacingX: 1.2, amplitudeX: 1.5 },
  '3F': { centerX: 164, spacingX: 7.5, amplitudeX: 2.4 },
};

/** 各楼层 AGV 安全活动范围（米，three.js 世界坐标；与前端视觉校正解耦）。 */
export const AGV_FLOOR_RANGES: Record<FloorId, { x: [number, number]; z: [number, number] }> = {
  '1F': { x: [-20, -2], z: [-70, -8] },
  '2F': { x: [-22, -10], z: [-75, 60] },
  '3F': { x: [126, 202], z: [44, 58] },
};

const TWO_PI = Math.PI * 2;

/* ----------------------------- 遥测输入校验 ------------------------------- */

const craneSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    lift: z.number(),
    fork: z.number(),
    load: z.boolean(),
    moving: z.boolean(),
    velocity: z.number(),
    state: z.enum(['running', 'idle', 'alarm']),
    aisle: z.number(),
  })
  .passthrough();

const agvSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    z: z.number(),
    yaw: z.number(),
    y: z.number(),
    load: z.boolean(),
    state: z.enum(['running', 'idle', 'charging', 'alarm']),
    battery: z.number(),
    speed: z.number(),
  })
  .passthrough();

const armSchema = z
  .object({
    id: z.string().min(1),
    phase: z.number(),
    state: z.enum(['running', 'idle', 'alarm']),
    cycles: z.number(),
  })
  .passthrough();

const conveyorSchema = z
  .object({
    floor: z.enum(['1F', '2F', '3F']),
    running: z.boolean(),
    speed: z.number(),
    phase: z.number(),
  })
  .passthrough();

export const telemetryOverlaySchema = z
  .object({
    cranes: z.array(craneSchema).optional(),
    agvs: z.array(agvSchema).optional(),
    arms: z.array(armSchema).optional(),
    conveyors: z.array(conveyorSchema).optional(),
    conveyorPhase: z.number().optional(),
    ts: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

export type TelemetryOverlayInput = z.output<typeof telemetryOverlaySchema>;

/** 从请求体中抽取遥测（支持直接传、{telemetry:{...}}）。 */
export function extractTelemetryInput(body: unknown): unknown {
  if (body !== null && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (record.telemetry !== undefined && record.telemetry !== null && typeof record.telemetry === 'object') {
      return record.telemetry;
    }
  }
  return body;
}

/** 解析 sourceTs/ts（可缺省）。 */
function parseTsInput(value: string | number | undefined, nowMs: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return new Date(value < 1e11 ? value * 1000 : value).toISOString();
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/* --------------------------------- 生成器 --------------------------------- */

function floorElevation(catalog: AlarmCatalog, floor: FloorId): number {
  return catalog.site.floors.find((f) => f.id === floor)?.elevation ?? 0;
}

function generateCranes(catalog: AlarmCatalog, nowMs: number, active: Set<string>): CraneTelemetry[] {
  const devices = catalog.enabledDevices.filter((d) => d.type === 'stacker');
  const u = nowMs / 1000;
  return devices.map((device, i) => {
    const period = 42 + (i % 3) * 6;
    const phase = i * 0.48;
    const w = TWO_PI / period;
    const angle = u * w + phase;
    const x = 64.8 + 56.8 * Math.sin(angle);
    const lift = 10.8 + 9.8 * Math.sin((u * TWO_PI) / 29 + phase * 1.6);
    const fork = 0.9 * Math.sin((u * TWO_PI) / 15 + phase * 2.1);
    const cos = Math.cos(angle);
    const velocity = 56.8 * w * Math.abs(cos);
    // 行程两端保留约 30% 的停靠/取放货时间（|cos| ≤ 0.45 视为 idle），craneRunning 稳定在 8~11。
    const moving = Math.abs(cos) > 0.45;
    const digits = /(\d+)/.exec(device.id);
    const aisle = digits ? Number(digits[1]) : i + 1;
    const isAlarm = active.has(device.id);
    return {
      id: device.id,
      x: round(clamp(x, 8.2, 121.6), 3),
      lift: round(clamp(lift, 1.0, 20.6), 3),
      fork: round(clamp(fork, -0.9, 0.9), 3),
      load: Math.sin((u * TWO_PI) / 70 + phase) > -0.15,
      moving: isAlarm ? false : moving,
      velocity: isAlarm ? 0 : round(velocity, 2),
      state: isAlarm ? 'alarm' : moving ? 'running' : 'idle',
      aisle,
    };
  });
}

function generateAgvs(
  catalog: AlarmCatalog,
  nowMs: number,
  active: Set<string>,
  anchors?: Map<string, { x: number; z: number; yaw: number }>,
): AgvTelemetry[] {
  const devices = catalog.enabledDevices.filter((d) => d.type === 'agv');
  const u = nowMs / 1000;
  const groups = new Map<FloorId, typeof devices>();
  for (const device of devices) {
    const list = groups.get(device.floor) ?? [];
    list.push(device);
    groups.set(device.floor, list);
  }
  const result: AgvTelemetry[] = [];
  for (const [floor, list] of groups) {
    const range = AGV_FLOOR_RANGES[floor] ?? AGV_FLOOR_RANGES['1F'];
    const motion = AGV_FLOOR_MOTION[floor] ?? AGV_FLOOR_MOTION['1F'];
    // y 直接使用楼面标高 0 / 6 / 12（与三维楼层放置一致；模型贴地偏移由前端处理）。
    const baseY = floorElevation(catalog, floor);
    const zSpan = range.z[1] - range.z[0];
    const n = Math.max(1, list.length);
    list.forEach((device, j) => {
      const period = 26 + (j % 4) * 5 + (floor === '2F' ? 3 : floor === '3F' ? 5 : 0);
      const phase = j * 0.9 + (floor === '1F' ? 0 : floor === '2F' ? 0.37 : 0.74);
      const w = TWO_PI / period;
      const angle = u * w + phase;
      // 每条 AGV 在自身锚点附近小幅往返（不跨整层），锚点沿楼层安全走廊均匀铺开；
      // 2F/3F 摆幅更小，避免与输送线、机械臂叠加层冲突；z 为固定车道（互不交叉）。
      const anchorX = motion.centerX + (j - (n - 1) / 2) * motion.spacingX;
      const x = anchorX + motion.amplitudeX * Math.sin(angle);
      const laneZ = range.z[0] + (zSpan * (j + 0.5)) / n;
      const battery = 100 - ((u * 0.55 + j * 13 + (floor === '2F' ? 7 : floor === '3F' ? 17 : 0)) % 68);
      const isAlarm = active.has(device.id);
      const anchor = anchors?.get(device.id);
      if (anchor) {
        // 立体库场景车位：停在各自停车位附近小幅摆动（不跨区行驶），与 layout.agvs 对齐
        const x = anchor.x + 0.16 * Math.sin(angle * 0.5);
        const z = anchor.z + 0.06 * Math.sin(angle * 0.5 + 1.1);
        const state: AgvTelemetry['state'] = isAlarm ? 'alarm' : battery < 48 ? 'charging' : 'idle';
        result.push({
          id: device.id,
          x: round(x, 3),
          z: round(z, 3),
          yaw: anchor.yaw,
          y: round(baseY, 3),
          load: false,
          state,
          battery: round(battery, 1),
          speed: 0,
        });
        return;
      }
      const speed = Math.abs(motion.amplitudeX * w * Math.cos(angle));
      const moving = speed > 0.04;
      let state: AgvTelemetry['state'];
      if (isAlarm) state = 'alarm';
      else if (moving) state = 'running';
      else if (battery < 48) state = 'charging';
      else state = 'idle';
      result.push({
        id: device.id,
        x: round(clamp(x, range.x[0], range.x[1]), 3),
        z: round(laneZ, 3),
        yaw: Math.cos(angle) >= 0 ? 0 : Math.PI,
        y: round(baseY, 3),
        load: (j + Math.floor((u + j * 4) / period)) % 2 === 0,
        state,
        battery: round(battery, 1),
        speed: isAlarm || !moving ? 0 : round(speed, 2),
      });
    });
  }
  return result;
}

function generateArms(catalog: AlarmCatalog, nowMs: number, active: Set<string>): ArmTelemetry[] {
  const devices = catalog.enabledDevices.filter((d) => d.type === 'arm');
  const u = nowMs / 1000;
  // cycles 表示“今日循环数”：从站点时区 00:00 起从 0 递增（不再用 Unix 纪元秒，避免出现 2.5 亿的离谱数字）。
  const daySeconds = secondsSinceStartOfDay(catalog.site.site.timezone || 'Asia/Shanghai', nowMs);
  return devices.map((device, i) => {
    const period = 7 + (i % 3);
    const cyclePos = daySeconds / period + i * 0.19;
    const phase = ((cyclePos % 1) + 1) % 1;
    const cycles = Math.max(0, Math.floor(cyclePos));
    const local = (u + i * 1.7) % 18;
    const isAlarm = active.has(device.id);
    return {
      id: device.id,
      phase: round(phase, 4),
      state: isAlarm ? 'alarm' : local < 15 ? 'running' : 'idle',
      cycles: Math.max(0, cycles),
    };
  });
}

function generateConveyors(catalog: AlarmCatalog, nowMs: number, active: Set<string>): ConveyorTelemetry[] {
  const u = nowMs / 1000;
  const devices = catalog.enabledDevices.filter((d) => d.type === 'conveyor');
  const floors = new Set<FloorId>();
  for (const device of devices) floors.add(device.floor);
  const result: ConveyorTelemetry[] = [];
  let fi = 0;
  for (const floor of catalog.site.floors.map((f) => f.id)) {
    if (!floors.has(floor)) continue;
    const floorDevices = devices.filter((d) => d.floor === floor);
    const running = !floorDevices.some((d) => active.has(d.id));
    const speed = running ? round(0.85 + 0.25 * Math.sin(u / 11 + fi * 1.3), 2) : 0;
    result.push({
      floor,
      running,
      speed,
      phase: round(((u / 9 + fi * 0.3) % 1 + 1) % 1, 4),
    });
    fi += 1;
  }
  return result;
}

/* --------------------------------- 服务 ----------------------------------- */

export interface TelemetryServiceOptions {
  catalog: AlarmCatalog;
  mode: 'simulator' | 'http' | 'mqtt' | 'redis-streams' | 'visu';
  startedAtMs?: number;
  /** 演示模式（无真实库存）在库托盘数：由 site-layout.json 的货架按 shared/demo-occupancy 计算，与三维画面一致。 */
  demoPallets?: number;
  /** 场景 AGV 车位（layout.agvs）：演示模式下让 AGV 停在各自车位附近小幅摆动。 */
  agvAnchors?: Map<string, { x: number; z: number; yaw: number }>;
}

export class TelemetryService {
  private catalog: AlarmCatalog;
  private mode: TelemetryServiceOptions['mode'];
  private overlay: { snapshot: TelemetrySnapshot; receivedAtMs: number } | null = null;
  private demoPallets: number | undefined;
  private agvAnchors: Map<string, { x: number; z: number; yaw: number }> | undefined;
  readonly startedAtMs: number;

  constructor(options: TelemetryServiceOptions) {
    this.catalog = options.catalog;
    this.mode = options.mode;
    this.startedAtMs = options.startedAtMs ?? Date.now();
    this.demoPallets = options.demoPallets;
    this.agvAnchors = options.agvAnchors;
  }

  updateConfig(patch: { catalog?: AlarmCatalog; mode?: TelemetryServiceOptions['mode'] }): void {
    if (patch.catalog) this.catalog = patch.catalog;
    if (patch.mode) this.mode = patch.mode;
  }

  getMode(): TelemetryServiceOptions['mode'] {
    return this.mode;
  }

  getOverlay(): TelemetrySnapshot | null {
    return this.overlay?.snapshot ?? null;
  }

  /**
   * 写入真实遥测覆盖（x-edge-token 保护）。仅非 simulator 模式生效；
   * 可只传部分数组：未传的数组沿用上一次覆盖值，首次则视为空。
   */
  setOverlay(input: TelemetryOverlayInput, nowMs: number = Date.now()): { applied: boolean; snapshot: TelemetrySnapshot } {
    const prev = this.overlay?.snapshot;
    const empty = (): TelemetrySnapshot => ({
      cranes: [],
      agvs: [],
      arms: [],
      conveyors: [],
      conveyorPhase: 0,
      ts: new Date(nowMs).toISOString(),
      synthetic: false,
    });
    const base = prev ?? empty();
    const ts = parseTsInput(input.ts, nowMs) ?? new Date(nowMs).toISOString();
    const snapshot: TelemetrySnapshot = {
      cranes: input.cranes ?? base.cranes,
      agvs: input.agvs ?? base.agvs,
      arms: input.arms ?? base.arms,
      conveyors: input.conveyors ?? base.conveyors,
      conveyorPhase: input.conveyorPhase ?? base.conveyorPhase,
      ts,
      synthetic: false,
    };
    this.overlay = { snapshot, receivedAtMs: nowMs };
    const applied = this.mode !== 'simulator';
    return { applied, snapshot };
  }

  clearOverlay(): void {
    this.overlay = null;
  }

  /** 当前应推送/展示的遥测快照（全量，telemetry 消息的 delta 字段承载它）。 */
  getSnapshot(nowMs: number = Date.now(), activeDeviceIds: ReadonlySet<string> = new Set()): TelemetrySnapshot {
    if (this.mode === 'simulator') {
      return this.generateSimulated(nowMs, activeDeviceIds);
    }
    if (this.overlay) {
      return { ...this.overlay.snapshot, synthetic: false };
    }
    return {
      cranes: [],
      agvs: [],
      arms: [],
      conveyors: [],
      conveyorPhase: 0,
      ts: new Date(nowMs).toISOString(),
      synthetic: false,
    };
  }

  private generateSimulated(nowMs: number, active: ReadonlySet<string>): TelemetrySnapshot {
    return {
      cranes: generateCranes(this.catalog, nowMs, active as Set<string>),
      agvs: generateAgvs(this.catalog, nowMs, active as Set<string>, this.agvAnchors),
      arms: generateArms(this.catalog, nowMs, active as Set<string>),
      conveyors: generateConveyors(this.catalog, nowMs, active as Set<string>),
      conveyorPhase: round(((nowMs / 1000 / 12) % 1 + 1) % 1, 4),
      ts: new Date(nowMs).toISOString(),
      synthetic: true,
    };
  }

  /**
   * 由遥测 + 事实库聚合出的站点指标。
   *  - 总量与三维布局一致：货位 42336、堆垛机 12、机械臂 8、AGV 146、输送机 740（devices.yaml 只列已接入子集）；
   *  - 演示模式：running/active 由遥测状态驱动并约束在合理区间（crane 8~11、arm 6~8、AGV 12~24、输送机 580~660 轻微波动）；
   *  - 真实模式：running 数直接来自 ingest 的真实遥测（未接入时为 0）；
   *  - 库存：inventory 非空且非 stale 时用 WCS 真实值；否则回退到演示估算。
   *  - 出入库/吞吐为演示估算（未接 WMS），告警相关计数来自事实库。
   */
  getSiteMetrics(args: {
    nowMs: number;
    snapshot: TelemetrySnapshot;
    activeCount: number;
    lastClearedMs: number | null;
    startedAtMs: number;
    timezone: string;
    /** 货位占用快照（config/visu.yaml enabled 时由 VisuSource 提供）。 */
    inventory?: SiteInventory | null;
  }): SiteMetrics {
    const { nowMs, snapshot, activeCount, lastClearedMs, startedAtMs, timezone, inventory } = args;
    const isSimulator = this.mode === 'simulator';
    const devices = this.catalog.enabledDevices;
    const craneTotal = LAYOUT_DEVICE_TOTALS.crane;
    const agvTotal = LAYOUT_DEVICE_TOTALS.agv;
    const armTotal = LAYOUT_DEVICE_TOTALS.arm;
    const conveyorDevices = devices.filter((d) => d.type === 'conveyor');
    const conveyorTotal = LAYOUT_DEVICE_TOTALS.conveyor;
    // 真实模式：按已接入的楼层遥测统计 running（最多等于 devices.yaml 中的输送机数）。
    const realConveyorRunning = snapshot.conveyors.reduce((sum, conv) => {
      if (!conv.running) return sum;
      return sum + conveyorDevices.filter((d) => d.floor === conv.floor).length;
    }, 0);
    const runningCranes = snapshot.cranes.filter((c) => c.state === 'running').length;
    const runningAgvs = snapshot.agvs.filter((a) => a.state === 'running').length;
    const runningArms = snapshot.arms.filter((a) => a.state === 'running').length;
    const secondsToday = secondsSinceStartOfDay(timezone, nowMs);
    const u = nowMs / 1000;
    // 库存：优先用 WCS 真实货位快照；缺失或 stale 时回退到演示占用（与三维画面同源）。
    // occupancyPct 始终按 stored/total 动态计算。
    const hasRealInventory = !!inventory && !inventory.stale && inventory.positionsTotal > 0;
    // 无真实库存：优先用与前端画面同源的演示占用数（site-layout 货架 + shared/demo-occupancy），
    // 保证 KPI「在库托盘」与三维场景里的托盘实例数完全一致；未提供时退回旧的演示估算。
    const palletsStored = hasRealInventory
      ? clamp(Math.round(inventory!.palletsStored), 0, TOTAL_POSITIONS)
      : this.demoPallets != null
        ? clamp(Math.round(this.demoPallets), 0, TOTAL_POSITIONS)
        : clamp(
            Math.round(13_784 + 70 * Math.sin((u * TWO_PI) / 7200) + 22 * Math.sin(u / 173) + 8 * Math.sin(u / 29)),
            0,
            TOTAL_POSITIONS,
          );
    // 出入库/吞吐：围绕 1248 / 1106 / 86 小幅波动（结合已过今日秒数做很缓的日内漂移）。
    const dayDrift = Math.min(1, secondsToday / 86_400);
    const inboundToday = Math.max(0, Math.round(1248 + 24 * dayDrift + 22 * Math.sin(u / 540) + 9 * Math.sin(u / 97)));
    const outboundToday = Math.max(0, Math.round(1106 + 20 * dayDrift + 20 * Math.sin(u / 620 + 0.8) + 8 * Math.sin(u / 113 + 0.3)));
    const throughputPerHour = Math.max(0, Math.round(86 + 6 * Math.sin(u / 240) + 2 * Math.sin(u / 53)));
    let alarmFreeMinutes = 0;
    if (activeCount === 0) {
      const ref = lastClearedMs ?? startedAtMs;
      alarmFreeMinutes = Math.max(0, Math.floor((nowMs - ref) / 60_000));
    }
    // 演示模式：running/active 由当前遥测驱动并约束在“现场合理区间”；
    // 真实模式：直接使用真实遥测计数（只统计已接入设备）。
    // 注：total 为整厂台账（146 AGV / 740 输送段 / 8 码垛设备），三维场景为立体库模式只建其中一部分；
    // 指标口径保持与台账一致，场景内实际数量见 site-layout.json 的 stats。
    const craneRunning = isSimulator ? clamp(runningCranes, 8, 11) : runningCranes;
    const armWorking = isSimulator ? clamp(runningArms, 6, 8) : runningArms;
    const agvActive = isSimulator ? clamp(runningAgvs, 12, 24) : runningAgvs;
    // 输送机总量 740 条：演示模式用 620±约 30 的轻微波动（580~660），并受 0/1 楼层停止状态影响。
    const conveyorWave = Math.round(620 + 22 * Math.sin(u / 37) + 10 * Math.sin(u / 11));
    const conveyorRunning = isSimulator
      ? clamp(conveyorWave - (snapshot.conveyors.some((c) => !c.running) ? 18 : 0), 580, 660)
      : realConveyorRunning;
    return {
      positionsTotal: TOTAL_POSITIONS,
      palletsStored,
      occupancyPct: round((palletsStored / TOTAL_POSITIONS) * 100, 1),      inboundToday,
      outboundToday,
      throughputPerHour,
      craneRunning,
      craneTotal,
      agvActive,
      agvTotal,
      armWorking,
      armTotal,
      conveyorRunning,
      conveyorTotal,
      alarmFreeMinutes,
    };
  }
}
