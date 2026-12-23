import { useState } from 'react';
import { Bell, ChevronDown, Database, Layers3, LayoutDashboard, Network, Play, Radio, WifiOff } from 'lucide-react';
import { BrandLockup } from './Logo';
import { DemoMenu } from './DemoMenu';
import { useAppStore } from '@/lib/store';
import { fmtClockInZone, pad2 } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { SITE_LAYOUT } from '@/three/WarehouseScene';

export function TopBar() {
  const now = useNow(1000);
  const site = useAppStore((s) => s.site);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const activePreset = useAppStore((s) => s.activePreset);
  const overlay = useAppStore((s) => s.overlay);
  const alarms = useAppStore((s) => s.alarms);
  const goPreset = useAppStore((s) => s.goPreset);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const [demoOpen, setDemoOpen] = useState(false);

  const tz = site?.site.timezone || 'Asia/Shanghai';
  const time = fmtClockInZone(new Date(now), tz, true);
  const dateParts = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date(now));
  const dateText = `${dateParts.find((p) => p.type === 'month')?.value ?? ''}.${dateParts.find((p) => p.type === 'day')?.value ?? ''} ${dateParts.find((p) => p.type === 'weekday')?.value ?? ''}`;

  const activeCount = alarms.filter((a) => a.status === 'active' || a.status === 'acknowledged').length;
  const critical = alarms.some((a) => a.status === 'active' && a.severity === 'critical');
  const isLive = wsStatus === 'live';
  const linkLabel = wsStatus === 'live' ? '实时链路' : wsStatus === 'connecting' ? '接入中' : wsStatus === 'reconnecting' ? '断线续传中' : '链路离线';

  const navItems = [
    { id: 'overview', label: '运行总览', icon: <LayoutDashboard size={15} />, active: !overlay && (activePreset === 'overview' || activePreset === 'top'), onClick: () => goPreset('overview') },
    { id: 'asrs', label: '立体库区', icon: <Layers3 size={15} />, active: !overlay && (activePreset === 'asrs' || activePreset === 'picking' || activePreset === 'inbound' || activePreset === 'agv' || activePreset === 'device'), onClick: () => goPreset('asrs') },
    { id: 'alarms', label: '告警中心', icon: <Bell size={15} />, badge: activeCount, active: overlay === 'alarms', onClick: () => setOverlay('alarms') },
    { id: 'devices', label: '设备台账', icon: <Radio size={15} />, active: overlay === 'devices', onClick: () => setOverlay('devices') },
    { id: 'link', label: '数据链路', icon: <Network size={15} />, active: overlay === 'link', onClick: () => setOverlay('link') },
  ];

  return (
    <>
      <header className="topbar">
        <button className="topbar__brand" onClick={() => goPreset('overview')} aria-label="返回全景总览">
          <BrandLockup />
        </button>
        <nav className="topnav" aria-label="主导航">
          {navItems.map((item) => (
            <button key={item.id} className={`topnav__item ${item.active ? 'is-active' : ''}`} onClick={item.onClick} aria-current={item.active ? 'page' : undefined}>
              {item.icon}
              <span>{item.label}</span>
              {item.badge ? <span className={`topnav__badge ${critical ? 'is-critical' : ''}`}>{item.badge}</span> : null}
            </button>
          ))}
        </nav>
        <div className="topbar__right">
          <div className="clock">
            <span className="clock__time">{time}</span>
            <span className="clock__date">{dateText}</span>
          </div>
          <div className={`link-chip ${isLive ? 'is-live' : wsStatus === 'reconnecting' ? 'is-warn' : ''}`} title="WebSocket 事件推送；断线自动携带 lastSeq 续传">
            {isLive ? <span className="live-dot" /> : <WifiOff size={13} />}
            <span>{linkLabel}</span>
            <span className="link-chip__sub">{isLive ? 'WS · PUSH' : wsStatus === 'reconnecting' ? 'REPLAY' : 'OFFLINE'}</span>
          </div>
          <button className={`demo-btn ${demoOpen ? 'is-open' : ''}`} onClick={() => setDemoOpen((v) => !v)} aria-expanded={demoOpen}>
            <Play size={13} fill="currentColor" />
            <span>演练</span>
            <ChevronDown size={13} className={demoOpen ? 'is-rot' : ''} />
          </button>
        </div>
      </header>
      <DemoMenu open={demoOpen} onClose={() => setDemoOpen(false)} />
    </>
  );
}

void pad2;
void Database;
