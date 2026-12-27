import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STACKER_CALIBRATION,
  conveyorsFromStates,
  conveyorLineOf,
  conveyorLineOfPlc,
  fallbackCraneGeometry,
  mapStackerPosition,
  normalizeFork,
  normalizeProgress,
  pickForkRatio,
  stackerToCraneTelemetry,
  summarizeConveyorLines,
} from '../../shared/s7-map.js';

test('normalizeProgress：递减/递增标定、0 值=未启动、夹取 0..1、非法值', () => {
  assert.equal(STACKER_CALIBRATION.xPosStart, 120525);
  assert.equal(STACKER_CALIBRATION.xPosDest, 1575);
  assert.equal(normalizeProgress(120525, 120525, 1575), 0);
  assert.equal(normalizeProgress(1575, 120525, 1575), 1);
  assert.equal(normalizeProgress((120525 + 1575) / 2, 120525, 1575), 0.5);
  assert.equal(normalizeProgress(0, 120525, 1575), 0); // 未启动
  // 越界先夹到 [min(start,dest), max(start,dest)] 再算（与旧 WCS SRMPositionUtil.map 一致）：
  // 递减轴：大于起点夹到起点 → 0；小于终点夹到终点 → 1
  assert.equal(normalizeProgress(200000, 120525, 1575), 0);
  assert.equal(normalizeProgress(500, 120525, 1575), 1);
  assert.equal(normalizeProgress(undefined, 120525, 1575), 0);
  assert.equal(normalizeProgress(Number.NaN, 120525, 1575), 0);
  // y 递增
  assert.equal(normalizeProgress(226, 226, 18306), 0);
  assert.equal(normalizeProgress(18306, 226, 18306), 1);
  assert.equal(normalizeProgress(9266, 226, 18306), 0.5);
});

test('normalizeFork：长/短叉 中位 0、左负、右正，夹取 -1..1', () => {
  assert.equal(normalizeFork(60000, 'long'), 0);
  assert.equal(normalizeFork(33690, 'long'), -1); // 长左深
  assert.equal(normalizeFork(86110, 'long'), 1); // 长右深
  assert.equal(normalizeFork(44530, 'short'), -1); // 短左浅
  assert.equal(normalizeFork(75170, 'short'), 1); // 短右浅
  assert.ok(normalizeFork(86110, 'short') <= 1 && normalizeFork(86110, 'short') > 1 - 1e-9);
  assert.equal(normalizeFork(undefined, 'long'), 0);
  assert.equal(normalizeFork(0, 'long'), -1);
});

test('pickForkRatio：取 4 个货叉位置编码器（zLong/zShort，非 fork*Status 状态码）；离开中位才取', () => {
  assert.equal(pickForkRatio({ zLongPosFront: 60000, zShortPosFront: 60000, zLongPosBack: 60000, zShortPosBack: 60000 }), 0);
  assert.equal(pickForkRatio({ zLongPosFront: 60400 }), 0); // 死区内
  assert.ok(Math.abs(pickForkRatio({ zLongPosFront: 86110 }) - 1) < 1e-9);
  assert.ok(Math.abs(pickForkRatio({ zShortPosBack: 44530 }) + 1) < 1e-9);
  // 前长叉动作优先于后短叉
  assert.ok(pickForkRatio({ zLongPosFront: 33690, zShortPosBack: 75170 }) < 0);
});

test('mapStackerPosition：两端 / 中点 → 3D 米（x0..x1、lift 1.2..20.6）', () => {
  const geo = { x0: 23.467, x1: 137.47 };
  const start = mapStackerPosition({ xPos: 120525, yPos: 226, zLongPosFront: 60000 }, geo);
  assert.ok(Math.abs(start.x - 23.467) < 1e-6);
  assert.ok(Math.abs(start.lift - 1.2) < 1e-6);
  assert.equal(start.fork, 0);
  const end = mapStackerPosition({ xPos: 1575, yPos: 18306 }, geo);
  assert.ok(Math.abs(end.x - 137.47) < 1e-6);
  assert.ok(Math.abs(end.lift - 20.6) < 1e-6);
  const mid = mapStackerPosition({ xPos: (120525 + 1575) / 2, yPos: (226 + 18306) / 2 }, geo);
  assert.ok(Math.abs(mid.x - (23.467 + 137.47) / 2) < 1e-6);
  assert.ok(Math.abs(mid.lift - (1.2 + 20.6) / 2) < 1e-6);
  // xPos=0（未启动）停在 x0
  assert.ok(Math.abs(mapStackerPosition({ xPos: 0, yPos: 0 }, geo).x - 23.467) < 1e-6);
});

test('fallbackCraneGeometry：UL05–08 双立柱 x0/x1 24.349..138.349，其余 23.467..137.47；aisle=编号', () => {
  const g1 = fallbackCraneGeometry('UL01');
  assert.deepEqual([g1.aisle, g1.x0, g1.x1], [1, 23.467, 137.47]);
  const g5 = fallbackCraneGeometry('UL05');
  assert.deepEqual([g5.aisle, g5.x0, g5.x1], [5, 24.349, 138.349]);
  const g8 = fallbackCraneGeometry('UL08');
  assert.equal(g8.aisle, 8);
  assert.equal(g8.x0, 24.349);
  const g12 = fallbackCraneGeometry('UL12');
  assert.deepEqual([g12.aisle, g12.x0, g12.x1], [12, 23.467, 137.47]);
});

test('stackerToCraneTelemetry：state/moving/alarm/load/velocity 口径', () => {
  const geo = fallbackCraneGeometry('UL01');
  // 忙碌 + 在线 + 无异常 → running，载货看前后任一
  const running = stackerToCraneTelemetry(
    { id: 'UL01', online: true, deviceStatus: 2, isException: false, xPos: 60000, yPos: 9000, platformHasGoodsFront: true },
    geo,
    undefined,
    1000,
  );
  assert.equal(running.state, 'running');
  assert.equal(running.moving, true);
  assert.equal(running.load, true);
  assert.equal(running.velocity, 0);
  // 异常 → alarm，即使 deviceStatus=2 也不 moving
  const alarm = stackerToCraneTelemetry({ id: 'UL01', online: true, deviceStatus: 2, isException: true }, geo, undefined, 1000);
  assert.equal(alarm.state, 'alarm');
  assert.equal(alarm.moving, false);
  // deviceStatus=3 → alarm
  const fault = stackerToCraneTelemetry({ id: 'UL01', online: true, deviceStatus: 3, isException: false }, geo, undefined, 1000);
  assert.equal(fault.state, 'alarm');
  // 离线 → idle，不 moving
  const offline = stackerToCraneTelemetry({ id: 'UL01', online: false, deviceStatus: 2, isException: false }, geo, undefined, 1000);
  assert.equal(offline.state, 'idle');
  assert.equal(offline.moving, false);
  // 空闲
  const idle = stackerToCraneTelemetry({ id: 'UL01', online: true, deviceStatus: 1, isException: false, platformHasGoodsBack: true }, geo, undefined, 1000);
  assert.equal(idle.state, 'idle');
  assert.equal(idle.load, true);
  // velocity = 位置差 / 时间差（夹 0..10）
  const a = stackerToCraneTelemetry({ id: 'UL01', online: true, deviceStatus: 2, xPos: 120525, yPos: 226 }, geo, undefined, 1000);
  const b = stackerToCraneTelemetry({ id: 'UL01', online: true, deviceStatus: 2, xPos: 1575, yPos: 226 }, geo, { x: a.x, atMs: 1000 }, 2000);
  assert.equal(b.velocity > 0 && b.velocity <= 10, true);
  assert.equal(b.aisle, 1);
  // 原始任务字段透传（3D 取放货动画 / 面板使用）
  const task = stackerToCraneTelemetry(
    {
      id: 'UL01',
      online: true,
      deviceStatus: 2,
      xPos: 60000,
      yPos: 9000,
      zLongPosFront: 86110,
      currStep: 1,
      currActionFront: 5,
      currActionBack: 11,
      taskStart: true,
      taskFinish: false,
      platformHasGoodsFront: true,
      platformHasGoodsBack: false,
      containerCodeFront: 'C-F-01',
      containerCodeBack: 'C-B-01',
      startPosFront: 'S-F1',
      targetPosFront: 'T-F1',
      startPosBack: 'S-B1',
      targetPosBack: 'T-B1',
    },
    geo,
    undefined,
    1000,
  );
  assert.equal(task.load, true);
  assert.equal(task.loadFront, true);
  assert.equal(task.loadBack, false);
  assert.equal(task.step, 1);
  assert.equal(task.actionFront, 5);
  assert.equal(task.actionBack, 11);
  assert.equal(task.taskStart, true);
  assert.equal(task.taskFinish, false);
  assert.equal(task.containerCodeFront, 'C-F-01');
  assert.equal(task.targetPosFront, 'T-F1');
  assert.equal(task.startPosBack, 'S-B1');
  assert.ok(Math.abs(task.fork - 1) < 1e-9);
});

test('conveyorLineOf：P32/R1302 → CP32；P33/R1303 → CP33；P34/R1304 → CP34；其他 undefined', () => {
  assert.equal(conveyorLineOf('P32001'), 'CP32');
  assert.equal(conveyorLineOf('R13021'), 'CP32');
  assert.equal(conveyorLineOf('P33011'), 'CP33');
  assert.equal(conveyorLineOf('R13032'), 'CP33');
  assert.equal(conveyorLineOf('P34012'), 'CP34');
  assert.equal(conveyorLineOf('R13042'), 'CP34');
  assert.equal(conveyorLineOf('P31001'), undefined);
  assert.equal(conveyorLineOf('P35001'), undefined);
  assert.equal(conveyorLineOf('CP32'), undefined);
  assert.equal(conveyorLineOfPlc('PLC-CP32'), 'CP32');
  assert.equal(conveyorLineOfPlc('PLC-CP33'), 'CP33');
  assert.equal(conveyorLineOfPlc('PLC-CP34'), 'CP34');
  assert.equal(conveyorLineOfPlc('PLC-UL01'), undefined);
});

test('summarizeConveyorLines / conveyorsFromStates：任一 P/R isAbnormal → 整条线 alarm', () => {
  const states = [
    { id: 'P32001', plcId: 'PLC-CP32', online: true, isAbnormal: true, floor: '3F' as const },
    { id: 'P32003', plcId: 'PLC-CP32', online: true, isAbnormal: false, floor: '3F' as const },
    { id: 'P33001', plcId: 'PLC-CP33', online: true, isAbnormal: false, floor: '3F' as const },
    { id: 'P34001', plcId: 'PLC-CP34', online: false, isAbnormal: false, floor: '3F' as const },
  ];
  const lines = summarizeConveyorLines(states);
  assert.deepEqual(lines.map((l) => l.id), ['CP32', 'CP33', 'CP34']);
  const cp32 = lines.find((l) => l.id === 'CP32')!;
  assert.equal(cp32.alarm, true);
  assert.equal(cp32.total, 2);
  assert.equal(cp32.online, 2);
  assert.equal(cp32.abnormal, 1);
  assert.equal(lines.find((l) => l.id === 'CP33')!.alarm, false);
  const cp34 = lines.find((l) => l.id === 'CP34')!;
  assert.equal(cp34.alarm, false);
  assert.equal(cp34.online, 0);
  assert.equal(cp34.total, 1);

  const conveyors = conveyorsFromStates(states, 5000, 0.25);
  assert.equal(conveyors.length, 3);
  const c32 = conveyors.find((c) => c.id === 'CP32')!;
  assert.equal(c32.floor, '3F');
  assert.equal(c32.alarm, true);
  assert.equal(c32.running, false); // 运行字典未提供 → 不猜
  assert.equal(c32.speed, 0);
  assert.equal(c32.phase, 0.25);
  assert.equal(c32.total, 2);
  assert.equal(c32.online, 2);
  assert.equal(c32.abnormal, 1);
  // 任意一台异常就整线红：换一台异常也成立
  const another = summarizeConveyorLines([{ id: 'P34012', online: true, isAbnormal: true }]);
  assert.equal(another.find((l) => l.id === 'CP34')!.alarm, true);
  assert.equal(another.find((l) => l.id === 'CP32')!.alarm, false);
});
