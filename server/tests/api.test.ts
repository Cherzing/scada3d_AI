/**
 * HTTP API 集成测试：真实临时端口 + 临时 SQLite。
 * 覆盖：健康/首屏、CORS、ingest 鉴权与幂等、告警查询/确认/复位/审计、错误信封、遥测覆盖（真实模式）、allowAck=false。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import YAML from 'yaml';
import path from 'node:path';
import test from 'node:test';
import { findProjectRoot } from '../config.js';
import { TEST_EDGE_TOKEN, api, startTestRuntime, unwrap } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

const edgeHeaders = { token: TEST_EDGE_TOKEN };

test('health / bootstrap / site / state：信封、字段、遥测规模与 CORS', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  // CORS 预检：允许本地 5173
  const preflight = await api(ctx, 'OPTIONS', '/api/health', { origin: 'http://localhost:5173' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /x-edge-token/i);
  // 开发/演示模式（site.demo=true）下任意来源也被允许
  const anyOrigin = await api(ctx, 'GET', '/api/health', { origin: 'http://example.test' });
  assert.equal(anyOrigin.headers.get('access-control-allow-origin'), 'http://example.test');
  assert.equal(anyOrigin.headers.get('x-content-type-options'), 'nosniff');

  const health = unwrap(await api(ctx, 'GET', '/api/health'));
  assert.equal(health.status, 'ok');
  assert.equal(health.mode, 'simulator');
  assert.equal(typeof health.uptimeSeconds, 'number');
  assert.equal(health.wsClients, 0);
  assert.equal(typeof health.seq, 'number');
  assert.match(health.configVersion, /^[0-9a-f]{16}$/);
  assert.equal(health.paused, false);
  assert.equal(health.linkConnected, true);

  const boot = unwrap(await api(ctx, 'GET', '/api/bootstrap'));
  assert.equal(boot.site.site.id, 'hengan-cq-phase3');
  assert.equal(boot.site.site.name, '恒安纸业 · 重庆三期');
  assert.equal(boot.site.floors.length, 3);
  assert.equal(boot.site.zones.length, 5);
  assert.equal(boot.site.cameras.length, 6);
  assert.equal(boot.site.scenarios.length, 5);
  assert.equal(boot.site.scenarios[0].id, 'crane-fork');
  assert.equal(boot.site.scenarios[0].code, '20');

  assert.equal(boot.devices.length, 70);
  const ul03 = boot.devices.find((d: any) => d.id === 'UL03');
  assert.equal(ul03.name, '3 号堆垛机');
  assert.equal(ul03.type, 'stacker');
  assert.equal(ul03.floor, '1F');
  assert.equal(ul03.zone, 'A 区 · 03 巷道');
  assert.equal(ul03.profileName, 'stacker');
  assert.ok(Array.isArray(ul03.alarmProfile));
  assert.ok(ul03.alarmProfile.some((p: any) => p.code === '20' && p.severity === 'critical'));
  assert.equal(ul03.enabled, true);
  const agv = boot.devices.find((d: any) => d.id === '12112');
  assert.equal(agv.type, 'agv');
  assert.ok(agv.alarmProfile.some((p: any) => p.code === 'LINK-001'));

  assert.deepEqual(boot.alarms, []);
  assert.deepEqual(boot.activeIds, []);
  assert.equal(boot.metrics.alarms.active, 0);
  // 站点指标与三维布局总量一致；running/active 由模拟器驱动并约束在合理区间
  const siteMetrics = boot.metrics.site;
  assert.equal(siteMetrics.positionsTotal, 42336);
  assert.equal(siteMetrics.craneTotal, 12);
  assert.equal(siteMetrics.agvTotal, 146);
  assert.equal(siteMetrics.armTotal, 7);
  assert.equal(siteMetrics.conveyorTotal, 740);
  // 演示模式：在库托盘数与三维画面同源（shared/demo-occupancy：27833 / 42336 ≈ 65.7%）
  assert.equal(siteMetrics.palletsStored, 27833, `pallets=${siteMetrics.palletsStored}`);
  assert.equal(siteMetrics.occupancyPct, Math.round((siteMetrics.palletsStored / 42336) * 1000) / 10);
  assert.ok(siteMetrics.occupancyPct >= 65 && siteMetrics.occupancyPct <= 67, `occupancy=${siteMetrics.occupancyPct}`);
  // 堆垛机演示运动已删除：模拟器不生成 cranes 遥测，运行数用 null 表示未接入（不伪造 8~11 台运行）
  assert.equal(siteMetrics.craneRunning, null);
  assert.equal(boot.telemetry.cranes.length, 0);
  // 电控部未提供机械臂/提升机点表：静态模型存在 ≠ 数据已接入。模拟器不伪造手臂或提升机遥测。
  assert.equal(siteMetrics.armWorking, null);
  assert.equal(boot.telemetry.arms.length, 0);
  assert.equal(boot.telemetry.lifts?.length ?? 0, 0);
  {
    // 等待若干遥测推送周期（默认 4 Hz）后仍为空；且设备台账中没有任何提升机登记或演练场景。
    await new Promise((r) => setTimeout(r, 650));
    const later = unwrap(await api(ctx, 'GET', '/api/state'));
    assert.equal(later.telemetry.lifts?.length ?? 0, 0, 'lifts stays empty across telemetry ticks');
    assert.ok(!later.telemetry.lifts?.some((l: any) => /^(HT1|HT2|CL-2F-)/.test(l.id)), 'static HT1/HT2 lifts never appear in telemetry');
    assert.ok(!boot.devices.some((d: any) => d.type === 'lift' || /^(HT1|HT2|CL-2F-)|^D-LF0[12]$/.test(d.id)), 'static HT1/HT2 lifts are not devices.yaml entries');
    const siteConfig = YAML.parse(readFileSync(path.join(findProjectRoot(), 'config/site.yaml'), 'utf8'));
    assert.ok(!(siteConfig.scenarios ?? []).some((s: any) => /^D-LF|^CL-2F-|^HT[12]$/.test(String(s.deviceId))), 'no demo scenario for a lift');
  }
  assert.ok(siteMetrics.agvActive >= 12 && siteMetrics.agvActive <= 24, `agvActive=${siteMetrics.agvActive}`);
  assert.ok(siteMetrics.conveyorRunning >= 580 && siteMetrics.conveyorRunning <= 660, `conveyorRunning=${siteMetrics.conveyorRunning}`);
  assert.ok(siteMetrics.inboundToday >= 1200 && siteMetrics.inboundToday <= 1330, `inbound=${siteMetrics.inboundToday}`);
  assert.ok(siteMetrics.outboundToday >= 1050 && siteMetrics.outboundToday <= 1180, `outbound=${siteMetrics.outboundToday}`);
  assert.ok(siteMetrics.throughputPerHour >= 76 && siteMetrics.throughputPerHour <= 96, `throughput=${siteMetrics.throughputPerHour}`);
  assert.equal(boot.metrics.link.mode, 'simulator');
  assert.equal(boot.metrics.link.paused, false);
  assert.equal(boot.metrics.link.lastSeq, boot.seq);
  assert.equal(typeof boot.serverTime, 'string');
  assert.equal(boot.epoch, health.epoch);
  assert.equal(boot.mode, 'simulator');

  // 遥测：0 cranes（演示运动已删除）/ 16 AGV（devices.yaml 登记的车位）/ 0 arms / 3 楼层 conveyor，synthetic=true
  assert.equal(boot.telemetry.cranes.length, 0);
  assert.equal(boot.telemetry.agvs.length, 16);
  assert.equal(boot.telemetry.arms.length, 0);
  assert.equal(boot.telemetry.conveyors.length, 3);
  assert.equal(boot.telemetry.synthetic, true);
  // 车位包络来自 data-source/agv_spots.json（DWG 重解析 102 个唯一车位）：
  //   1F 西翼 x −4.93..15.14 / z 35.76..120.59；2F x −5.03..14.02（西翼）+ 107.77..110.58（南侧）/ z 12.89..120.59；
  //   3F x 106.37..201.25（南侧 3F-S + 入库线 3F-E1 + 东端 3F-E2）/ z 12.89..117.54。
  const agvRanges: Record<string, { x: [number, number]; z: [number, number] }> = {
    '1F': { x: [-6, 17], z: [34, 123] },
    '2F': { x: [-6, 112], z: [11, 123] },
    '3F': { x: [105, 203], z: [11, 121] },
  };
  const floorById = new Map(boot.devices.map((d: any) => [d.id, d.floor]));
  for (const agvTele of boot.telemetry.agvs) {
    const range = agvRanges[String(floorById.get(agvTele.id))];
    assert.ok(range, `unknown agv ${agvTele.id}`);
    assert.ok(agvTele.x >= range.x[0] - 0.01 && agvTele.x <= range.x[1] + 0.01, `${agvTele.id} x=${agvTele.x}`);
    assert.ok(agvTele.z >= range.z[0] - 0.01 && agvTele.z <= range.z[1] + 0.01, `${agvTele.id} z=${agvTele.z}`);
    // y 必须是楼面标高 0/6/12（不含模型贴地偏移）
    const elevation = { '1F': 0, '2F': 6, '3F': 12 }[String(floorById.get(agvTele.id)) as '1F' | '2F' | '3F'];
    assert.equal(agvTele.y, elevation, `${agvTele.id} y=${agvTele.y}`);
    // 2026-12-26: 删除 AGV 演示电量/状态/小幅摆动 → 无遥测时 battery=-1（未知）、state 仅 idle/alarm
    assert.equal(agvTele.battery, -1);
    assert.ok(['idle', 'alarm'].includes(agvTele.state));
    assert.equal(agvTele.speed, 0);
  }
  for (const arm of boot.telemetry.arms) {
    assert.ok(arm.phase >= 0 && arm.phase < 1, `arm phase ${arm.phase}`);
    // “今日循环”：从 0 起递增的合理值，而非 Unix 纪元累计的 2.5 亿级数字
    assert.ok(arm.cycles >= 0 && arm.cycles < 100_000, `arm cycles=${arm.cycles}`);
  }
  // 遥测是“确定性时间函数”：同一时刻字段稳定，无 NaN
  assert.ok(!JSON.stringify(boot.telemetry).includes('null'));
  assert.equal(boot.telemetry.cranes.length, 0);

  const site = unwrap(await api(ctx, 'GET', '/api/site'));
  assert.equal(site.site.name, '恒安纸业 · 重庆三期');
  assert.equal(site.floors.length, 3);
  assert.equal(site.scenarios.length, 5);
  assert.equal(site.configVersion, boot.configVersion);

  const state = unwrap(await api(ctx, 'GET', '/api/state'));
  assert.ok(state.seq >= boot.seq); // 两次请求之间 metrics/telemetry 定时推送会推进 seq
  assert.equal(state.configVersion, boot.configVersion);
  assert.deepEqual(state.alarms, []);
  assert.equal(state.telemetry.cranes.length, 0);
  assert.equal(state.metrics.link.mode, 'simulator');
  assert.equal(typeof state.metrics.site.occupancyPct, 'number');
  assert.equal(state.epoch, boot.epoch);

  // GET /api/metrics：与 bootstrap/WS metrics 同源
  const metrics = unwrap(await api(ctx, 'GET', '/api/metrics'));
  assert.equal(metrics.site.positionsTotal, 42336);
  assert.equal(metrics.site.agvTotal, 146);
  assert.equal(metrics.site.conveyorTotal, 740);
  assert.equal(typeof metrics.alarms.active, 'number');
  assert.equal(metrics.link.mode, 'simulator');
  assert.ok(metrics.seq >= boot.seq);
});

test('遥测与指标联动：告警设备 state=alarm（AGV/输送机），堆垛机不生成演示遥测，站点 KPI 范围正确', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }); // UL03
  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'agv-estop' } }); // 12112
  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'wrapper-film' } }); // F3-WRAP1
  await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }); // CP32 (2F)
  const state = unwrap(await api(ctx, 'GET', '/api/state'));
  // 堆垛机演示运动已删除：告警仍进入事实库，但遥测里不再伪造 UL03 的位置/state
  assert.equal(state.telemetry.cranes.length, 0);
  const ul03Alarms = unwrap(await api(ctx, 'GET', '/api/alarms?deviceId=UL03'));
  assert.equal(ul03Alarms.length, 1);
  assert.equal(ul03Alarms[0].code, '20');
  const agv = state.telemetry.agvs.find((a: any) => a.id === '12112');
  assert.equal(agv.state, 'alarm');
  assert.equal(agv.speed, 0);
  assert.equal(agv.y, 12);
  // 2F 有输送机告警 → 2F 输送遥测停转，其余楼层仍运行
  const conv2F = state.telemetry.conveyors.find((c: any) => c.floor === '2F');
  assert.equal(conv2F.running, false);
  assert.equal(conv2F.speed, 0);
  assert.equal(state.telemetry.conveyors.find((c: any) => c.floor === '1F').running, true);
  assert.equal(state.telemetry.conveyors.find((c: any) => c.floor === '3F').running, true);
  // 告警不破坏站点指标区间
  const site = state.metrics.site;
  assert.equal(site.craneRunning, null);
  assert.equal(site.armWorking, null);
  assert.ok(site.agvActive >= 12 && site.agvActive <= 24);
  assert.ok(site.conveyorRunning >= 580 && site.conveyorRunning <= 660);
  // 所有 AGV 的 y 只能是 0/6/12；x/z 始终在安全走廊内
  for (const a of state.telemetry.agvs) assert.ok([0, 6, 12].includes(a.y), `agv ${a.id} y=${a.y}`);
  // 今日循环数再次核对范围（不超过当天秒数 / 最短周期）
  // 没有真实机械臂遥测时不该有可被渲染的假循环数据。
  assert.equal(state.telemetry.arms.length, 0);
});

test('错误信封：404 / 非法 JSON / 400 查询参数；未知 /api 返回 JSON 而非 HTML', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  const notFound = await api(ctx, 'GET', '/api/alarms/no-such-id');
  assert.equal(notFound.status, 404);
  assert.deepEqual(Object.keys(notFound.body).sort(), ['code', 'data', 'msg']);
  assert.equal(notFound.body.code, 404);
  assert.equal(notFound.body.data, null);
  assert.match(notFound.body.msg, /告警不存在/);

  const unknownApi = await api(ctx, 'GET', '/api/does-not-exist');
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.body.code, 404);
  assert.equal(unknownApi.body.data, null);

  const unknownOther = await api(ctx, 'GET', '/no-such-page-without-html-accept', { headers: { accept: 'application/json' } });
  assert.equal(unknownOther.status, 404);
  assert.equal(unknownOther.body.code, 404);

  const badJson = await api(ctx, 'POST', '/api/alarms/whatever/ack', { rawBody: '{"operator": ' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 400);
  assert.equal(badJson.body.data, null);
  assert.match(badJson.body.msg, /JSON/);

  const badStatus = await api(ctx, 'GET', '/api/alarms?status=weird');
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.code, 400);

  const badLimit = await api(ctx, 'GET', '/api/alarms?limit=0');
  assert.equal(badLimit.status, 400);

  const badSeverity = await api(ctx, 'GET', '/api/alarms?severity=fatal');
  assert.equal(badSeverity.status, 400);

  const arrayBody = await api(ctx, 'POST', '/api/alarms/x/ack', { body: [1, 2, 3] });
  assert.equal(arrayBody.status, 400);

  // 路径参数不做文件访问，未知 id 只返回 404（无路径注入面）
  const weirdId = await api(ctx, 'GET', '/api/alarms/..%2F..%2Fetc%2Fpasswd');
  assert.equal(weirdId.status, 404);
  assert.equal(weirdId.body.code, 404);
});

test('静态资源与 SPA fallback：/、/index.html、/favicon.svg、深路径（Accept: text/html）；未知资源与 /api 仍为 JSON 404', async (t) => {
  const distIndex = path.join(findProjectRoot(), 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    t.skip('前端 dist 尚未构建，跳过静态资源测试');
    return;
  }
  const indexHtml = readFileSync(distIndex, 'utf8');
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  // 根路径：无论 Accept 是 text/html 还是 */*，都应返回 index.html
  // （回归：工作目录含 .agents 时，res.sendFile 使用绝对路径会被 send 模块当作 dotfile → 404 Not Found）
  for (const accept of ['text/html', '*/*']) {
    const res = await fetch(`${ctx.baseUrl}/`, { headers: { accept } });
    assert.equal(res.status, 200, `GET / Accept=${accept}`);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await res.text(), indexHtml);
  }

  const indexRes = await fetch(`${ctx.baseUrl}/index.html`);
  assert.equal(indexRes.status, 200);
  assert.match(indexRes.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(await indexRes.text(), indexHtml);

  const favicon = await fetch(`${ctx.baseUrl}/favicon.svg`);
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type') ?? '', /svg/);

  // 深路径 SPA fallback（浏览器页面导航）
  for (const deep of ['/foo', '/alarm/UL03', '/screen?x=1']) {
    const res = await fetch(`${ctx.baseUrl}${deep}`, { headers: { accept: 'text/html,application/xhtml+xml' } });
    assert.equal(res.status, 200, `GET ${deep}`);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    const body = await res.text();
    assert.equal(body, indexHtml);
  }

  // 未知资源（非 HTML 导航）→ JSON 404，而不是 index.html
  const missingAsset = await fetch(`${ctx.baseUrl}/assets/not-exist.js`, { headers: { accept: '*/*' } });
  assert.equal(missingAsset.status, 404);
  assert.match(missingAsset.headers.get('content-type') ?? '', /application\/json/);
  const missingAssetBody = (await missingAsset.json()) as any;
  assert.equal(missingAssetBody.code, 404);
  assert.equal(missingAssetBody.data, null);

  // 未知 /api 即使带 Accept: text/html 也不能被 SPA fallback 吞掉 → JSON 404
  const apiMissing = await fetch(`${ctx.baseUrl}/api/not-a-real-endpoint`, { headers: { accept: 'text/html' } });
  assert.equal(apiMissing.status, 404);
  assert.match(apiMissing.headers.get('content-type') ?? '', /application\/json/);
  const apiMissingBody = (await apiMissing.json()) as any;
  assert.equal(apiMissingBody.code, 404);
  assert.equal(apiMissingBody.msg, '接口不存在');
  assert.equal(apiMissingBody.data, null);
});

test('ingest 鉴权：无令牌/错令牌 401；x-edge-token 与 Authorization Bearer 均可；单条/数组/{events} 都接受', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  const base = Date.now() - 5000;
  const eventA = { eventId: 'api-ingest-a', deviceId: 'UL02', code: 'SRM-124', state: 'raised', source: 's7', sourceTs: base };

  const noToken = await api(ctx, 'POST', '/api/ingest/events', { body: { events: [eventA] } });
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.code, 401);
  assert.equal(noToken.body.data, null);
  assert.match(noToken.body.msg, /令牌/);

  const wrongToken = await api(ctx, 'POST', '/api/ingest/events', { body: { events: [eventA] }, token: 'wrong-token' });
  assert.equal(wrongToken.status, 401);

  // 单条对象 + x-edge-token
  const single = await api(ctx, 'POST', '/api/ingest/events', { body: eventA, token: TEST_EDGE_TOKEN });
  assert.equal(single.status, 200);
  assert.equal(single.body.code, 200);
  const r1 = single.body.data;
  assert.equal(r1.accepted, 1);
  assert.equal(r1.duplicates, 0);
  assert.equal(r1.rejected, 0);
  assert.deepEqual(r1.errors, []);
  assert.equal(r1.applied, 1);
  assert.equal(r1.emitted, 1);
  assert.equal(r1.ignored, 0);
  assert.equal(r1.queued, 0);

  // 重复（x-edge-token）→ duplicates
  const dup = await api(ctx, 'POST', '/api/ingest/events', { body: eventA, token: TEST_EDGE_TOKEN });
  assert.equal(unwrap(dup).duplicates, 1);
  assert.equal(unwrap(dup).accepted, 0);

  // Authorization: Bearer + 裸数组
  const eventB = { eventId: 'api-ingest-b', deviceId: 'F1-WRAP1', code: 'WRAP-201', state: 'raised', sourceTs: base + 100 };
  const bearer = await fetch(`${ctx.baseUrl}/api/ingest/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_EDGE_TOKEN}` },
    body: JSON.stringify([eventB]),
  });
  assert.equal(bearer.status, 200);
  const bearerBody = (await bearer.json()) as any;
  assert.equal(bearerBody.data.accepted, 1);

  // {events:[]}：合法 + 重复 + 非法
  const mixed = [
    { ...eventA }, // 重复
    { eventId: 'api-ingest-c', deviceId: 'CP32', code: 'CONV-210', state: 'raised', sourceTs: base + 200 },
    { eventId: 'api-ingest-bad', deviceId: 'CP32', state: 'raised' }, // 缺 code
  ];
  const r3 = unwrap(await api(ctx, 'POST', '/api/ingest/events', { body: { events: mixed }, token: TEST_EDGE_TOKEN }));
  assert.equal(r3.accepted, 1);
  assert.equal(r3.duplicates, 1);
  assert.equal(r3.rejected, 1);
  assert.equal(r3.errors.length, 1);
  assert.equal(r3.errors[0].index, 2);
  assert.equal(r3.errors[0].eventId, 'api-ingest-bad');
  assert.match(r3.errors[0].reason, /code/);
  assert.equal(r3.applied, 1);

  // 鉴权失败时不得写入任何事件
  const before = unwrap(await api(ctx, 'GET', '/api/alarms?status=all&limit=500'));
  assert.equal(before.length, 3);
  assert.deepEqual(
    before.map((a: any) => a.code).sort(),
    ['CONV-210', 'SRM-124', 'WRAP-201'],
  );
});

test('告警查询、富化、ack、clear、审计与指标', async (t) => {
  const ctx = await startTestRuntime();
  t.after(() => ctx.close());

  const base = Date.now() - 4000;
  const ingest = await api(ctx, 'POST', '/api/ingest/events', {
    token: TEST_EDGE_TOKEN,
    body: {
      events: [
        { eventId: 'api-flow-1', deviceId: 'UL03', code: '20', state: 'raised', source: 's7', sourceTs: base, edgeSeq: 1 },
        { eventId: 'api-flow-2', deviceId: 'CP32', code: 'CONV-210', state: 'raised', source: 's7', sourceTs: base + 10 },
      ],
    },
  });
  assert.equal(unwrap(ingest).accepted, 2);

  // 查询：默认 active；支持 deviceId / code / limit / severity / all
  const active = unwrap(await api(ctx, 'GET', '/api/alarms'));
  assert.equal(active.length, 2);
  assert.equal(active[0].severity, 'critical'); // 严重度优先排序
  assert.equal(active[1].severity, 'warning');
  assert.ok(active.every((a: any) => a.status === 'active'));

  const critical = active[0];
  assert.equal(critical.deviceId, 'UL03');
  assert.equal(critical.label, '短叉出叉超时');
  assert.equal(critical.deviceName, '3 号堆垛机');
  assert.equal(critical.deviceType, 'stacker');
  assert.equal(critical.floor, '1F');
  assert.equal(critical.zone, 'A 区 · 03 巷道');
  assert.equal(critical.location, '一层 · A 区 · 03 巷道');
  assert.match(critical.advice, /货叉限位/);
  assert.equal(critical.source, 's7');
  assert.equal(critical.repeatCount, 0);
  assert.equal(critical.edgeSeq, undefined); // 对外 record 不暴露内部 edgeSeq 字段
  assert.deepEqual(Object.keys(critical).sort(), [
    'ackedAt',
    'ackedBy',
    'advice',
    'clearedAt',
    'code',
    'deviceId',
    'deviceName',
    'deviceType',
    'eventId',
    'floor',
    'id',
    'label',
    'location',
    'raisedAt',
    'repeatCount',
    'seq',
    'severity',
    'source',
    'sourceTs',
    'status',
    'updatedAt',
    'zone',
  ].filter((k) => critical[k] !== undefined && critical[k] !== null).sort());

  const warning = active[1];
  assert.equal(warning.deviceId, 'CP32');
  assert.equal(warning.deviceName, '2F 入库输送线');
  assert.equal(warning.floor, '2F');
  assert.equal(warning.zone, '东端 · 2F 入库输送');
  assert.equal(warning.location, '二层 · 东端 · 2F 入库输送');
  assert.equal(warning.advice.includes('堵包'), true);

  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?deviceId=UL03')).length, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?deviceId=UL03'))[0].id, critical.id);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?code=CONV-210')).length, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?limit=1')).length, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?severity=warning')).length, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=all')).length, 2);

  const byId = unwrap(await api(ctx, 'GET', `/api/alarms/${critical.id}`));
  assert.equal(byId.id, critical.id);
  assert.equal(byId.label, '短叉出叉超时');

  // 指标：2 条活跃（1 critical + 1 warning）
  let state = unwrap(await api(ctx, 'GET', '/api/state'));
  assert.equal(state.metrics.alarms.active, 2);
  assert.equal(state.metrics.alarms.critical, 1);
  assert.equal(state.metrics.alarms.warning, 1);
  assert.equal(state.metrics.alarms.acknowledged, 0);
  assert.equal(state.activeIds.length, 2);
  assert.ok(state.activeIds.includes(critical.id));
  assert.equal(state.metrics.site.alarmFreeMinutes, 0);

  // ack
  const ack = await api(ctx, 'POST', `/api/alarms/${warning.id}/ack`, {
    body: { operator: '李工', note: '已到现场确认' },
  });
  assert.equal(ack.status, 200);
  assert.equal(ack.body.code, 200);
  assert.equal(ack.body.data.status, 'acknowledged');
  assert.equal(ack.body.data.ackedBy, '李工');
  assert.ok(ack.body.data.ackedAt);
  assert.equal(ack.body.data.id, warning.id);
  // ack 后仍属于未恢复；activeIds 仍包含它
  const afterAck = unwrap(await api(ctx, 'GET', '/api/state'));
  assert.equal(afterAck.metrics.alarms.active, 2);
  assert.equal(afterAck.metrics.alarms.acknowledged, 1);
  assert.equal(afterAck.alarms.find((a: any) => a.id === warning.id).status, 'acknowledged');
  assert.ok(afterAck.activeIds.includes(warning.id));

  // 重复 ack：幂等 200，不改变 ackedAt
  const ackAgain = await api(ctx, 'POST', `/api/alarms/${warning.id}/ack`, { body: { operator: '李工', note: '再次确认' } });
  assert.equal(ackAgain.status, 200);
  assert.equal(ackAgain.body.data.ackedAt, ack.body.data.ackedAt);

  // clear（人工复位）
  const clear = await api(ctx, 'POST', `/api/alarms/${critical.id}/clear`, {
    body: { operator: '张工', note: '现场复位完成' },
  });
  assert.equal(clear.status, 200);
  assert.equal(clear.body.data.status, 'cleared');
  assert.equal(clear.body.data.id, critical.id);
  assert.ok(clear.body.data.clearedAt);
  const afterClear = unwrap(await api(ctx, 'GET', '/api/state'));
  assert.equal(afterClear.metrics.alarms.active, 1);
  assert.equal(afterClear.metrics.alarms.clearedToday, 1);
  assert.equal(afterClear.activeIds.length, 1);
  assert.equal(afterClear.alarms[0].id, warning.id);
  assert.equal(afterClear.metrics.site.alarmFreeMinutes, 0); // 还有 1 条活跃

  // 历史保留：status=all 包含已恢复；默认 active 不再包含
  const all = unwrap(await api(ctx, 'GET', '/api/alarms?status=all'));
  assert.equal(all.length, 2);
  const clearedRecord = all.find((a: any) => a.id === critical.id);
  assert.equal(clearedRecord.status, 'cleared');
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?deviceId=UL03')).length, 0);

  // 非法状态迁移
  const clearAgain = await api(ctx, 'POST', `/api/alarms/${critical.id}/clear`, { body: {} });
  assert.equal(clearAgain.status, 409);
  assert.equal(clearAgain.body.code, 409);
  assert.equal(clearAgain.body.data, null);
  const ackCleared = await api(ctx, 'POST', `/api/alarms/${critical.id}/ack`, { body: {} });
  assert.equal(ackCleared.status, 409);
  const ackMissing = await api(ctx, 'POST', '/api/alarms/nope/ack', { body: {} });
  assert.equal(ackMissing.status, 404);
  const clearMissing = await api(ctx, 'POST', '/api/alarms/nope/clear', { body: {} });
  assert.equal(clearMissing.status, 404);

  // 审计：ack(2 条：首次 + 幂等) + clear(1 条)，按 id 倒序
  const audit = unwrap(await api(ctx, 'GET', '/api/audit?limit=20'));
  assert.equal(audit.length, 3);
  assert.equal(audit[0].action, 'clear');
  assert.equal(audit[0].alarmId, critical.id);
  assert.equal(audit[0].operator, '张工');
  assert.equal(audit[0].note, '现场复位完成');
  assert.equal(audit[0].deviceId, 'UL03');
  assert.equal(audit[0].code, '20');
  assert.equal(audit[1].action, 'ack');
  assert.equal(audit[1].alarmId, warning.id);
  assert.equal(audit[1].operator, '李工');
  assert.equal(audit[1].detail.noop, true);
  assert.equal(audit[2].action, 'ack');
  assert.equal(audit[2].detail.status, 'acknowledged');
  assert.equal(unwrap(await api(ctx, 'GET', '/api/audit?limit=1')).length, 1);
  const badAuditLimit = await api(ctx, 'GET', '/api/audit?limit=abc');
  assert.equal(badAuditLimit.status, 400);

  // 给同一告警补一条 cleared 事件（模拟网关）→ 已恢复实例再次 cleared 属 no-op，不产生新历史
  const late = unwrap(
    await api(ctx, 'POST', '/api/ingest/events', {
      token: TEST_EDGE_TOKEN,
      body: { eventId: 'api-flow-3', deviceId: 'UL03', code: '20', state: 'cleared', sourceTs: base + 1500 },
    }),
  );
  assert.equal(late.ignored, 1);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=all')).length, 2);
});

test('遥测覆盖：simulator 模式忽略覆盖；http 模式使用真实遥测（synthetic=false），支持部分更新与鉴权/校验', async (t) => {
  // --- simulator 模式：覆盖被保存但不生效 ---
  const sim = await startTestRuntime();
  t.after(() => sim.close());
  const cranes = Array.from({ length: 12 }, (_, i) => ({
    id: `UL${String(i + 1).padStart(2, '0')}`,
    x: 20 + i,
    lift: 5,
    fork: 0,
    load: false,
    moving: true,
    velocity: 1.2,
    state: 'running',
    aisle: i + 1,
  }));
  const simPost = await api(sim, 'POST', '/api/ingest/telemetry', {
    token: TEST_EDGE_TOKEN,
    body: { cranes, conveyorPhase: 0.42 },
  });
  assert.equal(simPost.status, 200);
  assert.equal(simPost.body.data.accepted, true);
  assert.equal(simPost.body.data.applied, false);
  assert.equal(simPost.body.data.mode, 'simulator');
  assert.equal(simPost.body.data.counts.cranes, 12);
  const simState = unwrap(await api(sim, 'GET', '/api/state'));
  assert.equal(simState.telemetry.synthetic, true);
  assert.equal(simState.telemetry.cranes.length, 0); // 演示堆垛机运动已删除，覆盖不生效也不生成

  // 校验 / 鉴权
  const noToken = await api(sim, 'POST', '/api/ingest/telemetry', { body: { cranes } });
  assert.equal(noToken.status, 401);
  const badShape = await api(sim, 'POST', '/api/ingest/telemetry', {
    token: TEST_EDGE_TOKEN,
    body: { cranes: [{ id: 'UL01', x: 'not-a-number' }] },
  });
  assert.equal(badShape.status, 400);
  assert.match(badShape.body.msg, /遥测数据/);
  const empty = await api(sim, 'POST', '/api/ingest/telemetry', { token: TEST_EDGE_TOKEN, body: {} });
  assert.equal(empty.status, 400);

  // --- http（真实）模式：不生成演示遥测，ingest 覆盖生效 ---
  const real = await startTestRuntime({ overrides: { source: { mode: 'http' } } });
  t.after(() => real.close());
  const realBoot = unwrap(await api(real, 'GET', '/api/bootstrap'));
  assert.equal(realBoot.mode, 'http');
  assert.equal(realBoot.telemetry.synthetic, false);
  assert.deepEqual(realBoot.telemetry.cranes, []);
  assert.deepEqual(realBoot.telemetry.agvs, []);
  assert.equal(realBoot.metrics.link.mode, 'http');
  assert.equal(realBoot.metrics.link.connected, true);

  const agvs = [
    { id: '404', x: -10, z: -30, yaw: 0, y: 0.35, load: true, state: 'running', battery: 80, speed: 1.1 },
  ];
  const arms = [{ id: 'PL31', phase: 0.25, state: 'running', cycles: 10 }];
  const realPost = await api(real, 'POST', '/api/ingest/telemetry', {
    token: TEST_EDGE_TOKEN,
    body: { cranes, agvs, arms, conveyorPhase: 0.7, ts: Date.now() },
  });
  assert.equal(realPost.status, 200);
  assert.equal(realPost.body.data.applied, true);
  assert.equal(realPost.body.data.counts.cranes, 12);
  assert.equal(realPost.body.data.counts.agvs, 1);
  assert.equal(realPost.body.data.counts.arms, 1);

  let state = unwrap(await api(real, 'GET', '/api/state'));
  assert.equal(state.telemetry.synthetic, false);
  assert.equal(state.telemetry.cranes.length, 12);
  assert.equal(state.telemetry.cranes[0].x, 20);
  assert.equal(state.telemetry.agvs.length, 1);
  assert.equal(state.telemetry.arms.length, 1);
  assert.equal(state.telemetry.arms[0].phase, 0.25);
  assert.equal(state.telemetry.conveyors.length, 0);
  assert.equal(state.telemetry.conveyorPhase, 0.7);
  assert.equal(state.metrics.site.craneRunning, 12);
  assert.equal(state.metrics.site.agvTotal, 146);
  assert.equal(state.metrics.site.agvActive, 1);

  // 部分更新：只传 agvs，其他数组沿用上次覆盖
  const partial = await api(real, 'POST', '/api/ingest/telemetry', {
    token: TEST_EDGE_TOKEN,
    body: { agvs: [{ ...agvs[0], id: '414', x: -5, state: 'idle', speed: 0 }] },
  });
  assert.equal(partial.body.data.counts.cranes, 12);
  assert.equal(partial.body.data.counts.agvs, 1);
  state = unwrap(await api(real, 'GET', '/api/state'));
  assert.equal(state.telemetry.agvs[0].id, '414');
  assert.equal(state.telemetry.cranes.length, 12);

  // http 模式下 ingest 事件默认 source=http（事件未带 source 时）
  const alert = unwrap(
    await api(real, 'POST', '/api/ingest/events', {
      token: TEST_EDGE_TOKEN,
      body: { eventId: 'telemetry-mode-alarm-1', deviceId: 'UL01', code: '20', state: 'raised', sourceTs: Date.now() - 1000 },
    }),
  );
  assert.equal(alert.applied, 1);
  const alarm = unwrap(await api(real, 'GET', '/api/alarms?deviceId=UL01'))[0];
  assert.equal(alarm.source, 'http');
  assert.equal(alarm.label, '短叉出叉超时');
});

test('allowAck=false：REST ack/clear 返回 403，但事件驱动的演练仍可工作', async (t) => {
  const ctx = await startTestRuntime({ overrides: { alarm: { allowAck: false } } });
  t.after(() => ctx.close());

  const trigger = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  const id = trigger.record.id;
  assert.ok(id);

  const ack = await api(ctx, 'POST', `/api/alarms/${id}/ack`, { body: { operator: '李工' } });
  assert.equal(ack.status, 403);
  assert.equal(ack.body.code, 403);
  assert.equal(ack.body.data, null);
  assert.match(ack.body.msg, /不允许/);
  const clear = await api(ctx, 'POST', `/api/alarms/${id}/clear`, { body: { operator: '李工' } });
  assert.equal(clear.status, 403);
  const still = unwrap(await api(ctx, 'GET', `/api/alarms/${id}`));
  assert.equal(still.status, 'active');

  // 演练清除走 cleared 事件（非 REST 控制面），不受 allowAck 影响
  const demoClear = await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'crane-fork' } });
  assert.equal(demoClear.status, 200);
  assert.equal(demoClear.body.data.record.status, 'cleared');
  assert.equal(unwrap(await api(ctx, 'GET', '/api/alarms?status=active')).length, 0);
});


/* -------------------------------------------------------------------------- */
/*            S7 整块采集：/api/ingest/state → telemetry / KPI / 告警           */
/* -------------------------------------------------------------------------- */

test('S7 整块采集状态：/api/ingest/state 鉴权、schema、http 模式生效、simulator 忽略；stackerStates/conveyorStates 与 KPI', async (t) => {
  // ---- simulator 模式：覆盖保存但不生效 ----
  const sim = await startTestRuntime();
  t.after(() => sim.close());
  const stackerStates = Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    return {
      id: `UL${String(n).padStart(2, '0')}`,
      plcId: `PLC-UL${String(n).padStart(2, '0')}`,
      online: true,
      deviceMode: 6,
      deviceStatus: 2,
      xPos: 60000,
      yPos: 9000,
      commStatus: 0x7004,
      isException: false,
      exceptionCode: 0,
      exceptionTime: '',
      exceptionDesc: '',
    };
  });
  const conveyorStates = [
    { id: 'P32001', plcId: 'PLC-CP32', line: 'CP32', floor: '3F', online: true, deviceMode: 2, deviceStatus: 2, motorDriver: 1, commStatus: 0x7004, location: true, containerNo: '8888888888', isAbnormal: true, abnormalCode: 1, abnormalDesc: 0, abnormalTime: '2026-11-25 03:56:02.' },
    { id: 'P32003', plcId: 'PLC-CP32', line: 'CP32', floor: '3F', online: true, deviceMode: 2, deviceStatus: 2, motorDriver: 1, commStatus: 0x7004, location: false, containerNo: '', isAbnormal: false, abnormalCode: 0, abnormalDesc: 0, abnormalTime: '' },
    { id: 'P33001', plcId: 'PLC-CP33', line: 'CP33', floor: '3F', online: true, isAbnormal: false },
    { id: 'P34001', plcId: 'PLC-CP34', line: 'CP34', floor: '3F', online: false, isAbnormal: false },
  ];
  const simPost = await api(sim, 'POST', '/api/ingest/state', {
    token: TEST_EDGE_TOKEN,
    body: { stackerStates, conveyorStates },
  });
  assert.equal(simPost.status, 200);
  assert.equal(simPost.body.data.accepted, true);
  assert.equal(simPost.body.data.applied, false);
  assert.equal(simPost.body.data.counts.stackerStates, 12);
  assert.equal(simPost.body.data.counts.conveyorStates, 4);
  const simState = unwrap(await api(sim, 'GET', '/api/state'));
  assert.equal(simState.telemetry.synthetic, true);

  // 鉴权 / schema / 空体
  const noToken = await api(sim, 'POST', '/api/ingest/state', { body: { stackerStates } });
  assert.equal(noToken.status, 401);
  const badShape = await api(sim, 'POST', '/api/ingest/state', {
    token: TEST_EDGE_TOKEN,
    body: { stackerStates: [{ id: '', xPos: 'bad' }] },
  });
  assert.equal(badShape.status, 400);
  assert.match(badShape.body.msg, /状态数据结构/);
  const empty = await api(sim, 'POST', '/api/ingest/state', { token: TEST_EDGE_TOKEN, body: {} });
  assert.equal(empty.status, 400);

  // ---- http（真实）模式 ----
  const real = await startTestRuntime({ overrides: { source: { mode: 'http' } } });
  t.after(() => real.close());
  const cranes = stackerStates.map((s, i) => ({
    id: s.id, x: 30 + i, lift: 5, fork: 0, load: false, moving: true, velocity: 1.2, state: 'running', aisle: i + 1,
  }));
  const post = await api(real, 'POST', '/api/ingest/state', {
    token: TEST_EDGE_TOKEN,
    body: {
      stackerStates,
      conveyorStates,
      cranes,
      conveyors: [
        { id: 'CP32', floor: '3F', running: false, speed: 0, phase: 0.5, alarm: true, total: 2, online: 2, abnormal: 1 },
        { id: 'CP33', floor: '3F', running: false, speed: 0, phase: 0.5, alarm: false, total: 1, online: 1, abnormal: 0 },
        { id: 'CP34', floor: '3F', running: false, speed: 0, phase: 0.5, alarm: false, total: 1, online: 0, abnormal: 0 },
      ],
      conveyorPhase: 0.5,
      ts: Date.now(),
    },
  });
  assert.equal(post.status, 200);
  assert.equal(post.body.data.applied, true);
  assert.equal(post.body.data.counts.stackerStates, 12);
  assert.equal(post.body.data.counts.conveyorStates, 4);
  assert.equal(post.body.data.counts.cranes, 12);
  assert.equal(post.body.data.counts.conveyors, 3);
  assert.equal(post.body.data.counts.conveyorLines, 3);

  const state = unwrap(await api(real, 'GET', '/api/state'));
  assert.equal(state.telemetry.synthetic, false);
  assert.equal(state.telemetry.stackerStates.length, 12);
  assert.equal(state.telemetry.conveyorStates.length, 4);
  const p = state.telemetry.conveyorStates.find((s: any) => s.id === 'P32001');
  assert.equal(p.isAbnormal, true);
  assert.equal(p.abnormalCode, 1);
  assert.equal(p.deviceMode, 2);
  assert.equal(p.motorDriver, 1);
  assert.equal(p.line, 'CP32');
  const ul = state.telemetry.stackerStates.find((s: any) => s.id === 'UL01');
  assert.equal(ul.deviceStatus, 2);
  assert.equal(ul.xPos, 60000);
  // KPI：整线告警汇总 + 在线/异常台数
  assert.equal(state.metrics.site.conveyorReported, 4);
  assert.equal(state.metrics.site.conveyorOnline, 3);
  assert.equal(state.metrics.site.conveyorAbnormal, 1);
  const lines = state.metrics.site.conveyorLines;
  assert.equal(lines.length, 3);
  assert.equal(lines.find((l: any) => l.id === 'CP32').alarm, true);
  assert.equal(lines.find((l: any) => l.id === 'CP33').alarm, false);
  assert.equal(state.metrics.site.stackerReported, 12);
  assert.equal(state.metrics.site.stackerOnline, 12);
  assert.equal(state.metrics.site.stackerAlarm, 0);
  assert.equal(state.metrics.site.craneRunning, 12);

  // 部分更新：只推 conveyorStates → stackerStates 沿用上次
  const partial = await api(real, 'POST', '/api/ingest/state', {
    token: TEST_EDGE_TOKEN,
    body: { conveyorStates: conveyorStates.map((s) => (s.id === 'P32001' ? { ...s, isAbnormal: false, abnormalCode: 0 } : s)) },
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.body.data.counts.stackerStates, 12);
  const state2 = unwrap(await api(real, 'GET', '/api/state'));
  assert.equal(state2.telemetry.conveyorStates.find((s: any) => s.id === 'P32001').isAbnormal, false);
  assert.equal(state2.telemetry.stackerStates.length, 12);

  // 整块采集的告警仍走 /api/ingest/events：堆垛机 exceptionCode=122 → 短叉出叉超时；输送机 abnormalCode=1 → CONV-1 兜底
  const evt = await api(real, 'POST', '/api/ingest/events', {
    token: TEST_EDGE_TOKEN,
    body: {
      events: [
        { eventId: 's7-ul01-1', deviceId: 'UL01', code: '20', state: 'raised', source: 's7', sourceTs: Date.now() - 1000 },
        { eventId: 's7-p32001-1', deviceId: 'P32001', code: 'CONV-1', state: 'raised', source: 's7', sourceTs: Date.now() - 1000 },
      ],
    },
  });
  assert.equal(evt.status, 200);
  assert.equal(evt.body.data.accepted, 2);
  const ul01 = unwrap(await api(real, 'GET', '/api/alarms?deviceId=UL01'))[0];
  assert.equal(ul01.label, '短叉出叉超时');
  assert.equal(ul01.floor, '1F'); // devices.yaml 里 UL01 floor=1F（堆垛机贯穿三层，列表按配置楼层归属）
  const convAlarm = unwrap(await api(real, 'GET', '/api/alarms?deviceId=P32001'))[0];
  assert.equal(convAlarm.label, '输送机异常（原始码 1）');
  assert.match(convAlarm.advice ?? '', /故障码表尚未提供/);
  assert.equal(convAlarm.deviceType, 'conveyor');
  assert.equal(convAlarm.floor, '3F');
  assert.match(convAlarm.deviceName, /P32001/);
  // 输送机 CONV-1 不会命中堆垛机 1 号码的“控制柜急停”
  assert.notEqual(convAlarm.label, '控制柜急停');
});
