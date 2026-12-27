/**
 * S7 整块采集 —— 从“PLC 原始值”到“3D / 遥测”的纯映射（零 IO）。
 *
 * 堆垛机：
 *  - 位置标定来自旧 WCS 的 SRMPositionUtil / Redis 实测（12 台一致）：
 *      xPos: 120525 → 1575（递减）   yPos: 226 → 18306（递增）
 *      货叉中位 60000；长叉左深 33690 / 右深 86110；短叉左浅 44530 / 右浅 75170
 *  - 3D 场景几何来自 src/data/site-layout.json 的 cranes[]（x0/x1 为行走两端，lift 1.2..20.6）。
 *
 * 输送机（CP32/CP33/CP34）：
 *  - 现场字典未提供 deviceMode/deviceStatus/motorDriver 的数值含义 → running 保持 undefined；
 *  - 告警粒度是【整条线】：任一 P/R 设备 isAbnormal → 该 PLC 对应的整条线报红（用户 2026-12-26 确认）。
 *  - 设备 → 线：P32xx / R1302x → CP32；P33xx / R1303x → CP33；P34xx / R1304x → CP34。
 *  - 3D 的 CV3F 段与 P/R 的逐段对应关系尚未提供（用户确认“整线红”即可）：
 *    LINE_SEGMENTS 目前把 3F 全部段视为三条线的公共展示段（占位），
 *    将来拿到 P/R→CV3F 映射后只需改这一处。
 */
import type { ConveyorTelemetry, CraneTelemetry, FloorId } from './protocol.js';

export interface StackerGeometry {
  id: string;
  aisle: number;
  x0: number;
  x1: number;
}

/** 旧 WCS 位置标定（PLC 原始编码器值）。 */
export const STACKER_CALIBRATION = {
  xPosStart: 120525,
  xPosDest: 1575,
  yPosStart: 226,
  yPosDest: 18306,
  forkCenter: 60000,
  longLeftDeep: 33690,
  longRightDeep: 86110,
  shortLeftShallow: 44530,
  shortRightShallow: 75170,
  forkDeadband: 500,
  liftMin: 1.2,
  liftMax: 20.6,
} as const;

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * 把编码器值归一化到 0..1：先把 actual 夹到 [min(start,dest), max(start,dest)]，
 * 再算 `progress = (clamped - start) / (dest - start)`（与旧 WCS SRMPositionUtil.map 一致；
 * 轨道是递减 120525→1575，托架是递增 226→18306，两者都合法）。
 * actual 为 0 表示未启动/停在起点 → 0（0 不在任何标定区间内，旧 WCS 同规则）。
 */
export function normalizeProgress(actual: number | undefined, start: number, dest: number): number {
  if (actual === undefined || actual === null || !Number.isFinite(actual)) return 0;
  if (actual === 0) return 0;
  if (dest === start) return 0;
  const lower = Math.min(start, dest);
  const upper = Math.max(start, dest);
  const clamped = Math.max(lower, Math.min(actual, upper));
  return clamp01((clamped - start) / (dest - start));
}

/** 货叉编码器值 → -1..1（0 = 中位；负 = 左；正 = 右）。 */
export function normalizeFork(value: number | undefined, kind: 'long' | 'short'): number {
  if (value === undefined || value === null || !Number.isFinite(value)) return 0;
  const { forkCenter, longLeftDeep, longRightDeep, shortLeftShallow, shortRightShallow } = STACKER_CALIBRATION;
  const left = kind === 'long' ? longLeftDeep : shortLeftShallow;
  const right = kind === 'long' ? longRightDeep : shortRightShallow;
  const delta = value - forkCenter;
  if (delta === 0) return 0;
  const norm = delta > 0 ? delta / (right - forkCenter) : delta / (forkCenter - left);
  return Math.max(-1, Math.min(1, norm));
}

/**
 * 货叉编码器位置输入：DB1000 的 4 个 Int32 位置量（offset 22/26/30/34）。
 * 注意：`forkLongStatus_*` / `forkShortStatus_*`（offset 228..234，Int16）是货叉状态码
 * （1 中 / 2 左 / 3 右，见 FORK_STATUS_LABEL），不是编码器值，不能拿来做比例换算。
 */
export interface ForkInputs {
  zLongPosFront?: number;
  zShortPosFront?: number;
  zLongPosBack?: number;
  zShortPosBack?: number;
}

/**
 * 取当前离开中位（|value - 60000| > forkDeadband）的那把货叉归一化；都不在动作 → 0。
 * 优先级：长前 → 短前 → 长后 → 短后（与旧 WCS 的“前工位优先”一致）。
 */
export function pickForkRatio(state: ForkInputs): number {
  const { forkCenter, forkDeadband } = STACKER_CALIBRATION;
  const candidates: Array<{ value: number | undefined; kind: 'long' | 'short' }> = [
    { value: state.zLongPosFront, kind: 'long' },
    { value: state.zShortPosFront, kind: 'short' },
    { value: state.zLongPosBack, kind: 'long' },
    { value: state.zShortPosBack, kind: 'short' },
  ];
  for (const c of candidates) {
    if (c.value === undefined || !Number.isFinite(c.value)) continue;
    if (Math.abs(c.value - forkCenter) > forkDeadband) return normalizeFork(c.value, c.kind);
  }
  return 0;
}

export interface StackerPosition {
  x: number;
  lift: number;
  fork: number;
}

export interface StackerStateLike extends ForkInputs {
  xPos?: number;
  yPos?: number;
}

/** 堆垛机原始状态 → 3D 位置（米）。 */
export function mapStackerPosition(state: StackerStateLike, geometry: { x0: number; x1: number }): StackerPosition {
  const { xPosStart, xPosDest, yPosStart, yPosDest, liftMin, liftMax } = STACKER_CALIBRATION;
  const px = normalizeProgress(state.xPos, xPosStart, xPosDest);
  const py = normalizeProgress(state.yPos, yPosStart, yPosDest);
  return {
    x: geometry.x0 + px * (geometry.x1 - geometry.x0),
    lift: liftMin + py * (liftMax - liftMin),
    fork: pickForkRatio(state),
  };
}

/** 没有布局时的兜底几何（按 id 数字取巷道；与 site-layout.json 的实测值一致）。 */
export function fallbackCraneGeometry(id: string): StackerGeometry {
  const n = Number(id.replace(/\D+/g, ''));
  const aisle = Number.isFinite(n) && n >= 1 && n <= 12 ? n : 1;
  const dual = aisle >= 5 && aisle <= 8;
  return {
    id,
    aisle,
    x0: dual ? 24.349 : 23.467,
    x1: dual ? 138.349 : 137.47,
  };
}

export interface CranePrevState {
  x: number;
  atMs: number;
}

export interface StackerTelemetryInput extends StackerStateLike {
  id: string;
  online?: boolean;
  deviceStatus?: number;
  isException?: boolean;
  platformHasGoodsFront?: boolean;
  platformHasGoodsBack?: boolean;
  currStep?: number;
  currActionFront?: number;
  currActionBack?: number;
  taskStart?: boolean;
  taskFinish?: boolean;
  containerCodeFront?: string;
  containerCodeBack?: string;
  startPosFront?: string;
  targetPosFront?: string;
  startPosBack?: string;
  targetPosBack?: string;
}

/**
 * 堆垛机原始状态 → CraneTelemetry。
 *  - alarm  = isException === true（或 deviceStatus === 3 故障执行中止）
 *  - moving = online && !alarm && deviceStatus === 2（忙碌 = 正在执行任务）
 *  - load   = 前/后工位载台有货任一
 *  - velocity：与上一轮 x 位置差 / 时间差，夹 0..10 m/s
 */
export function stackerToCraneTelemetry(
  state: StackerTelemetryInput,
  geometry: StackerGeometry,
  prev?: CranePrevState,
  nowMs: number = Date.now(),
): CraneTelemetry {
  const pos = mapStackerPosition(state, geometry);
  const online = state.online !== false;
  const alarm = state.isException === true || state.deviceStatus === 3;
  const moving = online && !alarm && state.deviceStatus === 2;
  let velocity = 0;
  if (prev && nowMs > prev.atMs) {
    const dt = (nowMs - prev.atMs) / 1000;
    const dx = Math.abs(pos.x - prev.x);
    velocity = Math.max(0, Math.min(10, dx / dt));
  }
  return {
    id: state.id,
    x: pos.x,
    lift: pos.lift,
    fork: pos.fork,
    load: state.platformHasGoodsFront === true || state.platformHasGoodsBack === true,
    moving,
    velocity,
    state: alarm ? 'alarm' : moving ? 'running' : 'idle',
    aisle: geometry.aisle,
    // 原始任务字段原样透传给 3D / 面板（取放货动画与货位联动需要前/后工位载货、当前步与动作）
    loadFront: state.platformHasGoodsFront === true,
    loadBack: state.platformHasGoodsBack === true,
    step: state.currStep,
    actionFront: state.currActionFront,
    actionBack: state.currActionBack,
    taskStart: state.taskStart === true,
    taskFinish: state.taskFinish === true,
    containerCodeFront: state.containerCodeFront ?? '',
    containerCodeBack: state.containerCodeBack ?? '',
    startPosFront: state.startPosFront ?? '',
    targetPosFront: state.targetPosFront ?? '',
    startPosBack: state.startPosBack ?? '',
    targetPosBack: state.targetPosBack ?? '',
  };
}

/* -------------------------------------------------------------------------- */
/*                              输送机（CP32/33/34）                           */
/* -------------------------------------------------------------------------- */

export type ConveyorLineId = 'CP32' | 'CP33' | 'CP34';

export const CONVEYOR_LINE_IDS: readonly ConveyorLineId[] = ['CP32', 'CP33', 'CP34'];

/** 设备编号 → 所属输送线（CP32/33/34）。规则来自 PL32/33/34.xlsx 的 36 台清单。 */
export function conveyorLineOf(deviceId: string): ConveyorLineId | undefined {
  if (/^P32\d{3}$|^R1302\d$/.test(deviceId)) return 'CP32';
  if (/^P33\d{3}$|^R1303\d$/.test(deviceId)) return 'CP33';
  if (/^P34\d{3}$|^R1304\d$/.test(deviceId)) return 'CP34';
  return undefined;
}

/** PLC id → 线：PLC-CP32 → CP32（兼容旧的 PL32 / PLC-PL32 写法）。 */
export function conveyorLineOfPlc(plcId: string | undefined): ConveyorLineId | undefined {
  if (!plcId) return undefined;
  const m = /(?:CP|PL)3([234])$/i.exec(plcId.trim());
  if (!m) return undefined;
  return `CP3${m[1]}` as ConveyorLineId;
}

export interface ConveyorStateLike {
  id: string;
  plcId?: string;
  online?: boolean;
  isAbnormal?: boolean;
  floor?: FloorId;
}

export interface ConveyorLineSummary {
  id: ConveyorLineId;
  floor: FloorId;
  total: number;
  online: number;
  abnormal: number;
  /** 任一设备 isAbnormal → 整条线报红（用户确认的口径）。 */
  alarm: boolean;
}

/** 按线汇总 36 台输送机状态（整线告警：任一异常即 alarm）。 */
export function summarizeConveyorLines(states: readonly ConveyorStateLike[]): ConveyorLineSummary[] {
  const byLine = new Map<ConveyorLineId, ConveyorLineSummary>();
  for (const line of CONVEYOR_LINE_IDS) {
    byLine.set(line, { id: line, floor: '3F', total: 0, online: 0, abnormal: 0, alarm: false });
  }
  for (const s of states) {
    const line = conveyorLineOf(s.id) ?? conveyorLineOfPlc(s.plcId);
    if (!line) continue;
    const summary = byLine.get(line)!;
    summary.total += 1;
    if (s.online !== false) summary.online += 1;
    if (s.isAbnormal === true) summary.abnormal += 1;
    if (s.isAbnormal === true) summary.alarm = true;
    if (s.floor) summary.floor = s.floor;
  }
  return CONVEYOR_LINE_IDS.map((id) => byLine.get(id)!);
}

/**
 * 输送机状态 → 楼层/线级 ConveyorTelemetry（供 3D 与 KPI 消费）。
 *  - 运行态：字典未提供，running 统一 false、speed 0（不伪造“运行中”）；
 *  - 告警：alarm = 整线任一 isAbnormal。
 */
export function conveyorsFromStates(
  states: readonly ConveyorStateLike[],
  nowMs: number,
  previousPhase = 0,
): ConveyorTelemetry[] {
  const lines = summarizeConveyorLines(states);
  const phase = Number.isFinite(previousPhase) ? previousPhase : 0;
  return lines.map((line) => ({
    id: line.id,
    floor: line.floor,
    running: false,
    speed: 0,
    phase,
    alarm: line.alarm,
    total: line.total,
    online: line.online,
    abnormal: line.abnormal,
    ts: new Date(nowMs).toISOString(),
  })) as ConveyorTelemetry[];
}

/** 相位推进（0..1），仅用于 3D 链轮相位；真实运行态未知时保持不动。 */
export function conveyorPhaseAt(nowMs: number): number {
  const u = nowMs / 1000;
  return ((u / 12) % 1 + 1) % 1;
}

/**
 * 3D 输送段 → 线 的默认归属（占位）。
 * 目前 3F 的 63 段是 3F 入库线，P/R 逐段映射未提供；按用户口径“整线报红”，
 * 三条线共享 3F 全部段：任一 CP32/CP33/CP34 告警 → 3F 全部段变红。
 * 将来拿到 P/R → CV3F 映射后，把这里换成真实分段即可。
 */
export const LINE_SEGMENT_PLACEHOLDER: Record<ConveyorLineId, string[]> = {
  CP32: [],
  CP33: [],
  CP34: [],
};
