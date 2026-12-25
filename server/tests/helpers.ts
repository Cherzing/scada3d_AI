/**
 * 测试公共工具：临时端口 + 临时数据目录的 runtime、HTTP 调用、WS 探针。
 * 不依赖固定 8787 端口，不触碰正式数据目录。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createRuntime, type Runtime, type RuntimeOptions } from '../app.js';
import type { PipelineOverrides } from '../config.js';

export const TEST_EDGE_TOKEN = 'test-edge-token-7f3a';

export const BASE_ALARM_OVERRIDES = {
  autoSimulate: false,
  clearDebounceMs: 200,
  repeatMergeMs: 0,
  autoClearMinSeconds: 30,
  autoClearMaxSeconds: 60,
  injectRatePerDevice: 0,
  allowAck: true,
};

export const BASE_PUSH_OVERRIDES = {
  telemetryHz: 20,
  metricsHz: 10,
  heartbeatMs: 5000,
  replayBufferSize: 100,
};

export interface TestContext {
  runtime: Runtime;
  baseUrl: string;
  wsUrl: string;
  port: number;
  dataDir: string;
  close(): Promise<void>;
}

export interface StartTestOptions {
  overrides?: PipelineOverrides;
  env?: Record<string, string | undefined>;
  /** 复用已有数据目录（重启/持久化测试）；close 时不删除。 */
  dataDir?: string;
  configDir?: string;
  keepData?: boolean;
  /** 不叠加测试用 alarm 覆盖（使用 pipeline.yaml 的 alarm 原始值；重载测试用）。 */
  noAlarmOverrides?: boolean;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 启动一个隔离的临时 runtime（随机端口、临时 SQLite、静默日志）。 */
export async function startTestRuntime(options: StartTestOptions = {}): Promise<TestContext> {
  if (!process.env.TEST_LOG_LEVEL) process.env.LOG_LEVEL = 'silent';
  const dataDir = options.dataDir ?? mkdtempSync(path.join(os.tmpdir(), 'scada3d-test-'));
  const overrides: PipelineOverrides = {
    ...(options.overrides ?? {}),
    push: { ...BASE_PUSH_OVERRIDES, ...(options.overrides?.push ?? {}) },
    // 测试默认关闭 WCS 库位接入，避免依赖本机 8080 上是否恰好跑着 WCS；
    // 需要测库位接口的用例显式传 visu: { enabled: true, baseUrl: ... }。
    visu: { enabled: false, ...(options.overrides?.visu ?? {}) },
  };
  if (!options.noAlarmOverrides) {
    overrides.alarm = { ...BASE_ALARM_OVERRIDES, ...(options.overrides?.alarm ?? {}) };
  }
  const env: Record<string, string | undefined> = {
    ...process.env,
    PIPELINE_STORAGE_DIR: dataDir,
    EDGE_TOKEN: TEST_EDGE_TOKEN,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    ...(options.env ?? {}),
  };
  // 如果调用方用 env 显式覆盖了存储/令牌，优先尊重 env；否则使用临时目录。
  const runtimeOptions: RuntimeOptions = {
    configDir: options.configDir,
    env,
    overrides,
    port: 0,
    host: '127.0.0.1',
    disablePruneTimer: true,
  };
  const runtime = createRuntime(runtimeOptions);
  let info: { port: number; host: string; baseUrl: string };
  try {
    info = await runtime.start();
  } catch (error) {
    try {
      await runtime.stop();
    } catch {
      /* ignore */
    }
    throw error;
  }
  const baseUrl = `http://127.0.0.1:${info.port}`;
  const wsUrl = `ws://127.0.0.1:${info.port}${runtime.getConfig().pipeline.push.wsPath}`;
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await runtime.stop();
    if (!options.keepData && options.dataDir === undefined) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };
  return { runtime, baseUrl, wsUrl, port: info.port, dataDir, close };
}

/* --------------------------------- HTTP ---------------------------------- */

export interface ApiOptions {
  body?: unknown;
  /** 以 x-edge-token 发送。 */
  token?: string;
  /** 以 x-admin-token 发送。 */
  adminToken?: string;
  headers?: Record<string, string>;
  /** 直接发送原始字符串作为 body（用于非法 JSON 测试）。 */
  rawBody?: string;
  origin?: string;
}

export interface ApiResult<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

export async function api<T = any>(
  ctx: { baseUrl: string },
  method: string,
  apiPath: string,
  options: ApiOptions = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.origin) headers.origin = options.origin;
  if (options.token) headers['x-edge-token'] = options.token;
  if (options.adminToken) headers['x-admin-token'] = options.adminToken;
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers['content-type'] ??= 'application/json';
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
  const response = await fetch(`${ctx.baseUrl}${apiPath}`, { method, headers, body });
  const text = await response.text();
  let parsed: any = text;
  if (text !== '') {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  } else {
    parsed = null;
  }
  return { status: response.status, body: parsed as T, headers: response.headers };
}

/** 取信封 data（断言 code=200）。 */
export function unwrap<T = any>(result: ApiResult): T {
  if (result.status !== 200 || result.body?.code !== 200) {
    throw new Error(`期望 200 信封，实际 HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 400)}`);
  }
  return result.body.data as T;
}

/* ---------------------------------- WS ----------------------------------- */

export interface WsProbe {
  ws: WebSocket;
  messages: any[];
  waitFor(predicate: (message: any) => boolean, from?: number, timeoutMs?: number): Promise<any>;
  /** 收集当前已收到的带 seq 消息（用于单调性断言）。 */
  seqed(): Array<{ type: string; seq: number }>;
  close(): Promise<void>;
}

/** 连接 WS 并持续收集消息（不自动发送 hello；由测试按需发送或使用 ?lastSeq=）。 */
export function connectWs(
  url: string,
  options: { hello?: { lastSeq?: number; client?: string }; headers?: Record<string, string> } = {},
): Promise<WsProbe> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: options.headers });
    const messages: any[] = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        /* ignore non-JSON */
      }
    });
    let opened = false;
    ws.on('open', () => {
      opened = true;
      if (options.hello) {
        ws.send(JSON.stringify({ type: 'hello', ...options.hello }));
      }
      resolve(probe);
    });
    ws.on('error', (error) => {
      if (!opened) reject(error);
    });
    const waitFor = async (predicate: (message: any) => boolean, from = 0, timeoutMs = 4000): Promise<any> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        for (let i = from; i < messages.length; i += 1) {
          if (predicate(messages[i])) return messages[i];
        }
        if (Date.now() > deadline) {
          throw new Error(
            `waitFor 超时（${timeoutMs}ms）；已收到: ${messages.map((m) => `${m.type}${m.seq !== undefined ? `#${m.seq}` : ''}`).join(', ')}`,
          );
        }
        await sleep(8);
      }
    };
    const probe: WsProbe = {
      ws,
      messages,
      waitFor,
      seqed: () =>
        messages
          .filter((m) => typeof m.seq === 'number' && m.type !== 'pong')
          .map((m) => ({ type: m.type as string, seq: m.seq as number })),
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
          }, 600).unref?.();
        });
      },
    };
  });
}

/** 从 probe 的某位置起取下一个指定类型的消息。 */
export async function nextMessage(probe: WsProbe, type: string, from = 0, timeoutMs = 4000): Promise<any> {
  return probe.waitFor((m) => m.type === type, from, timeoutMs);
}
