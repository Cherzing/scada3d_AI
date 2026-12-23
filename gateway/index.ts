/**
 * 恒安重庆三期 · S7 边缘网关
 * ---------------------------------------------------------------------------
 * 启动：
 *   npx tsx gateway/index.ts                 # 读取 config/plcs.yaml，连接 Siemens S7（nodes7）
 *   npx tsx gateway/index.ts --dry-run       # 仅校验配置并打印摘要（不连 PLC、不写 outbox、不上传）
 *   npx tsx gateway/index.ts --simulate      # 不连 PLC，用内存模拟读数验证 去抖→边沿→outbox→HTTP 上传
 *   npx tsx gateway/index.ts --simulate --duration 12
 *
 * 工作方式：
 *  1. 每台 PLC 一个轮询循环：按 plc.pollMs 合并读取该 PLC 下所有点位（alarmFlag / alarmCode / heartbeat 等）；
 *  2. EdgeEngine：alarmFlag 连续 debouncePolls 次一致才确认边沿；alarmCode 优先映射 profile.s7Value/code，
 *     未知则 ALM-<value>；心跳超时 / PLC 通信失败（连续 failThreshold 次）→ 每台设备 LINK-001；
 *  3. 每个事件先写本地 SQLite outbox（持久化 edgeSeq 与设备当前状态），再由 OutboxUploader 批量 POST
 *     到后端 /api/ingest/events（x-edge-token）；失败按指数退避自动重试；服务端 200 后才删除；
 *  4. 重启：续传 outbox（未确认事件）；恢复 edgeSeq 与设备状态；对仍未恢复的故障重新发送 raised
 *     （新 eventId，服务端同码合并 repeatCount；若服务端数据丢失可重建实例——消除重启基线盲区）；
 *  5. SIGINT/SIGTERM：停止轮询 → 尽力做最后一次 flush（≤2.5s）→ 关闭 outbox（未发送事件保留待下次续传）。
 *
 * 注意：nodes7 0.3.18 的实际连接 API 是 `initiateConnection(options, cb)`（见 node_modules/nodes7/nodeS7.js），
 * 不是 `init()`；地址需为 nodes7 原生写法（DB120,X0.0 / W2 / D4 / B0），配置里的 DBX/DBW/DBD/DBB 会在
 * gateway/s7-reader.ts 自动翻译。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { PlcConfig } from '../shared/protocol.js';
import {
  collectConfigWarnings,
  ConfigError,
  describeError,
  findProjectRoot,
  loadConfig,
  type LoadedConfig,
} from '../server/config.js';
import { createLogger, type Logger } from '../server/logger.js';
import {
  EdgeEngine,
  LINK_LOSS_CODE,
  OutboxStore,
  OutboxUploader,
  type EdgeEvent,
  type EdgeLogger,
} from './edge-state.js';
import { S7Reader, buildTagPlan, readingsFromValues, type TagPlan } from './s7-reader.js';
import { SimulatedS7Source } from './sim-reader.js';

const logger = createLogger('gateway');

const HELP = `
恒安重庆三期 · S7 边缘网关

用法：
  npx tsx gateway/index.ts [选项]

选项：
  --dry-run                      仅校验配置、点位地址并打印摘要（不连接 PLC、不写 outbox、不上传）
  --simulate                     不连接 PLC，使用内存模拟读数验证完整上传链路（可配合 --duration）
  --config-dir <dir>             配置目录（默认 <项目根>/config；也可用 PIPELINE_CONFIG_DIR）
  --backend <url>                后端地址（默认 pipeline.server.publicUrl，否则 http://127.0.0.1:<port>；env GATEWAY_BACKEND）
  --token <token>                x-edge-token（默认 pipeline.source.edgeToken / env EDGE_TOKEN；env GATEWAY_TOKEN）
  --outbox <path>                outbox SQLite 路径（默认 <项目根>/data/runtime/gateway-outbox.sqlite；env GATEWAY_OUTBOX）
  --debounce-polls <n>           边沿去抖：连续多少次轮询一致才确认（默认 2；env GATEWAY_DEBOUNCE_POLLS）
  --heartbeat-timeout-ms <ms>    心跳点位超时判定 LINK-001（默认 3000；env GATEWAY_HEARTBEAT_TIMEOUT_MS）
  --fail-threshold <n>           PLC 连续读取失败多少次判定通信丢失、产生 LINK-001（默认 3；env GATEWAY_FAIL_THRESHOLD）
  --backoff-base-ms <ms>         失败重连退避基数（默认 500；env GATEWAY_BACKOFF_BASE_MS）
  --backoff-max-ms <ms>          失败重连退避上限（默认 30000；env GATEWAY_BACKOFF_MAX_MS）
  --simulate-interval <ms>       --simulate 的轮询间隔（默认 800）
  --duration <seconds>           运行指定秒数后优雅退出（smoke/验收用；不填则常驻）
  --help, -h                     显示本帮助

示例：
  npm run gateway -- --dry-run
  npm run gateway -- --simulate --duration 12 --backend http://127.0.0.1:8787
  EDGE_TOKEN=xxx npm run gateway
`;

/* -------------------------------------------------------------------------- */
/*                                   CLI 解析                                 */
/* -------------------------------------------------------------------------- */

interface GatewayCli {
  dryRun: boolean;
  simulate: boolean;
  configDir?: string;
  backend?: string;
  token?: string;
  outbox?: string;
  debouncePolls: number;
  heartbeatTimeoutMs: number;
  failThreshold: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  simulateIntervalMs: number;
  durationSeconds: number | null;
}

class CliError extends Error {}

function intOption(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new CliError(`参数 ${name} 必须为 ${min}..${max} 的整数，实际为 "${value}"`);
  }
  return num;
}

function envInt(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new CliError(`环境变量 ${key} 必须为 ${min}..${max} 的整数，实际为 "${raw}"`);
  }
  return num;
}

function parseCli(argv: string[], env: NodeJS.ProcessEnv): { help: boolean; cli: GatewayCli } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        'dry-run': { type: 'boolean' },
        simulate: { type: 'boolean' },
        'config-dir': { type: 'string' },
        backend: { type: 'string' },
        token: { type: 'string' },
        outbox: { type: 'string' },
        'debounce-polls': { type: 'string' },
        'heartbeat-timeout-ms': { type: 'string' },
        'fail-threshold': { type: 'string' },
        'backoff-base-ms': { type: 'string' },
        'backoff-max-ms': { type: 'string' },
        'simulate-interval': { type: 'string' },
        duration: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new CliError(describeError(error));
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  if (v.help === true) return { help: true, cli: undefined as unknown as GatewayCli };
  const durationRaw = v.duration as string | undefined;
  let durationSeconds: number | null = null;
  if (durationRaw !== undefined) {
    const seconds = Number(durationRaw);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) {
      throw new CliError(`--duration 必须为大于 0 的秒数（≤86400），实际为 "${durationRaw}"`);
    }
    durationSeconds = seconds;
  }
  const cli: GatewayCli = {
    dryRun: v['dry-run'] === true,
    simulate: v.simulate === true,
    configDir: v['config-dir'] as string | undefined,
    backend: (v.backend as string | undefined) ?? (env.GATEWAY_BACKEND || undefined),
    token: (v.token as string | undefined) ?? (env.GATEWAY_TOKEN || undefined),
    outbox: (v.outbox as string | undefined) ?? (env.GATEWAY_OUTBOX || undefined),
    debouncePolls: intOption(
      (v['debounce-polls'] as string | undefined) ?? env.GATEWAY_DEBOUNCE_POLLS,
      envInt(env, 'GATEWAY_DEBOUNCE_POLLS', 2, 1, 100),
      '--debounce-polls',
      1,
      100,
    ),
    heartbeatTimeoutMs: intOption(
      (v['heartbeat-timeout-ms'] as string | undefined) ?? env.GATEWAY_HEARTBEAT_TIMEOUT_MS,
      envInt(env, 'GATEWAY_HEARTBEAT_TIMEOUT_MS', 3000, 100, 600_000),
      '--heartbeat-timeout-ms',
      100,
      600_000,
    ),
    failThreshold: intOption(
      (v['fail-threshold'] as string | undefined) ?? env.GATEWAY_FAIL_THRESHOLD,
      envInt(env, 'GATEWAY_FAIL_THRESHOLD', 3, 1, 100),
      '--fail-threshold',
      1,
      100,
    ),
    backoffBaseMs: intOption(
      (v['backoff-base-ms'] as string | undefined) ?? env.GATEWAY_BACKOFF_BASE_MS,
      envInt(env, 'GATEWAY_BACKOFF_BASE_MS', 500, 50, 60_000),
      '--backoff-base-ms',
      50,
      60_000,
    ),
    backoffMaxMs: intOption(
      (v['backoff-max-ms'] as string | undefined) ?? env.GATEWAY_BACKOFF_MAX_MS,
      envInt(env, 'GATEWAY_BACKOFF_MAX_MS', 30_000, 100, 600_000),
      '--backoff-max-ms',
      100,
      600_000,
    ),
    simulateIntervalMs: intOption(v['simulate-interval'] as string | undefined, 800, '--simulate-interval', 50, 60_000),
    durationSeconds,
  };
  if (cli.backoffMaxMs < cli.backoffBaseMs) throw new CliError('--backoff-max-ms 不能小于 --backoff-base-ms');
  return { help: false, cli };
}

/* -------------------------------------------------------------------------- */
/*                               dry-run 摘要                                 */
/* -------------------------------------------------------------------------- */

function maskToken(token: string): string {
  if (token.length <= 6) return '***';
  return `${token.slice(0, 4)}…${token.slice(-2)}（长度 ${token.length}）`;
}

function resolveBackendUrl(cfg: LoadedConfig, cli: GatewayCli): string {
  const candidate = cli.backend ?? cfg.pipeline.server.publicUrl ?? `http://127.0.0.1:${cfg.pipeline.server.port}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    return candidate.replace(/\/+$/, '');
  } catch {
    throw new CliError(`--backend/backend URL 非法: ${candidate}`);
  }
}

function resolveOutboxPath(cfg: LoadedConfig, cli: GatewayCli): string {
  if (cli.outbox) return path.isAbsolute(cli.outbox) ? cli.outbox : path.resolve(process.cwd(), cli.outbox);
  return path.join(cfg.rootDir, 'data', 'runtime', 'gateway-outbox.sqlite');
}

function buildPlans(cfg: LoadedConfig): Map<string, TagPlan> {
  const plans = new Map<string, TagPlan>();
  for (const plc of cfg.plcs.plcs) plans.set(plc.id, buildTagPlan(plc));
  return plans;
}

interface DryRunSummary {
  ok: boolean;
  lines: string[];
  errorCount: number;
}

function dryRunSummary(cfg: LoadedConfig, cli: GatewayCli, plans: Map<string, TagPlan>): DryRunSummary {
  const lines: string[] = [];
  const push = (line = ''): void => {
    lines.push(line);
  };
  const backend = resolveBackendUrl(cfg, cli);
  const outboxPath = resolveOutboxPath(cfg, cli);
  const token = cli.token ?? cfg.pipeline.source.edgeToken;
  let errorCount = 0;
  const configuredDeviceIds = new Set(cfg.devices.devices.map((d) => d.id));

  push('==============================================================================');
  push('  恒安重庆三期 · S7 边缘网关  [dry-run]  仅校验配置，不连接 PLC / 不写 outbox / 不上传');
  push('==============================================================================');
  push(`  项目根目录    : ${cfg.rootDir}`);
  push(`  配置目录      : ${cfg.configDir}（configVersion=${cfg.configVersion}）`);
  push(`  后端地址      : ${backend}`);
  push(`  接入令牌      : ${maskToken(token)}${token.includes('change-me') ? '  ⚠ 默认占位值，上线前请修改' : ''}`);
  push(`  outbox 路径   : ${outboxPath}`);
  push(`  PLC 数量      : ${cfg.plcs.plcs.length}   设备点位: ${cfg.plcs.plcs.flatMap((p) => p.devices).length}   告警字典 profile: ${Object.keys(cfg.devices.alarmProfiles).length}`);
  push(
    `  边缘参数      : debouncePolls=${cli.debouncePolls}  heartbeatTimeoutMs=${cli.heartbeatTimeoutMs}  failThreshold=${cli.failThreshold}  backoff=${cli.backoffBaseMs}..${cli.backoffMaxMs}ms${cli.simulate ? `  simulateInterval=${cli.simulateIntervalMs}ms` : ''}`,
  );
  push('');
  push('  [PLC / 点位地址翻译（配置 → nodes7 原生）]');
  for (const plc of cfg.plcs.plcs) {
    const plan = plans.get(plc.id)!;
    const timeoutMs = plc.timeoutMs ?? 5000;
    push(
      `  - ${plc.id}  ${plc.host}:102  rack=${plc.rack} slot=${plc.slot}  pollMs=${plc.pollMs}  timeoutMs=${timeoutMs}  devices=${plc.devices.length}  tags=${plan.entries.length}`,
    );
    for (const entry of plan.entries.slice(0, 3)) {
      push(`      ${entry.key.padEnd(22)} ${entry.rawAddress.padEnd(18)} → ${entry.address}`);
    }
    if (plan.entries.length > 3) push(`      … 其余 ${plan.entries.length - 3} 个点位已校验`);
    for (const error of plan.errors) {
      errorCount += 1;
      push(`      ✗ ${error.deviceId}.${error.tag} = ${error.address} → ${error.error}`);
    }
    if (plan.entries.length === 0 && plan.errors.length === 0) push('      ⚠ 该 PLC 没有任何有效点位（不会参与轮询）');
  }
  push('');
  const warnings = collectConfigWarnings(cfg);
  if (warnings.length > 0) {
    push('  [配置提示（非致命）]');
    for (const warning of warnings) push(`  ⚠ [${warning.code}] ${warning.message}`);
    push('');
  }
  for (const plc of cfg.plcs.plcs) {
    for (const d of plc.devices) {
      if (!configuredDeviceIds.has(d.id) && !warnings.some((w) => w.message.includes(d.id))) {
        push(`  ⚠ plcs.yaml 中 ${plc.id}/${d.id} 未在 devices.yaml 登记（服务端会使用兜底标签 ALM-*）`);
      }
    }
  }
  const totalTags = [...plans.values()].reduce((sum, p) => sum + p.entries.length, 0);
  push('  [结论]');
  if (errorCount === 0) {
    push(`  ✓ 配置校验通过：${cfg.plcs.plcs.length} 台 PLC / ${totalTags} 个点位地址有效。`);
    push(`  下一步：去掉 --dry-run 启动真实采集（或加 --simulate 验证上传链路）。`);
  } else {
    push(`  ✗ 配置校验失败：${errorCount} 个点位地址非法，请修正 config/plcs.yaml 后重试。`);
  }
  push('==============================================================================');
  for (const line of lines) console.log(line);
  return { ok: errorCount === 0, lines, errorCount };
}

/* -------------------------------------------------------------------------- */
/*                               运行时辅助                                   */
/* -------------------------------------------------------------------------- */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function eventLine(event: EdgeEvent): string {
  const value = event.value === undefined ? '' : ` value=${String(event.value)}`;
  return `${event.state === 'raised' ? 'RAISED ' : 'CLEARED'} ${event.deviceId}/${event.code}  edgeSeq=${event.edgeSeq}${value}  eventId=${event.eventId}`;
}

async function runGateway(cfg: LoadedConfig, cli: GatewayCli, plans: Map<string, TagPlan>): Promise<number> {
  const backend = resolveBackendUrl(cfg, cli);
  const outboxPath = resolveOutboxPath(cfg, cli);
  const token = cli.token ?? cfg.pipeline.source.edgeToken;
  if (!token) {
    logger.error('缺少 edgeToken（pipeline.source.edgeToken / --token / EDGE_TOKEN）');
    return 1;
  }
  if (token.includes('change-me')) {
    logger.warn('edgeToken 仍是仓库演示值；现场上线前务必轮换为专用强随机值！');
  }

  // 入口再次校验：存在非法地址直接失败，避免带病连接。
  for (const [plcId, plan] of plans) {
    if (plan.errors.length > 0) {
      for (const error of plan.errors) logger.error(`[${plcId}] 点位地址非法 ${error.deviceId}.${error.tag}=${error.address}: ${error.error}`);
      return 1;
    }
  }

  let store: OutboxStore;
  try {
    store = new OutboxStore(outboxPath);
  } catch (error) {
    logger.error(`打开 outbox 数据库失败（${outboxPath}）: ${describeError(error)}`);
    return 1;
  }

  const engineLogger: EdgeLogger = logger.child('engine');
  const engine = new EdgeEngine({
    store,
    plcs: cfg.plcs,
    devices: cfg.devices,
    debouncePolls: cli.debouncePolls,
    heartbeatTimeoutMs: cli.heartbeatTimeoutMs,
    logger: engineLogger,
  });
  const uploader = new OutboxUploader({
    store,
    backendUrl: backend,
    token,
    logger: logger.child('uploader'),
    intervalMs: 500,
    baseBackoffMs: cli.backoffBaseMs,
    maxBackoffMs: cli.backoffMaxMs,
  });

  let stopping = false;
  let resolveStop: (() => void) | null = null;
  const stopPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });
  const requestStop = (reason: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info(`收到停止信号（${reason}），停止轮询并做最后收尾…`);
    resolveStop?.();
  };
  const onSigint = (): void => requestStop('SIGINT');
  const onSigterm = (): void => requestStop('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  let durationTimer: NodeJS.Timeout | null = null;
  if (cli.durationSeconds !== null) {
    durationTimer = setTimeout(() => requestStop(`--duration ${cli.durationSeconds}s`), cli.durationSeconds * 1000);
    durationTimer.unref?.();
  }

  const sleepInterruptible = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!stopping && Date.now() < deadline) {
      await sleep(Math.min(50, Math.max(1, deadline - Date.now())));
    }
  };

  const publishEvents = (events: EdgeEvent[], source: string): void => {
    for (const event of events) logger.info(`[${source}] 事件 ${eventLine(event)}`);
  };

  // 启动摘要
  logger.info('==============================================================================');
  logger.info(`  恒安重庆三期 · S7 边缘网关已启动（${cli.simulate ? 'SIMULATE 模拟采集' : 'S7 真实采集'}）`);
  logger.info(`  后端: ${backend}   token: ${maskToken(token)}`);
  logger.info(`  outbox: ${outboxPath}（启动时待发 ${store.pendingCount()} 条）  edgeSeq=${engine.edgeSeq}`);
  logger.info(`  PLCS: ${cfg.plcs.plcs.length} 台 / ${[...plans.values()].reduce((n, p) => n + p.entries.length, 0)} 点位；debouncePolls=${cli.debouncePolls} heartbeatTimeoutMs=${cli.heartbeatTimeoutMs} failThreshold=${cli.failThreshold}`);
  if (!cli.simulate && cfg.pipeline.source.mode !== 'http') {
    logger.warn(`后端当前 source.mode=${cfg.pipeline.source.mode}；若后端非 http 模式，请确认其 /api/ingest/events 仍会接收网关事件`);
  }
  logger.info('==============================================================================');

  uploader.start();
  const readers: S7Reader[] = [];
  let runPromise: Promise<void> | null = null;
  let finalFlush: { sent: number; failed: boolean } = { sent: 0, failed: false };

  try {
    // 重启基线：对持久化状态中仍未恢复的故障发送 raised（新 eventId）→ 服务端合并/重建实例。
    const startupEvents = engine.reassertOnStartup(Date.now());
    if (startupEvents.length > 0) {
      publishEvents(startupEvents, '启动基线重声明');
      uploader.kick();
    }

    if (cli.simulate) {
      // ---------------- --simulate：内存模拟读数 ----------------
      const source = new SimulatedS7Source({ plcs: cfg.plcs, devices: cfg.devices });
      logger.info(`--simulate：每 ${cli.simulateIntervalMs}ms 模拟一次轮询（不连接 PLC）；首条模拟告警约 1~2 个周期后出现`);
      runPromise = (async () => {
        while (!stopping) {
          const tickStarted = Date.now();
          const now = tickStarted;
          const readings = source.next(now);
          const events = [...engine.ingestReadings(readings, now), ...engine.evaluateLinks(now)];
          if (events.length > 0) {
            publishEvents(events, '模拟采集');
            uploader.kick();
          }
          const elapsed = Date.now() - tickStarted;
          await sleepInterruptible(Math.max(5, cli.simulateIntervalMs - elapsed));
        }
      })();
      await Promise.race([runPromise, stopPromise]);
      await runPromise.catch((error) => logger.error('模拟采集循环异常', describeError(error)));
    } else {
      // ---------------- 真实 S7 采集 ----------------
      const loops: Array<Promise<void>> = [];
      for (const plc of cfg.plcs.plcs) {
        const plan = plans.get(plc.id)!;
        if (plan.entries.length === 0) {
          logger.warn(`[${plc.id}] 没有可读点位，跳过该 PLC`);
          continue;
        }
        let reader: S7Reader;
        try {
          reader = new S7Reader({ plc, logger: logger.child(`plc:${plc.id}`), timeoutMs: plc.timeoutMs ?? 5000 });
        } catch (error) {
          logger.error(`[${plc.id}] 初始化失败: ${describeError(error)}`);
          return 1;
        }
        readers.push(reader);
        loops.push(plcLoop(plc, reader));
      }
      logger.info(`已启动 ${loops.length} 个 PLC 轮询循环（${readers.map((r) => `${r.plc.id}:${r.tagCount}点`).join(', ')}）`);
      runPromise = Promise.allSettled(loops).then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') logger.error('PLC 轮询循环异常退出', describeError(result.reason));
        }
      });
      await Promise.race([runPromise, stopPromise]);
      // 停止：drop 连接，让在途 read 尽快返回；最多再等约 2s。
      for (const reader of readers) reader.drop();
      await Promise.race([runPromise, sleep(2000)]);
    }
  } finally {
    stopping = true;
    for (const reader of readers) reader.drop();
    if (durationTimer) clearTimeout(durationTimer);
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    // 尽力做最后一次上传（未成功的事件保留在 outbox，下次启动续传）。
    try {
      if (uploader.pending() > 0) {
        const flushPromise = uploader.flush();
        finalFlush = await Promise.race([
          flushPromise,
          sleep(2500).then(() => ({ sent: 0, failed: true })),
        ]);
        logger.info(`退出前最后上传: sent=${finalFlush.sent} failed=${finalFlush.failed}，剩余待发 ${uploader.pending()} 条（已持久化，下次启动续传）`);
      }
    } catch (error) {
      logger.warn('退出前最后上传异常（事件保留在 outbox）', describeError(error));
    }
    await uploader.stop();
    const stats = uploader.stats;
    logger.info(
      `网关退出摘要：outbox 待发 ${uploader.pending()} 条 · 本次已上传 ${stats.sent} 条（批 ${stats.batches}，重复 ${stats.duplicates}）· 失败 ${stats.failed} 次 · edgeSeq=${engine.edgeSeq} · 活动故障 ${engine.pendingFaults().length} 台`,
    );
    try {
      store.close();
    } catch (error) {
      logger.warn('关闭 outbox 数据库异常', describeError(error));
    }
  }

  /**
   * 单台 PLC 轮询循环：
   *  连接（失败退避）→ 合并读取（超时/质量不良视为失败）→ 失败计数达到阈值判定通信丢失（LINK-001）
   *  → 成功后恢复（LINK-001 cleared）→ 按 pollMs 节奏下一次读取。
   */
  async function plcLoop(plc: PlcConfig, reader: S7Reader): Promise<void> {
    const pollMs = Math.max(20, plc.pollMs);
    let everConnected = false;
    let failCount = 0;
    let attempt = 0;
    let down = false;
    let lastFailureLogAt = 0;
    while (!stopping) {
      const startedAt = Date.now();
      try {
        if (!reader.connected) await reader.connect();
        if (stopping) break;
        const values = await reader.readAll();
        if (stopping) break;
        const now = Date.now();
        if (!everConnected) {
          everConnected = true;
          logger.info(`[${plc.id}] 已连接 ${plc.host}:102（${reader.tagCount} 个点位），开始按 ${pollMs}ms 轮询`);
        }
        // 通信恢复：先清除 PLC 级 LINK-001（随后本轮读数重新判定）
        if (down) {
          down = false;
          const recovered = engine.setPlcDown(plc.id, false, now);
          if (recovered.length > 0) {
            publishEvents(recovered, `${plc.id} 通信恢复`);
            uploader.kick();
          }
          logger.info(`[${plc.id}] PLC 通信恢复（连续失败计数清零）`);
        }
        failCount = 0;
        attempt = 0;
        lastFailureLogAt = 0;
        const readings = readingsFromValues(plc, values);
        const events = [...engine.ingestReadings(readings, now), ...engine.evaluateLinks(now)];
        if (events.length > 0) {
          publishEvents(events, plc.id);
          uploader.kick();
        }
        const elapsed = Date.now() - startedAt;
        await sleepInterruptible(Math.max(5, pollMs - elapsed));
      } catch (error) {
        if (stopping) break;
        failCount += 1;
        attempt += 1;
        const message = describeError(error);
        // 失败后丢弃连接，下一轮重新建立（指数退避）。
        reader.drop();
        if (lastFailureLogAt === 0 || Date.now() - lastFailureLogAt >= 10_000) {
          lastFailureLogAt = Date.now();
          logger.warn(`[${plc.id}] 轮询失败（连续 ${failCount} 次，第 ${attempt} 次重试）: ${message}`);
        }
        if (!down && failCount >= cli.failThreshold) {
          down = true;
          const now = Date.now();
          const lost = engine.setPlcDown(plc.id, true, now);
          logger.warn(`[${plc.id}] 连续 ${failCount} 次读取失败 → 判定 PLC 通信丢失，${lost.length} 台设备触发 ${LINK_LOSS_CODE}`);
          if (lost.length > 0) {
            publishEvents(lost, `${plc.id} 通信丢失`);
            uploader.kick();
          }
        }
        const delay = Math.min(cli.backoffMaxMs, cli.backoffBaseMs * 2 ** Math.min(attempt - 1, 8)) + Math.floor(Math.random() * 200);
        await sleepInterruptible(delay);
      }
    }
    reader.drop();
  }

  return 0;
}

/* -------------------------------------------------------------------------- */
/*                                  入口                                      */
/* -------------------------------------------------------------------------- */

function isMainModule(): boolean {
  try {
    return path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

export async function main(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let help: boolean;
  let cli: GatewayCli;
  try {
    const parsed = parseCli(argv, env);
    help = parsed.help;
    cli = parsed.cli;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`参数错误：${error.message}\n\n${HELP}`);
      return 2;
    }
    throw error;
  }
  if (help) {
    console.log(HELP);
    return 0;
  }

  let cfg: LoadedConfig;
  let plans: Map<string, TagPlan>;
  try {
    cfg = loadConfig({
      configDir: cli.configDir ? path.resolve(process.cwd(), cli.configDir) : undefined,
      env,
    });
    plans = buildPlans(cfg);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`[gateway] 配置校验失败：${error.message}`);
      return 1;
    }
    console.error(`[gateway] 加载配置失败：${describeError(error)}`);
    return 1;
  }

  if (cli.dryRun) {
    const summary = dryRunSummary(cfg, cli, plans);
    return summary.ok ? 0 : 1;
  }

  try {
    return await runGateway(cfg, cli, plans);
  } catch (error) {
    logger.error('网关运行异常', error instanceof Error ? (error.stack ?? error.message) : String(error));
    return 1;
  }
}

if (isMainModule()) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error('[gateway] 致命错误：', error);
      process.exitCode = 1;
    });
}

export type { Logger };
