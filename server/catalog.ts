/**
 * 告警目录：把 devices.yaml 的设备与告警字典解析成运行时视图。
 *
 * - 已知设备 + 已知告警码：label / severity / advice 来自 alarmProfiles；
 * - 已知设备 + 未登记告警码：保留设备信息，告警文案用兜底（或事件自带 label），severity=warning；
 * - 未知设备（边缘上报了未登记设备）：按 code 前缀推断 deviceType，设备信息用兜底值，永不抛错；
 * - location 额外富化为“楼层中文名 · 区域”，供前端展示与定位。
 *
 * 该对象是不可变的；配置热重载时整体重建并替换，旧告警记录保留自身快照字段（不回溯改写历史）。
 */
import type {
  AlarmProfileItem,
  DeviceConfig,
  DeviceType,
  DevicesFile,
  FloorId,
  Severity,
  SiteConfig,
} from '../shared/protocol.js';
import { FLOOR_LABEL, TYPE_LABEL } from '../shared/protocol.js';
import type { Scenario } from './config.js';

export interface DeviceView extends DeviceConfig {
  /** 解析后的告警字典（供前端展示“该设备可能出现的告警”）。 */
  alarmProfile: AlarmProfileItem[];
  /** 实际命中的 profile 名（device.profile ?? device.type）。 */
  profileName: string;
  enabled: boolean;
}

export interface AlarmEnrichment {
  deviceName: string;
  deviceType: DeviceType;
  floor: FloorId;
  zone: string;
  label: string;
  severity: Severity;
  advice?: string;
  location?: string;
}

const TYPE_BY_CODE_PREFIX: Array<[RegExp, DeviceType]> = [
  [/^SRM[-_]/i, 'stacker'],
  [/^CONV[-_]/i, 'conveyor'],
  [/^ARM[-_]/i, 'arm'],
  [/^PAL[-_]/i, 'arm'],
  [/^LIFT[-_]/i, 'lift'],
  [/^WRAP[-_]/i, 'wrapper'],
  [/^AGV[-_]/i, 'agv'],
];

function inferTypeFromCode(code: string): DeviceType {
  for (const [pattern, type] of TYPE_BY_CODE_PREFIX) {
    if (pattern.test(code)) return type;
  }
  return 'conveyor';
}

const UNKNOWN_ZONE = '未登记区域';

export class AlarmCatalog {
  readonly site: SiteConfig;
  readonly devices: DeviceConfig[];
  readonly scenarios: Scenario[];
  readonly deviceMap: ReadonlyMap<string, DeviceConfig>;
  readonly profileMap: ReadonlyMap<string, AlarmProfileItem[]>;
  readonly codeIndex: Map<string, { item: AlarmProfileItem; profile: string }>;
  readonly byType: ReadonlyMap<DeviceType, DeviceConfig[]>;
  readonly enabledDevices: DeviceConfig[];

  constructor(site: SiteConfig, devicesFile: DevicesFile, scenarios: Scenario[] = []) {
    this.site = site;
    this.devices = devicesFile.devices;
    this.scenarios = scenarios;
    this.deviceMap = new Map(devicesFile.devices.map((d) => [d.id, d]));
    this.profileMap = new Map(Object.entries(devicesFile.alarmProfiles));
    this.codeIndex = new Map();
    for (const [profile, items] of Object.entries(devicesFile.alarmProfiles)) {
      for (const item of items) {
        if (!this.codeIndex.has(item.code)) this.codeIndex.set(item.code, { item, profile });
      }
    }
    const byType = new Map<DeviceType, DeviceConfig[]>();
    for (const device of devicesFile.devices) {
      const list = byType.get(device.type) ?? [];
      list.push(device);
      byType.set(device.type, list);
    }
    this.byType = byType;
    this.enabledDevices = devicesFile.devices.filter((d) => d.enabled !== false);
  }

  /** 某设备应使用的告警字典（device.profile 优先，缺省回退 device.type，再回退空）。 */
  profileForDevice(device: DeviceConfig | undefined): { name: string; items: AlarmProfileItem[] } {
    if (!device) return { name: '', items: [] };
    const name = device.profile ?? device.type;
    return { name, items: this.profileMap.get(name) ?? this.profileMap.get(device.type) ?? [] };
  }

  getDevicesByType(type: DeviceType): DeviceConfig[] {
    return this.byType.get(type) ?? [];
  }

  /** /api/bootstrap、/api/site 返回的“含 profile”设备视图。 */
  getDeviceViews(): DeviceView[] {
    return this.devices.map((device) => {
      const { name, items } = this.profileForDevice(device);
      return {
        ...device,
        profile: device.profile ?? name,
        profileName: name,
        alarmProfile: items,
        enabled: device.enabled !== false,
      };
    });
  }

  /**
   * 解析一条告警的展示字段。
   * 永不抛错：未知 device / 未知 code 都返回兜底文案。
   */
  enrich(deviceId: string, code: string, inputLabel?: string): AlarmEnrichment {
    const device = this.deviceMap.get(deviceId);
    const trimmedLabel = typeof inputLabel === 'string' && inputLabel.trim() !== '' ? inputLabel.trim().slice(0, 200) : undefined;

    // 1) 告警定义：设备自己的 profile → 全局 code 索引（跨 profile 容错）
    let item: AlarmProfileItem | undefined;
    if (device) {
      const { items } = this.profileForDevice(device);
      item = items.find((i) => i.code === code) ?? items.find((i) => i.s7Value !== undefined && String(i.s7Value) === code);
    }
    if (!item) item = this.codeIndex.get(code)?.item;

    if (device) {
      const floor = device.floor;
      const zone = device.zone || UNKNOWN_ZONE;
      // 输送机（S7 整块采集）故障码表尚未提供：边缘网关把原始 abnormalCode 兜底成 CONV-<raw>。
      // 这里明确告知是“原始码”，而不是笼统的未登记，避免现场误以为码表已配。
      const isRawConveyorCode = device.type === 'conveyor' && /^CONV-\d+$/.test(code) && !item;
      return {
        deviceName: device.name || deviceId,
        deviceType: device.type,
        floor,
        zone,
        label: trimmedLabel ?? item?.label ?? (isRawConveyorCode ? `输送机异常（原始码 ${code.slice(5)}）` : `未登记告警 ${code}`),
        severity: item?.severity ?? (code.startsWith('LINK-') ? 'warning' : 'warning'),
        advice:
          item?.advice ??
          (isRawConveyorCode
            ? '输送机故障码表尚未提供，此处为 PLC 原始 abnormalCode（CONV-<原始码> 兜底），仅表示“有异常”，不代表具体故障含义；请对照现场故障码表或联系电控确认。'
            : '该告警码未在设备告警字典中登记，请核对 PLC 告警码映射或设备告警手册，并联系运维人员确认。'),
        location: `${FLOOR_LABEL[floor] ?? floor} · ${zone}`,
      };
    }

    // 2) 未知设备：按 code 前缀推断类型，其余用兜底字段
    const deviceType = inferTypeFromCode(code);
    const floor: FloorId = '1F';
    return {
      deviceName: `未知设备 ${deviceId}`,
      deviceType,
      floor,
      zone: UNKNOWN_ZONE,
      label: trimmedLabel ?? item?.label ?? `未登记告警 ${code}`,
      severity: item?.severity ?? 'warning',
      advice:
        item?.advice ??
        '该设备与告警码均未在设备清单中登记，请核对边缘网关点表与 devices.yaml，并联系运维人员确认。',
      location: `${FLOOR_LABEL[floor]} · ${UNKNOWN_ZONE}（${TYPE_LABEL[deviceType]}）`,
    };
  }

  /** 场景列表（来自 site.yaml scenarios）。 */
  getScenarios(): Scenario[] {
    return this.scenarios;
  }

  /** 演练未指定 code 时，给设备找一个“像样的”默认告警码。 */
  defaultCodeForDevice(deviceId: string): string {
    const device = this.deviceMap.get(deviceId);
    if (!device) return 'ALM-001';
    const { items } = this.profileForDevice(device);
    return items[0]?.code ?? 'ALM-001';
  }
}
