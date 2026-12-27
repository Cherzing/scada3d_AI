/**
 * 配置加载 / 校验 / 版本哈希 / 环境变量覆盖。
 *
 * 设计要点：
 *  - 配置来源为项目根 config/ 下四份 YAML：site.yaml、devices.yaml、pipeline.yaml、plcs.yaml；
 *    四份文件内容整体做 sha256（取前 16 位）作为 configVersion，任一文件变化都会变化。
 *  - 项目根不依赖 cwd：从当前模块位置向上查找含 config/site.yaml + package.json 的目录，
 *    因此 `tsx server/index.ts`、打包后的 `node server/dist/index.js`、测试临时 cwd 都一致。
 *  - 任何校验错误都会抛出 ConfigError（附文件与字段路径），调用方据此返回 400 / 拒绝启动，
 *    并且 reload 失败时保留旧配置。
 *  - 环境变量 / pipelineOverrides 只用于部署与测试隔离（storage、token、端口、自动演练开关等）。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type {
  AlarmProfileItem,
  DevicesFile,
  FloorId,
  PipelineConfig,
  PlcConfig,
  PlcsFile,
  SiteConfig,
} from '../shared/protocol.js';

/* -------------------------------------------------------------------------- */
/*                                  类型                                      */
/* -------------------------------------------------------------------------- */

export interface Scenario {
  id: string;
  label: string;
  deviceId: string;
  code: string;
}

/** site.yaml 的完整结构：protocol 的 SiteConfig + 演练 scenarios。 */
export type SiteFile = SiteConfig & { scenarios: Scenario[] };

export interface SourceMqttConfig {
  url: string;
  topic: string;
  username?: string;
  password?: string;
  clientId?: string;
  qos?: 0 | 1 | 2;
}

export interface SourceRedisConfig {
  url: string;
  stream: string;
  group: string;
  consumer: string;
  blockMs: number;
  batch: number;
}

/**
 * WCS（hengan_cq_wcs_backend）数据接入配置：整份来自 config/visu.yaml。
 * 端点、字段名、状态字典、坐标映射、轮询周期都在 yaml 里，适配器不写死任何 WCS 细节。
 */
export interface SourceVisuConfig {
  version: number;
  /** 独立开关：是否接入 WCS 的库位/托盘数据（与 source.mode 解耦，true 时 simulator 模式也会拉 WCS 库位）。 */
  enabled: boolean;
  baseUrl: string;
  timeoutMs: number;
  authorization?: string;
  schedule: {
    alarmPollMs: number;
    inventoryRefreshMs: number;
    detailCacheMs: number;
    /** 全量货位 getLocView 单次超时（真实库约 37–39s / 5.7MB，不能沿用 timeoutMs=5s） */
    inventoryTimeoutMs: number;
  };
  endpoints: {
    alarmCurrent: string;
    locView: string;
    locDetailById: string;
    locDetailByCoord: string;
    palletDetail: string;
    palletInfo: string;
    palletLocationInfo: string;
  };
  inventory: {
    countTypes: string[];
    ranges: {
      gang: [number, number];
      rowno: [number, number];
      depth: [number, number];
      xpos: [number, number];
      ypos: [number, number];
    };
    fields: {
      locId: string;
      locCode: string;
      locType: string;
      palletCode: string;
      leType: string;
      gang: string;
      rowno: string;
      xpos: string;
      ypos: string;
      depth: string;
    };
    dictionary: {
      locStatus: Record<string, string>;
      locBusinessStatus: Record<string, string>;
      leType: Record<string, string>;
    };
  };
  rackMap: {
    rowsPerAisle: number;
    baysPerRow: number;
    levels: number;
    sideSlots: {
      south: { inner: number; outer: number };
      north: { inner: number; outer: number };
    };
  };
}

export type FileKey = 'site' | 'devices' | 'pipeline' | 'plcs' | 'visu';

export interface ConfigFileInfo {
  path: string;
  mtimeMs: number;
  bytes: number;
}

export interface LoadedConfig {
  rootDir: string;
  configDir: string;
  site: SiteFile;
  devices: DevicesFile;
  pipeline: PipelineConfig;
  /** server 不直接使用 PLC 配置，但纳入校验与 configVersion（改 plcs.yaml 也会提示重载）。 */
  plcs: PlcsFile;
  /** WCS 数据接入配置（config/visu.yaml）；与业务配置分离，改它只需重启数据源。 */
  visu: SourceVisuConfig;
  configVersion: string;
  loadedAtMs: number;
  files: Record<FileKey, ConfigFileInfo>;
}

/** pipeline 的可覆盖分片（测试/部署环境变量用）。 */
export interface PipelineOverrides {
  server?: Partial<PipelineConfig['server']>;
  storage?: Partial<PipelineConfig['storage']>;
  alarm?: Partial<PipelineConfig['alarm']>;
  push?: Partial<PipelineConfig['push']>;
  source?: Partial<Omit<PipelineConfig['source'], 'mqtt' | 'redis'>> & {
    mqtt?: Partial<SourceMqttConfig>;
    redis?: Partial<SourceRedisConfig>;
  };
  /** WCS 接入配置覆盖（等价于改 config/visu.yaml，测试隔离用）。 */
  visu?: Partial<SourceVisuConfig>;
}

export interface LoadConfigOptions {
  /** 配置目录；默认 <projectRoot>/config。 */
  configDir?: string;
  /** 环境变量表；默认 process.env。测试可传自定义对象。 */
  env?: Record<string, string | undefined>;
  /** 运行时覆盖（优先级：overrides > env > yaml）。 */
  overrides?: PipelineOverrides;
  /** 项目根；默认自动探测。 */
  rootDir?: string;
}

export type EnvMap = Record<string, string | undefined>;

export class ConfigError extends Error {
  readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(details.length > 0 ? `${message}: ${details.join('; ')}` : message);
    this.name = 'ConfigError';
    this.details = details;
  }
}

/* -------------------------------------------------------------------------- */
/*                              项目根 / 路径                                 */
/* -------------------------------------------------------------------------- */

/**
 * 从起点向上查找项目根（含 config/site.yaml 与 package.json）。
 * 兼容 tsx 直跑（server/config.ts）与 esbuild 打包（server/dist/index.js）。
 */
export function findProjectRoot(startDir?: string, env: EnvMap = process.env): string {
  const fromEnv = env.PIPELINE_ROOT_DIR;
  if (fromEnv && existsSync(path.join(fromEnv, 'config', 'site.yaml'))) {
    return path.resolve(fromEnv);
  }
  const candidates: string[] = [];
  if (startDir) candidates.push(path.resolve(startDir));
  else {
    try {
      candidates.push(path.dirname(fileURLToPath(import.meta.url)));
    } catch {
      /* 某些非 ESM 运行环境没有 import.meta.url，退回 cwd */
    }
    candidates.push(process.cwd());
  }
  for (const start of candidates) {
    let dir = start;
    for (let i = 0; i < 8; i += 1) {
      if (existsSync(path.join(dir, 'config', 'site.yaml')) && existsSync(path.join(dir, 'package.json'))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new ConfigError(
    '无法定位项目根目录（需包含 config/site.yaml 与 package.json），可设置 PIPELINE_ROOT_DIR 或 --config-dir',
  );
}

/** storage.dir 相对项目根解析（不随 cwd 漂移）；绝对路径原样使用。 */
export function resolveStorageDir(rootDir: string, storageDir: string): string {
  return path.isAbsolute(storageDir) ? path.normalize(storageDir) : path.resolve(rootDir, storageDir);
}

/* -------------------------------------------------------------------------- */
/*                                  Zod 模型                                  */
/* -------------------------------------------------------------------------- */

const floorSchema = z.enum(['1F', '2F', '3F']);
const deviceTypeSchema = z.enum(['stacker', 'conveyor', 'agv', 'arm', 'lift', 'wrapper']);
const severitySchema = z.enum(['critical', 'warning', 'info']);
const eventSourceSchema = z.enum(['simulator', 's7', 'lothar', 'http', 'mqtt', 'replay']);
const sourceModeSchema = z.enum(['simulator', 'http', 'mqtt', 'redis-streams', 'visu']);

const codeLike = z.union([z.string(), z.number()]).transform((v) => String(v));

const scenarioSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().default(''),
    deviceId: z.string().min(1),
    code: codeLike,
  })
  .passthrough();

const siteFileSchema = z
  .object({
    site: z
      .object({
        id: z.string().min(1),
        brand: z.string().default(''),
        name: z.string().min(1),
        shortName: z.string().default(''),
        subtitle: z.string().default(''),
        phase: z.string().default(''),
        timezone: z.string().default('Asia/Shanghai'),
        demo: z.boolean().default(false),
        contact: z.string().default(''),
      })
      .passthrough(),
    floors: z
      .array(
        z
          .object({
            id: floorSchema,
            label: z.string(),
            name: z.string(),
            elevation: z.number(),
            description: z.string().default(''),
            accent: z.string().default('#888888'),
          })
          .passthrough(),
      )
      .min(1),
    cameras: z
      .array(
        z
          .object({
            id: z.string().min(1),
            label: z.string(),
            description: z.string().default(''),
            position: z.tuple([z.number(), z.number(), z.number()]),
            target: z.tuple([z.number(), z.number(), z.number()]),
            fov: z.number().optional(),
            floor: z.union([floorSchema, z.literal('all')]).optional(),
          })
          .passthrough(),
      )
      .default([]),
    zones: z
      .array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            color: z.string().optional(),
          })
          .passthrough(),
      )
      .default([]),
    scenarios: z.array(scenarioSchema).default([]),
  })
  .passthrough();

const alarmProfileItemSchema = z
  .object({
    code: codeLike,
    label: z.string(),
    severity: severitySchema,
    advice: z.string().optional(),
    s7Value: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

const deviceSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    type: deviceTypeSchema,
    floor: floorSchema,
    zone: z.string().default(''),
    sceneNode: z.string().optional(),
    focus: z.tuple([z.number(), z.number(), z.number()]).optional(),
    profile: z.string().optional(),
    plc: z.string().optional(),
    enabled: z.boolean().optional(),
    model: z.string().optional(),
    priority: z.number().optional(),
    description: z.string().optional(),
  })
  .passthrough();

const devicesFileSchema = z
  .object({
    version: z.number().default(1),
    alarmProfiles: z.record(z.string(), z.array(alarmProfileItemSchema)),
    devices: z.array(deviceSchema),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.devices.forEach((device, index) => {
      if (seen.has(device.id)) {
        ctx.addIssue({ code: 'custom', path: ['devices', index, 'id'], message: `设备 id 重复: ${device.id}` });
      }
      seen.add(device.id);
    });
    const seenProfiles = new Set<string>();
    value.alarmProfiles.stacker ?? [];
    for (const [profileName, items] of Object.entries(value.alarmProfiles)) {
      items.forEach((item, index) => {
        if (seenProfiles.has(item.code)) {
          ctx.addIssue({
            code: 'custom',
            path: ['alarmProfiles', profileName, index, 'code'],
            message: `告警码全局重复: ${item.code}（要求全局唯一）`,
          });
        }
        seenProfiles.add(item.code);
      });
    }
  });

const pipelineSchema = z
  .object({
    server: z
      .object({
        port: z.number().int().min(1).max(65535),
        host: z.string().min(1),
        publicUrl: z.string().optional(),
      })
      .passthrough(),
    storage: z
      .object({
        dir: z.string().min(1),
        sqliteFile: z
          .string()
          .min(1)
          .regex(/^[A-Za-z0-9._-]+$/, 'sqliteFile 只允许文件名（不能包含路径分隔符）')
          .refine((v) => !v.includes('..'), 'sqliteFile 不能包含 ..'),
        retentionDays: z.number().min(1).max(3650),
      })
      .passthrough(),
    alarm: z
      .object({
        clearDebounceMs: z.number().int().min(0).max(600_000),
        repeatMergeMs: z.number().int().min(0).max(600_000),
        autoClearMinSeconds: z.number().min(0).max(3600),
        autoClearMaxSeconds: z.number().min(0).max(3600),
        autoSimulate: z.boolean(),
        injectRatePerDevice: z.number().min(0).max(1),
        allowAck: z.boolean(),
      })
      .passthrough()
      .refine((v) => v.autoClearMinSeconds <= v.autoClearMaxSeconds, {
        message: 'autoClearMinSeconds 不能大于 autoClearMaxSeconds',
        path: ['autoClearMinSeconds'],
      }),
    push: z
      .object({
        wsPath: z
          .string()
          .min(1)
          .regex(/^\/[A-Za-z0-9/_-]*$/, 'wsPath 必须以 / 开头且只含安全字符')
          .refine((v) => v !== '/api' && !v.startsWith('/api/'), 'wsPath 不能位于 /api 下'),
        heartbeatMs: z.number().int().min(20).max(600_000),
        replayBufferSize: z.number().int().min(1).max(1_000_000),
        telemetryHz: z.number().min(0.05).max(60),
        metricsHz: z.number().min(0.05).max(30),
      })
      .passthrough(),
    source: z
      .object({
        mode: sourceModeSchema,
        edgeToken: z.string().min(1),
        mqtt: z
          .object({
            url: z.string().min(1),
            topic: z.string().min(1),
            username: z.string().optional(),
            password: z.string().optional(),
            clientId: z.string().optional(),
            qos: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
          })
          .passthrough()
          .optional(),
        redis: z
          .object({
            url: z.string().min(1),
            stream: z.string().min(1),
            group: z.string().min(1),
            consumer: z.string().min(1),
            blockMs: z.number().int().min(100).max(60_000),
            batch: z.number().int().min(1).max(5_000),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .superRefine((value, ctx) => {
        if (value.mode === 'mqtt' && !value.mqtt) {
          ctx.addIssue({ code: 'custom', path: ['mqtt'], message: 'source.mode=mqtt 时必须配置 source.mqtt' });
        }
        if (value.mode === 'redis-streams' && !value.redis) {
          ctx.addIssue({
            code: 'custom',
            path: ['redis'],
            message: 'source.mode=redis-streams 时必须配置 source.redis',
          });
        }
      }),
  })
  .passthrough();

/** config/visu.yaml：WCS 数据接入配置（与业务配置分离）。 */
const visuFileSchema = z
  .object({
    version: z.number().int().min(1).default(1),
    enabled: z.boolean().default(true),
    baseUrl: z.string().url(),
    timeoutMs: z.number().int().min(500).max(60_000).default(5000),
    authorization: z.string().optional().default(''),
    schedule: z
      .object({
        alarmPollMs: z.number().int().min(1_000).max(600_000).default(10_000),
        inventoryRefreshMs: z.number().int().min(0).max(86_400_000).default(300_000),
        detailCacheMs: z.number().int().min(0).max(600_000).default(5_000),
        inventoryTimeoutMs: z.number().int().min(1_000).max(600_000).default(120_000),
      })
      .optional()
      .transform((v) => ({
        alarmPollMs: v?.alarmPollMs ?? 10_000,
        inventoryRefreshMs: v?.inventoryRefreshMs ?? 300_000,
        detailCacheMs: v?.detailCacheMs ?? 5_000,
        inventoryTimeoutMs: v?.inventoryTimeoutMs ?? 120_000,
      })),
    endpoints: z.object({
      alarmCurrent: z.string().min(1),
      locView: z.string().min(1),
      locDetailById: z.string().min(1),
      locDetailByCoord: z.string().min(1),
      palletDetail: z.string().min(1),
      palletInfo: z.string().min(1),
      palletLocationInfo: z.string().min(1),
    }),
    inventory: z
      .object({
        countTypes: z.array(z.string().min(1)).min(1),
        ranges: z.object({
          gang: z.tuple([z.number().int(), z.number().int()]),
          rowno: z.tuple([z.number().int(), z.number().int()]),
          depth: z.tuple([z.number().int(), z.number().int()]),
          xpos: z.tuple([z.number().int(), z.number().int()]),
          ypos: z.tuple([z.number().int(), z.number().int()]),
        }),
        fields: z.object({
          locId: z.string().min(1),
          locCode: z.string().min(1),
          locType: z.string().min(1),
          palletCode: z.string().min(1),
          leType: z.string().min(1),
          gang: z.string().min(1),
          rowno: z.string().min(1),
          xpos: z.string().min(1),
          ypos: z.string().min(1),
          depth: z.string().min(1),
        }),
        dictionary: z.object({
          locStatus: z.record(z.string(), z.string()),
          locBusinessStatus: z.record(z.string(), z.string()),
          leType: z.record(z.string(), z.string()),
        }),
      })
      .passthrough(),
    rackMap: z
      .object({
        rowsPerAisle: z.number().int().min(1).max(64),
        baysPerRow: z.number().int().min(1).max(1024),
        levels: z.number().int().min(1).max(128),
        sideSlots: z.object({
          south: z.object({ inner: z.number().int().min(1), outer: z.number().int().min(1) }),
          north: z.object({ inner: z.number().int().min(1), outer: z.number().int().min(1) }),
        }),
      })
      .passthrough(),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    const { ranges, countTypes } = value.inventory;
    if (ranges.gang[0] > ranges.gang[1] || ranges.rowno[0] > ranges.rowno[1] || ranges.xpos[0] > ranges.xpos[1]) {
      ctx.addIssue({ code: 'custom', path: ['inventory', 'ranges'], message: 'inventory.ranges 的最小值不能大于最大值' });
    }
    if (value.rackMap.rowsPerAisle !== 4) {
      ctx.addIssue({ code: 'custom', path: ['rackMap', 'rowsPerAisle'], message: 'rackMap.rowsPerAisle 目前只支持 4（每巷 2 业务排 × 2 深度位）' });
    }
    if (countTypes.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['inventory', 'countTypes'], message: 'countTypes 至少要有一种托盘类型' });
    }
  });

const tagSetSchema = z
  .object({
    alarmFlag: z.string().optional(),
    alarmCode: z.string().optional(),
    heartbeat: z.string().optional(),
    running: z.string().optional(),
    alarmText: z.string().optional(),
    posX: z.string().optional(),
    liftY: z.string().optional(),
    forkZ: z.string().optional(),
    load: z.string().optional(),
  })
  .passthrough();

const plcsFileSchema = z
  .object({
    version: z.number().default(1),
    plcs: z.array(
      z
        .object({
          id: z.string().min(1),
          host: z.string().min(1),
          rack: z.number().int().min(0).max(7).default(0),
          slot: z.number().int().min(0).max(31).default(1),
          protocol: z.literal('s7').default('s7'),
          pollMs: z.number().int().min(20).max(60_000),
          timeoutMs: z.number().int().min(100).max(60_000).optional(),
          devices: z
            .array(
              z
                .object({
                  id: z.string().min(1),
                  tags: tagSetSchema,
                })
                .passthrough(),
            )
            .default([]),
        })
        .passthrough(),
    ),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    const plcIds = new Set<string>();
    const deviceIds = new Set<string>();
    value.plcs.forEach((plc, pi) => {
      if (plcIds.has(plc.id)) ctx.addIssue({ code: 'custom', path: ['plcs', pi, 'id'], message: `PLC id 重复: ${plc.id}` });
      plcIds.add(plc.id);
      plc.devices.forEach((device, di) => {
        if (deviceIds.has(device.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['plcs', pi, 'devices', di, 'id'],
            message: `同一设备出现在多个 PLC 点位表中: ${device.id}`,
          });
        }
        deviceIds.add(device.id);
        if (!device.tags.alarmFlag && !device.tags.heartbeat) {
          ctx.addIssue({
            code: 'custom',
            path: ['plcs', pi, 'devices', di, 'tags'],
            message: `${device.id} 至少需要 alarmFlag 或 heartbeat 点位之一`,
          });
        }
      });
    });
  });

/* -------------------------------------------------------------------------- */
/*                                schema 输出类型                             */
/* -------------------------------------------------------------------------- */

export type SiteFileParsed = z.output<typeof siteFileSchema>;
export type DevicesFileParsed = z.output<typeof devicesFileSchema>;
export type PipelineParsed = z.output<typeof pipelineSchema>;
export type PlcsFileParsed = z.output<typeof plcsFileSchema>;

/* -------------------------------------------------------------------------- */
/*                                 YAML 读取                                  */
/* -------------------------------------------------------------------------- */

const FILE_NAMES: Record<FileKey, string> = {
  site: 'site.yaml',
  devices: 'devices.yaml',
  pipeline: 'pipeline.yaml',
  plcs: 'plcs.yaml',
  visu: 'visu.yaml',
};

function readYamlFile(filePath: string): { raw: string; value: unknown; mtimeMs: number; bytes: number } {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new ConfigError(`无法读取配置文件 ${filePath}`, [error instanceof Error ? error.message : String(error)]);
  }
  const stat = statSync(filePath);
  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    throw new ConfigError(`配置文件 YAML 语法错误 ${filePath}`, [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(`配置文件顶层必须为对象: ${filePath}`);
  }
  return { raw, value, mtimeMs: stat.mtimeMs, bytes: Buffer.byteLength(raw, 'utf8') };
}

function formatIssues(error: z.ZodError, max = 12): string[] {
  const issues = error.issues.slice(0, max).map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `${where}: ${issue.message}`;
  });
  if (error.issues.length > max) issues.push(`…以及另外 ${error.issues.length - max} 项`);
  return issues;
}

function parseWithSchema<T>(schema: z.ZodType<T>, value: unknown, file: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ConfigError(`配置校验失败 (${file})`, formatIssues(result.error));
  }
  return result.data;
}

/* -------------------------------------------------------------------------- */
/*                              环境变量 / 覆盖                               */
/* -------------------------------------------------------------------------- */

function envBool(value: string | undefined): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return undefined;
}

function envNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

/** 只覆盖“部署/测试隔离”相关的安全字段；端口与主机在 index.ts 中读取 PORT/HOST。 */
function applyEnvOverrides(pipeline: PipelineConfig, env: EnvMap): PipelineConfig {
  const next: PipelineConfig = JSON.parse(JSON.stringify(pipeline)) as PipelineConfig;
  const sourceMode = env.PIPELINE_SOURCE_MODE?.trim();
  if (sourceMode) {
    const parsed = sourceModeSchema.safeParse(sourceMode);
    if (parsed.success) next.source.mode = parsed.data;
  }
  if (env.EDGE_TOKEN && env.EDGE_TOKEN.trim() !== '') next.source.edgeToken = env.EDGE_TOKEN.trim();
  if (env.PIPELINE_STORAGE_DIR && env.PIPELINE_STORAGE_DIR.trim() !== '') {
    next.storage.dir = env.PIPELINE_STORAGE_DIR.trim();
  }
  if (env.PIPELINE_SQLITE_FILE && env.PIPELINE_SQLITE_FILE.trim() !== '') {
    next.storage.sqliteFile = env.PIPELINE_SQLITE_FILE.trim();
  }
  const autoSim = envBool(env.PIPELINE_AUTO_SIMULATE);
  if (autoSim !== undefined) next.alarm.autoSimulate = autoSim;
  const allowAck = envBool(env.PIPELINE_ALLOW_ACK);
  if (allowAck !== undefined) next.alarm.allowAck = allowAck;
  const clearDebounce = envNumber(env.PIPELINE_CLEAR_DEBOUNCE_MS);
  if (clearDebounce !== undefined) next.alarm.clearDebounceMs = Math.max(0, Math.round(clearDebounce));
  const repeatMerge = envNumber(env.PIPELINE_REPEAT_MERGE_MS);
  if (repeatMerge !== undefined) next.alarm.repeatMergeMs = Math.max(0, Math.round(repeatMerge));
  const telemetryHz = envNumber(env.PIPELINE_TELEMETRY_HZ);
  if (telemetryHz !== undefined && telemetryHz > 0) next.push.telemetryHz = telemetryHz;
  const metricsHz = envNumber(env.PIPELINE_METRICS_HZ);
  if (metricsHz !== undefined && metricsHz > 0) next.push.metricsHz = metricsHz;
  const replaySize = envNumber(env.PIPELINE_REPLAY_BUFFER_SIZE);
  if (replaySize !== undefined && replaySize >= 1) next.push.replayBufferSize = Math.round(replaySize);
  const heartbeat = envNumber(env.PIPELINE_HEARTBEAT_MS);
  if (heartbeat !== undefined && heartbeat >= 20) next.push.heartbeatMs = Math.round(heartbeat);
  return next;
}

/** 环境变量对 visu.yaml（WCS 接入配置）的覆盖：只改连接与周期，端点/映射仍以 yaml 为准。 */
function applyVisuEnvOverrides(visu: SourceVisuConfig, env: EnvMap): SourceVisuConfig {
  const next: SourceVisuConfig = JSON.parse(JSON.stringify(visu)) as SourceVisuConfig;
  const enabled = envBool(env.VISU_ENABLED);
  if (enabled !== undefined) next.enabled = enabled;
  const base = env.VISU_BASE_URL?.trim();
  if (base) next.baseUrl = base;
  const timeout = envNumber(env.VISU_TIMEOUT_MS);
  if (timeout !== undefined && timeout >= 500) next.timeoutMs = Math.round(timeout);
  const poll = envNumber(env.VISU_POLL_MS);
  if (poll !== undefined && poll >= 1000) next.schedule.alarmPollMs = Math.round(poll);
  const inv = envNumber(env.VISU_INVENTORY_REFRESH_MS);
  if (inv !== undefined && inv >= 0) next.schedule.inventoryRefreshMs = Math.round(inv);
  const invTimeout = envNumber(env.VISU_INVENTORY_TIMEOUT_MS);
  if (invTimeout !== undefined && invTimeout >= 1000) next.schedule.inventoryTimeoutMs = Math.round(invTimeout);
  const auth = env.VISU_AUTHORIZATION?.trim();
  if (auth) next.authorization = auth;
  return next;
}

function applyPipelineOverrides(pipeline: PipelineConfig, overrides: PipelineOverrides | undefined): PipelineConfig {
  if (!overrides) return pipeline;
  const next: PipelineConfig = JSON.parse(JSON.stringify(pipeline)) as PipelineConfig;
  if (overrides.server) Object.assign(next.server, overrides.server);
  if (overrides.storage) Object.assign(next.storage, overrides.storage);
  if (overrides.alarm) Object.assign(next.alarm, overrides.alarm);
  if (overrides.push) Object.assign(next.push, overrides.push);
  if (overrides.source) {
    const { mqtt, redis, ...rest } = overrides.source;
    Object.assign(next.source, rest);
    if (mqtt) next.source.mqtt = { ...(next.source.mqtt ?? { url: '', topic: '' }), ...mqtt };
    if (redis) {
      next.source.redis = {
        ...(next.source.redis ?? { url: '', stream: '', group: '', consumer: '', blockMs: 5000, batch: 200 }),
        ...redis,
      };
    }
  }
  return next;
}

function applyVisuOverrides(visu: SourceVisuConfig, overrides: Partial<SourceVisuConfig> | undefined): SourceVisuConfig {
  if (!overrides) return visu;
  const next: SourceVisuConfig = JSON.parse(JSON.stringify(visu)) as SourceVisuConfig;
  if (overrides.enabled !== undefined) next.enabled = overrides.enabled;
  if (overrides.baseUrl !== undefined) next.baseUrl = overrides.baseUrl;
  if (overrides.timeoutMs !== undefined) next.timeoutMs = overrides.timeoutMs;
  if (overrides.authorization !== undefined) next.authorization = overrides.authorization;
  if (overrides.schedule) next.schedule = { ...next.schedule, ...overrides.schedule };
  if (overrides.endpoints) next.endpoints = { ...next.endpoints, ...overrides.endpoints };
  if (overrides.inventory) next.inventory = { ...next.inventory, ...overrides.inventory };
  if (overrides.rackMap) next.rackMap = { ...next.rackMap, ...overrides.rackMap };
  return next;
}

export function resolveEnvNumber(env: EnvMap, key: string): number | undefined {
  return envNumber(env[key]);
}

export function resolveEnvBool(env: EnvMap, key: string): boolean | undefined {
  return envBool(env[key]);
}

/* -------------------------------------------------------------------------- */
/*                                  主加载                                    */
/* -------------------------------------------------------------------------- */

/**
 * 读取并校验全部配置。失败抛 ConfigError（不产生任何副作用）。
 */
export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const env = options.env ?? process.env;
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : findProjectRoot(undefined, env);
  const configDir = path.resolve(options.configDir ?? env.PIPELINE_CONFIG_DIR ?? path.join(rootDir, 'config'));

  const read: Record<FileKey, { raw: string; value: unknown; mtimeMs: number; bytes: number }> = {
    site: readYamlFile(path.join(configDir, FILE_NAMES.site)),
    devices: readYamlFile(path.join(configDir, FILE_NAMES.devices)),
    pipeline: readYamlFile(path.join(configDir, FILE_NAMES.pipeline)),
    plcs: readYamlFile(path.join(configDir, FILE_NAMES.plcs)),
    visu: readYamlFile(path.join(configDir, FILE_NAMES.visu)),
  };

  const site = parseWithSchema(siteFileSchema, read.site.value, FILE_NAMES.site);
  const devices = parseWithSchema(devicesFileSchema, read.devices.value, FILE_NAMES.devices);
  const pipelineRaw = parseWithSchema(pipelineSchema, read.pipeline.value, FILE_NAMES.pipeline);
  const plcs = parseWithSchema(plcsFileSchema, read.plcs.value, FILE_NAMES.plcs);
  const visuRaw = parseWithSchema(visuFileSchema, read.visu.value, FILE_NAMES.visu);

  // 策略：先对 yaml 出来的结构做 env 覆盖，再做测试/调用方 overrides。
  let pipeline = applyEnvOverrides(pipelineRaw as unknown as PipelineConfig, env);
  pipeline = applyPipelineOverrides(pipeline, options.overrides);
  // overrides 可能破坏约束（例如 autoClearMin > max、空 edgeToken），统一再校验一次。
  const pipelineChecked = parseWithSchema(pipelineSchema, pipeline, 'pipeline.yaml(+overrides)');
  let visu = applyVisuEnvOverrides(visuRaw as unknown as SourceVisuConfig, env);
  visu = applyVisuOverrides(visu, options.overrides?.visu);
  const visuChecked = parseWithSchema(visuFileSchema, visu, 'visu.yaml(+overrides)');

  // 环境变量对 sqliteFile 的安全约束与 yaml 相同，避免路径注入。
  if (!/^[A-Za-z0-9._-]+$/.test(pipelineChecked.storage.sqliteFile) || pipelineChecked.storage.sqliteFile.includes('..')) {
    throw new ConfigError('PIPELINE_SQLITE_FILE 只允许安全的文件名，不能包含路径分隔符或 ..');
  }

  const hash = createHash('sha256');
  for (const key of ['site', 'devices', 'pipeline', 'plcs', 'visu'] as const) {
    hash.update(`${key}\0`);
    hash.update(read[key].raw, 'utf8');
    hash.update('\0');
  }
  const configVersion = hash.digest('hex').slice(0, 16);

  const files = {} as Record<FileKey, ConfigFileInfo>;
  for (const key of ['site', 'devices', 'pipeline', 'plcs', 'visu'] as const) {
    files[key] = {
      path: path.join(configDir, FILE_NAMES[key]),
      mtimeMs: read[key].mtimeMs,
      bytes: read[key].bytes,
    };
  }

  return {
    rootDir,
    configDir,
    site: site as unknown as SiteFile,
    devices: devices as unknown as DevicesFile,
    pipeline: pipelineChecked as unknown as PipelineConfig,
    plcs: plcs as unknown as PlcsFile,
    visu: visuChecked as unknown as SourceVisuConfig,
    configVersion,
    loadedAtMs: Date.now(),
    files,
  };
}

/* -------------------------------------------------------------------------- */
/*                              配置辅助 / 诊断                               */
/* -------------------------------------------------------------------------- */

export interface ConfigWarning {
  code: string;
  message: string;
}

/** 非致命配置诊断（网关 dry-run、reload 响应、启动日志使用）。 */
export function collectConfigWarnings(config: Pick<LoadedConfig, 'site' | 'devices' | 'pipeline' | 'plcs'>): ConfigWarning[] {
  const warnings: ConfigWarning[] = [];
  const deviceIds = new Set(config.devices.devices.map((d) => d.id));
  const plcIds = new Set(config.plcs.plcs.map((p) => p.id));

  for (const device of config.devices.devices) {
    if (device.profile && !(device.profile in config.devices.alarmProfiles)) {
      warnings.push({
        code: 'DEVICE_PROFILE_MISSING',
        message: `设备 ${device.id} 引用了不存在的告警字典 profile="${device.profile}"（回退到 type）`,
      });
    }
    if (device.plc && !plcIds.has(device.plc)) {
      warnings.push({
        code: 'DEVICE_PLC_MISSING',
        message: `设备 ${device.id} 引用了 plcs.yaml 中不存在的 PLC "${device.plc}"`,
      });
    }
  }

  for (const plc of config.plcs.plcs) {
    for (const d of plc.devices) {
      if (!deviceIds.has(d.id)) {
        warnings.push({
          code: 'PLC_DEVICE_UNKNOWN',
          message: `plcs.yaml 中 ${plc.id}/${d.id} 未在 devices.yaml 登记（服务端会生成兜底告警标签）`,
        });
      }
    }
  }

  for (const scenario of config.site.scenarios) {
    if (!deviceIds.has(scenario.deviceId)) {
      warnings.push({
        code: 'SCENARIO_DEVICE_UNKNOWN',
        message: `演练场景 ${scenario.id} 引用了未知设备 ${scenario.deviceId}`,
      });
    }
  }

  const alarmCodes = new Set(
    Object.values(config.devices.alarmProfiles).flatMap((items: AlarmProfileItem[]) => items.map((i) => i.code)),
  );
  for (const scenario of config.site.scenarios) {
    if (!alarmCodes.has(scenario.code)) {
      warnings.push({
        code: 'SCENARIO_CODE_UNKNOWN',
        message: `演练场景 ${scenario.id} 引用了未登记的告警码 ${scenario.code}（将使用兜底标签）`,
      });
    }
  }

  if (config.pipeline.source.mode === 'http' && config.pipeline.source.edgeToken.includes('change-me')) {
    warnings.push({
      code: 'DEFAULT_EDGE_TOKEN',
      message: 'source.edgeToken 仍为默认占位值，现场上线前务必修改（或设置 EDGE_TOKEN 环境变量）',
    });
  }
  if (config.pipeline.source.mode === 'simulator' && !config.site.site.demo) {
    warnings.push({
      code: 'SIMULATOR_WITH_DEMO_FALSE',
      message: 'source.mode=simulator 但 site.demo=false：/api/demo/* 演练接口将不可用',
    });
  }
  return warnings;
}

/** 把任意错误转成可读文案。 */
export function describeError(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 供调试/测试使用：校验任意 pipeline 片段是否合法。 */
export function validatePipelineFragment(fragment: unknown): string[] {
  const result = pipelineSchema.safeParse(fragment);
  return result.success ? [] : formatIssues(result.error);
}

export type { AlarmProfileItem, FloorId, PlcConfig };
