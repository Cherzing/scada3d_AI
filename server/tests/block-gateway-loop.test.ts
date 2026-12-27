import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { loadIoConfig } from '../../gateway/io-config.js';
import { runBlockGateway } from '../../gateway/block-index.js';
import { STACKER_BLOCK_BYTES } from '../../shared/s7-block.js';
import type { IoPlcConfig } from '../../gateway/io-config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const io = loadIoConfig(path.join(ROOT, 'config'));
const cfg = loadConfig({ env: {} });

function s7String(buf: Uint8Array, off: number, max: number, val: string): void {
  buf[off] = max;
  buf[off + 1] = val.length;
  for (let i = 0; i < val.length; i += 1) buf[off + 2 + i] = val.charCodeAt(i) & 0xff;
}
function i16(buf: Uint8Array, off: number, v: number): void {
  buf[off] = (v >> 8) & 0xff;
  buf[off + 1] = v & 0xff;
}
function i32(buf: Uint8Array, off: number, v: number): void {
  buf[off] = (v >>> 24) & 0xff;
  buf[off + 1] = (v >>> 16) & 0xff;
  buf[off + 2] = (v >>> 8) & 0xff;
  buf[off + 3] = v & 0xff;
}

function stackerBlock(name: string, opts: { isException?: boolean; code?: number; xPos?: number } = {}): Uint8Array {
  const buf = new Uint8Array(STACKER_BLOCK_BYTES);
  s7String(buf, 0, 4, name);
  i32(buf, 6, 6);
  i32(buf, 10, 2);
  i32(buf, 14, opts.xPos ?? 60000);
  i32(buf, 18, 9000);
  i32(buf, 22, 60000);
  i32(buf, 26, 60000);
  i32(buf, 30, 60000);
  i32(buf, 34, 60000);
  i16(buf, 38, 0x7004);
  buf[166] = opts.isException ? 1 : 0;
  i32(buf, 180, opts.code ?? 0);
  i16(buf, 228, 1);
  i16(buf, 230, 1);
  i16(buf, 232, 1);
  i16(buf, 234, 1);
  return buf;
}

function conveyorBlock(plcName: string, name: string, opts: { isAbnormal?: boolean; code?: number } = {}): Uint8Array {
  const buf = new Uint8Array(64);
  s7String(buf, 0, 4, plcName);
  s7String(buf, 6, 6, name);
  i16(buf, 14, 2);
  i16(buf, 16, 2);
  i16(buf, 18, 1);
  i16(buf, 20, 0x7004);
  buf[22] = 1;
  s7String(buf, 24, 10, '8888888888');
  buf[36] = opts.isAbnormal ? 1 : 0;
  s7String(buf, 38, 20, '2026-11-25 03:56:02.');
  i16(buf, 60, opts.code ?? 0);
  return buf;
}

function blockFor(plc: IoPlcConfig, opts: { exception?: boolean } = {}): Uint8Array {
  if (plc.kind === 'stacker') {
    const id = plc.devices[0]!.id;
    // 只让 UL01 报异常（code 20 = 短叉出叉超时）；其余正常
    return stackerBlock(id.replace('UL', 'UL'), { isException: id === 'UL01' && opts.exception === true, code: id === 'UL01' ? 20 : 0 });
  }
  const buf = new Uint8Array(plc.blockBytes);
  plc.devices.forEach((d, i) => {
    buf.set(conveyorBlock(plc.id.replace('PLC-CP', 'PL'), d.id, { isAbnormal: d.id === 'P32001' && opts.exception === true, code: d.id === 'P32001' ? 1 : 0 }), i * 64);
  });
  return buf;
}

test('整块网关循环（假 reader + 假 fetch）：状态推 /api/ingest/state，告警走 /api/ingest/events（UL01→20 映射、P32001→CONV-1 兜底）', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 's7-gw-test-'));
  const statePosts: Array<{ url: string; token: string | null; body: any }> = [];
  const eventPosts: Array<{ url: string; token: string | null; body: any }> = [];
  const fetchImpl = (async (input: any, init?: any) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const token = headers['x-edge-token'] ?? null;
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.endsWith('/api/ingest/state')) {
      statePosts.push({ url, token, body });
      return new Response(JSON.stringify({ code: 200, data: { accepted: true, applied: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.endsWith('/api/ingest/events')) {
      eventPosts.push({ url, token, body });
      return new Response(JSON.stringify({ code: 200, data: { accepted: body.events?.length ?? 0, duplicates: 0, rejected: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;

  const readerFactory = (plc: IoPlcConfig) => ({
    connected: true,
    async connect() {},
    async readBlock() {
      return blockFor(plc, { exception: true });
    },
    drop() {},
  });

  try {
    const code = await runBlockGateway({
      cfg,
      io,
      cli: {
        dryRun: false,
        observe: false,
        token: 'tok-loop',
        outbox: path.join(dir, 'outbox.sqlite'),
        durationSeconds: 1.2,
        debouncePolls: 1,
        failThreshold: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 500,
        statePushMs: 200,
      },
      readerFactory,
      fetchImpl,
      installSignals: false,
    });
    assert.equal(code, 0);
    // 状态：15 台 PLC 各推至少一次；合并后包含 12 stackerStates + 36 conveyorStates + 12 cranes + 3 conveyors
    assert.ok(statePosts.length > 0, '应推送 /api/ingest/state');
    const last = statePosts[statePosts.length - 1]!;
    assert.equal(last.token, 'tok-loop');
    assert.equal(last.body.stackerStates.length, 12);
    assert.equal(last.body.conveyorStates.length, 36);
    assert.equal(last.body.cranes.length, 12);
    assert.equal(last.body.conveyors.length, 3);
    // 输送机：P32001 异常 → CP32 整线 alarm=true；CP33/CP34 正常；running 一律 false（不猜）
    const cp32 = last.body.conveyors.find((c: any) => c.id === 'CP32');
    assert.equal(cp32.alarm, true);
    assert.equal(cp32.total, 13);
    assert.equal(cp32.abnormal, 1);
    assert.equal(cp32.running, false);
    assert.equal(last.body.conveyors.find((c: any) => c.id === 'CP33').alarm, false);
    assert.equal(last.body.conveyors.find((c: any) => c.id === 'CP34').alarm, false);
    // 堆垛机：UL01 位置按标定映射到 x0..x1
    const ul01 = last.body.cranes.find((c: any) => c.id === 'UL01');
    assert.ok(ul01.x >= 23.467 && ul01.x <= 137.47);
    assert.equal(ul01.state, 'alarm');
    // 告警事件：UL01/20（短叉出叉超时）与 P32001/CONV-1；其余正常设备无事件
    const events = eventPosts.flatMap((p) => p.body.events ?? []);
    assert.ok(events.some((e: any) => e.deviceId === 'UL01' && e.code === '20' && e.state === 'raised'));
    assert.ok(events.some((e: any) => e.deviceId === 'P32001' && e.code === 'CONV-1' && e.state === 'raised'));
    assert.equal(events.some((e: any) => e.deviceId === 'UL02'), false);
    assert.equal(events.some((e: any) => e.deviceId === 'P32003'), false);
    // 不产生 LINK-001（无心跳位、PLC 都正常）
    assert.equal(events.some((e: any) => e.code === 'LINK-001'), false);
    // 事件走 at-least-once 上传，带 token
    assert.ok(eventPosts.every((p) => p.token === 'tok-loop'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('整块网关循环：PLC 连续读取失败达到阈值 → 该 PLC 下设备 LINK-001；恢复后 cleared', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 's7-gw-fail-'));
  const eventPosts: any[] = [];
  const fetchImpl = (async (input: any, init?: any) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (url.endsWith('/api/ingest/state')) {
      return new Response(JSON.stringify({ code: 200, data: { accepted: true, applied: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    eventPosts.push(...(body.events ?? []));
    return new Response(JSON.stringify({ code: 200, data: { accepted: body.events?.length ?? 0, duplicates: 0, rejected: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

  // UL02 前 2 次读取失败，之后恢复
  let ul02Calls = 0;
  const readerFactory = (plc: IoPlcConfig) => ({
    connected: false,
    async connect() {
      this.connected = true;
    },
    async readBlock() {
      if (plc.id === 'PLC-UL02') {
        ul02Calls += 1;
        if (ul02Calls <= 2) {
          this.connected = false;
          throw new Error('simulated read failure');
        }
      }
      return blockFor(plc, { exception: false });
    },
    drop() {
      this.connected = false;
    },
  });

  try {
    const code = await runBlockGateway({
      cfg,
      io,
      cli: {
        dryRun: false,
        observe: false,
        token: 'tok-fail',
        outbox: path.join(dir, 'outbox.sqlite'),
        durationSeconds: 1.5,
        debouncePolls: 1,
        failThreshold: 1,
        backoffBaseMs: 80,
        backoffMaxMs: 200,
        statePushMs: 200,
      },
      readerFactory,
      fetchImpl,
      installSignals: false,
    });
    assert.equal(code, 0);
    assert.ok(ul02Calls >= 3, `UL02 应重试并恢复（calls=${ul02Calls}）`);
    const linkRaised = eventPosts.filter((e) => e.deviceId === 'UL02' && e.code === 'LINK-001' && e.state === 'raised');
    const linkCleared = eventPosts.filter((e) => e.deviceId === 'UL02' && e.code === 'LINK-001' && e.state === 'cleared');
    assert.ok(linkRaised.length >= 1, 'UL02 应产生 LINK-001 raised');
    assert.ok(linkCleared.length >= 1, 'UL02 恢复后应产生 LINK-001 cleared');
    // 只影响 UL02 这一台；其他 PLC 不产生 LINK-001
    assert.equal(eventPosts.some((e) => e.code === 'LINK-001' && e.deviceId !== 'UL02'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('端到端：整块网关 → 真实 server（http 模式）：/api/state 有 12 stackerStates + 36 conveyorStates，KPI/告警正确', async () => {
  const { startTestRuntime, TEST_EDGE_TOKEN } = await import('./helpers.js');
  const rt = await startTestRuntime({ overrides: { source: { mode: 'http' }, push: { telemetryHz: 20, metricsHz: 10 } } });
  const dir = mkdtempSync(path.join(os.tmpdir(), 's7-gw-e2e-'));
  try {
    const code = await runBlockGateway({
      cfg: loadConfig({ env: { EDGE_TOKEN: TEST_EDGE_TOKEN } }),
      io,
      cli: {
        dryRun: false,
        observe: false,
        token: TEST_EDGE_TOKEN,
        backend: rt.baseUrl,
        outbox: path.join(dir, 'outbox.sqlite'),
        durationSeconds: 1.4,
        debouncePolls: 1,
        failThreshold: 3,
        backoffBaseMs: 100,
        backoffMaxMs: 500,
        statePushMs: 200,
      },
      readerFactory: (plc) => ({
        connected: true,
        async connect() {},
        async readBlock() {
          return blockFor(plc, { exception: true });
        },
        drop() {},
      }),
      installSignals: false,
    });
    assert.equal(code, 0);
    const res = await fetch(`${rt.baseUrl}/api/state`, { headers: { 'x-edge-token': TEST_EDGE_TOKEN } });
    assert.equal(res.status, 200);
    const env = (await res.json()) as any;
    const state = env.data;
    assert.equal(state.telemetry.synthetic, false);
    assert.equal(state.telemetry.stackerStates.length, 12);
    assert.equal(state.telemetry.conveyorStates.length, 36);
    assert.equal(state.telemetry.cranes.length, 12);
    assert.equal(state.telemetry.conveyors.length, 3);
    assert.equal(state.metrics.site.conveyorReported, 36);
    assert.equal(state.metrics.site.conveyorOnline, 36);
    assert.equal(state.metrics.site.conveyorAbnormal, 1);
    const lines = state.metrics.site.conveyorLines;
    assert.equal(lines.find((l: any) => l.id === 'CP32').alarm, true);
    assert.equal(lines.find((l: any) => l.id === 'CP33').alarm, false);
    assert.equal(lines.find((l: any) => l.id === 'CP34').alarm, false);
    assert.equal(state.metrics.site.stackerReported, 12);
    assert.equal(state.metrics.site.stackerAlarm, 1); // UL01 isException
    // 告警：UL01/20 → 短叉出叉超时；P32001/CONV-1 → 未登记告警 CONV-1
    const alarms = state.alarms as any[];
    const ul = alarms.find((a) => a.deviceId === 'UL01' && a.status === 'active');
    assert.ok(ul, '应有 UL01 活跃告警');
    assert.equal(ul.label, '短叉出叉超时');
    assert.equal(ul.code, '20');
    const pv = alarms.find((a) => a.deviceId === 'P32001' && a.status === 'active');
    assert.ok(pv, '应有 P32001 活跃告警');
    assert.equal(pv.code, 'CONV-1');
    assert.equal(pv.label, '输送机异常（原始码 1）');
    assert.equal(pv.floor, '3F');
  } finally {
    await rt.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
