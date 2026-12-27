/**
 * S7 整块读取器（基于 nodes7）。
 *
 * 与旧 `gateway/s7-reader.ts` 的“逐点位标签”方式不同：每台 PLC 只读 1 个 DB 的
 * 连续字节（堆垛机 DB1000 238 字节；输送机 DB7000 832/704/768 字节），一次轮询
 * 拿到该 PLC 下所有设备的所有字段，不需要为每台设备维护上百个点位地址。
 *
 * 实现要点：
 *  - nodes7 的 BYTE 数组地址形如 `DB7000,BYTE0.200`（200 个字节，返回 number[]）。
 *    为避免 nodes7 对大数组内部拆包/重组的边界问题，这里主动按 `chunkBytes`
 *    （默认 200，≤ maxPDU 留足余量）切成若干段，分别 addItems，再按偏移拼回整块。
 *  - 任一 chunk 失败/长度不符 → 整次读取失败，由上层按“PLC 通信失败”处理。
 *  - 只读，不写 PLC；不缓存跨轮数据（避免把旧值当新值）。
 */
import NodeS7 from 'nodes7';
import type { NodeS7Instance, S7ReaderLogger } from './s7-reader.js';

export interface BlockS7ReaderOptions {
  plcId: string;
  host: string;
  rack: number;
  slot: number;
  db: number;
  blockBytes: number;
  timeoutMs?: number;
  /** 单次 BYTE 数组长度，默认 200。 */
  chunkBytes?: number;
  logger?: S7ReaderLogger;
  /** 测试注入假的 nodes7 构造器。 */
  connectionFactory?: () => NodeS7Instance;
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

export interface BlockChunk {
  key: string;
  offset: number;
  length: number;
  address: string;
}

/** 把 [0, blockBytes) 切成若干 BYTE 数组段（不跨 200 字节边界，最后一段可为任意长度）。 */
export function planBlockChunks(blockBytes: number, chunkBytes = 200): BlockChunk[] {
  if (!Number.isInteger(blockBytes) || blockBytes <= 0) throw new Error(`块长度非法: ${blockBytes}`);
  const size = Math.max(1, Math.min(200, Math.floor(chunkBytes)));
  const chunks: BlockChunk[] = [];
  for (let offset = 0; offset < blockBytes; offset += size) {
    const length = Math.min(size, blockBytes - offset);
    chunks.push({ key: `chunk_${offset}`, offset, length, address: `BYTE${offset}.${length}` });
  }
  return chunks;
}

/**
 * 把 nodes7 读回的分段 BYTE 数组拼成整块。
 * 校验每段是数组、长度一致、值为 0..255 的整数；否则抛错（上层视为通信/质量失败）。
 */
export function assembleBlock(chunks: readonly BlockChunk[], values: Record<string, unknown>, blockBytes: number): Uint8Array {
  const out = new Uint8Array(blockBytes);
  for (const chunk of chunks) {
    const raw = values[chunk.key];
    if (!Array.isArray(raw)) throw new Error(`块读取缺少分段 ${chunk.key}（${chunk.address}）`);
    if (raw.length !== chunk.length) {
      throw new Error(`分段 ${chunk.key} 长度不符：期望 ${chunk.length}，实际 ${raw.length}`);
    }
    for (let i = 0; i < chunk.length; i += 1) {
      const v = raw[i];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 255 || Math.floor(v) !== v) {
        throw new Error(`分段 ${chunk.key}[${i}] 不是合法字节: ${String(v)}`);
      }
      out[chunk.offset + i] = v;
    }
  }
  return out;
}

export class BlockS7Reader {
  readonly plcId: string;
  readonly db: number;
  readonly blockBytes: number;
  readonly chunks: BlockChunk[];
  private readonly host: string;
  private readonly rack: number;
  private readonly slot: number;
  private readonly timeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly logger: S7ReaderLogger;
  private readonly connectionFactory: () => NodeS7Instance;
  private conn: NodeS7Instance | null = null;
  private connectedFlag = false;
  private connecting: Promise<void> | null = null;

  constructor(options: BlockS7ReaderOptions) {
    this.plcId = options.plcId;
    this.host = options.host;
    this.rack = options.rack;
    this.slot = options.slot;
    this.db = options.db;
    this.blockBytes = options.blockBytes;
    this.chunks = planBlockChunks(options.blockBytes, options.chunkBytes ?? 200);
    const timeout = options.timeoutMs ?? 3000;
    this.timeoutMs = timeout;
    this.connectTimeoutMs = timeout + 1500;
    this.readTimeoutMs = timeout + 1500;
    this.logger = options.logger ?? {};
    this.connectionFactory = options.connectionFactory ?? (() => new NodeS7() as unknown as NodeS7Instance);
  }

  get connected(): boolean {
    return this.connectedFlag && this.conn !== null;
  }

  /** nodes7 实际使用的地址（供 dry-run / 排障打印）。 */
  get addresses(): string[] {
    return this.chunks.map((c) => `DB${this.db},${c.address}`);
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private doConnect(): Promise<void> {
    const conn = this.connectionFactory();
    const keys = this.chunks.map((c) => c.key);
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
          conn.setTranslationCB((tag: string) => {
            const chunk = this.chunks.find((c) => c.key === tag);
            return chunk ? `DB${this.db},${chunk.address}` : undefined;
          });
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
      const timer = setTimeout(() => finish(new Error(`连接超时（${this.connectTimeoutMs}ms）`)), this.connectTimeoutMs);
      timer.unref?.();
      try {
        conn.initiateConnection(
          {
            host: this.host,
            port: 102,
            rack: this.rack,
            slot: this.slot,
            timeout: this.timeoutMs,
            debug: false,
            doNotOptimize: true,
          },
          (err?: unknown) => finish(err),
        );
      } catch (error) {
        finish(error);
      }
    });
  }

  /** 读取整块字节（一次 readAllItems，多段 BYTE 数组在 nodes7 内合并成尽量少的 PDU 请求）。 */
  async readBlock(): Promise<Uint8Array> {
    const conn = this.conn;
    if (!conn || !this.connectedFlag) throw new Error('尚未连接 PLC');
    const values = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`块读取超时（${this.readTimeoutMs}ms）`));
      }, this.readTimeoutMs);
      timer.unref?.();
      try {
        conn.readAllItems((anythingBad: boolean, vals: Record<string, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (anythingBad) {
            reject(new Error('PLC 返回质量不良（anythingBad=true，可能掉线/DB 不存在/地址非法）'));
            return;
          }
          resolve(vals ?? {});
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return assembleBlock(this.chunks, values, this.blockBytes);
  }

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
