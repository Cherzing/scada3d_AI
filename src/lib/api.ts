import type { BootstrapData } from './store';
import type {
  AlarmRecord,
  ConveyorPallet,
  LocationDetail,
  PalletInfo,
  PalletLocationInfo,
  TelemetrySnapshot,
} from '@shared/protocol';

interface Envelope<T> {
  code: number;
  msg?: string;
  data: T;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-json */
  }
  if (!res.ok) {
    const msg = (body as Envelope<unknown> | null)?.msg || `请求失败（HTTP ${res.status}）`;
    throw new Error(msg);
  }
  if (body && typeof body === 'object' && 'code' in (body as object) && 'data' in (body as object)) {
    const env = body as Envelope<T>;
    if (env.code !== 200 && env.code !== 0) throw new Error(env.msg || `服务返回错误 ${env.code}`);
    return env.data;
  }
  return body as T;
}

export const api = {
  bootstrap: () => request<BootstrapData>('/api/bootstrap'),
  state: () => request<BootstrapData>('/api/state'),
  ackAlarm: (id: string, operator = '值班员') =>
    request<AlarmRecord>(`/api/alarms/${encodeURIComponent(id)}/ack`, {
      method: 'POST',
      body: JSON.stringify({ operator, note: '通过数字孪生控制台确认' }),
    }),
  clearAlarm: (id: string, operator = '值班员') =>
    request<AlarmRecord>(`/api/alarms/${encodeURIComponent(id)}/clear`, {
      method: 'POST',
      body: JSON.stringify({ operator, note: '通过数字孪生控制台人工复位' }),
    }),
  dismissAlarm: (id: string, operator = '值班员') =>
    request<AlarmRecord>(`/api/alarms/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ operator, note: '值班员抑制' }),
    }),
  demoScenario: (payload: { action: string; deviceId?: string; code?: string; scenarioId?: string; count?: number }) =>
    request<{ ok: boolean; created?: AlarmRecord[]; detail?: string }>('/api/demo/scenario', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reloadConfig: () =>
    request<{ configVersion: string; devices: number }>('/api/admin/reload', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  ingestTelemetry: (telemetry: Partial<TelemetrySnapshot>) =>
    request<{ ok: boolean }>('/api/ingest/telemetry', {
      method: 'POST',
      body: JSON.stringify(telemetry),
    }),
  /** 库位详情（WCS getLocViewDetailByLocId） */
  locationById: (locId: string) => request<LocationDetail>(`/api/locations/${encodeURIComponent(locId)}`),
  /** 库位详情（按 WCS 坐标：gang/rowNo/xPos/yPos/depth） */
  locationByCoord: (q: { gang: number; rowNo: number; xPos: number; yPos: number; depth: number }) =>
    request<LocationDetail>(
      `/api/locations/detail?gang=${q.gang}&rowNo=${q.rowNo}&xPos=${q.xPos}&yPos=${q.yPos}&depth=${q.depth}`,
    ),
  /** 库位详情（按三维货位：排 id + bay + level，0 起）；fresh=true 绕过 5s 缓存 */
  locationBySlot: (rackId: string, bay: number, level: number, opts?: { fresh?: boolean }) =>
    request<LocationDetail>(
      `/api/locations/slot?rackId=${encodeURIComponent(rackId)}&bay=${bay}&level=${level}${opts?.fresh ? '&fresh=1' : ''}`,
    ),
  /** 输送线上托盘（WCS getPalletDetail） */
  conveyorPallets: () => request<ConveyorPallet[]>('/api/pallets/conveyor'),
  /** 输送线托盘业务信息（WCS getPalletInfoByPalletId） */
  palletInfo: (palletId: string) => request<PalletInfo>(`/api/pallets/${encodeURIComponent(palletId)}/info`),
  /** 货架内托盘所在库位信息（WCS getPalletLocationInfoByPalletId） */
  palletLocationInfo: (palletId: string) =>
    request<PalletLocationInfo>(`/api/pallets/${encodeURIComponent(palletId)}/location`),
};

export function wsUrl(lastSeq: number): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const base = `${proto}//${window.location.host}/ws`;
  return lastSeq > 0 ? `${base}?lastSeq=${lastSeq}` : base;
}
