/**
 * 网关边缘状态核心（与 PLC I/O 解耦，可单元测试）：
 *
 *  OutboxStore     —— SQLite 持久化 outbox + 边缘状态（edgeSeq、各设备当前 raisedCode/linkDown、PLC down 集合）。
 *                     事件先落库再上传，服务端 2xx 后才删除；进程重启后续传。
 *  EdgeEngine      —— alarmFlag 边沿检测（连续 N 次一致才确认，去抖）、alarmCode → 告警码映射、
 *                     同码去重、换码（先 cleared 旧码再 raised 新码）、心跳丢失/恢复与 PLC 通信丢失/恢复生成 LINK-001、
 *                     启动时 reassert 当前活动故障（消除重启基线盲区）。
 *  OutboxUploader  —— POST /api/ingest/events（x-edge-token）；失败按指数退避（500ms → 30s，带抖动）重试；
 *                     批量上传；成功/重复都删除 outbox 行（重复由服务端 eventId 幂等兜底）。
 *
 * eventId 由边缘生成（uuid）并持久化于 outbox；edgeSeq 单调递增并持久化；sourceTs 为边缘事件发生时间（ms）。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DevicesFile, EventSource, PlcsFile } from '../shared/protocol.js';
import { normalizeRawCode, toBool, type DeviceReading } from './s7-reader.js';

/* -------------------------------------------------------------------------- */
/*                                  类型                                      */
/* -------------------------------------------------------------------------- */

export interface EdgeEvent {
  eventId: string;
  deviceId: string;
  code: string;
  state: 'raised' | 'cleared';
  source: Extract<EventSource, 's7'>;
  sourceTs: number;
  edgeSeq: number;
  value?: string | number | boolean;
  label?: string;
}

export interface EdgeLogger {
  debug?(message: string, ...meta: unknown[]): void;
  info?(message: string, ...meta: unknown[]): void;
  warn?(message: string, ...meta: unknown[]): void;
  error?(message: string, ...meta: unknown[]): void;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function isValidEdgeSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/* -------------------------------------------------------------------------- */
/*                                OutboxStore                                 */
/* -------------------------------------------------------------------------- */

export interface OutboxRow {
  id: number;
  eventId: string;
  event: EdgeEvent;
  attempts: number;
  createdAt: number;
  nextAttemptAt: number;
  lastError: string | null;
}

const OUTBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(next_attempt_at, id);
CREATE TABLE IF NOT EXISTS edge_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export class OutboxStore {
  readonly dbPath: string;
  private db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec(OUTBOX_SCHEMA);
    } catch (error) {
      try {
        this.db.close();
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  /** 入队一条事件；eventId 重复时忽略（返回 false）。 */
  enqueue(event: EdgeEvent): boolean {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO outbox (event_id, payload, created_at, next_attempt_at) VALUES (?,?,?,0)')
      .run(event.eventId, JSON.stringify(event), event.sourceTs);
    return Number(result.changes) > 0;
  }

  /** 取出 next_attempt_at <= now 的待发送事件（按 id 升序，保持生成顺序）。 */
  dueEvents(nowMs: number, limit: number): OutboxRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, event_id AS eventId, payload, attempts, created_at AS createdAt,
                next_attempt_at AS nextAttemptAt, last_error AS lastError
         FROM outbox WHERE next_attempt_at <= ? ORDER BY id ASC LIMIT ?`,
      )
      .all(nowMs, Math.max(1, Math.floor(limit))) as unknown as Array<{
      id: number;
      eventId: string;
      payload: string;
      attempts: number;
      createdAt: number;
      nextAttemptAt: number;
      lastError: string | null;
    }>;
    const result: OutboxRow[] = [];
    const poisonIds: number[] = [];
    for (const row of rows) {
      try {
        const event = JSON.parse(row.payload) as EdgeEvent;
        if (!event || typeof event.eventId !== 'string' || typeof event.deviceId !== 'string') throw new Error('payload 缺少字段');
        result.push({
          id: Number(row.id),
          eventId: row.eventId,
          event,
          attempts: Number(row.attempts),
          createdAt: Number(row.createdAt),
          nextAttemptAt: Number(row.nextAttemptAt),
          lastError: row.lastError,
        });
      } catch {
        poisonIds.push(Number(row.id));
      }
    }
    if (poisonIds.length > 0) {
      // 损坏的 outbox 行无法重试：删除以免阻塞队列（极罕见，仅防御）。
      this.transaction(() => {
        for (const id of poisonIds) this.db.prepare('DELETE FROM outbox WHERE id = ?').run(id);
      });
    }
    return result;
  }

  markSent(ids: number[]): void {
    if (ids.length === 0) return;
    this.transaction(() => {
      const stmt = this.db.prepare('DELETE FROM outbox WHERE id = ?');
      for (const id of ids) stmt.run(id);
    });
  }

  /** 发送失败：attempts+1，按指数退避（base * 2^(attempts-1)，上限 max）加少量抖动。 */
  markFailed(ids: number[], nowMs: number, error: string, baseBackoffMs = 500, maxBackoffMs = 30_000): void {
    if (ids.length === 0) return;
    this.transaction(() => {
      const select = this.db.prepare('SELECT attempts FROM outbox WHERE id = ?');
      const update = this.db.prepare('UPDATE outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?');
      for (const id of ids) {
        const row = select.get(id) as { attempts: number } | undefined;
        if (!row) continue;
        const attempts = Number(row.attempts) + 1;
        const exp = Math.min(attempts - 1, 10);
        const delay = Math.min(maxBackoffMs, baseBackoffMs * 2 ** exp);
        const jitter = Math.floor(Math.random() * Math.min(250, Math.max(20, delay * 0.15)));
        update.run(attempts, nowMs + delay + jitter, error.slice(0, 500), id);
      }
    });
  }

  pendingCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number };
    return Number(row.n);
  }

  /** 调试/测试：查看待发送行（不改变状态）。 */
  peek(limit = 20): OutboxRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, event_id AS eventId, payload, attempts, created_at AS createdAt,
                next_attempt_at AS nextAttemptAt, last_error AS lastError
         FROM outbox ORDER BY id ASC LIMIT ?`,
      )
      .all(limit) as unknown as Array<{
      id: number;
      eventId: string;
      payload: string;
      attempts: number;
      createdAt: number;
      nextAttemptAt: number;
      lastError: string | null;
    }>;
    return rows.map((row) => ({
      id: Number(row.id),
      eventId: row.eventId,
      event: JSON.parse(row.payload) as EdgeEvent,
      attempts: Number(row.attempts),
      createdAt: Number(row.createdAt),
      nextAttemptAt: Number(row.nextAttemptAt),
      lastError: row.lastError,
    }));
  }

  getState(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM edge_state WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setState(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO edge_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      /* ignore */
    }
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                                 EdgeEngine                                 */
/* -------------------------------------------------------------------------- */

export interface DeviceRuntimeState {
  raisedCode: string | null;
  linkDown: boolean;
  pendingKey: string | null;
  pendingCount: number;
  lastHeartbeatAt: number | null;
}

interface PersistedEdgeState {
  version: 1;
  edgeSeq: number;
  plcDown: string[];
  devices: Record<string, { raisedCode: string | null; linkDown: boolean }>;
}

export interface EdgeEngineOptions {
  store: OutboxStore;
  plcs: PlcsFile;
  devices: DevicesFile;
  /** 去抖：同一 (flag,code) 连续出现多少次轮询才确认；默认 2。 */
  debouncePolls?: number;
  /** 心跳点位连续多久未读到 true 视为链路丢失；默认 3000ms。 */
  heartbeatTimeoutMs?: number;
  logger?: EdgeLogger;
  /** 启动时间（默认 Date.now；测试可注入）。 */
  startAtMs?: number;
  /**
   * 未命中告警字典时的兜底编码生成器（返回 undefined 则用 ALM-<raw>）。
   * 整块采集的输送机原始 abnormalCode 是数字，若直接 ALM-<raw> 会与堆垛机数字码
   * 在服务端全局 codeIndex 里撞车，因此输送机返回 `CONV-<raw>` 前缀。
   */
  fallbackCode?: (deviceId: string, raw: string) => string | undefined;
}

export const LINK_LOSS_CODE = 'LINK-001';

export class EdgeEngine {
  private readonly store: OutboxStore;
  private readonly meta = new Map<string, { plcId: string; hasHeartbeat: boolean }>();
  private readonly codeMaps = new Map<string, Map<string, string>>();
  private readonly state = new Map<string, DeviceRuntimeState>();
  private readonly plcDown = new Set<string>();
  private readonly debouncePolls: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly logger: EdgeLogger;
  private readonly fallbackCode?: (deviceId: string, raw: string) => string | undefined;
  private seq: number;

  constructor(options: EdgeEngineOptions) {
    this.store = options.store;
    this.debouncePolls = Math.max(1, Math.floor(options.debouncePolls ?? 2));
    this.heartbeatTimeoutMs = Math.max(100, Math.floor(options.heartbeatTimeoutMs ?? 3000));
    this.logger = options.logger ?? {};
    this.fallbackCode = options.fallbackCode;
    this.seq = 0;
    const startAt = options.startAtMs ?? Date.now();

    // 设备 → PLC / 是否有心跳点位
    for (const plc of options.plcs.plcs) {
      for (const device of plc.devices) {
        this.meta.set(device.id, { plcId: plc.id, hasHeartbeat: typeof device.tags?.heartbeat === 'string' && device.tags.heartbeat.trim() !== '' });
        this.state.set(device.id, {
          raisedCode: null,
          linkDown: false,
          pendingKey: null,
          pendingCount: 0,
          lastHeartbeatAt: startAt,
        });
      }
    }

    // alarmCode 映射：device → profile（device.profile ?? device.type）→ {s7Value/code → code}
    const deviceById = new Map(options.devices.devices.map((d) => [d.id, d]));
    for (const plc of options.plcs.plcs) {
      for (const pcDevice of plc.devices) {
        const device = deviceById.get(pcDevice.id);
        const map = new Map<string, string>();
        const profileName = device?.profile ?? device?.type;
        const items =
          (profileName ? options.devices.alarmProfiles[profileName] : undefined) ??
          (device ? options.devices.alarmProfiles[device.type] : undefined) ??
          [];
        for (const item of items) {
          if (item.s7Value !== undefined && item.s7Value !== null && String(item.s7Value).trim() !== '') {
            map.set(String(item.s7Value).trim(), item.code);
          }
          map.set(String(item.code).trim(), item.code);
        }
        this.codeMaps.set(pcDevice.id, map);
      }
    }

    // 恢复持久化的 edgeSeq / 设备状态 / PLC down
    let restoredLinkDown: string[] = [];
    const raw = this.store.getState('engine');
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<PersistedEdgeState>;
        if (isValidEdgeSeq(parsed.edgeSeq)) this.seq = parsed.edgeSeq;
        if (Array.isArray(parsed.plcDown)) for (const id of parsed.plcDown) if (typeof id === 'string') this.plcDown.add(id);
        if (parsed.devices && typeof parsed.devices === 'object') {
          for (const [deviceId, saved] of Object.entries(parsed.devices)) {
            const st = this.state.get(deviceId);
            if (!st || !saved || typeof saved !== 'object') continue;
            st.raisedCode = typeof saved.raisedCode === 'string' && saved.raisedCode !== '' ? saved.raisedCode : null;
            st.linkDown = saved.linkDown === true;
            if (st.linkDown) restoredLinkDown.push(deviceId);
          }
        }
      } catch (error) {
        this.logger.warn?.(`边缘状态持久化数据损坏，按全新状态启动: ${errorText(error)}`);
        this.seq = 0;
        this.plcDown.clear();
        for (const st of this.state.values()) {
          st.raisedCode = null;
          st.linkDown = false;
        }
        restoredLinkDown = [];
      }
    }
    // 重启时仍处于 linkDown（且不是 PLC 级 down）的设备：让心跳判定先保持 down，直到真正读到心跳 true 再恢复，
    // 避免“服务端仍挂着旧 LINK-001，而网关重启后误以为已恢复”的悬挂。
    for (const deviceId of restoredLinkDown) {
      const meta = this.meta.get(deviceId);
      const st = this.state.get(deviceId);
      if (!st || !meta) continue;
      if (meta.hasHeartbeat && !this.plcDown.has(meta.plcId)) {
        st.lastHeartbeatAt = startAt - this.heartbeatTimeoutMs - 1;
      }
    }
  }

  get edgeSeq(): number {
    return this.seq;
  }

  getDeviceState(deviceId: string): DeviceRuntimeState | undefined {
    return this.state.get(deviceId);
  }

  /** 当前仍处于异常/链路丢失状态的设备（调试用）。 */
  pendingFaults(): Array<{ deviceId: string; code: string; kind: 'alarm' | 'link' }> {
    const faults: Array<{ deviceId: string; code: string; kind: 'alarm' | 'link' }> = [];
    for (const [deviceId, st] of this.state) {
      if (st.linkDown) faults.push({ deviceId, code: LINK_LOSS_CODE, kind: 'link' });
      else if (st.raisedCode) faults.push({ deviceId, code: st.raisedCode, kind: 'alarm' });
    }
    return faults;
  }

  private persistState(): void {
    const devices: Record<string, { raisedCode: string | null; linkDown: boolean }> = {};
    for (const [deviceId, st] of this.state) devices[deviceId] = { raisedCode: st.raisedCode, linkDown: st.linkDown };
    const snapshot: PersistedEdgeState = {
      version: 1,
      edgeSeq: this.seq,
      plcDown: [...this.plcDown],
      devices,
    };
    this.store.setState('engine', JSON.stringify(snapshot));
  }

  private pushEvent(
    out: EdgeEvent[],
    deviceId: string,
    code: string,
    state: 'raised' | 'cleared',
    nowMs: number,
    value?: string | number | boolean,
  ): EdgeEvent {
    this.seq += 1;
    const event: EdgeEvent = {
      eventId: randomUUID(),
      deviceId,
      code,
      state,
      source: 's7',
      sourceTs: nowMs,
      edgeSeq: this.seq,
    };
    if (value !== undefined) event.value = value;
    out.push(event);
    this.store.enqueue(event);
    return event;
  }

  /**
   * 启动时重新声明当前活动故障：为持久化状态中仍 raised / linkDown 的设备生成新的 raised 事件。
   *  - 服务端状态完好 → 同设备同码合并 repeatCount（幂等、不产生新实例）；
   *  - 服务端数据丢失/换库 → 重新建立告警实例，消除“重启基线盲区”。
   */
  reassertOnStartup(nowMs: number): EdgeEvent[] {
    return this.store.transaction(() => {
      const out: EdgeEvent[] = [];
      for (const [deviceId, st] of this.state) {
        if (st.linkDown) this.pushEvent(out, deviceId, LINK_LOSS_CODE, 'raised', nowMs, 'reassert');
        else if (st.raisedCode) this.pushEvent(out, deviceId, st.raisedCode, 'raised', nowMs, 'reassert');
      }
      if (out.length > 0) {
        this.persistState();
        this.logger.info?.(`重启后重新声明 ${out.length} 条仍未恢复的故障（消除基线盲区）`);
      }
      return out;
    });
  }

  /** alarmCode 原始值 → 告警码：优先 profile 的 s7Value/code 映射；未知则 ALM-<value>；空值 ALM-UNKNOWN。 */
  resolveAlarmCode(deviceId: string, rawCode: unknown): string {
    const raw = normalizeRawCode(rawCode);
    if (raw === '') return 'ALM-UNKNOWN';
    const mapped = this.codeMaps.get(deviceId)?.get(raw);
    if (mapped) return mapped;
    const fallback = this.fallbackCode?.(deviceId, raw);
    if (fallback) return fallback.slice(0, 64);
    return `ALM-${raw}`.slice(0, 64);
  }

  private applyReading(out: EdgeEvent[], reading: DeviceReading, nowMs: number): void {
    const st = this.state.get(reading.deviceId);
    if (!st) return;
    if (reading.heartbeatRaw !== undefined) {
      if (toBool(reading.heartbeatRaw, false)) st.lastHeartbeatAt = nowMs;
    }
    // 链路 down 期间忽略告警位（恢复后重新读 flag 并经去抖再 raised）；心率仍在上面更新。
    if (st.linkDown) return;
    if (reading.flagRaw === undefined) return;
    const flag = toBool(reading.flagRaw, false);
    const code = flag ? this.resolveAlarmCode(reading.deviceId, reading.codeRaw) : null;
    const targetKey = flag ? `R:${code}` : 'C';
    if (st.pendingKey !== targetKey) {
      st.pendingKey = targetKey;
      st.pendingCount = 1;
    } else if (st.pendingCount < this.debouncePolls) {
      st.pendingCount += 1;
    }
    if (st.pendingCount < this.debouncePolls) return;

    if (flag && code) {
      const value = reading.codeRaw !== undefined ? normalizeRawCode(reading.codeRaw) || 1 : 1;
      if (st.raisedCode === null) {
        this.pushEvent(out, reading.deviceId, code, 'raised', nowMs, value);
        st.raisedCode = code;
      } else if (st.raisedCode !== code) {
        // 告警码切换：先 cleared 旧码，再 raised 新码（两个事件、连续 edgeSeq）
        const oldCode = st.raisedCode;
        this.pushEvent(out, reading.deviceId, oldCode, 'cleared', nowMs, 0);
        this.pushEvent(out, reading.deviceId, code, 'raised', nowMs, value);
        st.raisedCode = code;
      }
    } else if (!flag) {
      if (st.raisedCode !== null) {
        const oldCode = st.raisedCode;
        this.pushEvent(out, reading.deviceId, oldCode, 'cleared', nowMs, 0);
        st.raisedCode = null;
      }
    }
  }

  /** 批量处理一台 PLC 的本次轮询读数（单事务：去抖/边沿 + outbox 入队 + 状态持久化）。 */
  ingestReadings(readings: DeviceReading[], nowMs: number): EdgeEvent[] {
    return this.store.transaction(() => {
      const out: EdgeEvent[] = [];
      for (const reading of readings) this.applyReading(out, reading, nowMs);
      if (out.length > 0) this.persistState();
      return out;
    });
  }

  /** 单设备读数（单测/脚本用）。 */
  ingestReading(deviceId: string, reading: Omit<DeviceReading, 'deviceId'>, nowMs: number): EdgeEvent[] {
    return this.ingestReadings([{ ...reading, deviceId }], nowMs);
  }

  private evaluateLinksInTx(out: EdgeEvent[], nowMs: number): void {
    for (const [deviceId, meta] of this.meta) {
      const st = this.state.get(deviceId);
      if (!st) continue;
      const heartbeatStale =
        meta.hasHeartbeat && st.lastHeartbeatAt !== null && nowMs - st.lastHeartbeatAt > this.heartbeatTimeoutMs;
      const down = this.plcDown.has(meta.plcId) || heartbeatStale;
      if (down === st.linkDown) continue;
      if (down) {
        st.linkDown = true;
        st.raisedCode = null;
        st.pendingKey = null;
        st.pendingCount = 0;
        this.pushEvent(out, deviceId, LINK_LOSS_CODE, 'raised', nowMs, 'heartbeat_lost');
      } else {
        st.linkDown = false;
        this.pushEvent(out, deviceId, LINK_LOSS_CODE, 'cleared', nowMs, 'heartbeat_restored');
      }
    }
  }

  /** 评估心跳/PLC 状态（由上层每次轮询后或定时调用）。 */
  evaluateLinks(nowMs: number): EdgeEvent[] {
    return this.store.transaction(() => {
      const out: EdgeEvent[] = [];
      this.evaluateLinksInTx(out, nowMs);
      if (out.length > 0) this.persistState();
      return out;
    });
  }

  /** 标记某台 PLC 通信正常/丢失；PLC 下设备产生 LINK-001 raised/cleared。 */
  setPlcDown(plcId: string, down: boolean, nowMs: number): EdgeEvent[] {
    return this.store.transaction(() => {
      if (down) this.plcDown.add(plcId);
      else this.plcDown.delete(plcId);
      const out: EdgeEvent[] = [];
      this.evaluateLinksInTx(out, nowMs);
      if (out.length > 0) this.persistState();
      return out;
    });
  }

  /** 当前 PLC down 集合（调试/测试）。 */
  downPlcs(): string[] {
    return [...this.plcDown];
  }
}

/* -------------------------------------------------------------------------- */
/*                               OutboxUploader                               */
/* -------------------------------------------------------------------------- */

export interface UploaderStats {
  sent: number;
  failed: number;
  batches: number;
  duplicates: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export interface OutboxUploaderOptions {
  store: OutboxStore;
  /** 后端地址，如 http://127.0.0.1:8787（末尾 / 自动去除）。 */
  backendUrl: string;
  token: string;
  logger?: EdgeLogger;
  batchSize?: number;
  requestTimeoutMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
}

interface IngestEnvelope {
  code?: number;
  msg?: string;
  data?: { accepted?: number; duplicates?: number; rejected?: number; errors?: unknown[] };
}

export class OutboxUploader {
  readonly stats: UploaderStats = {
    sent: 0,
    failed: 0,
    batches: 0,
    duplicates: 0,
    lastError: null,
    lastSuccessAt: null,
  };
  private readonly store: OutboxStore;
  private readonly url: string;
  private readonly token: string;
  private readonly logger: EdgeLogger;
  private readonly batchSize: number;
  private readonly requestTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly intervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<{ sent: number; failed: boolean }> | null = null;
  private stopping = false;

  constructor(options: OutboxUploaderOptions) {
    this.store = options.store;
    this.url = `${options.backendUrl.replace(/\/+$/, '')}/api/ingest/events`;
    this.token = options.token;
    this.logger = options.logger ?? {};
    this.batchSize = Math.max(1, options.batchSize ?? 100);
    this.requestTimeoutMs = Math.max(500, options.requestTimeoutMs ?? 8000);
    this.baseBackoffMs = Math.max(50, options.baseBackoffMs ?? 500);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 30_000);
    this.intervalMs = Math.max(100, options.intervalMs ?? 500);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => this.kick(), this.intervalMs);
    // 注意：这里刻意不 unref —— 网关没有 HTTP server，需由该定时器保持事件循环存活；
    // stop() 会清理它（测试/脚本也会显式 stop）。
    this.kick();
  }

  /** 立即尝试上传当前到期事件（不等待定时器）；并发安全（已有 flush 时复用）。 */
  kick(): void {
    if (this.stopping) return;
    void this.flush().catch((error) => {
      this.logger.warn?.(`Outbox flush 异常: ${errorText(error)}`);
    });
  }

  flush(): Promise<{ sent: number; failed: boolean }> {
    if (this.flushing) return this.flushing;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async doFlush(): Promise<{ sent: number; failed: boolean }> {
    let sent = 0;
    let failed = false;
    for (;;) {
      if (this.stopping) break;
      const due = this.store.dueEvents(Date.now(), this.batchSize);
      if (due.length === 0) break;
      try {
        const response = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-edge-token': this.token,
          },
          body: JSON.stringify({ events: due.map((row) => row.event) }),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        const text = await response.text();
        let body: IngestEnvelope | null = null;
        try {
          body = JSON.parse(text) as IngestEnvelope;
        } catch {
          body = null;
        }
        if (!response.ok || !body || body.code !== 200 || !body.data) {
          throw new Error(`HTTP ${response.status}: ${text.slice(0, 200) || response.statusText}`);
        }
        // 服务端 200 即视为已持久化处理（含重复/部分拒绝）；删除 outbox 行，避免无限重试。
        this.store.markSent(due.map((row) => row.id));
        const accepted = Number(body.data.accepted ?? 0);
        const duplicates = Number(body.data.duplicates ?? 0);
        const rejected = Number(body.data.rejected ?? 0);
        sent += due.length;
        this.stats.sent += due.length;
        this.stats.batches += 1;
        this.stats.duplicates += duplicates;
        this.stats.lastError = null;
        this.stats.lastSuccessAt = new Date().toISOString();
        this.logger.debug?.(`outbox 上传成功: 本批 ${due.length} 条 (accepted=${accepted}, duplicates=${duplicates}, rejected=${rejected})`);
        if (rejected > 0) {
          this.logger.warn?.(`服务端拒绝 ${rejected} 条边缘事件（已从 outbox 移除）: ${JSON.stringify(body.data.errors?.slice(0, 2) ?? [])}`);
        }
        // 继续循环：可能还有到期事件
      } catch (error) {
        failed = true;
        this.stats.failed += 1;
        const message = errorText(error);
        this.stats.lastError = message;
        this.store.markFailed(due.map((row) => row.id), Date.now(), message, this.baseBackoffMs, this.maxBackoffMs);
        this.logger.warn?.(
          `outbox 上传失败（${due.length} 条，稍后指数退避重试；当前待发 ${this.store.pendingCount()} 条）: ${message}`,
        );
        break;
      }
    }
    return { sent, failed };
  }

  pending(): number {
    return this.store.pendingCount();
  }

  /** 停止定时器并等待在途请求（最多约 2s，不阻塞进程退出）。 */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.flushing) {
      await Promise.race([this.flushing.catch(() => undefined), sleep(2000)]);
    }
  }
}
