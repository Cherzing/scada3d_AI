/**
 * 整块采集配置（config/io.yaml）的加载与校验。
 *
 * 与旧的 config/plcs.yaml（逐点位标签）并行存在，互不影响：
 *  - 堆垛机 12 台：UL01–UL12，各一台独立 S7-1200 PLC，DB1000，238 字节/台；
 *  - 输送机 3 台 PLC：CP32 / CP33 / CP34（PLC 里 plcName 仍是 PL32/33/34），
 *    DB7000，每台 64 字节，共 36 台。
 *
 * 现场 IP 来源：t_bas_equipment.host_name（2026-12-26 确认）：
 *  - UL01..UL12 → 172.16.15.11 / .21 / ... / .121
 *  - CP32/33/34 → 172.16.13.51 / .101 / .151
 * 该表的 port=2000 是 WCS 自己的端口，不是 S7 端口；S7comm 固定 TCP 102。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { PlcsFile } from '../shared/protocol.js';
import {
  CONVEYOR_BLOCK_BYTES,
  CONVEYOR_FIELDS,
  STACKER_BLOCK_BYTES,
  STACKER_FIELDS,
  validateFieldLayout,
} from '../shared/s7-block.js';

export interface IoDeviceConfig {
  id: string;
  /** 设备在 PLC 整块中的字节偏移（堆垛机 0；输送机 64 × 序号） */
  offset: number;
}

export type IoPlcKind = 'stacker' | 'conveyor';

export interface IoPlcConfig {
  id: string;
  host: string;
  rack: number;
  slot: number;
  cpu?: string;
  kind: IoPlcKind;
  /** 堆垛机 1000；输送机 7000（用户 2026-12-26 确认） */
  db: number;
  blockBytes: number;
  pollMs: number;
  timeoutMs: number;
  /** 输送机：所属楼层（3F，t_bas_device_floor 36 台全部 3F）；堆垛机无 */
  floor?: '1F' | '2F' | '3F';
  devices: IoDeviceConfig[];
}

export interface IoDefaults {
  pollMs: number;
  timeoutMs: number;
  debouncePolls: number;
  failThreshold: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  statePushMs: number;
}

export interface IoConfig {
  version: number;
  generated: boolean;
  generatedBy?: string;
  defaults: IoDefaults;
  plcs: IoPlcConfig[];
}

export interface IoConfigIssue {
  level: 'error' | 'warn';
  message: string;
}

export interface LoadedIoConfig {
  config: IoConfig;
  path: string;
  issues: IoConfigIssue[];
}

const ioDefaultsSchema = z
  .object({
    pollMs: z.number().int().min(20).max(60_000).optional(),
    timeoutMs: z.number().int().min(200).max(60_000).optional(),
    debouncePolls: z.number().int().min(1).max(20).optional(),
    failThreshold: z.number().int().min(1).max(20).optional(),
    backoffBaseMs: z.number().int().min(50).max(60_000).optional(),
    backoffMaxMs: z.number().int().min(100).max(600_000).optional(),
    statePushMs: z.number().int().min(50).max(60_000).optional(),
  })
  .strict();

const ioDeviceSchema = z.object({
  id: z.string().min(1),
  offset: z.number().int().min(0),
});

const ioPlcSchema = z.object({
  id: z.string().min(1),
  host: z.string().min(1),
  rack: z.number().int().min(0).max(7).default(0),
  slot: z.number().int().min(0).max(31).default(1),
  cpu: z.string().optional(),
  kind: z.enum(['stacker', 'conveyor']),
  db: z.number().int().min(1).max(65535),
  blockBytes: z.number().int().min(1).max(65535),
  pollMs: z.number().int().min(20).max(60_000).optional(),
  timeoutMs: z.number().int().min(200).max(60_000).optional(),
  floor: z.enum(['1F', '2F', '3F']).optional(),
  devices: z.array(ioDeviceSchema).min(1),
});

const ioFileSchema = z.object({
  version: z.number().int().default(1),
  generated: z.boolean().default(false),
  generatedBy: z.string().optional(),
  defaults: ioDefaultsSchema.optional(),
  plcs: z.array(ioPlcSchema),
});

/** RFC 5737 TEST-NET 占位地址：仅提示、不阻止（干跑/单测用）。 */
export function isPlaceholderHost(host: string): boolean {
  return /^192\.0\.2\.\d{1,3}$/.test(host) || /^198\.51\.100\.\d{1,3}$/.test(host) || /^203\.0\.113\.\d{1,3}$/.test(host);
}

/**
 * 校验整块配置的结构与语义（不连 PLC）。
 * 返回 issue 列表；调用方决定是否阻止（结构性 error 阻止，占位 host 只提示）。
 */
export function validateIoConfig(config: IoConfig): IoConfigIssue[] {
  const issues: IoConfigIssue[] = [];
  const plcIds = new Set<string>();
  const deviceIds = new Set<string>();
  for (const plc of config.plcs) {
    if (plcIds.has(plc.id)) issues.push({ level: 'error', message: `PLC id 重复: ${plc.id}` });
    plcIds.add(plc.id);
    if (plc.kind === 'stacker') {
      if (plc.db !== 1000) issues.push({ level: 'error', message: `${plc.id} 堆垛机 DB 应为 1000（实际 ${plc.db}）` });
      if (plc.blockBytes !== STACKER_BLOCK_BYTES) {
        issues.push({ level: 'error', message: `${plc.id} 堆垛机块长应为 ${STACKER_BLOCK_BYTES}（实际 ${plc.blockBytes}）` });
      }
      if (plc.devices.length !== 1) issues.push({ level: 'error', message: `${plc.id} 堆垛机 PLC 应只挂 1 台设备（实际 ${plc.devices.length}）` });
      if (plc.devices[0] && plc.devices[0].offset !== 0) {
        issues.push({ level: 'error', message: `${plc.id} 堆垛机设备 offset 应为 0（实际 ${plc.devices[0].offset}）` });
      }
      if (plc.floor) issues.push({ level: 'warn', message: `${plc.id} 堆垛机贯穿三层，不应设置 floor（已忽略）` });
    } else {
      if (plc.db !== 7000) issues.push({ level: 'error', message: `${plc.id} 输送机 DB 应为 7000（实际 ${plc.db}）` });
      if (plc.blockBytes !== plc.devices.length * CONVEYOR_BLOCK_BYTES) {
        issues.push({
          level: 'error',
          message: `${plc.id} 块长 ${plc.blockBytes} ≠ 设备数 ${plc.devices.length} × ${CONVEYOR_BLOCK_BYTES}`,
        });
      }
      if (!plc.floor) issues.push({ level: 'error', message: `${plc.id} 输送机必须设置 floor（当前 36 台为 3F）` });
    }
    plc.devices.forEach((device, index) => {
      if (deviceIds.has(device.id)) issues.push({ level: 'error', message: `设备 id 重复: ${device.id}` });
      deviceIds.add(device.id);
      const expectedOffset = plc.kind === 'stacker' ? 0 : index * CONVEYOR_BLOCK_BYTES;
      if (device.offset !== expectedOffset) {
        issues.push({
          level: 'error',
          message: `${plc.id}/${device.id} offset 应为 ${expectedOffset}（实际 ${device.offset}），设备需按块内顺序连续排列`,
        });
      }
      if (plc.kind === 'conveyor' && !/^P32\d{3}$|^P33\d{3}$|^P34\d{3}$|^R1302\d$|^R1303\d$|^R1304\d$/.test(device.id)) {
        issues.push({ level: 'warn', message: `${plc.id}/${device.id} 设备编号不在本次 36 台清单模式内（P32/P33/P34/R1302-04）` });
      }
    });
    if (isPlaceholderHost(plc.host)) {
      issues.push({ level: 'warn', message: `${plc.id} host=${plc.host} 是 RFC5737 占位地址，现场上线前必须改为真实 PLC IP` });
    }
  }
  // 字段表自洽
  for (const msg of validateFieldLayout(STACKER_FIELDS, STACKER_BLOCK_BYTES)) issues.push({ level: 'error', message: `STACKER_FIELDS: ${msg}` });
  for (const msg of validateFieldLayout(CONVEYOR_FIELDS, CONVEYOR_BLOCK_BYTES)) issues.push({ level: 'error', message: `CONVEYOR_FIELDS: ${msg}` });
  // 期望规模：15 PLC / 48 设备（12 堆垛机 + 36 输送机）
  const stackers = config.plcs.filter((p) => p.kind === 'stacker').length;
  const conveyors = config.plcs.filter((p) => p.kind === 'conveyor');
  const convDevices = conveyors.reduce((n, p) => n + p.devices.length, 0);
  if (stackers !== 12) issues.push({ level: 'warn', message: `堆垛机 PLC 数 ${stackers} ≠ 12（UL01–UL12）` });
  if (conveyors.length !== 3 || convDevices !== 36) {
    issues.push({ level: 'warn', message: `输送机 PLC ${conveyors.length} 台 / 设备 ${convDevices} 台，期望 3 台 / 36 台（CP32/33/34）` });
  }
  return issues;
}

/** 读 config/io.yaml 并校验。结构性错误（error）抛错；占位 host 仅提示。 */
export function loadIoConfig(configDir: string): LoadedIoConfig {
  const filePath = path.join(configDir, 'io.yaml');
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`无法读取整块采集配置 ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    throw new Error(`config/io.yaml YAML 语法错误: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = ioFileSchema.safeParse(parsed);
  if (!result.success) {
    const detail = result.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`config/io.yaml 结构非法: ${detail}`);
  }
  const config = result.data as unknown as IoConfig;
  const rawDefaults = (result.data.defaults ?? {}) as Partial<IoDefaults>;
  const defaults: IoDefaults = {
    pollMs: rawDefaults.pollMs ?? 200,
    timeoutMs: rawDefaults.timeoutMs ?? 3000,
    debouncePolls: rawDefaults.debouncePolls ?? 2,
    failThreshold: rawDefaults.failThreshold ?? 3,
    backoffBaseMs: rawDefaults.backoffBaseMs ?? 500,
    backoffMaxMs: rawDefaults.backoffMaxMs ?? 30_000,
    statePushMs: rawDefaults.statePushMs ?? 500,
  };
  config.defaults = defaults;
  const issues = validateIoConfig(config);
  const blocking = issues.filter((i) => i.level === 'error');
  if (blocking.length > 0) {
    throw new Error(`config/io.yaml 校验失败:\n  - ${blocking.map((i) => i.message).join('\n  - ')}`);
  }
  return { config, path: filePath, issues };
}

/**
 * 给 EdgeEngine 构造一个虚拟的 PlcsFile：每台设备只保留 alarmFlag/alarmCode 占位。
 *
 * 注意：不设置 heartbeat 标签。EdgeEngine 的 hasHeartbeat 由 tags.heartbeat 是否存在决定，
 * 而整块网关没有逐设备心跳位，链路丢失统一用 engine.setPlcDown(plcId, true/false) 触发 LINK-001；
 * 若这里误配 heartbeat，会在 heartbeatTimeoutMs 后误报链路丢失。
 */
export function ioToPlcsFile(config: IoConfig): PlcsFile {
  return {
    version: 1,
    plcs: config.plcs.map((plc) => ({
      id: plc.id,
      host: plc.host,
      rack: plc.rack,
      slot: plc.slot,
      protocol: 's7' as const,
      pollMs: plc.pollMs ?? config.defaults.pollMs,
      timeoutMs: plc.timeoutMs ?? config.defaults.timeoutMs,
      devices: plc.devices.map((device) => ({
        id: device.id,
        tags: {
          alarmFlag: `io:${plc.id}:${device.id}:alarmFlag`,
          alarmCode: `io:${plc.id}:${device.id}:alarmCode`,
        },
      })),
    })),
  };
}

/** 扁平化设备 → PLC 映射（id → plc + offset），供网关解码用。 */
export function flattenIoDevices(config: IoConfig): Array<{ plc: IoPlcConfig; device: IoDeviceConfig }> {
  const out: Array<{ plc: IoPlcConfig; device: IoDeviceConfig }> = [];
  for (const plc of config.plcs) for (const device of plc.devices) out.push({ plc, device });
  return out;
}

/** 现场 15 台 PLC 的期望规模摘要（dry-run 打印）。 */
export function ioSummary(config: IoConfig): {
  plcCount: number;
  deviceCount: number;
  stackerCount: number;
  conveyorCount: number;
  stackerPlcs: string[];
  conveyorPlcs: string[];
} {
  const stackerPlcs = config.plcs.filter((p) => p.kind === 'stacker').map((p) => p.id);
  const conveyorPlcs = config.plcs.filter((p) => p.kind === 'conveyor').map((p) => p.id);
  return {
    plcCount: config.plcs.length,
    deviceCount: config.plcs.reduce((n, p) => n + p.devices.length, 0),
    stackerCount: config.plcs.filter((p) => p.kind === 'stacker').reduce((n, p) => n + p.devices.length, 0),
    conveyorCount: config.plcs.filter((p) => p.kind === 'conveyor').reduce((n, p) => n + p.devices.length, 0),
    stackerPlcs,
    conveyorPlcs,
  };
}
