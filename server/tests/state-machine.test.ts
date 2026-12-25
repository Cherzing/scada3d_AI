/**
 * 状态机单元测试（不启动 HTTP/WS，直接驱动 AlarmService + 内存 SQLite）。
 * 覆盖：eventId 幂等、raised→cleared、重复 raised 合并、复燃/超时新实例、
 *       不同 code 切换、乱序 sourceTs/edgeSeq、未知设备/告警码兜底、ack/clear 审计与权限。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AlarmService } from '../alarm-service.js';
import { AlarmCatalog } from '../catalog.js';
import { loadConfig, type PipelineOverrides } from '../config.js';
import { FactStore, rowToRecord } from '../db.js';
import { HttpError } from '../errors.js';
import { startOfDayMs } from '../time-utils.js';
import type { DurableMessage } from '../protocol-types.js';

process.env.LOG_LEVEL = 'silent';

const DAY_START = startOfDayMs('Asia/Shanghai', Date.now());
/** 所有测试事件都落在“今天”且早于当前时间；若临近午夜则贴近日起点（仍属今天）。 */
const T0 = Math.max(DAY_START + 500, Date.now() - 8000);

interface Harness {
  service: AlarmService;
  store: FactStore;
  messages: DurableMessage[];
  close(): void;
  ingest(events: Array<Record<string, unknown>>): ReturnType<AlarmService['ingest']>;
}

function createHarness(alarm: PipelineOverrides['alarm'] = {}): Harness {
  const cfg = loadConfig({
    env: { ...process.env, LOG_LEVEL: 'silent' },
    overrides: {
      alarm: {
        autoSimulate: false,
        clearDebounceMs: 200,
        repeatMergeMs: 0,
        autoClearMinSeconds: 0,
        autoClearMaxSeconds: 0,
        injectRatePerDevice: 0,
        allowAck: true,
        ...alarm,
      },
    },
  });
  const store = new FactStore(':memory:');
  const catalog = new AlarmCatalog(cfg.site, cfg.devices, cfg.site.scenarios);
  const messages: DurableMessage[] = [];
  const service = new AlarmService({
    store,
    catalog,
    alarm: cfg.pipeline.alarm,
    timezone: cfg.site.site.timezone,
    publishDurable: (message) => messages.push(message),
  });
  return {
    service,
    store,
    messages,
    close: () => store.close(),
    ingest: (events) => service.ingest(events, { defaultSource: 'http' }),
  };
}

/** 构造一条默认指向 UL03 / 20（3 号堆垛机 · 短叉出叉超时）的事件。 */
function evt(eventId: string, state: 'raised' | 'cleared', sourceTs: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { eventId, deviceId: 'UL03', code: '20', state, source: 's7', sourceTs, ...extra };
}

function alarmOps(messages: DurableMessage[]): string[] {
  return messages.filter((m): m is Extract<DurableMessage, { type: 'alarm' }> => m.type === 'alarm').map((m) => m.op);
}

test('eventId 幂等：重复事件不重复处理、不广播、不消耗 seq', () => {
  const h = createHarness();
  try {
    const event = evt('evt-idem-1', 'raised', T0);
    const r1 = h.ingest([event]);
    assert.equal(r1.accepted, 1);
    assert.equal(r1.applied, 1);
    assert.equal(r1.emitted, 1);
    const seqAfterFirst = h.service.currentSeq();
    const first = h.service.listRecords({ status: 'active' })[0]!;

    const r2 = h.ingest([event]);
    assert.deepEqual(
      { accepted: r2.accepted, duplicates: r2.duplicates, applied: r2.applied, emitted: r2.emitted },
      { accepted: 0, duplicates: 1, applied: 0, emitted: 0 },
    );
    // 同 eventId 改 payload 仍视为重复（幂等键只看 eventId）
    const r3 = h.ingest([{ ...event, deviceId: 'UL01', code: '37', state: 'cleared' }]);
    assert.equal(r3.duplicates, 1);
    // 同批内重复也只处理一次
    const r4 = h.ingest([
      evt('evt-idem-batch', 'raised', T0 + 100, { deviceId: 'UL01', code: '37' }),
      evt('evt-idem-batch', 'raised', T0 + 100, { deviceId: 'UL01', code: '37' }),
    ]);
    assert.equal(r4.accepted, 1);
    assert.equal(r4.duplicates, 1);
    assert.equal(r4.applied, 1);

    // 第一台设备的状态没有被重复事件改变
    assert.equal(h.service.getRecordById(first.id)?.repeatCount, 0);
    assert.equal(h.service.countActive(), 2);
    assert.equal(h.service.currentSeq(), seqAfterFirst + 1); // 仅第二个新事件分配了 1 个 seq
    assert.equal(h.service.getLinkStats().duplicatesDropped, 3);
    assert.equal(alarmOps(h.messages).length, 2);
  } finally {
    h.close();
  }
});

test('raised→cleared：富化 label/severity/advice/deviceName/type/floor/zone/location，cleared 后保留历史', () => {
  const h = createHarness();
  try {
    const r1 = h.ingest([evt('e-rc-1', 'raised', T0)]);
    assert.equal(r1.applied, 1);
    const active = h.service.listRecords({ status: 'active' });
    assert.equal(active.length, 1);
    const rec = active[0]!;
    assert.equal(rec.deviceId, 'UL03');
    assert.equal(rec.code, '20');
    assert.equal(rec.deviceName, '3 号堆垛机');
    assert.equal(rec.deviceType, 'stacker');
    assert.equal(rec.floor, '1F');
    assert.equal(rec.zone, 'A 区 · 03 巷道');
    assert.equal(rec.label, '短叉出叉超时');
    assert.equal(rec.severity, 'critical');
    assert.match(rec.advice ?? '', /货叉限位/);
    assert.equal(rec.location, '一层 · A 区 · 03 巷道');
    assert.equal(rec.status, 'active');
    assert.equal(rec.source, 's7');
    assert.equal(rec.raisedAt, new Date(T0).toISOString());
    assert.equal(rec.sourceTs, new Date(T0).toISOString());
    assert.equal(rec.repeatCount, 0);
    assert.equal(rec.clearedAt, undefined);
    assert.ok(rec.seq > 0);
    assert.equal(typeof rec.id, 'string');
    assert.ok(rec.id.length > 8);

    const T1 = T0 + 2000;
    const r2 = h.ingest([evt('e-rc-2', 'cleared', T1)]);
    assert.equal(r2.applied, 1);
    assert.equal(r2.ignored, 0);
    assert.equal(h.service.countActive(), 0);
    assert.equal(h.service.listRecords({ status: 'active' }).length, 0);

    const history = h.service.listRecords({ status: 'all' });
    assert.equal(history.length, 1);
    assert.equal(history[0]!.id, rec.id);
    assert.equal(history[0]!.status, 'cleared');
    assert.equal(history[0]!.clearedAt, new Date(T1).toISOString());
    assert.equal(history[0]!.raisedAt, rec.raisedAt); // raisedAt 保留
    assert.ok(history[0]!.seq > rec.seq);

    // 历史查询可按 deviceId / code 过滤
    assert.equal(h.service.listRecords({ status: 'all', deviceId: 'UL03' }).length, 1);
    assert.equal(h.service.listRecords({ status: 'all', deviceId: 'UL01' }).length, 0);
    assert.equal(h.service.listRecords({ status: 'all', code: '20' }).length, 1);

    const metrics = h.service.getAlarmMetrics();
    assert.equal(metrics.active, 0);
    assert.equal(metrics.clearedToday, 1);
    assert.equal(metrics.raisedToday, 1);
    assert.equal(metrics.mttrSeconds, 2);

    assert.deepEqual(alarmOps(h.messages), ['raised', 'cleared']);
    const clearedMsg = h.messages.find((m) => m.type === 'alarm' && m.op === 'cleared');
    assert.ok(clearedMsg && clearedMsg.type === 'alarm');
    assert.equal(clearedMsg.record.status, 'cleared');
    assert.equal(clearedMsg.record.id, rec.id);
    // 事实持久化：重新从 store 读取仍是 cleared 历史
    assert.equal(rowToRecord(h.store.getAlarmById(rec.id)!).status, 'cleared');
  } finally {
    h.close();
  }
});

test('重复 raised 合并：同实例 repeatCount 累加，updated 广播按 repeatMergeMs 节流', () => {
  const h = createHarness({ repeatMergeMs: 5000 });
  try {
    assert.equal(h.ingest([evt('e-merge-1', 'raised', T0)]).emitted, 1);
    const id = h.service.listRecords({ status: 'active' })[0]!.id;
    const seqAfterRaise = h.service.currentSeq();

    // 窗口内重复 raised：合并 repeatCount，但不额外广播 updated（节流）
    const r2 = h.ingest([evt('e-merge-2', 'raised', T0 + 300)]);
    assert.equal(r2.accepted, 1);
    assert.equal(r2.applied, 1);
    assert.equal(r2.emitted, 0);
    assert.equal(h.service.currentSeq(), seqAfterRaise);
    let rec = h.service.getRecordById(id)!;
    assert.equal(rec.repeatCount, 1);
    assert.equal(rec.id, id);
    assert.equal(rec.eventId, 'e-merge-2');
    assert.equal(rec.raisedAt, new Date(T0).toISOString());
    assert.notEqual(rec.updatedAt, undefined);

    // 再重复一次仍合并
    assert.equal(h.ingest([evt('e-merge-3', 'raised', T0 + 500)]).emitted, 0);
    rec = h.service.getRecordById(id)!;
    assert.equal(rec.repeatCount, 2);
    assert.equal(h.service.countActive(), 1);
    assert.equal(alarmOps(h.messages).length, 1);

    // 把合并窗口调为 0 后，下一次重复 raised 立即广播 updated
    h.service.updateConfig({ alarm: { ...h.service.getAlarmConfig(), repeatMergeMs: 0 } });
    const r4 = h.ingest([evt('e-merge-4', 'raised', T0 + 800)]);
    assert.equal(r4.emitted, 1);
    rec = h.service.getRecordById(id)!;
    assert.equal(rec.repeatCount, 3);
    assert.deepEqual(alarmOps(h.messages), ['raised', 'updated']);
    const updated = h.messages[h.messages.length - 1]!;
    assert.ok(updated.type === 'alarm');
    assert.equal(updated.op, 'updated');
    assert.equal(updated.record.repeatCount, 3);
    assert.equal(updated.record.id, id);
    assert.ok(updated.seq > seqAfterRaise);
  } finally {
    h.close();
  }
});

test('复燃：cleared 后 clearDebounceMs 内再次 raised 恢复原实例（同 id，op=restored）', () => {
  const h = createHarness({ clearDebounceMs: 300 });
  try {
    h.ingest([evt('e-re-1', 'raised', T0)]);
    const original = h.service.listRecords({ status: 'active' })[0]!;
    // 先确认再恢复，验证复燃会清空 ack 字段（需要重新确认）
    const acked = h.service.ack(original.id, { operator: '王工', note: '已知晓' });
    assert.equal(acked.status, 'acknowledged');
    assert.equal(acked.ackedBy, '王工');

    h.ingest([evt('e-re-2', 'cleared', T0 + 1000)]);
    assert.equal(h.service.getRecordById(original.id)?.status, 'cleared');
    assert.equal(h.service.countActive(), 0);

    // 墙钟上立即 re-raised（未等待 debounce），事件时间晚于 clear → 恢复原实例
    const r3 = h.ingest([evt('e-re-3', 'raised', T0 + 1100)]);
    assert.equal(r3.applied, 1);
    const restored = h.service.listRecords({ status: 'active' })[0]!;
    assert.equal(restored.id, original.id);
    assert.equal(restored.status, 'active');
    assert.equal(restored.clearedAt, undefined);
    assert.equal(restored.ackedAt, undefined);
    assert.equal(restored.ackedBy, undefined);
    assert.equal(restored.raisedAt, new Date(T0).toISOString());
    assert.equal(restored.repeatCount, 1);
    assert.equal(restored.eventId, 'e-re-3');
    assert.equal(h.service.listRecords({ status: 'all' }).length, 1); // 没有产生第二个实例
    assert.deepEqual(alarmOps(h.messages), ['raised', 'acknowledged', 'cleared', 'restored']);
    const restoredMsg = h.messages[h.messages.length - 1]!;
    assert.ok(restoredMsg.type === 'alarm');
    assert.equal(restoredMsg.op, 'restored');
    assert.equal(restoredMsg.record.id, original.id);
  } finally {
    h.close();
  }
});

test('复燃超时：cleared 超过 clearDebounceMs 后再 raised → 新实例；迟到旧 raised 被忽略', async () => {
  const h = createHarness({ clearDebounceMs: 60 });
  try {
    h.ingest([evt('e-new-1', 'raised', T0)]);
    const first = h.service.listRecords({ status: 'active' })[0]!;
    h.ingest([evt('e-new-2', 'cleared', T0 + 1000)]);
    await new Promise((resolve) => setTimeout(resolve, 110)); // 超过 debounce 窗口

    // 迟到的旧 raised（sourceTs 早于 clear 事件）即使窗口内也不能复活
    const late = h.ingest([evt('e-new-late', 'raised', T0 + 500)]);
    assert.equal(late.ignored, 1);
    assert.equal(late.applied, 0);
    assert.equal(h.service.countActive(), 0);
    assert.equal(h.service.getLinkStats().outOfOrderHandled, 1);

    // 窗口外的新 raised → 新实例（新 id，repeatCount 从 0 开始）
    const r3 = h.ingest([evt('e-new-3', 'raised', T0 + 2000)]);
    assert.equal(r3.applied, 1);
    const second = h.service.listRecords({ status: 'active' })[0]!;
    assert.notEqual(second.id, first.id);
    assert.equal(second.repeatCount, 0);
    assert.equal(h.service.listRecords({ status: 'all' }).length, 2);
    assert.equal(h.service.getRecordById(first.id)?.status, 'cleared');
    assert.deepEqual(alarmOps(h.messages), ['raised', 'cleared', 'raised']);
  } finally {
    h.close();
  }
});

test('不同 code 切换：新 code 的 raised 结束旧实例并创建新实例；旧 code 迟到的 cleared 不误解除新告警', () => {
  const h = createHarness();
  try {
    h.ingest([evt('e-sw-1', 'raised', T0)]);
    const oldRec = h.service.listRecords({ status: 'active' })[0]!;
    const oldMsgCount = h.messages.length;

    // 同一设备换告警码：37（升降变频器）
    const r2 = h.ingest([evt('e-sw-2', 'raised', T0 + 1000, { code: '37' })]);
    assert.equal(r2.applied, 1);
    assert.equal(r2.emitted, 2);
    assert.equal(h.service.countActive(), 1);
    const active = h.service.listRecords({ status: 'active' })[0]!;
    assert.notEqual(active.id, oldRec.id);
    assert.equal(active.code, '37');
    assert.equal(active.label, '升降变频器');
    assert.equal(active.severity, 'critical');
    const oldAfter = h.service.getRecordById(oldRec.id)!;
    assert.equal(oldAfter.status, 'cleared');
    assert.equal(oldAfter.clearedAt, new Date(T0 + 1000).toISOString());
    assert.deepEqual(alarmOps(h.messages.slice(oldMsgCount)), ['cleared', 'raised']);
    // 先旧后新，seq 严格递增
    const [clearedMsg, raisedMsg] = h.messages.slice(oldMsgCount) as Array<Extract<DurableMessage, { type: 'alarm' }>>;
    assert.equal(clearedMsg.record.id, oldRec.id);
    assert.equal(raisedMsg.record.id, active.id);
    assert.ok(raisedMsg.seq > clearedMsg.seq);

    // 旧 code 的 cleared 迟到（设备已切到新 code）：no-op，绝不能解除新告警
    const r3 = h.ingest([evt('e-sw-3', 'cleared', T0 + 2000)]);
    assert.equal(r3.ignored, 1);
    assert.equal(r3.applied, 0);
    assert.equal(h.service.getRecordById(oldRec.id)?.status, 'cleared');
    assert.equal(h.service.getRecordById(active.id)?.status, 'active');
    assert.equal(h.service.countActive(), 1);

    // 旧 code 的 raised 迟到（sourceTs 早于设备水位）同样被忽略
    const r4 = h.ingest([evt('e-sw-late', 'raised', T0 + 1500)]);
    assert.equal(r4.ignored, 1);
    assert.equal(h.service.listRecords({ status: 'active' })[0]!.id, active.id);

    // 新 code 正常 cleared
    const r5 = h.ingest([evt('e-sw-4', 'cleared', T0 + 3000, { code: '37' })]);
    assert.equal(r5.applied, 1);
    assert.equal(h.service.countActive(), 0);
    assert.equal(h.service.getRecordById(active.id)?.status, 'cleared');

    // 重启同码 → 已超过 debounce（默认 200ms，测试实际耗时通常 > 200ms；若有偶发则仍是新实例）
    // 此处不依赖墙钟：用新的 sourceTs 且 clear 之后足够久；跳过以保持确定性。
  } finally {
    h.close();
  }
});

test('乱序处理：早于实例 lastOrder 的 cleared 不解除当前告警；edgeSeq 同毫秒 tie-break', async () => {
  // clearDebounceMs=0：本用例只验证顺序判定，不希望“复燃”窗口把后续 raised 变成 restored。
  const h = createHarness({ clearDebounceMs: 0 });
  try {
    // 当前告警在 T0+5000 触发；随后到达一条 sourceTs=T0+1000 的旧 cleared → stale
    h.ingest([evt('e-oo-1', 'raised', T0 + 5000)]);
    const rec = h.service.listRecords({ status: 'active' })[0]!;
    const stale = h.ingest([evt('e-oo-2', 'cleared', T0 + 1000)]);
    assert.equal(stale.applied, 0);
    assert.equal(stale.ignored, 1);
    assert.equal(stale.emitted, 0);
    assert.equal(h.service.getRecordById(rec.id)?.status, 'active');
    assert.equal(h.service.countActive(), 1);
    assert.equal(h.service.getLinkStats().outOfOrderHandled, 1);

    // 同毫秒到达的 cleared：edgeSeq 小于 raised 的 edgeSeq → stale
    h.ingest([evt('e-oo-3', 'cleared', T0 + 9000, { edgeSeq: 7 })]);
    // 上面这条对当前告警（raised at T0+5000，无 edgeSeq）是更新的合法 clear → 先恢复为 active 再测同毫秒
    assert.equal(h.service.countActive(), 0);

    // 重新触发（同码，窗口外/新事件）— 直接验证同毫秒 tie-break：
    h.ingest([evt('e-oo-4', 'raised', T0 + 12000, { edgeSeq: 5 })]);
    const rec2 = h.service.listRecords({ status: 'active' })[0]!;
    const staleEdge = h.ingest([evt('e-oo-5', 'cleared', T0 + 12000, { edgeSeq: 3 })]);
    assert.equal(staleEdge.ignored, 1);
    assert.equal(staleEdge.applied, 0);
    assert.equal(h.service.getRecordById(rec2.id)?.status, 'active');

    // 同毫秒、edgeSeq 更大的 cleared → 接受
    const okClear = h.ingest([evt('e-oo-6', 'cleared', T0 + 12000, { edgeSeq: 6 })]);
    assert.equal(okClear.applied, 1);
    assert.equal(h.service.getRecordById(rec2.id)?.status, 'cleared');

    // 重复 raised 的乱序：活跃实例 lastOrder 之后的旧事件仍可合并；更早的则 stale
    await new Promise((resolve) => setTimeout(resolve, 8)); // 确保已超过 clearDebounceMs=0 的复燃窗口
    h.ingest([evt('e-oo-7', 'raised', T0 + 20000, { edgeSeq: 10 })]);
    const mergeRec = h.service.listRecords({ status: 'active' })[0]!;
    const olderRepeat = h.ingest([evt('e-oo-8', 'raised', T0 + 20000, { edgeSeq: 9 })]);
    assert.equal(olderRepeat.ignored, 1);
    assert.equal(h.service.getRecordById(mergeRec.id)?.repeatCount, 0);
    const newerRepeat = h.ingest([evt('e-oo-9', 'raised', T0 + 20000, { edgeSeq: 11 })]);
    assert.equal(newerRepeat.applied, 1);
    assert.equal(h.service.getRecordById(mergeRec.id)?.repeatCount, 1);
  } finally {
    h.close();
  }
});

test('未知设备/未知告警码：生成兜底标签不崩溃，已登记告警码可跨设备复用文案', () => {
  const h = createHarness();
  try {
    // 1) 未知设备 + 未登记 code，未带 label
    const r1 = h.ingest([{ eventId: 'e-unk-1', deviceId: 'ZZ-404', code: 'ZZ-999', state: 'raised', sourceTs: T0 }]);
    assert.equal(r1.applied, 1);
    const rec1 = h.service.listRecords({ status: 'active', deviceId: 'ZZ-404' })[0]!;
    assert.equal(rec1.deviceName, '未知设备 ZZ-404');
    assert.equal(rec1.label, '未登记告警 ZZ-999');
    assert.equal(rec1.severity, 'warning');
    assert.equal(rec1.deviceType, 'conveyor'); // 无前缀可推断时的通用兜底
    assert.equal(rec1.floor, '1F');
    assert.equal(rec1.zone, '未登记区域');
    assert.equal(rec1.location, '一层 · 未登记区域（输送机）');
    assert.match(rec1.advice ?? '', /未在设备清单中登记/);
    assert.equal(rec1.raisedAt, new Date(T0).toISOString());

    // 2) 未知设备 + 已登记 code：文案沿用全局告警字典，按 code 前缀推断设备类型
    const r2 = h.ingest([{ eventId: 'e-unk-2', deviceId: 'XX-LIFT-9', code: 'LIFT-101', state: 'raised', sourceTs: T0 + 100 }]);
    assert.equal(r2.applied, 1);
    const rec2 = h.service.listRecords({ status: 'active', deviceId: 'XX-LIFT-9' })[0]!;
    assert.equal(rec2.label, '1F 层门联锁断开');
    assert.equal(rec2.severity, 'critical');
    assert.equal(rec2.deviceType, 'lift');
    assert.equal(rec2.deviceName, '未知设备 XX-LIFT-9');
    assert.match(rec2.location ?? '', /未登记区域/);

    // 3) 已知设备 + 未登记 code：保留设备信息，label 可用事件自带的 label
    const r3 = h.ingest([
      { eventId: 'e-unk-3', deviceId: 'CP32', code: 'CONV-999', state: 'raised', sourceTs: T0 + 200, label: '自定义故障描述' },
    ]);
    assert.equal(r3.applied, 1);
    const rec3 = h.service.listRecords({ status: 'active', deviceId: 'CP32' })[0]!;
    assert.equal(rec3.deviceName, '2F 入库输送线');
    assert.equal(rec3.deviceType, 'conveyor');
    assert.equal(rec3.floor, '2F');
    assert.equal(rec3.label, '自定义故障描述');
    assert.equal(rec3.severity, 'warning');
    assert.equal(rec3.location, '二层 · 东端 · 2F 入库输送');

    // 4) 未知设备 + 未登记 code + 自带 label
    h.ingest([{ eventId: 'e-unk-4', deviceId: 'GHOST', code: 'SRM-777', state: 'raised', sourceTs: T0 + 300 }]);
    const rec4 = h.service.listRecords({ status: 'active', deviceId: 'GHOST' })[0]!;
    assert.equal(rec4.deviceType, 'stacker'); // 按 SRM- 前缀推断
    assert.equal(rec4.label, '未登记告警 SRM-777');
    assert.equal(rec4.severity, 'warning');

    assert.equal(h.service.countActive(), 4);
    // 兜底告警也能正常清除
    const clear = h.ingest([{ eventId: 'e-unk-5', deviceId: 'ZZ-404', code: 'ZZ-999', state: 'cleared', sourceTs: T0 + 400 }]);
    assert.equal(clear.applied, 1);
    assert.equal(h.service.getRecordById(rec1.id)?.status, 'cleared');
  } finally {
    h.close();
  }
});

test('校验失败与部分成功：非法事件进 errors/rejected，合法事件照常处理', () => {
  const h = createHarness();
  try {
    const result = h.ingest([
      { eventId: 'e-val-ok', deviceId: 'UL01', code: '20', state: 'raised', sourceTs: T0 },
      { eventId: 'e-val-1', deviceId: 'UL01', state: 'raised' }, // 缺 code
      { eventId: 'e-val-2', deviceId: 'UL01', code: '37', state: 'exploded' }, // 非法 state
      { eventId: 'e-val-3', deviceId: '', code: '37', state: 'raised' }, // 空 deviceId
      { eventId: 'e-val-4', deviceId: 'UL02', code: '37', state: 'raised', sourceTs: 'not-a-date' },
      { eventId: 'e-val-5', deviceId: 'UL02', code: '37', state: 'raised', edgeSeq: -1 },
      { eventId: 'e-val-6', deviceId: 'UL02', code: '37', state: 'raised', source: 'carrier-pigeon' },
      'not-an-object' as unknown as Record<string, unknown>,
    ]);
    assert.equal(result.accepted, 1);
    assert.equal(result.applied, 1);
    assert.equal(result.rejected, 7);
    assert.equal(result.errors.length, 7);
    assert.equal(result.errors[0]!.index, 1);
    assert.match(result.errors[0]!.reason, /code/);
    assert.equal(result.errors[0]!.eventId, 'e-val-1');
    assert.equal(result.errors[1]!.index, 2);
    assert.match(result.errors[1]!.reason, /state/);
    assert.equal(result.errors[5]!.index, 6);
    assert.match(result.errors[5]!.reason, /source/);
    assert.equal(result.errors[6]!.index, 7);
    assert.equal(h.service.countActive(), 1);
    assert.equal(h.ingest([{ eventId: 'e-val-ok', deviceId: 'UL01', code: '20', state: 'raised', sourceTs: T0 }]).duplicates, 1);

    // 缺失 eventId → 服务端生成（srv- 前缀），不视为错误
    const gen = h.ingest([{ deviceId: 'UL02', code: 'SRM-124', state: 'raised', sourceTs: T0 + 100 }]);
    assert.equal(gen.accepted, 1);
    const generatedRecord = h.service.listRecords({ status: 'active', deviceId: 'UL02' })[0]!;
    assert.match(generatedRecord.eventId, /^srv-/);

    // sourceTs 支持 ISO 字符串 / 秒级时间戳；缺失时使用服务端时间
    h.ingest([
      { eventId: 'e-val-iso', deviceId: 'F1-WRAP1', code: 'WRAP-201', state: 'raised', sourceTs: new Date(T0 + 200).toISOString() },
      { eventId: 'e-val-sec', deviceId: 'F2-WRAP1', code: 'WRAP-201', state: 'raised', sourceTs: Math.floor((T0 + 300) / 1000) },
      { eventId: 'e-val-no-ts', deviceId: 'F3-WRAP1', code: 'WRAP-201', state: 'raised' },
    ]);
    assert.equal(h.service.listRecords({ status: 'active', deviceId: 'F1-WRAP1' })[0]!.raisedAt, new Date(T0 + 200).toISOString());
    const liftRec = h.service.listRecords({ status: 'active', deviceId: 'F2-WRAP1' })[0]!;
    assert.equal(Date.parse(liftRec.raisedAt), Math.floor((T0 + 300) / 1000) * 1000);
    const wrapRec = h.service.listRecords({ status: 'active', deviceId: 'F3-WRAP1' })[0]!;
    assert.ok(Math.abs(Date.parse(wrapRec.raisedAt) - Date.now()) < 5000);
  } finally {
    h.close();
  }
});

test('ack / clear 控制面：状态、审计、即时回调、重复操作 409；allowAck=false 时 403', () => {
  const h = createHarness();
  try {
    h.ingest([
      evt('e-cmd-1', 'raised', T0), // critical
      evt('e-cmd-2', 'raised', T0 + 100, { deviceId: 'CP32', code: 'CONV-210' }), // warning
    ]);
    const critical = h.service.listRecords({ status: 'active', severity: 'critical' })[0]!;
    const warning = h.service.listRecords({ status: 'active', severity: 'warning' })[0]!;

    const commandCalls: string[] = [];
    h.service.onCommand = (action, record) => commandCalls.push(`${action}:${record.id}`);

    const acked = h.service.ack(warning.id, { operator: '李班长', note: '已到现场确认' });
    assert.equal(acked.status, 'acknowledged');
    assert.equal(acked.ackedBy, '李班长');
    assert.ok(acked.ackedAt);
    assert.equal(acked.id, warning.id);
    assert.equal(h.service.getAlarmMetrics().acknowledged, 1);
    assert.equal(h.service.getAlarmMetrics().active, 2); // 已确认仍属于未恢复
    assert.equal(h.service.getAlarmMetrics().warning, 1);
    assert.equal(h.service.getAlarmMetrics().critical, 1);
    assert.deepEqual(commandCalls, [`ack:${warning.id}`]);
    const ackMsg = h.messages[h.messages.length - 1]!;
    assert.ok(ackMsg.type === 'alarm');
    assert.equal(ackMsg.op, 'acknowledged');

    // 重复 ack：幂等返回，不再广播/不再触发 onCommand，但写审计
    const ackedAgain = h.service.ack(warning.id, { operator: '李班长', note: '重复确认' });
    assert.equal(ackedAgain.status, 'acknowledged');
    assert.equal(ackedAgain.ackedAt, acked.ackedAt);
    assert.equal(commandCalls.length, 1);
    const auditAfterAck = h.store.listAudit(20);
    assert.equal(auditAfterAck.filter((a) => a.action === 'ack').length, 2);
    assert.equal(auditAfterAck.find((a) => a.action === 'ack')!.operator, '李班长');
    assert.equal(auditAfterAck.find((a) => a.action === 'ack')!.alarmId, warning.id);

    // clear critical：已恢复、审计、onCommand、广播 cleared
    const beforeSeq = h.service.currentSeq();
    const cleared = h.service.clear(critical.id, { operator: '张工', note: '复位成功' });
    assert.equal(cleared.status, 'cleared');
    assert.ok(cleared.clearedAt);
    assert.equal(cleared.id, critical.id);
    assert.equal(h.service.getAlarmMetrics().active, 1);
    assert.equal(h.service.getAlarmMetrics().critical, 0);
    assert.equal(h.service.getAlarmMetrics().clearedToday, 1);
    assert.ok(h.service.currentSeq() > beforeSeq);
    assert.deepEqual(commandCalls, [`ack:${warning.id}`, `clear:${critical.id}`]);
    const clearMsg = h.messages[h.messages.length - 1]!;
    assert.ok(clearMsg.type === 'alarm');
    assert.equal(clearMsg.op, 'cleared');
    const clearAudit = h.store.listAudit(20).find((a) => a.action === 'clear')!;
    assert.equal(clearAudit.alarmId, critical.id);
    assert.equal(clearAudit.deviceId, 'UL03');
    assert.equal(clearAudit.code, '20');
    assert.equal(clearAudit.operator, '张工');
    assert.equal(clearAudit.note, '复位成功');

    // 已恢复的告警：再次 clear / ack → 409；不存在 → 404
    assert.throws(
      () => h.service.clear(critical.id),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
    assert.throws(
      () => h.service.ack(critical.id),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
    assert.throws(
      () => h.service.ack('no-such-id'),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );
    assert.throws(
      () => h.service.clear('no-such-id'),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );
  } finally {
    h.close();
  }

  // allowAck=false：控制面命令被禁止（演示事件仍可注入）
  const locked = createHarness({ allowAck: false });
  try {
    locked.ingest([evt('e-lock-1', 'raised', T0)]);
    const rec = locked.service.listRecords({ status: 'active' })[0]!;
    assert.throws(
      () => locked.service.ack(rec.id),
      (error: unknown) => error instanceof HttpError && error.status === 403,
    );
    assert.throws(
      () => locked.service.clear(rec.id),
      (error: unknown) => error instanceof HttpError && error.status === 403,
    );
    assert.equal(locked.service.getRecordById(rec.id)?.status, 'active');
  } finally {
    locked.close();
  }
});

test('链路暂停队列：暂停期间事件入队不生效，恢复后按 FIFO 排空并应用（含重复/乱序）', () => {
  const h = createHarness();
  try {
    h.service.setPaused(true);
    const queuedRaise = h.ingest([evt('e-p-1', 'raised', T0)]);
    assert.equal(queuedRaise.accepted, 1);
    assert.equal(queuedRaise.queued, 1);
    assert.equal(queuedRaise.applied, 0);
    assert.equal(h.service.countActive(), 0);
    assert.equal(h.service.pausedQueueLength, 1);
    // 暂停期间重复 eventId 尚未入库 → 再次入队（恢复时第二条按重复处理）
    assert.equal(h.ingest([evt('e-p-1', 'raised', T0)]).queued, 1);
    assert.equal(h.service.pausedQueueLength, 2);
    assert.equal(h.messages.length, 0);

    h.service.setPaused(false);
    const drained = h.service.drainPausedQueue();
    assert.equal(drained.queued, 0);
    assert.equal(drained.accepted, 1);
    assert.equal(drained.duplicates, 1);
    assert.equal(drained.applied, 1);
    assert.equal(h.service.countActive(), 1);
    assert.equal(h.service.pausedQueueLength, 0);
    assert.equal(h.messages.length, 1);

    // 暂停期间的状态查询仍是旧状态；discard 清空
    h.service.setPaused(true);
    h.ingest([evt('e-p-2', 'cleared', T0 + 500)]);
    assert.equal(h.service.countActive(), 1);
    assert.equal(h.service.discardPausedQueue(), 1);
    h.service.setPaused(false);
    assert.equal(h.service.drainPausedQueue().accepted, 0);
  } finally {
    h.close();
  }
});
