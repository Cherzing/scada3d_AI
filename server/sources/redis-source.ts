/**
 * Redis Streams 数据源适配器（source.mode=redis-streams）。
 *
 * 消费组语义（至少一次 + 业务幂等）：
 *  - 启动时 XGROUP CREATE <stream> <group> 0 MKSTREAM（已存在则忽略 BUSYGROUP）；
 *  - 循环 XREADGROUP GROUP <group> <consumer> COUNT <batch> BLOCK <blockMs> STREAMS <stream> '>'；
 *  - 每条消息经 parseStreamFields → AlarmService.ingest（eventId 幂等）；成功后才 XACK；
 *  - 处理异常的消息不 ACK，留在 Pending Entries List；周期（recoverIntervalMs）用 XAUTOCLAIM 认领
 *    idle 超过 pendingIdleMs 的 pending 消息并重试，成功后 XACK；
 *  - 无法解析的毒消息：记错误日志后 XACK 丢弃（避免永久占用 pending；死信队列由部署侧按日志补充）；
 *  - Redis 不可用：ioredis 自动重连，循环捕获错误后指数退避（≤5s）重试，不崩溃；
 *    link.connected 由 onStatusChange 反映为 false，HTTP/WS 继续可用（降级）。
 */
import { Redis } from 'ioredis';
import type { AlarmService } from '../alarm-service.js';
import type { SourceRedisConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { parseStreamFields, parseXAutoClaimReply, parseXReadGroupReply, type StreamEntry } from './parse.js';

export interface RedisSourceOptions {
  config: SourceRedisConfig;
  service: AlarmService;
  logger: Logger;
  onStatusChange?: (connected: boolean, detail?: string) => void;
  /** pending 消息被认领前的最小 idle 时间，默认 30000ms。 */
  pendingIdleMs?: number;
  /** pending 恢复扫描周期，默认 15000ms。 */
  recoverIntervalMs?: number;
}

const ERROR_LOG_INTERVAL_MS = 10_000;
const MAX_BACKOFF_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export class RedisStreamsSource {
  private readonly config: SourceRedisConfig;
  private readonly service: AlarmService;
  private readonly logger: Logger;
  private readonly onStatusChange?: (connected: boolean, detail?: string) => void;
  private readonly pendingIdleMs: number;
  private readonly recoverIntervalMs: number;

  private client: Redis | null = null;
  private loopPromise: Promise<void> | null = null;
  private stopping = false;
  private connectedFlag = false;
  private groupReady = false;
  private lastErrorLogMs = 0;
  private errorCount = 0;
  private processedCount = 0;
  private reclaimedCount = 0;
  private malformedCount = 0;

  constructor(options: RedisSourceOptions) {
    this.config = options.config;
    this.service = options.service;
    this.logger = options.logger;
    this.onStatusChange = options.onStatusChange;
    this.pendingIdleMs = options.pendingIdleMs ?? 30_000;
    this.recoverIntervalMs = options.recoverIntervalMs ?? 15_000;
  }

  get connected(): boolean {
    return this.connectedFlag && !this.stopping;
  }

  get stats(): { processed: number; reclaimed: number; malformed: number; errors: number; connected: boolean } {
    return {
      processed: this.processedCount,
      reclaimed: this.reclaimedCount,
      malformed: this.malformedCount,
      errors: this.errorCount,
      connected: this.connected,
    };
  }

  start(): void {
    if (this.client) return;
    this.stopping = false;
    const cfg = this.config;
    this.logger.info(
      `连接 Redis Streams ${cfg.url}（stream=${cfg.stream}, group=${cfg.group}, consumer=${cfg.consumer}, blockMs=${cfg.blockMs}, batch=${cfg.batch}）`,
    );
    const client = new Redis(cfg.url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 5000,
      retryStrategy: (times: number) => Math.min(500 * Math.max(1, times), MAX_BACKOFF_MS),
    });
    this.client = client;

    client.on('ready', () => {
      this.connectedFlag = true;
      this.logger.info('Redis 连接就绪');
      this.onStatusChange?.(true, 'Redis ready');
    });
    client.on('close', () => {
      if (this.connectedFlag) this.logger.warn('Redis 连接关闭');
      this.connectedFlag = false;
      this.onStatusChange?.(false, 'Redis closed');
    });
    client.on('end', () => {
      this.connectedFlag = false;
      this.onStatusChange?.(false, 'Redis ended');
    });
    client.on('error', (error: Error) => {
      this.errorCount += 1;
      this.connectedFlag = false;
      this.onStatusChange?.(false, error.message);
      this.logThrottled(`Redis 连接错误: ${error.message}`);
    });

    // 主动 connect（lazyConnect）；失败由 retryStrategy 自动重试。
    void client.connect().catch((error: unknown) => {
      this.errorCount += 1;
      this.connectedFlag = false;
      this.onStatusChange?.(false, errorMessage(error));
      this.logThrottled(`Redis 首次连接失败（将自动重试）: ${errorMessage(error)}`);
    });
    this.loopPromise = this.loop().catch((error: unknown) => {
      this.logger.error('Redis 消费循环异常退出', errorMessage(error));
    });
  }

  private async ensureGroup(client: Redis): Promise<void> {
    try {
      await client.xgroup('CREATE', this.config.stream, this.config.group, '0', 'MKSTREAM');
      this.logger.info(`已创建 Redis Streams 消费组 ${this.config.group}（stream=${this.config.stream}, 起始 ID 0）`);
    } catch (error) {
      const message = errorMessage(error);
      if (message.includes('BUSYGROUP')) {
        this.logger.info(`Redis Streams 消费组已存在: ${this.config.group}`);
        return;
      }
      throw error;
    }
  }

  /** 处理一批 Stream 条目：成功处理后 XACK；解析失败记日志后 XACK 丢弃；处理异常则保留 pending。 */
  private async processEntries(client: Redis, entries: StreamEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const ackedIds: string[] = [];
    for (const entry of entries) {
      const parsed = parseStreamFields(entry.rawFields);
      if (!parsed.ok) {
        this.malformedCount += 1;
        this.logger.warn(`Redis Streams 毒消息 id=${entry.id} 无法解析，已 ACK 丢弃: ${parsed.error}`);
        ackedIds.push(entry.id);
        continue;
      }
      if (parsed.events.length === 0) {
        ackedIds.push(entry.id);
        continue;
      }
      // 失败会抛出 → 该条及之后的消息不 ACK，留在 pending 由 XAUTOCLAIM 重试。
      const result = this.service.ingest(parsed.events, { defaultSource: 'http' });
      if (result.rejected > 0) {
        this.logger.warn(
          `Redis Streams 条目 id=${entry.id} 含非法事件（已处理合法部分）: rejected=${result.rejected} first=${result.errors[0]?.reason ?? ''}`,
        );
      }
      ackedIds.push(entry.id);
      this.processedCount += 1;
    }
    if (ackedIds.length > 0) {
      try {
        await client.xack(this.config.stream, this.config.group, ...ackedIds);
      } catch (error) {
        // ACK 失败：消息会被重新投递（至少一次），服务端按 eventId 幂等。
        this.errorCount += 1;
        this.logger.warn(`Redis XACK 失败（消息将重投，由 eventId 幂等兜底）: ${errorMessage(error)}`);
      }
    }
  }

  /** 认领并重试长时间未 ACK 的 pending 消息（本 consumer 或其它 consumer 崩溃遗留）。 */
  private async recoverPending(client: Redis): Promise<void> {
    let reply: unknown;
    try {
      reply = await client.xautoclaim(
        this.config.stream,
        this.config.group,
        this.config.consumer,
        this.pendingIdleMs,
        '0-0',
        'COUNT',
        this.config.batch,
      );
    } catch (error) {
      const message = errorMessage(error);
      if (message.includes('NOGROUP')) {
        this.groupReady = false;
        return;
      }
      throw error;
    }
    const { entries } = parseXAutoClaimReply(reply);
    if (entries.length === 0) return;
    this.reclaimedCount += entries.length;
    this.logger.info(`XAUTOCLAIM 认领 ${entries.length} 条 pending 消息并重试`);
    await this.processEntries(client, entries);
  }

  private async loop(): Promise<void> {
    const cfg = this.config;
    let lastRecoverAt = 0;
    let backoffMs = 500;
    while (!this.stopping) {
      const client = this.client;
      if (!client) break;
      if (client.status !== 'ready') {
        await sleep(300);
        continue;
      }
      try {
        if (!this.groupReady) {
          await this.ensureGroup(client);
          this.groupReady = true;
          this.connectedFlag = true;
          this.onStatusChange?.(true, 'Redis consumer ready');
        }
        const now = Date.now();
        if (now - lastRecoverAt >= this.recoverIntervalMs) {
          lastRecoverAt = now;
          await this.recoverPending(client);
        }
        const reply: unknown = await client.xreadgroup(
          'GROUP',
          cfg.group,
          cfg.consumer,
          'COUNT',
          String(cfg.batch),
          'BLOCK',
          String(cfg.blockMs),
          'STREAMS',
          cfg.stream,
          '>',
        );
        backoffMs = 500;
        const entries = parseXReadGroupReply(reply);
        if (entries.length > 0) {
          await this.processEntries(client, entries);
        }
      } catch (error) {
        if (this.stopping) break;
        const message = errorMessage(error);
        this.errorCount += 1;
        this.connectedFlag = false;
        this.onStatusChange?.(false, message);
        this.logThrottled(`Redis Streams 读取失败（${backoffMs}ms 后重试）: ${message}`);
        await sleep(backoffMs + Math.floor(Math.random() * 200));
        backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
      }
    }
  }

  private logThrottled(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorLogMs < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLogMs = now;
    this.logger.warn(message);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.connectedFlag = false;
    const client = this.client;
    this.client = null;
    this.onStatusChange?.(false, 'Redis stopped');
    try {
      // disconnect 会立即断开阻塞中的 XREADGROUP；未 ACK 的消息仍保留在 pending 中，下次启动重试。
      client?.disconnect();
    } catch {
      /* ignore */
    }
    if (this.loopPromise) {
      await Promise.race([this.loopPromise.catch(() => undefined), sleep(1500)]);
      this.loopPromise = null;
    }
  }
}
