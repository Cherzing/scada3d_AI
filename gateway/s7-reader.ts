/**
 * Siemens S7 读取层（基于纯 JS 的 nodes7，不使用 node-snap7）。
 *
 * 1) S7 地址规范化：config/plcs.yaml 使用 “DB120,DBX0.0 / DBW2 / DBD4 / DBB0” 记法，
 *    而 nodes7 0.3.18 只接受 “DB120,X0.0 / W2 / D4 / B0”（或 INT/REAL 等标准类型）。
 *    本模块把配置地址翻译为 nodes7 原生地址：
 *      DBX → X（BOOL，带位号）  DBW → W（WORD，16 位）  DBD → D（DWORD，32 位）  DBB → B（BYTE）
 *    若需 REAL / DINT，请在 plcs.yaml 直接写 nodes7 原生地址，如 `DB120,REAL4`、`DB120,DINT4`。
 * 2) 位/数值归一化：S7 布尔、整数、0/1、'true'/'1' 等统一成 boolean/number。
 * 3) S7Reader：initiateConnection（注意不是 init；以 node_modules/nodes7/nodeS7.js 为准）→
 *    setTranslationCB + addItems（每台 PLC 的点位合并成一次 readAllItems）→ readAllItems 回调；
 *    连接/读取均有独立超时保护，失败由调用方 drop 后指数退避重连。
 */
import NodeS7 from 'nodes7';
import type { PlcConfig, PlcConfig as PlcConfigType } from '../shared/protocol.js';

export interface TagPlanEntry {
  /** nodes7 item 名（同时是 values 的 key）：`${deviceId}.${tag}`。 */
  key: string;
  deviceId: string;
  tag: string;
  /** 规范化后的 nodes7 地址。 */
  address: string;
  /** plcs.yaml 里的原始地址。 */
  rawAddress: string;
}

export interface TagPlanError {
  deviceId: string;
  tag: string;
  address: string;
  error: string;
}

export interface TagPlan {
  entries: TagPlanEntry[];
  /** key → nodes7 地址，供 setTranslationCB 使用。 */
  addresses: Record<string, string>;
  errors: TagPlanError[];
}

const DB_ADDRESS_RE = /^DB(\d+)\s*,\s*(DBX|DBW|DBD|DBB|X|W|D|B|INT|DINT|WORD|DWORD|REAL|LREAL|I|R|LR)(\d+)(?:\.(\d+))?$/i;
const AREA_ADDRESS_RE = /^[A-Z]{1,3}\d+(?:\.\d+)?$/i;

/**
 * 把配置里的 S7 地址翻译为 nodes7 原生地址。
 *   - `DB120,DBX0.0` → `DB120,X0.0`
 *   - `DB120,DBW2`   → `DB120,W2`
 *   - `DB120,DBD4`   → `DB120,D4`
 *   - `DB120,DBB0`   → `DB120,B0`
 *   - 已是 nodes7 原生的 `DB120,INT6` / `DB10,REAL4` 原样返回
 *   - 非 DB 区域（M/I/Q 等，如 `M32.2`、`IW2`、`MR4`）原样返回
 * 非法地址抛 Error（带示例）。
 */
export function normalizeS7Address(raw: string): string {
  if (typeof raw !== 'string') throw new Error('S7 地址必须为字符串');
  const text = raw.trim().replace(/\s+/g, '');
  if (text === '') throw new Error('S7 地址为空');
  const match = DB_ADDRESS_RE.exec(text);
  if (match) {
    const db = Number(match[1]);
    let type = match[2]!.toUpperCase();
    const byte = Number(match[3]);
    const bitText = match[4];
    if (!Number.isInteger(db) || db <= 0) throw new Error(`DB 块号非法: ${raw}`);
    const aliases: Record<string, string> = { DBX: 'X', DBW: 'W', DBD: 'D', DBB: 'B', I: 'INT', R: 'REAL', LR: 'LREAL' };
    type = aliases[type] ?? type;
    if (type === 'X') {
      if (bitText === undefined) throw new Error(`位地址缺少位号（应为 DBx,DBX<字节>.<位>）: ${raw}`);
      const bit = Number(bitText);
      if (!Number.isInteger(bit) || bit < 0 || bit > 7) throw new Error(`位号必须在 0..7 之间: ${raw}`);
      return `DB${db},X${byte}.${bit}`;
    }
    if (bitText !== undefined) throw new Error(`非位地址不应带位号: ${raw}`);
    if (!['W', 'D', 'B', 'INT', 'DINT', 'WORD', 'DWORD', 'REAL', 'LREAL'].includes(type)) {
      throw new Error(`不支持的 S7 数据类型 ${match[2]}: ${raw}`);
    }
    return `DB${db},${type}${byte}`;
  }
  if (/^DB\d+$/i.test(text)) {
    throw new Error(`DB 地址缺少区域/类型（示例: DB120,DBX0.0 / DB120,DBW2）: ${raw}`);
  }
  if (AREA_ADDRESS_RE.test(text)) return text.toUpperCase();
  throw new Error(
    `不支持的 S7 地址格式: ${raw}（示例: DB120,DBX0.0 / DB120,DBW2 / DB120,DBD4 / DB120,DBB0 / DB120,REAL4 / M32.2）`,
  );
}

const TAG_KEYS = ['alarmFlag', 'alarmCode', 'heartbeat', 'running', 'alarmText', 'posX', 'liftY', 'forkZ', 'load'] as const;

/** 合并一台 PLC 下所有设备的所有已配置点位（一次 readAllItems 读取）。 */
export function buildTagPlan(plc: PlcConfigType): TagPlan {
  const entries: TagPlanEntry[] = [];
  const addresses: Record<string, string> = {};
  const errors: TagPlanError[] = [];
  for (const device of plc.devices) {
    const tags = device.tags ?? {};
    for (const tag of TAG_KEYS) {
      const rawAddress = (tags as Record<string, unknown>)[tag];
      if (typeof rawAddress !== 'string' || rawAddress.trim() === '') continue;
      const key = `${device.id}.${tag}`;
      try {
        const address = normalizeS7Address(rawAddress);
        entries.push({ key, deviceId: device.id, tag, address, rawAddress });
        addresses[key] = address;
      } catch (error) {
        errors.push({
          deviceId: device.id,
          tag,
          address: rawAddress,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { entries, addresses, errors };
}

/** 布尔归一化：兼容 bool、0/1 整数、'true'/'1'/'on' 等。 */
export function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value !== 0 : fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'on', 'yes', 't'].includes(text)) return true;
    if (['0', 'false', 'off', 'no', 'f', ''].includes(text)) return false;
  }
  return fallback;
}

/** 数值归一化：兼容 number、bool、数字字符串；非法值返回 fallback。 */
export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const num = Number(value.trim());
    return Number.isFinite(num) ? num : fallback;
  }
  return fallback;
}

/** 原始 alarmCode（WORD/INT/字符串）→ 规范字符串；空值返回 ''。 */
export function normalizeRawCode(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return Number.isInteger(value) ? String(value) : String(value);
  }
  return String(value).trim();
}

export interface DeviceReading {
  deviceId: string;
  /** 未配置 alarmFlag 点位时为 undefined。 */
  flagRaw?: unknown;
  /** 未配置 alarmCode 点位时为 undefined。 */
  codeRaw?: unknown;
  /** 未配置 heartbeat 点位时为 undefined。 */
  heartbeatRaw?: unknown;
}

/** 从 nodes7 的 readAllItems 结果中抽取各设备的 alarmFlag / alarmCode / heartbeat 读数。 */
export function readingsFromValues(plc: PlcConfigType, values: Record<string, unknown>): DeviceReading[] {
  return plc.devices.map((device) => {
    const reading: DeviceReading = { deviceId: device.id };
    const tags = device.tags ?? {};
    if (typeof tags.alarmFlag === 'string' && tags.alarmFlag.trim() !== '') {
      reading.flagRaw = values[`${device.id}.alarmFlag`];
    }
    if (typeof tags.alarmCode === 'string' && tags.alarmCode.trim() !== '') {
      reading.codeRaw = values[`${device.id}.alarmCode`];
    }
    if (typeof tags.heartbeat === 'string' && tags.heartbeat.trim() !== '') {
      reading.heartbeatRaw = values[`${device.id}.heartbeat`];
    }
    return reading;
  });
}

export interface S7ReaderLogger {
  debug?(message: string, ...meta: unknown[]): void;
  info?(message: string, ...meta: unknown[]): void;
  warn?(message: string, ...meta: unknown[]): void;
  error?(message: string, ...meta: unknown[]): void;
}

export interface S7ReaderOptions {
  plc: PlcConfigType;
  /** TCP/单次请求超时（毫秒）；默认 plc.timeoutMs ?? 5000。 */
  timeoutMs?: number;
  logger?: S7ReaderLogger;
  /** 测试可注入假的 nodes7 构造器。 */
  connectionFactory?: () => NodeS7Instance;
}

/** nodes7 实例的最小结构（与 nodes7.d.ts 一致）。 */
export interface NodeS7Instance {
  initiateConnection(params: Record<string, unknown>, callback: (err?: unknown) => void): void;
  setTranslationCB(callback: (tag: string) => string | undefined): void;
  addItems(items: string | string[]): void;
  readAllItems(callback: (anythingBad: boolean, values: Record<string, unknown>) => void): void;
  dropConnection(callback?: () => void): void;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export class S7Reader {
  readonly plc: PlcConfigType;
  readonly plan: TagPlan;
  private readonly timeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly logger: S7ReaderLogger;
  private readonly connectionFactory: () => NodeS7Instance;
  private conn: NodeS7Instance | null = null;
  private connectedFlag = false;
  private connecting: Promise<void> | null = null;

  constructor(options: S7ReaderOptions) {
    this.plc = options.plc;
    this.plan = buildTagPlan(options.plc);
    if (this.plan.errors.length > 0) {
      const first = this.plan.errors[0]!;
      throw new Error(
        `PLC ${options.plc.id} 点位地址非法（${this.plan.errors.length} 处）: ${first.deviceId}.${first.tag}=${first.address} → ${first.error}`,
      );
    }
    const configured = options.timeoutMs ?? options.plc.timeoutMs ?? 5000;
    this.timeoutMs = configured;
    this.connectTimeoutMs = configured + 1500;
    this.readTimeoutMs = configured + 1500;
    this.logger = options.logger ?? {};
    this.connectionFactory = options.connectionFactory ?? (() => new NodeS7() as unknown as NodeS7Instance);
  }

  get connected(): boolean {
    return this.connectedFlag && this.conn !== null;
  }

  get tagCount(): number {
    return this.plan.entries.length;
  }

  /** 建立连接并注册点位；失败会清理连接并抛错（由上层退避重试）。 */
  async connect(): Promise<void> {
    if (this.connected) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private doConnect(): Promise<void> {
    const plc = this.plc;
    const conn = this.connectionFactory();
    const keys = this.plan.entries.map((entry) => entry.key);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error !== undefined && error !== null && error !== false) {
          this.connectedFlag = false;
          try {
            conn.dropConnection(() => {});
          } catch {
            /* ignore */
          }
          reject(new Error(errorText(error)));
          return;
        }
        try {
          conn.setTranslationCB((tag: string) => this.plan.addresses[tag]);
          conn.addItems(keys);
        } catch (setupError) {
          this.connectedFlag = false;
          reject(setupError instanceof Error ? setupError : new Error(String(setupError)));
          return;
        }
        this.conn = conn;
        this.connectedFlag = true;
        resolve();
      };
      const timer = setTimeout(() => {
        finish(new Error(`连接超时（${this.connectTimeoutMs}ms）`));
      }, this.connectTimeoutMs);
      timer.unref?.();
      try {
        // nodes7 0.3.18 实际 API：initiateConnection(options, callback)；回调成功时不带参数。
        conn.initiateConnection(
          {
            host: plc.host,
            port: 102,
            rack: plc.rack,
            slot: plc.slot,
            timeout: this.timeoutMs,
            debug: false,
          },
          (err?: unknown) => finish(err),
        );
      } catch (error) {
        finish(error);
      }
    });
  }

  /**
   * 读取本 PLC 全部已注册点位（nodes7 会合并/优化成尽量少的 PDU 请求）。
   * anythingBad=true 或超时 → 抛错（上层视为本次轮询失败并退避重连）。
   */
  async readAll(): Promise<Record<string, unknown>> {
    const conn = this.conn;
    if (!conn || !this.connectedFlag) throw new Error('尚未连接 PLC');
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // 超时后该连接状态不可信，由上层 drop + 重建。
        reject(new Error(`读取超时（${this.readTimeoutMs}ms）`));
      }, this.readTimeoutMs);
      timer.unref?.();
      try {
        conn.readAllItems((anythingBad: boolean, values: Record<string, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (anythingBad) {
            reject(new Error('PLC 返回质量不良（anythingBad=true，可能掉线/地址无效）'));
            return;
          }
          resolve(values ?? {});
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** 主动断开（可重复调用）；nodes7 的内部重连定时器由 dropConnection 清理。 */
  drop(): void {
    const conn = this.conn;
    this.conn = null;
    this.connectedFlag = false;
    if (!conn) return;
    try {
      conn.dropConnection(() => {});
    } catch (error) {
      this.logger.debug?.(`dropConnection 异常（忽略）: ${errorText(error)}`);
    }
  }
}
