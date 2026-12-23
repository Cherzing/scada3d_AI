/**
 * SQLite 事实库（Node 24 内置 node:sqlite，WAL）。
 *
 * 表：
 *  - meta               ：seq、epoch、schema_version 等元数据（重启后延续序号与数据纪元）
 *  - alarms             ：告警实例事实表；活跃与已恢复（历史）共用，cleared 后保留
 *  - processed_events   ：inbox（已处理 eventId），eventId 主键保证严格幂等
 *  - device_watermarks  ：每台设备已接受事件的最大 (sourceTs, edgeSeq)，用于乱序/迟到事件判定
 *  - audit_log          ：ack / clear / 演练指令审计
 *  - alarm 表内部还保存 raised_ms / cleared_ms / cleared_wall_ms / last_order_* 等排序与判定字段，
 *    对外只暴露 protocol.ts 的 AlarmRecord 字段。
 *
 * 说明：node:sqlite 为同步 API，在本项目规模（数十台设备、每秒个位数事件）下延迟可忽略；
 * 所有写操作都在 AlarmService 的单个事务内完成，保证“事件去重 + 状态变更 + seq 分配”原子性。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AlarmRecord,
  AlarmStatus,
  DeviceType,
  EventSource,
  FloorId,
  Severity,
} from '../shared/protocol.js';

/* -------------------------------------------------------------------------- */
/*                                   行类型                                   */
/* -------------------------------------------------------------------------- */

/** alarms 表完整行（含内部排序字段）。 */
export interface AlarmRow {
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
  raisedMs: number;
  updatedAt: string;
  updatedMs: number;
  clearedAt: string | null;
  clearedMs: number | null;
  clearedWallMs: number | null;
  clearedEdgeSeq: number | null;
  ackedAt: string | null;
  ackedMs: number | null;
  ackedBy: string | null;
  source: EventSource;
  sourceTs: string | null;
  sourceTsMs: number;
  advice: string | null;
  location: string | null;
  repeatCount: number;
  seq: number;
  edgeSeq: number | null;
  lastOrderMs: number;
  lastOrderEdge: number | null;
  lastBroadcastMs: number;
}

export interface ProcessedEventRow {
  eventId: string;
  deviceId: string;
  code: string;
  state: 'raised' | 'cleared';
  source: EventSource;
  sourceTsMs: number | null;
  edgeSeq: number | null;
  receivedMs: number;
  outcome: EventOutcome;
  alarmId: string | null;
  seq: number | null;
}

export type EventOutcome =
  | 'raised'
  | 'merged'
  | 'restored'
  | 'cleared'
  | 'superseded'
  | 'stale'
  | 'noop'
  | 'queued';

export interface DeviceWatermark {
  lastMs: number;
  lastEdge: number | null;
}

export interface AuditInput {
  action: string;
  alarmId?: string | null;
  deviceId?: string | null;
  code?: string | null;
  operator?: string | null;
  note?: string | null;
  detail?: unknown;
  atMs?: number;
}

export interface AuditRow {
  id: number;
  ts: string;
  tsMs: number;
  action: string;
  alarmId: string | null;
  deviceId: string | null;
  code: string | null;
  operator: string | null;
  note: string | null;
  detail: string | null;
}

export interface AlarmListQuery {
  status?: 'active' | 'all';
  limit?: number;
  deviceId?: string;
  code?: string;
  severity?: Severity;
}

/* -------------------------------------------------------------------------- */
/*                                  SQL 片段                                  */
/* -------------------------------------------------------------------------- */

const ALARM_COLUMNS = `id, event_id AS eventId, device_id AS deviceId, device_name AS deviceName,
  device_type AS deviceType, floor, zone, code, label, severity, status,
  raised_at AS raisedAt, raised_ms AS raisedMs, updated_at AS updatedAt, updated_ms AS updatedMs,
  cleared_at AS clearedAt, cleared_ms AS clearedMs, cleared_wall_ms AS clearedWallMs,
  cleared_edge_seq AS clearedEdgeSeq, acked_at AS ackedAt, acked_ms AS ackedMs, acked_by AS ackedBy,
  source, source_ts AS sourceTs, source_ts_ms AS sourceTsMs, advice, location,
  repeat_count AS repeatCount, seq, edge_seq AS edgeSeq,
  last_order_ms AS lastOrderMs, last_order_edge AS lastOrderEdge,
  last_broadcast_ms AS lastBroadcastMs`;

const SEVERITY_RANK_SQL = `CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END`;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS alarms (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL,
  floor TEXT NOT NULL,
  zone TEXT NOT NULL,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  raised_at TEXT NOT NULL,
  raised_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  cleared_at TEXT,
  cleared_ms INTEGER,
  cleared_wall_ms INTEGER,
  cleared_edge_seq INTEGER,
  acked_at TEXT,
  acked_ms INTEGER,
  acked_by TEXT,
  source TEXT NOT NULL,
  source_ts TEXT,
  source_ts_ms INTEGER NOT NULL,
  advice TEXT,
  location TEXT,
  repeat_count INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  edge_seq INTEGER,
  last_order_ms INTEGER NOT NULL,
  last_order_edge INTEGER,
  last_broadcast_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alarms_status ON alarms(status);
CREATE INDEX IF NOT EXISTS idx_alarms_device_code ON alarms(device_id, code, raised_ms DESC);
CREATE INDEX IF NOT EXISTS idx_alarms_raised ON alarms(raised_ms DESC);
CREATE INDEX IF NOT EXISTS idx_alarms_cleared ON alarms(cleared_ms);
CREATE TABLE IF NOT EXISTS processed_events (
  event_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  code TEXT NOT NULL,
  state TEXT NOT NULL,
  source TEXT NOT NULL,
  source_ts_ms INTEGER,
  edge_seq INTEGER,
  received_ms INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  alarm_id TEXT,
  seq INTEGER
);
CREATE INDEX IF NOT EXISTS idx_processed_received ON processed_events(received_ms);
CREATE TABLE IF NOT EXISTS device_watermarks (
  device_id TEXT PRIMARY KEY,
  last_ms INTEGER NOT NULL,
  last_edge INTEGER,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  action TEXT NOT NULL,
  alarm_id TEXT,
  device_id TEXT,
  code TEXT,
  operator TEXT,
  note TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts_ms DESC);
`;

/* -------------------------------------------------------------------------- */
/*                                   工具                                     */
/* -------------------------------------------------------------------------- */

/** 数据库行 → 对外的 AlarmRecord（严格 protocol.ts 字段，不泄漏内部列）。 */
export function rowToRecord(row: AlarmRow): AlarmRecord {
  const record: AlarmRecord = {
    id: row.id,
    eventId: row.eventId,
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    deviceType: row.deviceType,
    floor: row.floor,
    zone: row.zone,
    code: row.code,
    label: row.label,
    severity: row.severity,
    status: row.status,
    raisedAt: row.raisedAt,
    updatedAt: row.updatedAt,
    source: row.source,
    repeatCount: row.repeatCount,
    seq: row.seq,
  };
  if (row.clearedAt) record.clearedAt = row.clearedAt;
  if (row.ackedAt) record.ackedAt = row.ackedAt;
  if (row.ackedBy) record.ackedBy = row.ackedBy;
  if (row.sourceTs) record.sourceTs = row.sourceTs;
  if (row.advice) record.advice = row.advice;
  if (row.location) record.location = row.location;
  return record;
}

function asAlarmRow(value: unknown): AlarmRow {
  return value as AlarmRow;
}

function asNumber(value: unknown): number {
  return typeof value === 'bigint' ? Number(value) : Number(value ?? 0);
}

/* -------------------------------------------------------------------------- */
/*                                FactStore                                   */
/* -------------------------------------------------------------------------- */

export class FactStore {
  readonly dbPath: string;
  private db: DatabaseSync;
  private seqValue: number;
  private epochValue: string;
  private closed = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec(SCHEMA_SQL);

      const version = this.getMeta('schema_version');
      if (version === null) {
        this.setMeta('schema_version', '1');
      } else if (version !== '1') {
        throw new Error(`不支持的数据库 schema_version=${version}（当前程序为 1），请先备份并迁移数据`);
      }

      const seqRaw = this.getMeta('seq');
      const parsedSeq = seqRaw === null ? 0 : Number(seqRaw);
      this.seqValue = Number.isFinite(parsedSeq) && parsedSeq >= 0 ? Math.floor(parsedSeq) : 0;
      if (seqRaw === null) this.setMeta('seq', '0');

      let epoch = this.getMeta('epoch');
      if (!epoch) {
        epoch = randomUUID();
        this.setMeta('epoch', epoch);
      }
      this.epochValue = epoch;
    } catch (error) {
      try {
        this.db.close();
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  /* ------------------------------ meta / seq ------------------------------ */

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** 持久化的数据纪元（首次建库生成；重启沿用同一 DB 时保持不变）。 */
  get epoch(): string {
    return this.epochValue;
  }

  currentSeq(): number {
    return this.seqValue;
  }

  /** 分配并持久化下一个全局序号（严格递增）。 */
  allocateSeq(): number {
    this.seqValue += 1;
    this.setMeta('seq', String(this.seqValue));
    return this.seqValue;
  }

  /* ------------------------------- transaction ----------------------------- */

  /** 同步事务包装（BEGIN IMMEDIATE）；fn 抛错则回滚并重新抛出。禁止嵌套。 */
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
        /* ignore rollback failure */
      }
      throw error;
    }
  }

  /* --------------------------------- alarms -------------------------------- */

  insertAlarm(row: AlarmRow): void {
    this.db
      .prepare(
        `INSERT INTO alarms (
          id, event_id, device_id, device_name, device_type, floor, zone, code, label, severity, status,
          raised_at, raised_ms, updated_at, updated_ms, cleared_at, cleared_ms, cleared_wall_ms, cleared_edge_seq,
          acked_at, acked_ms, acked_by, source, source_ts, source_ts_ms, advice, location,
          repeat_count, seq, edge_seq, last_order_ms, last_order_edge, last_broadcast_ms
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.id,
        row.eventId,
        row.deviceId,
        row.deviceName,
        row.deviceType,
        row.floor,
        row.zone,
        row.code,
        row.label,
        row.severity,
        row.status,
        row.raisedAt,
        row.raisedMs,
        row.updatedAt,
        row.updatedMs,
        row.clearedAt,
        row.clearedMs,
        row.clearedWallMs,
        row.clearedEdgeSeq,
        row.ackedAt,
        row.ackedMs,
        row.ackedBy,
        row.source,
        row.sourceTs,
        row.sourceTsMs,
        row.advice,
        row.location,
        row.repeatCount,
        row.seq,
        row.edgeSeq,
        row.lastOrderMs,
        row.lastOrderEdge,
        row.lastBroadcastMs,
      );
  }

  updateAlarm(row: AlarmRow): void {
    this.db
      .prepare(
        `UPDATE alarms SET
          event_id = ?, device_name = ?, device_type = ?, floor = ?, zone = ?, label = ?, severity = ?, status = ?,
          raised_at = ?, raised_ms = ?, updated_at = ?, updated_ms = ?,
          cleared_at = ?, cleared_ms = ?, cleared_wall_ms = ?, cleared_edge_seq = ?,
          acked_at = ?, acked_ms = ?, acked_by = ?, source = ?, source_ts = ?, source_ts_ms = ?,
          advice = ?, location = ?, repeat_count = ?, seq = ?, edge_seq = ?,
          last_order_ms = ?, last_order_edge = ?, last_broadcast_ms = ?
        WHERE id = ?`,
      )
      .run(
        row.eventId,
        row.deviceName,
        row.deviceType,
        row.floor,
        row.zone,
        row.label,
        row.severity,
        row.status,
        row.raisedAt,
        row.raisedMs,
        row.updatedAt,
        row.updatedMs,
        row.clearedAt,
        row.clearedMs,
        row.clearedWallMs,
        row.clearedEdgeSeq,
        row.ackedAt,
        row.ackedMs,
        row.ackedBy,
        row.source,
        row.sourceTs,
        row.sourceTsMs,
        row.advice,
        row.location,
        row.repeatCount,
        row.seq,
        row.edgeSeq,
        row.lastOrderMs,
        row.lastOrderEdge,
        row.lastBroadcastMs,
        row.id,
      );
  }

  getAlarmById(id: string): AlarmRow | null {
    const row = this.db.prepare(`SELECT ${ALARM_COLUMNS} FROM alarms WHERE id = ?`).get(id);
    return row ? asAlarmRow(row) : null;
  }

  /** 设备当前活跃实例（任意 code；同一设备约定仅保留一个活跃实例）。 */
  getActiveAlarmByDevice(deviceId: string): AlarmRow | null {
    const row = this.db
      .prepare(
        `SELECT ${ALARM_COLUMNS} FROM alarms WHERE device_id = ? AND status <> 'cleared' ORDER BY raised_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(deviceId);
    return row ? asAlarmRow(row) : null;
  }

  getActiveAlarmByDeviceCode(deviceId: string, code: string): AlarmRow | null {
    const row = this.db
      .prepare(
        `SELECT ${ALARM_COLUMNS} FROM alarms WHERE device_id = ? AND code = ? AND status <> 'cleared' ORDER BY raised_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(deviceId, code);
    return row ? asAlarmRow(row) : null;
  }

  /** 该设备+告警码最近一次实例（可能是已恢复的）。 */
  getLatestAlarmByDeviceCode(deviceId: string, code: string): AlarmRow | null {
    const row = this.db
      .prepare(
        `SELECT ${ALARM_COLUMNS} FROM alarms WHERE device_id = ? AND code = ? ORDER BY raised_ms DESC, rowid DESC LIMIT 1`,
      )
      .get(deviceId, code);
    return row ? asAlarmRow(row) : null;
  }

  listActiveAlarms(): AlarmRow[] {
    return this.db
      .prepare(
        `SELECT ${ALARM_COLUMNS} FROM alarms WHERE status <> 'cleared' ORDER BY ${SEVERITY_RANK_SQL} ASC, raised_ms DESC, rowid DESC`,
      )
      .all() as unknown as AlarmRow[];
  }

  listAlarms(query: AlarmListQuery = {}): AlarmRow[] {
    const where: string[] = [];
    const params: Array<string | number> = [];
    const status = query.status ?? 'active';
    if (status === 'active') {
      where.push(`status <> 'cleared'`);
    }
    if (query.deviceId) {
      where.push('device_id = ?');
      params.push(query.deviceId);
    }
    if (query.code) {
      where.push('code = ?');
      params.push(query.code);
    }
    if (query.severity) {
      where.push('severity = ?');
      params.push(query.severity);
    }
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 100)));
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    // active：严重度优先、再按触发时间倒序；all：未恢复在前（同样排序），已恢复按恢复时间倒序在后。
    const orderSql =
      status === 'all'
        ? `ORDER BY (status = 'cleared') ASC,
             CASE WHEN status = 'cleared' THEN COALESCE(cleared_ms, 0) ELSE 0 END DESC,
             ${SEVERITY_RANK_SQL} ASC, raised_ms DESC, rowid DESC`
        : `ORDER BY ${SEVERITY_RANK_SQL} ASC, raised_ms DESC, rowid DESC`;
    const rows = this.db
      .prepare(`SELECT ${ALARM_COLUMNS} FROM alarms ${whereSql} ${orderSql} LIMIT ?`)
      .all(...params, limit);
    return rows as unknown as AlarmRow[];
  }

  countActiveAlarms(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM alarms WHERE status <> 'cleared'`).get() as { n: number };
    return asNumber(row.n);
  }

  /** 各严重度/状态数量一次查出（metrics 用）。 */
  countAlarmGroups(): Array<{ status: string; severity: string; n: number }> {
    const rows = this.db.prepare('SELECT status, severity, COUNT(*) AS n FROM alarms GROUP BY status, severity').all();
    return (rows as unknown as Array<{ status: string; severity: string; n: number }>).map((r) => ({
      status: r.status,
      severity: r.severity,
      n: asNumber(r.n),
    }));
  }

  /** 统计区间内的事实：新增实例、已恢复（当前仍为 cleared）与 MTTR 原始值。 */
  getDailyStats(dayStartMs: number): {
    raised: number;
    cleared: number;
    mttrSumMs: number;
    mttrCount: number;
    lastClearedMs: number | null;
  } {
    const raisedRow = this.db
      .prepare('SELECT COUNT(*) AS n FROM alarms WHERE raised_ms >= ?')
      .get(dayStartMs) as { n: number };
    const clearedWhere = `status = 'cleared' AND cleared_ms IS NOT NULL AND cleared_ms >= ?`;
    const clearedRow = this.db
      .prepare(`SELECT COUNT(*) AS n FROM alarms WHERE ${clearedWhere}`)
      .get(dayStartMs) as { n: number };
    const mttrRow = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(cleared_ms - raised_ms), 0) AS s FROM alarms WHERE ${clearedWhere} AND cleared_ms >= raised_ms`,
      )
      .get(dayStartMs) as { n: number; s: number };
    const lastRow = this.db.prepare('SELECT MAX(cleared_ms) AS v FROM alarms WHERE cleared_ms IS NOT NULL').get() as {
      v: number | null;
    };
    return {
      raised: asNumber(raisedRow.n),
      cleared: asNumber(clearedRow.n),
      mttrSumMs: asNumber(mttrRow.s),
      mttrCount: asNumber(mttrRow.n),
      lastClearedMs: lastRow.v === null || lastRow.v === undefined ? null : asNumber(lastRow.v),
    };
  }

  /* ------------------------------ processed_events ------------------------- */

  getProcessedEvent(eventId: string): ProcessedEventRow | null {
    const row = this.db
      .prepare(
        `SELECT event_id AS eventId, device_id AS deviceId, code, state, source,
                source_ts_ms AS sourceTsMs, edge_seq AS edgeSeq, received_ms AS receivedMs,
                outcome, alarm_id AS alarmId, seq
         FROM processed_events WHERE event_id = ?`,
      )
      .get(eventId);
    return row ? (row as unknown as ProcessedEventRow) : null;
  }

  insertProcessedEvent(row: ProcessedEventRow): void {
    this.db
      .prepare(
        `INSERT INTO processed_events
          (event_id, device_id, code, state, source, source_ts_ms, edge_seq, received_ms, outcome, alarm_id, seq)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.eventId,
        row.deviceId,
        row.code,
        row.state,
        row.source,
        row.sourceTsMs,
        row.edgeSeq,
        row.receivedMs,
        row.outcome,
        row.alarmId,
        row.seq,
      );
  }

  getLastProcessedEvent(): ProcessedEventRow | null {
    const row = this.db
      .prepare(
        `SELECT event_id AS eventId, device_id AS deviceId, code, state, source,
                source_ts_ms AS sourceTsMs, edge_seq AS edgeSeq, received_ms AS receivedMs,
                outcome, alarm_id AS alarmId, seq
         FROM processed_events ORDER BY rowid DESC LIMIT 1`,
      )
      .get();
    return row ? (row as unknown as ProcessedEventRow) : null;
  }

  countProcessedEvents(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM processed_events').get() as { n: number };
    return asNumber(row.n);
  }

  /* ----------------------------- device_watermarks ------------------------- */

  getDeviceWatermark(deviceId: string): DeviceWatermark | null {
    const row = this.db
      .prepare('SELECT last_ms AS lastMs, last_edge AS lastEdge FROM device_watermarks WHERE device_id = ?')
      .get(deviceId) as { lastMs: number; lastEdge: number | null } | undefined;
    if (!row) return null;
    return { lastMs: asNumber(row.lastMs), lastEdge: row.lastEdge === null ? null : asNumber(row.lastEdge) };
  }

  setDeviceWatermark(deviceId: string, lastMs: number, lastEdge: number | null, nowMs: number): void {
    this.db
      .prepare(
        `INSERT INTO device_watermarks (device_id, last_ms, last_edge, updated_ms) VALUES (?,?,?,?)
         ON CONFLICT(device_id) DO UPDATE SET last_ms = excluded.last_ms, last_edge = excluded.last_edge, updated_ms = excluded.updated_ms`,
      )
      .run(deviceId, lastMs, lastEdge, nowMs);
  }

  /* --------------------------------- audit --------------------------------- */

  addAudit(input: AuditInput): number {
    const atMs = input.atMs ?? Date.now();
    const result = this.db
      .prepare(
        `INSERT INTO audit_log (ts, ts_ms, action, alarm_id, device_id, code, operator, note, detail)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        new Date(atMs).toISOString(),
        atMs,
        input.action,
        input.alarmId ?? null,
        input.deviceId ?? null,
        input.code ?? null,
        input.operator ?? null,
        input.note ?? null,
        input.detail === undefined ? null : JSON.stringify(input.detail),
      );
    return asNumber(result.lastInsertRowid);
  }

  listAudit(limit = 50): AuditRow[] {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, ts, ts_ms AS tsMs, action, alarm_id AS alarmId, device_id AS deviceId, code,
                operator, note, detail
         FROM audit_log ORDER BY id DESC LIMIT ?`,
      )
      .all(safeLimit) as unknown as AuditRow[];
    return rows.map((row) => ({ ...row, id: asNumber(row.id), tsMs: asNumber(row.tsMs) }));
  }

  /* --------------------------------- prune --------------------------------- */

  /** 清理超过保留期的已恢复告警与已处理事件（活跃告警永不清理）。 */
  prune(retentionDays: number, nowMs: number): { alarms: number; events: number; audits: number } {
    const cutoff = nowMs - retentionDays * 86_400_000;
    const alarms = this.db
      .prepare(`DELETE FROM alarms WHERE status = 'cleared' AND cleared_ms IS NOT NULL AND cleared_ms < ?`)
      .run(cutoff);
    const events = this.db.prepare('DELETE FROM processed_events WHERE received_ms < ?').run(cutoff);
    // 审计保留期放宽 4 倍，便于追溯；仍然有上限。
    const audits = this.db.prepare('DELETE FROM audit_log WHERE ts_ms < ?').run(nowMs - retentionDays * 4 * 86_400_000);
    return {
      alarms: asNumber(alarms.changes),
      events: asNumber(events.changes),
      audits: asNumber(audits.changes),
    };
  }

  /* --------------------------------- close --------------------------------- */

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      // WAL checkpoint 后关闭，便于备份与迁移。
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

  get isClosed(): boolean {
    return this.closed;
  }
}
