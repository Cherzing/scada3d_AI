/**
 * 边缘网关单元测试（不连接真实 PLC / 后端）：
 *  - S7 地址翻译（DBX/DBW/DBD/DBB → nodes7 原生 X/W/D/B）、点位合并计划、读数归一化
 *  - EdgeEngine：去抖边沿、s7Value 映射、未知码 ALM-*、换码、心跳丢失/恢复 LINK-001、PLC 通信丢失/恢复、
 *    重启后状态/edgeSeq 恢复与 reassert（消除基线盲区）
 *  - OutboxUploader：失败指数退避重试、成功后删除 outbox、重复计数、401 不丢事件
 *  - S7Reader：假 nodes7 连接器验证 initiateConnection/addItems/翻译回调/readAllItems/错误路径
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../config.js';
import { EdgeEngine, LINK_LOSS_CODE, OutboxStore, OutboxUploader } from '../../gateway/edge-state.js';
import {
  S7Reader,
  buildTagPlan,
  normalizeS7Address,
  normalizeRawCode,
  readingsFromValues,
  toBool,
  toNumber,
  type DeviceReading,
  type NodeS7Instance,
} from '../../gateway/s7-reader.js';

process.env.LOG_LEVEL = 'silent';

const cleanEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };

test('normalizeS7Address：DBX/DBW/DBD/DBB 翻译为 nodes7 原生；原生/非 DB 地址透传；非法地址抛错', () => {
  assert.equal(normalizeS7Address('DB120,DBX0.0'), 'DB120,X0.0');
  assert.equal(normalizeS7Address('DB120,DBX0.1'), 'DB120,X0.1');
  assert.equal(normalizeS7Address('DB120,DBW2'), 'DB120,W2');
  assert.equal(normalizeS7Address('DB120,DBD4'), 'DB120,D4');
  assert.equal(normalizeS7Address('DB120,DBB0'), 'DB120,B0');
  assert.equal(normalizeS7Address(' db 122 , dbw 12 '), 'DB122,W12');
  // 已是 nodes7 原生写法：透传
  assert.equal(normalizeS7Address('DB120,X0.0'), 'DB120,X0.0');
  assert.equal(normalizeS7Address('DB120,W2'), 'DB120,W2');
  assert.equal(normalizeS7Address('DB120,D4'), 'DB120,D4');
  assert.equal(normalizeS7Address('DB120,INT6'), 'DB120,INT6');
  assert.equal(normalizeS7Address('DB120,REAL4'), 'DB120,REAL4');
  assert.equal(normalizeS7Address('DB120,DINT8'), 'DB120,DINT8');
  // 非 DB 区域（M/I/Q 等）透传
  assert.equal(normalizeS7Address('M32.2'), 'M32.2');
  assert.equal(normalizeS7Address('mw20'), 'MW20');
  assert.equal(normalizeS7Address('IW2'), 'IW2');

  for (const bad of ['', '   ', 'hello', 'DB120,DBX0', 'DB120,DBX0.8', 'DB0,DBX0.0', 'DB120,DBW2.1', 'DB120,DBZ2', 'DB120', 'DB120,DBX0.0.2']) {
    assert.throws(() => normalizeS7Address(bad), Error, `应拒绝非法地址 ${JSON.stringify(bad)}`);
  }
});

test('buildTagPlan / readingsFromValues：每台 PLC 合并读点，key 为 deviceId.tag，地址已翻译', () => {
  const cfg = loadConfig({ env: cleanEnv });
  const plc = cfg.plcs.plcs.find((p) => p.id === 'PLC-SRM-01')!;
  assert.equal(plc.devices.length, 4);
  const plan = buildTagPlan(plc);
  assert.equal(plan.errors.length, 0);
  // 每台堆垛机 8 个点位（alarmFlag/alarmCode/heartbeat/running/posX/liftY/forkZ/load）
  assert.equal(plan.entries.length, 32);
  assert.equal(plan.addresses['UL01.alarmFlag'], 'DB120,X0.0');
  assert.equal(plan.addresses['UL01.alarmCode'], 'DB120,W2');
  assert.equal(plan.addresses['UL01.heartbeat'], 'DB120,X0.1');
  assert.equal(plan.addresses['UL01.posX'], 'DB120,D4');
  assert.equal(plan.addresses['UL03.load'], 'DB122,X0.3');
  assert.ok(plan.entries.every((e) => e.address === plan.addresses[e.key]));
  assert.equal(new Set(plan.entries.map((e) => e.key)).size, plan.entries.length);

  // 非法地址进入 errors（不抛异常；由 CLI dry-run/启动阶段统一报错）
  const broken = {
    ...plc,
    devices: [
      ...plc.devices.slice(0, 1),
      { id: 'UL99', tags: { alarmFlag: 'DB999,DBX9.9', heartbeat: 'DB999,DBX0.1' } },
    ],
  };
  const badPlan = buildTagPlan(broken);
  assert.equal(badPlan.errors.length, 1);
  assert.equal(badPlan.errors[0]!.deviceId, 'UL99');
  assert.match(badPlan.errors[0]!.error, /位号/);

  const readings = readingsFromValues(plc, {
    'UL01.alarmFlag': true,
    'UL01.alarmCode': 20,
    'UL01.heartbeat': true,
    'UL02.alarmFlag': false,
    'UL02.alarmCode': 0,
    'UL02.heartbeat': true,
  });
  assert.equal(readings.length, 4);
  assert.deepEqual(readings[0], { deviceId: 'UL01', flagRaw: true, codeRaw: 20, heartbeatRaw: true });
  assert.deepEqual(readings[1], { deviceId: 'UL02', flagRaw: false, codeRaw: 0, heartbeatRaw: true });
  assert.deepEqual(readings[2], { deviceId: 'UL03', flagRaw: undefined, codeRaw: undefined, heartbeatRaw: undefined });

  // 值归一化
  assert.equal(toBool(true), true);
  assert.equal(toBool(1), true);
  assert.equal(toBool(0), false);
  assert.equal(toBool('TRUE'), true);
  assert.equal(toBool('0'), false);
  assert.equal(toBool(undefined, false), false);
  assert.equal(toNumber('129'), 129);
  assert.equal(toNumber(true), 1);
  assert.equal(toNumber(undefined, -1), -1);
  assert.equal(normalizeRawCode(129), '129');
  assert.equal(normalizeRawCode(0), '0');
  assert.equal(normalizeRawCode(undefined), '');
  assert.equal(normalizeRawCode(true), '1');
});

/* --------------------------- EdgeEngine 测试脚手架 ------------------------- */

function buildEngineHarness(options: { store?: OutboxStore; debouncePolls?: number; heartbeatTimeoutMs?: number; startAtMs?: number } = {}) {
  const cfg = loadConfig({ env: cleanEnv });
  // 注入 s7Value，验证“alarmCode 原始值 → profile.code”映射
  const devices = JSON.parse(JSON.stringify(cfg.devices)) as typeof cfg.devices;
  for (const item of devices.alarmProfiles.stacker!) {
    if (item.code === '20') item.s7Value = 20;
    if (item.code === '37') item.s7Value = 37;
  }
  const store = options.store ?? new OutboxStore(':memory:');
  const startAtMs = options.startAtMs ?? 10_000;
  // 仅保留 PLC-SRM-01，便于对 4 台设备（UL01..UL04）的心跳/链路做确定性断言（其余 PLC 不会产生读数）。
  const plcs = { version: cfg.plcs.version, plcs: cfg.plcs.plcs.filter((p) => p.id === 'PLC-SRM-01') };
  const engine = new EdgeEngine({
    store,
    plcs,
    devices,
    debouncePolls: options.debouncePolls ?? 2,
    heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 500,
    startAtMs,
  });
  const plc = cfg.plcs.plcs.find((p) => p.id === 'PLC-SRM-01')!;
  const devicesOfPlc = plc.devices.map((d) => d.id);
  /** 构造一台 PLC 的全部设备读数；默认全部正常（flag=false, code=0, heartbeat=true）。 */
  const readings = (overrides: Record<string, Partial<DeviceReading>> = {}, nowMs = 0): DeviceReading[] =>
    devicesOfPlc.map((deviceId) => ({
      deviceId,
      flagRaw: false,
      codeRaw: 0,
      heartbeatRaw: true,
      ...(overrides[deviceId] ?? {}),
    }));
  return { cfg, plc, devices, store, engine, devicesOfPlc, readings, startAtMs };
}

test('EdgeEngine：去抖 2 次确认边沿；s7Value→code 映射；重复读数不重复发事件；未知码 ALM-<value>', () => {
  const h = buildEngineHarness();
  try {
    // t=10000 全正常（pending C=1）
    assert.deepEqual(h.engine.ingestReadings(h.readings(), 10_000), []);
    // t=10100 UL01 报警：flag=true, code=122 → 20（只累计 1 次，未确认）
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_100), []);
    // t=10200 仍为同一状态 → 第 2 次确认 → raised
    const raised = h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_200);
    assert.equal(raised.length, 1);
    const ev = raised[0]!;
    assert.equal(ev.deviceId, 'UL01');
    assert.equal(ev.code, '20');
    assert.equal(ev.state, 'raised');
    assert.equal(ev.source, 's7');
    assert.equal(ev.sourceTs, 10_200);
    assert.equal(ev.edgeSeq, 1);
    assert.match(ev.eventId, /^[0-9a-f-]{36}$/);
    assert.equal(h.engine.edgeSeq, 1);
    assert.equal(h.engine.getDeviceState('UL01')?.raisedCode, '20');
    assert.equal(h.store.pendingCount(), 1);
    // 持续报警：不再产生新事件
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_300), []);
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_400), []);
    assert.equal(h.engine.edgeSeq, 1);
    // 单次毛刺（只 1 次）不产生事件；期间 UL01 保持报警
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL02: { flagRaw: true, codeRaw: 37 } }), 10_500), []);
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_600), []);
    assert.equal(h.engine.getDeviceState('UL02')?.raisedCode, null);
    assert.equal(h.store.pendingCount(), 1);

    // 未登记原始码 → ALM-<value>；空码 → ALM-UNKNOWN；mapped 118 → 37
    assert.equal(h.engine.resolveAlarmCode('UL01', 999), 'ALM-999');
    assert.equal(h.engine.resolveAlarmCode('UL01', undefined), 'ALM-UNKNOWN');
    assert.equal(h.engine.resolveAlarmCode('UL01', ''), 'ALM-UNKNOWN');
    assert.equal(h.engine.resolveAlarmCode('UL01', 37), '37');
    assert.equal(h.engine.resolveAlarmCode('UNKNOWN-DEVICE', 77), 'ALM-77');
  } finally {
    h.store.close();
  }
});

test('EdgeEngine：换码先 cleared 旧码再 raised 新码；清除；未知码产生 ALM-<value>', () => {
  const h = buildEngineHarness();
  try {
    const raise = (codeRaw: number, now: number): ReturnType<typeof h.engine.ingestReadings> => {
      h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw } }), now - 100);
      return h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw } }), now);
    };
    const first = raise(20, 20_000);
    assert.equal(first.length, 1);
    assert.equal(first[0]!.code, '20');

    // 切换告警码 122 → 118：同一时刻先 cleared 20，再 raised 37（连续 edgeSeq）
    const switched = raise(37, 21_000);
    assert.equal(switched.length, 2);
    assert.deepEqual(switched.map((e) => `${e.state}:${e.code}`), ['cleared:20', 'raised:37']);
    assert.equal(switched[0]!.edgeSeq + 1, switched[1]!.edgeSeq);
    assert.equal(switched[0]!.deviceId, 'UL01');
    assert.equal(switched[0]!.sourceTs, 21_000);
    assert.equal(h.engine.getDeviceState('UL01')?.raisedCode, '37');

    // 切到未登记原始码 999 → 旧码 cleared + ALM-999 raised
    const unknown = raise(999, 22_000);
    assert.deepEqual(unknown.map((e) => `${e.state}:${e.code}`), ['cleared:37', 'raised:ALM-999']);
    assert.equal(h.engine.getDeviceState('UL01')?.raisedCode, 'ALM-999');

    // 告警恢复：flag=false 连续 2 次 → cleared
    h.engine.ingestReadings(h.readings(), 23_000);
    const cleared = h.engine.ingestReadings(h.readings(), 23_100);
    assert.equal(cleared.length, 1);
    assert.equal(cleared[0]!.state, 'cleared');
    assert.equal(cleared[0]!.code, 'ALM-999');
    assert.equal(h.engine.getDeviceState('UL01')?.raisedCode, null);
    // 再次正常读数：无事件
    assert.deepEqual(h.engine.ingestReadings(h.readings(), 23_200), []);
    assert.equal(h.store.pendingCount(), 6); // 1 raise122 + 2 switch + 2 switch + 1 clear
  } finally {
    h.store.close();
  }
});

test('EdgeEngine：心跳超时产生 LINK-001 raised，心跳恢复产生 cleared；PLC 通信丢失/恢复同理', () => {
  const h = buildEngineHarness({ heartbeatTimeoutMs: 500 });
  try {
    // 基线：t=10_000 心跳 true，其余正常（无事件）
    h.engine.ingestReadings(h.readings(), 10_000);
    assert.deepEqual(h.engine.evaluateLinks(10_400), []); // 未超时

    // 心跳不再为 true：t=10_501 超过 500ms → 4 台设备 LINK-001 raised（不再读 flag）
    const lost = h.engine.evaluateLinks(10_501);
    assert.equal(lost.length, 4);
    for (const ev of lost) {
      assert.equal(ev.code, LINK_LOSS_CODE);
      assert.equal(ev.state, 'raised');
      assert.equal(ev.sourceTs, 10_501);
    }
    assert.deepEqual(new Set(lost.map((e) => e.deviceId)), new Set(['UL01', 'UL02', 'UL03', 'UL04']));
    assert.ok(lost.every((e) => e.edgeSeq >= 1));
    for (const id of h.devicesOfPlc) {
      assert.equal(h.engine.getDeviceState(id)?.linkDown, true);
      assert.equal(h.engine.getDeviceState(id)?.raisedCode, null);
    }
    assert.equal(lost[0]!.edgeSeq + 1, lost[1]!.edgeSeq);
    // 再次 evaluateLinks：无重复事件
    assert.deepEqual(h.engine.evaluateLinks(10_600), []);

    // 心跳恢复：读一次 heartbeat=true → evaluateLinks → 4 条 LINK-001 cleared
    h.engine.ingestReadings(h.readings(), 10_700);
    const recovered = h.engine.evaluateLinks(10_700);
    assert.equal(recovered.length, 4);
    assert.ok(recovered.every((e) => e.code === LINK_LOSS_CODE && e.state === 'cleared'));
    for (const id of h.devicesOfPlc) assert.equal(h.engine.getDeviceState(id)?.linkDown, false);

    // 恢复后的下一个 flag 仍为 true → 经去抖重新 raised 真实告警（不会因 link 丢失而漏报）
    h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_800);
    const reRaised = h.engine.ingestReadings(h.readings({ UL01: { flagRaw: true, codeRaw: 20 } }), 10_900);
    assert.equal(reRaised.length, 1);
    assert.equal(reRaised[0]!.state, 'raised');
    assert.equal(reRaised[0]!.code, '20');

    // PLC 级通信丢失：立即为 4 台设备产生 LINK-001 raised；恢复时 cleared
    const plcLost = h.engine.setPlcDown('PLC-SRM-01', true, 11_000);
    assert.equal(plcLost.length, 4);
    assert.ok(plcLost.every((e) => e.code === LINK_LOSS_CODE && e.state === 'raised'));
    assert.deepEqual(h.engine.downPlcs(), ['PLC-SRM-01']);
    assert.equal(h.engine.getDeviceState('UL01')?.raisedCode, null);
    // PLC down 期间读数被忽略（不产生真实告警）
    assert.deepEqual(h.engine.ingestReadings(h.readings({ UL02: { flagRaw: true, codeRaw: 20 } }), 11_100), []);
    assert.equal(h.engine.getDeviceState('UL02')?.raisedCode, null);
    const plcUp = h.engine.setPlcDown('PLC-SRM-01', false, 11_200);
    assert.equal(plcUp.length, 4);
    assert.ok(plcUp.every((e) => e.code === LINK_LOSS_CODE && e.state === 'cleared'));
    assert.deepEqual(h.engine.downPlcs(), []);
  } finally {
    h.store.close();
  }
});

test('EdgeEngine 重启恢复：edgeSeq 延续、raisedCode/linkDown 恢复，reassert 为未恢复故障重发 raised', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scada3d-gateway-engine-'));
  const dbPath = path.join(dir, 'outbox.sqlite');
  try {
    // ---- 第一次生命周期 ----
    const store1 = new OutboxStore(dbPath);
    const h1 = buildEngineHarness({ store: store1, heartbeatTimeoutMs: 500 });
    // UL01 持续报警 → raised（edgeSeq=1）；UL03 无心跳 → LINK-001 raised（期间 UL02/UL04 未心跳也会 link down…）
    h1.engine.ingestReadings(
      h1.readings({ UL01: { flagRaw: true, codeRaw: 20 }, UL02: { heartbeatRaw: false }, UL04: { heartbeatRaw: false } }),
      10_000,
    );
    const raised1 = h1.engine.ingestReadings(
      h1.readings({ UL01: { flagRaw: true, codeRaw: 20 }, UL02: { heartbeatRaw: false }, UL04: { heartbeatRaw: false } }),
      10_100,
    );
    assert.equal(raised1.length, 1);
    // 10_500 时 UL01/UL03 心跳仍为 true（刷新心跳时间），UL02/UL04 一直 false；随后 10_700 只有 UL02/UL04 超时
    h1.engine.ingestReadings(
      h1.readings({ UL01: { flagRaw: true, codeRaw: 20 }, UL02: { heartbeatRaw: false }, UL04: { heartbeatRaw: false } }),
      10_500,
    );
    const linkLost = h1.engine.evaluateLinks(10_700);
    assert.equal(linkLost.length, 2);
    assert.deepEqual(new Set(linkLost.map((e) => e.deviceId)), new Set(['UL02', 'UL04']));
    const seqBefore = h1.engine.edgeSeq;
    assert.equal(seqBefore, 3);
    const pendingBefore = store1.pendingCount();
    assert.equal(pendingBefore, 3);
    store1.close();

    // ---- 第二次生命周期（同一 outbox DB）----
    const store2 = new OutboxStore(dbPath);
    const h2 = buildEngineHarness({ store: store2, heartbeatTimeoutMs: 500, startAtMs: 50_000 });
    try {
      assert.equal(h2.engine.edgeSeq, seqBefore);
      assert.equal(h2.engine.getDeviceState('UL01')?.raisedCode, '20');
      assert.equal(h2.engine.getDeviceState('UL02')?.linkDown, true);
      assert.equal(h2.engine.getDeviceState('UL04')?.linkDown, true);
      assert.equal(h2.engine.getDeviceState('UL03')?.linkDown, false);
      assert.equal(h2.engine.pendingFaults().length, 3);

      // 启动基线重声明：UL01 raised 20 + UL02/UL04 LINK-001 raised（新 eventId、edgeSeq 继续）
      const reasserted = h2.engine.reassertOnStartup(50_000);
      assert.equal(reasserted.length, 3);
      assert.ok(reasserted.every((e) => e.state === 'raised' && e.sourceTs === 50_000));
      assert.deepEqual(
        reasserted.map((e) => `${e.deviceId}:${e.code}`).sort(),
        ['UL01:20', 'UL02:LINK-001', 'UL04:LINK-001'],
      );
      assert.equal(reasserted[0]!.edgeSeq, seqBefore + 1);
      assert.equal(h2.engine.edgeSeq, seqBefore + 3);
      assert.equal(store2.pendingCount(), pendingBefore + 3);
      // eventId 全新（服务端按新事件处理：同码合并 repeatCount，或重建丢失的实例）
      assert.ok(reasserted.every((e) => !raised1.some((old) => old.eventId === e.eventId)));
      // 再调一次 reassert 不应重复（调用方只在启动时调一次；这里仅验证幂等语义由服务端合并承担）
      // 持久化状态：重启后再读应包含新 edgeSeq 与相同 raised/link 状态
      const persisted = JSON.parse(store2.getState('engine')!);
      assert.equal(persisted.edgeSeq, seqBefore + 3);
      assert.equal(persisted.devices.UL01.raisedCode, '20');
      assert.equal(persisted.devices.UL02.linkDown, true);
    } finally {
      store2.close();
    }
  } finally {
    // Windows 上 WAL/SHM 文件句柄释放可能有短暂延迟：清理失败不影响断言结果（仅残留临时目录）。
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }
});

/* ------------------------------ OutboxUploader ----------------------------- */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('OutboxUploader：失败指数退避（同一 eventId 重试）→ 成功后删除 outbox；重复计数；断言携带 x-edge-token', async () => {
  const store = new OutboxStore(':memory:');
  try {
    const event = {
      eventId: 'upload-evt-1',
      deviceId: 'UL01',
      code: '20',
      state: 'raised' as const,
      source: 's7' as const,
      sourceTs: 1000,
      edgeSeq: 1,
    };
    store.enqueue(event);
    assert.equal(store.enqueue({ ...event }), false); // eventId 唯一
    assert.equal(store.pendingCount(), 1);

    const calls: Array<{ url: string; init: RequestInit }> = [];
    let mode: 'fail' | 'ok' = 'fail';
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (mode === 'fail') throw new TypeError('fetch failed (simulated backend down)');
      return jsonResponse({ code: 200, msg: 'ok', data: { accepted: 0, duplicates: 1, rejected: 0, errors: [], applied: 0, ignored: 0, emitted: 0, queued: 0 } });
    }) as typeof fetch;

    const uploader = new OutboxUploader({
      store,
      backendUrl: 'http://backend.test:8787/',
      token: 'token-abc',
      fetchImpl: fakeFetch,
      baseBackoffMs: 50,
      maxBackoffMs: 100,
      intervalMs: 60_000,
      requestTimeoutMs: 2000,
    });

    // 第一次 flush：后端不可用 → 标记失败（attempts=1，next_attempt_at 在将来）
    const r1 = await uploader.flush();
    assert.deepEqual(r1, { sent: 0, failed: true });
    assert.equal(store.pendingCount(), 1);
    assert.equal(uploader.stats.failed, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'http://backend.test:8787/api/ingest/events');
    const headers = calls[0]!.init.headers as Record<string, string>;
    assert.equal(headers['x-edge-token'], 'token-abc');
    assert.equal(headers['content-type'], 'application/json');
    const sentBody = JSON.parse(String(calls[0]!.init.body)) as { events: Array<{ eventId: string }> };
    assert.equal(sentBody.events[0]!.eventId, 'upload-evt-1');
    const failedRow = store.peek(1)[0]!;
    assert.equal(failedRow.attempts, 1);
    assert.ok(failedRow.nextAttemptAt > Date.now() - 100);
    assert.match(failedRow.lastError ?? '', /simulated backend down/);

    // 退避未到期：dueEvents 为空 → flush 不发起请求
    assert.equal(store.dueEvents(Date.now(), 10).length, 0);
    const r2 = await uploader.flush();
    assert.deepEqual(r2, { sent: 0, failed: false });
    assert.equal(calls.length, 1);

    // 等到退避到期，后端恢复 → 同一 eventId 重试成功；服务端回 duplicates=1 → 删除 outbox
    await new Promise((resolve) => setTimeout(resolve, 120));
    mode = 'ok';
    const r3 = await uploader.flush();
    assert.deepEqual(r3, { sent: 1, failed: false });
    assert.equal(calls.length, 2);
    const retryBody = JSON.parse(String(calls[1]!.init.body)) as { events: Array<{ eventId: string; edgeSeq: number }> };
    assert.equal(retryBody.events[0]!.eventId, 'upload-evt-1'); // 重试不换 eventId
    assert.equal(retryBody.events[0]!.edgeSeq, 1);
    assert.equal(store.pendingCount(), 0);
    assert.equal(uploader.stats.sent, 1);
    assert.equal(uploader.stats.batches, 1);
    assert.equal(uploader.stats.duplicates, 1);
    assert.equal(uploader.stats.lastError, null);

    // 401（令牌错误）：不丢事件，保留 outbox 并退避重试
    store.enqueue({ ...event, eventId: 'upload-evt-2', edgeSeq: 2 });
    const callsBefore = calls.length;
    const fake401 = (async () => jsonResponse({ code: 401, msg: '无效的边缘接入令牌', data: null }, 401)) as typeof fetch;
    const uploader401 = new OutboxUploader({
      store,
      backendUrl: 'http://backend.test:8787',
      token: 'wrong',
      fetchImpl: fake401,
      baseBackoffMs: 50,
      maxBackoffMs: 100,
      intervalMs: 60_000,
    });
    const r4 = await uploader401.flush();
    assert.equal(r4.failed, true);
    assert.equal(r4.sent, 0);
    assert.equal(store.pendingCount(), 1);
    assert.match(uploader401.stats.lastError ?? '', /HTTP 401/);
    assert.equal(callsBefore + 0, calls.length); // fake401 不写入 calls
    await uploader.stop();
    await uploader401.stop();
  } finally {
    store.close();
  }
});

/* --------------------------------- S7Reader -------------------------------- */

test('S7Reader：使用假 nodes7 连接器验证 initiateConnection → setTranslationCB/addItems → readAllItems；错误路径 reject', async () => {
  const cfg = loadConfig({ env: cleanEnv });
  const plc = cfg.plcs.plcs.find((p) => p.id === 'PLC-SRM-01')!;
  const calls: string[] = [];
  // 用对象容纳由回调写入的捕获值，避免 TS 对闭包内赋值的控制流收窄。
  const captured: {
    translation: ((tag: string) => string | undefined) | null;
    addedItems: string[];
    connectError: unknown;
    readBad: boolean;
    lastConnectParams: Record<string, unknown> | null;
  } = { translation: null, addedItems: [], connectError: undefined, readBad: false, lastConnectParams: null };

  const fakeFactory = (): NodeS7Instance => ({
    initiateConnection(params, callback) {
      captured.lastConnectParams = params;
      calls.push('initiateConnection');
      setImmediate(() => callback(captured.connectError));
    },
    setTranslationCB(cb) {
      captured.translation = cb;
      calls.push('setTranslationCB');
    },
    addItems(items) {
      captured.addedItems = Array.isArray(items) ? items : [items];
      calls.push('addItems');
    },
    readAllItems(cb) {
      calls.push('readAllItems');
      setImmediate(() => {
        if (captured.readBad) cb(true, {});
        else {
          const values: Record<string, unknown> = {};
          for (const key of captured.addedItems) values[key] = key.endsWith('.alarmFlag') ? true : key.endsWith('.alarmCode') ? 20 : 1;
          cb(false, values);
        }
      });
    },
    dropConnection(cb) {
      calls.push('dropConnection');
      cb?.();
    },
  });

  const reader = new S7Reader({ plc, connectionFactory: fakeFactory, timeoutMs: 1000 });
  assert.equal(reader.connected, false);
  assert.equal(reader.tagCount, 32);

  await reader.connect();
  assert.equal(reader.connected, true);
  assert.deepEqual(calls.slice(0, 3), ['initiateConnection', 'setTranslationCB', 'addItems']);
  const connectParams = captured.lastConnectParams as Record<string, unknown>;
  assert.equal(connectParams.host, '192.168.10.11');
  assert.equal(connectParams.port, 102);
  assert.equal(connectParams.rack, 0);
  assert.equal(connectParams.slot, 1);
  assert.equal(captured.addedItems.length, 32);
  assert.ok(captured.addedItems.includes('UL01.alarmFlag'));
  // 翻译回调返回规范化后的 nodes7 地址
  const translate = captured.translation as (tag: string) => string | undefined;
  assert.equal(translate('UL01.alarmFlag'), 'DB120,X0.0');
  assert.equal(translate('UL01.alarmCode'), 'DB120,W2');
  assert.equal(translate('UL04.posX'), 'DB123,D4');
  assert.equal(translate('NO_SUCH_TAG'), undefined);

  const values = await reader.readAll();
  assert.equal(Object.keys(values).length, 32);
  assert.equal(values['UL01.alarmFlag'], true);
  assert.equal(values['UL01.alarmCode'], 20);
  const parsed = readingsFromValues(plc, values);
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed[0], { deviceId: 'UL01', flagRaw: true, codeRaw: 20, heartbeatRaw: 1 });

  // 质量不良（anythingBad=true）→ readAll reject
  captured.readBad = true;
  await assert.rejects(() => reader.readAll(), /质量不良/);
  captured.readBad = false;

  // 连接失败 → connect reject
  reader.drop();
  assert.equal(reader.connected, false);
  captured.connectError = new Error('ECONNREFUSED');
  await assert.rejects(() => reader.connect(), /ECONNREFUSED/);
  assert.equal(reader.connected, false);

  // 非法点位地址 → 构造 S7Reader 时直接抛错
  const brokenPlc = { ...plc, devices: [{ id: 'X1', tags: { alarmFlag: 'bad-address' } }] };
  assert.throws(() => new S7Reader({ plc: brokenPlc, connectionFactory: fakeFactory }), /点位地址非法/);
});
