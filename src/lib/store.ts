import { create } from 'zustand';
import SITE_LAYOUT from '../data/site-layout.json';
import type {
  AlarmEventMessage,
  AlarmMetrics,
  AlarmRecord,
  ClientMessage,
  DeviceConfig,
  FloorId,
  LinkMetrics,
  ServerMessage,
  SiteConfig,
  SiteInventory,
  SiteMetrics,
  TelemetrySnapshot,
} from '@shared/protocol';

export type FloorFilter = 'all' | FloorId;
export type OverlayKind = 'alarms' | 'devices' | 'link' | null;
export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export type RailSide = 'left' | 'right';

/** 左右栏折叠偏好：默认展开，用户收起后写入 localStorage，下次进入保持。 */
const RAIL_PREF_KEY = 'scada3d.rail-collapse.v1';

function readRailPrefs(): { left: boolean; right: boolean } {
  const fallback = { left: false, right: false };
  try {
    const raw = window.localStorage.getItem(RAIL_PREF_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { left?: unknown; right?: unknown };
    return { left: parsed.left === true, right: parsed.right === true };
  } catch {
    return fallback;
  }
}

function writeRailPrefs(next: { left: boolean; right: boolean }) {
  try {
    window.localStorage.setItem(RAIL_PREF_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式 / 配额不足时退化为仅本次会话生效 */
  }
}

export interface Scenario {
  id: string;
  label: string;
  deviceId: string;
  code: string;
}

export type SiteWithScenarios = SiteConfig & { scenarios?: Scenario[] };

export interface Toast {
  id: string;
  kind: 'alarm' | 'clear' | 'info' | 'error';
  title: string;
  message?: string;
  at: number;
}

export interface CameraIntent {
  kind: 'preset' | 'device' | 'floor' | 'slot';
  id: string;
  nonce: number;
  /** 设备/库位聚焦时优先对准的世界坐标（如输送线点击的那一段、库位点击命中的货箱表面点），而不是固定锚点 */
  focus?: [number, number, number] | null;
}

export interface SceneStatsState {
  fps: number;
  calls: number;
  triangles: number;
  loadedModels: number;
  totalModels: number;
}

export interface BootstrapData {
  site: SiteWithScenarios;
  devices: DeviceConfig[];
  alarms: AlarmRecord[];
  activeIds: string[];
  metrics: { alarms: AlarmMetrics; site: SiteMetrics; link: LinkMetrics };
  telemetry: TelemetrySnapshot;
  /** 货位占用快照（config/visu.yaml enabled 时由 WCS 真实数据聚合）；未启用为 null，前端回退演示填充率。 */
  inventory?: SiteInventory | null;
  configVersion: string;
  serverTime: string;
}

interface AppState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  site: SiteWithScenarios | null;
  devices: DeviceConfig[];
  alarms: AlarmRecord[];
  activeIds: string[];
  metrics: { alarms: AlarmMetrics; site: SiteMetrics; link: LinkMetrics } | null;
  telemetry: TelemetrySnapshot | null;
  /** 货位占用快照（config/visu.yaml enabled 时由 WCS 真实数据聚合）；null 表示未接入，三维场景用演示填充率。 */
  inventory: SiteInventory | null;
  wsStatus: WsStatus;
  configVersion: string;
  selectedDeviceId: string | null;
  /** 从 3D 场景选中时记录的模型类别（agv/crane/arm…），用于未登记设备的详情面板类型回退 */
  selectedDeviceKind: string | null;
  selectedAlarmId: string | null;
  /** 当前选中的库位（点击货箱/托盘后展示详情面板）；null = 未选中 */
  selectedSlot: { rackId: string; bay: number; level: number; depth: number } | null;
  cameraIntent: CameraIntent | null;
  overlay: OverlayKind;
  floorFilter: FloorFilter;
  activePreset: string;
  autoRotate: boolean;
  hover: { deviceId: string; x: number; y: number } | null;
  toasts: Toast[];
  sceneReady: boolean;
  demoSending: string | null;
  sceneStats: SceneStatsState | null;
  /** 左侧「库区与设备总览」是否收起（网格列宽归零，宽度让给 3D 画布） */
  leftRailCollapsed: boolean;
  /** 右侧「实时事件 / 设备详情」是否收起 */
  rightRailCollapsed: boolean;

  applyBootstrap: (data: BootstrapData) => void;
  applySnapshot: (msg: Extract<ServerMessage, { type: 'snapshot' }>) => void;
  applyAlarm: (msg: AlarmEventMessage) => void;
  applyMetrics: (msg: Extract<ServerMessage, { type: 'metrics' }>) => void;
  /** 货位占用快照刷新（WCS getLocView 聚合结果，低频推送） */
  applyInventory: (msg: Extract<ServerMessage, { type: 'inventory' }>) => void;
  applyTelemetry: (msg: Extract<ServerMessage, { type: 'telemetry' }>) => void;
  setWsStatus: (s: WsStatus) => void;
  setError: (e: string) => void;
  setSceneReady: () => void;
  selectDevice: (id: string | null, opts?: { alarmId?: string | null; fromScene?: boolean; kind?: string | null; focus?: [number, number, number] | null }) => void;
  selectAlarm: (id: string | null) => void;
  clearSelection: () => void;
  /**
   * 双击库位货箱：只发出库位聚焦指令（kind:'slot'），不选设备、不展开右栏、不切楼层过滤。
   * key 为货位唯一键（排:列:层:深），point 为点击命中的货箱表面世界坐标。
   */
  focusSlot: (key: string, point: [number, number, number]) => void;
  /**
   * 选中库位（点击货箱 / 列表选择）：发出 slot 聚焦指令，并写入库位详情面板状态。
   * key = `${rackId}:${bay}:${level}:${depth}`，与 racks.slots 的 row/bay/level/depth 对应。
   */
  selectSlot: (slot: { rackId: string; bay: number; level: number; depth: number }, point?: [number, number, number] | null) => void;
  /** 关闭库位详情面板 */
  clearSlot: () => void;
  setOverlay: (o: OverlayKind) => void;
  setFloorFilter: (f: FloorFilter) => void;
  setPreset: (p: string) => void;
  goPreset: (p: string) => void;
  goFloor: (f: FloorFilter) => void;
  setAutoRotate: (v: boolean) => void;
  setHover: (h: { deviceId: string; x: number; y: number } | null) => void;
  pushToast: (t: Omit<Toast, 'id' | 'at'>) => void;
  dismissToast: (id: string) => void;
  setDemoSending: (v: string | null) => void;
  setSceneStats: (v: SceneStatsState) => void;
  setRailCollapsed: (side: RailSide, collapsed: boolean) => void;
  toggleRail: (side: RailSide) => void;
}

function sortAlarms(list: AlarmRecord[]): AlarmRecord[] {
  return [...list].sort((a, b) => {
    const aActive = a.status === 'active' || a.status === 'acknowledged';
    const bActive = b.status === 'active' || b.status === 'acknowledged';
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive) {
      const sev = { critical: 0, warning: 1, info: 2 } as const;
      if (a.severity !== b.severity) return sev[a.severity] - sev[b.severity];
      return new Date(b.raisedAt).getTime() - new Date(a.raisedAt).getTime();
    }
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
}

let toastSeq = 0;
const initialRailPrefs = readRailPrefs();

export const useAppStore = create<AppState>((set, get) => ({
  status: 'loading',
  error: null,
  site: null,
  devices: [],
  alarms: [],
  activeIds: [],
  metrics: null,
  telemetry: null,
  inventory: null,
  wsStatus: 'connecting',
  configVersion: '',
  selectedDeviceId: null,
  selectedDeviceKind: null,
  selectedAlarmId: null,
  selectedSlot: null,
  cameraIntent: null,
  overlay: null,
  floorFilter: 'all',
  activePreset: 'overview',
  autoRotate: false,
  hover: null,
  toasts: [],
  sceneReady: false,
  demoSending: null,
  sceneStats: null,
  leftRailCollapsed: initialRailPrefs.left,
  rightRailCollapsed: initialRailPrefs.right,

  applyBootstrap: (data) => {
    set({
      status: 'ready',
      error: null,
      site: data.site,
      devices: data.devices ?? [],
      alarms: sortAlarms(data.alarms ?? []),
      activeIds: data.activeIds ?? [],
      metrics: data.metrics,
      telemetry: data.telemetry,
      inventory: data.inventory ?? null,
      configVersion: data.configVersion,
      wsStatus: 'live',
    });
  },

  applySnapshot: (msg) => {
    set((s) => ({
      status: 'ready',
      error: null,
      alarms: sortAlarms(msg.alarms),
      activeIds: msg.activeIds,
      metrics: msg.metrics,
      telemetry: msg.telemetry,
      inventory: msg.inventory !== undefined ? msg.inventory : s.inventory,
      configVersion: msg.configVersion || s.configVersion,
      wsStatus: 'live',
    }));
  },

  applyAlarm: (msg) => {
    const rec = msg.record;
    const prev = get();
    let alarms = prev.alarms;
    const idx = alarms.findIndex((a) => a.id === rec.id);
    if (idx >= 0) {
      alarms = [...alarms];
      alarms[idx] = rec;
    } else {
      alarms = [rec, ...alarms];
    }
    // 控制历史长度，保留 120 条
    alarms = sortAlarms(alarms).slice(0, 120);
    const activeIds = alarms
      .filter((a) => a.status === 'active' || a.status === 'acknowledged')
      .map((a) => a.id);

    let toasts = prev.toasts;
    let selectedAlarmId = prev.selectedAlarmId;
    if (msg.op === 'raised') {
      if (prev.selectedDeviceId === rec.deviceId && !selectedAlarmId) {
        selectedAlarmId = rec.id;
      }
      if (rec.severity !== 'info') {
        const t: Toast = {
          id: `t${++toastSeq}`,
          kind: 'alarm',
          title: `${rec.deviceName} · ${rec.label}`,
          message: `${rec.code} · ${rec.zone}`,
          at: Date.now(),
        };
        toasts = [...toasts.slice(-2), t];
      }
    } else if (msg.op === 'cleared') {
      const t: Toast = {
        id: `t${++toastSeq}`,
        kind: 'clear',
        title: `${rec.deviceName} 已恢复`,
        message: `${rec.label} · ${rec.code}`,
        at: Date.now(),
      };
      toasts = [...toasts.slice(-2), t];
    }
    set({ alarms, activeIds, toasts, selectedAlarmId });
  },

  applyMetrics: (msg) => {
    set((s) => ({
      metrics: {
        alarms: msg.alarms,
        site: msg.site,
        link: { ...msg.link, wsClients: s.metrics?.link.wsClients ?? msg.link.wsClients },
      },
      activeIds: s.activeIds,
    }));
  },

  applyTelemetry: (msg) => {
    set({ telemetry: msg.delta });
  },

  applyInventory: (msg) => {
    set({ inventory: msg.inventory });
  },

  setWsStatus: (wsStatus) => set({ wsStatus }),
  setError: (error) => set({ status: 'error', error }),
  setSceneReady: () => set({ sceneReady: true }),

  selectDevice: (id, opts = {}) => {
    if (id == null) {
      set({ selectedDeviceId: null, selectedAlarmId: null, selectedDeviceKind: null });
      return;
    }
    const state = get();
    const alarms = state.alarms.filter(
      (a) => a.deviceId === id && (a.status === 'active' || a.status === 'acknowledged'),
    );
    const alarmId =
      opts.alarmId !== undefined
        ? opts.alarmId
        : alarms.length
          ? alarms.sort((a, b) => (a.severity === 'critical' ? -1 : 0) - (b.severity === 'critical' ? -1 : 0))[0]
              .id
          : null;
    set((s) => {
      const dev = s.devices.find((d) => d.id === id);
      const keepFloor = dev?.type === 'stacker' || dev?.type === 'lift' || (opts.kind === 'lift' && SITE_LAYOUT.lifts.some((l) => l.id === id));
      // 未登记设备：机械臂按布局 3F；HT1/HT2 贯穿三层，在1F/2F/3F 视图都保留，不强行切到某一层。
      const sceneFloor: FloorId | undefined = opts.kind === 'arm'
        ? (SITE_LAYOUT.arms.find((a) => a.id === id)?.floor as FloorId | undefined)
        : undefined;
      return {
      selectedDeviceId: id,
      selectedDeviceKind: opts.kind ?? null,
      selectedAlarmId: alarmId,
      selectedSlot: null,
      overlay: null,
      hover: null,
      // 选中设备时右侧详情必须可见：之前收起的右栏自动展开
      rightRailCollapsed: false,
      cameraIntent: opts.fromScene
        ? s.cameraIntent
        : { kind: 'device', id, nonce: (s.cameraIntent?.nonce ?? 0) + 1, focus: opts.focus ?? null },
      activePreset: opts.fromScene ? s.activePreset : 'device',
      floorFilter: opts.fromScene || keepFloor ? s.floorFilter : (dev?.floor ?? sceneFloor ?? s.floorFilter),
      };
    });
  },

  selectAlarm: (id) => {
    if (!id) {
      set({ selectedAlarmId: null });
      return;
    }
    const rec = get().alarms.find((a) => a.id === id);
    if (!rec) return;
    set((s) => {
      const keepFloor = rec.deviceType === 'stacker' || rec.deviceType === 'lift';
      return {
      selectedAlarmId: id,
      selectedDeviceId: rec.deviceId,
      selectedDeviceKind: null,
      selectedSlot: null,
      overlay: null,
      // 选中告警后右侧切换为设备详情，同样自动展开
      rightRailCollapsed: false,
      cameraIntent: { kind: 'device', id: rec.deviceId, nonce: (s.cameraIntent?.nonce ?? 0) + 1 },
      activePreset: 'device',
      floorFilter: keepFloor ? s.floorFilter : rec.floor,
      };
    });
  },

  clearSelection: () => set({ selectedDeviceId: null, selectedAlarmId: null, selectedDeviceKind: null, selectedSlot: null }),

  focusSlot: (key, point) =>
    set((s) => ({
      // 只推相机意图：不碰 selectedDeviceId / rightRailCollapsed（避免画布宽度变化导致双击错位）/ floorFilter
      cameraIntent: { kind: 'slot', id: key, nonce: (s.cameraIntent?.nonce ?? 0) + 1, focus: point },
    })),

  selectSlot: (slot, point) =>
    set((s) => ({
      selectedSlot: slot,
      // 选中库位后右侧切换为库位详情（与设备详情共用右栏）；收起时自动展开
      selectedDeviceId: null,
      selectedAlarmId: null,
      selectedDeviceKind: null,
      overlay: null,
      hover: null,
      rightRailCollapsed: false,
      cameraIntent: point
        ? { kind: 'slot', id: `${slot.rackId}:${slot.bay}:${slot.level}:${slot.depth}`, nonce: (s.cameraIntent?.nonce ?? 0) + 1, focus: point }
        : s.cameraIntent,
    })),

  clearSlot: () => set({ selectedSlot: null }),

  setOverlay: (overlay) => set((s) => ({ overlay: s.overlay === overlay ? null : overlay })),
  setFloorFilter: (floorFilter) => set({ floorFilter }),
  setPreset: (activePreset) => set({ activePreset }),
  goPreset: (p) => {
    const floor: FloorFilter = p === 'picking' ? '2F' : p === 'inbound' ? '3F' : p === 'agv' ? '1F' : 'all';
    set((s) => ({
      activePreset: p,
      floorFilter: floor,
      selectedDeviceId: null,
      selectedDeviceKind: null,
      selectedAlarmId: null,
      selectedSlot: null,
      overlay: null,
      cameraIntent: { kind: 'preset', id: p, nonce: (s.cameraIntent?.nonce ?? 0) + 1 },
    }));
  },
  goFloor: (f) => {
    const preset = f === '1F' ? 'agv' : f === '2F' ? 'picking' : f === '3F' ? 'inbound' : 'overview';
    set((s) => ({
      floorFilter: f,
      activePreset: preset,
      selectedDeviceId: null,
      selectedDeviceKind: null,
      selectedAlarmId: null,
      selectedSlot: null,
      overlay: null,
      cameraIntent: { kind: 'floor', id: f, nonce: (s.cameraIntent?.nonce ?? 0) + 1 },
    }));
  },
  setAutoRotate: (autoRotate) => set({ autoRotate }),
  setHover: (hover) => set({ hover }),
  pushToast: (t) => {
    const toast: Toast = { ...t, id: `t${++toastSeq}`, at: Date.now() };
    set((s) => ({ toasts: [...s.toasts.slice(-2), toast] }));
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setDemoSending: (demoSending) => set({ demoSending }),
  setSceneStats: (sceneStats) => set({ sceneStats }),
  setRailCollapsed: (side, collapsed) =>
    set(side === 'left' ? { leftRailCollapsed: collapsed } : { rightRailCollapsed: collapsed }),
  toggleRail: (side) =>
    set((s) =>
      side === 'left' ? { leftRailCollapsed: !s.leftRailCollapsed } : { rightRailCollapsed: !s.rightRailCollapsed },
    ),
}));

// 折叠偏好持久化：订阅状态变化，任何入口（按钮 / 选中设备自动展开）都会同步写入。
useAppStore.subscribe((s, prev) => {
  if (s.leftRailCollapsed !== prev.leftRailCollapsed || s.rightRailCollapsed !== prev.rightRailCollapsed) {
    writeRailPrefs({ left: s.leftRailCollapsed, right: s.rightRailCollapsed });
  }
});

export function inferFloorFromDevice(dev: DeviceConfig | undefined, layoutFloor: FloorFilter): FloorFilter {
  if (!dev) return layoutFloor;
  return dev.floor;
}
