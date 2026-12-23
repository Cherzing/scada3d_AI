/**
 * 演练控制器：统一处理 POST /api/demo/scenario。
 *
 * action 一览（均仅在 site.demo=true 或 source.mode=simulator 时可用，见路由层守卫）：
 *  - trigger        注入一条 raised（scenarioId 或 deviceId+code；都不给则自动挑场景）
 *  - clear          以 cleared 事件结束一条活跃告警（scenarioId / deviceId+code / 默认最近一条活跃）
 *  - burst          连续注入至多 6 条（验证并发、乱序、背压）
 *  - reset          清空全部活跃告警与定时器、恢复链路、丢弃暂停队列、重新开始渐进演练
 *  - pause-link     暂停事件消费：之后的事件进入内存待消费队列，不更新状态/不广播 alarm
 *  - resume-link    恢复消费：按 FIFO 排空队列并广播积压的 alarm 消息
 *  - replay         重放最近一条已处理事件（同 eventId）→ duplicates=1，不改变状态
 *  - duplicate      用当前活跃告警的 raised 事件原样重发（同 eventId）→ duplicates=1
 *  - out-of-order   给当前活跃告警发送一条 sourceTs 早 10s 的“迟到 raised”（新 eventId）→ 被乱序忽略
 *
 * 说明：pause-link 期间 replay/duplicate/out-of-order 的幂等/乱序判定会延后到 resume-link 排空时生效。
 */
import { randomUUID } from 'node:crypto';
import type { AlarmRecord, EventSource } from '../shared/protocol.js';
import type { AlarmService, IngestResult } from './alarm-service.js';
import { badRequest, conflict } from './errors.js';
import type { Logger } from './logger.js';
import type { DemoEventKind } from './protocol-types.js';
import type { Simulator } from './simulator.js';

export const DEMO_ACTIONS = [
  'trigger',
  'clear',
  'burst',
  'reset',
  'pause-link',
  'resume-link',
  'replay',
  'duplicate',
  'out-of-order',
] as const;

export type DemoAction = (typeof DEMO_ACTIONS)[number];

export interface DemoBody {
  action?: unknown;
  deviceId?: unknown;
  code?: unknown;
  scenarioId?: unknown;
  operator?: unknown;
  note?: unknown;
  count?: unknown;
}

export interface DemoDeps {
  service: AlarmService;
  simulator: Simulator;
  getConfig: () => unknown;
  logger: Logger;
  emitDemo: (kind: DemoEventKind, detail?: string) => void;
  broadcastMetrics: () => void;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

export class DemoController {
  private readonly service: AlarmService;
  private readonly simulator: Simulator;
  private readonly logger: Logger;
  private readonly emitDemo: (kind: DemoEventKind, detail?: string) => void;
  private readonly broadcastMetrics: () => void;

  constructor(deps: DemoDeps) {
    this.service = deps.service;
    this.simulator = deps.simulator;
    this.logger = deps.logger;
    this.emitDemo = deps.emitDemo;
    this.broadcastMetrics = deps.broadcastMetrics;
  }

  handle(body: DemoBody): Record<string, unknown> {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw badRequest('请求体必须为 JSON 对象，例如 {"action":"trigger"}');
    }
    const action = body.action;
    if (typeof action !== 'string' || !(DEMO_ACTIONS as readonly string[]).includes(action)) {
      throw badRequest(`action 非法，可选值: ${DEMO_ACTIONS.join(' | ')}`);
    }
    const common = {
      deviceId: optionalString(body.deviceId),
      code: optionalString(body.code),
      scenarioId: optionalString(body.scenarioId),
      operator: optionalString(body.operator),
      note: optionalString(body.note),
    };

    switch (action as DemoAction) {
      case 'trigger':
        return this.simulator.trigger(common) as unknown as Record<string, unknown>;
      case 'clear':
        return this.simulator.clear(common) as unknown as Record<string, unknown>;
      case 'burst': {
        const count = typeof body.count === 'number' && Number.isFinite(body.count) ? body.count : undefined;
        return this.simulator.burst({ ...common, count }) as unknown as Record<string, unknown>;
      }
      case 'reset':
        return this.simulator.reset(common) as unknown as Record<string, unknown>;
      case 'pause-link':
        return this.pauseLink(common.operator, common.note);
      case 'resume-link':
        return this.resumeLink(common.operator, common.note);
      case 'replay':
        return this.replay(common.operator, common.note);
      case 'duplicate':
        return this.duplicate(common.operator, common.note);
      case 'out-of-order':
        return this.outOfOrder(common.operator, common.note);
      default:
        throw badRequest(`action 非法: ${String(action)}`);
    }
  }

  private audit(action: string, detail: unknown, operator = '演练控制台', note?: string): void {
    this.service.getStore().addAudit({
      action,
      operator: operator ?? '演练控制台',
      note: note ?? null,
      detail,
      atMs: Date.now(),
    });
  }

  /* ------------------------------ link 演示 ------------------------------- */

  private pauseLink(operator: string | undefined, note: string | undefined): Record<string, unknown> {
    if (this.service.paused) {
      return { action: 'pause-link', paused: true, alreadyPaused: true, queued: this.service.pausedQueueLength };
    }
    this.service.setPaused(true);
    this.emitDemo('link.paused', '事件消费已暂停：新事件进入待消费队列（上限 5000），状态暂不更新');
    this.audit('demo.pause-link', { paused: true }, operator, note);
    this.broadcastMetrics();
    return { action: 'pause-link', paused: true, alreadyPaused: false, queued: 0 };
  }

  private resumeLink(operator: string | undefined, note: string | undefined): Record<string, unknown> {
    if (!this.service.paused) {
      return { action: 'resume-link', paused: false, alreadyPaused: true, drained: emptyIngestResult() };
    }
    this.service.setPaused(false);
    let drained: IngestResult;
    try {
      drained = this.service.drainPausedQueue();
    } catch (error) {
      // 排空异常：保持可继续重试的状态由后续人工处理；记录日志并回滚到暂停态。
      this.service.setPaused(true);
      this.logger.error('resume-link 排空暂停队列失败', error instanceof Error ? error.message : error);
      throw error;
    }
    this.emitDemo(
      'link.resumed',
      `恢复消费：排空积压事件 ${drained.accepted + drained.duplicates} 条（applied=${drained.applied}, ignored=${drained.ignored}, duplicates=${drained.duplicates}）`,
    );
    this.audit('demo.resume-link', { paused: false, drained }, operator, note);
    this.broadcastMetrics();
    return { action: 'resume-link', paused: false, alreadyPaused: false, drained };
  }

  /* ------------------------------ 幂等 / 乱序演示 -------------------------- */

  private ensureActiveTarget(note: string): AlarmRecord | null {
    const active = this.service.listRecords({ status: 'active', limit: 1 })[0];
    if (active) return active;
    try {
      const triggered = this.simulator.trigger({ operator: '演练控制台', note });
      return triggered.record;
    } catch (error) {
      this.logger.warn('为幂等/乱序演练自动注入告警失败', error instanceof Error ? error.message : error);
      return null;
    }
  }

  /** 重放最近一条已处理事件（相同 eventId）→ 服务端按幂等丢弃，duplicates=1。 */
  private replay(operator: string | undefined, note: string | undefined): Record<string, unknown> {
    const store = this.service.getStore();
    let last = store.getLastProcessedEvent();
    if (!last) {
      this.simulator.trigger({ operator: '演练控制台', note: '为 replay 演示注入初始事件' });
      last = store.getLastProcessedEvent();
    }
    if (!last) throw conflict('暂无已处理事件可供重放');
    const raw: Record<string, unknown> = {
      eventId: last.eventId,
      deviceId: last.deviceId,
      code: last.code,
      state: last.state,
      source: last.source,
    };
    if (last.sourceTsMs !== null) raw.sourceTs = last.sourceTsMs;
    if (last.edgeSeq !== null) raw.edgeSeq = last.edgeSeq;
    const ingest = this.service.ingest([raw], { defaultSource: last.source as EventSource });
    this.audit('demo.replay', { eventId: last.eventId, duplicates: ingest.duplicates, queued: ingest.queued }, operator, note);
    this.broadcastMetrics();
    return {
      action: 'replay',
      eventId: last.eventId,
      deviceId: last.deviceId,
      code: last.code,
      state: last.state,
      duplicates: ingest.duplicates,
      queued: ingest.queued > 0,
      deduplicated: ingest.duplicates === 1,
      result: ingest,
    };
  }

  /** 重发当前活跃告警的 raised 事件（相同 eventId）→ 幂等去重，repeatCount 不变。 */
  private duplicate(operator: string | undefined, note: string | undefined): Record<string, unknown> {
    const target = this.ensureActiveTarget('为 duplicate 演示注入告警');
    if (!target) throw conflict('没有活跃告警可供 duplicate 演示（可能链路暂停或无可注入场景）');
    const raw: Record<string, unknown> = {
      eventId: target.eventId,
      deviceId: target.deviceId,
      code: target.code,
      state: 'raised',
      source: target.source,
    };
    if (target.sourceTs !== undefined) raw.sourceTs = target.sourceTs;
    if (target.seq !== undefined) {
      /* 不携带 seq 作为 edgeSeq；target.seq 是服务端全局序号，不是边缘序号 */
    }
    const ingest = this.service.ingest([raw], { defaultSource: target.source });
    const after = this.service.getRecordById(target.id);
    this.audit(
      'demo.duplicate',
      { alarmId: target.id, eventId: target.eventId, duplicates: ingest.duplicates, queued: ingest.queued },
      operator,
      note,
    );
    this.broadcastMetrics();
    return {
      action: 'duplicate',
      alarmId: target.id,
      eventId: target.eventId,
      duplicates: ingest.duplicates,
      queued: ingest.queued > 0,
      deduplicated: ingest.duplicates === 1,
      repeatCountBefore: target.repeatCount,
      repeatCountAfter: after?.repeatCount ?? null,
      unchanged: after !== null && after.id === target.id && after.repeatCount === target.repeatCount,
      result: ingest,
    };
  }

  /** 给活跃告警发送一条 sourceTs 早 10s 的迟到 raised（新 eventId）→ 被乱序/水位判定忽略。 */
  private outOfOrder(operator: string | undefined, note: string | undefined): Record<string, unknown> {
    const target = this.ensureActiveTarget('为 out-of-order 演示注入告警');
    if (!target) throw conflict('没有活跃告警可供 out-of-order 演示（可能链路暂停或无可注入场景）');
    const raisedMs = Date.parse(target.raisedAt);
    const baseMs = Number.isFinite(raisedMs) ? raisedMs : Date.now();
    const staleTs = Math.max(1, baseMs - 10_000);
    const eventId = randomUUID();
    const raw: Record<string, unknown> = {
      eventId,
      deviceId: target.deviceId,
      code: target.code,
      state: 'raised',
      source: 'simulator',
      sourceTs: staleTs,
    };
    if (typeof target.sourceTs === 'string') {
      /* 保留新事件自身的时间戳（迟到），不使用 record.sourceTs */
    }
    const ingest = this.service.ingest([raw], { defaultSource: 'simulator' });
    const after = this.service.getRecordById(target.id);
    const unchanged =
      after !== null &&
      after.id === target.id &&
      after.repeatCount === target.repeatCount &&
      after.updatedAt === target.updatedAt;
    const ignored = ingest.ignored === 1 && ingest.applied === 0;
    this.audit(
      'demo.out-of-order',
      { alarmId: target.id, staleEventId: eventId, staleSourceTs: staleTs, ignored, queued: ingest.queued },
      operator,
      note,
    );
    this.broadcastMetrics();
    return {
      action: 'out-of-order',
      alarmId: target.id,
      staleEventId: eventId,
      staleSourceTs: new Date(staleTs).toISOString(),
      queued: ingest.queued > 0,
      ignored,
      applied: ingest.applied,
      repeatCountBefore: target.repeatCount,
      repeatCountAfter: after?.repeatCount ?? null,
      unchanged,
      result: ingest,
    };
  }
}

function emptyIngestResult(): IngestResult {
  return { accepted: 0, duplicates: 0, rejected: 0, errors: [], applied: 0, ignored: 0, emitted: 0, queued: 0 };
}
