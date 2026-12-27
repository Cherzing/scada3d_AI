import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot, loadConfig } from '../config.js';
import {
  flattenIoDevices,
  ioSummary,
  ioToPlcsFile,
  isPlaceholderHost,
  loadIoConfig,
  validateIoConfig,
  type IoConfig,
} from '../../gateway/io-config.js';
import { EdgeEngine, OutboxStore } from '../../gateway/edge-state.js';
import { planBlockChunks, assembleBlock } from '../../gateway/block-reader.js';
import { CONVEYOR_BLOCK_BYTES, STACKER_BLOCK_BYTES } from '../../shared/s7-block.js';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

test('config/io.yaml：15 台 PLC / 48 台设备（12 堆垛机 + 36 输送机），真实 IP，DB1000/DB7000', () => {
  const loaded = loadIoConfig(path.join(ROOT, 'config'));
  const cfg = loaded.config;
  const summary = ioSummary(cfg);
  assert.equal(summary.plcCount, 15);
  assert.equal(summary.deviceCount, 48);
  assert.equal(summary.stackerCount, 12);
  assert.equal(summary.conveyorCount, 36);
  assert.equal(summary.stackerPlcs.length, 12);
  assert.deepEqual(summary.conveyorPlcs, ['PLC-CP32', 'PLC-CP33', 'PLC-CP34']);

  // 堆垛机：12 台独立 PLC，UL01–UL12 → 172.16.15.11 … .121，DB1000，238B
  const stackers = cfg.plcs.filter((p) => p.kind === 'stacker');
  assert.equal(stackers.length, 12);
  stackers.forEach((p, i) => {
    const n = i + 1;
    assert.equal(p.id, `PLC-UL${String(n).padStart(2, '0')}`);
    assert.equal(p.host, `172.16.15.${n * 10 + 1}`);
    assert.equal(p.db, 1000);
    assert.equal(p.blockBytes, STACKER_BLOCK_BYTES);
    assert.equal(p.devices.length, 1);
    assert.equal(p.devices[0]!.id, `UL${String(n).padStart(2, '0')}`);
    assert.equal(p.devices[0]!.offset, 0);
    assert.equal(p.rack, 0);
    assert.equal(p.slot, 1);
    assert.equal(p.floor, undefined);
  });
  // 没有占位地址
  assert.equal(cfg.plcs.some((p) => isPlaceholderHost(p.host)), false);
  assert.equal(loaded.issues.filter((i) => i.level === 'error').length, 0);

  // 输送机：3 台 PLC，IP 与 t_bas_equipment 一致，DB7000，blockBytes = 台数 × 64
  const conv = cfg.plcs.filter((p) => p.kind === 'conveyor');
  assert.deepEqual(
    conv.map((p) => [p.id, p.host, p.db, p.blockBytes, p.floor, p.devices.length]),
    [
      ['PLC-CP32', '172.16.13.51', 7000, 832, '3F', 13],
      ['PLC-CP33', '172.16.13.101', 7000, 704, '3F', 11],
      ['PLC-CP34', '172.16.13.151', 7000, 768, '3F', 12],
    ],
  );
  for (const p of conv) {
    p.devices.forEach((d, i) => assert.equal(d.offset, i * CONVEYOR_BLOCK_BYTES, `${p.id}/${d.id}`));
    assert.equal(p.blockBytes, p.devices.length * CONVEYOR_BLOCK_BYTES);
  }
  // 设备清单与 PL32/33/34.xlsx 一致
  assert.deepEqual(
    conv[0]!.devices.map((d) => d.id),
    ['P32001', 'R13021', 'P32003', 'P32004', 'P32005', 'R13022', 'P32007', 'P32008', 'P32009', 'P32010', 'P32011', 'P32012', 'P32013'],
  );
  assert.deepEqual(
    conv[1]!.devices.map((d) => d.id),
    ['P33001', 'R13031', 'P33003', 'P33004', 'P33005', 'R13032', 'P33007', 'P33008', 'P33009', 'P33010', 'P33011'],
  );
  assert.deepEqual(
    conv[2]!.devices.map((d) => d.id),
    ['P34001', 'R13041', 'P34003', 'P34004', 'P34005', 'R13042', 'P34007', 'P34008', 'P34009', 'P34010', 'P34011', 'P34012'],
  );
  // 不包含其他线（P31/P35–P38）
  const all = new Set(flattenIoDevices(cfg).map((x) => x.device.id));
  for (const id of ['P31001', 'P35001', 'P38001', 'R13011', 'R13051']) assert.equal(all.has(id), false, id);
});

test('validateIoConfig：重复 id / 错误 DB / 错误块长 / 非连续 offset / 缺 floor 报错', () => {
  const base = loadIoConfig(path.join(ROOT, 'config')).config;
  const clone = (): IoConfig => JSON.parse(JSON.stringify(base));
  assert.deepEqual(validateIoConfig(clone()).filter((i) => i.level === 'error'), []);

  let c = clone();
  c.plcs[0]!.db = 8888;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('DB 应为 1000')));
  c = clone();
  c.plcs[0]!.blockBytes = 240;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('块长')));
  c = clone();
  const conv = c.plcs.find((p) => p.kind === 'conveyor')!;
  conv.devices[1]!.offset = 65;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('offset 应为 64')));
  c = clone();
  const conv2 = c.plcs.find((p) => p.kind === 'conveyor')!;
  conv2.blockBytes = 800;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('≠ 设备数')));
  c = clone();
  delete c.plcs.find((p) => p.kind === 'conveyor')!.floor;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('必须设置 floor')));
  c = clone();
  c.plcs[1]!.id = c.plcs[0]!.id;
  assert.ok(validateIoConfig(c).some((i) => i.level === 'error' && i.message.includes('PLC id 重复')));
  c = clone();
  c.plcs[0]!.host = '192.0.2.1';
  assert.ok(validateIoConfig(c).some((i) => i.level === 'warn' && i.message.includes('占位')));
});

test('ioToPlcsFile：EdgeEngine 可构造；虚拟 tags 不含 heartbeat（避免误报 LINK-001）；输送机 fallbackCode 生效', () => {
  const loaded = loadIoConfig(path.join(ROOT, 'config'));
  const plcs = ioToPlcsFile(loaded.config);
  assert.equal(plcs.plcs.length, 15);
  assert.equal(plcs.plcs.flatMap((p) => p.devices).length, 48);
  for (const p of plcs.plcs) {
    for (const d of p.devices) {
      assert.equal(typeof d.tags.alarmFlag, 'string');
      assert.equal(d.tags.heartbeat, undefined);
    }
  }
  const cfg = loadConfig({ env: {} });
  const dir = mkdtempSync(path.join(os.tmpdir(), 's7-io-test-'));
  try {
    const store = new OutboxStore(path.join(dir, 'outbox.sqlite'));
    const engine = new EdgeEngine({
      store,
      plcs,
      devices: cfg.devices,
      debouncePolls: 1,
      heartbeatTimeoutMs: 5000,
      fallbackCode: (deviceId, raw) => (deviceId === 'P32001' ? `CONV-${raw}` : undefined),
    });
    // 未喂心跳也不应超时（hasHeartbeat=false）
    assert.deepEqual(engine.evaluateLinks(100_000), []);
    // 堆垛机原始码走 profile：1 → 1（stacker）→ label 控制柜急停；双工位 1001 → stacker_dual
    assert.equal(engine.resolveAlarmCode('UL01', 1), '1');
    assert.equal(engine.resolveAlarmCode('UL05', 1001), '1001');
    // 输送机数字码兜底为 CONV-<raw>，不与堆垛机 1–128 撞车
    assert.equal(engine.resolveAlarmCode('P32001', 1), 'CONV-1');
    assert.equal(engine.resolveAlarmCode('P33001', 7), 'ALM-7'); // 未提供 fallback 时仍 ALM
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('planBlockChunks / assembleBlock：分段、拼回、缺段/长度/非字节校验', () => {
  assert.deepEqual(
    planBlockChunks(238, 200).map((c) => [c.offset, c.length, c.address]),
    [
      [0, 200, 'BYTE0.200'],
      [200, 38, 'BYTE200.38'],
    ],
  );
  assert.deepEqual(
    planBlockChunks(832, 200).map((c) => [c.offset, c.length]),
    [
      [0, 200],
      [200, 200],
      [400, 200],
      [600, 200],
      [800, 32],
    ],
  );
  assert.deepEqual(planBlockChunks(64, 200).map((c) => c.length), [64]);
  assert.throws(() => planBlockChunks(0), /块长度非法/);

  const chunks = planBlockChunks(238, 200);
  const values: Record<string, unknown> = {
    chunk_0: Array.from({ length: 200 }, (_, i) => i % 256),
    chunk_200: Array.from({ length: 38 }, (_, i) => (i + 200) % 256),
  };
  const buf = assembleBlock(chunks, values, 238);
  assert.equal(buf.length, 238);
  assert.equal(buf[0], 0);
  assert.equal(buf[199], 199);
  assert.equal(buf[200], 200);
  assert.equal(buf[237], 237);
  // 缺段
  assert.throws(() => assembleBlock(chunks, { chunk_0: values.chunk_0 }, 238), /缺少分段/);
  // 长度不符
  assert.throws(() => assembleBlock(chunks, { ...values, chunk_200: [1, 2] }, 238), /长度不符/);
  // 非字节
  assert.throws(() => assembleBlock(chunks, { ...values, chunk_200: Array.from({ length: 38 }, () => 256) }, 238), /不是合法字节/);
  assert.throws(() => assembleBlock(chunks, { ...values, chunk_200: Array.from({ length: 38 }, () => 'x') }, 238), /不是合法字节/);
});
