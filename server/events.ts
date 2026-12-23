/**
 * 边缘告警事件输入的校验与归一化。
 *
 * 约定：
 *  - 单条事件或 {events:[...]} / 数组都接受（由 extractRawEvents 统一成数组）。
 *  - 单条校验失败不影响同批其他事件；逐条错误进入 errors[]（含 index / eventId / reason）。
 *  - 缺少 eventId 时由服务端生成 uuid（该条不再具备跨重试幂等性，网关/边缘必须带稳定 eventId）。
 *  - sourceTs 支持毫秒时间戳、秒级时间戳（< 1e11 视作秒）、数字字符串与 ISO 字符串；
 *    缺失时按服务端接收时间；超过服务器未来 24h 的时钟钳制为当前时间。
 *  - 未知 deviceId / code 不视为校验失败：由目录层生成兜底标签。
 */
import { randomUUID } from 'node:crypto';
import type { EventSource } from '../shared/protocol.js';

export type AlarmEventState = 'raised' | 'cleared';
export const ALARM_STATES: readonly AlarmEventState[] = ['raised', 'cleared'];
export const EVENT_SOURCES: readonly EventSource[] = ['simulator', 's7', 'lothar', 'http', 'mqtt', 'replay'];
const QUALITIES = ['good', 'bad', 'uncertain'] as const;

export const MAX_EVENT_BATCH = 2000;
const MAX_ID_LEN = 128;
const MAX_LABEL_LEN = 200;

export interface NormalizedEvent {
  /** 该事件在本次请求中的原始下标（用于错误回执）。 */
  index: number;
  eventId: string;
  /** eventId 是否由服务端代生成（未带 eventId 时为 true）。 */
  eventIdGenerated: boolean;
  deviceId: string;
  code: string;
  state: AlarmEventState;
  source?: EventSource;
  edgeSeq: number | null;
  sourceTsMs: number;
  sourceTsIso: string;
  label?: string;
  value?: string | number | boolean;
  quality?: 'good' | 'bad' | 'uncertain';
  receivedMs: number;
}

export interface EventValidationError {
  index: number;
  eventId?: string;
  reason: string;
}

export interface ValidatedBatch {
  valid: NormalizedEvent[];
  errors: EventValidationError[];
  total: number;
}

export class EventInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventInputError';
  }
}

/** 把请求体/MQTT 载荷统一成事件数组；无法识别时返回 null。 */
export function extractRawEvents(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body !== null && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.events)) return record.events;
    if (Array.isArray(record.messages)) return record.messages;
    if ('deviceId' in record || 'state' in record || 'code' in record || 'eventId' in record) return [body];
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeId(value: unknown, field: string, required: true): string;
function normalizeId(value: unknown, field: string, required: false): string | undefined;
function normalizeId(value: unknown, field: string, required: boolean): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${field} 必填`);
    return undefined;
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${field} 必须为字符串`);
  const text = String(value).trim();
  if (text === '') {
    if (required) throw new Error(`${field} 不能为空`);
    return undefined;
  }
  if (text.length > MAX_ID_LEN) throw new Error(`${field} 过长（最多 ${MAX_ID_LEN} 字符）`);
  return text;
}

/** 解析 sourceTs → 毫秒；返回 null 表示“未提供”。非法值抛错。 */
export function parseSourceTs(value: unknown, nowMs: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  let ms: number;
  if (typeof value === 'number') {
    ms = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      ms = Number(trimmed);
    } else {
      const parsed = Date.parse(trimmed);
      if (!Number.isFinite(parsed)) throw new Error('sourceTs 不是合法的时间戳或 ISO 时间字符串');
      ms = parsed;
    }
  } else {
    throw new Error('sourceTs 类型非法（应为毫秒时间戳、秒级时间戳或 ISO 字符串）');
  }
  if (!Number.isFinite(ms)) throw new Error('sourceTs 不是有限数值');
  if (ms <= 0) throw new Error('sourceTs 必须为正数');
  if (ms < 1e11) ms *= 1000; // 秒级时间戳容错
  ms = Math.round(ms);
  // 未来时间钳制：避免边缘时钟严重超前导致 raisedAt 异常、后续事件全被判为过旧。
  if (ms > nowMs + 86_400_000) ms = nowMs;
  return ms;
}

/** 校验并归一化单条事件。失败抛 Error（带中文原因）。 */
export function normalizeEvent(raw: unknown, index: number, nowMs: number): NormalizedEvent {
  if (!isPlainObject(raw)) throw new Error('事件必须为对象');
  const deviceId = normalizeId(raw.deviceId, 'deviceId', true);
  const code = normalizeId(raw.code, 'code', true);
  if (raw.state !== 'raised' && raw.state !== 'cleared') {
    throw new Error('state 必须为 "raised" 或 "cleared"');
  }
  const state: AlarmEventState = raw.state;

  let eventId: string;
  let generated = false;
  const rawEventId = normalizeId(raw.eventId, 'eventId', false);
  if (rawEventId === undefined) {
    eventId = `srv-${randomUUID()}`;
    generated = true;
  } else {
    eventId = rawEventId;
  }

  let source: EventSource | undefined;
  if (raw.source !== undefined && raw.source !== null && raw.source !== '') {
    if (typeof raw.source !== 'string' || !EVENT_SOURCES.includes(raw.source as EventSource)) {
      throw new Error(`source 非法（可选值: ${EVENT_SOURCES.join('/')}）`);
    }
    source = raw.source as EventSource;
  }

  let edgeSeq: number | null = null;
  if (raw.edgeSeq !== undefined && raw.edgeSeq !== null) {
    if (typeof raw.edgeSeq !== 'number' || !Number.isFinite(raw.edgeSeq) || !Number.isInteger(raw.edgeSeq) || raw.edgeSeq < 0) {
      throw new Error('edgeSeq 必须为非负整数');
    }
    edgeSeq = raw.edgeSeq;
  }

  const ts = parseSourceTs(raw.sourceTs, nowMs);
  const sourceTsMs = ts ?? nowMs;

  let label: string | undefined;
  if (raw.label !== undefined && raw.label !== null) {
    if (typeof raw.label !== 'string') throw new Error('label 必须为字符串');
    const trimmed = raw.label.trim();
    if (trimmed.length > MAX_LABEL_LEN) throw new Error(`label 过长（最多 ${MAX_LABEL_LEN} 字符）`);
    if (trimmed !== '') label = trimmed;
  }

  let value: string | number | boolean | undefined;
  if (raw.value !== undefined && raw.value !== null) {
    if (typeof raw.value !== 'string' && typeof raw.value !== 'number' && typeof raw.value !== 'boolean') {
      throw new Error('value 只能为 string / number / boolean');
    }
    value = raw.value;
  }

  let quality: 'good' | 'bad' | 'uncertain' | undefined;
  if (raw.quality !== undefined && raw.quality !== null) {
    if (typeof raw.quality !== 'string' || !QUALITIES.includes(raw.quality as (typeof QUALITIES)[number])) {
      throw new Error('quality 必须为 good / bad / uncertain');
    }
    quality = raw.quality as 'good' | 'bad' | 'uncertain';
  }

  const event: NormalizedEvent = {
    index,
    eventId,
    eventIdGenerated: generated,
    deviceId,
    code,
    state,
    edgeSeq,
    sourceTsMs,
    sourceTsIso: new Date(sourceTsMs).toISOString(),
    receivedMs: nowMs,
  };
  if (source !== undefined) event.source = source;
  if (label !== undefined) event.label = label;
  if (value !== undefined) event.value = value;
  if (quality !== undefined) event.quality = quality;
  return event;
}

/** 批量校验：逐条收集错误，不因单条失败而中断。 */
export function validateEventInputs(rawEvents: unknown[], nowMs: number, startIndex = 0): ValidatedBatch {
  const valid: NormalizedEvent[] = [];
  const errors: EventValidationError[] = [];
  rawEvents.forEach((raw, i) => {
    const index = startIndex + i;
    try {
      valid.push(normalizeEvent(raw, index, nowMs));
    } catch (error) {
      const err: EventValidationError = { index, reason: error instanceof Error ? error.message : String(error) };
      if (isPlainObject(raw) && (typeof raw.eventId === 'string' || typeof raw.eventId === 'number')) {
        const id = String(raw.eventId).trim();
        if (id !== '' && id.length <= MAX_ID_LEN) err.eventId = id;
      }
      errors.push(err);
    }
  });
  return { valid, errors, total: rawEvents.length };
}

/** 逐条校验并归一化；遇到非法事件立即抛 EventInputError（MQTT/Redis 适配器用）。 */
export function normalizeEventStrict(raw: unknown, nowMs: number, index = 0): NormalizedEvent {
  try {
    return normalizeEvent(raw, index, nowMs);
  } catch (error) {
    throw new EventInputError(error instanceof Error ? error.message : String(error));
  }
}
