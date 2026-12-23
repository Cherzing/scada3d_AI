/**
 * 告警状态机（事件驱动，严格幂等，持久化事实）。
 *
 * 核心规则（与 docs/ALARM_ARCHITECTURE.md 一致）：
 *  1. eventId 幂等：processed_events 主键；重复 eventId 直接丢弃并计入 duplicates，不分配 seq、不广播。
 *  2. 实例：同一设备同一时刻只保留一个活跃实例（active | acknowledged）。
 *       - 同 code 重复 raised：合并进原实例，repeatCount++；updated 广播按 repeatMergeMs 合并（leading-edge 节流），
 *         快照/接口始终返回累计后的 repeatCount。
 *       - 不同 code 的 raised：旧的活跃实例以 cleared 结束（clearedAt=新事件时间），随后创建新实例。
 *       - 无活跃实例的 cleared：no-op（记为已处理事件），并推进该设备水位，防止迟到的 raised 复活。
 *  3. 复燃：cleared 后 clearDebounceMs 内（墙钟）同设备同 code 再次 raised，且事件顺序键（sourceTs, edgeSeq）
 *     不早于 cleared 事件 → 恢复原实例（同 id，op=restored，重复计数+1，清空 ack 字段）；
 *     超过 debounce 或顺序更早 → 新实例 / 迟到丢弃。
 *  4. 乱序：每个 (deviceId, code) 实例记录最近接受事件的顺序键 lastOrder；每台设备有接受水位。
 *     任何早于实例 lastOrder 或早于设备水位的 raised/cleared 视为 stale（计入 ignored / outOfOrderHandled），
 *     不改变状态、不广播；随后到达的乱序 cleared 不会误解除新告警，迟到的旧 raised 不会复活已恢复告警。
 *  5. 所有状态写入 + seq 分配 + inbox 记录在同一 SQLite 事务中完成；WS/SSE 广播在提交后执行。
 *  6. seq：每次广播（alarm / telemetry / metrics / snapshot / config.reloaded / demo.event）都会通过
 *     FactStore.allocateSeq 持久化递增；只有事实类消息进入环形缓冲用于 lastSeq 续传。
 *
 * 命令（ack / clear）属于控制面：写 audit_log、分配 seq、广播 alarm，并触发即时 metrics 广播。
 */
import { randomUUID } from 'node:crypto';
import type {
  AlarmEventMessage,
  AlarmMetrics,
  AlarmRecord,
  EventSource,
  PipelineConfig,
  SiteConfig,
} from '../shared/protocol.js';
import type { AlarmCatalog } from './catalog.js';
import {
  FactStore,
  rowToRecord,
  type AlarmListQuery,
  type AlarmRow,
  type EventOutcome,
} from './db.js';
import { MAX_EVENT_BATCH, validateEventInputs, type EventValidationError, type NormalizedEvent } from './events.js';
import { badRequest, conflict, forbidden, notFound } from './errors.js';
import { startOfDayMs } from './time-utils.js';
import type { DurableMessage } from './protocol-types.js';

export interface IngestOptions {
  defaultSource: EventSource;
  /** 仅测试/回放可显式指定接收时间；默认 Date.now()。 */
  receivedMs?: number;
}

export interface IngestErrorItem extends EventValidationError {}

export interface IngestResult {
  /** 校验通过且非重复事件数（含被乱序忽略的 no-op；与 applied 区分）。 */
  accepted: number;
  /** eventId 已处理过的重复事件数。 */
  duplicates: number;
  /** 校验失败或被拒绝的事件数。 */
  rejected: number;
  errors: IngestErrorItem[];
  /** 实际改变状态的事件数（raised / merged / restored / cleared）。 */
  applied: number;
  /** 校验通过但未改变状态的事件数（stale 乱序 / noop 无活跃实例的 clear）。 */
  ignored: number;
  /** 本次处理产生的 WS/SSE 广播消息数。 */
  emitted: number;
  /** 因链路暂停而进入待消费队列的事件数。 */
  queued: number;
}

export interface CommandInput {
  operator?: string;
  note?: string;
}

export interface LinkStatsSnapshot {
  eventsPerMinute: number;
  lastEventAt: string | null;
  edgeLatencyMs: number;
  duplicatesDropped: number;
  outOfOrderHandled: number;
  replayedEvents: number;
  paused: boolean;
  pausedQueue: number;
}

interface ProcessOutcome {
  outcome: EventOutcome;
  alarmId: string | null;
  seq: number | null;
  messages: AlarmEventMessage[];
}

interface CommandOutcome {
  row: AlarmRow;
  message: AlarmEventMessage | null;
  auditId: number;
}

const MAX_PAUSE_QUEUE = 5000;
const LATENCY_WINDOW_MS = 60_000;

/* ------------------------------- 排序键工具 ------------------------------- */

/** 比较两个 (ms, edgeSeq) 顺序键；edgeSeq 仅在双方都存在且 ms 相同时作为 tie-break。 */
export function cmpOrder(aMs: number, aEdge: number | null, bMs: number, bEdge: number | null): number {
  if (aMs !== bMs) return aMs < bMs ? -1 : 1;
  if (aEdge !== null && bEdge !== null && aEdge !== bEdge) return aEdge < bEdge ? -1 : 1;
  return 0;
}

function sanitizeText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  return trimmed.slice(0, maxLen);
}

/* --------------------------------- 服务 ---------------------------------- */

export class AlarmService {
  private readonly store: FactStore;
  private catalog: AlarmCatalog;
  private alarmCfg: PipelineConfig['alarm'];
  private timezone: string;
  private pausedFlag = false;
  private pauseQueue: Array<{ event: NormalizedEvent; defaultSource: EventSource }> = [];
  private publishDurable?: (message: DurableMessage) => void;

  /** 控制面命令（ack/clear）成功后回调：运行时据此广播 metrics。 */
  onCommand?: (action: 'ack' | 'clear', record: AlarmRecord) => void;
  /** 人工复位成功后回调：模拟器据此同步结束该故障（不再自动 raised）。 */
  onManualClear?: (deviceId: string, code: string) => void;

  readonly startedAtMs = Date.now();

  /** 链路观测计数器（进程内，重启清零；不影响持久化事实）。 */
  readonly stats = {
    duplicatesDropped: 0,
    outOfOrderHandled: 0,
    replayedEvents: 0,
    lastEventAt: null as string | null,
    latencyEmaMs: null as number | null,
    eventTimes: [] as number[],
  };

  constructor(deps: {
    store: FactStore;
    catalog: AlarmCatalog;
    alarm: PipelineConfig['alarm'];
    timezone: string;
    publishDurable?: (message: DurableMessage) => void;
  }) {
    this.store = deps.store;
    this.catalog = deps.catalog;
    this.alarmCfg = deps.alarm;
    this.timezone = deps.timezone;
    this.publishDurable = deps.publishDurable;
  }

  /* ------------------------------ 配置 / 发布 ------------------------------ */

  setPublisher(publish: (message: DurableMessage) => void): void {
    this.publishDurable = publish;
  }

  updateConfig(patch: { catalog?: AlarmCatalog; alarm?: PipelineConfig['alarm']; timezone?: string }): void {
    if (patch.catalog) this.catalog = patch.catalog;
    if (patch.alarm) this.alarmCfg = patch.alarm;
    if (patch.timezone) this.timezone = patch.timezone;
  }

  getCatalog(): AlarmCatalog {
    return this.catalog;
  }

  getAlarmConfig(): PipelineConfig['alarm'] {
    return this.alarmCfg;
  }

  getStore(): FactStore {
    return this.store;
  }

  /* --------------------------------- 时钟 --------------------------------- */

  /** 分配并持久化下一个全局 seq（供 WS hub 的 telemetry/metrics/snapshot 使用）。 */
  allocateSeq(): number {
    return this.store.allocateSeq();
  }

  currentSeq(): number {
    return this.store.currentSeq();
  }

  get epoch(): string {
    return this.store.epoch;
  }

  /* ---------------------------------- 查询 -------------------------------- */

  getActiveRecords(): AlarmRecord[] {
    return this.store.listActiveAlarms().map(rowToRecord);
  }

  getActiveIds(): string[] {
    return this.store.listActiveAlarms().map((row) => row.id);
  }

  activeDeviceIds(): Set<string> {
    const ids = new Set<string>();
    for (const row of this.store.listActiveAlarms()) ids.add(row.deviceId);
    return ids;
  }

  countActive(): number {
    return this.store.countActiveAlarms();
  }

  getRecordById(id: string): AlarmRecord | null {
    const row = this.store.getAlarmById(id);
    return row ? rowToRecord(row) : null;
  }

  getRowById(id: string): AlarmRow | null {
    return this.store.getAlarmById(id);
  }

  listRecords(query: AlarmListQuery = {}): AlarmRecord[] {
    return this.store.listAlarms(query).map(rowToRecord);
  }

  getActiveRecordByDeviceCode(deviceId: string, code: string): AlarmRecord | null {
    const row = this.store.getActiveAlarmByDeviceCode(deviceId, code);
    return row ? rowToRecord(row) : null;
  }

  getActiveRecordByDevice(deviceId: string): AlarmRecord | null {
    const row = this.store.getActiveAlarmByDevice(deviceId);
    return row ? rowToRecord(row) : null;
  }

  /* --------------------------------- 指标 --------------------------------- */

  getAlarmMetrics(nowMs: number = Date.now()): AlarmMetrics {
    let active = 0;
    let critical = 0;
    let warning = 0;
    let info = 0;
    let acknowledged = 0;
    for (const group of this.store.countAlarmGroups()) {
      if (group.status === 'cleared') continue;
      active += group.n;
      if (group.severity === 'critical') critical += group.n;
      else if (group.severity === 'warning') warning += group.n;
      else if (group.severity === 'info') info += group.n;
      if (group.status === 'acknowledged') acknowledged += group.n;
    }
    const dayStart = startOfDayMs(this.timezone, nowMs);
    const daily = this.store.getDailyStats(dayStart);
    const mttrSeconds = daily.mttrCount > 0 ? Math.round((daily.mttrSumMs / daily.mttrCount / 1000) * 10) / 10 : 0;
    return {
      active,
      critical,
      warning,
      info,
      acknowledged,
      clearedToday: daily.cleared,
      raisedToday: daily.raised,
      mttrSeconds,
    };
  }

  getLastClearedMs(): number | null {
    return this.store.getDailyStats(0).lastClearedMs;
  }

  getLinkStats(nowMs: number = Date.now()): LinkStatsSnapshot {
    const cutoff = nowMs - LATENCY_WINDOW_MS;
    while (this.stats.eventTimes.length > 0 && this.stats.eventTimes[0]! < cutoff) this.stats.eventTimes.shift();
    return {
      eventsPerMinute: this.stats.eventTimes.length,
      lastEventAt: this.stats.lastEventAt,
      edgeLatencyMs: this.stats.latencyEmaMs === null ? 0 : Math.round(this.stats.latencyEmaMs),
      duplicatesDropped: this.stats.duplicatesDropped,
      outOfOrderHandled: this.stats.outOfOrderHandled,
      replayedEvents: this.stats.replayedEvents,
      paused: this.pausedFlag,
      pausedQueue: this.pauseQueue.length,
    };
  }

  recordReplay(count: number): void {
    if (count > 0) this.stats.replayedEvents += count;
  }

  /* ------------------------------ 链路暂停（演练） ------------------------- */

  get paused(): boolean {
    return this.pausedFlag;
  }

  get pausedQueueLength(): number {
    return this.pauseQueue.length;
  }

  /**
   * 暂停/恢复“事件消费”。暂停期间进入的事件按 FIFO 缓存（上限 5000），不落库、不分配 seq；
   * 恢复后由 drainPausedQueue 按到达顺序处理。仅 /api/demo/scenario 的 pause-link/resume-link 使用。
   */
  setPaused(paused: boolean): void {
    this.pausedFlag = paused;
  }

  /** 处理暂停期间缓存的事件；返回聚合后的处理结果。 */
  drainPausedQueue(): IngestResult {
    const queued = this.pauseQueue.splice(0, this.pauseQueue.length);
    const result: IngestResult = {
      accepted: 0,
      duplicates: 0,
      rejected: 0,
      errors: [],
      applied: 0,
      ignored: 0,
      emitted: 0,
      queued: 0,
    };
    for (const item of queued) {
      const processed = this.processEvent(item.event, item.defaultSource, Date.now());
      if (processed.duplicate) {
        result.duplicates += 1;
        continue;
      }
      result.accepted += 1;
      if (processed.outcome) this.accumulate(result, processed.outcome);
    }
    return result;
  }

  discardPausedQueue(): number {
    const n = this.pauseQueue.length;
    this.pauseQueue.length = 0;
    return n;
  }

  /* --------------------------------- 接入 --------------------------------- */

  /**
   * 校验并处理一批原始事件（HTTP / MQTT / Redis / 模拟器共用）。
   * 单条校验错误不影响其他事件；返回幂等统计（accepted / duplicates / rejected / errors）。
   */
  ingest(rawEvents: unknown[], options: IngestOptions): IngestResult {
    if (rawEvents.length > MAX_EVENT_BATCH) {
      throw badRequest(`单批事件过多（${rawEvents.length} 条，最多 ${MAX_EVENT_BATCH} 条），请分批提交`);
    }
    const receivedMs = options.receivedMs ?? Date.now();
    const validated = validateEventInputs(rawEvents, receivedMs);
    const result: IngestResult = {
      accepted: 0,
      duplicates: 0,
      rejected: validated.errors.length,
      errors: validated.errors.map((e) => ({ ...e })),
      applied: 0,
      ignored: 0,
      emitted: 0,
      queued: 0,
    };

    if (this.pausedFlag) {
      for (const event of validated.valid) {
        if (this.pauseQueue.length >= MAX_PAUSE_QUEUE) {
          result.rejected += 1;
          result.errors.push({ index: event.index, eventId: event.eventId, reason: '链路暂停队列已满（5000 条），事件被拒绝' });
          continue;
        }
        this.pauseQueue.push({ event, defaultSource: options.defaultSource });
        result.accepted += 1;
        result.queued += 1;
      }
      return result;
    }

    for (const event of validated.valid) {
      const processed = this.processEvent(event, options.defaultSource, receivedMs);
      if (processed.duplicate) {
        result.duplicates += 1;
        continue;
      }
      result.accepted += 1;
      if (processed.outcome) this.accumulate(result, processed.outcome);
    }
    return result;
  }

  private accumulate(result: IngestResult, outcome: ProcessOutcome): void {
    result.emitted += outcome.messages.length;
    if (outcome.outcome === 'stale' || outcome.outcome === 'noop') result.ignored += 1;
    else result.applied += 1;
  }

  private recordAcceptedStat(event: NormalizedEvent, receivedMs: number): void {
    const now = receivedMs;
    this.stats.eventTimes.push(now);
    this.stats.lastEventAt = new Date(now).toISOString();
    const rawLatency = now - event.sourceTsMs;
    // 延迟只用于链路观测：负值按 0，异常大值（历史回放/补传）截断到 5s，避免污染均值。
    const latency = Math.min(5000, Math.max(0, rawLatency));
    this.stats.latencyEmaMs =
      this.stats.latencyEmaMs === null ? latency : this.stats.latencyEmaMs * 0.75 + latency * 0.25;
  }

  private processEvent(
    event: NormalizedEvent,
    defaultSource: EventSource,
    receivedMs: number,
  ): { duplicate: boolean; outcome: ProcessOutcome | null } {
    if (this.store.getProcessedEvent(event.eventId)) {
      this.stats.duplicatesDropped += 1;
      return { duplicate: true, outcome: null };
    }
    const nowMs = Date.now();
    let outcome: ProcessOutcome;
    try {
      outcome = this.store.transaction(() => this.applyEvent(event, defaultSource, receivedMs, nowMs));
    } catch (error) {
      // 状态机异常不应让单条坏数据拖垮整批：记录日志后把该条按 rejected 处理由调用方决定。
      // 这里选择重新抛出，由路由层返回 500，保证“已接受即已持久化”的语义不被破坏。
      throw error;
    }
    // 事务提交后再更新内存统计与广播（广播失败不影响已持久化的事实）。
    this.recordAcceptedStat(event, receivedMs);
    if (outcome.outcome === 'stale') this.stats.outOfOrderHandled += 1;
    for (const message of outcome.messages) this.publishDurable?.(message);
    return { duplicate: false, outcome };
  }

  /* ------------------------------ 状态机核心（事务内） --------------------- */

  private applyEvent(
    event: NormalizedEvent,
    defaultSource: EventSource,
    receivedMs: number,
    nowMs: number,
  ): ProcessOutcome {
    const store = this.store;
    const source = event.source ?? defaultSource;
    const nowIso = new Date(nowMs).toISOString();
    const eventIso = event.sourceTsIso;
    const keyMs = event.sourceTsMs;
    const keyEdge = event.edgeSeq;
    const wm = store.getDeviceWatermark(event.deviceId);
    const activeAny = store.getActiveAlarmByDevice(event.deviceId);
    const latestSame = store.getLatestAlarmByDeviceCode(event.deviceId, event.code);

    const olderThan = (ms: number, edge: number | null): boolean => cmpOrder(keyMs, keyEdge, ms, edge) < 0;
    const olderThanWatermark = wm !== null && olderThan(wm.lastMs, wm.lastEdge);

    const stale = (alarmId: string | null): ProcessOutcome => {
      this.recordProcessed(event, source, receivedMs, 'stale', alarmId, null);
      return { outcome: 'stale', alarmId, seq: null, messages: [] };
    };

    /* ------------------------------- raised ------------------------------- */
    if (event.state === 'raised') {
      // 1) 同 code 活跃 → 合并重复 raised
      if (activeAny && activeAny.code === event.code) {
        if (olderThan(activeAny.lastOrderMs, activeAny.lastOrderEdge)) return stale(activeAny.id);
        activeAny.repeatCount += 1;
        activeAny.eventId = event.eventId;
        activeAny.updatedAt = nowIso;
        activeAny.updatedMs = nowMs;
        activeAny.source = source;
        activeAny.sourceTs = eventIso;
        activeAny.sourceTsMs = keyMs;
        activeAny.edgeSeq = keyEdge;
        if (cmpOrder(keyMs, keyEdge, activeAny.lastOrderMs, activeAny.lastOrderEdge) > 0) {
          activeAny.lastOrderMs = keyMs;
          activeAny.lastOrderEdge = keyEdge ?? activeAny.lastOrderEdge;
        } else if (activeAny.lastOrderEdge === null && keyEdge !== null) {
          activeAny.lastOrderEdge = keyEdge;
        }
        this.bumpWatermark(event.deviceId, keyMs, keyEdge, nowMs);

        let seq: number | null = null;
        const messages: AlarmEventMessage[] = [];
        // updated 广播按 repeatMergeMs 做 leading-edge 合并：窗口内的重复只累计 repeatCount，不刷屏。
        if (nowMs - activeAny.lastBroadcastMs >= this.alarmCfg.repeatMergeMs) {
          seq = store.allocateSeq();
          activeAny.seq = seq;
          activeAny.lastBroadcastMs = nowMs;
          messages.push({ type: 'alarm', seq, ts: nowIso, op: 'updated', record: rowToRecord(activeAny) });
        }
        store.updateAlarm(activeAny);
        this.recordProcessed(event, source, receivedMs, 'merged', activeAny.id, seq);
        return { outcome: 'merged', alarmId: activeAny.id, seq, messages };
      }

      // 2) 乱序/迟到判定：早于设备水位或早于该 code 最近一次 clear 的 raised 一律忽略
      if (olderThanWatermark) return stale(activeAny?.id ?? latestSame?.id ?? null);
      if (
        latestSame &&
        latestSame.status === 'cleared' &&
        latestSame.clearedMs !== null &&
        olderThan(latestSame.clearedMs, latestSame.clearedEdgeSeq)
      ) {
        return stale(latestSame.id);
      }

      const messages: AlarmEventMessage[] = [];

      // 3) 设备当前有另一个 code 的活跃实例 → 旧实例以 cleared 结束（被新故障取代）
      if (activeAny) {
        const old = activeAny;
        const oldSeq = store.allocateSeq();
        old.status = 'cleared';
        old.clearedAt = eventIso;
        old.clearedMs = keyMs;
        old.clearedWallMs = nowMs;
        old.clearedEdgeSeq = keyEdge;
        old.updatedAt = nowIso;
        old.updatedMs = nowMs;
        old.lastOrderMs = keyMs;
        old.lastOrderEdge = keyEdge ?? old.lastOrderEdge;
        old.seq = oldSeq;
        old.lastBroadcastMs = nowMs;
        store.updateAlarm(old);
        messages.push({ type: 'alarm', seq: oldSeq, ts: nowIso, op: 'cleared', record: rowToRecord(old) });
      }

      // 4) 复燃：同 code 最近实例已 cleared，且处于 clearDebounceMs 墙钟窗口内 → 恢复原实例
      const canRestore =
        !activeAny &&
        latestSame !== null &&
        latestSame.status === 'cleared' &&
        latestSame.clearedWallMs !== null &&
        latestSame.clearedMs !== null &&
        nowMs - latestSame.clearedWallMs <= this.alarmCfg.clearDebounceMs &&
        cmpOrder(keyMs, keyEdge, latestSame.clearedMs, latestSame.clearedEdgeSeq) >= 0;

      if (canRestore && latestSame) {
        const row = latestSame;
        const seq = store.allocateSeq();
        row.eventId = event.eventId;
        row.status = 'active';
        row.updatedAt = nowIso;
        row.updatedMs = nowMs;
        row.clearedAt = null;
        row.clearedMs = null;
        row.clearedWallMs = null;
        row.clearedEdgeSeq = null;
        row.ackedAt = null;
        row.ackedMs = null;
        row.ackedBy = null;
        row.source = source;
        row.sourceTs = eventIso;
        row.sourceTsMs = keyMs;
        row.edgeSeq = keyEdge;
        row.repeatCount += 1;
        row.seq = seq;
        row.lastBroadcastMs = nowMs;
        row.lastOrderMs = keyMs;
        row.lastOrderEdge = keyEdge ?? row.lastOrderEdge;
        store.updateAlarm(row);
        this.bumpWatermark(event.deviceId, keyMs, keyEdge, nowMs);
        messages.push({ type: 'alarm', seq, ts: nowIso, op: 'restored', record: rowToRecord(row) });
        this.recordProcessed(event, source, receivedMs, 'restored', row.id, seq);
        return { outcome: 'restored', alarmId: row.id, seq, messages };
      }

      // 5) 新实例
      const { row, seq } = this.createInstance(event, source, nowMs, nowIso);
      this.bumpWatermark(event.deviceId, keyMs, keyEdge, nowMs);
      messages.push({ type: 'alarm', seq, ts: nowIso, op: 'raised', record: rowToRecord(row) });
      this.recordProcessed(event, source, receivedMs, 'raised', row.id, seq);
      return { outcome: 'raised', alarmId: row.id, seq, messages };
    }

    /* ------------------------------- cleared ------------------------------ */
    if (activeAny && activeAny.code === event.code) {
      if (olderThan(activeAny.lastOrderMs, activeAny.lastOrderEdge)) return stale(activeAny.id);
      const seq = store.allocateSeq();
      activeAny.status = 'cleared';
      activeAny.clearedAt = eventIso;
      activeAny.clearedMs = keyMs;
      activeAny.clearedWallMs = nowMs;
      activeAny.clearedEdgeSeq = keyEdge;
      activeAny.updatedAt = nowIso;
      activeAny.updatedMs = nowMs;
      activeAny.source = source;
      activeAny.sourceTs = eventIso;
      activeAny.sourceTsMs = keyMs;
      activeAny.edgeSeq = keyEdge;
      activeAny.lastOrderMs = keyMs;
      activeAny.lastOrderEdge = keyEdge ?? activeAny.lastOrderEdge;
      activeAny.seq = seq;
      activeAny.lastBroadcastMs = nowMs;
      store.updateAlarm(activeAny);
      this.bumpWatermark(event.deviceId, keyMs, keyEdge, nowMs);
      const messages: AlarmEventMessage[] = [
        { type: 'alarm', seq, ts: nowIso, op: 'cleared', record: rowToRecord(activeAny) },
      ];
      this.recordProcessed(event, source, receivedMs, 'cleared', activeAny.id, seq);
      return { outcome: 'cleared', alarmId: activeAny.id, seq, messages };
    }

    // 无同 code 活跃实例：no-op，但记住这次 clear 的时间水位（防止更早的 raised 迟到复活）
    this.bumpWatermark(event.deviceId, keyMs, keyEdge, nowMs);
    const relatedId = activeAny?.id ?? latestSame?.id ?? null;
    this.recordProcessed(event, source, receivedMs, 'noop', relatedId, null);
    return { outcome: 'noop', alarmId: relatedId, seq: null, messages: [] };
  }

  private createInstance(
    event: NormalizedEvent,
    source: EventSource,
    nowMs: number,
    nowIso: string,
  ): { row: AlarmRow; seq: number } {
    const enrich = this.catalog.enrich(event.deviceId, event.code, event.label);
    const seq = this.store.allocateSeq();
    const raisedMs = event.sourceTsMs;
    const row: AlarmRow = {
      id: randomUUID(),
      eventId: event.eventId,
      deviceId: event.deviceId,
      deviceName: enrich.deviceName,
      deviceType: enrich.deviceType,
      floor: enrich.floor,
      zone: enrich.zone,
      code: event.code,
      label: enrich.label,
      severity: enrich.severity,
      status: 'active',
      raisedAt: event.sourceTsIso,
      raisedMs,
      updatedAt: nowIso,
      updatedMs: nowMs,
      clearedAt: null,
      clearedMs: null,
      clearedWallMs: null,
      clearedEdgeSeq: null,
      ackedAt: null,
      ackedMs: null,
      ackedBy: null,
      source,
      sourceTs: event.sourceTsIso,
      sourceTsMs: raisedMs,
      advice: enrich.advice ?? null,
      location: enrich.location ?? null,
      repeatCount: 0,
      seq,
      edgeSeq: event.edgeSeq,
      lastOrderMs: raisedMs,
      lastOrderEdge: event.edgeSeq,
      lastBroadcastMs: nowMs,
    };
    this.store.insertAlarm(row);
    return { row, seq };
  }

  private recordProcessed(
    event: NormalizedEvent,
    source: EventSource,
    receivedMs: number,
    outcome: EventOutcome,
    alarmId: string | null,
    seq: number | null,
  ): void {
    this.store.insertProcessedEvent({
      eventId: event.eventId,
      deviceId: event.deviceId,
      code: event.code,
      state: event.state,
      source,
      sourceTsMs: event.sourceTsMs,
      edgeSeq: event.edgeSeq,
      receivedMs,
      outcome,
      alarmId,
      seq,
    });
  }

  /** 推进设备水位（仅当新键更大时）。 */
  private bumpWatermark(deviceId: string, ms: number, edge: number | null, nowMs: number): void {
    const wm = this.store.getDeviceWatermark(deviceId);
    if (!wm) {
      this.store.setDeviceWatermark(deviceId, ms, edge, nowMs);
      return;
    }
    const order = cmpOrder(ms, edge, wm.lastMs, wm.lastEdge);
    if (order > 0) this.store.setDeviceWatermark(deviceId, ms, edge, nowMs);
    else if (order === 0 && wm.lastEdge === null && edge !== null) {
      this.store.setDeviceWatermark(deviceId, wm.lastMs, edge, nowMs);
    }
  }

  /* ------------------------------- 控制面命令 ------------------------------ */

  private assertCommandsAllowed(): void {
    if (!this.alarmCfg.allowAck) {
      throw forbidden('当前配置不允许通过 REST 确认/复位告警（alarm.allowAck=false）');
    }
  }

  /** 确认告警：active → acknowledged；已确认则幂等返回；已恢复返回 409。写审计并广播。 */
  ack(id: string, input: CommandInput = {}): AlarmRecord {
    this.assertCommandsAllowed();
    const operator = sanitizeText(input.operator, 64) ?? '控制台';
    const note = sanitizeText(input.note, 500);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = this.store.transaction<CommandOutcome>(() => {
      const row = this.store.getAlarmById(id);
      if (!row) throw notFound(`告警不存在: ${id}`);
      if (row.status === 'cleared') throw conflict('告警已恢复，无法确认');
      if (row.status === 'acknowledged' || row.status === 'suppressed') {
        const auditId = this.store.addAudit({
          action: 'ack',
          alarmId: id,
          deviceId: row.deviceId,
          code: row.code,
          operator,
          note,
          detail: { noop: true, status: row.status },
          atMs: nowMs,
        });
        return { row, message: null, auditId };
      }
      const seq = this.store.allocateSeq();
      row.status = 'acknowledged';
      row.ackedAt = nowIso;
      row.ackedMs = nowMs;
      row.ackedBy = operator;
      row.updatedAt = nowIso;
      row.updatedMs = nowMs;
      row.seq = seq;
      row.lastBroadcastMs = nowMs;
      this.store.updateAlarm(row);
      const message: AlarmEventMessage = {
        type: 'alarm',
        seq,
        ts: nowIso,
        op: 'acknowledged',
        record: rowToRecord(row),
      };
      const auditId = this.store.addAudit({
        action: 'ack',
        alarmId: id,
        deviceId: row.deviceId,
        code: row.code,
        operator,
        note,
        detail: { status: 'acknowledged', seq },
        atMs: nowMs,
      });
      return { row, message, auditId };
    });

    const record = rowToRecord(outcome.row);
    if (outcome.message) {
      this.publishDurable?.(outcome.message);
      this.onCommand?.('ack', record);
    }
    return record;
  }

  /**
   * 人工复位：把实例标为 cleared、广播 cleared、写审计；并通知模拟器同步结束该故障。
   * 已恢复返回 409；不存在的告警返回 404。
   */
  clear(id: string, input: CommandInput = {}): AlarmRecord {
    this.assertCommandsAllowed();
    const operator = sanitizeText(input.operator, 64) ?? '控制台';
    const note = sanitizeText(input.note, 500);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = this.store.transaction<CommandOutcome>(() => {
      const row = this.store.getAlarmById(id);
      if (!row) throw notFound(`告警不存在: ${id}`);
      if (row.status === 'cleared') throw conflict('告警已恢复，无需重复复位');
      const seq = this.store.allocateSeq();
      row.status = 'cleared';
      row.clearedAt = nowIso;
      row.clearedMs = nowMs;
      row.clearedWallMs = nowMs;
      row.clearedEdgeSeq = null;
      row.updatedAt = nowIso;
      row.updatedMs = nowMs;
      row.seq = seq;
      row.lastBroadcastMs = nowMs;
      this.store.updateAlarm(row);
      const message: AlarmEventMessage = {
        type: 'alarm',
        seq,
        ts: nowIso,
        op: 'cleared',
        record: rowToRecord(row),
      };
      const auditId = this.store.addAudit({
        action: 'clear',
        alarmId: id,
        deviceId: row.deviceId,
        code: row.code,
        operator,
        note,
        detail: { status: 'cleared', seq, manual: true },
        atMs: nowMs,
      });
      return { row, message, auditId };
    });

    const record = rowToRecord(outcome.row);
    if (outcome.message) {
      this.publishDurable?.(outcome.message);
      this.onManualClear?.(outcome.row.deviceId, outcome.row.code);
      this.onCommand?.('clear', record);
    }
    return record;
  }

  /* --------------------------------- 维护 --------------------------------- */

  /** 直接执行保留期清理（启动时与定时调用）。 */
  prune(retentionDays: number, nowMs: number = Date.now()): { alarms: number; events: number; audits: number } {
    return this.store.prune(retentionDays, nowMs);
  }

  /** 供诊断/文档示例：当前时区下的“今日”起点。 */
  getDayStartMs(nowMs: number = Date.now()): number {
    return startOfDayMs(this.timezone, nowMs);
  }
}

export type { SiteConfig };
