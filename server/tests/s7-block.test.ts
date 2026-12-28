import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONVEYOR_BLOCK_BYTES,
  CONVEYOR_FIELDS,
  STACKER_BLOCK_BYTES,
  STACKER_FIELDS,
  COMM_STATUS_ONLINE,
  decodeConveyorDevice,
  decodeDeviceBlock,
  decodeDtl,
  decodeS7String,
  decodeS7WString,
  decodeStackerDevice,
  decodeStackerExceptionDesc,
  trimS7StringPadding,
  deriveConveyorRunning,
  fieldByteLength,
  isCommOnline,
  labelOf,
  validateFieldLayout,
  STACKER_DEVICE_MODE_LABEL,
  STACKER_DEVICE_STATUS_LABEL,
} from '../../shared/s7-block.js';

/* --------------------------- 合成字节构造工具 --------------------------- */

function writeS7String(buf: Uint8Array, offset: number, maxChars: number, value: string): void {
  buf[offset] = maxChars;
  buf[offset + 1] = value.length;
  for (let i = 0; i < value.length; i += 1) buf[offset + 2 + i] = value.charCodeAt(i) & 0xff;
}

function writeS7WString(buf: Uint8Array, offset: number, maxChars: number, value: string): void {
  buf[offset] = (maxChars >> 8) & 0xff;
  buf[offset + 1] = maxChars & 0xff;
  buf[offset + 2] = (value.length >> 8) & 0xff;
  buf[offset + 3] = value.length & 0xff;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    buf[offset + 4 + i * 2] = (c >> 8) & 0xff;
    buf[offset + 4 + i * 2 + 1] = c & 0xff;
  }
}

function writeInt16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}
function writeUInt16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}
function writeInt32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}
function writeDtl(buf: Uint8Array, offset: number, y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number): void {
  writeUInt16(buf, offset, y);
  buf[offset + 2] = mo;
  buf[offset + 3] = d;
  buf[offset + 4] = 0; // weekday
  buf[offset + 5] = h;
  buf[offset + 6] = mi;
  buf[offset + 7] = s;
  buf[offset + 8] = (ms >>> 24) & 0xff;
  buf[offset + 9] = (ms >>> 16) & 0xff;
  buf[offset + 10] = (ms >>> 8) & 0xff;
  buf[offset + 11] = ms & 0xff;
}

/** 构造一台 238 字节堆垛机（与现场截图同布局）。 */
function makeStacker(overrides: Partial<Record<string, unknown>> = {}): Uint8Array {
  const buf = new Uint8Array(STACKER_BLOCK_BYTES);
  const o = {
    plcName: 'UL01',
    deviceMode: 6,
    deviceStatus: 2,
    xPos: 60000,
    yPos: 9000,
    commStatus: 0x7004,
    containerCodeFront: 'C-FRONT-01',
    startPosFront: 'S-F1',
    targetPosFront: 'T-F1',
    containerCodeBack: 'C-BACK-01',
    startPosBack: 'S-B1',
    targetPosBack: 'T-B1',
    taskStart: true,
    taskFinish: false,
    currStep: 4,
    currActionFront: 12,
    currActionBack: 2,
    isException: true,
    exceptionTime: '2026-11-25 03:56:02.123',
    exceptionCode: 122,
    exceptionDesc: '货叉伸出超时',
    // 4 个位置编码器（Int32，offset 22/26/30/34）：长前叉伸出到右深 86110，其余在中位 60000
    zLongPosFront: 86110,
    zShortPosFront: 60000,
    zLongPosBack: 60000,
    zShortPosBack: 44530,
    // 4 个货叉状态码（Int16，offset 228..234）：1 中 / 2 左 / 3 右
    forkLongStatusFront: 3,
    forkShortStatusFront: 1,
    forkLongStatusBack: 1,
    forkShortStatusBack: 2,
    platformHasGoodsFront: true,
    platformHasGoodsBack: false,
    ...overrides,
  } as Record<string, unknown>;
  writeS7String(buf, 0, 4, String(o.plcName));
  writeInt32(buf, 6, Number(o.deviceMode));
  writeInt32(buf, 10, Number(o.deviceStatus));
  writeInt32(buf, 14, Number(o.xPos));
  writeInt32(buf, 18, Number(o.yPos));
  writeInt32(buf, 22, Number(o.zLongPosFront));
  writeInt32(buf, 26, Number(o.zShortPosFront));
  writeInt32(buf, 30, Number(o.zLongPosBack));
  writeInt32(buf, 34, Number(o.zShortPosBack));
  writeUInt16(buf, 38, Number(o.commStatus));
  writeS7String(buf, 40, 22, String(o.containerCodeFront));
  writeS7String(buf, 64, 14, String(o.startPosFront));
  writeS7String(buf, 80, 14, String(o.targetPosFront));
  writeS7String(buf, 96, 22, String(o.containerCodeBack));
  writeS7String(buf, 120, 14, String(o.startPosBack));
  writeS7String(buf, 136, 14, String(o.targetPosBack));
  buf[152] = (o.taskStart ? 1 : 0) | (o.taskFinish ? 2 : 0);
  writeInt32(buf, 154, Number(o.currStep));
  writeInt32(buf, 158, Number(o.currActionFront));
  writeInt32(buf, 162, Number(o.currActionBack));
  buf[166] = o.isException ? 1 : 0;
  if (typeof o.exceptionTime === 'string' && o.exceptionTime) {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})$/.exec(o.exceptionTime)!;
    writeDtl(buf, 168, Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]));
  }
  writeInt32(buf, 180, Number(o.exceptionCode));
  writeS7WString(buf, 184, 20, String(o.exceptionDesc));
  writeInt16(buf, 228, Number(o.forkLongStatusFront));
  writeInt16(buf, 230, Number(o.forkShortStatusFront));
  writeInt16(buf, 232, Number(o.forkLongStatusBack));
  writeInt16(buf, 234, Number(o.forkShortStatusBack));
  buf[236] = (o.platformHasGoodsFront ? 1 : 0) | (o.platformHasGoodsBack ? 2 : 0);
  return buf;
}

/** 构造一台 64 字节输送机（与现场截图/PL32.xlsx 同布局）。 */
function makeConveyor(overrides: Partial<Record<string, unknown>> = {}): Uint8Array {
  const buf = new Uint8Array(CONVEYOR_BLOCK_BYTES);
  const o = {
    plcName: 'PL32',
    deviceName: 'P32001',
    deviceMode: 2,
    deviceStatus: 2,
    motorDriver: 1,
    commStatus: 0x7004,
    location: true,
    containerNo: '8888888888',
    isAbnormal: true,
    abnormalTime: '2026-11-25 03:56:02.',
    abnormalCode: 1,
    abnormalDesc: 0,
    ...overrides,
  } as Record<string, unknown>;
  writeS7String(buf, 0, 4, String(o.plcName));
  writeS7String(buf, 6, 6, String(o.deviceName));
  writeInt16(buf, 14, Number(o.deviceMode));
  writeInt16(buf, 16, Number(o.deviceStatus));
  writeInt16(buf, 18, Number(o.motorDriver));
  writeUInt16(buf, 20, Number(o.commStatus));
  buf[22] = o.location ? 1 : 0;
  writeS7String(buf, 24, 10, String(o.containerNo));
  buf[36] = o.isAbnormal ? 1 : 0;
  writeS7String(buf, 38, 20, String(o.abnormalTime));
  writeInt16(buf, 60, Number(o.abnormalCode));
  writeInt16(buf, 62, Number(o.abnormalDesc));
  return buf;
}

/* --------------------------------- 布局 --------------------------------- */

test('字段布局：堆垛机 238B / 输送机 64B 自洽，无越界、无重叠、无重复 key', () => {
  assert.equal(STACKER_BLOCK_BYTES, 238);
  assert.equal(CONVEYOR_BLOCK_BYTES, 64);
  assert.deepEqual(validateFieldLayout(STACKER_FIELDS, STACKER_BLOCK_BYTES), []);
  assert.deepEqual(validateFieldLayout(CONVEYOR_FIELDS, CONVEYOR_BLOCK_BYTES), []);
  assert.equal(STACKER_FIELDS.length, 31);
  assert.equal(CONVEYOR_FIELDS.length, 12);
  // 关键偏移与 TIA 截图 / 点表一致
  const so = Object.fromEntries(STACKER_FIELDS.map((f) => [f.key, f.offset]));
  assert.equal(so.plcName, 0);
  assert.equal(so.deviceMode, 6);
  assert.equal(so.xPos, 14);
  assert.equal(so.commStatus, 38);
  assert.equal(so.exceptionTime, 168);
  assert.equal(so.exceptionCode, 180);
  assert.equal(so.exceptionDesc, 184);
  assert.equal(so.platformHasGoodsBack, 236);
  const co = Object.fromEntries(CONVEYOR_FIELDS.map((f) => [f.key, f.offset]));
  assert.equal(co.deviceName, 6);
  assert.equal(co.deviceMode, 14);
  assert.equal(co.commStatus, 20);
  assert.equal(co.location, 22);
  assert.equal(co.containerNo, 24);
  assert.equal(co.isAbnormal, 36);
  assert.equal(co.abnormalTime, 38);
  assert.equal(co.abnormalCode, 60);
  assert.equal(co.abnormalDesc, 62);
  // 字节长度：String 含 2B 头、WString 含 4B 头
  assert.equal(fieldByteLength(STACKER_FIELDS.find((f) => f.key === 'exceptionDesc')!), 44);
  assert.equal(fieldByteLength(CONVEYOR_FIELDS.find((f) => f.key === 'containerNo')!), 12);
});

test('validateFieldLayout 能发现越界、重叠、重复 key', () => {
  const dup = [...CONVEYOR_FIELDS, { key: 'plcName', offset: 40, type: 'int16' as const }];
  assert.ok(validateFieldLayout(dup, 64).some((m) => m.includes('重复')));
  const overlap = [...CONVEYOR_FIELDS, { key: 'oops', offset: 14, type: 'int16' as const }];
  assert.ok(validateFieldLayout(overlap, 64).some((m) => m.includes('重叠')));
  const oob = [...CONVEYOR_FIELDS, { key: 'tail', offset: 63, type: 'int16' as const }];
  assert.ok(validateFieldLayout(oob, 64).some((m) => m.includes('越界')));
  // bool 同字节不同位允许（taskStart/taskFinish 同在 offset 152）
  const bits = STACKER_FIELDS.filter((f) => f.offset === 152);
  assert.equal(bits.length, 2);
  assert.deepEqual(validateFieldLayout(bits, STACKER_BLOCK_BYTES), []);
});

/* --------------------------------- 解码 --------------------------------- */

test('S7 String / WString / DTL 基础解码：实际长度、空串、中文、全 0', () => {
  const buf = new Uint8Array(128);
  writeS7String(buf, 0, 10, 'P32001');
  assert.equal(decodeS7String(buf, 0, 10), 'P32001');
  writeS7String(buf, 12, 10, 'AB');
  assert.equal(decodeS7String(buf, 12, 10), 'AB');
  buf[22] = 10;
  buf[23] = 0; // 实际长度 0
  assert.equal(decodeS7String(buf, 22, 10), '');

  writeS7WString(buf, 24, 20, '货叉伸出超时');
  assert.equal(decodeS7WString(buf, 24, 20), '货叉伸出超时');
  buf[44] = 0;
  buf[45] = 20;
  buf[46] = 0;
  buf[47] = 0;
  assert.equal(decodeS7WString(buf, 44, 20), '');

  const dtl = new Uint8Array(12);
  writeDtl(dtl, 0, 2026, 11, 25, 3, 56, 2, 123);
  assert.equal(decodeDtl(dtl, 0), '2026-11-25 03:56:02.123');
  assert.equal(decodeDtl(new Uint8Array(12), 0), ''); // 全 0
  assert.throws(() => decodeDtl(new Uint8Array(8), 0), RangeError);
});

test('decodeStackerDevice：238B 全部字段（含 DTL、WString、bool 位、负数）', () => {
  const buf = makeStacker();
  const s = decodeStackerDevice(buf);
  assert.equal(s.plcName, 'UL01');
  assert.equal(s.deviceName, 'UL01');
  assert.equal(s.deviceMode, 6);
  assert.equal(s.deviceStatus, 2);
  assert.equal(s.xPos, 60000);
  assert.equal(s.yPos, 9000);
  assert.equal(s.commStatus, 0x7004);
  assert.equal(s.online, true);
  assert.equal(s.containerCodeFront, 'C-FRONT-01');
  assert.equal(s.startPosFront, 'S-F1');
  assert.equal(s.targetPosFront, 'T-F1');
  assert.equal(s.containerCodeBack, 'C-BACK-01');
  assert.equal(s.startPosBack, 'S-B1');
  assert.equal(s.targetPosBack, 'T-B1');
  assert.equal(s.taskStart, true);
  assert.equal(s.taskFinish, false);
  assert.equal(s.currStep, 4);
  assert.equal(s.currActionFront, 12);
  assert.equal(s.currActionBack, 2);
  assert.equal(s.isException, true);
  assert.equal(s.exceptionTime, '2026-11-25 03:56:02.123');
  assert.equal(s.exceptionCode, 122);
  assert.equal(s.exceptionDesc, '货叉伸出超时');
  // 4 个货叉编码器位置（Int32）：长前叉伸出到右深 86110，短后叉 44530，其余在中位 60000
  assert.equal(s.zLongPosFront, 86110);
  assert.equal(s.zShortPosFront, 60000);
  assert.equal(s.zLongPosBack, 60000);
  assert.equal(s.zShortPosBack, 44530);
  // 4 个货叉状态码（Int16）：1 中 / 2 左 / 3 右
  assert.equal(s.forkLongStatusFront, 3);
  assert.equal(s.forkShortStatusFront, 1);
  assert.equal(s.forkLongStatusBack, 1);
  assert.equal(s.forkShortStatusBack, 2);
  assert.equal(s.platformHasGoodsFront, true);
  assert.equal(s.platformHasGoodsBack, false);
});

test('decodeStackerDevice：负数 DInt、离线 commStatus、双工位异常码 1001–1128 可解', () => {
  const buf = makeStacker({
    xPos: -5,
    yPos: -123456,
    exceptionCode: 1128,
    exceptionDesc: '双工位超时',
    commStatus: 0x7002,
    isException: false,
    deviceStatus: 3,
    taskFinish: true,
    platformHasGoodsFront: false,
    platformHasGoodsBack: true,
  });
  const s = decodeStackerDevice(buf);
  assert.equal(s.xPos, -5);
  assert.equal(s.yPos, -123456);
  assert.equal(s.exceptionCode, 1128);
  assert.equal(s.exceptionDesc, '双工位超时');
  assert.equal(s.commStatus, 0x7002);
  assert.equal(s.online, false);
  assert.equal(s.isException, false);
  assert.equal(s.deviceStatus, 3);
  assert.equal(s.taskFinish, true);
  assert.equal(s.platformHasGoodsFront, false);
  assert.equal(s.platformHasGoodsBack, true);
});

test('decodeStackerDevice：exceptionDesc 兼容 WString[20] 与 S7 String[42]（现场 ASCII 英文串不再乱码）', () => {
  // ① WString[20]（原字段定义）：中文正常
  const wbuf = makeStacker({ exceptionDesc: '货叉伸出超时' });
  assert.equal(decodeStackerDevice(wbuf).exceptionDesc, '货叉伸出超时');

  // ② S7 String[42]（现场 DB1000 实读格式）：2 字节头 + 单字节 ASCII 英文标识串
  const sbuf = makeStacker();
  sbuf.fill(0, 184, 228);
  const english = 'GoodsRightProtrudeFaultErr';
  writeS7String(sbuf, 184, 42, english);
  assert.equal(decodeStackerDevice(sbuf).exceptionDesc, english);
  assert.equal(decodeStackerExceptionDesc(sbuf, 184), english);
  // 若按旧 WString 解会得到乱码（每两个 ASCII 字节拼成一个码点），且不是原串
  const legacy = decodeS7WString(sbuf, 184, 20);
  assert.notEqual(legacy, english);
  assert.equal(legacy.length, 12);
  // 同块后续字段偏移不变（228 起货叉状态仍正确）
  assert.equal(decodeStackerDevice(sbuf).forkLongStatusFront, 3);

  // ③ 空字段：全 0，以及 String[42] 的 max=42/actual=0，都应返回空串
  const zero = makeStacker();
  zero.fill(0, 184, 228);
  assert.equal(decodeStackerDevice(zero).exceptionDesc, '');
  const emptyStr = makeStacker();
  emptyStr.fill(0, 184, 228);
  emptyStr[184] = 42;
  assert.equal(decodeStackerDevice(emptyStr).exceptionDesc, '');
  assert.equal(decodeStackerExceptionDesc(emptyStr, 184), '');

  // ④ WString[20] 空串（max=20 / actual=0）
  const emptyW = makeStacker();
  emptyW.fill(0, 184, 228);
  emptyW[185] = 20;
  assert.equal(decodeStackerDevice(emptyW).exceptionDesc, '');
});

test('decodeStackerDevice / decodeConveyorDevice：容器码与取放货地址裁剪 S7 尾部 "." 填充', () => {
  const stacker = makeStacker({
    containerCodeFront: '6115017255........',
    startPosFront: 'S03P110051....',
    targetPosFront: 'R0310830302...',
    containerCodeBack: '........',
    startPosBack: 'S03P110052',
    targetPosBack: 'R0310830303...',
  });
  const s = decodeStackerDevice(stacker);
  assert.equal(s.containerCodeFront, '6115017255');
  assert.equal(s.startPosFront, 'S03P110051');
  assert.equal(s.targetPosFront, 'R0310830302');
  assert.equal(s.containerCodeBack, '');
  assert.equal(s.startPosBack, 'S03P110052');
  assert.equal(s.targetPosBack, 'R0310830303');

  // 通用 decodeS7String 不改原文（仅码/地址字段在设备解码结果里裁剪）；只裁尾部，保留中间字符
  assert.equal(decodeS7String(stacker, 40, 22), '6115017255........');
  assert.equal(trimS7StringPadding('A.B...'), 'A.B');
  assert.equal(trimS7StringPadding('A.B . . '), 'A.B');
  assert.equal(trimS7StringPadding('   '), '');

  // 输送机 containerNo 同样裁剪；异常时间等字段保持原文（含结尾的 '.'）
  const conv = makeConveyor({ containerNo: '12345.....' });
  const c = decodeConveyorDevice(conv, 0);
  assert.equal(c.containerNo, '12345');
  assert.equal(c.abnormalTime, '2026-11-25 03:56:02.');
});

test('decodeConveyorDevice：64B 全部字段；baseOffset=64 解第二台（R13021）', () => {
  const block = new Uint8Array(CONVEYOR_BLOCK_BYTES * 2);
  const first = makeConveyor();
  block.set(first, 0);
  const second = makeConveyor({
    deviceName: 'R13021',
    deviceMode: 1,
    deviceStatus: 2,
    motorDriver: 1,
    commStatus: 0x7004,
    location: false,
    containerNo: '999999999',
    isAbnormal: true,
    abnormalTime: '2026-11-25 03:56:06.',
    abnormalCode: 2,
    abnormalDesc: 0,
  });
  block.set(second, 64);

  const a = decodeConveyorDevice(block, 0);
  assert.equal(a.plcName, 'PL32');
  assert.equal(a.deviceName, 'P32001');
  assert.equal(a.deviceMode, 2);
  assert.equal(a.deviceStatus, 2);
  assert.equal(a.motorDriver, 1);
  assert.equal(a.commStatus, 0x7004);
  assert.equal(a.online, true);
  assert.equal(a.location, true);
  assert.equal(a.containerNo, '8888888888');
  assert.equal(a.isAbnormal, true);
  assert.equal(a.abnormalTime, '2026-11-25 03:56:02.');
  assert.equal(a.abnormalCode, 1);
  assert.equal(a.abnormalDesc, 0);

  const b = decodeConveyorDevice(block, 64);
  assert.equal(b.plcName, 'PL32');
  assert.equal(b.deviceName, 'R13021');
  assert.equal(b.deviceMode, 1);
  assert.equal(b.location, false);
  assert.equal(b.containerNo, '999999999');
  assert.equal(b.abnormalCode, 2);
  assert.equal(b.abnormalTime, '2026-11-25 03:56:06.');
  assert.equal(b.online, true);
});

test('decodeConveyorDevice：commStatus 非 0x7004 → 离线；异常码可为负数/大值；空串', () => {
  const buf = makeConveyor({ commStatus: 0, isAbnormal: false, abnormalCode: -1, containerNo: '', abnormalTime: '' });
  const s = decodeConveyorDevice(buf, 0);
  assert.equal(s.online, false);
  assert.equal(s.isAbnormal, false);
  assert.equal(s.abnormalCode, -1);
  assert.equal(s.containerNo, '');
  assert.equal(s.abnormalTime, '');
  assert.equal(isCommOnline(s.commStatus), false);
  assert.equal(isCommOnline(COMM_STATUS_ONLINE), true);
  assert.equal(deriveConveyorRunning({ online: true, isAbnormal: false, motorDriver: 1, deviceStatus: 2 }), undefined); // 字典未提供，不猜
});

test('堆垛机字典：模式/状态标签与 TIA 注释一致；未知值返回 undefined', () => {
  assert.equal(STACKER_DEVICE_MODE_LABEL[6], '在线自动模式');
  assert.equal(STACKER_DEVICE_MODE_LABEL[3], '离线自动模式');
  assert.equal(STACKER_DEVICE_MODE_LABEL[9], '离线手动模式');
  assert.equal(STACKER_DEVICE_STATUS_LABEL[0], '不具备接货条件');
  assert.equal(STACKER_DEVICE_STATUS_LABEL[1], '空闲（准备好接任务）');
  assert.equal(STACKER_DEVICE_STATUS_LABEL[2], '忙碌（正在执行任务）');
  assert.equal(STACKER_DEVICE_STATUS_LABEL[3], '故障（执行中止）');
  assert.equal(labelOf(STACKER_DEVICE_MODE_LABEL, 4), undefined);
  assert.equal(labelOf(STACKER_DEVICE_MODE_LABEL, undefined), undefined);
});

test('decodeDeviceBlock 越界抛 RangeError（截断块不会静默读错）', () => {
  assert.throws(() => decodeStackerDevice(new Uint8Array(100)), RangeError);
  assert.throws(() => decodeConveyorDevice(new Uint8Array(32), 0), RangeError);
  assert.throws(() => decodeConveyorDevice(new Uint8Array(64), 64), RangeError);
});
