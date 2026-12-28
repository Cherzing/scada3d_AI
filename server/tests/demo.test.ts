/**
 * 演练/模拟器集成测试（真实临时端口 + WS 可选）：
 *  - trigger / clear / burst / reset / pause-link / resume-link / replay / duplicate / out-of-order
 *  - 自动演练节奏：启动约 4s 先出 warning，autoClear 到点自动 cleared，autoSimulate=false 不自动注入
 *  - ADMIN_TOKEN 保护 /api/admin/* 与 /api/demo/*
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { TEST_EDGE_TOKEN, api, startTestRuntime, unwrap, sleep, connectWs } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs: number, intervalMs = 80): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`waitFor 超时（${timeoutMs}ms）`);
    await sleep(intervalMs);
  }
}

test('demo：trigger/clear/burst/reset、场景解析、未知设备兜底、重复触发合并与审计', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  // 默认 trigger：自动挑一个场景（crane-fork → UL03/20）
  const first = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', operator: '验收员' } }));
  assert.equal(first.action, 'trigger');
  assert.ok(first.record);
  assert.equal(first.record.deviceId, 'UL03');
  assert.equal(first.record.code, '20');
  assert.equal(first.record.label, '短叉出叉超时');
  assert.equal(first.record.severity, 'critical');
  assert.equal(first.record.source, 'simulator');
  assert.equal(first.record.status, 'active');
  assert.equal(first.alarm.id, first.record.id);
  assert.equal(first.queued, false);
  assert.equal(first.merged, false);
  assert.equal(first.event.state, 'raised');
  assert.equal(first.event.source, 'simulator');
  assert.equal(first.event.deviceId, 'UL03');
  assert.equal(typeof first.autoClearInMs, 'number');
  assert.ok(first.autoClearInMs >= 30_000 && first.autoClearInMs <= 60_000);
  assert.equal(first.ingest.applied, 1);

  // 同一场景再次 trigger：同实例 merge，repeatCount+1；不再重置自动恢复定时器
  const second = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  assert.equal(second.record.id, first.record.id);
  assert.equal(second.record.repeatCount, 1);
  assert.equal(second.merged, true);
  assert.equal(second.autoClearInMs, null);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 1);

  // 指定场景 conveyor-jam（CP32 / CONV-210）：输送机堵包（AGV 虚拟数据已删除，不再有 AGV 演练场景）
  const jam = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }));
  assert.equal(jam.record.deviceId, 'CP32');
  assert.equal(jam.record.code, 'CONV-210');
  assert.equal(jam.record.label, '输送机堵包');
  assert.equal(jam.record.severity, 'warning');
  assert.equal(jam.record.deviceType, 'conveyor');
  assert.equal(jam.record.floor, '2F');
  assert.equal(jam.record.zone, '东端 · 2F 入库输送');
  assert.equal(jam.record.deviceName, '2F 入库输送线');
  assert.equal(jam.record.location, '二层 · 东端 · 2F 入库输送');
  assert.match(jam.record.advice, /堵包/);

  // 显式 deviceId + code：UL05 / 1037
  const explicit = unwrap(
    await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL05', code: '1037' } }),
  );
  assert.equal(explicit.record.deviceId, 'UL05');
  assert.equal(explicit.record.code, '1037');
  assert.equal(explicit.record.label, '升降变频器');
  assert.equal(explicit.record.deviceName, '5 号堆垛机');

  // 未知设备 + 未知 code：兜底标签，不崩溃
  const unknown = await api(ctx, 'POST', '/api/demo/scenario', {
    body: { action: 'trigger', deviceId: 'UNKNOWN-X', code: 'FOO-1' },
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.data.record.deviceName, '未知设备 UNKNOWN-X');
  assert.equal(unknown.body.data.record.label, '未登记告警 FOO-1');
  assert.equal(unknown.body.data.record.severity, 'warning');
  assert.equal(unknown.body.data.record.location.includes('未登记区域'), true);

  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 4);

  // 非法输入
  const badScenario = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'nope' } });
  assert.equal(badScenario.status, 404);
  assert.equal(badScenario.body.code, 404);
  const badAction = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'explode' } });
  assert.equal(badAction.status, 400);
  assert.match(badAction.body.msg, /action 非法/);
  const missingAction = await api(ctx, 'POST', '/api/demo/scenario', { body: {} });
  assert.equal(missingAction.status, 400);

  // clear：按场景
  const cleared = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'conveyor-jam' } }));
  assert.equal(cleared.action, 'clear');
  assert.equal(cleared.record.id, jam.record.id);
  assert.equal(cleared.record.status, 'cleared');
  assert.ok(cleared.record.clearedAt);
  assert.equal(cleared.queued, false);
  assert.equal(cleared.ingest.applied, 1);
  const clearedAgain = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'conveyor-jam' } });
  assert.equal(clearedAgain.status, 404);

  // clear：按 deviceId（不指定 code → 清该设备当前活跃实例）
  const clearedByDevice = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', deviceId: 'UL05' } }));
  assert.equal(clearedByDevice.record.deviceId, 'UL05');
  assert.equal(clearedByDevice.record.status, 'cleared');

  // burst：只注入空闲场景（AGV 虚拟数据删除后仅剩 3 个演练场景，其中 crane-fork 的 UL03 仍活跃 → 本轮可注入 2 条），不重复设备
  const beforeBurst = unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length;
  const burst = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'burst', count: 3 } }));
  assert.equal(burst.action, 'burst');
  assert.equal(burst.records.length, 2);
  assert.equal(burst.events.length, 2);
  assert.equal(new Set(burst.records.map((r: any) => r.id)).size, 2);
  assert.equal(new Set(burst.records.map((r: any) => r.deviceId)).size, 2);
  const afterBurst = unwrap(await api(ctx, 'GET', '/api/alarms?status=active'));
  assert.equal(afterBurst.length, beforeBurst + 2);
  const allBeforeReset = unwrap(await api(ctx, 'GET', '/api/alarms?status=all&limit=500'));

  // reset：清空全部活跃告警
  const reset = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'reset', operator: '验收员' } }));
  assert.equal(reset.action, 'reset');
  assert.equal(reset.cleared, afterBurst.length);
  assert.equal(reset.discardedQueued, 0);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 0);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=all&limit=500')).length, allBeforeReset.length); // 历史不删
  // autoSimulate=false：reset 后不会自动再注入
  await sleep(400);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 0);

  // 审计
  const audit = unwrap(await api(ctx, 'GET', '/api/audit?limit=100'));
  const actions = new Set(audit.map((a: any) => a.action));
  for (const expected of ['demo.trigger', 'demo.clear', 'demo.burst', 'demo.reset']) {
    assert.ok(actions.has(expected), `审计应包含 ${expected}`);
  }
  const triggerAudit = audit.find((a: any) => a.action === 'demo.trigger' && a.operator === '验收员');
  assert.ok(triggerAudit);
  assert.equal(triggerAudit.deviceId, 'UL03');
  assert.equal(triggerAudit.code, '20');
  assert.equal(typeof triggerAudit.detail.eventId, 'string');
});

test('demo：duplicate/replay 幂等、out-of-order 乱序忽略、pause-link/resume-link 队列', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  const base = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  const rec = base.record;
  assert.equal(rec.repeatCount, 0);

  // duplicate：重发同一 eventId → duplicates=1，状态/计数不变
  const dup = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'duplicate' } }));
  assert.equal(dup.action, 'duplicate');
  assert.equal(dup.alarmId, rec.id);
  assert.equal(dup.eventId, rec.eventId);
  assert.equal(dup.duplicates, 1);
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.unchanged, true);
  assert.equal(dup.repeatCountBefore, 0);
  assert.equal(dup.repeatCountAfter, 0);
  assert.equal(dup.queued, false);
  let after = unwrap(await api(ctx, 'GET', `/api/alarms/${rec.id}`));
  assert.equal(after.repeatCount, 0);
  assert.equal(after.updatedAt, rec.updatedAt);

  // replay：重放最近一条已处理事件（同 eventId）→ duplicates=1
  const replay = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'replay' } }));
  assert.equal(replay.action, 'replay');
  assert.equal(replay.eventId, rec.eventId);
  assert.equal(replay.duplicates, 1);
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.queued, false);
  after = unwrap(await api(ctx, 'GET', `/api/alarms/${rec.id}`));
  assert.equal(after.updatedAt, rec.updatedAt);

  // out-of-order：sourceTs 早 10s 的迟到 raised（新 eventId）→ ignored=1，状态不变
  const ooo = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'out-of-order' } }));
  assert.equal(ooo.action, 'out-of-order');
  assert.equal(ooo.alarmId, rec.id);
  assert.equal(ooo.ignored, true);
  assert.equal(ooo.applied, 0);
  assert.equal(ooo.unchanged, true);
  assert.equal(ooo.repeatCountBefore, 0);
  assert.equal(ooo.repeatCountAfter, 0);
  assert.equal(ooo.queued, false);
  assert.ok(Date.parse(ooo.staleSourceTs) < Date.parse(rec.raisedAt));
  after = unwrap(await api(ctx, 'GET', `/api/alarms/${rec.id}`));
  assert.equal(after.updatedAt, rec.updatedAt);
  const stats = unwrap(await api(ctx, 'GET', '/api/state')).metrics.link;
  assert.equal(stats.outOfOrderHandled, 1);
  assert.equal(stats.duplicatesDropped, 2);

  // pause-link：事件入队不生效
  const paused = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'pause-link' } }));
  assert.equal(paused.paused, true);
  assert.equal(paused.alreadyPaused, false);
  let link = unwrap(await api(ctx, 'GET', '/api/state')).metrics.link;
  assert.equal(link.paused, true);
  assert.equal(link.connected, true);

  const queued1 = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));
  assert.equal(queued1.queued, true);
  assert.equal(queued1.record, null);
  assert.equal(queued1.alarm, null);
  assert.equal(queued1.ingest.queued, 1);
  assert.equal(queued1.ingest.accepted, 1);
  assert.equal(queued1.ingest.applied, 0);
  const queued2 = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }));
  assert.equal(queued2.queued, true);
  assert.equal(queued2.record, null);

  // 暂停期间只有 pause 前的告警
  let active = unwrap(await api(ctx, 'GET', '/api/alarms?status=active'));
  assert.equal(active.length, 1);
  assert.equal(active[0].id, rec.id);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?deviceId=F3-WRAP1')).length, 0);

  // 重复 pause 幂等
  const pausedAgain = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'pause-link' } }));
  assert.equal(pausedAgain.alreadyPaused, true);

  // resume-link：FIFO 排空并应用
  const resumed = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'resume-link' } }));
  assert.equal(resumed.paused, false);
  assert.equal(resumed.alreadyPaused, false);
  assert.equal(resumed.drained.queued, 0);
  assert.equal(resumed.drained.accepted, 2);
  assert.equal(resumed.drained.applied, 2);
  assert.equal(resumed.drained.duplicates, 0);
  assert.equal(resumed.drained.ignored, 0);
  active = unwrap(await api(ctx, 'GET', '/api/alarms?status=active'));
  assert.equal(active.length, 3);
  const byDevice = new Map(active.map((a: any) => [a.deviceId, a]));
  assert.equal((byDevice.get('F3-WRAP1') as any).label, '膜卷断膜');
  assert.equal((byDevice.get('CP32') as any).label, '输送机堵包');
  link = unwrap(await api(ctx, 'GET', '/api/state')).metrics.link;
  assert.equal(link.paused, false);
  assert.equal((await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'resume-link' } })).body.data.alreadyPaused, true);

  // 暂停中 reset：恢复链路 + 丢弃队列
  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'pause-link' } });
  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } });
  const reset = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'reset' } }));
  assert.equal(reset.discardedQueued, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 0);
  link = unwrap(await api(ctx, 'GET', '/api/state')).metrics.link;
  assert.equal(link.paused, false);
});

test('自动演练节奏：约 4s 先 warning，autoClear 到点自动 cleared，随后第二条 warning；autoSimulate=false 不注入', async (t) => {
  // ---- 开启自动演练（缩短 autoClear 以加快验证；injectRate=0 排除随机 tick 干扰）----
  const auto = await startTestRuntime({
    overrides: { alarm: { autoSimulate: true, autoClearMinSeconds: 0.45, autoClearMaxSeconds: 0.65, injectRatePerDevice: 0 } },
  });
  t.after(() => auto.close());
  const t0 = Date.now();

  // 4s 左右出现第 1 条 warning（不是 critical，也不是满屏）
  const firstState = await waitFor(async () => {
    const s = unwrap(await api(auto, 'GET', '/api/state'));
    return s.alarms.length > 0 ? s : null;
  }, 5400, 80);
  const firstSeenAt = Date.now() - t0;
  assert.ok(firstSeenAt >= 3500, `第一条告警出现太早: ${firstSeenAt}ms`);
  assert.equal(firstState.alarms.length, 1);
  const firstAlarm = firstState.alarms[0];
  assert.equal(firstAlarm.severity, 'warning');
  assert.equal(firstAlarm.source, 'simulator');
  assert.equal(firstAlarm.status, 'active');
  assert.equal(firstState.metrics.alarms.critical, 0);
  assert.ok(['conveyor-jam', 'wrapper-film'].includes(firstAlarm.deviceId === 'CP32' ? 'conveyor-jam' : firstAlarm.deviceId === 'F3-WRAP1' ? 'wrapper-film' : ''));
  // 首屏之后紧接着的窗口里最多 2 条 warning，不出现 critical（第三条在 ~10s）
  await sleep(400);
  const early = unwrap(await api(auto, 'GET', '/api/state'));
  assert.ok(early.alarms.length <= 2);
  assert.equal(early.metrics.alarms.critical, 0);

  // autoClear 到点：第一条自动恢复，并保留历史
  const cleared = await waitFor(async () => {
    const s = unwrap(await api(auto, 'GET', '/api/state'));
    return s.alarms.every((a: any) => a.id !== firstAlarm.id) ? s : null;
  }, 2500, 80);
  const history = unwrap(await api(auto, 'GET', `/api/alarms/${firstAlarm.id}`));
  assert.equal(history.status, 'cleared');
  assert.ok(history.clearedAt);
  assert.equal(unwrap(await api(auto, 'GET', '/api/alarms?status=all')).length >= 1, true);
  assert.ok(cleared.metrics.alarms.clearedToday >= 1);

  // 第二条 warning 在 ~6.5s 注入（与第一条不同实例）
  const secondState = await waitFor(async () => {
    const s = unwrap(await api(auto, 'GET', '/api/state'));
    const candidate = s.alarms.find((a: any) => a.id !== firstAlarm.id);
    return candidate ? s : null;
  }, 3200, 80);
  const secondAlarm = secondState.alarms.find((a: any) => a.id !== firstAlarm.id);
  assert.equal(secondAlarm.severity, 'warning');
  assert.notEqual(secondAlarm.id, firstAlarm.id);
  assert.notEqual(secondAlarm.deviceId, firstAlarm.deviceId);
  const elapsedSecond = Date.now() - t0;
  assert.ok(elapsedSecond >= 5800 && elapsedSecond <= 8500, `第二条告警时间异常: ${elapsedSecond}ms`);

  // reset 后渐进序列重新开始（autoSimulate=true → 约 4s 后应再次出现 warning）
  const resetAt = Date.now();
  const reset = unwrap(await api(auto, 'POST', '/api/demo/scenario', { body: { action: 'reset' } }));
  assert.equal(reset.cleared >= 1, true);
  assert.equal(unwrap(await api(auto, 'GET', '/api/alarms?status=active')).length, 0);
  const afterReset = await waitFor(async () => {
    const s = unwrap(await api(auto, 'GET', '/api/state'));
    return s.alarms.length > 0 ? s : null;
  }, 5600, 100);
  const resetElapsed = Date.now() - resetAt;
  assert.ok(resetElapsed >= 3400 && resetElapsed <= 5400, `reset 后首条告警时间异常: ${resetElapsed}ms`);
  assert.ok(afterReset.alarms.some((a: any) => a.severity === 'warning'));

  // ---- autoSimulate=false：4.3s 内不得自动注入 ----
  const manual = await startTestRuntime();
  t.after(() => manual.close());
  const before = unwrap(await api(manual, 'GET', '/api/state'));
  assert.equal(before.alarms.length, 0);
  await sleep(4300);
  const after = unwrap(await api(manual, 'GET', '/api/state'));
  assert.equal(after.alarms.length, 0, 'autoSimulate=false 时不应自动注入告警');
  assert.equal(after.metrics.alarms.raisedToday, 0);
  // 手动 trigger 仍然有效
  const manualTrigger = unwrap(await api(manual, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));
  assert.equal(manualTrigger.record.code, 'WRAP-201');
  assert.equal(manualTrigger.record.severity, 'warning');
  assert.equal(manualTrigger.record.deviceName, '3F 离线缠膜机');
});

test('ADMIN_TOKEN：/api/admin/reload 与 /api/demo/* 需管理令牌；ingest 仍用 edgeToken', async (t) => {
  const adminToken = 'admin-secret-for-test-123';
  const ctx = await startTestRuntime({ env: { ADMIN_TOKEN: adminToken } });
  t.after(() => ctx.close());

  const noToken = await api(ctx, 'POST', '/api/admin/reload');
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.code, 401);
  const wrong = await api(ctx, 'POST', '/api/admin/reload', { adminToken: 'nope' });
  assert.equal(wrong.status, 401);
  const demoNoToken = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger' } });
  assert.equal(demoNoToken.status, 401);

  const reload = await api(ctx, 'POST', '/api/admin/reload', { adminToken });
  assert.equal(reload.status, 200);
  const rdata = reload.body.data;
  assert.equal(rdata.configVersionBefore, rdata.configVersion);
  assert.equal(rdata.devices, 71);
  assert.equal(rdata.scenarios, 3);
  assert.deepEqual(rdata.restartRequired, []);
  assert.deepEqual(rdata.applied, []);

  // Bearer 形式也可用于管理接口
  const reloadBearer = await fetch(`${ctx.baseUrl}/api/admin/reload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(reloadBearer.status, 200);

  const demo = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' }, adminToken });
  assert.equal(demo.status, 200);
  assert.equal(demo.body.data.record.deviceId, 'F3-WRAP1');
  assert.equal(demo.body.data.record.label, '膜卷断膜');

  // 管理令牌不能替代 edgeToken 写事件
  const ingestWithAdminOnly = await api(ctx, 'POST', '/api/ingest/events', {
    adminToken,
    body: { eventId: 'admin-not-edge', deviceId: 'F3-WRAP1', code: 'WRAP-201', state: 'raised' },
  });
  assert.equal(ingestWithAdminOnly.status, 401);
  const ingestWithEdge = await api(ctx, 'POST', '/api/ingest/events', {
    token: TEST_EDGE_TOKEN,
    body: { eventId: 'admin-edge-ok', deviceId: 'F1-WRAP1', code: 'WRAP-301', state: 'raised', sourceTs: Date.now() - 1000 },
  });
  assert.equal(ingestWithEdge.status, 200);
  assert.equal(ingestWithEdge.body.data.accepted, 1);

  // 演练接口仍可被未携带管理令牌的 WS/查询接口访问（只读公开）
  assert.equal((await api(ctx, 'GET', '/api/health')).status, 200);
  const probe = await connectWs(ctx.wsUrl);
  const snapshot = await probe.waitFor((m) => m.type === 'snapshot');
  assert.ok(snapshot.alarms.length >= 2);
  await probe.close();
});
