/**
 * 极简结构化日志：不引入额外依赖，统一时间戳/级别/scope。
 * 通过 LOG_LEVEL=debug|info|warn|error|silent 控制输出。
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function resolveThreshold(): number {
  const raw = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
  if (raw in LEVEL_WEIGHT) return LEVEL_WEIGHT[raw as LogLevel];
  return LEVEL_WEIGHT.info;
}

export interface Logger {
  debug(message: string, ...meta: unknown[]): void;
  info(message: string, ...meta: unknown[]): void;
  warn(message: string, ...meta: unknown[]): void;
  error(message: string, ...meta: unknown[]): void;
  child(scope: string): Logger;
}

function formatMeta(meta: unknown[]): string {
  if (meta.length === 0) return '';
  return (
    ' ' +
    meta
      .map((item) => {
        if (item instanceof Error) return `${item.name}: ${item.message}`;
        if (typeof item === 'string') return item;
        try {
          return JSON.stringify(item);
        } catch {
          return String(item);
        }
      })
      .join(' ')
  );
}

export function createLogger(scope = 'app'): Logger {
  const emit = (level: Exclude<LogLevel, 'silent'>, message: string, meta: unknown[]): void => {
    if (LEVEL_WEIGHT[level] < resolveThreshold()) return;
    const ts = new Date().toISOString();
    const line = `${ts} [${level.toUpperCase()}] [${scope}] ${message}${formatMeta(meta)}`;
    if (level === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  };
  return {
    debug: (message, ...meta) => emit('debug', message, meta),
    info: (message, ...meta) => emit('info', message, meta),
    warn: (message, ...meta) => emit('warn', message, meta),
    error: (message, ...meta) => emit('error', message, meta),
    child: (childScope: string) => createLogger(`${scope}:${childScope}`),
  };
}

/** 全局根 logger（按需 child 出模块级 logger）。 */
export const rootLogger = createLogger('scada3d');
