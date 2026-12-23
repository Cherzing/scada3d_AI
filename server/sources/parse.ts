/**
 * MQTT / Redis Streams 消息载荷 → 事件数组的纯解析函数（可单元测试，无外部依赖）。
 *
 * 支持的载荷形态：
 *  1) 单个 AlarmEventInput：{"eventId":"...","deviceId":"UL03","code":"SRM-122","state":"raised",...}
 *  2) {"events":[AlarmEventInput,...]}（网关批量格式；也兼容 {"event":{...}} / 单元素）
 *  3) 数组 [AlarmEventInput,...]
 * Redis Streams 条目字段还额外支持：
 *  - 单字段 JSON：XADD stream * event '<json>'（或 payload / data / message / json）
 *  - 扁平字段：XADD stream * eventId ... deviceId UL03 code SRM-122 state raised sourceTs 1700000000000 edgeSeq 7
 *    （纯数字字符串的 edgeSeq 会转成 number；sourceTs 由事件校验层兼容毫秒字符串/数字）
 */
import { extractRawEvents } from '../events.js';

export type ParseResult = { ok: true; events: unknown[] } | { ok: false; error: string };

const PAYLOAD_FIELDS = ['event', 'payload', 'data', 'message', 'json', 'value'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeEnvelope(parsed: unknown): ParseResult {
  if (Array.isArray(parsed)) {
    return parsed.length === 0 ? { ok: false, error: '事件数组为空' } : { ok: true, events: parsed };
  }
  if (isPlainObject(parsed)) {
    // MQTT 常见包装：{event: {...}} / {payload: {...}}；以及 {events:[...]} / 单事件对象
    if (Array.isArray(parsed.events)) {
      return parsed.events.length === 0 ? { ok: false, error: 'events 数组为空' } : { ok: true, events: parsed.events };
    }
    if (isPlainObject(parsed.event)) return { ok: true, events: [parsed.event] };
    const direct = extractRawEvents(parsed);
    if (direct) return { ok: true, events: direct };
    return { ok: false, error: '无法识别的载荷结构（应为 AlarmEventInput、{events:[]} 或数组）' };
  }
  return { ok: false, error: '载荷顶层必须为 JSON 对象或数组' };
}

/** 解析 MQTT 消息（UTF-8 JSON 文本 / Buffer）。 */
export function parseAlarmPayload(payload: string | Buffer | Uint8Array): ParseResult {
  const text = typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8');
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, error: '载荷为空' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    return { ok: false, error: `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}` };
  }
  return normalizeEnvelope(parsed);
}

export interface StreamEntry {
  id: string;
  /** Redis 原始字段：扁平 [k1,v1,k2,v2,...] 或对象。 */
  rawFields: string[] | Record<string, string>;
}

function fieldsToRecord(rawFields: string[] | Record<string, string>): Record<string, string> {
  if (Array.isArray(rawFields)) {
    const record: Record<string, string> = {};
    for (let i = 0; i + 1 < rawFields.length; i += 2) {
      record[String(rawFields[i])] = String(rawFields[i + 1] ?? '');
    }
    return record;
  }
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawFields ?? {})) record[String(key)] = String(value ?? '');
  return record;
}

function coerceFlatEvent(fields: Record<string, string>): Record<string, unknown> {
  const event: Record<string, unknown> = {
    eventId: fields.eventId ?? fields.event_id ?? undefined,
    deviceId: fields.deviceId ?? fields.device_id ?? fields.device ?? undefined,
    code: fields.code ?? fields.alarmCode ?? fields.alarm_code ?? undefined,
    state: fields.state ?? undefined,
    source: fields.source ?? undefined,
    sourceTs: fields.sourceTs ?? fields.source_ts ?? fields.ts ?? undefined,
    edgeSeq: fields.edgeSeq ?? fields.edge_seq ?? undefined,
    label: fields.label ?? undefined,
    value: fields.value ?? undefined,
    quality: fields.quality ?? undefined,
  };
  if (typeof event.edgeSeq === 'string') {
    const trimmed = (event.edgeSeq as string).trim();
    if (/^\d+$/.test(trimmed)) event.edgeSeq = Number(trimmed);
    else delete event.edgeSeq;
  }
  if (typeof event.eventId === 'string' && event.eventId.trim() === '') delete event.eventId;
  if (typeof event.label === 'string' && event.label.trim() === '') delete event.label;
  // 去掉 undefined 字段，避免事件校验把 undefined 当作“提供了非法类型”
  for (const key of Object.keys(event)) {
    if (event[key] === undefined || event[key] === '') {
      if (key !== 'value' && key !== 'label') delete event[key];
    }
  }
  return event;
}

/**
 * 解析单个 Redis Stream 条目字段 → 事件数组。
 * 支持单字段 JSON（event / payload / data / message / json / value）与扁平字段两种写法。
 */
export function parseStreamFields(rawFields: string[] | Record<string, string>): ParseResult {
  const fields = fieldsToRecord(rawFields);
  let payloadKey: string | undefined;
  for (const key of PAYLOAD_FIELDS) {
    if (typeof fields[key] === 'string' && fields[key]!.trim() !== '') {
      payloadKey = key;
      break;
    }
  }
  if (payloadKey) {
    const parsed = parseAlarmPayload(fields[payloadKey]!);
    if (parsed.ok) return parsed;
    // 若字段不是合法 JSON，则继续尝试把整个 record 当扁平事件（例如 value 是普通字段）
    if (payloadKey !== 'value') return parsed;
  }
  if (!fields.deviceId && !fields.device_id && !fields.event && !fields.payload) {
    return { ok: false, error: 'Stream 条目缺少事件载荷（需 event/payload 字段，或 deviceId/code/state 扁平字段）' };
  }
  const event = coerceFlatEvent(fields);
  if (!event.deviceId || !event.code || !event.state) {
    return { ok: false, error: 'Stream 扁平字段事件缺少 deviceId / code / state' };
  }
  return { ok: true, events: [event] };
}

function entriesFromArray(rawEntries: unknown): StreamEntry[] {
  if (!Array.isArray(rawEntries)) return [];
  const result: StreamEntry[] = [];
  for (const entry of rawEntries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const id = String(entry[0]);
    const fields = entry[1];
    if (Array.isArray(fields)) {
      result.push({ id, rawFields: fields.map((v) => String(v)) });
    } else if (isPlainObject(fields)) {
      const record: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) record[String(k)] = String(v ?? '');
      result.push({ id, rawFields: record });
    }
  }
  return result;
}

/**
 * 解析 XREADGROUP 回复：
 *   [[stream, [[id, [field, value, ...]], ...]], ...] → [{id, rawFields}]
 */
export function parseXReadGroupReply(reply: unknown): StreamEntry[] {
  if (!Array.isArray(reply)) return [];
  const entries: StreamEntry[] = [];
  for (const stream of reply) {
    if (!Array.isArray(stream) || stream.length < 2) continue;
    entries.push(...entriesFromArray(stream[1]));
  }
  return entries;
}

/**
 * 解析 XAUTOCLAIM 回复：[nextCursor, entries, deletedIds?] → {nextId, entries}
 */
export function parseXAutoClaimReply(reply: unknown): { nextId: string; entries: StreamEntry[] } {
  if (!Array.isArray(reply)) return { nextId: '0-0', entries: [] };
  const nextId = String(reply[0] ?? '0-0');
  return { nextId, entries: entriesFromArray(reply[1]) };
}

export { fieldsToRecord };
