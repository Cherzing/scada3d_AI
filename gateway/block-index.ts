/**
 * 恒安重庆三期 · S7 整块采集网关（config/io.yaml）
 * ---------------------------------------------------------------------------
 * 与旧 gateway/index.ts（逐点位标签，config/plcs.yaml）并行、互不影响。
 *
 * 启动：
 *   npx tsx gateway/block-index.ts --dry-run      # 只校验 io.yaml、打印摘要（不连 PLC、不写 outbox）
 *   npx tsx gateway/block-index.ts --observe      # 只读探针：连接 PLC、打印原始字段，不发告警/状态
 *   npx tsx gateway/block-index.ts                # 真实采集：状态推送 + 告警事件（outbox）
 *
 * 数据流：
 *   每台 PLC 每 pollMs 读 1 个 DB 整块（堆垛机 DB1000 238B；输送机 DB7000 832/704/768B）
 *     → shared/s7-block 解码 → StackerState / ConveyorState
 *     → 状态：cranes（堆垛机位置/状态）+ conveyors（CP32/33/34 整线告警）+ 原始 states
 *             POST {backend}/api/ingest/state（x-edge-token；可丢快照，下一轮纠正）
 *     → 告警：isException / isAbnormal → EdgeEngine（去抖/边沿/换码）→ SQLite outbox
 *             → OutboxUploader → POST {backend}/api/ingest/events（at-least-once）
 *   链路丢失：连续 failThreshold 次读取失败 → engine.setPlcDown(plcId, true) → 该 PLC 下设备 LINK-001；
 *             恢复后 setPlcDown(false) 并重新按 flag 判定。
 *
 * 现场约定（2026-12-26 用户确认）：
 *   - 堆垛机 12 台各自一台 PLC：UL01–UL12 → 172.16.15.11 … .121；DB1000；每台 238B。
 *   - 输送机 3 台 PLC：CP32/CP33/CP34（plcName=PL32/33/34）→ 172.16.13.51/.101/.151；DB7000；
 *     每台 64B；共 36 台（P32 13 / P33 11 / P34 12），全部 3F。
 *   - 告警粒度：任一 P/R 设备 isAbnormal → 整条 CP32/CP33/CP34 报红（整线告警）。
 *   - 输送机 deviceMode/deviceStatus/motorDriver 字典、abnormalCode 故障码表、abnormalDesc 语义
 *     现场暂未提供：只透传原值；告警码用 CONV-<raw> 兜底；不推导运行态。
 *   - 只读，不写 PLC。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ConveyorState, CraneTelemetry, FloorId, StackerState } from '../shared/protocol.js';
import {
  CONVEYOR_FIELDS,
  STACKER_FIELDS,
  decodeConveyorDevice,
  decodeStackerDevice,
  labelOf,
  STACKER_DEVICE_MODE_LABEL,
  STACKER_DEVICE_STATUS_LABEL,
} from '../shared/s7-block.js';
import {
  conveyorLineOf,
  conveyorsFromStates,
  fallbackCraneGeometry,
  stackerToCraneTelemetry,
  type ConveyorLineId,
  type StackerGeometry,
} from '../shared/s7-map.js';
import { findProjectRoot, loadConfig, type LoadedConfig } from '../server/config.js';
import { createLogger, type Logger } from '../server/logger.js';
import {
  EdgeEngine,
  LINK_LOSS_CODE,
  OutboxStore,
  OutboxUploader,
  type EdgeEvent,
  type EdgeLogger,
} from './edge-state.js';
import { BlockS7Reader } from './block-reader.js';
import {
  flattenIoDevices,
  ioSummary,
  ioToPlcsFile,
  loadIoConfig,
  type IoConfig,
  type IoPlcConfig,
  type LoadedIoConfig,
} from './io-config.js';
import type { DeviceReading, NodeS7Instance } from './s7-reader.js';

const logger = createLogger('gateway:blocks');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------------------------------------------------------- */
/*                                   CLI                                      */
/* -------------------------------------------------------------------------- */

interface BlockCli {
  dryRun: boolean;
  observe: boolean;
  configDir?: string;
  backend?: string;
  token?: string;
  outbox?: string;
  debouncePolls?: number;
  failThreshold?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  statePushMs?: number;
  durationSeconds: number | null;
}

class CliError extends Error {}

const HELP = `
恒安重庆三期 · S7 整块采集网关（config/io.yaml；与旧 gateway/index.ts 并行）

用法：
  npx tsx gateway/block-index.ts [选项]

选项：
  --dry-run                  只校验 io.yaml 并打印摘要（不连接 PLC、不写 outbox、不上传）
  --observe                  只读探针：连接 PLC、打印解码后的原始字段（不发告警、不推状态）
  --config-dir <dir>         配置目录（默认 <项目根>/config）
  --backend <url>            后端地址（默认 pipeline.server.publicUrl / http://127.0.0.1:<port>）
  --token <token>            x-edge-token（默认 pipeline.source.edgeToken / env EDGE_TOKEN）
  --outbox <path>            outbox SQLite（默认 <项目根>/data/runtime/gateway-blocks-outbox.sqlite）
  --debounce-polls <n>       告警去抖：同一 (flag,code) 连续多少次轮询才确认（默认 io.defaults.debouncePolls=2）
  --fail-threshold <n>       PLC 连续失败多少次判定通信丢失 → LINK-001（默认 io.defaults.failThreshold=3）
  --backoff-base-ms <ms>     失败重连退避基数（默认 io.defaults.backoffBaseMs=500）
  --backoff-max-ms <ms>      失败重连退避上限（默认 io.defaults.backoffMaxMs=30000）
  --state-push-ms <ms>       状态推送最小间隔（默认 io.defaults.statePushMs=500；变化时立即推）
  --duration <seconds>       运行指定秒数后优雅退出（验收用）
  --help, -h                 显示本帮助

示例：
  npm run gateway:blocks -- --dry-run
  npm run gateway:blocks -- --observe --duration 60
  EDGE_TOKEN=xxx npm run gateway:blocks
`;

function intOption(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new CliError(`参数 ${name} 必须为 ${min}..${max} 的整数，实际为 "${value}"`);
  }
  return num;
}

function parseCli(argv: string[], env: NodeJS.ProcessEnv): { help: boolean; cli: BlockCli } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        'dry-run': { type: 'boolean' },
        observe: { type: 'boolean' },
        'config-dir': { type: 'string' },
        backend: { type: 'string' },
        token: { type: 'string' },
        outbox: { type: 'string' },
        'debounce-polls': { type: 'string' },
        'fail-threshold': { type: 'string' },
        'backoff-base-ms': { type: 'string' },
        'backoff-max-ms': { type: 'string' },
        'state-push-ms': { type: 'string' },
        duration: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const str = (key: string): string | undefined => (typeof v[key] === 'string' ? (v[key] as string) : undefined);
  const cli: BlockCli = {
    dryRun: v['dry-run'] === true,
    observe: v.observe === true,
    configDir: str('config-dir') ?? env.BLOCK_CONFIG_DIR,
    backend: str('backend') ?? env.GATEWAY_BACKEND,
    token: str('token') ?? env.GATEWAY_TOKEN,
    outbox: str('outbox') ?? env.GATEWAY_BLOCKS_OUTBOX,
    debouncePolls: str('debounce-polls') !== undefined ? intOption(str('debounce-polls'), 2, '--debounce-polls', 1, 20) : undefined,
    failThreshold: str('fail-threshold') !== undefined ? intOption(str('fail-threshold'), 3, '--fail-threshold', 1, 20) : undefined,
    backoffBaseMs: str('backoff-base-ms') !== undefined ? intOption(str('backoff-base-ms'), 500, '--backoff-base-ms', 50, 60000) : undefined,
    backoffMaxMs: str('backoff-max-ms') !== undefined ? intOption(str('backoff-max-ms'), 30000, '--backoff-max-ms', 100, 600000) : undefined,
    statePushMs: str('state-push-ms') !== undefined ? intOption(str('state-push-ms'), 500, '--state-push-ms', 50, 60000) : undefined,
    durationSeconds: str('duration') !== undefined ? intOption(str('duration'), 60, '--duration', 1, 86400) : null,
  };
  return { help: v.help === true, cli };
}

/* -------------------------------------------------------------------------- */
/*                              解码 / 组装                                   */
/* -------------------------------------------------------------------------- */

export interface DecodedPlcPoll {
  plcId: string;
  kind: 'stacker' | 'conveyor';
  stackerStates: StackerState[];
  conveyorStates: ConveyorState[];
  readings: DeviceReading[];
}

/** 把一台 PLC 的整块字节解码成逐台状态 + 告警读数。 */
export function decodePlcBlock(plc: IoPlcConfig, buf: Uint8Array, nowMs: number, floorOverride?: FloorId): DecodedPlcPoll {
  const ts = new Date(nowMs).toISOString();
  if (plc.kind === 'stacker') {
    if (buf.length < plc.blockBytes) throw new Error(`${plc.id} 块长度不足: ${buf.length} < ${plc.blockBytes}`);
    const stackerStates: StackerState[] = [];
    const readings: DeviceReading[] = [];
    for (const device of plc.devices) {
      const raw = decodeStackerDevice(buf, device.offset);
      const state: StackerState = {
        id: device.id,
        plcId: plc.id,
        ts,
        ...raw,
      };
      stackerStates.push(state);
      readings.push({
        deviceId: device.id,
        flagRaw: raw.isException === true,
        codeRaw: raw.exceptionCode,
      });
    }
    return { plcId: plc.id, kind: 'stacker', stackerStates, conveyorStates: [], readings };
  }
  // 输送机
  const conveyorStates: ConveyorState[] = [];
  const readings: DeviceReading[] = [];
  for (const device of plc.devices) {
    const raw = decodeConveyorDevice(buf, device.offset);
    const line: ConveyorLineId | undefined = conveyorLineOf(device.id) ?? undefined;
    const state: ConveyorState = {
      id: device.id,
      plcId: plc.id,
      ts,
      line,
      floor: floorOverride ?? plc.floor ?? '3F',
      ...raw,
    };
    conveyorStates.push(state);
    readings.push({
      deviceId: device.id,
      flagRaw: raw.isAbnormal === true,
      codeRaw: raw.abnormalCode,
    });
  }
  return { plcId: plc.id, kind: 'conveyor', stackerStates: [], conveyorStates, readings };
}

/** 读取 src/data/site-layout.json 的堆垛机几何（id/aisle/x0/x1）；失败则按 id 兜底。 */
export function loadCraneGeometry(rootDir: string): Map<string, StackerGeometry> {
  const map = new Map<string, StackerGeometry>();
  try {
    const file = path.join(rootDir, 'src', 'data', 'site-layout.json');
    if (existsSync(file)) {
      const layout = JSON.parse(readFileSync(file, 'utf8')) as { cranes?: Array<{ id?: string; aisle?: number; x0?: number; x1?: number }> };
      for (const c of layout.cranes ?? []) {
        if (typeof c.id !== 'string' || typeof c.x0 !== 'number' || typeof c.x1 !== 'number') continue;
        map.set(c.id, { id: c.id, aisle: typeof c.aisle === 'number' ? c.aisle : fallbackCraneGeometry(c.id).aisle, x0: c.x0, x1: c.x1 });
      }
    }
  } catch (error) {
    logger.warn(`读取 site-layout.json 失败，堆垛机几何回退到按 id 推算: ${error instanceof Error ? error.message : String(error)}`);
  }
  return map;
}

export interface StatePayload {
  stackerStates: StackerState[];
  conveyorStates: ConveyorState[];
  cranes: CraneTelemetry[];
  conveyors: ReturnType<typeof conveyorsFromStates>;
  conveyorPhase: number;
  ts: number;
}

export interface BuildStatePayloadOptions {
  geometry: Map<string, StackerGeometry>;
  prevCranes: Map<string, { x: number; atMs: number }>;
  conveyorPhase: number;
}

/**
 * 由逐台原始状态组装状态推送体：原始 states + 派生 cranes（堆垛机位置）+ 楼层/线级 conveyors。
 * 注意：不包含告警事件；告警走 EdgeEngine/outbox。
 */
export function buildStatePayload(
  stackerStates: readonly StackerState[],
  conveyorStates: readonly ConveyorState[],
  nowMs: number,
  options: BuildStatePayloadOptions,
): StatePayload {
  const cranes: CraneTelemetry[] = [];
  for (const state of stackerStates) {
    const geometry = options.geometry.get(state.id) ?? fallbackCraneGeometry(state.id);
    const prev = options.prevCranes.get(state.id);
    const crane = stackerToCraneTelemetry(state, geometry, prev, nowMs);
    cranes.push(crane);
    options.prevCranes.set(state.id, { x: crane.x, atMs: nowMs });
  }
  const conveyors = conveyorsFromStates(conveyorStates, nowMs, options.conveyorPhase);
  return {
    stackerStates: [...stackerStates],
    conveyorStates: [...conveyorStates],
    cranes,
    conveyors,
    conveyorPhase: options.conveyorPhase,
    ts: nowMs,
  };
}

/** 状态签名（忽略 ts），用于判断是否需要立即推送。 */
export function stateSignature(stackerStates: readonly StackerState[], conveyorStates: readonly ConveyorState[]): string {
  const strip = (o: Record<string, unknown>): Record<string, unknown> => {
    const { ts: _ts, ...rest } = o;
    return rest;
  };
  return JSON.stringify({
    s: stackerStates.map((x) => strip(x as unknown as Record<string, unknown>)),
    c: conveyorStates.map((x) => strip(x as unknown as Record<string, unknown>)),
  });
}

/* -------------------------------------------------------------------------- */
/*                              状态推送（HTTP）                               */
/* -------------------------------------------------------------------------- */

export interface StatePushResult {
  ok: boolean;
  status?: number;
  error?: string;
  /** 后端是否真正采纳了状态（source.mode=simulator 时返回 false）。 */
  applied?: boolean;
  /** 后端回报的运行模式（simulator/http/...）。 */
  mode?: string;
}

/** POST 状态快照到 /api/ingest/state（可丢快照；失败只记日志，下一轮重发）。 */
export async function pushState(
  backendUrl: string,
  token: string,
  payload: StatePayload,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2500,
): Promise<StatePushResult> {
  const url = `${backendUrl.replace(/\/+$/, '')}/api/ingest/state`;
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-edge-token': token },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return { ok: false, status: response.status, error: `HTTP ${response.status}: ${text.slice(0, 200)}` };
    }
    const text = await response.text().catch(() => '');
    let applied: boolean | undefined;
    let mode: string | undefined;
    try {
      const body = JSON.parse(text) as { data?: { applied?: unknown; mode?: unknown } };
      if (typeof body.data?.applied === 'boolean') applied = body.data.applied;
      if (typeof body.data?.mode === 'string') mode = body.data.mode;
    } catch {
      /* 非 JSON 响应（代理/旧版后端）不阻断推送 */
    }
    return { ok: true, status: response.status, applied, mode };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/* -------------------------------------------------------------------------- */
/*                                  运行                                      */
/* -------------------------------------------------------------------------- */

export interface BlockGatewayOptions {
  cfg: LoadedConfig;
  io: LoadedIoConfig;
  cli: BlockCli;
  /** 测试注入：创建 reader（默认 new BlockS7Reader）。 */
  readerFactory?: (plc: IoPlcConfig, logger: Logger) => { connect(): Promise<void>; readBlock(): Promise<Uint8Array>; drop(): void; readonly connected: boolean };
  /** 测试注入：fetch 实现。 */
  fetchImpl?: typeof fetch;
  /** 测试注入：不安装 SIGINT/SIGTERM。 */
  installSignals?: boolean;
}

function eventLine(event: EdgeEvent): string {
  const value = event.value === undefined ? '' : ` value=${String(event.value)}`;
  return `${event.state === 'raised' ? 'RAISED ' : 'CLEARED'} ${event.deviceId}/${event.code}  edgeSeq=${event.edgeSeq}${value}  eventId=${event.eventId}`;
}

function maskToken(token: string): string {
  if (token.length <= 8) return '***';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

function resolveBackend(cfg: LoadedConfig, cli: BlockCli): string {
  const env = process.env;
  return (
    cli.backend ??
    env.GATEWAY_BACKEND ??
    cfg.pipeline.server.publicUrl ??
    `http://127.0.0.1:${cfg.pipeline.server.port}`
  );
}

export async function runBlockGateway(options: BlockGatewayOptions): Promise<number> {
  const { cfg, io, cli } = options;
  const config = io.config;
  const backend = resolveBackend(cfg, cli);
  const token = cli.token ?? cfg.pipeline.source.edgeToken;
  const rootDir = cfg.rootDir;
  const outboxPath = cli.outbox ?? path.join(rootDir, 'data', 'runtime', 'gateway-blocks-outbox.sqlite');
  const debouncePolls = cli.debouncePolls ?? config.defaults.debouncePolls;
  const failThreshold = cli.failThreshold ?? config.defaults.failThreshold;
  const backoffBaseMs = cli.backoffBaseMs ?? config.defaults.backoffBaseMs;
  const backoffMaxMs = cli.backoffMaxMs ?? config.defaults.backoffMaxMs;
  const statePushMs = cli.statePushMs ?? config.defaults.statePushMs;
  const fetchImpl = options.fetchImpl ?? fetch;

  // 观察模式：只读探针，不建 outbox、不发告警、不推状态。
  if (cli.observe) {
    return runObserve(config, options);
  }

  if (!token) {
    logger.error('缺少 edgeToken（pipeline.source.edgeToken / --token / EDGE_TOKEN）');
    return 1;
  }
  if (token.includes('change-me')) logger.warn('edgeToken 仍是仓库演示值；现场上线前务必轮换为专用强随机值！');

  let store: OutboxStore;
  try {
    store = new OutboxStore(outboxPath);
  } catch (error) {
    logger.error(`打开 outbox 数据库失败（${outboxPath}）: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const plcsFile = ioToPlcsFile(config);
  const conveyorIds = new Set(
    config.plcs.filter((p) => p.kind === 'conveyor').flatMap((p) => p.devices.map((d) => d.id)),
  );
  const engineLogger: EdgeLogger = logger.child('engine');
  const engine = new EdgeEngine({
    store,
    plcs: plcsFile,
    devices: cfg.devices,
    debouncePolls,
    heartbeatTimeoutMs: 60_000,
    logger: engineLogger,
    // 输送机 abnormalCode 是数字；直接 ALM-<raw> 会与堆垛机 1–128 全局码撞车 → CONV-<raw> 兜底。
    // 堆垛机仍走 profile（stacker 1–128 / stacker_dual 1001–1128）映射。
    fallbackCode: (deviceId, raw) => (conveyorIds.has(deviceId) ? `CONV-${raw}` : undefined),
  });
  const uploader = new OutboxUploader({
    store,
    backendUrl: backend,
    token,
    logger: logger.child('uploader'),
    intervalMs: 500,
    baseBackoffMs: backoffBaseMs,
    maxBackoffMs: backoffMaxMs,
    fetchImpl,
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
  if (options.installSignals !== false) {
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigterm);
  }
  let durationTimer: NodeJS.Timeout | null = null;
  if (cli.durationSeconds !== null) {
    durationTimer = setTimeout(() => requestStop(`--duration ${cli.durationSeconds}s`), cli.durationSeconds * 1000);
    durationTimer.unref?.();
  }

  const sleepInterruptible = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!stopping && Date.now() < deadline) await sleep(Math.min(50, Math.max(1, deadline - Date.now())));
  };

  const geometry = loadCraneGeometry(rootDir);
  const prevCranes = new Map<string, { x: number; atMs: number }>();
  let lastStackerStates: StackerState[] = [];
  let lastConveyorStates: ConveyorState[] = [];
  let lastSignature = '';
  let lastPushAt = 0;
  let lastPushErrorLogAt = 0;
  let statePushOk = 0;
  let statePushFailed = 0;
  let stateInFlight = false;
  let lastNotAppliedLogAt = 0;

  /** 立即尝试推送当前状态（变化/心跳/离线时调用）。 */
  const flushState = (nowMs: number, force = false): void => {
    if (stateInFlight) return;
    const signature = stateSignature(lastStackerStates, lastConveyorStates);
    const changed = signature !== lastSignature;
    if (!force && !changed && nowMs - lastPushAt < statePushMs) return;
    lastSignature = signature;
    lastPushAt = nowMs;
    stateInFlight = true;
    const payload = buildStatePayload(lastStackerStates, lastConveyorStates, nowMs, {
      geometry,
      prevCranes,
      conveyorPhase: 0,
    });
    void pushState(backend, token, payload, fetchImpl)
      .then((result) => {
        if (result.ok) {
          statePushOk += 1;
          lastPushErrorLogAt = 0;
          if (result.applied === false) {
            // 后端仍处于 simulator 等未采纳状态：数据已送达但不会出现在 3D/KPI，必须显式提示。
            if (lastNotAppliedLogAt === 0 || Date.now() - lastNotAppliedLogAt >= 10_000) {
              lastNotAppliedLogAt = Date.now();
              logger.error(
                `状态推送未被后端采纳（后端 mode=${result.mode ?? 'unknown'}，applied=false）：` +
                  `请把后端 config/pipeline.yaml 的 source.mode 改为 http（或设置 PIPELINE_SOURCE_MODE=http）并重启后端，否则堆垛机/输送机不会按 PLC 数据更新`,
              );
            }
          } else {
            lastNotAppliedLogAt = 0;
          }
        } else {
          statePushFailed += 1;
          if (lastPushErrorLogAt === 0 || Date.now() - lastPushErrorLogAt >= 10_000) {
            lastPushErrorLogAt = Date.now();
            logger.warn(`状态推送失败（可丢快照，下一轮重发；已失败 ${statePushFailed} 次）: ${result.error ?? 'unknown'}`);
          }
        }
      })
      .finally(() => {
        stateInFlight = false;
      });
  };

  const publishEvents = (events: EdgeEvent[], source: string): void => {
    for (const event of events) logger.info(`[${source}] 事件 ${eventLine(event)}`);
  };

  logger.info('==============================================================================');
  logger.info('  恒安重庆三期 · S7 整块采集网关已启动');
  logger.info(`  后端: ${backend}   token: ${maskToken(token)}`);
  logger.info(`  outbox: ${outboxPath}（启动时待发 ${store.pendingCount()} 条）  edgeSeq=${engine.edgeSeq}`);
  logger.info(`  PLCS: ${config.plcs.length} 台 / ${config.plcs.reduce((n, p) => n + p.devices.length, 0)} 台设备；debouncePolls=${debouncePolls} failThreshold=${failThreshold} statePushMs=${statePushMs}`);
  if (cfg.pipeline.source.mode !== 'http') {
    logger.warn(`后端当前 source.mode=${cfg.pipeline.source.mode}；/api/ingest/state 仅在非 simulator 模式生效（simulator 会忽略覆盖）`);
  }
  logger.info('==============================================================================');

  uploader.start();
  const readers: Array<{ drop(): void }> = [];
  let runPromise: Promise<void> | null = null;

  try {
    const startupEvents = engine.reassertOnStartup(Date.now());
    if (startupEvents.length > 0) {
      publishEvents(startupEvents, '启动基线重声明');
      uploader.kick();
    }

    const loops: Array<Promise<void>> = [];
    for (const plc of config.plcs) {
      let reader: { connect(): Promise<void>; readBlock(): Promise<Uint8Array>; drop(): void; readonly connected: boolean };
      if (options.readerFactory) {
        reader = options.readerFactory(plc, logger.child(`plc:${plc.id}`));
      } else {
        reader = new BlockS7Reader({
          plcId: plc.id,
          host: plc.host,
          rack: plc.rack,
          slot: plc.slot,
          db: plc.db,
          blockBytes: plc.blockBytes,
          timeoutMs: plc.timeoutMs,
          logger: logger.child(`plc:${plc.id}`),
        });
      }
      readers.push(reader);
      loops.push(plcLoop(plc, reader));
    }
    logger.info(`已启动 ${loops.length} 个 PLC 整块轮询循环（${config.plcs.map((p) => `${p.id}:DB${p.db}/${p.blockBytes}B`).join(', ')}）`);
    runPromise = Promise.allSettled(loops).then((results) => {
      for (const result of results) {
        if (result.status === 'rejected') logger.error('PLC 轮询循环异常退出', result.reason instanceof Error ? result.reason.message : String(result.reason));
      }
    });
    await Promise.race([runPromise, stopPromise]);
    for (const reader of readers) reader.drop();
    await Promise.race([runPromise, sleep(2000)]);
  } finally {
    stopping = true;
    for (const reader of readers) reader.drop();
    if (durationTimer) clearTimeout(durationTimer);
    if (options.installSignals !== false) {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    }
    try {
      if (uploader.pending() > 0) {
        const flushPromise = uploader.flush();
        const finalFlush = await Promise.race([flushPromise, sleep(2500).then(() => ({ sent: 0, failed: true }))]);
        logger.info(`退出前最后上传: sent=${finalFlush.sent} failed=${finalFlush.failed}，剩余待发 ${uploader.pending()} 条（已持久化，下次启动续传）`);
      }
    } catch (error) {
      logger.warn('退出前最后上传异常（事件保留在 outbox）', error instanceof Error ? error.message : String(error));
    }
    await uploader.stop();
    const stats = uploader.stats;
    logger.info(
      `网关退出摘要：outbox 待发 ${uploader.pending()} 条 · 已上传 ${stats.sent} 条（批 ${stats.batches}，重复 ${stats.duplicates}）· 失败 ${stats.failed} 次 · 状态推送 ok=${statePushOk} failed=${statePushFailed} · edgeSeq=${engine.edgeSeq} · 活动故障 ${engine.pendingFaults().length} 台`,
    );
    try {
      store.close();
    } catch (error) {
      logger.warn('关闭 outbox 数据库异常', error instanceof Error ? error.message : String(error));
    }
  }

  async function plcLoop(
    plc: IoPlcConfig,
    reader: { connect(): Promise<void>; readBlock(): Promise<Uint8Array>; drop(): void; readonly connected: boolean },
  ): Promise<void> {
    const pollMs = Math.max(20, plc.pollMs ?? config.defaults.pollMs);
    let everConnected = false;
    let failCount = 0;
    let attempt = 0;
    let down = false;
    let lastFailureLogAt = 0;
    let lastLogAt = 0;
    while (!stopping) {
      const startedAt = Date.now();
      try {
        if (!reader.connected) await reader.connect();
        if (stopping) break;
        const buf = await reader.readBlock();
        if (stopping) break;
        const now = Date.now();
        if (!everConnected) {
          everConnected = true;
          logger.info(`[${plc.id}] 已连接 ${plc.host}:102，开始按 ${pollMs}ms 轮询（DB${plc.db} / ${plc.blockBytes}B / ${plc.devices.length} 台）`);
        }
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

        const decoded = decodePlcBlock(plc, buf, now);
        if (decoded.stackerStates.length > 0) {
          lastStackerStates = [...lastStackerStates.filter((s) => s.plcId !== plc.id), ...decoded.stackerStates];
        }
        if (decoded.conveyorStates.length > 0) {
          lastConveyorStates = [...lastConveyorStates.filter((s) => s.plcId !== plc.id), ...decoded.conveyorStates];
        }

        const events = [...engine.ingestReadings(decoded.readings, now), ...engine.evaluateLinks(now)];
        if (events.length > 0) {
          publishEvents(events, plc.id);
          uploader.kick();
        }
        flushState(now);

        // 观察日志（--verbose 未提供时也每 30s 打一次摘要，便于现场排障）
        if (now - lastLogAt >= 30_000) {
          lastLogAt = now;
          if (plc.kind === 'stacker') {
            const s = decoded.stackerStates[0];
            if (s) {
              logger.info(
                `[${plc.id}] ${s.id} online=${s.online} mode=${s.deviceMode}(${labelOf(STACKER_DEVICE_MODE_LABEL, s.deviceMode) ?? '?'}) status=${s.deviceStatus}(${labelOf(STACKER_DEVICE_STATUS_LABEL, s.deviceStatus) ?? '?'}) xPos=${s.xPos} yPos=${s.yPos} exc=${s.isException} code=${s.exceptionCode} desc=${JSON.stringify(s.exceptionDesc ?? '')}`,
              );
            }
          } else {
            const abnormal = decoded.conveyorStates.filter((s) => s.isAbnormal).map((s) => s.id);
            logger.info(
              `[${plc.id}] ${decoded.conveyorStates.length} 台；online=${decoded.conveyorStates.filter((s) => s.online).length} abnormal=${abnormal.length}${abnormal.length ? ` (${abnormal.join(',')})` : ''}`,
            );
          }
        }

        const elapsed = Date.now() - startedAt;
        await sleepInterruptible(Math.max(5, pollMs - elapsed));
      } catch (error) {
        if (stopping) break;
        failCount += 1;
        attempt += 1;
        const message = error instanceof Error ? error.message : String(error);
        reader.drop();
        if (lastFailureLogAt === 0 || Date.now() - lastFailureLogAt >= 10_000) {
          lastFailureLogAt = Date.now();
          logger.warn(`[${plc.id}] 轮询失败（连续 ${failCount} 次，第 ${attempt} 次重试）: ${message}`);
        }
        if (!down && failCount >= failThreshold) {
          down = true;
          const now = Date.now();
          // 该 PLC 下设备标记离线（状态里 online=false），并让 EdgeEngine 产生 LINK-001。
          if (plc.kind === 'stacker') {
            lastStackerStates = lastStackerStates.map((s) => (s.plcId === plc.id ? { ...s, online: false, ts: new Date(now).toISOString() } : s));
          } else {
            lastConveyorStates = lastConveyorStates.map((s) => (s.plcId === plc.id ? { ...s, online: false, ts: new Date(now).toISOString() } : s));
          }
          const lost = engine.setPlcDown(plc.id, true, now);
          logger.warn(`[${plc.id}] 连续 ${failCount} 次读取失败 → 判定 PLC 通信丢失，${lost.length} 台设备触发 ${LINK_LOSS_CODE}`);
          if (lost.length > 0) {
            publishEvents(lost, `${plc.id} 通信丢失`);
            uploader.kick();
          }
          flushState(now, true);
        }
        const delay = Math.min(backoffMaxMs, backoffBaseMs * 2 ** Math.min(attempt - 1, 8)) + Math.floor(Math.random() * 200);
        await sleepInterruptible(delay);
      }
    }
    reader.drop();
  }

  return 0;
}

/* -------------------------------------------------------------------------- */
/*                              --observe 只读探针                             */
/* -------------------------------------------------------------------------- */

async function runObserve(config: IoConfig, options: BlockGatewayOptions): Promise<number> {
  const { cli } = options;
  logger.info('==============================================================================');
  logger.info('  --observe 只读探针：连接 PLC、打印原始字段；不写 outbox、不发告警、不推状态');
  logger.info('==============================================================================');
  const geometry = loadCraneGeometry(options.cfg.rootDir);
  const duration = cli.durationSeconds ?? 60;
  const deadline = Date.now() + duration * 1000;
  const loops: Array<Promise<void>> = [];
  const lastPrintAt = new Map<string, number>();
  let stopping = false;
  for (const plc of config.plcs) {
    const reader =
      options.readerFactory?.(plc, logger.child(`plc:${plc.id}`)) ??
      new BlockS7Reader({
        plcId: plc.id,
        host: plc.host,
        rack: plc.rack,
        slot: plc.slot,
        db: plc.db,
        blockBytes: plc.blockBytes,
        timeoutMs: plc.timeoutMs,
        logger: logger.child(`plc:${plc.id}`),
      });
    loops.push(
      (async () => {
        let printed = 0;
        while (!stopping && Date.now() < deadline) {
          try {
            if (!reader.connected) await reader.connect();
            const buf = await reader.readBlock();
            const now = Date.now();
            const decoded = decodePlcBlock(plc, buf, now);
            if (plc.kind === 'stacker') {
              const s = decoded.stackerStates[0];
              if (s && (printed < 3 || now - (lastPrintAt.get(plc.id) ?? 0) >= 2000)) {
                lastPrintAt.set(plc.id, now);
                printed += 1;
                const crane = s.online ? stackerToCraneTelemetry(s, geometry.get(s.id) ?? fallbackCraneGeometry(s.id), undefined, now) : undefined;
                logger.info(
                  `[${plc.id}] ${s.id} online=${s.online} mode=${s.deviceMode}(${labelOf(STACKER_DEVICE_MODE_LABEL, s.deviceMode) ?? '?'}) status=${s.deviceStatus}(${labelOf(STACKER_DEVICE_STATUS_LABEL, s.deviceStatus) ?? '?'}) xPos=${s.xPos} yPos=${s.yPos} forkL/F=${s.forkLongStatusFront} forkS/F=${s.forkShortStatusFront} exc=${s.isException} excCode=${s.exceptionCode} excTime=${JSON.stringify(s.exceptionTime)} excDesc=${JSON.stringify(s.exceptionDesc)} → x=${crane?.x.toFixed(2)} lift=${crane?.lift.toFixed(2)} fork=${crane?.fork.toFixed(2)}`,
                );
              }
            } else {
              if (printed < 2 || now - (lastPrintAt.get(plc.id) ?? 0) >= 2000) {
                lastPrintAt.set(plc.id, now);
                printed += 1;
                logger.info(
                  `[${plc.id}] ${decoded.conveyorStates.length} 台 online=${decoded.conveyorStates.filter((s) => s.online).length} abnormal=${decoded.conveyorStates.filter((s) => s.isAbnormal).length}`,
                );
                for (const s of decoded.conveyorStates.slice(0, 3)) {
                  logger.info(
                    `  ${s.id} plcName=${s.plcName} deviceName=${s.deviceName} mode=${s.deviceMode} status=${s.deviceStatus} motor=${s.motorDriver} comm=${s.commStatus} loc=${s.location} container=${JSON.stringify(s.containerNo)} abnormal=${s.isAbnormal} aCode=${s.abnormalCode} aDesc=${s.abnormalDesc} aTime=${JSON.stringify(s.abnormalTime)}`,
                  );
                }
              }
            }
            await sleep(Math.max(20, plc.pollMs ?? config.defaults.pollMs));
          } catch (error) {
            logger.warn(`[${plc.id}] 读取失败: ${error instanceof Error ? error.message : String(error)}`);
            reader.drop();
            await sleep(1500);
          }
        }
        reader.drop();
      })(),
    );
  }
  await Promise.allSettled(loops);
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
  let cli: BlockCli;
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
  let io: LoadedIoConfig;
  try {
    cfg = loadConfig({
      configDir: cli.configDir ? path.resolve(process.cwd(), cli.configDir) : undefined,
      env,
    });
    io = loadIoConfig(cli.configDir ? path.resolve(process.cwd(), cli.configDir) : cfg.configDir);
  } catch (error) {
    console.error(`[gateway:blocks] 配置校验失败：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const summary = ioSummary(io.config);
  const warns = io.issues.filter((i) => i.level === 'warn');
  for (const w of warns) logger.warn(w.message);

  if (cli.dryRun) {
    console.log('S7 整块采集 · dry-run（不连接 PLC、不写 outbox、不上传）');
    console.log(`配置：${io.path}`);
    console.log(`规模：${summary.plcCount} 台 PLC / ${summary.deviceCount} 台设备（堆垛机 ${summary.stackerCount} + 输送机 ${summary.conveyorCount}）`);
    for (const plc of io.config.plcs) {
      const chunks = Math.ceil(plc.blockBytes / 200);
      const names = plc.devices.map((d) => d.id).join(',');
      console.log(
        `  ${plc.id.padEnd(10)} ${plc.host.padEnd(15)} ${plc.kind.padEnd(8)} DB${String(plc.db).padEnd(5)} ${String(plc.blockBytes).padStart(3)}B (${chunks} 段 BYTE 数组) rack=${plc.rack} slot=${plc.slot} ${plc.floor ?? '-'}  ${plc.devices.length} 台: ${names}`,
      );
    }
    console.log(`告警映射：堆垛机 → stacker（1–128）/ stacker_dual（1001–1128）；输送机 → CONV-<raw> 兜底（故障码表待提供）`);
    console.log(`布局校验：通过（堆垛机 ${STACKER_FIELDS.length} 字段 / 输送机 ${CONVEYOR_FIELDS.length} 字段）`);
    console.log(`提示：真实采集前请在 TIA 中允许 PUT/GET、关闭 DB1000/DB7000 的“优化的块访问”，并确认 rack/slot 与 TCP 102 可达。`);
    return 0;
  }

  return runBlockGateway({ cfg, io, cli });
}

if (isMainModule()) {
  main()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((error) => {
      console.error('[gateway:blocks] 未捕获异常：', error);
      process.exitCode = 1;
    });
}
