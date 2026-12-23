/**
 * gateway --simulate 用的“内存模拟 S7 读数”：
 * 不连接任何 PLC，产生与真实 readAllItems 相同结构的 DeviceReading（alarmFlag / alarmCode / heartbeat），
 * 交给 EdgeEngine 走完整的去抖 → 边沿 → 换码 → outbox → HTTP 上传链路，用于离线验证上传与幂等。
 *
 * 行为：按 plc 设备顺序巡检；每次让一个带 alarmFlag 的设备持续 holdPolls 次“报警”，
 * 其间 alarmCode 给该设备 profile 第一个告警码对应的 S7 原始值（s7Value 优先，否则 code），
 * 其余时间 flag=false；heartbeat 恒为 true。不会同时让多个设备报警，便于观察。
 */
import type { DevicesFile, PlcsFile } from '../shared/protocol.js';
import type { DeviceReading } from './s7-reader.js';

export interface SimulatedS7SourceOptions {
  plcs: PlcsFile;
  devices: DevicesFile;
  /** 每次报警持续的轮询次数（默认 4）。 */
  holdPolls?: number;
  /** 每隔多少次轮询开始下一条模拟报警（默认 6）。 */
  stepPolls?: number;
}

interface Candidate {
  deviceId: string;
  rawCode: string | number;
}

const DEFAULT_RAW_CODE = 501;

export class SimulatedS7Source {
  private readonly plcs: PlcsFile;
  private readonly devices: DevicesFile;
  private readonly holdPolls: number;
  private readonly stepPolls: number;
  private readonly candidates: Candidate[];
  private tick = 0;
  private active: Candidate | null = null;
  private activeRemaining = 0;
  private cursor = 0;

  constructor(options: SimulatedS7SourceOptions) {
    this.plcs = options.plcs;
    this.devices = options.devices;
    this.holdPolls = Math.max(2, Math.floor(options.holdPolls ?? 4));
    this.stepPolls = Math.max(this.holdPolls + 1, Math.floor(options.stepPolls ?? 6));
    this.candidates = this.buildCandidates();
  }

  private buildCandidates(): Candidate[] {
    const deviceById = new Map(this.devices.devices.map((d) => [d.id, d]));
    const candidates: Candidate[] = [];
    for (const plc of this.plcs.plcs) {
      for (const pcDevice of plc.devices) {
        if (!pcDevice.tags?.alarmFlag) continue;
        const device = deviceById.get(pcDevice.id);
        const profileName = device?.profile ?? device?.type;
        const items =
          (profileName ? this.devices.alarmProfiles[profileName] : undefined) ??
          (device ? this.devices.alarmProfiles[device.type] : undefined) ??
          [];
        const first = items[0];
        let rawCode: string | number = DEFAULT_RAW_CODE;
        if (first) rawCode = first.s7Value !== undefined && first.s7Value !== null ? first.s7Value : first.code;
        candidates.push({ deviceId: pcDevice.id, rawCode });
      }
    }
    return candidates;
  }

  /** 当前正在模拟报警的设备（调试/测试）。 */
  get activeDeviceId(): string | null {
    return this.active?.deviceId ?? null;
  }

  /** 返回下一轮所有设备的读数（模拟一次 PLC 轮询）。 */
  next(_nowMs: number = Date.now()): DeviceReading[] {
    this.tick += 1;
    if (this.active) {
      this.activeRemaining -= 1;
      if (this.activeRemaining <= 0) this.active = null;
    }
    if (!this.active && this.candidates.length > 0 && (this.tick === 1 || this.tick % this.stepPolls === 0)) {
      this.active = this.candidates[this.cursor % this.candidates.length]!;
      this.cursor += 1;
      this.activeRemaining = this.holdPolls;
    }
    const readings: DeviceReading[] = [];
    for (const plc of this.plcs.plcs) {
      for (const pcDevice of plc.devices) {
        const reading: DeviceReading = { deviceId: pcDevice.id };
        const isActive = this.active !== null && this.active.deviceId === pcDevice.id;
        if (pcDevice.tags?.alarmFlag) reading.flagRaw = isActive;
        if (pcDevice.tags?.alarmCode) reading.codeRaw = isActive && this.active ? this.active.rawCode : 0;
        if (pcDevice.tags?.heartbeat) reading.heartbeatRaw = true;
        readings.push(reading);
      }
    }
    return readings;
  }
}
