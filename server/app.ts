/**
 * 运行时装配 + Express 5 HTTP API + 静态资源。
 *
 * 结构：
 *   createRuntime(options) → { app, httpServer, service, hub, sse, simulator, demo, telemetry, start(), stop(), ... }
 *   server/index.ts 只负责 CLI 启动与 SIGINT/SIGTERM 优雅退出；测试/脚本可直接 createRuntime({ port: 0, env: {...} })。
 *
 * REST 约定：所有 /api/* JSON 响应统一信封 { code: 200, msg: 'ok', data: <载荷> }；
 * 错误为 HTTP 4xx/5xx + { code: <httpStatus>, msg: '<可读原因>', data: null }。
 * 鉴权：/api/ingest/* 需 x-edge-token 或 Authorization: Bearer <edgeToken>；
 *      /api/admin/*、/api/demo/* 在设置 ADMIN_TOKEN 时需 x-admin-token / Bearer <ADMIN_TOKEN>；
 *      WS /api/stream / 查询类 API 不鉴权（局域网大屏场景；生产请置于反向代理/内网之后）。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  AlarmCatalog,
  type AlarmEnrichment,
  type DeviceView,
} from './catalog.js';
import {
  ConfigError,
  describeError,
  loadConfig,
  resolveEnvNumber,
  resolveStorageDir,
  type ConfigWarning,
  type EnvMap,
  type LoadedConfig,
  type PipelineOverrides,
} from './config.js';
import {
  FactStore,
  type AlarmRow,
  type AuditRow,
} from './db.js';
import { DemoController, type DemoBody } from './demo.js';
import { demoOccupiedCount, type DemoRackRow } from '../shared/demo-occupancy.js';
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  serviceUnavailable,
  unauthorized,
} from './errors.js';
import { AlarmService } from './alarm-service.js';
import { MAX_EVENT_BATCH, extractRawEvents } from './events.js';
import { createLogger, type Logger } from './logger.js';
import type {
  ConfigReloadedMessage,
  DemoEventMessage,
  DurableMessage,
  HelloMessage,
  InventoryMessage,
  MetricsMessage,
  SnapshotMessage,
  TelemetryMessage,
} from './protocol-types.js';
import { SseHub, WsHub } from './push.js';
import { Simulator } from './simulator.js';
import { MqttSource } from './sources/mqtt-source.js';
import { RedisStreamsSource } from './sources/redis-source.js';
import { VisuSource } from './sources/visu-source.js';
import {
  TelemetryService,
  extractTelemetryInput,
  telemetryOverlaySchema,
} from './telemetry.js';
import { clamp, iso } from './time-utils.js';
import type {
  AlarmMetrics,
  AlarmRecord,
  LinkMetrics,
  ServerMessage,
  SiteInventory,
  SiteMetrics,
  TelemetrySnapshot,
} from '../shared/protocol.js';

/* -------------------------------------------------------------------------- */
/*                                  选项 / 返回                               */
/* -------------------------------------------------------------------------- */

export interface RuntimeOptions {
  configDir?: string;
  rootDir?: string;
  env?: EnvMap;
  overrides?: PipelineOverrides;
  /** 监听端口；0 表示由系统分配临时端口（测试用）。默认 env.PORT ?? pipeline.server.port。 */
  port?: number;
  /** 监听地址；默认 env.HOST ?? pipeline.server.host。 */
  host?: string;
  /** 关闭自动保留期清理定时器（测试可选）。 */
  disablePruneTimer?: boolean;
}

export interface ReloadResult {
  configVersion: string;
  devices: number;
  scenarios: number;
  applied: string[];
  restartRequired: string[];
  configVersionBefore: string;
  warnings: ConfigWarning[];
}

export interface Runtime {
  readonly app: Express;
  readonly httpServer: Server;
  readonly service: AlarmService;
  readonly store: FactStore;
  readonly hub: WsHub;
  readonly sse: SseHub;
  readonly simulator: Simulator;
  readonly demo: DemoController;
  readonly telemetry: TelemetryService;
  readonly logger: Logger;
  readonly dbPath: string;
  readonly storageDir: string;
  readonly startedAtMs: number;
  getConfig(): LoadedConfig;
  getLinkMetrics(nowMs?: number): LinkMetrics;
  /** 当前货位快照；非 visu 模式恒为 null（前端回退演示填充率）。 */
  getInventory(): SiteInventory | null;
  /** WCS 数据接入排障状态（visu 模式下有值）。 */
  getVisuStats(): Record<string, unknown> | null;
  reloadConfig(): ReloadResult;
  start(): Promise<{ port: number; host: string; baseUrl: string }>;
  stop(): Promise<void>;
  getPort(): number;
  getBaseUrl(): string;
}

/* -------------------------------------------------------------------------- */
/*                                  小工具                                    */
/* -------------------------------------------------------------------------- */

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** 常量时间比较（先做 sha256，避免长度差异泄漏）。 */
function safeTokenEqual(provided: string, expected: string): boolean {
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function headerString(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === 'string' ? raw : undefined;
}

function bearerToken(req: IncomingMessage): string | undefined {
  const auth = headerString(req, 'authorization');
  if (!auth) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1]!.trim() : undefined;
}

function edgeTokenFromRequest(req: IncomingMessage): string | undefined {
  const header = headerString(req, 'x-edge-token');
  if (header && header.trim() !== '') return header.trim();
  return bearerToken(req);
}

function adminTokenFromRequest(req: IncomingMessage): string | undefined {
  const header = headerString(req, 'x-admin-token');
  if (header && header.trim() !== '') return header.trim();
  return bearerToken(req);
}

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function parseLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const num = Number(firstQuery(value));
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
    throw badRequest(`limit 必须为正整数（1..${max}）`);
  }
  return Math.min(max, num);
}

function bodyObject(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('请求体必须为 JSON 对象');
  }
  return body as Record<string, unknown>;
}

function optionalText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  return trimmed.slice(0, maxLen);
}

function auditRowView(row: AuditRow): Record<string, unknown> {
  let detail: unknown = null;
  if (row.detail) {
    try {
      detail = JSON.parse(row.detail);
    } catch {
      detail = row.detail;
    }
  }
  return { ...row, detail };
}

/* -------------------------------------------------------------------------- */
/*                                 运行时工厂                                 */
/* -------------------------------------------------------------------------- */

/**
 * 从 src/data/site-layout.json 读取演示模式需要的两样东西：
 *   - demoPallets：按 shared/demo-occupancy 逐货位计算的在库托盘数（与前端 buildRacks 画面一致）；
 *   - agvAnchors：场景 AGV 车位（id → x/z/yaw），演示模式下让 AGV 停在各自车位附近。
 * 布局文件缺失/损坏时返回 null（调用方退回旧行为）。
 */
function readLayoutInfo(rootDir: string): {
  demoPallets?: number;
  agvAnchors?: Map<string, { x: number; z: number; yaw: number }>;
} | null {
  try {
    const file = path.join(rootDir, 'src', 'data', 'site-layout.json');
    if (!existsSync(file)) return null;
    const layout = JSON.parse(readFileSync(file, 'utf8')) as {
      racks?: DemoRackRow[];
      agvs?: { id: string; x: number; z: number; yaw: number }[];
    };
    const anchors = new Map<string, { x: number; z: number; yaw: number }>();
    for (const a of layout.agvs ?? []) anchors.set(a.id, { x: a.x, z: a.z, yaw: a.yaw });
    return {
      demoPallets: Array.isArray(layout.racks) && layout.racks.length ? demoOccupiedCount(layout.racks) : undefined,
      agvAnchors: anchors.size ? anchors : undefined,
    };
  } catch {
    return null;
  }
}

export function createRuntime(options: RuntimeOptions = {}): Runtime {
  const env: EnvMap = options.env ?? process.env;
  const logger = createLogger('server');
  const initialConfig = loadConfig({ configDir: options.configDir, rootDir: options.rootDir, env, overrides: options.overrides });
  let config: LoadedConfig = initialConfig;
  const startedAtMs = Date.now();
  const adminToken = env.ADMIN_TOKEN && env.ADMIN_TOKEN.trim() !== '' ? env.ADMIN_TOKEN.trim() : undefined;

  // ---- 事实库 ----
  const storageDir = resolveStorageDir(config.rootDir, config.pipeline.storage.dir);
  mkdirSync(storageDir, { recursive: true });
  const dbPath = path.join(storageDir, config.pipeline.storage.sqliteFile);
  const store = new FactStore(dbPath);
  const catalog0 = new AlarmCatalog(config.site, config.devices, config.site.scenarios);
  const service = new AlarmService({
    store,
    catalog: catalog0,
    alarm: config.pipeline.alarm,
    timezone: config.site.site.timezone,
  });

  // 启动时恢复：活跃告警/seq 已由 FactStore 从 SQLite 恢复；此处仅做保留期清理。
  try {
    const pruned = service.prune(config.pipeline.storage.retentionDays, Date.now());
    if (pruned.alarms + pruned.events + pruned.audits > 0) {
      logger.info(`保留期清理：alarms=${pruned.alarms} events=${pruned.events} audits=${pruned.audits}`);
    }
  } catch (error) {
    logger.warn('启动时清理过期数据失败（忽略）', describeError(error));
  }

  // 读取三维布局（src/data/site-layout.json）：演示模式下 KPI 在库托盘数与 AGV 车位都与场景同源。
  const layoutInfo = readLayoutInfo(config.rootDir);
  const telemetry = new TelemetryService({
    catalog: catalog0,
    mode: config.pipeline.source.mode,
    startedAtMs,
    demoPallets: layoutInfo?.demoPallets,
    agvAnchors: layoutInfo?.agvAnchors,
  });

  // ---- HTTP / WS / SSE ----
  const app = express();
  app.disable('x-powered-by');
  const httpServer: Server = createServer(app);

  const sourceStatus: { connected: boolean; detail: string } = {
    connected:
      config.pipeline.source.mode === 'simulator' ||
      config.pipeline.source.mode === 'http' ||
      config.pipeline.source.mode === 'visu',
    detail:
      config.pipeline.source.mode === 'simulator'
        ? '内置模拟器'
        : config.pipeline.source.mode === 'http'
          ? 'HTTP 接入（等待边缘网关推送）'
          : config.pipeline.source.mode === 'visu'
            ? 'WCS 接入（等待首轮轮询）'
            : '未连接',
  };

  let sse: SseHub;
  let hub: WsHub;

  const transportLabelOf = (mode: LinkMetrics['mode']): string => {
    switch (mode) {
      case 'simulator':
        return '内置演练模拟器';
      case 'http':
        return 'HTTP 边缘接入（S7 网关）';
      case 'mqtt':
        return 'MQTT 订阅（QoS 1）';
      case 'redis-streams':
        return 'Redis Streams 消费组';
      case 'visu':
        return 'WCS 后端轮询（/visu/*）';
      default:
        return String(mode);
    }
  };

  // ---- 数据源适配器（mqtt / redis-streams / visu）----
  // 这三个引用在 buildMetricsPayload / getInventory 之前声明，保证闭包初始化顺序无歧义。
  let mqttSource: MqttSource | null = null;
  let redisSource: RedisStreamsSource | null = null;
  let visuSource: VisuSource | null = null;

  /**
   * 当前货位快照：只要 WCS 库位适配器在运行（visu.yaml enabled=true 或 source.mode=visu）就有值；
   * 未启用或首轮尚未完成时返回 null 或 stale=true 的空快照（前端回退到演示填充率）。
   */
  const getInventory = (): SiteInventory | null => {
    if (!visuSource) return null;
    return visuSource.buildInventoryOrFallback();
  };

  const getLinkMetrics = (nowMs: number = Date.now()): LinkMetrics => {
    const cfg = config;
    const stats = service.getLinkStats(nowMs);
    const mode = cfg.pipeline.source.mode;
    const transportConnected =
      mode === 'simulator' || mode === 'http' ? true : sourceStatus.connected;
    return {
      connected: transportConnected,
      mode,
      transportLabel: transportLabelOf(mode),
      edgeLatencyMs: stats.edgeLatencyMs,
      eventsPerMinute: stats.eventsPerMinute,
      lastEventAt: stats.lastEventAt,
      lastSeq: service.currentSeq(),
      duplicatesDropped: stats.duplicatesDropped,
      outOfOrderHandled: stats.outOfOrderHandled,
      replayedEvents: stats.replayedEvents,
      wsClients: hub ? hub.clientCount : 0,
      uptimeSeconds: Math.floor((nowMs - startedAtMs) / 1000),
      bufferDepth: hub ? hub.bufferDepth : 0,
      bufferCapacity: hub ? hub.bufferCapacity : cfg.pipeline.push.replayBufferSize,
      paused: service.paused,
    };
  };

  const buildMetricsPayload = (nowMs: number = Date.now()): { alarms: AlarmMetrics; site: SiteMetrics; link: LinkMetrics } => {
    const cfg = config;
    const snapshot = telemetry.getSnapshot(nowMs, service.activeDeviceIds());
    return {
      alarms: service.getAlarmMetrics(nowMs),
      site: telemetry.getSiteMetrics({
        nowMs,
        snapshot,
        activeCount: service.countActive(),
        lastClearedMs: service.getLastClearedMs(),
        startedAtMs,
        timezone: cfg.site.site.timezone,
        inventory: getInventory(),
      }),
      link: getLinkMetrics(nowMs),
    };
  };

  const buildSnapshot = (seq: number): SnapshotMessage => {
    const now = Date.now();
    const cfg = config;
    const alarms = service.getActiveRecords();
    const snapshotTelemetry = telemetry.getSnapshot(now, service.activeDeviceIds());
    return {
      type: 'snapshot',
      seq,
      serverTime: iso(now),
      alarms,
      activeIds: alarms.map((a) => a.id),
      metrics: {
        alarms: service.getAlarmMetrics(now),
        site: telemetry.getSiteMetrics({
          nowMs: now,
          snapshot: snapshotTelemetry,
          activeCount: alarms.length,
          lastClearedMs: service.getLastClearedMs(),
          startedAtMs,
          timezone: cfg.site.site.timezone,
          inventory: getInventory(),
        }),
        link: getLinkMetrics(now),
      },
      telemetry: snapshotTelemetry,
      configVersion: cfg.configVersion,
      inventory: getInventory(),
    };
  };

  const buildMetricsMessage = (seq: number): MetricsMessage => {
    const now = Date.now();
    const payload = buildMetricsPayload(now);
    return { type: 'metrics', seq, ts: iso(now), alarms: payload.alarms, site: payload.site, link: payload.link };
  };

  const buildTelemetryMessage = (seq: number): TelemetryMessage => {
    const now = Date.now();
    const delta = telemetry.getSnapshot(now, service.activeDeviceIds());
    return { type: 'telemetry', seq, ts: iso(now), delta };
  };

  const buildHello = (seq: number): HelloMessage => ({
    type: 'hello',
    protocolVersion: 1,
    serverTime: iso(Date.now()),
    epoch: service.epoch,
    seq,
    mode: config.pipeline.source.mode,
  });

  const broadcastDurable = (message: DurableMessage): void => {
    hub.publishDurable(message);
    sse?.publish(message);
  };

  hub = new WsHub(
    httpServer,
    {
      wsPath: config.pipeline.push.wsPath,
      heartbeatMs: config.pipeline.push.heartbeatMs,
      replayBufferSize: config.pipeline.push.replayBufferSize,
    },
    {
      getConfig: () => config,
      getEpoch: () => service.epoch,
      currentSeq: () => service.currentSeq(),
      allocateSeq: () => service.allocateSeq(),
      buildSnapshot,
      buildMetrics: buildMetricsMessage,
      buildTelemetry: buildTelemetryMessage,
      onReplay: (count) => service.recordReplay(count),
      logger: logger.child('ws'),
    },
  );

  sse = new SseHub({
    ring: hub.ring,
    currentSeq: () => service.currentSeq(),
    allocateSeq: () => service.allocateSeq(),
    buildSnapshot,
    hello: buildHello,
    onReplay: (count) => service.recordReplay(count),
    logger: logger.child('sse'),
  });

  service.setPublisher(broadcastDurable);

  const broadcastMetrics = (): MetricsMessage => {
    const seq = service.allocateSeq();
    const message = buildMetricsMessage(seq);
    hub.publishMetrics(message);
    sse.publish(message);
    return message;
  };

  /** 货位快照刷新后广播（可丢；客户端下次 snapshot/刷新会拿到最新值）。 */
  const broadcastInventory = (inventory: SiteInventory): void => {
    const message: InventoryMessage = {
      type: 'inventory',
      seq: service.allocateSeq(),
      ts: iso(Date.now()),
      inventory,
    };
    hub.publishInventory(message);
    sse.publish(message);
  };

  const emitDemoEvent = (kind: DemoEventMessage['kind'], detail?: string): void => {
    const message: DemoEventMessage = {
      type: 'demo.event',
      seq: service.allocateSeq(),
      ts: iso(Date.now()),
      kind,
    };
    if (detail !== undefined) message.detail = detail.slice(0, 500);
    broadcastDurable(message);
  };

  const simulator = new Simulator({
    service,
    getConfig: () => config,
    logger: logger.child('simulator'),
    emitDemo: emitDemoEvent,
    broadcastMetrics: () => {
      broadcastMetrics();
    },
  });
  const demo = new DemoController({
    service,
    simulator,
    getConfig: () => config,
    logger: logger.child('demo'),
    emitDemo: emitDemoEvent,
    broadcastMetrics: () => {
      broadcastMetrics();
    },
  });

  service.onCommand = () => {
    // 控制面成功变更后立即广播一次 metrics（除了 alarm 消息之外）
    broadcastMetrics();
  };
  service.onManualClear = (deviceId, code) => {
    simulator.handleExternalClear(deviceId, code);
  };

  // ---- 推送定时器（telemetry / metrics）----
  let telemetryTimer: NodeJS.Timeout | null = null;
  let metricsTimer: NodeJS.Timeout | null = null;
  let pruneTimer: NodeJS.Timeout | null = null;
  let timersStarted = false;
  let started = false;
  let stopping = false;
  let stopPromise: Promise<void> | null = null;

  const schedulePushTimers = (): void => {
    if (telemetryTimer) clearInterval(telemetryTimer);
    if (metricsTimer) clearInterval(metricsTimer);
    telemetryTimer = null;
    metricsTimer = null;
    if (!timersStarted || stopping) return;
    const cfg = config.pipeline.push;
    const telemetryIntervalMs = Math.max(10, Math.round(1000 / cfg.telemetryHz));
    const metricsIntervalMs = Math.max(20, Math.round(1000 / cfg.metricsHz));
    telemetryTimer = setInterval(() => {
      if (stopping || service.getStore().isClosed) return;
      try {
        const seq = service.allocateSeq();
        const message = buildTelemetryMessage(seq);
        hub.publishTelemetry(message);
      } catch (error) {
        logger.warn('遥测广播失败', describeError(error));
      }
    }, telemetryIntervalMs);
    telemetryTimer.unref?.();
    metricsTimer = setInterval(() => {
      if (stopping || service.getStore().isClosed) return;
      try {
        broadcastMetrics();
      } catch (error) {
        logger.warn('指标广播失败', describeError(error));
      }
    }, metricsIntervalMs);
    metricsTimer.unref?.();
  };

  // ---- 数据源适配器（mqtt / redis-streams / visu）----
  // 引用声明见上方（getLinkMetrics 之前），这里只负责生命周期。
  const startSourceAdapter = (): void => {
    const source = config.pipeline.source;
    if (source.mode === 'mqtt') {
      if (!source.mqtt) throw new Error('source.mode=mqtt 但缺少 source.mqtt 配置');
      mqttSource = new MqttSource({
        config: source.mqtt,
        service,
        logger: logger.child('mqtt'),
        onStatusChange: (connected, detail) => {
          sourceStatus.connected = connected;
          sourceStatus.detail = detail ?? (connected ? 'MQTT connected' : 'MQTT disconnected');
        },
      });
      mqttSource.start();
    } else if (source.mode === 'redis-streams') {
      if (!source.redis) throw new Error('source.mode=redis-streams 但缺少 source.redis 配置');
      const pendingIdleMs = resolveEnvNumber(env, 'REDIS_PENDING_IDLE_MS') ?? 30_000;
      const recoverIntervalMs = resolveEnvNumber(env, 'REDIS_RECOVER_INTERVAL_MS') ?? 15_000;
      redisSource = new RedisStreamsSource({
        config: source.redis,
        service,
        logger: logger.child('redis'),
        pendingIdleMs,
        recoverIntervalMs,
        onStatusChange: (connected, detail) => {
          sourceStatus.connected = connected;
          sourceStatus.detail = detail ?? (connected ? 'Redis ready' : 'Redis disconnected');
        },
      });
      redisSource.start();
    } else if (source.mode === 'visu') {
      visuSource = new VisuSource({
        config: config.visu,
        service,
        logger: logger.child('visu'),
        onStatusChange: (connected, detail) => {
          sourceStatus.connected = connected;
          sourceStatus.detail = detail ?? (connected ? 'WCS ready' : 'WCS disconnected');
        },
        onInventory: (inventory) => {
          try {
            broadcastInventory(inventory);
          } catch (error) {
            logger.warn('广播货位快照失败', describeError(error));
          }
        },
      });
      visuSource.start();
    } else {
      sourceStatus.connected = true;
      sourceStatus.detail = source.mode === 'simulator' ? '内置模拟器' : 'HTTP 接入（等待边缘网关推送）';
    }
    // 库位/托盘接入独立于告警数据源：config/visu.yaml 的 enabled=true 时，
    // 即使 source.mode=simulator（演练告警）也会按 visu.yaml 拉 WCS 货位占用与详情。
    if (config.visu.enabled && !visuSource) {
      visuSource = new VisuSource({
        config: config.visu,
        service,
        logger: logger.child('visu-inventory'),
        // 该实例只做库位/托盘，不改告警链路连接状态（sourceStatus 归告警数据源所有）。
        onInventory: (inventory) => {
          try {
            broadcastInventory(inventory);
          } catch (error) {
            logger.warn('广播货位快照失败', describeError(error));
          }
        },
      });
      visuSource.startInventoryOnly();
    }
  };

  const stopSourceAdapter = async (): Promise<void> => {
    const tasks: Array<Promise<void>> = [];
    if (mqttSource) {
      tasks.push(mqttSource.stop().catch((error) => logger.warn('停止 MQTT 适配器异常', describeError(error))));
      mqttSource = null;
    }
    if (redisSource) {
      tasks.push(redisSource.stop().catch((error) => logger.warn('停止 Redis 适配器异常', describeError(error))));
      redisSource = null;
    }
    if (visuSource) {
      tasks.push(visuSource.stop().catch((error) => logger.warn('停止 WCS 适配器异常', describeError(error))));
      visuSource = null;
    }
    await Promise.all(tasks);
  };

  // ---- 配置热重载 ----
  const reloadConfig = (): ReloadResult => {
    const current = config;
    const next = loadConfig({
      configDir: current.configDir,
      rootDir: current.rootDir,
      env,
      overrides: options.overrides,
    });
    const restartRequired: string[] = [];
    const applied: string[] = [];

    // 需要重启才能生效的字段：回退为当前值（保证运行态一致），并在响应里明确告知。
    const effectivePipeline = JSON.parse(JSON.stringify(next.pipeline)) as LoadedConfig['pipeline'];
    const restartKeys: Array<[string, boolean]> = [
      ['source.mode', next.pipeline.source.mode !== current.pipeline.source.mode],
      ['source.mqtt', JSON.stringify(next.pipeline.source.mqtt ?? null) !== JSON.stringify(current.pipeline.source.mqtt ?? null)],
      ['source.redis', JSON.stringify(next.pipeline.source.redis ?? null) !== JSON.stringify(current.pipeline.source.redis ?? null)],
      ['visu', JSON.stringify(next.visu) !== JSON.stringify(current.visu)],
      ['server.port', next.pipeline.server.port !== current.pipeline.server.port],
      ['server.host', next.pipeline.server.host !== current.pipeline.server.host],
      ['server.publicUrl', next.pipeline.server.publicUrl !== current.pipeline.server.publicUrl],
      ['storage.dir', next.pipeline.storage.dir !== current.pipeline.storage.dir],
      ['storage.sqliteFile', next.pipeline.storage.sqliteFile !== current.pipeline.storage.sqliteFile],
      ['storage.retentionDays', next.pipeline.storage.retentionDays !== current.pipeline.storage.retentionDays],
      ['push.wsPath', next.pipeline.push.wsPath !== current.pipeline.push.wsPath],
    ];
    for (const [key, changed] of restartKeys) {
      if (changed) restartRequired.push(key);
    }
    effectivePipeline.source.mode = current.pipeline.source.mode;
    effectivePipeline.source.mqtt = current.pipeline.source.mqtt;
    effectivePipeline.source.redis = current.pipeline.source.redis;
    effectivePipeline.server = current.pipeline.server;
    effectivePipeline.storage = current.pipeline.storage;
    effectivePipeline.push.wsPath = current.pipeline.push.wsPath;

    const nextCatalog = new AlarmCatalog(next.site, next.devices, next.site.scenarios);
    const effective: LoadedConfig = { ...next, pipeline: effectivePipeline, visu: current.visu };
    config = effective;

    service.updateConfig({
      catalog: nextCatalog,
      alarm: effectivePipeline.alarm,
      timezone: effective.site.site.timezone,
    });
    telemetry.updateConfig({ catalog: nextCatalog });
    hub.updateOptions({
      heartbeatMs: effectivePipeline.push.heartbeatMs,
      replayBufferSize: effectivePipeline.push.replayBufferSize,
    });
    schedulePushTimers();
    simulator.reload();

    const changedSections: Array<[string, boolean]> = [
      ['site', JSON.stringify(next.site) !== JSON.stringify(current.site)],
      ['devices', JSON.stringify(next.devices) !== JSON.stringify(current.devices)],
      ['alarm', JSON.stringify(effectivePipeline.alarm) !== JSON.stringify(current.pipeline.alarm)],
      ['push', JSON.stringify(effectivePipeline.push) !== JSON.stringify(current.pipeline.push)],
      ['source.edgeToken', effectivePipeline.source.edgeToken !== current.pipeline.source.edgeToken],
      ['plcs', JSON.stringify(next.plcs) !== JSON.stringify(current.plcs)],
    ];
    for (const [section, changed] of changedSections) {
      if (changed) applied.push(section);
    }

    const message: ConfigReloadedMessage = {
      type: 'config.reloaded',
      seq: service.allocateSeq(),
      ts: iso(Date.now()),
      configVersion: effective.configVersion,
      devices: nextCatalog.devices.length,
    };
    broadcastDurable(message);
    broadcastMetrics();

    const warnings: ConfigWarning[] = [];
    if (restartRequired.length > 0) {
      warnings.push({
        code: 'RESTART_REQUIRED',
        message: `以下配置变更需要重启进程后生效（本次已保留旧值）: ${restartRequired.join(', ')}`,
      });
    }
    return {
      configVersion: effective.configVersion,
      configVersionBefore: current.configVersion,
      devices: nextCatalog.devices.length,
      scenarios: next.site.scenarios.length,
      applied,
      restartRequired,
      warnings,
    };
  };

  /* ------------------------------- 鉴权辅助 ------------------------------- */

  const requireEdgeToken = (req: IncomingMessage): void => {
    const expected = config.pipeline.source.edgeToken;
    if (!expected) throw serviceUnavailable('服务端未配置 source.edgeToken，拒绝所有边缘写入');
    const provided = edgeTokenFromRequest(req);
    if (!provided || !safeTokenEqual(provided, expected)) {
      throw unauthorized('边缘接入令牌无效（需要 x-edge-token: <token> 或 Authorization: Bearer <token>）');
    }
  };

  const requireAdmin = (req: IncomingMessage): void => {
    if (!adminToken) return; // 未设置 ADMIN_TOKEN 时不额外鉴权（演示/内网默认）
    const provided = adminTokenFromRequest(req);
    if (!provided || !safeTokenEqual(provided, adminToken)) {
      throw unauthorized('管理令牌无效（需要 x-admin-token: <ADMIN_TOKEN> 或 Authorization: Bearer <ADMIN_TOKEN>）');
    }
  };

  const assertDemoAllowed = (): void => {
    if (!(config.site.site.demo || config.pipeline.source.mode === 'simulator')) {
      throw forbidden('演练接口仅在 site.demo=true 或 source.mode=simulator 时开放');
    }
  };

  /* ------------------------------ 中间件 / CORS --------------------------- */

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    const origin = headerString(req, 'origin');
    if (origin) {
      const cfg = config;
      const allowAny = cfg.site.site.demo || env.NODE_ENV !== 'production';
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin);
      let isPublic = false;
      try {
        if (cfg.pipeline.server.publicUrl) isPublic = new URL(cfg.pipeline.server.publicUrl).origin === origin;
      } catch {
        isPublic = false;
      }
      if (allowAny || isLocal || isPublic) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, x-edge-token, x-admin-token, Last-Event-ID',
        );
        res.setHeader('Access-Control-Max-Age', '600');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb', type: ['application/json', 'application/*+json'] }));

  const ok = (res: Response, data: unknown): void => {
    res.status(200).json({ code: 200, msg: 'ok', data });
  };

  /* --------------------------------- 健康 --------------------------------- */

  app.get('/api/health', (_req: Request, res: Response) => {
    const cfg = config;
    ok(res, {
      status: 'ok',
      mode: cfg.pipeline.source.mode,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      wsClients: hub.clientCount,
      seq: service.currentSeq(),
      configVersion: cfg.configVersion,
      epoch: service.epoch,
      paused: service.paused,
      linkConnected: getLinkMetrics().connected,
      sseClients: sse.clientCount,
    });
  });

  /* ----------------------------- 首屏 / 状态查询 --------------------------- */

  app.get('/api/bootstrap', (_req: Request, res: Response) => {
    const cfg = config;
    const now = Date.now();
    const alarms = service.getActiveRecords();
    const telemetrySnapshot = telemetry.getSnapshot(now, service.activeDeviceIds());
    const inventory = getInventory();
    const siteMetrics = telemetry.getSiteMetrics({
      nowMs: now,
      snapshot: telemetrySnapshot,
      activeCount: alarms.length,
      lastClearedMs: service.getLastClearedMs(),
      startedAtMs,
      timezone: cfg.site.site.timezone,
      inventory,
    });
    const data = {
      site: cfg.site,
      devices: service.getCatalog().getDeviceViews(),
      alarms,
      activeIds: alarms.map((a) => a.id),
      metrics: {
        alarms: service.getAlarmMetrics(now),
        site: siteMetrics,
        link: getLinkMetrics(now),
      },
      telemetry: telemetrySnapshot,
      /** 货位占用快照（visu.yaml enabled 时由 WCS 真实数据聚合；未启用为 null，前端回退演示填充率）。 */
      inventory,
      configVersion: cfg.configVersion,
      serverTime: iso(now),
      seq: service.currentSeq(),
      epoch: service.epoch,
      mode: cfg.pipeline.source.mode,
    };
    ok(res, data);
  });

  app.get('/api/site', (_req: Request, res: Response) => {
    const cfg = config;
    ok(res, { ...cfg.site, configVersion: cfg.configVersion });
  });

  app.get('/api/state', (_req: Request, res: Response) => {
    const cfg = config;
    const now = Date.now();
    const alarms = service.getActiveRecords();
    const telemetrySnapshot = telemetry.getSnapshot(now, service.activeDeviceIds());
    ok(res, {
      seq: service.currentSeq(),
      serverTime: iso(now),
      epoch: service.epoch,
      mode: cfg.pipeline.source.mode,
      configVersion: cfg.configVersion,
      alarms,
      activeIds: alarms.map((a) => a.id),
      metrics: {
        alarms: service.getAlarmMetrics(now),
        site: telemetry.getSiteMetrics({
          nowMs: now,
          snapshot: telemetrySnapshot,
          activeCount: alarms.length,
          lastClearedMs: service.getLastClearedMs(),
          startedAtMs,
          timezone: cfg.site.site.timezone,
          inventory: getInventory(),
        }),
        link: getLinkMetrics(now),
      },
      telemetry: telemetrySnapshot,
    });
  });

  app.get('/api/metrics', (_req: Request, res: Response) => {
    const now = Date.now();
    const payload = buildMetricsPayload(now);
    ok(res, {
      ts: iso(now),
      seq: service.currentSeq(),
      alarms: payload.alarms,
      site: payload.site,
      link: payload.link,
    });
  });

  app.get('/api/alarms', (req: Request, res: Response) => {
    const rawStatus = firstQuery(req.query.status) ?? 'active';
    if (rawStatus !== 'active' && rawStatus !== 'all') {
      throw badRequest('status 只支持 active（默认）或 all');
    }
    const rawSeverity = firstQuery(req.query.severity);
    if (rawSeverity !== undefined && !['critical', 'warning', 'info'].includes(rawSeverity)) {
      throw badRequest('severity 只支持 critical / warning / info');
    }
    const limit = parseLimit(req.query.limit, 100, 500);
    const deviceId = optionalText(firstQuery(req.query.deviceId), 128);
    const code = optionalText(firstQuery(req.query.code), 128);
    const records = service.listRecords({
      status: rawStatus,
      limit,
      deviceId,
      code,
      severity: rawSeverity as 'critical' | 'warning' | 'info' | undefined,
    });
    ok(res, records);
  });

  app.get('/api/alarms/:id', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const record = service.getRecordById(id);
    if (!record) throw notFound(`告警不存在: ${id}`);
    ok(res, record);
  });

  app.post('/api/alarms/:id/ack', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const body = bodyObject(req);
    const operator = optionalText(body.operator, 64);
    const note = optionalText(body.note, 500);
    const record = service.ack(id, { operator, note });
    ok(res, record);
  });

  app.post('/api/alarms/:id/clear', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const body = bodyObject(req);
    const operator = optionalText(body.operator, 64);
    const note = optionalText(body.note, 500);
    const record = service.clear(id, { operator, note });
    ok(res, record);
  });

  app.get('/api/audit', (req: Request, res: Response) => {
    const limit = parseLimit(req.query.limit, 50, 500);
    ok(res, store.listAudit(limit).map(auditRowView));
  });

  /* ---------------------------------- 接入 --------------------------------- */

  app.post('/api/ingest/events', (req: Request, res: Response) => {
    requireEdgeToken(req);
    const rawEvents = extractRawEvents(req.body);
    if (rawEvents === null) {
      throw badRequest('请求体应为 AlarmEventInput、{events:[AlarmEventInput,...]} 或数组');
    }
    if (rawEvents.length > MAX_EVENT_BATCH) {
      throw badRequest(`单批事件过多（${rawEvents.length} 条，最多 ${MAX_EVENT_BATCH} 条），请分批提交`);
    }
    const result = service.ingest(rawEvents, { defaultSource: 'http' });
    if (result.accepted + result.queued > 0 || result.duplicates > 0) {
      logger.debug(
        `ingest/events: accepted=${result.accepted} duplicates=${result.duplicates} rejected=${result.rejected} applied=${result.applied} ignored=${result.ignored}`,
      );
    }
    ok(res, result);
  });

  app.post('/api/ingest/telemetry', (req: Request, res: Response) => {
    requireEdgeToken(req);
    const candidate = extractTelemetryInput(req.body);
    const parsed = telemetryOverlaySchema.safeParse(candidate);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
      throw badRequest(`遥测数据结构非法：${issues.join('; ')}`);
    }
    const input = parsed.data;
    if (
      input.cranes === undefined &&
      input.agvs === undefined &&
      input.arms === undefined &&
      input.lifts === undefined &&
      input.conveyors === undefined &&
      input.conveyorPhase === undefined &&
      input.stackerStates === undefined &&
      input.conveyorStates === undefined
    ) {
      throw badRequest('遥测请求至少包含 cranes / agvs / arms / lifts / conveyors / conveyorPhase / stackerStates / conveyorStates 之一');
    }
    const { applied, snapshot } = telemetry.setOverlay(input, Date.now());
    ok(res, {
      accepted: true,
      applied,
      mode: config.pipeline.source.mode,
      note: applied ? '真实遥测覆盖已更新' : 'simulator 模式下仍使用内置演示遥测；覆盖已保存，切换真实模式后生效',
      counts: {
        cranes: snapshot.cranes.length,
        agvs: snapshot.agvs.length,
        arms: snapshot.arms.length,
        lifts: snapshot.lifts?.length ?? 0,
        conveyors: snapshot.conveyors.length,
        stackerStates: snapshot.stackerStates?.length ?? 0,
        conveyorStates: snapshot.conveyorStates?.length ?? 0,
      },
      ts: snapshot.ts,
    });
  });

  /**
   * S7 整块采集的状态快照入口（与 /api/ingest/telemetry 同一套 schema / 覆盖逻辑）。
   * 状态是可丢快照：下一轮会纠正；告警不在这里，仍走 /api/ingest/events + outbox。
   */
  app.post('/api/ingest/state', (req: Request, res: Response) => {
    requireEdgeToken(req);
    const candidate = extractTelemetryInput(req.body);
    const parsed = telemetryOverlaySchema.safeParse(candidate);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
      throw badRequest(`状态数据结构非法：${issues.join('; ')}`);
    }
    const input = parsed.data;
    if (
      input.stackerStates === undefined &&
      input.conveyorStates === undefined &&
      input.cranes === undefined &&
      input.conveyors === undefined &&
      input.conveyorPhase === undefined
    ) {
      throw badRequest('状态请求至少包含 stackerStates / conveyorStates / cranes / conveyors / conveyorPhase 之一');
    }
    const { applied, snapshot } = telemetry.setOverlay(input, Date.now());
    ok(res, {
      accepted: true,
      applied,
      mode: config.pipeline.source.mode,
      note: applied ? 'S7 整块状态已更新' : 'simulator 模式下仍使用内置演示遥测；覆盖已保存，切换真实模式后生效',
      counts: {
        cranes: snapshot.cranes.length,
        conveyors: snapshot.conveyors.length,
        stackerStates: snapshot.stackerStates?.length ?? 0,
        conveyorStates: snapshot.conveyorStates?.length ?? 0,
        conveyorLines: snapshot.conveyors.filter((c) => c.id).length,
      },
      ts: snapshot.ts,
    });
  });

  /* ------------------------------- 库位 / 托盘查询 ------------------------- */
  // 只读代理到 WCS（数据接入配置见 config/visu.yaml）；不提供任何写回 WCS 的接口。
  // 非 visu 模式时返回 503 并提示当前模式，避免误以为库位数据已接入。

  const requireVisu = (): VisuSource => {
    if (!visuSource) {
      throw serviceUnavailable(
        `WCS 库位/托盘接入未启用：请检查 config/visu.yaml 的 enabled（当前 ${config.visu.enabled}）与 baseUrl，或把 source.mode 改为 visu`,
      );
    }
    return visuSource;
  };

  /** WCS 侧不可用（网络/HTTP/业务错误）统一映射为 502，并保留原因。 */
  const visuCall = async <T>(fn: (v: VisuSource) => Promise<T>): Promise<T> => {
    const v = requireVisu();
    try {
      return await fn(v);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`库位/托盘查询失败: ${message}`);
      throw new HttpError(502, `WCS 数据源不可用：${message}`, 'WCS_UNAVAILABLE');
    }
  };

  // 注意：静态路径 /api/locations/detail 必须注册在 /api/locations/:locId 之前，
  // 否则 "detail" 会被当作 locId 命中并因非数字而 400。
  const wantFresh = (req: Request): boolean => firstQuery(req.query.fresh) === '1' || firstQuery(req.query.fresh) === 'true';

  app.get('/api/locations/slot', async (req: Request, res: Response) => {
    const rackId = String(req.query.rackId ?? '').trim();
    const bay = Number(req.query.bay);
    const level = Number(req.query.level);
    if (!/^R-R\d{2}-\d$/.test(rackId)) throw badRequest('rackId 形如 R-R04-2');
    if (!Number.isInteger(bay) || !Number.isInteger(level)) throw badRequest('bay / level 必须为整数（0 起）');
    const fresh = wantFresh(req);
    const coord = await visuCall(async (v) => {
      const c = v.coordFromSlot(rackId, bay, level);
      if (!c) throw badRequest(`货位坐标超出配置范围：rackId=${rackId} bay=${bay} level=${level}`);
      return v.getLocationDetailByCoord(c, { fresh });
    });
    if (!coord) throw notFound(`库位不存在：rackId=${rackId} bay=${bay} level=${level}`);
    ok(res, coord);
  });

  app.get('/api/locations/detail', async (req: Request, res: Response) => {
    const int = (name: string, min: number, max: number): number => {
      const raw = req.query[name];
      const num = Number(Array.isArray(raw) ? raw[0] : raw);
      if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
        throw badRequest(`查询参数 ${name} 必须为 ${min}..${max} 的整数`);
      }
      return num;
    };
    const ranges = config.visu.inventory.ranges;
    const q = {
      gang: int('gang', ranges.gang[0], ranges.gang[1]),
      rowNo: int('rowNo', ranges.rowno[0], ranges.rowno[1]),
      xPos: int('xPos', ranges.xpos[0], ranges.xpos[1]),
      yPos: int('yPos', ranges.ypos[0], ranges.ypos[1]),
      depth: int('depth', ranges.depth[0], ranges.depth[1]),
    };
    const detail = await visuCall((v) => v.getLocationDetailByCoord(q, { fresh: wantFresh(req) }));
    if (!detail) throw notFound(`库位不存在或不是 BIN 库位：gang=${q.gang} rowNo=${q.rowNo} xPos=${q.xPos} yPos=${q.yPos} depth=${q.depth}`);
    ok(res, detail);
  });

  app.get('/api/locations/:locId', async (req: Request, res: Response) => {
    const locId = String(req.params.locId ?? '').trim();
    if (!/^\d+$/.test(locId)) throw badRequest('locId 必须为数字字符串（WCS 库位主键）');
    const detail = await visuCall((v) => v.getLocationDetailById(locId));
    if (!detail) throw notFound(`库位不存在：${locId}`);
    ok(res, detail);
  });

  app.get('/api/pallets/conveyor', async (_req: Request, res: Response) => {
    ok(res, await visuCall((v) => v.getConveyorPallets()));
  });

  app.get('/api/pallets/:palletId/info', async (req: Request, res: Response) => {
    const palletId = String(req.params.palletId ?? '').trim();
    if (!/^\d+$/.test(palletId)) throw badRequest('palletId 必须为数字字符串（WCS 托盘主键）');
    const info = await visuCall((v) => v.getPalletInfo(palletId));
    if (!info) throw notFound(`托盘不存在：${palletId}`);
    ok(res, info);
  });

  app.get('/api/pallets/:palletId/location', async (req: Request, res: Response) => {
    const palletId = String(req.params.palletId ?? '').trim();
    if (!/^\d+$/.test(palletId)) throw badRequest('palletId 必须为数字字符串（WCS 托盘主键）');
    const info = await visuCall((v) => v.getPalletLocationInfo(palletId));
    if (!info) throw notFound(`托盘库位信息不存在：${palletId}`);
    ok(res, info);
  });

  /** 数据接入排障：WCS 适配器统计（轮询次数、货位快照、详情缓存命中）。 */
  app.get('/api/visu/status', (_req: Request, res: Response) => {
    ok(res, {
      mode: config.pipeline.source.mode,
      active: !!visuSource,
      stats: visuSource ? visuSource.getStats() : null,
    });
  });

  /* ------------------------------- 管理 / 演练 ----------------------------- */

  app.post('/api/admin/reload', (req: Request, res: Response) => {
    requireAdmin(req);
    let result: ReloadResult;
    try {
      result = reloadConfig();
    } catch (error) {
      if (error instanceof ConfigError) {
        // 校验失败：旧配置保持不变；返回 400 并附可读的字段级错误信息。
        logger.warn(`配置热重载被拒绝（保留旧配置）: ${error.message}`);
        throw badRequest(`配置校验失败，已保留旧配置：${error.message}`);
      }
      throw error;
    }
    logger.info(
      `配置热重载完成 configVersion=${result.configVersion}（之前 ${result.configVersionBefore}） devices=${result.devices} restartRequired=${result.restartRequired.join(',') || 'none'}`,
    );
    ok(res, result);
  });

  app.post('/api/demo/scenario', (req: Request, res: Response) => {
    requireAdmin(req);
    assertDemoAllowed();
    const body = bodyObject(req);
    const data = demo.handle(body as DemoBody);
    ok(res, data);
  });

  /* ---------------------------------- SSE ---------------------------------- */

  app.get('/api/stream', (req: Request, res: Response) => {
    sse.attach(req, res);
  });

  /* --------------------------------- 静态资源 ------------------------------ */

  const distDir = path.join(config.rootDir, 'dist');

  /* --------------------------------- 静态资源 / SPA ------------------------- */

  // 重要：本项目可能位于带前导 “.” 的路径下（如 .agents/worktrees/...）。给 res.sendFile 传绝对路径时，
  // send 模块会把路径中的 “.agents” 当作 dotfile 而返回 404 “Not Found”（即使文件存在）。
  // 因此统一用 { root: distDir } + 相对文件名 'index.html' 发送；express.static 本身基于 root 也安全。
  const distIndexPath = path.join(distDir, 'index.html');
  const distBuilt = (): boolean => existsSync(distIndexPath);
  const sendSpaIndex = (res: Response, next: NextFunction): void => {
    if (!distBuilt()) {
      next();
      return;
    }
    res.sendFile('index.html', { root: distDir, dotfiles: 'allow' }, (error?: unknown) => {
      if (error) next(error);
    });
  };

  // 未匹配的 /api/* → JSON 404（必须在静态资源 / SPA fallback 之前，避免 /api/xxx 被回退成 index.html）
  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
    next(notFound('接口不存在'));
  });

  // 显式根路径（先于静态中间件）：有 dist → index.html；未构建 → 交给后面的 JSON 提示。
  app.get('/', (_req: Request, res: Response, next: NextFunction) => {
    sendSpaIndex(res, next);
  });

  // 生产静态资源：<root>/dist；对“接受 HTML 的 GET 深路径”回退 index.html（SPA Router）。
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const wsPath = config.pipeline.push.wsPath;
    if (req.path === wsPath) {
      next();
      return;
    }
    if (!distBuilt()) {
      next();
      return;
    }
    const staticMiddleware = express.static(distDir, {
      index: false,
      fallthrough: true,
      etag: true,
      dotfiles: 'allow',
    });
    staticMiddleware(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      // 仅对浏览器页面导航（Accept 含 text/html）回退 index.html；资源/JSON 请求仍走 404。
      const acceptsHtml = (req.headers.accept ?? '').includes('text/html');
      if (req.method === 'GET' && acceptsHtml) {
        sendSpaIndex(res, next);
      } else {
        next();
      }
    });
  });

  // 根路径提示（仅在尚未构建前端 dist 时到达；便于确认服务在线）
  app.get('/', (_req: Request, res: Response) => {
    ok(res, {
      service: 'hengan-paperflow-twin',
      message:
        '后端在线。前端构建产物 dist/index.html 尚未生成：开发请访问 Vite（默认 http://localhost:5173，代理 /api 与 /ws），或执行前端构建后重启。',
      mode: config.pipeline.source.mode,
      health: '/api/health',
      bootstrap: '/api/bootstrap',
      wsPath: config.pipeline.push.wsPath,
      stream: '/api/stream',
      docs: 'docs/API.md',
    });
  });

  // 兜底 404（JSON）
  app.use((req: Request, _res: Response, next: NextFunction) => {
    next(notFound(`资源不存在: ${req.method} ${req.path}`));
  });

  // 统一 JSON 错误处理（必须保留 4 个参数）
  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    let status = 500;
    let message = '服务器内部错误';
    const err = error as { status?: unknown; statusCode?: unknown; type?: unknown; message?: unknown; name?: unknown };
    const rawStatus = typeof err?.status === 'number' ? err.status : typeof err?.statusCode === 'number' ? err.statusCode : undefined;
    if (error instanceof HttpError) {
      status = error.status;
      message = error.message;
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      message = '请求体不是合法 JSON';
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      message = '请求体过大（上限 1MB）';
    } else if (rawStatus !== undefined && rawStatus >= 400 && rawStatus < 600) {
      status = rawStatus;
      message = typeof err?.message === 'string' && err.message !== '' ? err.message : `请求失败 (${rawStatus})`;
    }
    if (status >= 500) {
      logger.error(`未处理异常 ${req.method} ${req.path}: ${describeError(error)}`, error instanceof Error && error.stack ? error.stack : '');
    } else {
      logger.debug(`请求错误 ${req.method} ${req.path} → ${status}: ${message}`);
    }
    res.status(status).json({ code: status, msg: message, data: null });
  });

  /* -------------------------------- 生命周期 ------------------------------- */

  let boundPort = 0;
  let boundHost = options.host ?? (env.HOST && env.HOST !== '' ? env.HOST : config.pipeline.server.host);
  const requestedPort = (() => {
    if (options.port !== undefined) return options.port;
    if (env.PORT !== undefined && env.PORT !== '') {
      const parsed = Number(env.PORT);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 65535) return parsed;
    }
    return config.pipeline.server.port;
  })();

  const getBaseUrl = (): string => {
    if (boundPort === 0 && !started) return '';
    const hostForUrl = boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
    return `http://${hostForUrl}:${boundPort}`;
  };

  const start = async (): Promise<{ port: number; host: string; baseUrl: string }> => {
    if (started) return { port: boundPort, host: boundHost, baseUrl: getBaseUrl() };
    if (stopping) throw new Error('运行时正在停止，无法重新启动');
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        httpServer.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(requestedPort, options.host ?? (env.HOST && env.HOST !== '' ? env.HOST : config.pipeline.server.host));
    });
    const address = httpServer.address();
    if (address && typeof address === 'object') {
      boundPort = address.port;
      boundHost = address.address;
    }
    started = true;
    timersStarted = true;
    hub.start();
    sse.start();
    schedulePushTimers();
    simulator.start();
    try {
      startSourceAdapter();
    } catch (error) {
      logger.error('数据源适配器启动失败（HTTP/WS 仍可用）', describeError(error));
    }
    if (!options.disablePruneTimer) {
      pruneTimer = setInterval(() => {
        if (stopping || service.getStore().isClosed) return;
        try {
          const pruned = service.prune(config.pipeline.storage.retentionDays, Date.now());
          if (pruned.alarms + pruned.events + pruned.audits > 0) {
            logger.info(`保留期清理：alarms=${pruned.alarms} events=${pruned.events} audits=${pruned.audits}`);
          }
        } catch (error) {
          logger.warn('保留期清理失败', describeError(error));
        }
      }, 10 * 60_000);
      pruneTimer.unref?.();
    }
    return { port: boundPort, host: boundHost, baseUrl: getBaseUrl() };
  };

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      stopping = true;
      timersStarted = false;
      if (telemetryTimer) clearInterval(telemetryTimer);
      if (metricsTimer) clearInterval(metricsTimer);
      if (pruneTimer) clearInterval(pruneTimer);
      telemetryTimer = null;
      metricsTimer = null;
      pruneTimer = null;
      try {
        simulator.stop();
      } catch (error) {
        logger.warn('停止模拟器异常', describeError(error));
      }
      await stopSourceAdapter();
      try {
        sse.stop();
      } catch {
        /* ignore */
      }
      try {
        await hub.stop();
      } catch (error) {
        logger.warn('停止 WS Hub 异常', describeError(error));
      }
      await new Promise<void>((resolve) => {
        if (!httpServer.listening) {
          resolve();
          return;
        }
        let settled = false;
        const done = (): void => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          httpServer.close(() => done());
          httpServer.closeIdleConnections?.();
          const force = setTimeout(() => {
            try {
              httpServer.closeAllConnections?.();
            } catch {
              /* ignore */
            }
            done();
          }, 400);
          force.unref?.();
        } catch {
          done();
        }
      });
      try {
        store.close();
      } catch (error) {
        logger.warn('关闭数据库异常', describeError(error));
      }
      started = false;
    })();
    return stopPromise;
  };

  const runtime: Runtime = {
    app,
    httpServer,
    service,
    store,
    hub,
    sse,
    simulator,
    demo,
    telemetry,
    logger,
    dbPath,
    storageDir,
    startedAtMs,
    getConfig: () => config,
    getLinkMetrics,
    getInventory,
    getVisuStats: () => (visuSource ? { ...visuSource.getStats() } : null),
    reloadConfig,
    start,
    stop,
    getPort: () => boundPort,
    getBaseUrl,
  };
  return runtime;
}

/** 诊断：判断 dist 是否已构建（脚本/测试用）。 */
export function distIsBuilt(rootDir: string): boolean {
  try {
    return statSync(path.join(rootDir, 'dist', 'index.html')).isFile();
  } catch {
    return false;
  }
}

export type { AlarmRow, AlarmRecord, ServerMessage, TelemetrySnapshot, DeviceView, AlarmEnrichment };
