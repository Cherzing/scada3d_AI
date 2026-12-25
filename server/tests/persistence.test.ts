/**
 * 重启与持久化测试：
 *  - 同一 SQLite 文件重启后：活跃告警 / acknowledged 状态 / 审计 / seq / epoch / 已处理 eventId 全部延续；
 *  - WS 首连 snapshot 能恢复活跃告警；重启后重复旧 eventId 仍幂等；新事件 seq 继续递增；
 *  - 保留期清理：只清理超期的已恢复告警，活跃告警永久保留。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { api, connectWs, startTestRuntime, unwrap, TEST_EDGE_TOKEN } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

test('重启恢复：活跃告警、ack 状态、审计、seq/epoch、eventId 幂等与 WS snapshot 均延续', async (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'scada3d-restart-'));

  // ---------- 第 1 次启动 ----------
  const ctx1 = await startTestRuntime({ dataDir, keepData: true });
  let seqBefore = 0;
  let epoch1 = '';
  let alarmId = '';
  let baseEvent: Record<string, unknown> = {};
  try {
    const trig = unwrap(await api(ctx1, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
    alarmId = trig.record.id;
    baseEvent = trig.event;
    const ack = unwrap(await api(ctx1, 'POST', `/api/alarms/${alarmId}/ack`, { body: { operator: '李工', note: '重启前确认' } }));
    assert.equal(ack.status, 'acknowledged');
    const health = unwrap(await api(ctx1, 'GET', '/api/health'));
    seqBefore = health.seq;
    epoch1 = health.epoch;
    assert.ok(seqBefore > 0);
    assert.equal(unwrap(await api(ctx1, 'GET', '/api/alarms?status=active')).length, 1);
  } finally {
    await ctx1.close();
  }

  // ---------- 第 2 次启动（同一数据目录）----------
  const ctx2 = await startTestRuntime({ dataDir, keepData: true });
  t.after(() => ctx2.close());
  const health2 = unwrap(await api(ctx2, 'GET', '/api/health'));
  assert.equal(health2.epoch, epoch1, '同一数据库的 epoch 应保持不变');
  assert.ok(health2.seq >= seqBefore, `seq 不应回退: before=${seqBefore} after=${health2.seq}`);

  const boot = unwrap(await api(ctx2, 'GET', '/api/bootstrap'));
  assert.equal(boot.epoch, epoch1);
  assert.equal(boot.alarms.length, 1);
  const restored = boot.alarms[0];
  assert.equal(restored.id, alarmId);
  assert.equal(restored.deviceId, 'UL03');
  assert.equal(restored.code, '20');
  assert.equal(restored.label, '短叉出叉超时');
  assert.equal(restored.deviceName, '3 号堆垛机');
  assert.equal(restored.floor, '1F');
  assert.equal(restored.zone, 'A 区 · 03 巷道');
  assert.equal(restored.status, 'acknowledged');
  assert.equal(restored.ackedBy, '李工');
  assert.equal(restored.ackedAt !== undefined, true);
  assert.equal(restored.raisedAt, new Date(baseEvent.sourceTs as number).toISOString());
  assert.equal(restored.repeatCount, 0);
  assert.deepEqual(boot.activeIds, [alarmId]);
  assert.equal(boot.metrics.alarms.active, 1);
  assert.equal(boot.metrics.alarms.acknowledged, 1);
  assert.equal(boot.metrics.alarms.critical, 1);

  // WS 首连 snapshot 恢复告警（epoch 相同；snapshot.seq 大于重启前 seq）
  const probe = await connectWs(ctx2.wsUrl);
  t.after(() => probe.close());
  const hello = await probe.waitFor((m) => m.type === 'hello');
  const snap = await probe.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello.epoch, epoch1);
  assert.equal(hello.seq, snap.seq - 1);
  assert.ok(snap.seq > seqBefore);
  assert.equal(snap.alarms.length, 1);
  assert.equal(snap.alarms[0].id, alarmId);
  assert.equal(snap.alarms[0].status, 'acknowledged');
  assert.equal(snap.activeIds[0], alarmId);

  // 审计持久化
  const audit = unwrap(await api(ctx2, 'GET', '/api/audit?limit=20'));
  const ackAudit = audit.find((a: any) => a.action === 'ack' && a.alarmId === alarmId);
  assert.ok(ackAudit, 'ack 审计应在重启后保留');
  assert.equal(ackAudit.operator, '李工');
  assert.equal(ackAudit.note, '重启前确认');

  // 重启后重放旧 eventId：仍按幂等丢弃（processed_events 持久化）
  const replay = unwrap(await api(ctx2, 'POST', '/api/ingest/events', { token: TEST_EDGE_TOKEN, body: baseEvent }));
  assert.equal(replay.accepted, 0);
  assert.equal(replay.duplicates, 1);
  assert.equal(replay.emitted, 0);
  assert.equal(unwrap(await api(ctx2, 'GET', `/api/alarms/${alarmId}`)).ackedAt, restored.ackedAt);

  // 新事件：seq 在当前（重启后）基线上继续递增，不与重启前冲突
  const newEvent = {
    eventId: 'restart-new-1',
    deviceId: 'CP32',
    code: 'CONV-210',
    state: 'raised',
    source: 's7',
    sourceTs: Date.now() - 500,
  };
  const ingested = unwrap(await api(ctx2, 'POST', '/api/ingest/events', { token: TEST_EDGE_TOKEN, body: newEvent }));
  assert.equal(ingested.applied, 1);
  const raisedMsg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.deviceId === 'CP32');
  assert.ok(raisedMsg.seq > snap.seq);
  const boot2 = unwrap(await api(ctx2, 'GET', '/api/bootstrap'));
  assert.equal(boot2.alarms.length, 2);
  const newRecord = boot2.alarms.find((a: any) => a.deviceId === 'CP32');
  assert.equal(newRecord.label, '输送机堵包');
  assert.equal(newRecord.deviceName, '2F 入库输送线');

  // ack 后的告警被人工复位，再重启验证 cleared 历史保留
  unwrap(await api(ctx2, 'POST', `/api/alarms/${alarmId}/clear`, { body: { operator: '张工' } }));
  await ctx2.close();

  // ---------- 第 3 次启动 ----------
  const ctx3 = await startTestRuntime({ dataDir, keepData: true });
  t.after(() => ctx3.close());
  // 注意：node:test 的 after 钩子按注册顺序执行；清理临时目录必须最后注册（等所有 runtime 都关闭后）。
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  const boot3 = unwrap(await api(ctx3, 'GET', '/api/bootstrap'));
  assert.equal(boot3.alarms.length, 1);
  assert.equal(boot3.alarms[0].deviceId, 'CP32');
  const all = unwrap(await api(ctx3, 'GET', '/api/alarms?status=all&limit=500'));
  assert.equal(all.length, 2);
  const old = all.find((a: any) => a.id === alarmId);
  assert.equal(old.status, 'cleared');
  assert.ok(old.clearedAt);
  assert.equal(old.ackedBy, '李工');
  const health3 = unwrap(await api(ctx3, 'GET', '/api/health'));
  assert.equal(health3.epoch, epoch1);
  assert.ok(health3.seq > seqBefore);
});

test('保留期清理：仅删除超过 retentionDays 的已恢复告警；活跃告警与今日历史保留', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());
  const now = Date.now();
  const oldRaised = now - 5 * 86_400_000;
  const events = [
    // 5 天前触发并恢复 → 应被清理（retentionDays=1）
    { eventId: 'prune-old-cleared', deviceId: 'UL01', code: '20', state: 'raised', sourceTs: oldRaised },
    { eventId: 'prune-old-cleared-c', deviceId: 'UL01', code: '20', state: 'cleared', sourceTs: oldRaised + 60_000 },
    // 5 天前触发但一直活跃 → 永不清理
    { eventId: 'prune-old-active', deviceId: 'UL02', code: '37', state: 'raised', sourceTs: oldRaised + 1000 },
    // 今天触发并恢复 → 保留
    { eventId: 'prune-new-raised', deviceId: 'UL03', code: 'SRM-124', state: 'raised', sourceTs: now - 3000 },
    { eventId: 'prune-new-cleared', deviceId: 'UL03', code: 'SRM-124', state: 'cleared', sourceTs: now - 1000 },
  ];
  // 事件按升序时间到达，避免乱序被忽略
  const ing = unwrap(await api(ctx, 'POST', '/api/ingest/events', { token: TEST_EDGE_TOKEN, body: { events } }));
  assert.equal(ing.accepted, 5);
  assert.equal(ing.applied, 5);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=all&limit=500')).length, 3);

  // 直接调用 service.prune（运行时每 10 分钟自动执行；测试立即触发）
  const pruned = ctx.runtime.service.prune(1, now);
  assert.equal(pruned.alarms, 1);
  const all = unwrap(await api(ctx, 'GET', '/api/alarms?status=all&limit=500'));
  assert.equal(all.length, 2);
  assert.deepEqual(new Set(all.map((a: any) => a.deviceId)), new Set(['UL02', 'UL03']));
  assert.equal(all.find((a: any) => a.deviceId === 'UL02').status, 'active');
  assert.equal(all.find((a: any) => a.deviceId === 'UL03').status, 'cleared');
  // 活跃的旧告警（5 天前 raisedAt）不会被清理
  assert.equal(all.find((a: any) => a.deviceId === 'UL02').raisedAt, new Date(oldRaised + 1000).toISOString());
  // 新历史仍可查询
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=all&deviceId=UL03')).length, 1);
});
