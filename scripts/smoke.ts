/**
 * 端到端冒烟脚本（不依赖固定 8787 端口 / 不触碰正式 data/runtime）。
 *
 *   npx tsx scripts/smoke.ts
 *
 * 流程：
 *  A. 模拟器模式（临时端口 + 临时 SQLite）
 *     - 启动后约 4s 自动出现首条 warning 告警（WS 实时收到 raised）；
 *     - /api/health + /api/bootstrap 校验（布局总量 42336 / 146 AGV / 740 输送机等）；
 *     - demo trigger → WS raised → ack → WS acknowledged → clear → WS cleared；
 *     - WS 断线续传：断开期间触发 2 条告警，带 ?lastSeq= 重连只重放缺失事实、不发 snapshot；
 *     - /api/admin/reload 无变更重载。
 *  B. http 模式 + 真实启动 gateway --simulate（node --import tsx gateway/index.ts …，独立 outbox）
 *     - 验证 S7 模拟读数 → 去抖/边沿 → outbox → POST /api/ingest/events → 服务端落库/富化；
 *     - 校验告警 source=s7、label 由 devices.yaml 富化、outbox 上传后清空。
 *
 * 退出码 0 = 全部通过；1 = 有失败项。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { createRuntime } from '../server/app.js';
import { findProjectRoot } from '../server/config.js';

process.env.LOG_LEVEL = process.env.SMOKE_VERBOSE ? 'info' : 'silent';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name} — ${detail}`);
}

async function fetchJson<T = any>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  let body: any = text;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: response.status, body: body as T };
}

async function getData<T = any>(baseUrl: string, apiPath: string): Promise<T> {
  const res = await fetchJson<{ code: number; msg: string; data: T }>(`${baseUrl}${apiPath}`);
  if (res.status !== 200 || res.body?.code !== 200) throw new Error(`GET ${apiPath} → HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 160)}`);
  return res.body.data;
}

async function postData<T = any>(baseUrl: string, apiPath: string, body?: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-edge-token'] = token;
  const res = await fetchJson<{ code: number; msg: string; data: T }>(`${baseUrl}${apiPath}`, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status !== 200 || res.body?.code !== 200) throw new Error(`POST ${apiPath} → HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
  return res.body.data;
}

interface Probe {
  ws: WebSocket;
  messages: any[];
  waitFor(predicate: (m: any) => boolean, from?: number, timeoutMs?: number): Promise<any>;
  close(): Promise<void>;
}

function connectWs(url: string): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: any[] = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        /* ignore */
      }
    });
    let opened = false;
    ws.on('open', () => {
      opened = true;
      resolve(probe);
    });
    ws.on('error', (error) => {
      if (!opened) reject(error);
    });
    const waitFor = async (predicate: (m: any) => boolean, from = 0, timeoutMs = 6000): Promise<any> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        for (let i = from; i < messages.length; i += 1) if (predicate(messages[i])) return messages[i];
        if (Date.now() > deadline) {
          throw new Error(`WS 等待超时；已收到: ${messages.map((m) => `${m.type}${m.seq !== undefined ? `#${m.seq}` : ''}`).join(', ')}`);
        }
        await sleep(10);
      }
    };
    const probe: Probe = {
      ws,
      messages,
      waitFor,
      close: async () => {
        if (ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>((resolveClose) => {
          let done = false;
          const finish = (): void => {
            if (done) return;
            done = true;
            resolveClose();
          };
          ws.once('close', finish);
          try {
            ws.close();
          } catch {
            finish();
          }
          setTimeout(() => {
            try {
              ws.terminate();
            } catch {
              /* ignore */
            }
            finish();
          }, 500).unref?.();
        });
      },
    };
  });
}

/* ----------------------------------- 工具 --------------------------------- */

function cleanDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* ignore */
  }
}

const TOKEN = 'smoke-edge-token-2026';
const rootDir = findProjectRoot();

/* ---------------------------------- 主流程 -------------------------------- */

async function main(): Promise<number> {
  console.log('==============================================================================');
  console.log('  恒安重庆三期 · 端到端冒烟（scripts/smoke.ts）');
  console.log('==============================================================================');

  /* =============================== Phase A =============================== */
  console.log('\n[A] 模拟器模式：自动告警 / 首屏 / demo trigger→ack→clear / WS 续传 / reload');
  const dirA = mkdtempSync(path.join(os.tmpdir(), 'scada3d-smoke-a-'));
  const baseEnv = { ...process.env, EDGE_TOKEN: TOKEN, LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent' };
  const runtimeA = createRuntime({
    env: { ...baseEnv, PIPELINE_STORAGE_DIR: dirA, NODE_ENV: 'test' },
    overrides: {
      alarm: {
        autoSimulate: true,
        injectRatePerDevice: 0,
        autoClearMinSeconds: 1.0,
        autoClearMaxSeconds: 1.4,
        clearDebounceMs: 200,
        repeatMergeMs: 0,
        allowAck: true,
      },
      push: { telemetryHz: 10, metricsHz: 5, heartbeatMs: 5000, replayBufferSize: 100 },
    },
    port: 0,
    host: '127.0.0.1',
    disablePruneTimer: true,
  });
  try {
    const startedAt = Date.now();
    const info = await runtimeA.start();
    const baseUrl = `http://127.0.0.1:${info.port}`;
    const wsUrl = `ws://127.0.0.1:${info.port}${runtimeA.getConfig().pipeline.push.wsPath}`;

    // --- A1: 自动出现首条 warning（WS 实时收到） ---
    const probe = await connectWs(wsUrl);
    const hello = await probe.waitFor((m) => m.type === 'hello');
    const snapshot = await probe.waitFor((m) => m.type === 'snapshot');
    check('WS 首连 hello + snapshot', hello.protocolVersion === 1 && snapshot.seq === hello.seq + 1 && snapshot.alarms.length === 0, `hello.seq=${hello.seq} snapshot.seq=${snapshot.seq} alarms=${snapshot.alarms.length} epoch=${String(hello.epoch).slice(0, 8)}…`);
    const firstRaised = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'raised', 0, 8000);
    const firstElapsed = Date.now() - startedAt;
    check('启动约 4s 自动出现首条告警（warning，不是 critical）', firstElapsed >= 3200 && firstElapsed <= 7000 && firstRaised.record.severity === 'warning', `elapsed=${firstElapsed}ms severity=${firstRaised.record.severity} device=${firstRaised.record.deviceId} label=${firstRaised.record.label}`);

    // --- A2: health / bootstrap ---
    const health = await getData(baseUrl, '/api/health');
    const boot = await getData(baseUrl, '/api/bootstrap');
    const site = boot.metrics.site;
    check(
      'health + bootstrap 字段与布局总量',
      health.status === 'ok' && health.mode === 'simulator' && boot.devices.length === 34 && boot.telemetry.cranes.length === 12 && boot.telemetry.agvs.length === 16 && boot.telemetry.arms.length === 0 && site.positionsTotal === 42336 && site.agvTotal === 146 && site.conveyorTotal === 740 && site.craneTotal === 12 && site.armTotal === 8,
      `devices=${boot.devices.length} cranes=${boot.telemetry.cranes.length} agvs=${boot.telemetry.agvs.length} positions=${site.positionsTotal} AGV total=${site.agvTotal} conveyor total=${site.conveyorTotal} occupancy=${site.occupancyPct}%`,
    );
    check('遥测：AGV y=楼面标高、arms cycles 为今日循环、synthetic=true', boot.telemetry.synthetic === true && boot.telemetry.agvs.every((a: any) => [0, 6, 12].includes(a.y)) && boot.telemetry.arms.every((a: any) => a.cycles >= 0 && a.cycles < 100000), `agv y 集合=${[...new Set(boot.telemetry.agvs.map((a: any) => a.y))].join('/')} arm cycles 范围=${Math.min(...boot.telemetry.arms.map((a: any) => a.cycles))}..${Math.max(...boot.telemetry.arms.map((a: any) => a.cycles))}`);

    // --- A3: demo trigger → WS raised → ack → acknowledged → clear → cleared ---
    console.log('\n  [A3] demo trigger → ack → clear（WS 实时事件）');
    const fromTrigger = probe.messages.length;
    const trig = await postData(baseUrl, '/api/demo/scenario', { action: 'trigger', scenarioId: 'crane-fork' });
    const raised = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === trig.record.id, fromTrigger);
    check('trigger 创建告警并经 WS 广播 raised', raised.record.deviceId === 'UL03' && raised.record.label === '短叉出叉超时' && raised.record.severity === 'critical' && raised.record.source === 'simulator', `id=${trig.record.id.slice(0, 8)}… label=${raised.record.label} deviceName=${raised.record.deviceName} location=${raised.record.location}`);
    const fromAck = probe.messages.length;
    await postData(baseUrl, `/api/alarms/${trig.record.id}/ack`, { operator: '冒烟验收', note: 'smoke ack' });
    const ackMsg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'acknowledged' && m.record.id === trig.record.id, fromAck);
    check('ack → acknowledged 广播（ackedBy）', ackMsg.record.status === 'acknowledged' && ackMsg.record.ackedBy === '冒烟验收', `status=${ackMsg.record.status} ackedBy=${ackMsg.record.ackedBy} seq=${ackMsg.seq}`);
    const fromClear = probe.messages.length;
    await postData(baseUrl, `/api/alarms/${trig.record.id}/clear`, { operator: '冒烟验收', note: 'smoke clear' });
    const clearedMsg = await probe.waitFor((m) => m.type === 'alarm' && m.op === 'cleared' && m.record.id === trig.record.id, fromClear);
    check('clear → cleared 广播（人工复位）', clearedMsg.record.status === 'cleared' && !!clearedMsg.record.clearedAt, `status=${clearedMsg.record.status} clearedAt=${clearedMsg.record.clearedAt} seq=${clearedMsg.seq}`);
    const audit = await getData<any[]>(baseUrl, '/api/audit?limit=20');
    check('审计落表（ack + clear）', audit.some((a) => a.action === 'ack' && a.operator === '冒烟验收') && audit.some((a) => a.action === 'clear' && a.operator === '冒烟验收'), `audit 条数=${audit.length} 最新=${audit[0]?.action}`);

    // --- A4: WS lastSeq 续传 ---
    console.log('\n  [A4] WS 断线续传（?lastSeq=，只重放缺失事实、不 snapshot）');
    await sleep(120);
    const lastSeqBeforeClose = Math.max(...probe.messages.filter((m) => typeof m.seq === 'number').map((m) => m.seq));
    await probe.close();
    const tA = await postData(baseUrl, '/api/demo/scenario', { action: 'trigger', scenarioId: 'agv-estop' });
    const tB = await postData(baseUrl, '/api/demo/scenario', { action: 'trigger', deviceId: 'UL05', code: '1037' });
    const probe2 = await connectWs(`${wsUrl}?lastSeq=${lastSeqBeforeClose}`);
    const hello2 = await probe2.waitFor((m) => m.type === 'hello');
    const replayA = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === tA.record.id, 0, 4000);
    const replayB = await probe2.waitFor((m) => m.type === 'alarm' && m.op === 'raised' && m.record.id === tB.record.id, 0, 4000);
    check(
      'lastSeq 续传：hello(seq=lastSeq) + 重放 2 条缺失 raised，无 snapshot',
      hello2.seq === lastSeqBeforeClose && replayA.seq > lastSeqBeforeClose && replayB.seq > lastSeqBeforeClose && !probe2.messages.slice(0, 5).some((m) => m.type === 'snapshot'),
      `lastSeq=${lastSeqBeforeClose} hello.seq=${hello2.seq} replaySeq=${replayA.seq},${replayB.seq} snapshot=${probe2.messages.some((m) => m.type === 'snapshot')}`,
    );
    const state = await getData(baseUrl, '/api/state');
    check('续传统计：replayedEvents≥2，活跃告警含重放实例', state.metrics.link.replayedEvents >= 2 && state.alarms.some((a: any) => a.id === tA.record.id) && state.alarms.some((a: any) => a.id === tB.record.id), `replayedEvents=${state.metrics.link.replayedEvents} active=${state.alarms.length} duplicatedDropped=${state.metrics.link.duplicatesDropped}`);
    await probe2.close();

    // --- A5: reload（无变更） ---
    const reload = await postData(baseUrl, '/api/admin/reload');
    check('POST /api/admin/reload 无变更幂等', reload.configVersion === reload.configVersionBefore && Array.isArray(reload.restartRequired) && reload.restartRequired.length === 0, `configVersion=${reload.configVersion} devices=${reload.devices}`);
  } finally {
    await runtimeA.stop();
    cleanDir(dirA);
  }

  /* =============================== Phase B =============================== */
  console.log('\n[B] http 模式 + gateway --simulate（内存模拟 S7 → 去抖 → outbox → HTTP → 服务端落库）');
  const dirB = mkdtempSync(path.join(os.tmpdir(), 'scada3d-smoke-b-'));
  const outboxPath = path.join(dirB, 'gateway-outbox.sqlite');
  const runtimeB = createRuntime({
    env: { ...baseEnv, PIPELINE_STORAGE_DIR: dirB, NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    overrides: {
      source: { mode: 'http' },
      alarm: { autoSimulate: false, injectRatePerDevice: 0 },
      push: { telemetryHz: 1, metricsHz: 1, heartbeatMs: 5000, replayBufferSize: 50 },
    },
    port: 0,
    host: '127.0.0.1',
    disablePruneTimer: true,
  });
  try {
    const info = await runtimeB.start();
    const baseUrl = `http://127.0.0.1:${info.port}`;
    let bootB = await getData(baseUrl, '/api/bootstrap');
    check('http 模式：不伪造遥测（空数组 + synthetic=false），link.mode=http', bootB.mode === 'http' && bootB.telemetry.synthetic === false && bootB.telemetry.cranes.length === 0, `mode=${bootB.mode} synthetic=${bootB.telemetry.synthetic} cranes=${bootB.telemetry.cranes.length}`);

    const gatewayArgs = [
      '--import',
      'tsx',
      'gateway/index.ts',
      '--simulate',
      '--duration',
      '8',
      '--backend',
      baseUrl,
      '--token',
      TOKEN,
      '--outbox',
      outboxPath,
      '--simulate-interval',
      '500',
    ];
    const gateway = spawn(process.execPath, gatewayArgs, {
      cwd: rootDir,
      env: { ...process.env, LOG_LEVEL: 'info' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    gateway.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    gateway.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exitCode = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        try {
          gateway.kill();
        } catch {
          /* ignore */
        }
        resolve(null);
      }, 30_000);
      gateway.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      gateway.once('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    check('gateway --simulate 正常退出（exit 0）', exitCode === 0, `exit=${exitCode}${exitCode !== 0 ? ` stderr=${stderr.slice(-300)}` : ''}`);
    if (exitCode !== 0) console.error(stdout.slice(-1500));

    const all = await getData<any[]>(baseUrl, '/api/alarms?status=all&limit=100');
    const s7 = all.filter((a) => a.source === 's7');
    const raised = s7.filter((a) => a.status !== 'cleared');
    const cleared = s7.filter((a) => a.status === 'cleared');
    check('gateway 事件已入库并经 devices.yaml 富化', s7.length >= 3 && cleared.length >= 1 && raised.length >= 1 && s7.every((a) => typeof a.label === 'string' && a.label.length > 0 && a.deviceName !== a.deviceId && a.severity), `总实例=${s7.length}（active=${raised.length}, cleared=${cleared.length}） 例: ${s7[0]?.deviceId}/${s7[0]?.code} → ${s7[0]?.label}（${s7[0]?.deviceName}）`);
    check('gateway 事件带 source=s7 且原始标签未出现 ALM-（profile 映射成功）', s7.every((a) => !String(a.code).startsWith('ALM-')), `code 示例=${[...new Set(s7.map((a) => a.code))].slice(0, 5).join(',')}`);
    const uploadMatch = /本次已上传 (\d+) 条/.exec(stdout);
    const uploadedCount = uploadMatch ? Number(uploadMatch[1]) : 0;
    check('outbox 全部上传并清空（上传数≥4，退出时待发 0）', uploadedCount >= 4 && /outbox 待发 0 条/.test(stdout), `本次已上传=${uploadedCount} 条 · ${/outbox 待发 \d+ 条/.exec(stdout)?.[0] ?? '未找到摘要'}`);
    let pendingRows = -1;
    if (existsSync(outboxPath)) {
      try {
        const db = new DatabaseSync(outboxPath, { readOnly: true });
        const row = db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number };
        pendingRows = Number(row.n);
        db.close();
      } catch {
        pendingRows = -1;
      }
    }
    check('outbox SQLite 文件无残留待发行', pendingRows === 0, `pending rows=${pendingRows} outbox 文件存在=${existsSync(outboxPath)}`);
    const healthB = await getData(baseUrl, '/api/health');
    check('http 模式健康检查与事件计数', healthB.mode === 'http' && healthB.linkConnected === true, `mode=${healthB.mode} seq=${healthB.seq} wsClients=${healthB.wsClients} configVersion=${healthB.configVersion}`);

    // 可选：每台已登记 PLC 点位地址校验（dry-run 摘要的核心断言）
    bootB = await getData(baseUrl, '/api/bootstrap');
    check('gateway 模拟事件来源设备均在 devices.yaml 内（标签富化）', s7.every((a) => bootB.devices.some((d: any) => d.id === a.deviceId)), `设备=${[...new Set(s7.map((a) => a.deviceId))].join(',')}`);
  } finally {
    await runtimeB.stop();
    cleanDir(dirB);
  }

  /* =============================== 汇总 =============================== */
  const failed = checks.filter((c) => !c.ok);
  console.log('\n==============================================================================');
  console.log(`  冒烟结果：${checks.length - failed.length}/${checks.length} 项通过${failed.length > 0 ? `，${failed.length} 项失败` : ' ✓'}`);
  for (const item of failed) console.log(`  ✗ ${item.name} — ${item.detail}`);
  console.log('==============================================================================');
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
    // 留出 stdout flush 时间后退出（避免子进程/未 unref 句柄拖延）
    setTimeout(() => process.exit(code), 150).unref?.();
  })
  .catch((error: unknown) => {
    console.error('smoke 异常：', error);
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 150).unref?.();
  });
