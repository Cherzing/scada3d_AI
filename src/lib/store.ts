import { create } from 'zustand';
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
  SiteMetrics,
  TelemetrySnapshot,
} from '@shared/protocol';

export type FloorFilter = 'all' | FloorId;
export type OverlayKind = 'alarms' | 'devices' | 'link' | null;
export type WsStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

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
  kind: 'preset' | 'device' | 'floor';
  id: string;
  nonce: number;
  /** 设备聚焦时优先对准的世界坐标（如输送线点击的那一段），而不是逻辑设备的固定锚点 */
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
  wsStatus: WsStatus;
  configVersion: string;
  selectedDeviceId: string | null;
  /** 从 3D 场景选中时记录的模型类别（agv/crane/arm…），用于未登记设备的详情面板类型回退 */
  selectedDeviceKind: string | null;
  selectedAlarmId: string | null;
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

  applyBootstrap: (data: BootstrapData) => void;
  applySnapshot: (msg: Extract<ServerMessage, { type: 'snapshot' }>) => void;
  applyAlarm: (msg: AlarmEventMessage) => void;
  applyMetrics: (msg: Extract<ServerMessage, { type: 'metrics' }>) => void;
  applyTelemetry: (msg: Extract<ServerMessage, { type: 'telemetry' }>) => void;
  setWsStatus: (s: WsStatus) => void;
  setError: (e: string) => void;
  setSceneReady: () => void;
  selectDevice: (id: string | null, opts?: { alarmId?: string | null; fromScene?: boolean; kind?: string | null; focus?: [number, number, number] | null }) => void;
  selectAlarm: (id: string | null) => void;
  clearSelection: () => void;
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

export const useAppStore = create<AppState>((set, get) => ({
  status: 'loading',
  error: null,
  site: null,
  devices: [],
  alarms: [],
  activeIds: [],
  metrics: null,
  telemetry: null,
  wsStatus: 'connecting',
  configVersion: '',
  selectedDeviceId: null,
  selectedDeviceKind: null,
  selectedAlarmId: null,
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
      const keepFloor = dev?.type === 'stacker' || dev?.type === 'lift';
      return {
      selectedDeviceId: id,
      selectedDeviceKind: opts.kind ?? null,
      selectedAlarmId: alarmId,
      overlay: null,
      hover: null,
      cameraIntent: opts.fromScene
        ? s.cameraIntent
        : { kind: 'device', id, nonce: (s.cameraIntent?.nonce ?? 0) + 1, focus: opts.focus ?? null },
      activePreset: opts.fromScene ? s.activePreset : 'device',
      floorFilter: opts.fromScene || keepFloor ? s.floorFilter : (dev?.floor ?? s.floorFilter),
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
      overlay: null,
      cameraIntent: { kind: 'device', id: rec.deviceId, nonce: (s.cameraIntent?.nonce ?? 0) + 1 },
      activePreset: 'device',
      floorFilter: keepFloor ? s.floorFilter : rec.floor,
      };
    });
  },

  clearSelection: () => set({ selectedDeviceId: null, selectedAlarmId: null, selectedDeviceKind: null }),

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
}));

export function inferFloorFromDevice(dev: DeviceConfig | undefined, layoutFloor: FloorFilter): FloorFilter {
  if (!dev) return layoutFloor;
  return dev.floor;
}
