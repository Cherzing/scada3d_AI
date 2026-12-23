import type { AlarmRecord, AlarmStatus, DeviceType, FloorId, Severity } from '@shared/protocol';
import { FLOOR_LABEL, STATUS_LABEL, TYPE_LABEL } from '@shared/protocol';

export const nf = new Intl.NumberFormat('zh-CN');
export const nf2 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function fmtInt(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return nf.format(Math.round(n));
}

export function fmtPct(n: number | undefined | null, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)}%`;
}

export function pad2(n: number) {
  return String(n).padStart(2, '0');
}

export function fmtClock(d: Date, withSeconds = true): string {
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  return withSeconds ? `${hh}:${mm}:${pad2(d.getSeconds())}` : `${hh}:${mm}`;
}

export function fmtClockInZone(date: Date, timeZone = 'Asia/Shanghai', withSeconds = true): string {
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: withSeconds ? '2-digit' : undefined,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('hour')}:${get('minute')}${withSeconds ? ':' + get('second') : ''}`;
  } catch {
    return fmtClock(date, withSeconds);
  }
}

export function fmtDateCN(d: Date): string {
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${d.getFullYear()}年${pad2(d.getMonth() + 1)}月${pad2(d.getDate())}日 · ${weekdays[d.getDay()]}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function fmtTimeOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function elapsedSince(iso: string | number | null | undefined, now = Date.now()): string {
  if (iso == null) return '—';
  const t = typeof iso === 'number' ? iso : new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分 ${pad2(sec % 60)} 秒`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时 ${pad2(min % 60)} 分`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}

export function fmtShortDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${pad2(Math.round(sec % 60))}s`;
  return `${Math.floor(sec / 3600)}h ${pad2(Math.floor((sec % 3600) / 60))}m`;
}

export const typeLabel = (t: DeviceType | string) => TYPE_LABEL[t as DeviceType] ?? t;
export const floorLabel = (f: FloorId | string) => FLOOR_LABEL[f as FloorId] ?? f;
export const statusLabel = (s: AlarmStatus) => STATUS_LABEL[s] ?? s;

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: '紧急',
  warning: '警告',
  info: '提示',
};

export function isActiveAlarm(a: AlarmRecord): boolean {
  return a.status === 'active' || a.status === 'acknowledged';
}

export function alarmStatusTone(a: AlarmRecord): 'critical' | 'warning' | 'info' | 'ok' {
  if (!isActiveAlarm(a)) return 'ok';
  return a.severity;
}

/** 把告警设备的中文类型 + 名称拆成主次两行 */
export function deviceTitle(opts: { name?: string; id?: string; type?: DeviceType | string }): string {
  const { name, id, type } = opts;
  if (name && id && name === id) return `${typeLabel(type ?? '')} ${id}`.trim();
  return name || id || '未知设备';
}

export function formatUnitValue(v: number | null | undefined, digits = 1, unit = ''): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}${unit}`;
}
