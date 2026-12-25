/**
 * 实时推送层：WebSocket（主通道）+ SSE（兜底）+ 断线续传环形缓冲。
 *
 * 序号语义（每个带 seq 的 WS 消息全局严格递增）：
 *  - telemetry / metrics / alarm / config.reloaded / demo.event 每次广播都分配新 seq（持久化到 meta.seq）；
 *  - 连接建立后的首包组合：
 *      · 无 lastSeq（或 lastSeq 不可续传/为 0/越界）： hello.seq = s-1 → snapshot.seq = s（s 为本次新分配）
 *      · lastSeq 可续传（1 ≤ lastSeq ≤ currentSeq 且未被环形缓冲淘汰）： hello.seq = lastSeq → 重放 seq > lastSeq 的事实消息
 *        （不发送 snapshot）；重放结束后新产生的事件 seq 继续递增；
 *      · 重连时数据已超界/服务重启且 lastSeq 落后：回退 snapshot（全量状态），客户端据此重建；
 *  - 只有事实类消息（alarm / config.reloaded / demo.event / resync.required）进入环形缓冲；
 *    telemetry 与 metrics 可丢、不重放。若客户端 lastSeq 落在已淘汰区间则必须回退 snapshot。
 *  - 客户端 `resync`：返回一条新 snapshot（分配新 seq，不必先 hello）。
 *  - 客户端 `ping`：返回 `pong`（带 echo，不占 seq）。
 *  - 协议层 ws ping/pong 心跳：服务端每 heartbeatMs 发 ping，上一轮未 pong 的连接被 terminate。
 *
 * 背压：单连接 bufferedAmount 过大时丢弃 telemetry（>512KB）/ metrics（>1MB），alarm 始终保留；
 * alarm 积压超过 16MB 才强制断开慢客户端，避免服务端内存无限增长。
 * lastSeq 获取优先级：URL `?lastSeq=N` > 客户端 hello.lastSeq；未携带 lastSeq 时服务端等待 40ms 让 hello 先到，
 * 超时后按“首连”发送 hello+snapshot（因此不主动发 hello 的客户端也能在 ~40ms 内收到首屏）。
 */
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { PROTOCOL_VERSION } from '../shared/protocol.js';
import type {
  HelloMessage,
  InventoryMessage,
  MetricsMessage,
  PongMessage,
  SnapshotMessage,
  TelemetryMessage,
} from './protocol-types.js';
import type { DurableMessage } from './protocol-types.js';
import type { LoadedConfig } from './config.js';
import type { Logger } from './logger.js';

const INITIAL_GRACE_MS = 80;
const TELEMETRY_BACKPRESSURE_BYTES = 512 * 1024;
const METRICS_BACKPRESSURE_BYTES = 1024 * 1024;
const DURABLE_HARD_LIMIT_BYTES = 16 * 1024 * 1024;
const SSE_METRICS_BACKPRESSURE_BYTES = 256 * 1024;
const SSE_HEARTBEAT_MS = 15_000;

/* ------------------------------ 环形重放缓冲 ------------------------------ */

export class ReplayBuffer {
  private entries: DurableMessage[] = [];
  private capacity: number;
  private baselineSeq: number;
  private evictedUpToSeq: number;

  constructor(capacity: number, baselineSeq: number) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.baselineSeq = baselineSeq;
    // 重启后缓冲为空：早于 baselineSeq 的 lastSeq 一律回退 snapshot（内存缓冲无法回放重启前增量）。
    this.evictedUpToSeq = baselineSeq;
  }

  get length(): number {
    return this.entries.length;
  }

  get cap(): number {
    return this.capacity;
  }

  /** 小于等于该值的 lastSeq 意味着可能已有事实消息被淘汰 → 必须 snapshot。 */
  get floorSeq(): number {
    return Math.max(this.baselineSeq, this.evictedUpToSeq);
  }

  push(message: DurableMessage): void {
    this.entries.push(message);
    while (this.entries.length > this.capacity) {
      const evicted = this.entries.shift();
      if (evicted && evicted.seq > this.evictedUpToSeq) this.evictedUpToSeq = evicted.seq;
    }
  }

  resize(capacity: number): void {
    this.capacity = Math.max(1, Math.floor(capacity));
    while (this.entries.length > this.capacity) {
      const evicted = this.entries.shift();
      if (evicted && evicted.seq > this.evictedUpToSeq) this.evictedUpToSeq = evicted.seq;
    }
  }

  /**
   * 判断 lastSeq 能否续传：能则返回 seq > lastSeq 的事实消息（可能为空数组）；
   * 不能（lastSeq=0、非整数、超过当前 seq、或已被淘汰/早于重启基线）返回 null。
   */
  replayAfter(lastSeq: number, currentSeq: number): DurableMessage[] | null {
    if (!Number.isFinite(lastSeq) || !Number.isInteger(lastSeq)) return null;
    if (lastSeq <= 0 || lastSeq > currentSeq) return null;
    if (lastSeq < this.floorSeq) return null;
    return this.entries.filter((message) => message.seq > lastSeq);
  }

  snapshotEntries(): DurableMessage[] {
    return [...this.entries];
  }
}

/* --------------------------------- 依赖 ---------------------------------- */

export interface WsHubDeps {
  getConfig: () => LoadedConfig;
  getEpoch: () => string;
  currentSeq: () => number;
  allocateSeq: () => number;
  buildSnapshot: (seq: number) => SnapshotMessage;
  buildMetrics: (seq: number) => MetricsMessage;
  buildTelemetry: (seq: number) => TelemetryMessage;
  onReplay: (count: number) => void;
  logger: Logger;
}

interface WsClient {
  ws: WebSocket;
  isAlive: boolean;
  initialSent: boolean;
  initialTimer: NodeJS.Timeout | null;
  remote: string;
  connectedAtMs: number;
  lastSeqSent: number;
}

/* --------------------------------- WS Hub -------------------------------- */

export class WsHub {
  readonly ring: ReplayBuffer;
  private readonly wss: WebSocketServer;
  private readonly server: HttpServer;
  private readonly deps: WsHubDeps;
  private readonly clients = new Set<WsClient>();
  private readonly logger: Logger;
  private wsPath: string;
  private heartbeatMs: number;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly upgradeHandler: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  private started = false;

  constructor(
    server: HttpServer,
    options: { wsPath: string; heartbeatMs: number; replayBufferSize: number },
    deps: WsHubDeps,
  ) {
    this.server = server;
    this.wsPath = options.wsPath;
    this.heartbeatMs = options.heartbeatMs;
    this.deps = deps;
    this.logger = deps.logger;
    this.ring = new ReplayBuffer(options.replayBufferSize, deps.currentSeq());
    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 64 * 1024,
      clientTracking: false,
    });
    this.wss.on('connection', (ws, req) => this.onConnection(ws, req));
    this.wss.on('error', (error) => this.logger.warn('WebSocketServer 错误', error));
    this.upgradeHandler = (req, socket, head) => this.handleUpgrade(req, socket, head);
  }

  get clientCount(): number {
    let count = 0;
    for (const client of this.clients) if (client.ws.readyState === WebSocket.OPEN) count += 1;
    return count;
  }

  get bufferDepth(): number {
    return this.ring.length;
  }

  get bufferCapacity(): number {
    return this.ring.cap;
  }

  get path(): string {
    return this.wsPath;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.server.on('upgrade', this.upgradeHandler);
    this.startHeartbeat();
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => this.heartbeatTick(), this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private heartbeatTick(): void {
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (!client.isAlive) {
        this.logger.warn(`WS 心跳超时，断开慢/死连接 ${client.remote}`);
        try {
          client.ws.terminate();
        } catch {
          /* ignore */
        }
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        /* 下一次 tick 会清理 */
      }
    }
  }

  /** 配置热重载：更新心跳周期与环形缓冲容量（wsPath 变更需重启，由调用方忽略）。 */
  updateOptions(options: { heartbeatMs?: number; replayBufferSize?: number }): void {
    if (options.replayBufferSize !== undefined) this.ring.resize(options.replayBufferSize);
    if (options.heartbeatMs !== undefined && options.heartbeatMs !== this.heartbeatMs) {
      this.heartbeatMs = options.heartbeatMs;
      if (this.started) this.startHeartbeat();
    }
  }

  /* ------------------------------- 连接接入 ------------------------------- */

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== this.wsPath) {
      socket.destroy();
      return;
    }
    // 不做 Origin 拦截（局域网大屏/调试工具均可连接；生产由反向代理限制来源）。
    try {
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
    } catch (error) {
      this.logger.warn('WS 升级失败', error);
      socket.destroy();
    }
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      url = new URL('http://localhost/');
    }
    const client: WsClient = {
      ws,
      isAlive: true,
      initialSent: false,
      initialTimer: null,
      remote: req.socket.remoteAddress ?? 'unknown',
      connectedAtMs: Date.now(),
      lastSeqSent: 0,
    };
    this.clients.add(client);
    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      client.isAlive = true;
      if (isBinary) return;
      this.onClientMessage(client, data.toString());
    });
    ws.on('close', () => this.cleanupClient(client));
    ws.on('error', (error) => {
      this.logger.debug(`WS 客户端错误 ${client.remote}`, error instanceof Error ? error.message : error);
      this.cleanupClient(client);
    });

    // 优先使用 URL ?lastSeq=N（Lead 约定：优先于 hello.lastSeq）
    if (url.searchParams.has('lastSeq')) {
      const raw = url.searchParams.get('lastSeq');
      const parsed = raw === null || raw.trim() === '' ? NaN : Number(raw);
      this.deliverInitial(client, parsed);
      return;
    }
    // 给 in-band hello 一个极短窗口；超时则按首连 hello+snapshot 处理。
    client.initialTimer = setTimeout(() => {
      client.initialTimer = null;
      if (!client.initialSent && ws.readyState === WebSocket.OPEN) this.deliverInitial(client, null);
    }, INITIAL_GRACE_MS);
    client.initialTimer.unref?.();
  }

  private cleanupClient(client: WsClient): void {
    if (client.initialTimer) {
      clearTimeout(client.initialTimer);
      client.initialTimer = null;
    }
    this.clients.delete(client);
  }

  private onClientMessage(client: WsClient, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return; // 非法 JSON 忽略（协议未定义 error 消息）
    }
    if (parsed === null || typeof parsed !== 'object') return;
    const message = parsed as { type?: unknown; lastSeq?: unknown; ts?: unknown };
    if (message.type === 'hello') {
      if (client.initialTimer) {
        clearTimeout(client.initialTimer);
        client.initialTimer = null;
      }
      if (!client.initialSent) {
        const lastSeq = typeof message.lastSeq === 'number' && Number.isFinite(message.lastSeq) ? message.lastSeq : null;
        this.deliverInitial(client, lastSeq);
      }
      // 已发送过首包后再发 hello：忽略（客户端可直接发 resync 重新拿 snapshot）。
      return;
    }
    if (message.type === 'resync') {
      if (client.initialTimer) {
        clearTimeout(client.initialTimer);
        client.initialTimer = null;
      }
      client.initialSent = true;
      const seq = this.deps.allocateSeq();
      client.lastSeqSent = seq;
      this.sendSnapshotOnly(client, seq);
      return;
    }
    if (message.type === 'ping') {
      const pong: PongMessage = { type: 'pong', ts: new Date().toISOString() };
      if (typeof message.ts === 'number' && Number.isFinite(message.ts)) pong.echo = message.ts;
      this.send(client, pong);
      return;
    }
    // 未知类型忽略
  }

  private hello(seq: number): HelloMessage {
    return {
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      serverTime: new Date().toISOString(),
      epoch: this.deps.getEpoch(),
      seq,
      mode: this.deps.getConfig().pipeline.source.mode,
    };
  }

  /** 发送 hello + (snapshot | replay)。lastSeq 可续传时只重放；否则回退 snapshot。 */
  private deliverInitial(client: WsClient, lastSeq: number | null): void {
    if (client.initialSent) return;
    client.initialSent = true;
    const currentSeq = this.deps.currentSeq();
    const replay = lastSeq !== null ? this.ring.replayAfter(lastSeq, currentSeq) : null;

    if (lastSeq !== null && replay !== null) {
      client.lastSeqSent = lastSeq;
      this.send(client, this.hello(lastSeq));
      for (const message of replay) {
        this.send(client, message);
        if (message.seq > client.lastSeqSent) client.lastSeqSent = message.seq;
      }
      if (replay.length > 0) this.deps.onReplay(replay.length);
      this.logger.debug(`WS 续传 lastSeq=${lastSeq}，重放 ${replay.length} 条事实消息`);
      return;
    }

    // 首连 / lastSeq=0 / 越界 / 已淘汰 / 重启基线之后 → hello + snapshot
    const seq = this.deps.allocateSeq();
    client.lastSeqSent = seq;
    this.send(client, this.hello(seq - 1));
    this.sendSnapshotOnly(client, seq);
  }

  private sendSnapshotOnly(client: WsClient, seq: number): void {
    const snapshot = this.deps.buildSnapshot(seq);
    this.send(client, snapshot);
  }

  private send(client: WsClient, message: unknown): boolean {
    const ws = client.ws;
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch (error) {
      this.logger.debug('WS 发送失败，清理连接', error instanceof Error ? error.message : error);
      this.cleanupClient(client);
      return false;
    }
  }

  /* ------------------------------- 广播接口 ------------------------------- */

  /** 事实类消息：入环形缓冲并广播给所有已发首包的 OPEN 客户端（不受背压丢弃）。 */
  publishDurable(message: DurableMessage): void {
    this.ring.push(message);
    for (const client of this.clients) {
      if (!client.initialSent) continue; // 尚未发首包的连接由 snapshot 覆盖当前状态
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > DURABLE_HARD_LIMIT_BYTES) {
        this.logger.warn(`WS 客户端积压超过 ${DURABLE_HARD_LIMIT_BYTES} 字节，强制断开 ${client.remote}`);
        try {
          client.ws.terminate();
        } catch {
          /* ignore */
        }
        this.cleanupClient(client);
        continue;
      }
      this.send(client, message);
    }
  }

  /** 高频遥测：bufferedAmount 过大的客户端直接丢弃本轮（下一轮再补全量快照）。 */
  publishTelemetry(message: TelemetryMessage): void {
    for (const client of this.clients) {
      if (!client.initialSent) continue;
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > TELEMETRY_BACKPRESSURE_BYTES) continue;
      this.send(client, message);
      if (message.seq > client.lastSeqSent) client.lastSeqSent = message.seq;
    }
  }

  publishMetrics(message: MetricsMessage): void {
    for (const client of this.clients) {
      if (!client.initialSent) continue;
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > METRICS_BACKPRESSURE_BYTES) continue;
      this.send(client, message);
      if (message.seq > client.lastSeqSent) client.lastSeqSent = message.seq;
    }
  }

  /** 货位占用快照刷新（低频、可丢）：只发给已发首包的 OPEN 客户端。 */
  publishInventory(message: InventoryMessage): void {
    for (const client of this.clients) {
      if (!client.initialSent) continue;
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > METRICS_BACKPRESSURE_BYTES) continue;
      this.send(client, message);
      if (message.seq > client.lastSeqSent) client.lastSeqSent = message.seq;
    }
  }

  async stop(): Promise<void> {
    if (!this.started) {
      this.clients.clear();
      return;
    }
    this.started = false;
    this.server.off('upgrade', this.upgradeHandler);
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      if (client.initialTimer) clearTimeout(client.initialTimer);
      client.initialTimer = null;
      try {
        if (client.ws.readyState === WebSocket.OPEN) client.ws.close(1001, 'server shutting down');
        else client.ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    await new Promise<void>((resolve) => {
      try {
        this.wss.close(() => resolve());
      } catch {
        resolve();
      }
      // 兜底：个别客户端不回应 close 帧时不要无限等待
      setTimeout(resolve, 500).unref?.();
    });
  }
}

/* --------------------------------- SSE Hub -------------------------------- */

interface SseClient {
  res: import('node:http').ServerResponse;
  lastSeq: number;
}

export interface SseHubDeps {
  ring: ReplayBuffer;
  currentSeq: () => number;
  allocateSeq: () => number;
  buildSnapshot: (seq: number) => SnapshotMessage;
  hello: (seq: number) => HelloMessage;
  onReplay: (count: number) => void;
  logger: Logger;
}

/**
 * SSE 兜底通道（GET /api/stream）。消息与 WS 的 ServerMessage 完全一致：
 *  event: hello | snapshot | alarm | metrics | config.reloaded | demo.event  （telemetry 不通过 SSE 推送）
 *  id: seq（浏览器重连时作为 Last-Event-ID 自动带回，可续传事实消息；否则回退 snapshot）。
 * 支持 `Last-Event-ID` 头或 `?lastSeq=`。心跳为注释行 `: ping`。
 */
export class SseHub {
  private readonly clients = new Set<SseClient>();
  private readonly deps: SseHubDeps;
  private readonly logger: Logger;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(deps: SseHubDeps) {
    this.deps = deps;
    this.logger = deps.logger;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  start(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        try {
          client.res.write(`: ping ${Date.now()}\n\n`);
        } catch {
          this.remove(client);
        }
      }
    }, SSE_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  attach(req: IncomingMessage, res: import('node:http').ServerResponse): void {
    const url = new URL(req.url ?? '/api/stream', 'http://localhost');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 3000\n\n');
    const client: SseClient = { res, lastSeq: 0 };
    this.clients.add(client);
    req.on('close', () => this.remove(client));
    res.on('close', () => this.remove(client));
    res.on('error', () => this.remove(client));

    const rawLast = req.headers['last-event-id'] ?? url.searchParams.get('lastSeq');
    const lastRaw = Array.isArray(rawLast) ? rawLast[0] : rawLast;
    const lastSeq = lastRaw !== undefined && lastRaw !== null && String(lastRaw).trim() !== '' ? Number(lastRaw) : null;
    const currentSeq = this.deps.currentSeq();
    const replay = lastSeq !== null && Number.isFinite(lastSeq) ? this.deps.ring.replayAfter(lastSeq, currentSeq) : null;

    if (lastSeq !== null && replay !== null) {
      client.lastSeq = lastSeq;
      this.write(client, this.deps.hello(lastSeq));
      for (const message of replay) this.write(client, message);
      if (replay.length > 0) this.deps.onReplay(replay.length);
      return;
    }
    const seq = this.deps.allocateSeq();
    client.lastSeq = seq;
    this.write(client, this.deps.hello(seq - 1));
    this.write(client, this.deps.buildSnapshot(seq));
  }

  private write(client: SseClient, message: { type: string; seq?: number }): void {
    try {
      const id = typeof message.seq === 'number' ? `id: ${message.seq}\n` : '';
      client.res.write(`${id}event: ${message.type}\ndata: ${JSON.stringify(message)}\n\n`);
      if (typeof message.seq === 'number' && message.seq > client.lastSeq) client.lastSeq = message.seq;
    } catch (error) {
      this.logger.debug('SSE 写入失败，移除客户端', error instanceof Error ? error.message : error);
      this.remove(client);
    }
  }

  /** 事实消息 + metrics / inventory 通过 SSE 广播；telemetry 不推（降低窄带/代理缓冲压力）。 */
  publish(
    message:
      | SnapshotMessage
      | DurableMessage
      | MetricsMessage
      | InventoryMessage
      | { type: 'config.reloaded' }
      | { type: 'demo.event' },
  ): void {
    const isEphemeral = message.type === 'metrics' || message.type === 'inventory';
    for (const client of this.clients) {
      if (isEphemeral && client.res.writableLength > SSE_METRICS_BACKPRESSURE_BYTES) continue;
      this.write(client, message as { type: string; seq?: number });
    }
  }

  private remove(client: SseClient): void {
    if (!this.clients.delete(client)) return;
    try {
      if (!client.res.writableEnded) client.res.end();
    } catch {
      /* ignore */
    }
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of [...this.clients]) this.remove(client);
  }
}
