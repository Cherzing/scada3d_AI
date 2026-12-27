/**
 * 实时推送集成测试（真实临时端口 + ws 客户端 / fetch SSE）：
 *  - 首连 hello+snapshot；alarm/ack/clear 广播与 metrics 即时推送；resync；ping/pong；seq 严格递增
 *  - lastSeq 续传（?lastSeq= 与 in-band hello）：只重放不 snapshot；lastSeq=0/越界 → snapshot
 *  - 环形缓冲超界 → 回退 snapshot
 *  - SSE 兜底（hello/snapshot/alarm；Last-Event-ID 续传）
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { api, connectWs, startTestRuntime, unwrap, sleep, TEST_EDGE_TOKEN } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

function seqsStrictlyIncreasing(seqed: Array<{ type: string; seq: number }>): void {
  for (let i = 1; i < seqed.length; i += 1) {
    assert.ok(
      seqed[i]!.seq > seqed[i - 1]!.seq,
      `seq 非严格递增: ${seqed[i - 1]!.type}#${seqed[i - 1]!.seq} → ${seqed[i]!.type}#${seqed[i]!.seq}`,
    );
  }
}

test('WS 首连：hello+snapshot → alarm / ack / clear / metrics / ping / resync，seq 严格递增', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());
  const probe = await connectWs(ctx.wsUrl);
  t.after(() => probe.close());

  const hello = await probe.waitFor((m) => m.type === 'hello');
  const snapshot = await probe.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello.protocolVersion, 1);
  assert.equal(hello.mode, 'simulator');
  assert.equal(typeof hello.epoch, 'string');
  assert.equal(typeof hello.serverTime, 'string');
  assert.equal(hello.seq, snapshot.seq - 1); // 首连：hello 基线 → snapshot 消耗下一个 seq
  assert.deepEqual(snapshot.alarms, []);
  assert.deepEqual(snapshot.activeIds, []);
  assert.equal(snapshot.telemetry.cranes.length, 0);
  assert.equal(snapshot.telemetry.agvs.length, 0);
  assert.equal(snapshot.telemetry.synthetic, true);
  assert.equal(snapshot.metrics.link.mode, 'simulator');
  assert.equal(snapshot.metrics.link.wsClients, 1);
  assert.equal(snapshot.metrics.link.paused, false);
  assert.equal(snapshot.metrics.alarms.active, 0);
  assert.match(snapshot.configVersion, /^[0-9a-f]{16}$/);
  assert.equal(typeof snapshot.serverTime, 'string');

  // 高频遥测与指标：telemetry 的 delta 为全量紧凑快照；metrics 携带 alarms/site/link
  const telemetry = await probe.waitFor((m) => m.type === 'telemetry', 0, 3000);
  assert.equal(telemetry.delta.cranes.length, 0);
  assert.equal(telemetry.delta.agvs.length, 0);
  assert.equal(telemetry.delta.arms.length, 0);
  assert.equal(telemetry.delta.conveyors.length, 3);
  assert.equal(telemetry.delta.synthetic, true);
  assert.equal(typeof telemetry.seq, 'number');
  assert.equal(typeof telemetry.ts, 'string');
  const metrics = await probe.waitFor((m) => m.type === 'metrics', 0, 3000);
  assert.equal(metrics.metrics === undefined, true);
  assert.equal(typeof metrics.alarms.active, 'number');
  assert.equal(metrics.site.positionsTotal, 42336);
  assert.equal(metrics.link.mode, 'simulator');
  assert.equal(metrics.link.wsClients, 1);

  // 触发告警：广播 raised（带完整 record）
  const from = probe.messages.length;
  const trigger = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  const raised = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'raised', from);
  assert.equal(raised.record.id, trigger.record.id);
  assert.equal(raised.record.deviceId, 'UL03');
  assert.equal(raised.record.label, '短叉出叉超时');
  assert.equal(raised.record.status, 'active');
  assert.equal(typeof raised.seq, 'number');
  assert.ok(raised.seq > snapshot.seq);
  assert.equal(typeof raised.ts, 'string');

  // ack → acknowledged 广播
  const fromAck = probe.messages.length;
  await api(ctx, 'POST', `/api/alarms/${trigger.record.id}/ack`, { body: { operator: '李工', note: '现场确认' } });
  const ackedMsg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'acknowledged', fromAck);
  assert.equal(ackedMsg.record.id, trigger.record.id);
  assert.equal(ackedMsg.record.status, 'acknowledged');
  assert.equal(ackedMsg.record.ackedBy, '李工');
  assert.ok(ackedMsg.seq > raised.seq);

  // clear → cleared 广播 + 紧接着的即时 metrics 广播
  const fromClear = probe.messages.length;
  await api(ctx, 'POST', `/api/alarms/${trigger.record.id}/clear`, { body: { operator: '张工' } });
  const clearedMsg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'cleared' && m.record.id === trigger.record.id, fromClear);
  assert.equal(clearedMsg.record.status, 'cleared');
  assert.ok(clearedMsg.seq > ackedMsg.seq);
  const metricsAfterClear = await probe.waitFor(
    (m) => m.type === 'metrics' && m.seq > clearedMsg.seq && m.alarms.active === 0 && m.alarms.clearedToday >= 1,
    fromClear,
    3000,
  );
  assert.ok(metricsAfterClear.seq > clearedMsg.seq);
  assert.equal(metricsAfterClear.site.positionsTotal, 42336);
  assert.equal(metricsAfterClear.link.wsClients, 1);

  // 客户端 ping → pong（echo，不占 seq）
  const beforePingCount = probe.messages.length;
  probe.ws.send(JSON.stringify({ type: 'ping', ts: 1734567890123 }));
  const pong = await probe.waitFor((m) => m.type === 'pong', beforePingCount, 2000);
  assert.equal(pong.echo, 1734567890123);
  assert.equal(typeof pong.ts, 'string');
  assert.equal('seq' in pong, false);
  assert.equal(probe.messages.length > beforePingCount, true);

  // resync → 新的 snapshot（新 seq），不发 hello
  const beforeResync = probe.messages.length;
  probe.ws.send(JSON.stringify({ type: 'resync' }));
  const resyncSnapshot = await probe.waitFor((m) => m.type === 'snapshot', beforeResync, 2000);
  assert.ok(resyncSnapshot.seq > metricsAfterClear.seq);
  assert.equal(resyncSnapshot.alarms.length, 0);
  assert.equal(resyncSnapshot.metrics.link.wsClients, 1);
  const afterResync = probe.messages.slice(beforeResync);
  assert.equal(afterResync.some((m) => m.type === 'hello'), false, 'resync 不应发送 hello');

  // 等少量后续消息，验证整条连接的 seq 严格递增（hello → snapshot → telemetry/metrics/alarm → pong 无 seq → snapshot ...）
  await sleep(260);
  const seqed = probe.seqed();
  assert.ok(seqed.length >= 6);
  seqsStrictlyIncreasing(seqed);
  const types = new Set(probe.messages.map((m) => m.type));
  for (const expected of ['hello', 'snapshot', 'telemetry', 'metrics', 'alarm', 'pong']) {
    assert.ok(types.has(expected), `缺少消息类型 ${expected}`);
  }
});

test('lastSeq 续传：?lastSeq= 与 in-band hello 只重放不 snapshot；lastSeq=0/越界回退 snapshot', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  // --- 1) 首次连接并接收若干事实消息 ---
  const probe1 = await connectWs(ctx.wsUrl);
  const snap1 = await probe1.waitFor((m) => m.type === 'snapshot');
  const triggerA = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  await probe1.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerA.record.id);
  const triggerB = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));
  await probe1.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerB.record.id);
  // ack 算一条事实消息（也分配 seq）
  await api(ctx, 'POST', `/api/alarms/${triggerA.record.id}/ack`, { body: { operator: '李工' } });
  await probe1.waitFor((m) => m.type === 'alarm' && m.op === 'acknowledged' && m.record.id === triggerA.record.id);
  // 等待一帧 metrics，保证 probe1 的最后一个 seq 覆盖当前状态
  const lastBeforeClose = await probe1.waitFor((m) => m.type === 'metrics', 0, 3000);
  // 记录“客户端已收到的最大 seq”
  const lastSeq1 = Math.max(...probe1.seqed().map((m) => m.seq));
  await probe1.close();
  assert.ok(lastSeq1 >= lastBeforeClose.seq);

  // --- 2) 断线期间发生 2 条事实事件 ---
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'wrapper-film' } }));
  const triggerC = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL05', code: '1037' } }));

  // --- 3) 带 ?lastSeq= 重连：hello(seq=lastSeq1) + 仅重放缺失事实，不发 snapshot ---
  const probe2 = await connectWs(`${ctx.wsUrl}?lastSeq=${lastSeq1}`);
  const hello2 = await probe2.waitFor((m) => m.type === 'hello');
  assert.equal(hello2.seq, lastSeq1);
  const replayCleared = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'cleared' && m.record.deviceId === 'F3-WRAP1');
  const replayRaised = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerC.record.id);
  assert.ok(replayCleared.seq > lastSeq1);
  assert.ok(replayRaised.seq > replayCleared.seq);
  // 在收到两条重放后，消息序列里不应出现 snapshot（重放阶段）
  const earlyTypes = probe2.messages.slice(0, 4).map((m) => m.type);
  assert.deepEqual(earlyTypes, ['hello', 'alarm', 'alarm'].slice(0, earlyTypes.length));
  assert.equal(probe2.messages.slice(0, 4).some((m) => m.type === 'snapshot'), false);

  // 重放之后的新事件按 seq 继续
  const triggerD = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }));
  const live = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerD.record.id);
  assert.ok(live.seq > replayRaised.seq);
  assert.equal(probe2.messages.some((m) => m.type === 'snapshot'), false, '可续传连接不应收到 snapshot');
  // 统计：replayedEvents 已累加；wsClients 为 1
  const state = unwrap(await api(ctx, 'GET', '/api/state'));
  assert.ok(state.metrics.link.replayedEvents >= 2);

  // --- 4) in-band hello.lastSeq：无 ?lastSeq 时，在 80ms 宽限内发送 hello 可续传 ---
  const lastSeq2 = Math.max(...probe2.seqed().map((m) => m.seq));
  await probe2.close();
  const triggerE = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL01', code: '37' } }));
  const probe3 = await connectWs(ctx.wsUrl, { hello: { lastSeq: lastSeq2, client: 'ws-test' } });
  const hello3 = await probe3.waitFor((m) => m.type === 'hello');
  assert.equal(hello3.seq, lastSeq2);
  const replay3 = await probe3.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerE.record.id);
  assert.ok(replay3.seq > lastSeq2);
  assert.equal(probe3.messages.slice(0, 3).some((m) => m.type === 'snapshot'), false);
  await probe3.close();

  // --- 5) lastSeq=0 → snapshot ---
  const probe4 = await connectWs(`${ctx.wsUrl}?lastSeq=0`);
  const hello4 = await probe4.waitFor((m) => m.type === 'hello');
  const snap4 = await probe4.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello4.seq, snap4.seq - 1);
  assert.ok(snap4.alarms.length >= 3, 'snapshot 应包含当前全部活跃告警');
  await probe4.close();

  // --- 6) lastSeq 超过当前 seq（例如服务端数据被重置/换库）→ snapshot ---
  const health = unwrap(await api(ctx, 'GET', '/api/health'));
  const probe5 = await connectWs(`${ctx.wsUrl}?lastSeq=${health.seq + 99_999}`);
  const hello5 = await probe5.waitFor((m) => m.type === 'hello');
  const snap5 = await probe5.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello5.seq, snap5.seq - 1);
  assert.ok(snap5.seq > health.seq - 1);
  await probe5.close();

  // --- 7) lastSeq === 当前 seq：可续传、无重放（不 snapshot），之后新事件正常到达 ---
  const currentSeq = unwrap(await api(ctx, 'GET', '/api/health')).seq;
  const probe6 = await connectWs(`${ctx.wsUrl}?lastSeq=${currentSeq}`);
  const hello6 = await probe6.waitFor((m) => m.type === 'hello');
  assert.equal(hello6.seq, currentSeq);
  await sleep(180);
  assert.equal(probe6.messages.some((m) => m.type === 'snapshot'), false, 'lastSeq=当前 seq 时不应 snapshot');
  assert.equal(probe6.messages.some((m) => m.type === 'alarm'), false, '没有缺失事实时不应重放');
  const triggerF = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));
  const live6 = await probe6.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerF.record.id);
  assert.ok(live6.seq > currentSeq);
  await probe6.close();
});

test('环形缓冲超界：断线期间事实消息超过 replayBufferSize → 回退 snapshot（seq 基线重置到新 snapshot）', async (t) => {
  const ctx = await startTestRuntime({ overrides: { push: { replayBufferSize: 3, telemetryHz: 1, metricsHz: 1 } } });
  t.after(() => ctx.close());

  const probe1 = await connectWs(ctx.wsUrl);
  const snap1 = await probe1.waitFor((m) => m.type === 'snapshot');
  const lastSeqBefore = Math.max(...probe1.seqed().map((m) => m.seq));
  await probe1.close();

  // 断线期间产生 5 条事实消息（超出容量 3）
  const t1 = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL05', code: '1037' } }));
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }));
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'crane-fork' } }));
  const buffer = unwrap(await api(ctx, 'GET', '/api/state')).metrics.link;
  assert.equal(buffer.bufferCapacity, 3);
  assert.equal(buffer.bufferDepth, 3);

  const probe2 = await connectWs(`${ctx.wsUrl}?lastSeq=${lastSeqBefore}`);
  const hello2 = await probe2.waitFor((m) => m.type === 'hello');
  const snap2 = await probe2.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello2.seq, snap2.seq - 1);
  assert.ok(snap2.seq > lastSeqBefore);
  // 回退 snapshot：包含当前 3 条活跃告警（crane-fork 已 clear），activeIds 与 alarms 对齐
  assert.equal(snap2.alarms.length, 3);
  assert.equal(snap2.activeIds.length, 3);
  assert.deepEqual(new Set(snap2.alarms.map((a: any) => a.deviceId)), new Set(['F3-WRAP1', 'UL05', 'CP32']));
  assert.equal(snap2.alarms.some((a: any) => a.id === t1.record.id), false);
  assert.equal(probe2.messages.slice(0, 2).some((m) => m.type === 'alarm'), false);

  // 回退 snapshot 后，新事件 seq 继续在当前基线上递增
  const triggerAfter = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL01', code: '37' } }));
  const live = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === triggerAfter.record.id);
  assert.ok(live.seq > snap2.seq);
  await probe2.close();
});

test('WS 心跳：heartbeatMs 很短时正常客户端自动 pong 仍保持连接并持续收消息', async (t) => {
  const ctx = await startTestRuntime({ overrides: { push: { heartbeatMs: 40, telemetryHz: 20, metricsHz: 10 } } });
  t.after(() => ctx.close());
  const probe = await connectWs(ctx.wsUrl);
  t.after(() => probe.close());
  const snap = await probe.waitFor((m) => m.type === 'snapshot');
  assert.ok(snap.seq > 0);
  await sleep(320);
  // 客户端（ws 库）自动回复 pong；服务端不会 terminate 连接，仍持续收到遥测
  assert.equal(probe.ws.readyState, 1);
  const latestTelemetry = await probe.waitFor((m) => m.type === 'telemetry', 0, 1000);
  assert.ok(latestTelemetry.seq > snap.seq);
  const after = probe.seqed();
  seqsStrictlyIncreasing(after);
});

/* ---------------------------------- SSE ---------------------------------- */

interface SseProbe {
  status: number;
  contentType: string;
  events: any[];
  waitFor(predicate: (message: any) => boolean, from?: number, timeoutMs?: number): Promise<any>;
  close(): Promise<void>;
}

async function openSse(url: string, headers: Record<string, string> = {}): Promise<SseProbe> {
  const controller = new AbortController();
  const response = await fetch(url, {
    headers: { accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffer = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          let dataLine = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (dataLine !== '') {
            try {
              events.push(JSON.parse(dataLine));
            } catch {
              /* ignore */
            }
          }
          index = buffer.indexOf('\n\n');
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const waitFor = async (predicate: (message: any) => boolean, from = 0, timeoutMs = 4000): Promise<any> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = from; i < events.length; i += 1) if (predicate(events[i])) return events[i];
      if (Date.now() > deadline) {
        throw new Error(`SSE waitFor 超时；已收到: ${events.map((e) => `${e.type}${e.seq !== undefined ? `#${e.seq}` : ''}`).join(', ')}`);
      }
      await sleep(8);
    }
  };
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    events,
    waitFor,
    close: async () => {
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      await pump;
    },
  };
}

test('SSE 兜底：/api/stream 发 hello+snapshot，随后推 alarm/metrics；Last-Event-ID 可续传', async (t) => {
  const ctx = await startTestRuntime({ overrides: { push: { telemetryHz: 2, metricsHz: 2, replayBufferSize: 60 } } });
  t.after(() => ctx.close());

  const sse = await openSse(`${ctx.baseUrl}/api/stream`);
  t.after(() => sse.close());
  assert.equal(sse.status, 200);
  assert.match(sse.contentType, /text\/event-stream/);
  const hello = await sse.waitFor((m) => m.type === 'hello');
  const snapshot = await sse.waitFor((m) => m.type === 'snapshot');
  assert.equal(hello.seq, snapshot.seq - 1);
  assert.equal(snapshot.telemetry.cranes.length, 0);
  assert.equal(snapshot.metrics.link.wsClients, 0); // SSE 不计入 WS 客户端数
  assert.equal(snapshot.alarms.length, 0);

  // 触发 → alarm 事件；SSE 不推 telemetry
  const trigger = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  const raised = await sse.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === trigger.record.id);
  assert.equal(raised.record.deviceId, 'UL03');
  assert.equal(sse.events.some((e) => e.type === 'telemetry'), false);
  // 指标也通过 SSE 推送（用于兜底界面；如果只关心告警可忽略）
  await sse.waitFor((m) => m.type === 'metrics', 0, 3000);

  // 记下最后收到的事件 seq 作为 Last-Event-ID
  await sleep(620);
  const lastSeenSeq = Math.max(...sse.events.map((e) => (typeof e.seq === 'number' ? e.seq : 0)));
  await sse.close();

  // 断线期间再触发一条
  const trigger2 = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }));

  // 带 Last-Event-ID 重连：只重放缺失事实，不 snapshot
  const sse2 = await openSse(`${ctx.baseUrl}/api/stream`, { 'last-event-id': String(lastSeenSeq) });
  t.after(() => sse2.close());
  const hello2 = await sse2.waitFor((m) => m.type === 'hello');
  assert.equal(hello2.seq, lastSeenSeq);
  const replay = await sse2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === trigger2.record.id);
  assert.ok(replay.seq > lastSeenSeq);
  assert.equal(sse2.events.some((e) => e.type === 'snapshot'), false);

  // ?lastSeq=0 → snapshot
  const sse3 = await openSse(`${ctx.baseUrl}/api/stream?lastSeq=0`);
  t.after(() => sse3.close());
  const snap3 = await sse3.waitFor((m) => m.type === 'snapshot');
  assert.equal(snap3.alarms.length, 2);
  await sse3.close();
});
