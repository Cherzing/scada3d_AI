#!/usr/bin/env node
/**
 * WCS RabbitMQ 桥接的端到端冒烟（需要本机/测试 broker 可连）：
 *   1) 建独立队列并绑定 koms/WEB_SCADA_ALARM_SINGLE_KEY
 *   2) 投递一条 raised、一条 cleared 的 WCS 风格消息
 *   3) 分别运行桥接 --once
 *   4) 通过本项目 REST 确认幂等状态机收到 active / cleared
 *
 * 用法：node scripts/wcs-bridge-smoke.mjs
 * 环境变量：RABBITMQ_URL / WCS_BRIDGE_CONFIG / TWIN_URL
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import amqp from 'amqplib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = process.env.WCS_BRIDGE_CONFIG || path.join(root, 'config', 'wcs-bridge.yaml');
const cfg = YAML.parse(fs.readFileSync(cfgPath, 'utf8'));
const brokerUrl = process.env.RABBITMQ_URL || cfg.rabbit.url;
const queue = cfg.rabbit.queue;
const exchange = cfg.rabbit.exchange;
const routingKey = cfg.rabbit.routingKey;
const baseUrl = String(process.env.TWIN_URL || cfg.twin.baseUrl).replace(/\/$/, '');
const token = process.env.EDGE_TOKEN || cfg.twin.edgeToken;
const execFileP = promisify(execFile);

const DEVICE = 'UL03';
const CODE = '37';
const ts = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, init) {
  const res = await fetch(baseUrl + pathname, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'x-edge-token': token, ...(init?.headers ?? {}) },
  });
  const body = await res.json();
  if (!res.ok || body.code !== 200) throw new Error(`${pathname} → ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
  return body.data;
}

async function publish(payload) {
  const conn = await amqp.connect(brokerUrl);
  const ch = await conn.createChannel();
  await ch.assertExchange(exchange, 'direct', { durable: true });
  await ch.assertQueue(queue, { durable: true });
  await ch.bindQueue(queue, exchange, routingKey);
  const ok = ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(payload)), { persistent: true });
  await ch.waitForConfirms?.();
  await sleep(150);
  await ch.close();
  await conn.close();
  if (!ok) throw new Error('publish 返回 false');
}

async function runBridgeOnce() {
  const { stdout, stderr } = await execFileP(process.execPath, [path.join(root, 'scripts', 'wcs-rmq-bridge.mjs'), '--once'], {
    cwd: root,
    env: { ...process.env, TWIN_URL: baseUrl, EDGE_TOKEN: token, RABBITMQ_URL: brokerUrl, WCS_BRIDGE_CONFIG: cfgPath },
    timeout: 30000,
  });
  return (stdout + stderr).trim();
}

async function findAlarm() {
  const data = await api('/api/alarms?limit=100');
  const list = data.items ?? data.alarms ?? data;
  return (Array.isArray(list) ? list : []).find((a) => a.deviceId === DEVICE && a.code === CODE);
}

console.log('[smoke] baseUrl=', baseUrl, 'broker=', brokerUrl, 'queue=', queue);
await api('/api/demo/scenario', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
await sleep(400);

const raisedEvent = {
  eventId: `wcs-smoke-raised-${ts}`,
  deviceId: DEVICE,
  alarmCode: CODE,
  active: true,
  alarmTime: new Date().toISOString(),
};
console.log('[smoke] publish raised:', raisedEvent.eventId);
await publish(raisedEvent);
console.log('[smoke] bridge:', await runBridgeOnce());
await sleep(500);
let alarm = await findAlarm();
if (!alarm) throw new Error('未在 /api/alarms 找到测试告警');
if (alarm.status !== 'active') throw new Error(`期望 active，实际 ${alarm.status}`);
console.log('[smoke] OK active:', alarm.id, alarm.deviceName, alarm.code, alarm.status);

const clearedEvent = {
  eventId: `wcs-smoke-cleared-${ts}`,
  deviceId: DEVICE,
  alarmCode: CODE,
  active: false,
  alarmTime: new Date().toISOString(),
};
console.log('[smoke] publish cleared:', clearedEvent.eventId);
await publish(clearedEvent);
console.log('[smoke] bridge:', await runBridgeOnce());
await sleep(500);
const clearedAlarm = await api(`/api/alarms/${alarm.id}`);
if (!clearedAlarm) throw new Error('清除后未找到测试告警记录');
if (clearedAlarm.status !== 'cleared') throw new Error(`期望 cleared，实际 ${clearedAlarm.status}`);
console.log('[smoke] OK cleared:', clearedAlarm.id, clearedAlarm.status, clearedAlarm.clearedAt);
await api('/api/demo/scenario', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
console.log('\n[smoke] PASSED：RabbitMQ → bridge → /api/ingest/events → 幂等状态机 active/cleared');
