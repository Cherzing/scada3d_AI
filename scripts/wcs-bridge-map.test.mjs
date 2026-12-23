import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWcsMessage } from './wcs-rmq-bridge.mjs';

test('直接 JSON：raised，保留 eventId/时间戳', () => {
  const out = mapWcsMessage(
    { deviceId: 'UL03', alarmCode: '20', alarmFlag: 1, eventId: 'e1', alarmTime: '2026-12-22T06:00:00Z' },
    {},
    'http',
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].eventId, 'wcs:e1');
  assert.equal(out[0].deviceId, 'UL03');
  assert.equal(out[0].code, '20');
  assert.equal(out[0].state, 'raised');
  assert.equal(out[0].source, 'http');
  assert.equal(out[0].sourceTs, Date.parse('2026-12-22T06:00:00Z'));
});

test('包装 data + 状态 CLEAR → cleared，备用字段名', () => {
  const out = mapWcsMessage(
    { data: { equipCode: 'AL312', code: 'G1000', status: 'CLEAR', alarmTime: 1797900000000 } },
    {},
    'http',
  );
  assert.equal(out[0].deviceId, 'AL312');
  assert.equal(out[0].state, 'cleared');
  assert.match(out[0].eventId, /^wcs:AL312:G1000:0:/);
});

test('数组 → 多条；equipmentCode / alarmType / active', () => {
  const out = mapWcsMessage(
    [
      { equipmentCode: 'PL34', alarmType: 'ARM-310', active: true },
      { equipmentCode: 'PL34', alarmType: 'ARM-310', active: false },
    ],
    {},
    'http',
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((e) => e.state), ['raised', 'cleared']);
});

test('{events:[]} 批量包装', () => {
  const out = mapWcsMessage(
    { events: [{ deviceId: 'AC101', alarmCode: '131', active: 1 }, { deviceId: 'AC101', alarmCode: '131', active: 0 }] },
    {},
    'http',
  );
  assert.equal(out.length, 2);
  assert.equal(out[0].state, 'raised');
  assert.equal(out[1].state, 'cleared');
});

test('缺设备/码时抛错，桥接层按毒消息 ack 丢弃', () => {
  assert.throws(() => mapWcsMessage({ foo: 'bar' }, {}, 'http'), /缺少 deviceId 或 code/);
});
