/**
 * 遥测与站点指标。
 *
 * 遥测（TelemetrySnapshot）：
 *  - source.mode === 'simulator'：由设备清单生成确定性的演示数据（synthetic=true）。
 *      · 堆垛机：不生成演示运动/位置/状态（电控数据未经网关接入时不伪造）；cranes 恒为空数组，
 *        3D 模型保持静态，只有现场遥测（整块网关 / POST /api/ingest/telemetry）才会驱动其行走/起升/货叉；
 *      · AGV：按楼层给每条 AGV 固定静止车位（不摆动、不伪造电量/运行状态），y = 楼面标高 0/6/12（不含模型贴地偏移）；
 *      · 机械臂：电控点表未提供 → 不生成（arms 恒为空数组）；
 *      · 输送机：按楼层汇总为一条（1F/2F/3F），有该楼层输送机告警时 running=false、speed=0。
 *  - 其他模式：不伪造运动；返回 POST /api/ingest/telemetry 覆盖的真实遥测（synthetic=false），
 *    未收到时为空的数组。前端可据此区分“演示数据”与“现场位置”。
 *
 * 站点指标里的库存/出入库/吞吐为演示估算（未接 WMS），告警相关计数来自事实库。
 */
import { z } from 'zod';
import type {
  AgvTelemetry,
  ArmTelemetry,
  ConveyorState,
  ConveyorTelemetry,
  FloorId,
  SiteInventory,
  SiteMetrics,
  StackerState,
  TelemetrySnapshot,
} from '../shared/protocol.js';
import type { AlarmCatalog } from './catalog.js';
import { clamp, round, secondsSinceStartOfDay } from './time-utils.js';
import { conveyorLineOf } from '../shared/s7-map.js';

/** 立体库货位总数（DWG A$C13AE4415：12 巷道 × 4 排 = 48 排，48 排 × 98 托盘位 × 9 层（单排单深、背靠背两排成组）= 42336）。 */
export const TOTAL_POSITIONS = 42_336;

/** 现场布局设备总数（devices.yaml 只列出已接入演示的子集；总量与整厂设备台账一致）。 */
export const LAYOUT_DEVICE_TOTALS = {
  crane: 12,
  arm: 7,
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
    loadFront: z.boolean().optional(),
    loadBack: z.boolean().optional(),
    step: z.number().optional(),
    actionFront: z.number().optional(),
    actionBack: z.number().optional(),
    taskStart: z.boolean().optional(),
    taskFinish: z.boolean().optional(),
    containerCodeFront: z.string().optional(),
    containerCodeBack: z.string().optional(),
    startPosFront: z.string().optional(),
    targetPosFront: z.string().optional(),
    startPosBack: z.string().optional(),
    targetPosBack: z.string().optional(),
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

const liftSchema = z
  .object({
    id: z.string().min(1),
    carriageY: z.number(),
    state: z.enum(['running', 'idle', 'alarm']),
    door: z.enum(['open', 'closed']).optional(),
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

/**
 * 堆垛机原始状态（S7 整块采集，DB1000）。字段与 shared/s7-block.ts 的解码输出一致；
 * 除 id 外都可缺省（逐台状态由网关整块解码后给出），未知字段透传。
 */
const stackerStateSchema = z
  .object({
    id: z.string().min(1),
    plcId: z.string().optional(),
    ts: z.string().optional(),
    online: z.boolean().optional(),
    plcName: z.string().optional(),
    deviceName: z.string().optional(),
    deviceMode: z.number().optional(),
    deviceStatus: z.number().optional(),
    xPos: z.number().optional(),
    yPos: z.number().optional(),
    zLongPosFront: z.number().optional(),
    zShortPosFront: z.number().optional(),
    zLongPosBack: z.number().optional(),
    zShortPosBack: z.number().optional(),
    commStatus: z.number().optional(),
    containerCodeFront: z.string().optional(),
    startPosFront: z.string().optional(),
    targetPosFront: z.string().optional(),
    containerCodeBack: z.string().optional(),
    startPosBack: z.string().optional(),
    targetPosBack: z.string().optional(),
    taskStart: z.boolean().optional(),
    taskFinish: z.boolean().optional(),
    currStep: z.number().optional(),
    currActionFront: z.number().optional(),
    currActionBack: z.number().optional(),
    isException: z.boolean().optional(),
    exceptionTime: z.string().optional(),
    exceptionCode: z.number().optional(),
    exceptionDesc: z.string().optional(),
    forkLongStatusFront: z.number().optional(),
    forkShortStatusFront: z.number().optional(),
    forkLongStatusBack: z.number().optional(),
    forkShortStatusBack: z.number().optional(),
    platformHasGoodsFront: z.boolean().optional(),
    platformHasGoodsBack: z.boolean().optional(),
  })
  .passthrough();

/**
 * 输送机原始状态（S7 整块采集，DB7000，每台 64 字节）。
 * deviceMode / deviceStatus / motorDriver / abnormalDesc 的数值字典与 abnormalCode 故障码表
 * 现场未提供 → 只透传原值，不在此处翻译或推断。
 */
const conveyorStateSchema = z
  .object({
    id: z.string().min(1),
    plcId: z.string().optional(),
    ts: z.string().optional(),
    online: z.boolean().optional(),
    line: z.string().optional(),
    floor: z.enum(['1F', '2F', '3F']).optional(),
    plcName: z.string().optional(),
    deviceName: z.string().optional(),
    deviceMode: z.number().optional(),
    deviceStatus: z.number().optional(),
    motorDriver: z.number().optional(),
    commStatus: z.number().optional(),
    location: z.boolean().optional(),
    containerNo: z.string().optional(),
    isAbnormal: z.boolean().optional(),
    abnormalTime: z.string().optional(),
    abnormalCode: z.number().optional(),
    abnormalDesc: z.number().optional(),
  })
  .passthrough();

export const telemetryOverlaySchema = z
  .object({
    cranes: z.array(craneSchema).optional(),
    agvs: z.array(agvSchema).optional(),
    arms: z.array(armSchema).optional(),
    lifts: z.array(liftSchema).optional(),
    conveyors: z.array(conveyorSchema).optional(),
    conveyorPhase: z.number().optional(),
    stackerStates: z.array(stackerStateSchema).optional(),
    conveyorStates: z.array(conveyorStateSchema).optional(),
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

function generateAgvs(
  catalog: AlarmCatalog,
  _nowMs: number,
  active: Set<string>,
  anchors?: Map<string, { x: number; z: number; yaw: number }>,
): AgvTelemetry[] {
  // 2026-12-26：用户要求删除 AGV 演示电量/演示状态/小幅摆动。
  // 有真实车位锚点（立体库场景）时只输出静止车位坐标；无遥测时电量 -1（未知）、状态 idle，
  // 不再生成正弦摆动、假电量、假运行/充电状态。
  const devices = catalog.enabledDevices.filter((d) => d.type === 'agv');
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
    const baseY = floorElevation(catalog, floor);
    const zSpan = range.z[1] - range.z[0];
    const n = Math.max(1, list.length);
    list.forEach((device, j) => {
      const isAlarm = active.has(device.id);
      const anchor = anchors?.get(device.id);
      const state: AgvTelemetry['state'] = isAlarm ? 'alarm' : 'idle';
      if (anchor) {
        // 真实车位：不动、不摆动
        result.push({
          id: device.id,
          x: round(anchor.x, 3),
          z: round(anchor.z, 3),
          yaw: anchor.yaw,
          y: round(baseY, 3),
          load: false,
          state,
          battery: -1,
          speed: 0,
        });
        return;
      }
      // 无真实锚点（模拟器）：停在固定车位（不再正弦摆动），电量未知、状态 idle（告警时为 alarm）
      const anchorX = motion.centerX + (j - (n - 1) / 2) * motion.spacingX;
      const laneZ = range.z[0] + (zSpan * (j + 0.5)) / n;
      result.push({
        id: device.id,
        x: round(clamp(anchorX, range.x[0], range.x[1]), 3),
        z: round(laneZ, 3),
        yaw: 0,
        y: round(baseY, 3),
        load: false,
        state,
        battery: -1,
        speed: 0,
      });
    });
  }
  return result;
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
      lifts: [],
      conveyors: [],
      conveyorPhase: 0,
      ts: new Date(nowMs).toISOString(),
      synthetic: false,
      stackerStates: [],
      conveyorStates: [],
    });
    const base = prev ?? empty();
    const ts = parseTsInput(input.ts, nowMs) ?? new Date(nowMs).toISOString();
    const snapshot: TelemetrySnapshot = {
      cranes: input.cranes ?? base.cranes,
      agvs: input.agvs ?? base.agvs,
      arms: input.arms ?? base.arms,
      lifts: input.lifts ?? base.lifts ?? [],
      conveyors: input.conveyors ?? base.conveyors,
      conveyorPhase: input.conveyorPhase ?? base.conveyorPhase,
      ts,
      synthetic: false,
      stackerStates: input.stackerStates ?? base.stackerStates ?? [],
      conveyorStates: input.conveyorStates ?? base.conveyorStates ?? [],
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
      lifts: [],
      conveyors: [],
      conveyorPhase: 0,
      ts: new Date(nowMs).toISOString(),
      synthetic: false,
      stackerStates: [],
      conveyorStates: [],
    };
  }

  private generateSimulated(nowMs: number, active: ReadonlySet<string>): TelemetrySnapshot {
    return {
      // 堆垛机数据（S7 DB1000）未接入前不在模拟器里伪造运动、位置或状态：
      // 3D 模型保持静态，只接受现场遥测（整块网关 / /api/ingest/telemetry）后才显示。
      cranes: [],
      agvs: generateAgvs(this.catalog, nowMs, active as Set<string>, this.agvAnchors),
      // 机械臂/提升机的电控点表未提供：不在模拟器里伪造运动、周期或状态。
      // 只接受现场真实遥测接入 /api/ingest/telemetry 后才显示；lifts 也保持空。
      arms: [],
      lifts: [],
      conveyors: generateConveyors(this.catalog, nowMs, active as Set<string>),
      conveyorPhase: round(((nowMs / 1000 / 12) % 1 + 1) % 1, 4),
      ts: new Date(nowMs).toISOString(),
      synthetic: true,
    };
  }

  /**
   * 由遥测 + 事实库聚合出的站点指标。
   *  - 总量与三维布局一致：货位 42336、堆垛机 12、机械臂 8、AGV 146、输送机 740（devices.yaml 只列已接入子集）；
   *  - 堆垛机/机械臂未接入遥测时运行数为 null（未知，界面显示 —），不伪造 8~11 / 6~8 的运行数；
   *  - 演示模式：AGV 12~24、输送机 580~660 轻微波动；真实模式：running 数直接来自 ingest 的真实遥测；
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
    // 整块采集（stackerStates/conveyorStates）模式下，输送机运行字典未提供 → 不推导 running；
    // 只统计“整线告警”与在线数，避免把“未知运行态”误报为运行/停止。
    const realConveyorRunning = snapshot.conveyors.reduce((sum, conv) => {
      if (!conv.running) return sum;
      return sum + conveyorDevices.filter((d) => d.floor === conv.floor).length;
    }, 0);
    const conveyorStates = snapshot.conveyorStates ?? [];
    const conveyorLines = snapshot.conveyors
      .filter((c) => c.id)
      .map((c) => ({
        id: c.id as string,
        floor: c.floor,
        alarm: c.alarm === true,
        total: c.total ?? 0,
        online: c.online ?? 0,
        abnormal: c.abnormal ?? 0,
        running: c.running === true,
      }));
    const conveyorReported = conveyorStates.length;
    const conveyorOnline = conveyorStates.filter((s) => s.online === true).length;
    const conveyorAbnormal = conveyorStates.filter((s) => s.isAbnormal === true).length;
    const stackerStates = snapshot.stackerStates ?? [];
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
    // 堆垛机没有接入电控数据（模拟器不生成 cranes）：只有收到真实 crane 遥测时才有「运行数」。
    // 用 null 区分“未接入（未知）”与“已接入且 0 台运行”。
    const craneTelemetryConnected = snapshot.cranes.length > 0;
    const craneRunning = craneTelemetryConnected ? runningCranes : null;
    // 机械臂没有电控点表：模拟器不生成假数据。只有收到真实 arm 遥测时才有「运行数」。
    // 用 null 区分“未接入（未知）”与“已接入且 0 台运行”。
    const armTelemetryConnected = snapshot.arms.length > 0;
    const armWorking = armTelemetryConnected ? runningArms : null;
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
      // ---- 整块采集补充口径（真实模式才有意义；演示模式为 0/空）----
      /** 已接入的逐台输送机状态数（现场 36 台）；未接入为 0 */
      conveyorReported,
      /** 已接入的逐台输送机在线数（commStatus === 0x7004） */
      conveyorOnline,
      /** 已接入的逐台输送机异常数（isAbnormal） */
      conveyorAbnormal,
      /** 逐线（CP32/CP33/CP34）整线告警汇总：任一 P/R 异常 → 整线 alarm */
      conveyorLines,
      /** 已接入的逐台堆垛机状态数（现场 12 台）；未接入为 0 */
      stackerReported: stackerStates.length,
      /** 堆垛机在线数（commStatus === 0x7004） */
      stackerOnline: stackerStates.filter((s) => s.online === true).length,
      /** 堆垛机异常数（isException 或 deviceStatus === 3） */
      stackerAlarm: stackerStates.filter((s) => s.isException === true || s.deviceStatus === 3).length,
    };
  }
}
