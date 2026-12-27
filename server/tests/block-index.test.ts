import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIoConfig } from '../../gateway/io-config.js';
import {
  buildStatePayload,
  decodePlcBlock,
  loadCraneGeometry,
  stateSignature,
} from '../../gateway/block-index.js';
import type { ConveyorState, StackerState } from '../../shared/protocol.js';
import { CONVEYOR_BLOCK_BYTES, STACKER_BLOCK_BYTES } from '../../shared/s7-block.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const io = loadIoConfig(path.join(ROOT, 'config')).config;
const ul01 = io.plcs.find((p) => p.id === 'PLC-UL01')!;
const cp32 = io.plcs.find((p) => p.id === 'PLC-CP32')!;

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

function stackerBlock(overrides: Partial<{ xPos: number; yPos: number; deviceStatus: number; isException: boolean; exceptionCode: number; commStatus: number }> = {}): Uint8Array {
  const buf = new Uint8Array(STACKER_BLOCK_BYTES);
  s7String(buf, 0, 4, 'UL01');
  i32(buf, 6, 6);
  i32(buf, 10, overrides.deviceStatus ?? 2);
  i32(buf, 14, overrides.xPos ?? 60000);
  i32(buf, 18, overrides.yPos ?? 9000);
  i32(buf, 22, 60000);
  i32(buf, 26, 60000);
  i32(buf, 30, 60000);
  i32(buf, 34, 60000);
  i16(buf, 38, overrides.commStatus ?? 0x7004);
  s7String(buf, 40, 22, 'FRONT-CONTAINER');
  s7String(buf, 64, 14, 'F-S');
  s7String(buf, 80, 14, 'F-T');
  s7String(buf, 96, 22, 'BACK-CONTAINER');
  s7String(buf, 120, 14, 'B-S');
  s7String(buf, 136, 14, 'B-T');
  buf[152] = 1;
  i32(buf, 154, 2);
  i32(buf, 158, 4);
  i32(buf, 162, 11);
  buf[166] = overrides.isException ? 1 : 0;
  i32(buf, 180, overrides.exceptionCode ?? 122);
  // exceptionDesc WString 20
  const desc = '前限位';
  buf[184] = 0;
  buf[185] = 20;
  buf[186] = 0;
  buf[187] = desc.length;
  for (let i = 0; i < desc.length; i += 1) {
    const c = desc.charCodeAt(i);
    buf[188 + i * 2] = c >> 8;
    buf[188 + i * 2 + 1] = c & 0xff;
  }
  i16(buf, 228, 86110);
  i16(buf, 230, 60000);
  i16(buf, 232, 60000);
  i16(buf, 234, 60000);
  buf[236] = 1;
  return buf;
}

function conveyorBlock(base: number, opts: Partial<{ name: string; isAbnormal: boolean; abnormalCode: number; commStatus: number }> = {}): Uint8Array {
  const buf = new Uint8Array(CONVEYOR_BLOCK_BYTES);
  s7String(buf, 0, 4, 'PL32');
  s7String(buf, 6, 6, opts.name ?? 'P32001');
  i16(buf, 14, 2);
  i16(buf, 16, 2);
  i16(buf, 18, 1);
  i16(buf, 20, opts.commStatus ?? 0x7004);
  buf[22] = 1;
  s7String(buf, 24, 10, '8888888888');
  buf[36] = opts.isAbnormal ? 1 : 0;
  s7String(buf, 38, 20, '2026-11-25 03:56:02.');
  i16(buf, 60, opts.abnormalCode ?? 0);
  i16(buf, 62, 0);
  void base;
  return buf;
}

test('decodePlcBlock（堆垛机）：整块 238B → StackerState + 告警读数（isException/exceptionCode）', () => {
  const buf = stackerBlock({ isException: true, exceptionCode: 122 });
  const poll = decodePlcBlock(ul01, buf, 1_700_000_000_000);
  assert.equal(poll.kind, 'stacker');
  assert.equal(poll.stackerStates.length, 1);
  assert.equal(poll.conveyorStates.length, 0);
  const s = poll.stackerStates[0]!;
  assert.equal(s.id, 'UL01');
  assert.equal(s.plcId, 'PLC-UL01');
  assert.equal(s.online, true);
  assert.equal(s.xPos, 60000);
  assert.equal(s.isException, true);
  assert.equal(s.exceptionCode, 122);
  assert.equal(s.exceptionDesc, '前限位');
  assert.equal(s.deviceMode, 6);
  assert.equal(s.deviceStatus, 2);
  assert.equal(s.taskStart, true);
  assert.equal(s.platformHasGoodsFront, true);
  assert.equal(s.ts, new Date(1_700_000_000_000).toISOString());
  // 告警读数：flag = isException，code = exceptionCode
  assert.equal(poll.readings.length, 1);
  assert.equal(poll.readings[0]!.deviceId, 'UL01');
  assert.equal(poll.readings[0]!.flagRaw, true);
  assert.equal(poll.readings[0]!.codeRaw, 122);
  assert.equal(poll.readings[0]!.heartbeatRaw, undefined); // 不配 heartbeat，避免误报 LINK-001
});

test('decodePlcBlock（输送机）：832B → 13 台 ConveyorState；line=CP32、floor=3F；异常读数只认 isAbnormal', () => {
  const block = new Uint8Array(cp32.blockBytes);
  cp32.devices.forEach((d, i) => {
    block.set(
      conveyorBlock(i * CONVEYOR_BLOCK_BYTES, {
        name: d.id,
        isAbnormal: d.id === 'P32001',
        abnormalCode: d.id === 'P32001' ? 1 : 0,
      }),
      i * CONVEYOR_BLOCK_BYTES,
    );
  });
  const poll = decodePlcBlock(cp32, block, 1_700_000_000_000);
  assert.equal(poll.kind, 'conveyor');
  assert.equal(poll.conveyorStates.length, 13);
  assert.equal(poll.stackerStates.length, 0);
  const p = poll.conveyorStates.find((s) => s.id === 'P32001')!;
  assert.equal(p.plcId, 'PLC-CP32');
  assert.equal(p.line, 'CP32');
  assert.equal(p.floor, '3F');
  assert.equal(p.online, true);
  assert.equal(p.isAbnormal, true);
  assert.equal(p.abnormalCode, 1);
  assert.equal(p.deviceMode, 2);
  assert.equal(p.deviceStatus, 2);
  assert.equal(p.motorDriver, 1);
  assert.equal(p.location, true);
  assert.equal(p.containerNo, '8888888888');
  assert.equal(p.abnormalTime, '2026-11-25 03:56:02.');
  assert.equal(p.deviceName, 'P32001');
  // 只有 P32001 异常 → 只有它的读数 flag=true
  const flagged = poll.readings.filter((r) => r.flagRaw === true);
  assert.deepEqual(flagged.map((r) => r.deviceId), ['P32001']);
  assert.equal(flagged[0]!.codeRaw, 1);
  // 其余 12 台 isAbnormal=false（即使 abnormalCode 可能有残留也不为 flag）
  assert.equal(poll.readings.filter((r) => r.flagRaw === false).length, 12);
});

test('buildStatePayload：堆垛机 → cranes（位置标定）；输送机 → 3F 三条线，任一 P32001 异常 → CP32 整线 alarm', () => {
  const geometry = loadCraneGeometry(ROOT);
  assert.equal(geometry.size, 12);
  const g1 = geometry.get('UL01')!;
  assert.equal(g1.x0, 23.467);
  assert.equal(g1.x1, 137.47);
  const s = decodePlcBlock(ul01, stackerBlock({ xPos: 120525, yPos: 226, deviceStatus: 2, isException: false }), 1000).stackerStates;
  const c32 = decodePlcBlock(cp32, (() => {
    const b = new Uint8Array(cp32.blockBytes);
    cp32.devices.forEach((d, i) => b.set(conveyorBlock(i * 64, { name: d.id, isAbnormal: d.id === 'P32001', abnormalCode: d.id === 'P32001' ? 1 : 0 }), i * 64));
    return b;
  })(), 1000).conveyorStates;

  const prev = new Map<string, { x: number; atMs: number }>();
  const payload = buildStatePayload(s, c32, 1000, { geometry, prevCranes: prev, conveyorPhase: 0.5 });
  assert.equal(payload.stackerStates.length, 1);
  assert.equal(payload.conveyorStates.length, 13);
  assert.equal(payload.cranes.length, 1);
  const crane = payload.cranes[0]!;
  assert.equal(crane.id, 'UL01');
  assert.ok(Math.abs(crane.x - 23.467) < 1e-6);
  assert.ok(Math.abs(crane.lift - 1.2) < 1e-6);
  assert.equal(crane.moving, true);
  assert.equal(crane.state, 'running');
  assert.equal(crane.aisle, 1);
  // DB1000 原始任务字段应随 cranes 一并透传到 3D/面板
  assert.equal(crane.load, true);
  assert.equal(crane.loadFront, true);
  assert.equal(crane.loadBack, false);
  assert.equal(crane.step, 2);
  assert.equal(crane.actionFront, 4);
  assert.equal(crane.actionBack, 11);
  assert.equal(crane.containerCodeFront, 'FRONT-CONTAINER');
  assert.equal(crane.containerCodeBack, 'BACK-CONTAINER');
  assert.equal(crane.startPosFront, 'F-S');
  assert.equal(crane.targetPosBack, 'B-T');
  // 输送机线：CP32 整线 alarm（任一异常），CP33/CP34 正常
  assert.equal(payload.conveyors.length, 3);
  const l32 = payload.conveyors.find((c) => c.id === 'CP32')!;
  assert.equal(l32.floor, '3F');
  assert.equal(l32.alarm, true);
  assert.equal(l32.total, 13);
  assert.equal(l32.abnormal, 1);
  assert.equal(l32.running, false); // 运行字典未提供 → 不猜
  assert.equal(payload.conveyors.find((c) => c.id === 'CP33')!.alarm, false);
  assert.equal(payload.conveyors.find((c) => c.id === 'CP34')!.alarm, false);
  // 第二次调用：velocity 用 prev 位置计算
  const s2 = decodePlcBlock(ul01, stackerBlock({ xPos: 1575, yPos: 18306, deviceStatus: 2, isException: false }), 2000).stackerStates;
  const payload2 = buildStatePayload(s2, [], 2000, { geometry, prevCranes: prev, conveyorPhase: 0.5 });
  assert.ok(payload2.cranes[0]!.velocity > 0 && payload2.cranes[0]!.velocity <= 10);
  // 空状态签名稳定（忽略 ts）
  const a: StackerState[] = [{ id: 'UL01', xPos: 1, ts: 't1' }];
  const b: StackerState[] = [{ id: 'UL01', xPos: 1, ts: 't2' }];
  assert.equal(stateSignature(a, []), stateSignature(b, []));
  assert.notEqual(stateSignature(a, []), stateSignature([{ id: 'UL01', xPos: 2, ts: 't1' }], []));
  const cs: ConveyorState[] = [{ id: 'P32001', ts: 'x' }];
  assert.equal(stateSignature([], cs), stateSignature([], [{ id: 'P32001', ts: 'y' }]));
});

test('buildStatePayload：断线时 online=false 的设备不驱动 moving；整线 alarm 仍以 isAbnormal 为准', () => {
  const geometry = loadCraneGeometry(ROOT);
  const offline: StackerState[] = [{ id: 'UL01', online: false, deviceStatus: 2, isException: false, xPos: 60000, yPos: 9000 }];
  const payload = buildStatePayload(offline, [], 1000, { geometry, prevCranes: new Map(), conveyorPhase: 0 });
  assert.equal(payload.cranes[0]!.state, 'idle');
  assert.equal(payload.cranes[0]!.moving, false);
});
