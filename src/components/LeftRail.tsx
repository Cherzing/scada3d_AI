import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, Bot, Boxes, ChevronRight, Container, GitBranch, Layers3, PackageCheck, Radio, ShieldCheck, Truck, Waypoints } from 'lucide-react';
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
// 立体库模式（asrs-only）：12 台堆垛机、93 台 AGV（1F 48 + 2F 32 + 3F 13，DWG 102 个唯一车位落位 93 台）、114 段 Murata 输送机、7 台机械臂（遥测未接入）。
const SCENE_TOTALS = {
  crane: layoutStats.cranes ?? 12,
  agv: layoutStats.agvs ?? 0,
  arm: layoutStats.arms ?? 0,
  conveyor: layoutStats.conveyors ?? 0,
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
  const devices = useAppStore((s) => s.devices);

  const active = alarms.filter((a) => a.status === 'active' || a.status === 'acknowledged');
  const activeOnFloor = (f: FloorId | 'all') => (f === 'all' ? active.length : active.filter((a) => a.floor === f).length);

  const s = metrics?.site;
  const l = metrics?.link;
  const stored = s?.palletsStored;
  const totalPos = s?.positionsTotal ?? 42336;
  const pct = s?.occupancyPct ?? (stored != null ? (stored / totalPos) * 100 : 0);
  const R = 26;
  const C = 2 * Math.PI * R;

  // 立体库模式（asrs-only）：设备编队按「场景内实际建出的数量」统计（来自 site-layout.stats），
  // 活跃数由服务端台账口径按同比例折算到场景规模；整厂台账（146 AGV / 740 段）不再直接展示。
  const scaleActive = (active: number | null | undefined, ledgerTotal: number | undefined, sceneTotal: number) => {
    if (active == null || !ledgerTotal) return undefined;
    return Math.min(sceneTotal, Math.round((active / ledgerTotal) * sceneTotal));
  };
  const fleet = [
    {
      key: 'stacker', label: '堆垛机', en: 'STACKERS', icon: <Boxes size={15} />,
      total: SCENE_TOTALS.crane, active: scaleActive(s?.craneRunning, s?.craneTotal, SCENE_TOTALS.crane), unit: '台',
      note: '双立柱 4 · 单立柱 8',
    },
    {
      key: 'agv', label: 'AGV 编队', en: 'FLEET', icon: <Truck size={15} />,
      // AGV 调度数据未接入：服务端不再生成虚拟 AGV 遥测，agvActive 为 null → 界面显示 —，不是 0 台运行。
      total: SCENE_TOTALS.agv, active: scaleActive(s?.agvActive, s?.agvTotal, SCENE_TOTALS.agv), unit: '台',
      note: '1F 48 · 2F 32 · 3F 13 · 遥测待接入',
    },
    // 机械臂已恢复模型；电控遥测未接入，运行数由服务端置 null → 界面显示 —，不是 0 台运行。
    ...(SCENE_TOTALS.arm > 0
      ? [{
          key: 'arm', label: '码垛设备', en: 'PALLETIZING', icon: <Bot size={15} />,
          total: SCENE_TOTALS.arm, active: scaleActive(s?.armWorking, s?.armTotal, SCENE_TOTALS.arm), unit: '台',
          note: '3F 后道 · 遥测待接入',
        }]
      : []),
    {
      key: 'conveyor', label: '输送线', en: 'CONVEYORS', icon: <Waypoints size={15} />,
      // 整块采集（S7 36 台）模式下：运行字典未提供 → 运行数未知，显示 —；改为展示在线/异常台数。
      // 演示模式（无 conveyorReported）保持原有按楼层折算的运行段数。
      total: SCENE_TOTALS.conveyor,
      active:
        s?.conveyorReported != null && s.conveyorReported > 0
          ? s.conveyorRunning > 0
            ? scaleActive(s.conveyorRunning, s.conveyorTotal, SCENE_TOTALS.conveyor)
            : undefined
          : scaleActive(s?.conveyorRunning, s?.conveyorTotal, SCENE_TOTALS.conveyor),
      unit: '段',
      note:
        s?.conveyorReported != null && s.conveyorReported > 0
          ? `S7 整块采集 ${s.conveyorOnline ?? 0}/${s.conveyorReported} 在线 · 异常 ${s.conveyorAbnormal ?? 0} 台（运行字典待现场提供）`
          : '1F 48 库端 · 2F 3 · 3F 63',
    },
  ];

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
        <div className="fleet-note" title={`运行/活跃数为已接入 ${devices.length} 台样本统计；立体库场景共 ${SCENE_TOTALS.crane} 台堆垛机、${SCENE_TOTALS.agv} 台 AGV、${SCENE_TOTALS.conveyor} 段输送机、${SCENE_TOTALS.arm} 台机械臂（模型已恢复，堆垛机/机械臂/AGV 电控遥测未接入，运行数显示 —）。`}>
          统计基于已接入 {devices.length} 台样本 · 场景 {SCENE_TOTALS.agv} AGV / {SCENE_TOTALS.conveyor} 段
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
        <div className="ops-grid">
          <div className="ops-cell">
            <span className="ops-cell__label">
              <ArrowDownToLine size={12} /> 今日入库
            </span>
            <span className="ops-cell__value">
              {s?.inboundToday != null ? fmtInt(s.inboundToday) : '—'}
              <small>托</small>
            </span>
          </div>
          <div className="ops-cell">
            <span className="ops-cell__label">
              <ArrowUpFromLine size={12} /> 今日出库
            </span>
            <span className="ops-cell__value">
              {s?.outboundToday != null ? fmtInt(s.outboundToday) : '—'}
              <small>托</small>
            </span>
          </div>
          <div className="ops-cell">
            <span className="ops-cell__label">
              <GitBranch size={12} /> 小时吞吐
            </span>
            <span className="ops-cell__value">
              {s?.throughputPerHour != null ? fmtInt(s.throughputPerHour) : '—'}
              <small>托/h</small>
            </span>
          </div>
          <div className="ops-cell">
            <span className="ops-cell__label">
              <ShieldCheck size={12} /> 无告警时长
            </span>
            <span className="ops-cell__value ops-cell__value--text">
              {s?.alarmFreeMinutes != null ? fmtShortDuration(s.alarmFreeMinutes * 60) : '—'}
            </span>
          </div>
        </div>
      </section>

      <section className="glass-card fleet-card">
        <div className="eyebrow-row">
          <span className="eyebrow">
            设备编队 <i>FLEET</i>
          </span>
          <span className="eyebrow-meta">LIVE STATUS</span>
        </div>
        <div className="fleet-list">
          {fleet.map((f) => {
            const ratio = f.active != null && f.total ? Math.max(0.04, Math.min(1, f.active / f.total)) : 0;
            return (
              <div className="fleet-row" key={f.key}>
                <span className={`fleet-icon fleet-icon--${f.key}`}>{f.icon}</span>
                <div className="fleet-main">
                  <div className="fleet-main__top">
                    <b>{f.label}</b>
                    <span className="fleet-en">{f.en}</span>
                  </div>
                  <div className="fleet-bar">
                    <span style={{ width: `${ratio * 100}%` }} />
                  </div>
                </div>
                <div className="fleet-num">
                  <b>{f.active != null ? fmtInt(f.active) : '—'}</b>
                  <span>/ {fmtInt(f.total)} {f.unit}</span>
                </div>
              </div>
            );
          })}
        </div>
        {s?.conveyorReported != null && s.conveyorReported > 0 ? (
          <div className="fleet-s7note">
            S7 整块采集 · 输送机 {s.conveyorOnline ?? 0}/{s.conveyorReported} 在线 · 异常 {s.conveyorAbnormal ?? 0} 台
            {(s.conveyorLines ?? []).filter((l) => l.alarm).length > 0
              ? ` · 整线告警 ${(s.conveyorLines ?? []).filter((l) => l.alarm).map((l) => l.id).join('/')}`
              : ''}
            <span className="fleet-s7note__hint">运行字典待现场提供，运行数显示 —</span>
          </div>
        ) : null}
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

void Container;
void PackageCheck;
void ArrowRight;
