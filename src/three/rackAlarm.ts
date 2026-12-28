/**
 * 堆垛机异常 → 两侧货架红色闪烁的纯逻辑。
 *
 * 与参考项目 scada3d 的 rack_alarm_helper 同口径：
 * - 触发：堆垛机遥测 state === 'alarm'（S7 侧 isException || deviceStatus === 3，见 shared/s7-map.ts）；
 * - 范围：堆垛机所在巷道紧贴轨道的两排内排货架（R-Rnn-2 / R-Rnn-3，inner=true）；
 * - 节奏：500ms 红色 / 500ms 原色，全场景共用同一相位。
 */
import type { SiteLayout } from './types';
import type { TelemetrySnapshot } from '@shared/protocol';

/** 告警红色（与参考项目 RACK_ALARM_COLOR 一致）。 */
export const RACK_ALARM_COLOR = '#ff3333';
/** 半周期（秒）：亮 0.5s / 灭 0.5s，整个闪烁周期 1s。 */
export const RACK_ALARM_HALF_PERIOD_S = 0.5;

/** 从最新遥测中取出处于 alarm 的堆垛机编号。 */
export function faultCraneIds(telemetry: TelemetrySnapshot | null | undefined): string[] {
  const out: string[] = [];
  for (const crane of telemetry?.cranes ?? []) {
    if (crane.state === 'alarm') out.push(crane.id);
  }
  return out;
}

/**
 * 告警堆垛机 → 需要闪烁的货架排 id。
 *
 * 每条巷道 4 排货架：R-Rnn-1 / R-Rnn-4 为外排，R-Rnn-2 / R-Rnn-3（inner=true）
 * 紧贴堆垛机巷道两侧，等价参考项目取的两排货架。
 */
export function alarmRowIdsForCranes(layout: SiteLayout, craneIds: Iterable<string>): Set<string> {
  const rows = new Set<string>();
  const wanted = new Set(craneIds);
  if (wanted.size === 0) return rows;

  const craneAisles = new Set<number>();
  for (const crane of layout.cranes) {
    if (wanted.has(crane.id)) craneAisles.add(crane.aisle);
  }
  if (craneAisles.size === 0) return rows;

  for (const row of layout.racks) {
    if (row.inner === true && craneAisles.has(row.aisle)) rows.add(row.id);
  }
  return rows;
}

/** 遥测 → 需要闪烁的货架排 id（无告警时为空集合）。 */
export function alarmRowIdsForTelemetry(
  layout: SiteLayout,
  telemetry: TelemetrySnapshot | null | undefined,
): Set<string> {
  return alarmRowIdsForCranes(layout, faultCraneIds(telemetry));
}

/** 当前时刻是否处于"亮"相位：从 phaseStart 起每 0.5s 翻转，起始为亮。 */
export function rackAlarmPhaseOn(nowS: number, phaseStartS: number): boolean {
  const halfPeriods = Math.floor((nowS - phaseStartS) / RACK_ALARM_HALF_PERIOD_S);
  return ((halfPeriods % 2) + 2) % 2 === 0;
}
