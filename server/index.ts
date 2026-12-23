/**
 * 服务入口。
 *   npx tsx server/index.ts            # 开发
 *   node server/dist/index.js          # esbuild 打包产物（npm start）
 * 环境变量：PORT / HOST / NODE_ENV / EDGE_TOKEN / PIPELINE_*（见 server/config.ts）。
 *
 * 启动：加载配置 → 打开 SQLite（恢复活跃告警与 seq）→ 监听 → WS/SSE/推送定时器/模拟器/数据源适配器。
 * 退出：SIGINT/SIGTERM → 停止定时器、关闭数据源、结束 WS/SSE、关闭 HTTP、checkpoint 并关闭 SQLite。
 * 导出 startServer()/shutdown() 供集成脚本复用；直接运行本文件时才自动启动。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collectConfigWarnings } from './config.js';
import { createRuntime, type Runtime } from './app.js';
import { createLogger } from './logger.js';

const logger = createLogger('main');

let activeRuntime: Runtime | null = null;
let shuttingDown = false;
let shuttingDownPromise: Promise<void> | null = null;

function isMainModule(): boolean {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function installProcessHandlers(): void {
  const onSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      logger.warn(`再次收到 ${signal}，强制退出`);
      process.exit(130);
      return;
    }
    logger.info(`收到 ${signal}，开始优雅退出…`);
    void shutdown(0).then(() => process.exit(0));
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('uncaughtException', (error) => {
    logger.error('uncaughtException', error);
    void shutdown(1).then(() => process.exit(1));
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandledRejection', reason instanceof Error ? reason : String(reason));
    // 不直接退出：单个异步任务异常不应导致整个大屏后端不可用；但需要留下明确日志。
  });
}

/** 启动服务并返回 runtime（测试/脚本可调用后自行 stop）。 */
export async function startServer(port?: number, host?: string): Promise<Runtime> {
  if (activeRuntime) return activeRuntime;
  const runtime = createRuntime({ port, host });
  const cfg = runtime.getConfig();
  const warnings = collectConfigWarnings(cfg);
  try {
    const info = await runtime.start();
    activeRuntime = runtime;
    installProcessHandlers();

    logger.info('恒安重庆三期 · 实时告警与数据链路服务已启动');
    logger.info(`  监听地址    : ${info.baseUrl}（bind ${info.host}:${info.port}）`);
    logger.info(`  数据源模式  : ${cfg.pipeline.source.mode}  transport=${runtime.getLinkMetrics().transportLabel}`);
    logger.info(`  REST        : ${info.baseUrl}/api/health  ·  /api/bootstrap  ·  /api/alarms  ·  /api/ingest/events`);
    logger.info(`  WebSocket   : ws://${info.host === '0.0.0.0' || info.host === '::' ? '127.0.0.1' : info.host}:${info.port}${cfg.pipeline.push.wsPath}`);
    logger.info(`  SSE 兜底    : ${info.baseUrl}/api/stream`);
    logger.info(`  配置版本    : ${cfg.configVersion}（devices=${cfg.devices.devices.length}, scenarios=${cfg.site.scenarios.length}）`);
    logger.info(`  事实库      : ${runtime.dbPath}（WAL, seq=${runtime.service.currentSeq()}, epoch=${runtime.service.epoch}）`);
    logger.info(
      `  推送节奏    : telemetry=${cfg.pipeline.push.telemetryHz}Hz, metrics=${cfg.pipeline.push.metricsHz}Hz, heartbeat=${cfg.pipeline.push.heartbeatMs}ms, replayBuffer=${cfg.pipeline.push.replayBufferSize}`,
    );
    const active = runtime.service.countActive();
    if (active > 0) logger.info(`  已从 SQLite 恢复活跃告警 ${active} 条（seq 延续自 ${runtime.service.currentSeq()}）`);
    if (cfg.pipeline.source.mode === 'simulator' && cfg.pipeline.alarm.autoSimulate) {
      logger.info(
        `  演练模拟器  : 已启用（约 4s 后出现第 1 条 warning；autoClear ${cfg.pipeline.alarm.autoClearMinSeconds}–${cfg.pipeline.alarm.autoClearMaxSeconds}s）`,
      );
    } else if (cfg.pipeline.source.mode === 'simulator') {
      logger.info('  演练模拟器  : autoSimulate=false（仅响应 /api/demo/scenario 手动演练）');
    }
    for (const warning of warnings) logger.warn(`配置提示 [${warning.code}] ${warning.message}`);
    return runtime;
  } catch (error) {
    try {
      await runtime.stop();
    } catch {
      /* ignore */
    }
    throw error;
  }
}

/** 优雅停止当前 runtime；可重复调用。 */
export async function shutdown(exitCode = 0): Promise<void> {
  if (shuttingDownPromise) return shuttingDownPromise;
  shuttingDown = true;
  shuttingDownPromise = (async () => {
    const runtime = activeRuntime;
    activeRuntime = null;
    // 强制兜底：8s 内未完成则直接退出，避免僵尸进程。
    const force = setTimeout(() => {
      logger.error('优雅退出超时（8s），强制退出');
      process.exit(exitCode === 0 ? 1 : exitCode);
    }, 8000);
    force.unref?.();
    try {
      if (runtime) {
        await runtime.stop();
        logger.info('HTTP / WS / SSE / 数据源 / SQLite 已全部关闭，退出完成');
      } else {
        logger.info('没有正在运行的实例');
      }
    } catch (error) {
      logger.error('优雅退出时发生异常', error instanceof Error ? error.stack ?? error.message : String(error));
      exitCode = exitCode === 0 ? 1 : exitCode;
    } finally {
      clearTimeout(force);
    }
  })();
  return shuttingDownPromise;
}

export function getRuntime(): Runtime | null {
  return activeRuntime;
}

/** CLI 主流程。 */
export async function main(): Promise<Runtime> {
  return startServer();
}

if (isMainModule()) {
  main().catch((error: unknown) => {
    logger.error('服务启动失败', error instanceof Error ? (error.stack ?? error.message) : String(error));
    // 给 stdout/stderr 一点刷新时间后退出（避免在 tsx 下悬挂）
    setTimeout(() => process.exit(1), 50);
  });
}

export { createRuntime };
