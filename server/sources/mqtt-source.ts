/**
 * MQTT 数据源适配器（source.mode=mqtt）。
 *
 * - 使用 mqtt 包订阅 pipeline.source.mqtt.topic，QoS 默认 1（至少一次；重复由 eventId 幂等兜底）；
 * - 消息体：AlarmEventInput 或 {events:[...]} 或数组（见 parse.ts）；
 * - 断线自动重连（reconnectPeriod），重连后自动重新订阅（clean=true, resubscribe=true）；
 * - 任何连接/解析错误只记日志（限频）并把 connected=false 反映到 link.metrics，不影响 HTTP/WS 服务；
 * - 收到的事件统一走 AlarmService.ingest（defaultSource=mqtt，事件自带 source 时保留，如 s7）。
 */
import mqtt, { type MqttClient } from 'mqtt';
import type { AlarmService } from '../alarm-service.js';
import type { SourceMqttConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { parseAlarmPayload } from './parse.js';

export interface MqttSourceOptions {
  config: SourceMqttConfig;
  service: AlarmService;
  logger: Logger;
  /** 连接状态变化回调（运行时更新 link.connected / transportLabel）。 */
  onStatusChange?: (connected: boolean, detail?: string) => void;
}

const ERROR_LOG_INTERVAL_MS = 10_000;

export class MqttSource {
  private readonly config: SourceMqttConfig;
  private readonly service: AlarmService;
  private readonly logger: Logger;
  private readonly onStatusChange?: (connected: boolean, detail?: string) => void;
  private client: MqttClient | null = null;
  private stopping = false;
  private connectedFlag = false;
  private lastErrorLogMs = 0;
  private errorCount = 0;
  private messageCount = 0;
  private queuedOffline: Array<{ payload: Buffer }> = [];

  constructor(options: MqttSourceOptions) {
    this.config = options.config;
    this.service = options.service;
    this.logger = options.logger;
    this.onStatusChange = options.onStatusChange;
  }

  get connected(): boolean {
    return this.connectedFlag && !this.stopping;
  }

  get stats(): { messages: number; errors: number; connected: boolean } {
    return { messages: this.messageCount, errors: this.errorCount, connected: this.connected };
  }

  start(): void {
    if (this.client) return;
    this.stopping = false;
    const qos = (this.config.qos ?? 1) as 0 | 1 | 2;
    const clientId = this.config.clientId || `paperflow-twin-${Math.random().toString(36).slice(2, 8)}`;
    this.logger.info(`连接 MQTT Broker ${this.config.url}（topic=${this.config.topic}, qos=${qos}, clientId=${clientId}）`);
    const client = mqtt.connect(this.config.url, {
      clientId,
      username: this.config.username,
      password: this.config.password,
      reconnectPeriod: 2000,
      connectTimeout: 10_000,
      clean: true,
      resubscribe: true,
      protocolVersion: 4,
    });
    this.client = client;

    client.on('connect', () => {
      this.connectedFlag = true;
      this.logger.info('MQTT 已连接，订阅主题中');
      client.subscribe(this.config.topic, { qos }, (error) => {
        if (error) {
          this.errorCount += 1;
          this.connectedFlag = false;
          this.logger.error(`MQTT 订阅失败: ${this.config.topic}`, error.message);
          this.onStatusChange?.(false, `subscribe: ${error.message}`);
        } else {
          this.logger.info(`MQTT 订阅成功: ${this.config.topic} (QoS ${qos})`);
          this.onStatusChange?.(true, 'MQTT connected');
        }
      });
    });
    client.on('reconnect', () => {
      this.logger.info('MQTT 正在重连…');
    });
    client.on('offline', () => {
      if (this.connectedFlag) this.logger.warn('MQTT 离线，等待自动重连');
      this.connectedFlag = false;
      this.onStatusChange?.(false, 'MQTT offline');
    });
    client.on('close', () => {
      this.connectedFlag = false;
      this.onStatusChange?.(false, 'MQTT closed');
    });
    client.on('error', (error) => {
      this.connectedFlag = false;
      this.errorCount += 1;
      this.logThrottled('warn', `MQTT 错误: ${error.message}`);
      this.onStatusChange?.(false, error.message);
    });
    client.on('message', (topic, payload) => {
      this.messageCount += 1;
      try {
        this.handleMessage(topic, payload);
      } catch (error) {
        this.errorCount += 1;
        this.logger.error('MQTT 消息处理异常', error instanceof Error ? error.message : error);
      }
    });
  }

  private handleMessage(topic: string, payload: Buffer): void {
    const parsed = parseAlarmPayload(payload);
    if (!parsed.ok) {
      this.errorCount += 1;
      this.logThrottled('warn', `MQTT 消息解析失败（topic=${topic}）: ${parsed.error}`);
      return;
    }
    const events = parsed.events;
    if (events.length === 0) return;
    const result = this.service.ingest(events, { defaultSource: 'mqtt' });
    if (result.rejected > 0) {
      this.errorCount += result.rejected;
      this.logThrottled(
        'warn',
        `MQTT 批次存在非法事件: accepted=${result.accepted} duplicates=${result.duplicates} rejected=${result.rejected} first=${result.errors[0]?.reason ?? ''}`,
      );
    } else {
      this.logger.debug(
        `MQTT 事件已处理: accepted=${result.accepted} duplicates=${result.duplicates} applied=${result.applied} ignored=${result.ignored}`,
      );
    }
  }

  private logThrottled(level: 'warn' | 'error', message: string): void {
    const now = Date.now();
    if (now - this.lastErrorLogMs < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLogMs = now;
    if (level === 'error') this.logger.error(message);
    else this.logger.warn(message);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.connectedFlag = false;
    const client = this.client;
    this.client = null;
    this.onStatusChange?.(false, 'MQTT stopped');
    if (!client) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        client.end(true, {}, done);
      } catch {
        done();
      }
      setTimeout(done, 1000).unref?.();
    });
  }
}
