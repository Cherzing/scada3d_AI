import { ChevronRight, Layers3, Radio, ShieldCheck } from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { useNow } from '@/lib/hooks';
import { elapsedSince, fmtInt, fmtPct, fmtShortDuration } from '@/lib/format';
import { SITE_LAYOUT } from '@/three/WarehouseScene';
import type { FloorId } from '@shared/protocol';

const FLOOR_ORDER: FloorId[] = ['1F', '2F', '3F'];
const FLOOR_SHORT: Record<FloorId, string> = {
  '1F': '出库与缓存层',
  '2F': '拣选与缠膜层',
  '3F': '入库与码垛层',
};
const layoutStats = SITE_LAYOUT.stats as {
  cranes?: number;
  agvs?: number;
  arms?: number;
  conveyors?: number;
  agvsByFloor?: Record<string, number>;
  conveyorsByFloor?: Record<string, number>;
};
export function LeftRail() {
  const now = useNow(1000);
  const site = useAppStore((s) => s.site);
  const alarms = useAppStore((s) => s.alarms);
  const metrics = useAppStore((s) => s.metrics);
  const floorFilter = useAppStore((s) => s.floorFilter);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const goFloor = useAppStore((s) => s.goFloor);
  const setOverlay = useAppStore((s) => s.setOverlay);

  const active = alarms.filter((a) => a.status === 'active' || a.status === 'acknowledged');
  const activeOnFloor = (f: FloorId | 'all') => (f === 'all' ? active.length : active.filter((a) => a.floor === f).length);

  const s = metrics?.site;
  const l = metrics?.link;
  const stored = s?.palletsStored;
  const totalPos = s?.positionsTotal ?? 42336;
  const pct = s?.occupancyPct ?? (stored != null ? (stored / totalPos) * 100 : 0);
  const R = 26;
  const C = 2 * Math.PI * R;

  const floorsMeta: Record<FloorId, string> = {
    '1F': `${layoutStats.agvsByFloor?.['1F'] ?? 0} AGV · ${layoutStats.conveyorsByFloor?.['1F'] ?? 0} 输送段`,
    '2F': `${layoutStats.agvsByFloor?.['2F'] ?? 0} AGV · ${layoutStats.conveyorsByFloor?.['2F'] ?? 0} 输送段`,
    '3F': `${layoutStats.agvsByFloor?.['3F'] ?? 0} AGV · ${layoutStats.conveyorsByFloor?.['3F'] ?? 0} 输送段`,
  };

  return (
    <aside className="left-rail" aria-label="库区与设备总览">
      <section className="glass-card floor-card">
        <div className="eyebrow-row">
          <span className="eyebrow">
            空间视图 <i>SPACE</i>
          </span>
          <span className="eyebrow-meta">3 LEVELS · 12 AISLES</span>
        </div>
        <div className="floor-list">
          <button className={`floor-row floor-row--all ${floorFilter === 'all' ? 'is-active' : ''}`} onClick={() => goFloor('all')}>
            <span className="floor-row__code">ALL</span>
            <span className="floor-row__copy">
              <b>全楼剖视</b>
              <small>1F—3F · 0 / +6 / +12 m</small>
            </span>
            <span className="floor-row__tail">
              {activeOnFloor('all') > 0 ? <span className="alarm-count">{activeOnFloor('all')}</span> : <Layers3 size={15} />}
            </span>
          </button>
          {FLOOR_ORDER.map((f) => {
            const fm = site?.floors.find((x) => x.id === f);
            return (
              <button key={f} className={`floor-row ${floorFilter === f ? 'is-active' : ''}`} onClick={() => goFloor(f)}>
                <span className="floor-row__code">{f}</span>
                <span className="floor-row__copy">
                  <b>{fm?.name ?? FLOOR_SHORT[f]}</b>
                  <small>{floorsMeta[f]}</small>
                </span>
                <span className="floor-row__tail">
                  {activeOnFloor(f) > 0 ? <span className="alarm-count">{activeOnFloor(f)}</span> : <span className="floor-row__ok" />}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="glass-card ops-card">
        <div className="eyebrow-row">
          <span className="eyebrow">
            库区脉搏 <i>OPERATIONS</i>
          </span>
          <span className="eyebrow-meta live-meta">
            <span className="tiny-dot" /> 实时
          </span>
        </div>
        <div className="ops-main">
          <div className="ops-big">
            <span className="ops-big__num">{stored != null ? fmtInt(stored) : '—'}</span>
            {/* 双语标签在 264px 栏宽下会折行；中文已完整表意，英文降为 title */}
            <span className="ops-big__label" title="PALLETS IN STOCK">
              在库托盘
            </span>
            <span className="ops-big__sub">
              规划货位 {fmtInt(totalPos)} · 12 巷道 × 4 排 · 9 层
            </span>
          </div>
          <div className="ops-ring" role="img" aria-label={`库位使用率 ${pct.toFixed(1)}%`}>
            <svg width="74" height="74" viewBox="0 0 74 74">
              <defs>
                {/* 颜色由 global.css 的 .ops-ring__grad-stop--* 规则给（SVG 属性不支持 var()） */}
                <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop className="ops-ring__grad-stop--0" offset="0" />
                  <stop className="ops-ring__grad-stop--1" offset="1" />
                </linearGradient>
              </defs>
              <circle className="ops-ring__track" cx="37" cy="37" r={R} strokeWidth="4.5" fill="none" />
              <circle
                cx="37"
                cy="37"
                r={R}
                stroke="url(#ringGrad)"
                strokeWidth="4.5"
                fill="none"
                strokeLinecap="round"
                strokeDasharray={C}
                strokeDashoffset={C * (1 - Math.max(0, Math.min(100, pct)) / 100)}
                transform="rotate(-90 37 37)"
                style={{ transition: 'stroke-dashoffset 900ms cubic-bezier(.2,.7,.2,1)' }}
              />
            </svg>
            <div className="ops-ring__center">
              <b>{pct ? fmtPct(pct, 1) : '—'}</b>
              <small>使用率</small>
            </div>
          </div>
        </div>
        <div className="ops-status">
          <span className={`ops-status__icon${active.length > 0 ? ' is-alert' : ''}`}>
            <ShieldCheck size={15} />
          </span>
          <div className="ops-status__main">
            <span className="ops-status__label">无告警时长</span>
            <small>{active.length > 0 ? `当前 ${active.length} 条活跃告警` : '当前无活跃告警'}</small>
          </div>
          <b className="ops-status__value">
            {s?.alarmFreeMinutes != null ? fmtShortDuration(s.alarmFreeMinutes * 60) : '—'}
          </b>
        </div>
      </section>

      <button className={`link-strip ${wsStatus === 'live' ? 'is-live' : 'is-warn'}`} onClick={() => setOverlay('link')}>
        <span className="link-strip__icon">
          <Radio size={16} />
          <span className="link-strip__ping" />
        </span>
        <span className="link-strip__main">
          <b>{wsStatus === 'live' ? '事件驱动链路 · 实时推送' : wsStatus === 'reconnecting' ? '链路重连中 · 续传 lastSeq' : '链路接入中'}</b>
          <small>
            {l ? `seq ${fmtInt(l.lastSeq)} · 去重 ${fmtInt(l.duplicatesDropped)} · Outbox at-least-once` : 'WebSocket · 无轮询 · 断线续传'}
          </small>
        </span>
        <ChevronRight size={16} className="link-strip__arrow" />
      </button>

      <div className="rail-footnote">
        <span className="tiny-dot" /> 现场时间 {now ? new Date(now).toLocaleTimeString('zh-CN', { hour12: false }) : '--:--:--'}
        <span className="rail-footnote__sep" />
        <span>数据更新 {elapsedSince(metrics?.link.lastEventAt ?? null, now) === '—' ? '—' : '刚刚'}</span>
      </div>
    </aside>
  );
}
