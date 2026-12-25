import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import type { RailSide } from '@/lib/store';

const LABEL: Record<RailSide, string> = {
  left: '库区与设备总览',
  right: '实时事件与设备详情',
};

/**
 * 画布边缘的栏折叠把手。
 * 放在画布内而不是栏内：栏被收起（卸载）后，把手仍留在原位负责「展开」，
 * 键盘焦点也不会随被卸载的按钮丢失。
 */
export function RailToggle({
  side,
  collapsed,
  onToggle,
  badge,
}: {
  side: RailSide;
  collapsed: boolean;
  onToggle: (side: RailSide) => void;
  /** 收起时在右栏把手上提示活跃告警条数（0 / undefined 不显示） */
  badge?: number;
}) {
  const Icon =
    side === 'left'
      ? collapsed
        ? PanelLeftOpen
        : PanelLeftClose
      : collapsed
        ? PanelRightOpen
        : PanelRightClose;
  const action = `${collapsed ? '展开' : '收起'}${LABEL[side]}`;
  return (
    <button
      type="button"
      className={`rail-toggle rail-toggle--${side} ${collapsed ? 'is-collapsed' : ''}`}
      onClick={() => onToggle(side)}
      aria-expanded={!collapsed}
      aria-label={action}
      title={action}
    >
      <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
      {collapsed && badge ? (
        <span className="rail-toggle__badge" aria-label={`${badge} 条活跃告警`}>
          {badge > 99 ? '99+' : badge}
        </span>
      ) : null}
    </button>
  );
}
