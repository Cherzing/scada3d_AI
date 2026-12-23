#!/usr/bin/env node
/**
 * WCS → 3D Twin 的 RabbitMQ 桥接（可选组件）
 *
 * 现场既有 hengan_cq_wcs_backend 已存在队列 WEB_SCADA_ALARM_SINGLE_Q
 * （com.ifd.visu.Consumer.ExceptionRabbitMqConsumer，默认 observe 模式只打印并 ack）。
 * 本桥接消费该队列，把消息映射成 /api/ingest/events 的 events[]，交给本项目的
 * 幂等状态机与 WebSocket 链路。它不修改既有 WCS 后端。
 *
 * 用法：
 *   npm run wcs:bridge                 # 读取 config/wcs-bridge.yaml
 *   npm run wcs:bridge -- --once       # 消费一条并退出（联调）
 *   npm run wcs:bridge -- --self-test   # 仅测试字段映射，不连 broker
 *
 * 依赖：amqplib；Node ≥22（内置 fetch）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = process.env.WCS_BRIDGE_CONFIG || path.join(root, 'config', 'wcs-bridge.yaml');

const FALSE_WORDS = new Set(['0', 'false', 'clear', 'cleared', 'recovered', 'normal', 'off', 'ok', '恢复', '已恢复', '正常', '消除']);
const TRUE_WORDS = new Set(['1', 'true', 'raise', 'raised', 'alarm', 'active', 'on', 'error', '异常', '报警', '告警', '触发']);

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key];
  }
  for (const wrapper of ['data', 'payload', 'body', 'alarm']) {
    const child = obj[wrapper];
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      const found = pick(child, keys);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function normalizeActive(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value ?? '').trim().toLowerCase();
  if (FALSE_WORDS.has(s)) return false;
  if (TRUE_WORDS.has(s)) return true;
  if (/^\d+$/.test(s)) return Number(s) !== 0;
  return true;
}

function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && value.trim() !== '') return asNum;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * 把一条 WCS/RabbitMQ 消息映射成 ingest event。
 * @param {unknown} raw
 * @param {object} mapping
 * @param {string} source
 * @returns {object[]} 一个消息可能展开为多条事件（数组 / {events:[]}）
 */
export function mapWcsMessage(raw, mapping = {}, source = 'http') {
  const out = [];
  const batches = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.events) ? raw.events : [raw]);
  for (const item of batches) {
    if (!item || typeof item !== 'object') throw new Error('消息不是对象/数组');
    const deviceId = pick(item, mapping.deviceId ?? ['deviceId', 'deviceCode', 'equipCode', 'equipmentCode', 'deviceNo', 'eqpCode']);
    const code = pick(item, mapping.code ?? ['alarmCode', 'alarmCodeValue', 'code', 'alarmType', 'alarmNo']);
    if (deviceId === undefined || code === undefined) {
      throw new Error('缺少 deviceId 或 code（请调整 config/wcs-bridge.yaml 的 mapping）');
    }
    const rawActive = pick(item, mapping.active ?? ['active', 'alarmFlag', 'isAlarm', 'status']);
    const active = normalizeActive(rawActive);
    const ts = toMs(pick(item, mapping.sourceTs ?? ['sourceTs', 'alarmTime', 'timestamp', 'createTime', 'ts']));
    const payloadId = pick(item, mapping.eventId ?? ['eventId', 'uuid', 'id']);
    const eventId = payloadId ? `wcs:${payloadId}` : `wcs:${deviceId}:${code}:${active ? 1 : 0}:${ts}`;
    const deviceType = pick(item, mapping.deviceType ?? ['deviceType', 'type']);
    const floor = pick(item, mapping.floor ?? ['floor']);
    const event = {
      eventId,
      deviceId: String(deviceId),
      code: String(code),
      state: active ? 'raised' : 'cleared',
      sourceTs: ts,
      source,
    };
    if (deviceType) event.deviceType = String(deviceType);
    if (floor) event.floor = String(floor);
    out.push(event);
  }
  return out;
}

function shortHash(s) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
}

async function selfTest() {
  const samples = [
    { body: { deviceId: 'UL03', alarmCode: '20', alarmFlag: 1, eventId: 'e1', alarmTime: '2026-12-22T06:00:00Z' }, mapping: {} },
    { body: { data: { equipCode: 'AL312', code: 'G1000', status: 'CLEAR', alarmTime: 1797900000000 } }, mapping: {} },
    { body: [{ equipmentCode: 'PL34', alarmType: 'ARM-310', active: true }, { equipmentCode: 'PL34', alarmType: 'ARM-310', active: false }], mapping: {} },
  ];
  for (const s of samples) {
    console.log(JSON.stringify(mapWcsMessage(s.body, s.mapping, 'wcs-rabbitmq'), null, 2));
  }
  console.log('\nself-test OK（仅映射；未连接 RabbitMQ）');
}

async function loadConfig() {
  if (!fs.existsSync(cfgPath)) throw new Error(`找不到配置文件：${cfgPath}`);
  const cfg = YAML.parse(fs.readFileSync(cfgPath, 'utf8'));
  const baseUrl = String(process.env.TWIN_URL ?? cfg.twin?.baseUrl ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
  const token = process.env.EDGE_TOKEN ?? cfg.twin?.edgeToken;
  if (!token) throw new Error('缺少 edgeToken（config/wcs-bridge.yaml 的 twin.edgeToken 或 EDGE_TOKEN）');
  return {
    rabbit: {
      url: process.env.RABBITMQ_URL ?? cfg.rabbit?.url ?? 'amqp://guest:guest@127.0.0.1:5672/',
      exchange: process.env.WCS_ALARM_EXCHANGE ?? cfg.rabbit?.exchange ?? 'koms',
      routingKey: process.env.WCS_ALARM_ROUTING_KEY ?? cfg.rabbit?.routingKey ?? 'WEB_SCADA_ALARM_SINGLE_KEY',
      // 默认建独立队列并绑定到 koms/告警 routing key，避免和 WCS 自己的观察消费者抢同一条队列
      queue: process.env.WCS_ALARM_QUEUE ?? cfg.rabbit?.queue ?? 'WEB_SCADA_ALARM_TWIN_Q',
      bind: cfg.rabbit?.bind !== false,
      prefetch: Number(cfg.rabbit?.prefetch ?? 20),
    },
    // /api/ingest/events 的 source 只接受 simulator|s7|lothar|http|mqtt|replay；
    // 桥接属于 HTTP 接入，使用 http（来源可在 WCS 侧 eventId/日志中区分）。
    twin: { baseUrl, token, source: cfg.twin?.source ?? 'http' },
    mapping: cfg.mapping ?? {},
  };
}

async function postEvents(cfg, events) {
  const res = await fetch(`${cfg.twin.baseUrl}/api/ingest/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-edge-token': cfg.twin.token },
    body: JSON.stringify({ events }),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) return selfTest();
  const cfg = await loadConfig();
  const amqp = await import('amqplib');
  const conn = await amqp.connect(cfg.rabbit.url);
  const ch = await conn.createChannel();
  await ch.prefetch(cfg.rabbit.prefetch);
  // 独立队列：绑定到既有 direct exchange，不消费 WCS 自有队列，避免竞争消费把 WCS 的消息抢走。
  if (cfg.rabbit.bind) {
    await ch.assertExchange(cfg.rabbit.exchange, 'direct', { durable: true });
    await ch.assertQueue(cfg.rabbit.queue, { durable: true });
    await ch.bindQueue(cfg.rabbit.queue, cfg.rabbit.exchange, cfg.rabbit.routingKey);
    console.log(`[wcs-bridge] 已绑定 ${cfg.rabbit.exchange}/${cfg.rabbit.routingKey} → 独立队列 ${cfg.rabbit.queue}`);
  } else {
    await ch.assertQueue(cfg.rabbit.queue, { durable: true });
  }
  console.log(`[wcs-bridge] 已连接 ${cfg.rabbit.url}，消费 ${cfg.rabbit.queue} → ${cfg.twin.baseUrl}/api/ingest/events`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n[wcs-bridge] 正在优雅退出…');
    try { await ch.close(); } catch { /* noop */ }
    try { await conn.close(); } catch { /* noop */ }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await ch.consume(cfg.rabbit.queue, async (msg) => {
    if (!msg) return;
    const bodyText = msg.content.toString('utf8');
    let events;
    try {
      events = mapWcsMessage(JSON.parse(bodyText), cfg.mapping, cfg.twin.source);
      if (!events.length) throw new Error('映射结果为空');
    } catch (err) {
      console.error(`[wcs-bridge] 无法映射，丢弃毒消息：${err.message} · body=${bodyText.slice(0, 300)}`);
      ch.ack(msg);
      if (args.has('--once')) await stop();
      return;
    }
    try {
      const result = await postEvents(cfg, events);
      console.log(`[wcs-bridge] +${events.length} event(s) → ${JSON.stringify(result).slice(0, 160)}`);
      ch.ack(msg);
    } catch (err) {
      console.error(`[wcs-bridge] 上传失败，稍后重试：${err.message}`);
      await new Promise((r) => setTimeout(r, 1000));
      ch.nack(msg, false, true);
    } finally {
      if (args.has('--once')) await stop();
    }
  }, { noAck: false });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error('[wcs-bridge] 启动失败：', err?.message ?? err);
    process.exit(1);
  });
}
