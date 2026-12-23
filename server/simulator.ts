/**
 * 演练模拟器：读取 site.yaml 的 scenarios 与 devices.yaml 的告警字典，按 pipeline.alarm 规则注入/恢复告警。
 *
 * 自动演练（仅 source.mode=simulator 且 alarm.autoSimulate=true）：
 *  - 启动后 ~4s 注入第 1 条 warning（场景中 severity=warning 的项）；
 *  - ~6.5s 第 2 条（warning）；~10s 第 3 条（其余，可为 critical）；全程活跃上限 3 条，绝不一次满屏 critical；
 *  - 之后每 2s 按 injectRatePerDevice × 设备数 的概率补充（活跃 < 3 时），每条告警到 autoClearMin/MaxSeconds 后自动 cleared；
 *  - 手动触发（/api/demo/scenario trigger/burst）同样由本类注入，并写 audit、自动恢复。
 *  - autoSimulate=false 时不安排任何自动注入（仍允许手动 trigger/clear）。
 *
 * 人工复位与模拟器同步：REST /api/alarms/:id/clear 成功后由运行时回调 handleExternalClear()，
 * 取消该故障的自动恢复定时器并从故障表移除，模拟器不会立刻再次 raised 同一实例。
 */
import { randomUUID } from 'node:crypto';
import type { AlarmRecord, PipelineConfig, Severity } from '../shared/protocol.js';
import type { AlarmService, IngestResult } from './alarm-service.js';
import type { LoadedConfig, Scenario } from './config.js';
import { HttpError } from './errors.js';
import type { Logger } from './logger.js';
import type { DemoEventKind } from './protocol-types.js';

export type SourceMode = PipelineConfig['source']['mode'];

export interface SimulatorDeps {
  service: AlarmService;
  getConfig: () => LoadedConfig;
  logger: Logger;
  /** 广播 demo.event（由运行时实现：分配 seq + 入环 + 推送 WS/SSE）。 */
  emitDemo?: (kind: DemoEventKind, detail?: string) => void;
  /** 立即广播一次 metrics（控制指令/演练动作后调用）。 */
  broadcastMetrics?: () => void;
}

export interface TriggerInput {
  deviceId?: string;
  code?: string;
  scenarioId?: string;
  operator?: string;
  note?: string;
}

export interface ClearInput {
  deviceId?: string;
  code?: string;
  scenarioId?: string;
  operator?: string;
  note?: string;
}

export interface BurstInput {
  operator?: string;
  note?: string;
  count?: number;
}

export interface ResetInput {
  operator?: string;
  note?: string;
}

export interface SimEventPayload {
  eventId: string;
  deviceId: string;
  code: string;
  state: 'raised' | 'cleared';
  source: 'simulator';
  sourceTs: number;
  edgeSeq: number;
}

export interface SimulatorTriggerResult {
  action: 'trigger';
  record: AlarmRecord | null;
  /** 与 record 相同（别名，方便前端直接取 alarm）。 */
  alarm: AlarmRecord | null;
  event: SimEventPayload;
  queued: boolean;
  merged: boolean;
  autoClearInMs: number | null;
  ingest: IngestResult;
}

interface Fault {
  key: string;
  deviceId: string;
  code: string;
  scenarioId: string | null;
  /** 触发后得到的实例 id；暂停排队期间尚未确定时为 null。 */
  alarmId: string | null;
  timer: NodeJS.Timeout | null;
  raisedEventId: string;
  raisedAtMs: number;
  queued: boolean;
}

const KEY_SEP = '\u0000';
const AUTO_CLEAR_JITTER_EPSILON = 0;

function faultKey(deviceId: string, code: string): string {
  return `${deviceId}${KEY_SEP}${code}`;
}

function cleanText(value: unknown, fallback: string, maxLen = 64): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed === '' ? fallback : trimmed.slice(0, maxLen);
}

export class Simulator {
  private readonly service: AlarmService;
  private readonly getConfig: () => LoadedConfig;
  private readonly logger: Logger;
  private readonly emitDemo?: (kind: DemoEventKind, detail?: string) => void;
  private readonly broadcastMetrics?: () => void;

  private started = false;
  private initialTimers: NodeJS.Timeout[] = [];
  private autoTickTimer: NodeJS.Timeout | null = null;
  /** 渐进式首屏注入结束（约 10s）前不允许随机 tick 抢跑，保证“先 warning 后 critical”的节奏。 */
  private autoReadyAtMs = 0;
  private readonly faults = new Map<string, Fault>();
  private rotation = 0;
  private simEdgeSeq = 0;

  constructor(deps: SimulatorDeps) {
    this.service = deps.service;
    this.getConfig = deps.getConfig;
    this.logger = deps.logger;
    this.emitDemo = deps.emitDemo;
    this.broadcastMetrics = deps.broadcastMetrics;
  }

  /* -------------------------------- 生命周期 ------------------------------- */

  start(): void {
    if (this.started) return;
    this.started = true;
    this.armAutoSequence();
    this.scheduleAutoTick();
  }

  /** 配置热重载：重建自动演练定时器（已有故障与自动恢复定时器保留）。 */
  reload(): void {
    if (!this.started) return;
    this.clearAutoTimers();
    this.cleanupStaleFaults();
    this.armAutoSequence();
    this.scheduleAutoTick();
  }

  stop(): void {
    this.started = false;
    this.clearAutoTimers();
    for (const fault of this.faults.values()) {
      if (fault.timer) clearTimeout(fault.timer);
    }
    this.faults.clear();
  }

  private get alarmCfg(): PipelineConfig['alarm'] {
    return this.getConfig().pipeline.alarm;
  }

  private get mode(): SourceMode {
    return this.getConfig().pipeline.source.mode;
  }

  private get autoEnabled(): boolean {
    return this.started && this.mode === 'simulator' && this.alarmCfg.autoSimulate;
  }

  private clearAutoTimers(): void {
    for (const timer of this.initialTimers) clearTimeout(timer);
    this.initialTimers = [];
    if (this.autoTickTimer) {
      clearInterval(this.autoTickTimer);
      this.autoTickTimer = null;
    }
  }

  /** 启动 / 重载后的“渐进式”首屏注入：4s warning → 6.5s warning → 10s critical，活跃上限 3。 */
  private armAutoSequence(): void {
    if (!this.autoEnabled) return;
    this.autoReadyAtMs = Date.now() + 10_400;
    const plan: Array<{ delayMs: number; severity?: Severity }> = [
      { delayMs: 4000, severity: 'warning' },
      { delayMs: 6500, severity: 'warning' },
      { delayMs: 10_000, severity: 'critical' },
    ];
    for (const step of plan) {
      const timer = setTimeout(() => {
        this.initialTimers = this.initialTimers.filter((t) => t !== timer);
        if (!this.autoEnabled) return;
        if (this.computeLoad() >= 3) return;
        const scenario = this.pickScenario(step.severity);
        if (!scenario) return;
        this.autoInjectScenario(scenario, '自动演练');
      }, step.delayMs);
      timer.unref?.();
      this.initialTimers.push(timer);
    }
  }

  private scheduleAutoTick(): void {
    if (this.autoTickTimer) clearInterval(this.autoTickTimer);
    this.autoTickTimer = setInterval(() => this.autoTick(), 2000);
    this.autoTickTimer.unref?.();
  }

  private autoTick(): void {
    if (!this.autoEnabled) return;
    if (Date.now() < this.autoReadyAtMs) return;
    this.cleanupStaleFaults();
    if (this.computeLoad() >= 3) return;
    const cfg = this.getConfig();
    const deviceCount = Math.max(1, this.service.getCatalog().enabledDevices.length);
    // 约 2s 一次的泊松近似：p = min(0.85, rate * N * 2s)。默认 0.0035 × 56 × 2 ≈ 0.39。
    const probability = Math.min(0.85, Math.max(0, cfg.pipeline.alarm.injectRatePerDevice) * deviceCount * 2);
    if (probability <= 0 || Math.random() >= probability) return;
    const scenario = this.pickScenario();
    if (!scenario) return;
    this.autoInjectScenario(scenario, '自动演练');
  }

  private autoInjectScenario(scenario: Scenario, operator: string): void {
    try {
      const result = this.trigger({ scenarioId: scenario.id, operator, note: '自动演练注入' });
      if (result.record || result.queued) {
        this.logger.info(`自动演练注入 ${scenario.id}（${scenario.deviceId}/${scenario.code}）`);
      }
    } catch (error) {
      this.logger.warn(`自动演练注入失败 ${scenario.id}`, error instanceof Error ? error.message : error);
    }
  }

  /* ------------------------------ 场景/负载工具 ---------------------------- */

  private busyDevices(): Set<string> {
    const busy = new Set<string>();
    for (const record of this.service.getActiveRecords()) busy.add(record.deviceId);
    for (const fault of this.faults.values()) busy.add(fault.deviceId);
    return busy;
  }

  private computeLoad(): number {
    this.cleanupStaleFaults();
    return Math.max(this.service.countActive(), this.faults.size);
  }

  /** 清理已被取代/已人工关闭的故障条目，避免占用“活跃上限 3”的名额。 */
  private cleanupStaleFaults(): void {
    for (const [key, fault] of [...this.faults.entries()]) {
      if (fault.alarmId === null) continue; // 暂停排队中，尚无实例 id
      const active = this.service.getActiveRecordByDevice(fault.deviceId);
      if (!active || active.id !== fault.alarmId) {
        if (fault.timer) clearTimeout(fault.timer);
        this.faults.delete(key);
      }
    }
  }

  /** 从未被占用的设备场景里挑一个；优先指定严重度（找不到时回退任意场景）。 */
  private pickScenario(preferSeverity?: Severity): Scenario | null {
    const scenarios = this.service.getCatalog().getScenarios();
    if (scenarios.length === 0) return null;
    const busy = this.busyDevices();
    const catalog = this.service.getCatalog();
    const n = scenarios.length;
    const start = this.rotation % n;
    let fallback: { scenario: Scenario; index: number } | null = null;
    for (let offset = 0; offset < n; offset += 1) {
      const index = (start + offset) % n;
      const scenario = scenarios[index]!;
      if (busy.has(scenario.deviceId)) continue;
      if (preferSeverity) {
        const severity = catalog.enrich(scenario.deviceId, scenario.code).severity;
        if (severity !== preferSeverity) {
          if (!fallback && !busy.has(scenario.deviceId)) fallback = { scenario, index };
          continue;
        }
      }
      this.rotation = (index + 1) % n;
      return scenario;
    }
    if (preferSeverity && fallback) {
      this.rotation = (fallback.index + 1) % n;
      return fallback.scenario;
    }
    return null;
  }

  private nextEdgeSeq(): number {
    this.simEdgeSeq += 1;
    return this.simEdgeSeq;
  }

  private resolveScenario(scenarioId: string | undefined): Scenario | undefined {
    if (!scenarioId) return undefined;
    const scenario = this.service.getCatalog().getScenarios().find((s) => s.id === scenarioId);
    if (!scenario) throw new Error(`演练场景不存在: ${scenarioId}`);
    return scenario;
  }

  /* --------------------------------- trigger ------------------------------- */

  /**
   * 注入一条 raised（来源 simulator）。同一设备+code 已活跃时由状态机合并 repeatCount；
   * 设备有其它 code 活跃时由状态机以 cleared 结束旧实例；暂停消费时进入队列。
   */
  trigger(input: TriggerInput = {}): SimulatorTriggerResult {
    const catalog = this.service.getCatalog();
    const operator = cleanText(input.operator, '演练控制台');
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || undefined : undefined;
    let scenario: Scenario | undefined;
    try {
      scenario = this.resolveScenario(input.scenarioId);
    } catch (error) {
      throw notFound(error instanceof Error ? error.message : String(error));
    }
    let deviceId = typeof input.deviceId === 'string' && input.deviceId.trim() !== '' ? input.deviceId.trim() : scenario?.deviceId;
    let code = typeof input.code === 'string' && input.code.trim() !== '' ? input.code.trim() : scenario?.code;
    if (!deviceId) {
      // 不给任何目标：自动挑一个当前不忙的演练场景
      const picked = this.pickScenario();
      if (!picked) throw conflict('没有可用的演练场景（全部设备均在告警中，或 site.yaml 未配置 scenarios）');
      scenario = picked;
      deviceId = picked.deviceId;
      code = picked.code;
    }
    if (!code) code = catalog.defaultCodeForDevice(deviceId);

    const nowMs = Date.now();
    const event: SimEventPayload = {
      eventId: randomUUID(),
      deviceId,
      code,
      state: 'raised',
      source: 'simulator',
      sourceTs: nowMs,
      edgeSeq: this.nextEdgeSeq(),
    };
    const key = faultKey(deviceId, code);
    this.cleanupStaleFaults();
    const existingFault = this.faults.get(key);
    const before = this.service.getActiveRecordByDeviceCode(deviceId, code);

    const ingest = this.service.ingest([event], { defaultSource: 'simulator' });
    const record = this.service.getActiveRecordByDeviceCode(deviceId, code);
    const queued = ingest.queued > 0;
    const merged = before !== null && record !== null && before.id === record.id;

    let autoClearInMs: number | null = null;
    if (!existingFault) {
      const { autoClearMinSeconds, autoClearMaxSeconds } = this.alarmCfg;
      if (autoClearMaxSeconds > 0) {
        const span = Math.max(0, autoClearMaxSeconds - autoClearMinSeconds);
        const delaySeconds = autoClearMinSeconds + Math.random() * span + AUTO_CLEAR_JITTER_EPSILON;
        autoClearInMs = Math.max(0, Math.round(delaySeconds * 1000));
      }
      const fault: Fault = {
        key,
        deviceId,
        code,
        scenarioId: scenario?.id ?? null,
        alarmId: record?.id ?? null,
        timer: null,
        raisedEventId: event.eventId,
        raisedAtMs: nowMs,
        queued,
      };
      if (autoClearInMs !== null) {
        fault.timer = setTimeout(() => this.onAutoClear(key), autoClearInMs);
        fault.timer.unref?.();
      }
      this.faults.set(key, fault);
    } else if (autoClearInMs === null) {
      autoClearInMs = null;
    }

    this.service.getStore().addAudit({
      action: 'demo.trigger',
      alarmId: record?.id ?? null,
      deviceId,
      code,
      operator,
      note,
      detail: { eventId: event.eventId, scenarioId: scenario?.id ?? null, queued, autoClearInMs },
      atMs: nowMs,
    });
    if (queued) {
      this.logger.info(`链路暂停中，演练事件已排队：${deviceId}/${code}`);
    }
    this.broadcastMetrics?.();
    return {
      action: 'trigger',
      record,
      alarm: record,
      event,
      queued,
      merged,
      autoClearInMs,
      ingest,
    };
  }

  /** 自动恢复：到点后发送 cleared（若实例已被人工/其它原因结束则跳过）。 */
  private onAutoClear(key: string): void {
    const fault = this.faults.get(key);
    if (!fault) return;
    this.faults.delete(key);
    try {
      if (fault.alarmId !== null) {
        const current = this.service.getActiveRecordByDeviceCode(fault.deviceId, fault.code);
        if (!current && !this.service.paused) return; // 已被恢复/取代
        if (current && current.id !== fault.alarmId) return; // 已是别的实例，不要误清除
      }
      const event: SimEventPayload = {
        eventId: randomUUID(),
        deviceId: fault.deviceId,
        code: fault.code,
        state: 'cleared',
        source: 'simulator',
        sourceTs: Date.now(),
        edgeSeq: this.nextEdgeSeq(),
      };
      this.service.ingest([event], { defaultSource: 'simulator' });
      this.logger.info(`自动恢复 ${fault.deviceId}/${fault.code}`);
    } catch (error) {
      this.logger.warn(`自动恢复失败 ${fault.deviceId}/${fault.code}`, error instanceof Error ? error.message : error);
    }
  }

  /* ---------------------------------- clear -------------------------------- */

  /**
   * 演练清除：解析 scenarioId / deviceId(+code)（都不给则取最近一条活跃告警），
   * 以 cleared 事件走状态机（广播 cleared + 通知模拟器取消自动恢复）。
   */
  clear(input: ClearInput = {}): {
    action: 'clear';
    record: AlarmRecord | null;
    alarm: AlarmRecord | null;
    event: SimEventPayload;
    queued: boolean;
    ingest: IngestResult;
  } {
    const operator = cleanText(input.operator, '演练控制台');
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || undefined : undefined;
    let scenario: Scenario | undefined;
    try {
      scenario = this.resolveScenario(input.scenarioId);
    } catch (error) {
      throw notFound(error instanceof Error ? error.message : String(error));
    }
    const deviceId =
      typeof input.deviceId === 'string' && input.deviceId.trim() !== '' ? input.deviceId.trim() : scenario?.deviceId;
    const code = typeof input.code === 'string' && input.code.trim() !== '' ? input.code.trim() : scenario?.code;

    let target: AlarmRecord | null = null;
    if (deviceId) {
      target = code
        ? this.service.getActiveRecordByDeviceCode(deviceId, code)
        : this.service.getActiveRecordByDevice(deviceId);
    } else {
      const actives = this.service.listRecords({ status: 'active', limit: 1 });
      target = actives[0] ?? null;
    }
    if (!target) throw notFound('当前没有匹配的活跃告警可清除');

    const nowMs = Date.now();
    const event: SimEventPayload = {
      eventId: randomUUID(),
      deviceId: target.deviceId,
      code: target.code,
      state: 'cleared',
      source: 'simulator',
      sourceTs: nowMs,
      edgeSeq: this.nextEdgeSeq(),
    };
    // 先取消该故障的自动恢复定时器，避免随后定时器再发 cleared/no-op
    this.handleExternalClear(target.deviceId, target.code);
    const ingest = this.service.ingest([event], { defaultSource: 'simulator' });
    const record = this.service.getRecordById(target.id);
    this.service.getStore().addAudit({
      action: 'demo.clear',
      alarmId: target.id,
      deviceId: target.deviceId,
      code: target.code,
      operator,
      note,
      detail: { eventId: event.eventId, queued: ingest.queued > 0 },
      atMs: nowMs,
    });
    this.broadcastMetrics?.();
    return { action: 'clear', record, alarm: record, event, queued: ingest.queued > 0, ingest };
  }

  /* ---------------------------------- burst -------------------------------- */

  /** 批量注入（上限 6 条，优先不重复设备/场景），用于验证并发/乱序/背压。 */
  burst(input: BurstInput = {}): {
    action: 'burst';
    records: AlarmRecord[];
    events: SimEventPayload[];
    queued: number;
  } {
    const operator = cleanText(input.operator, '演练控制台');
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || undefined : undefined;
    const requested = typeof input.count === 'number' && Number.isFinite(input.count) ? Math.floor(input.count) : 4;
    const count = Math.min(6, Math.max(1, requested));
    const records: AlarmRecord[] = [];
    const events: SimEventPayload[] = [];
    let queued = 0;
    for (let i = 0; i < count; i += 1) {
      const scenario = this.pickScenario();
      if (!scenario) break;
      try {
        const result = this.trigger({ scenarioId: scenario.id, operator, note: note ?? '批量演练' });
        events.push(result.event);
        if (result.record) records.push(result.record);
        if (result.queued) queued += 1;
      } catch (error) {
        this.logger.warn(`burst 注入失败 ${scenario.id}`, error instanceof Error ? error.message : error);
      }
    }
    this.service.getStore().addAudit({
      action: 'demo.burst',
      operator,
      note,
      detail: { requested: count, injected: events.length, queued },
      atMs: Date.now(),
    });
    this.emitDemo?.('burst', `批量注入 ${events.length} 条演练告警`);
    this.broadcastMetrics?.();
    return { action: 'burst', records, events, queued };
  }

  /* ---------------------------------- reset -------------------------------- */

  /** 清空全部活跃告警、取消全部定时器、恢复链路、丢弃暂停队列，并重新开始渐进式演练。 */
  reset(input: ResetInput = {}): {
    action: 'reset';
    cleared: number;
    records: AlarmRecord[];
    discardedQueued: number;
  } {
    const operator = cleanText(input.operator, '演练控制台');
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || undefined : undefined;
    // 1) 取消所有故障定时器（自动恢复/自动演练首屏）
    for (const timer of this.initialTimers) clearTimeout(timer);
    this.initialTimers = [];
    for (const fault of this.faults.values()) if (fault.timer) clearTimeout(fault.timer);
    this.faults.clear();

    // 2) 恢复链路并丢弃暂停队列（reset 语义：回到干净初始态）
    let discardedQueued = 0;
    if (this.service.paused) {
      this.service.setPaused(false);
      discardedQueued = this.service.discardPausedQueue();
    }

    // 3) 结束所有活跃告警（走事件状态机，保证广播/水位/幂等一致）
    const cleared: AlarmRecord[] = [];
    const actives = this.service.listRecords({ status: 'active', limit: 500 });
    for (const active of actives) {
      const event: SimEventPayload = {
        eventId: randomUUID(),
        deviceId: active.deviceId,
        code: active.code,
        state: 'cleared',
        source: 'simulator',
        sourceTs: Date.now(),
        edgeSeq: this.nextEdgeSeq(),
      };
      try {
        this.service.ingest([event], { defaultSource: 'simulator' });
        const after = this.service.getRecordById(active.id);
        if (after) cleared.push(after);
      } catch (error) {
        this.logger.warn(`reset 清除失败 ${active.deviceId}/${active.code}`, error instanceof Error ? error.message : error);
      }
    }
    this.service.getStore().addAudit({
      action: 'demo.reset',
      operator,
      note,
      detail: { cleared: cleared.length, discardedQueued },
      atMs: Date.now(),
    });
    this.emitDemo?.('reset', `演练重置：清除 ${cleared.length} 条活跃告警，丢弃排队 ${discardedQueued} 条`);
    this.broadcastMetrics?.();
    // 4) 重新开始渐进式自动演练
    if (this.started) {
      this.clearAutoTimers();
      this.armAutoSequence();
      this.scheduleAutoTick();
    }
    return { action: 'reset', cleared: cleared.length, records: cleared, discardedQueued };
  }

  /* ------------------------------ 外部事件回调 ----------------------------- */

  /** REST 人工复位后由运行时回调：结束模拟器侧的故障状态，不再自动 raised。 */
  handleExternalClear(deviceId: string, code: string): void {
    const key = faultKey(deviceId, code);
    const fault = this.faults.get(key);
    if (!fault) return;
    if (fault.timer) clearTimeout(fault.timer);
    this.faults.delete(key);
  }

  /** 仅测试/诊断用：当前模拟器持有的故障 key 列表。 */
  listFaults(): string[] {
    return [...this.faults.keys()].map((k) => k.replace(KEY_SEP, '/'));
  }
}

function notFound(message: string): HttpError {
  return new HttpError(404, message, 'NOT_FOUND');
}
function conflict(message: string): HttpError {
  return new HttpError(409, message, 'CONFLICT');
}
