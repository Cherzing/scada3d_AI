/**
 * 配置校验/哈希、配置热重载、MQTT/Redis 载荷解析映射（纯函数）。
 * 不连接任何真实外部 broker。
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ConfigError,
  collectConfigWarnings,
  findProjectRoot,
  loadConfig,
  type EnvMap,
} from '../config.js';
import { validateEventInputs } from '../events.js';
import {
  parseAlarmPayload,
  parseStreamFields,
  parseXAutoClaimReply,
  parseXReadGroupReply,
} from '../sources/parse.js';
import { api, connectWs, startTestRuntime, unwrap, sleep } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

function cleanEnv(extra: EnvMap = {}): EnvMap {
  // 不受运行环境里可能存在的部署变量影响：仅保留必要的系统变量。
  return { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...extra };
}

/* ------------------------------- 配置校验 -------------------------------- */

test('loadConfig：读取四份 YAML、校验结构、configVersion 为确定性内容哈希', () => {
  const cfg = loadConfig({ env: cleanEnv() });
  assert.equal(cfg.rootDir, findProjectRoot(undefined, cleanEnv()));
  assert.ok(cfg.rootDir.endsWith('scada3d_new'));
  assert.equal(cfg.site.site.id, 'hengan-cq-phase3');
  assert.equal(cfg.site.site.timezone, 'Asia/Shanghai');
  assert.equal(cfg.site.site.demo, true);
  assert.equal(cfg.site.floors.length, 3);
  assert.equal(cfg.site.scenarios.length, 3);
  assert.equal(cfg.devices.devices.length, 71);
  assert.equal(cfg.devices.devices.filter((d) => d.type === 'wrapper').length, 4);
  assert.equal(Object.keys(cfg.devices.alarmProfiles).length, 8);
  assert.equal(cfg.devices.alarmProfiles.stacker!.length, 128);
  assert.equal(cfg.devices.alarmProfiles.agv!.find((i) => i.code === 'G1000')!.severity, 'critical');
  // 8 台 PLC（堆垛机 3 + 输送 3 + 缠膜 2，已剔除场景中不存在的机械手/提升机/多余输送线绑定）、18 台点位设备
  assert.equal(cfg.plcs.plcs.length, 8);
  assert.equal(cfg.plcs.plcs.flatMap((p) => p.devices).length, 18);
  assert.equal(cfg.plcs.plcs[0]!.id, 'PLC-SRM-01');
  assert.equal(cfg.plcs.plcs[0]!.pollMs, 120);

  // pipeline.yaml 值 + 默认
  assert.equal(cfg.pipeline.server.port, 8787);
  assert.equal(cfg.pipeline.storage.dir, 'data/runtime');
  assert.equal(cfg.pipeline.storage.sqliteFile, 'paperflow.sqlite');
  assert.equal(cfg.pipeline.alarm.clearDebounceMs, 800);
  assert.equal(cfg.pipeline.alarm.repeatMergeMs, 5000);
  assert.equal(cfg.pipeline.alarm.autoClearMinSeconds, 18);
  assert.equal(cfg.pipeline.alarm.autoClearMaxSeconds, 42);
  assert.equal(cfg.pipeline.alarm.autoSimulate, true);
  assert.equal(cfg.pipeline.push.wsPath, '/ws');
  assert.equal(cfg.pipeline.push.replayBufferSize, 4000);
  assert.equal(cfg.pipeline.push.telemetryHz, 4);
  assert.equal(cfg.pipeline.push.metricsHz, 1);
  assert.equal(cfg.pipeline.source.mode, 'simulator');
  assert.equal(cfg.pipeline.source.edgeToken, 'ha-edge-2026-7Qm4v9K2xT8pL3nR6wZ1sB5cD0fG8hJ2');
  assert.equal(cfg.pipeline.source.mqtt!.topic, 'hengan/cq3/alarm/events');
  assert.equal(cfg.pipeline.source.redis!.group, 'paperflow-twin');

  // configVersion：16 位 hex、同内容稳定、与文件 mtime 无关
  assert.match(cfg.configVersion, /^[0-9a-f]{16}$/);
  const again = loadConfig({ env: cleanEnv() });
  assert.equal(again.configVersion, cfg.configVersion);
  assert.equal(again.files.devices.path.endsWith(path.join('config', 'devices.yaml')), true);
  assert.ok(again.files.site.bytes > 100);

  // 诊断：当前配置已补齐 PLC，无 DEVICE_PLC_MISSING；诊断逻辑本身用合成配置验证（非致命告警）。
  const warnings = collectConfigWarnings(cfg);
  assert.equal(warnings.some((w) => w.code === 'DEVICE_PLC_MISSING'), false);
  assert.equal(warnings.some((w) => w.code === 'DEFAULT_EDGE_TOKEN'), false); // simulator 模式不提示默认令牌
  const synthetic = {
    ...cfg,
    plcs: { version: cfg.plcs.version, plcs: cfg.plcs.plcs.filter((p) => p.id !== 'PLC-WRAP-01') },
  };
  const syntheticWarnings = collectConfigWarnings(synthetic);
  assert.ok(syntheticWarnings.some((w) => w.code === 'DEVICE_PLC_MISSING' && w.message.includes('F2-WRAP1')));
  assert.ok(syntheticWarnings.some((w) => w.code === 'DEVICE_PLC_MISSING' && w.message.includes('PLC-WRAP-01')));
});

test('loadConfig：env 覆盖（storage/token/acl/节奏）与 pipelineOverrides 深度合并；configVersion 只由文件内容决定', () => {
  const base = loadConfig({ env: cleanEnv() });
  const cfg = loadConfig({
    env: cleanEnv({
      EDGE_TOKEN: 'from-env-token',
      PIPELINE_STORAGE_DIR: '/tmp/custom-storage',
      PIPELINE_SQLITE_FILE: 'alt.sqlite',
      PIPELINE_AUTO_SIMULATE: 'false',
      PIPELINE_ALLOW_ACK: '0',
      PIPELINE_CLEAR_DEBOUNCE_MS: '120',
      PIPELINE_REPEAT_MERGE_MS: '250',
      PIPELINE_TELEMETRY_HZ: '8',
      PIPELINE_METRICS_HZ: '2',
      PIPELINE_REPLAY_BUFFER_SIZE: '64',
      PIPELINE_HEARTBEAT_MS: '2000',
    }),
    overrides: {
      alarm: { autoClearMinSeconds: 1, autoClearMaxSeconds: 2 },
      push: { wsPath: '/realtime' },
      source: { edgeToken: 'from-override' },
    },
  });
  assert.equal(cfg.pipeline.source.edgeToken, 'from-override'); // overrides > env
  assert.equal(cfg.pipeline.storage.dir, '/tmp/custom-storage');
  assert.equal(cfg.pipeline.storage.sqliteFile, 'alt.sqlite');
  assert.equal(cfg.pipeline.alarm.autoSimulate, false);
  assert.equal(cfg.pipeline.alarm.allowAck, false);
  assert.equal(cfg.pipeline.alarm.clearDebounceMs, 120);
  assert.equal(cfg.pipeline.alarm.repeatMergeMs, 250);
  assert.equal(cfg.pipeline.alarm.autoClearMinSeconds, 1);
  assert.equal(cfg.pipeline.alarm.autoClearMaxSeconds, 2);
  assert.equal(cfg.pipeline.push.telemetryHz, 8);
  assert.equal(cfg.pipeline.push.metricsHz, 2);
  assert.equal(cfg.pipeline.push.replayBufferSize, 64);
  assert.equal(cfg.pipeline.push.heartbeatMs, 2000);
  assert.equal(cfg.pipeline.push.wsPath, '/realtime');
  // mqtt / redis 子对象在覆盖后仍保留
  assert.equal(cfg.pipeline.source.mqtt!.url, 'mqtt://127.0.0.1:1883');
  assert.equal(cfg.pipeline.source.redis!.stream, 'hengan:alarm:events');
  // env/overrides 不参与哈希：配置版本仍与文件内容一致
  assert.equal(cfg.configVersion, base.configVersion);

  // mqtt / redis 模式可被覆盖（不要求对应 broker 存在）
  const mqttCfg = loadConfig({ env: cleanEnv({ PIPELINE_STORAGE_DIR: '/tmp/x' }), overrides: { source: { mode: 'mqtt' } } });
  assert.equal(mqttCfg.pipeline.source.mode, 'mqtt');
  const redisCfg = loadConfig({ env: cleanEnv({ PIPELINE_STORAGE_DIR: '/tmp/x' }), overrides: { source: { mode: 'redis-streams' } } });
  assert.equal(redisCfg.pipeline.source.mode, 'redis-streams');
});

test('loadConfig：非法配置抛 ConfigError（YAML 语法 / 结构 / 重复 id / 路径注入 / autoClear 区间 / 缺少文件）', () => {
  const root = findProjectRoot(undefined, cleanEnv());
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'scada3d-cfg-invalid-'));
  try {
    const copy = (): string => {
      const dir = mkdtempSync(path.join(tmp, 'cfg-'));
      cpSync(path.join(root, 'config'), dir, { recursive: true });
      return dir;
    };

    // 1) YAML 语法错误
    const d1 = copy();
    writeFileSync(path.join(d1, 'devices.yaml'), 'devices: [oops\n  - id: x\n', 'utf8');
    assert.throws(
      () => loadConfig({ configDir: d1, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /YAML 语法错误/.test(error.message),
    );

    // 2) 设备 floor 非法
    const d2 = copy();
    writeFileSync(
      path.join(d2, 'devices.yaml'),
      readFileSync(path.join(d2, 'devices.yaml'), 'utf8').replace('id: UL01\n    name: 1 号堆垛机\n    type: stacker\n    floor: 1F', 'id: UL01\n    name: 1 号堆垛机\n    type: stacker\n    floor: 9F'),
      'utf8',
    );
    assert.throws(
      () => loadConfig({ configDir: d2, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /devices\.yaml/.test(error.message) && /floor/.test(error.message),
    );

    // 3) 重复设备 id
    const d3 = copy();
    writeFileSync(
      path.join(d3, 'devices.yaml'),
      readFileSync(path.join(d3, 'devices.yaml'), 'utf8').replace('  - id: UL02\n    name: 2 号堆垛机', '  - id: UL01\n    name: 2 号堆垛机'),
      'utf8',
    );
    assert.throws(
      () => loadConfig({ configDir: d3, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /设备 id 重复: UL01/.test(error.message),
    );

    // 4) sqliteFile 路径注入
    const d4 = copy();
    writeFileSync(
      path.join(d4, 'pipeline.yaml'),
      readFileSync(path.join(d4, 'pipeline.yaml'), 'utf8').replace('sqliteFile: paperflow.sqlite', 'sqliteFile: ../evil.sqlite'),
      'utf8',
    );
    assert.throws(
      () => loadConfig({ configDir: d4, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /sqliteFile/.test(error.message),
    );

    // 5) autoClearMinSeconds > autoClearMaxSeconds
    const d5 = copy();
    writeFileSync(
      path.join(d5, 'pipeline.yaml'),
      readFileSync(path.join(d5, 'pipeline.yaml'), 'utf8').replace('autoClearMinSeconds: 18', 'autoClearMinSeconds: 60'),
      'utf8',
    );
    assert.throws(
      () => loadConfig({ configDir: d5, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /autoClearMinSeconds/.test(error.message),
    );

    // 6) wsPath 位于 /api 下或含非法字符
    const d6 = copy();
    writeFileSync(
      path.join(d6, 'pipeline.yaml'),
      readFileSync(path.join(d6, 'pipeline.yaml'), 'utf8').replace('wsPath: /ws', 'wsPath: /api/ws'),
      'utf8',
    );
    assert.throws(
      () => loadConfig({ configDir: d6, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /wsPath/.test(error.message),
    );

    // 7) env 注入非法 sqliteFile
    assert.throws(
      () => loadConfig({ env: cleanEnv({ PIPELINE_SQLITE_FILE: '../evil.sqlite' }) }),
      (error: unknown) => error instanceof ConfigError && /sqliteFile/.test(error.message),
    );

    // 8) 缺少文件
    const d8 = copy();
    rmSync(path.join(d8, 'site.yaml'));
    assert.throws(
      () => loadConfig({ configDir: d8, env: cleanEnv() }),
      (error: unknown) => error instanceof ConfigError && /无法读取配置文件/.test(error.message),
    );

    // 9) overrides 破坏约束（autoClear 区间颠倒）
    assert.throws(
      () => loadConfig({ env: cleanEnv(), overrides: { alarm: { autoClearMinSeconds: 100, autoClearMaxSeconds: 2 } } }),
      (error: unknown) => error instanceof ConfigError && /autoClearMinSeconds/.test(error.message),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

/* --------------------------- MQTT / Redis 解析映射 ------------------------ */

const sampleEvent = {
  eventId: 'mqtt-evt-001',
  deviceId: 'UL03',
  code: '20',
  state: 'raised',
  source: 's7',
  sourceTs: 1_800_000_000_000,
  edgeSeq: 7,
  value: 1,
};

test('parseAlarmPayload：单事件 / {events} / 数组 / {event} / Buffer；非法输入返回错误不抛异常', () => {
  const single = parseAlarmPayload(JSON.stringify(sampleEvent));
  assert.equal(single.ok, true);
  if (single.ok) {
    assert.equal(single.events.length, 1);
    assert.deepEqual(single.events[0], sampleEvent);
  }
  const batch = parseAlarmPayload(JSON.stringify({ events: [sampleEvent, { ...sampleEvent, eventId: 'mqtt-evt-002' }] }));
  assert.equal(batch.ok, true);
  if (batch.ok) assert.equal(batch.events.length, 2);
  const arr = parseAlarmPayload(JSON.stringify([sampleEvent]));
  assert.equal(arr.ok, true);
  if (arr.ok) assert.equal(arr.events.length, 1);
  const wrapped = parseAlarmPayload(JSON.stringify({ event: sampleEvent }));
  assert.equal(wrapped.ok, true);
  if (wrapped.ok) assert.equal(wrapped.events.length, 1);
  const buf = parseAlarmPayload(Buffer.from(JSON.stringify(sampleEvent), 'utf8'));
  assert.equal(buf.ok, true);
  if (buf.ok) assert.equal((buf.events[0] as any).deviceId, 'UL03');

  for (const bad of ['', '   ', 'not-json', '[]', '{}', '{"events":[]}', 'null', '42', '"str"']) {
    const parsed = parseAlarmPayload(bad);
    assert.equal(parsed.ok, false, `应拒绝载荷 ${JSON.stringify(bad)}`);
    if (!parsed.ok) assert.equal(typeof parsed.error, 'string');
  }
});

test('parseStreamFields：单字段 JSON / payload / 扁平字段（数字 edgeSeq 自动转换）；解析结果可被事件校验层接受', () => {
  // 1) 单字段 JSON
  const a = parseStreamFields(['event', JSON.stringify(sampleEvent)]);
  assert.equal(a.ok, true);
  if (a.ok) assert.equal((a.events[0] as any).eventId, 'mqtt-evt-001');

  const b = parseStreamFields({ payload: JSON.stringify({ events: [sampleEvent] }) });
  assert.equal(b.ok, true);
  if (b.ok) assert.equal(b.events.length, 1);

  // 2) 扁平字段
  const flat = parseStreamFields([
    'eventId', 'flat-001',
    'deviceId', '12112',
    'code', 'G1000',
    'state', 'raised',
    'source', 's7',
    'sourceTs', '1800000000123',
    'edgeSeq', '42',
  ]);
  assert.equal(flat.ok, true);
  if (flat.ok) {
    const event = flat.events[0] as any;
    assert.equal(event.deviceId, '12112');
    assert.equal(event.code, 'G1000');
    assert.equal(event.edgeSeq, 42);
    assert.equal(typeof event.edgeSeq, 'number');
    // 交给事件校验层：sourceTs 毫秒字符串 / edgeSeq / state 均应被接受
    const validated = validateEventInputs(flat.events, Date.now());
    assert.equal(validated.errors.length, 0);
    assert.equal(validated.valid.length, 1);
    assert.equal(validated.valid[0]!.eventId, 'flat-001');
    assert.equal(validated.valid[0]!.deviceId, '12112');
    assert.equal(validated.valid[0]!.code, 'G1000');
    assert.equal(validated.valid[0]!.edgeSeq, 42);
    assert.equal(validated.valid[0]!.source, 's7');
  }

  // 3) 非法条目
  for (const bad of [
    ['foo', 'bar'],
    ['event', 'not-json'],
    ['deviceId', 'UL01', 'state', 'raised'], // 缺 code
    ['deviceId', 'UL01', 'code', '20'], // 缺 state
  ] as string[][]) {
    const parsed = parseStreamFields(bad);
    assert.equal(parsed.ok, false, `应拒绝字段 ${JSON.stringify(bad)}`);
  }
});

test('XREADGROUP / XAUTOCLAIM 回复解析：流/条目/字段结构映射正确', () => {
  const json = JSON.stringify(sampleEvent);
  const readReply = [
    [
      'hengan:alarm:events',
      [
        ['1700000000000-0', ['event', json]],
        ['1700000000001-0', ['deviceId', 'UL01', 'code', '20', 'state', 'raised', 'eventId', 'flat-2', 'sourceTs', '1800000000000']],
      ],
    ],
  ];
  const entries = parseXReadGroupReply(readReply);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.id, '1700000000000-0');
  assert.deepEqual(entries[0]!.rawFields, ['event', json]);
  assert.equal(entries[1]!.id, '1700000000001-0');
  assert.ok(Array.isArray(entries[1]!.rawFields));
  const parsed0 = parseStreamFields(entries[0]!.rawFields);
  assert.equal(parsed0.ok, true);
  if (parsed0.ok) assert.equal((parsed0.events[0] as any).eventId, 'mqtt-evt-001');
  const parsed1 = parseStreamFields(entries[1]!.rawFields);
  assert.equal(parsed1.ok, true);
  if (parsed1.ok) assert.equal((parsed1.events[0] as any).eventId, 'flat-2');

  // 空回复 / null / 非法结构 → 空数组，不抛异常
  assert.deepEqual(parseXReadGroupReply(null), []);
  assert.deepEqual(parseXReadGroupReply([]), []);
  assert.deepEqual(parseXReadGroupReply([[ 'stream', null ]]), []);
  assert.deepEqual(parseXReadGroupReply('bogus'), []);

  const autoClaimReply = ['0-0', [['1700000000002-0', ['event', json]]], ['deleted-id']];
  const claimed = parseXAutoClaimReply(autoClaimReply);
  assert.equal(claimed.nextId, '0-0');
  assert.equal(claimed.entries.length, 1);
  assert.equal(claimed.entries[0]!.id, '1700000000002-0');
  assert.equal(parseXAutoClaimReply(null).entries.length, 0);
  assert.equal(parseXAutoClaimReply(['17-0', [], []]).nextId, '17-0');
});

/* ------------------------------- 配置热重载 ------------------------------- */

function editFile(filePath: string, transform: (text: string) => string): void {
  writeFileSync(filePath, transform(readFileSync(filePath, 'utf8')), 'utf8');
}

test('POST /api/admin/reload：生效 site/devices/alarm 热更新（现有告警保留快照，新告警用新字典），广播 config.reloaded；非法配置回滚保留旧值；需重启字段给出 restartRequired', async (t) => {
  const root = findProjectRoot(undefined, cleanEnv());
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'scada3d-cfg-reload-'));
  cpSync(path.join(root, 'config'), cfgDir, { recursive: true });
  t.after(() => rmSync(cfgDir, { recursive: true, force: true }));

  // 不叠加测试用 alarm 覆盖：让 pipeline.yaml 的 alarm 修改（clearDebounceMs 800→50）真正生效；
  // 该用例在 4s 自动首条注入之前结束（初始注入定时器 4s 后才触发）。
  const ctx = await startTestRuntime({
    configDir: cfgDir,
    noAlarmOverrides: true,
  });
  t.after(() => ctx.close());
  const probe = await connectWs(ctx.wsUrl);
  t.after(() => probe.close());
  const snap0 = await probe.waitFor((m) => m.type === 'snapshot');
  const version0 = snap0.configVersion;
  assert.equal(version0, unwrap(await api(ctx, 'GET', '/api/health')).configVersion);

  // 触发一条告警（UL03 → 用旧设备名/旧字典）
  const first = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'crane-fork' } }));
  const firstId = first.record.id;
  assert.equal(first.record.deviceName, '3 号堆垛机');
  assert.equal(first.record.label, '短叉出叉超时');

  // 修改配置：站点名、UL03 名称、clearDebounceMs
  editFile(path.join(cfgDir, 'site.yaml'), (text) => text.replace('name: 恒安纸业 · 重庆三期', 'name: 恒安纸业 · 重庆三期（热更新）'));
  editFile(path.join(cfgDir, 'devices.yaml'), (text) => text.replace('name: 3 号堆垛机\n    type: stacker', 'name: 3 号堆垛机（热更新）\n    type: stacker'));
  editFile(path.join(cfgDir, 'pipeline.yaml'), (text) => text.replace('clearDebounceMs: 800', 'clearDebounceMs: 50'));

  const fromReload = probe.messages.length;
  const reload = await api(ctx, 'POST', '/api/admin/reload');
  assert.equal(reload.status, 200);
  const rdata = reload.body.data;
  assert.notEqual(rdata.configVersionBefore, rdata.configVersion);
  assert.equal(rdata.configVersionBefore, version0);
  assert.equal(rdata.devices, 71);
  assert.equal(rdata.scenarios, 3);
  assert.deepEqual(rdata.restartRequired, []);
  assert.ok(rdata.applied.includes('site'));
  assert.ok(rdata.applied.includes('devices'));
  assert.ok(rdata.applied.includes('alarm'));
  assert.equal(rdata.warnings.length, 0);

  const reloadedMsg = await probe.waitFor((m) => m.type === 'config.reloaded', fromReload);
  assert.equal(reloadedMsg.configVersion, rdata.configVersion);
  assert.equal(reloadedMsg.devices, 71);
  assert.ok(reloadedMsg.seq > snap0.seq);
  // config.reloaded 后立即有一条 metrics 广播
  await probe.waitFor((m) => m.type === 'metrics' && m.seq > reloadedMsg.seq, fromReload, 2000);

  // 新配置生效
  const health = unwrap(await api(ctx, 'GET', '/api/health'));
  assert.equal(health.configVersion, rdata.configVersion);
  const boot = unwrap(await api(ctx, 'GET', '/api/bootstrap'));
  assert.equal(boot.site.site.name, '恒安纸业 · 重庆三期（热更新）');
  assert.equal(boot.configVersion, rdata.configVersion);
  const ul03 = boot.devices.find((d: any) => d.id === 'UL03');
  assert.equal(ul03.name, '3 号堆垛机（热更新）');
  assert.equal(ctx.runtime.getConfig().pipeline.alarm.clearDebounceMs, 50);

  // 已有告警记录保留触发时的快照字段（不回溯改写历史/活跃记录）
  const existing = unwrap(await api(ctx, 'GET', `/api/alarms/${firstId}`));
  assert.equal(existing.deviceName, '3 号堆垛机');
  assert.equal(existing.label, '短叉出叉超时');
  assert.equal(existing.id, firstId);

  // 新告警使用新字典名称：先清除旧实例，再触发 UL03 的另一个 code（不同 code → 新实例，不受 800ms 复燃窗口影响）
  unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'clear', scenarioId: 'crane-fork' } }));
  const second = unwrap(
    await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', deviceId: 'UL03', code: '37' } }),
  );
  assert.notEqual(second.record.id, firstId);
  assert.equal(second.record.deviceName, '3 号堆垛机（热更新）');
  assert.equal(second.record.code, '37');
  assert.equal(second.record.label, '升降变频器');

  // 非法配置 reload：400，旧配置继续生效（名称/版本不变），服务不崩
  const prevVersion = unwrap(await api(ctx, 'GET', '/api/health')).configVersion;
  editFile(path.join(cfgDir, 'devices.yaml'), (text) => text.replace('devices:\n  #', 'devices: [broken\n  #'));
  const bad = await api(ctx, 'POST', '/api/admin/reload');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 400);
  assert.equal(bad.body.data, null);
  const afterBad = unwrap(await api(ctx, 'GET', '/api/health'));
  assert.equal(afterBad.configVersion, prevVersion);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/bootstrap')).site.site.name, '恒安纸业 · 重庆三期（热更新）');
  // 恢复 devices.yaml
  cpSync(path.join(root, 'config', 'devices.yaml'), path.join(cfgDir, 'devices.yaml'));

  // 修改需要重启的字段：source.mode → restartRequired，实际运行模式保持旧值
  editFile(path.join(cfgDir, 'pipeline.yaml'), (text) => text.replace('mode: simulator', 'mode: http'));
  const reload2 = await api(ctx, 'POST', '/api/admin/reload');
  assert.equal(reload2.status, 200);
  const r2 = reload2.body.data;
  assert.ok(r2.restartRequired.includes('source.mode'));
  assert.ok(r2.warnings.some((w: any) => w.code === 'RESTART_REQUIRED'));
  assert.equal(unwrap(await api(ctx, 'GET', '/api/health')).mode, 'simulator');
  assert.equal(ctx.runtime.getConfig().pipeline.source.mode, 'simulator');
  assert.equal(r2.configVersion !== prevVersion, true);

  // reload 后 WS 客户端仍可正常收到新事件（seq 继续）
  const fromAfter = probe.messages.length;
  const third = unwrap(await api(ctx, 'POST', '/api/demo/scenario', { body: { action: 'trigger', scenarioId: 'conveyor-jam' } }));
  const msg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === third.record.id, fromAfter);
  assert.ok(msg.seq > reloadedMsg.seq);
});
