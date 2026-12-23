/** 时间/时区相关的纯函数（按站点时区计算“今日”边界，供每日统计使用）。 */

function tzOffsetMs(timeZone: string, epochMs: number): number {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = dtf.formatToParts(new Date(epochMs));
    const map: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== 'literal') map[part.type] = Number(part.value);
    }
    const hour = map.hour === 24 ? 0 : map.hour;
    const asUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
    return asUtc - (epochMs - (epochMs % 1000));
  } catch {
    // 时区非法时退回 UTC
    return 0;
  }
}

/** 站点时区下“今天 00:00:00”对应的 UTC 毫秒时间戳。 */
export function startOfDayMs(timeZone: string, nowMs: number): number {
  const offset = tzOffsetMs(timeZone, nowMs);
  const localMs = nowMs + offset;
  const local = new Date(localMs);
  const localMidnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // 用同一 offset 换算回 UTC；极端夏令时切换日最多偏差 1 小时，可接受。
  return localMidnightAsUtc - offset;
}

/** 已过今天 00:00 的秒数。 */
export function secondsSinceStartOfDay(timeZone: string, nowMs: number): number {
  return Math.max(0, (nowMs - startOfDayMs(timeZone, nowMs)) / 1000);
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
