import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Bot,
  Check,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  Clock3,
  Cpu,
  Database,
  Download,
  History,
  Layers3,
  MapPin,
  Network,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  Siren,
  TriangleAlert,
  Truck,
  Waypoints,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { elapsedSince, fmtDateTime, fmtInt, fmtShortDuration, fmtTimeOnly, isActiveAlarm, SEVERITY_LABEL, statusLabel, typeLabel } from '@/lib/format';
import { useAlarmAction, useNow } from '@/lib/hooks';
import type { AlarmRecord, DeviceType, Severity } from '@shared/protocol';

function closeOverlay(setOverlay: (o: null) => void) {
  setOverlay(null);
}

function OverlayFrame({ title, en, subtitle, icon, onClose, children, wide }: { title: string; en: string; subtitle: string; icon: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [onClose]);

  return (
    <div className="overlay-root" role="dialog" aria-modal="true" aria-label={title}>
      <div className="overlay-backdrop" onClick={onClose} />
      <div className={`overlay-panel glass-panel ${wide ? 'overlay-panel--wide' : ''}`}>
        <header className="overlay-head">
          <div className="overlay-head__icon">{icon}</div>
          <div className="overlay-head__copy">
            <div className="eyebrow">
              {title} <i>{en}</i>
            </div>
            <h2>{subtitle}</h2>
          </div>
          <button className="icon-btn overlay-close" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

/* ---------------------------------- 告警中心 ---------------------------------- */

export function AlarmCenter() {
  const now = useNow(1000);
  const alarms = useAppStore((s) => s.alarms);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const selectAlarm = useAppStore((s) => s.selectAlarm);
  const isDemo = useAppStore((s) => s.metrics?.link.mode === 'simulator');
  const { busy, ack, clear } = useAlarmAction();
  const [tab, setTab] = useState<'all' | 'active' | 'ack' | 'cleared'>('all');
  const [query, setQuery] = useState('');
  const [sevFilter, setSevFilter] = useState<'all' | Severity>('all');

  const active = alarms.filter(isActiveAlarm);
  const crit = active.filter((a) => a.severity === 'critical' && a.status === 'active').length;
  const acked = active.filter((a) => a.status === 'acknowledged').length;
  const clearedToday = alarms.filter((a) => a.status === 'cleared').length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return alarms.filter((a) => {
      if (tab === 'active' && !isActiveAlarm(a)) return false;
      if (tab === 'ack' && a.status !== 'acknowledged') return false;
      if (tab === 'cleared' && a.status !== 'cleared') return false;
      if (sevFilter !== 'all' && a.severity !== sevFilter) return false;
      if (q && ![a.deviceName, a.deviceId, a.label, a.code, a.zone, a.advice || ''].some((v) => String(v).toLowerCase().includes(q))) return false;
      return true;
    });
  }, [alarms, tab, query, sevFilter]);

  const exportCsv = () => {
    const head = ['id', 'deviceId', 'deviceName', 'type', 'floor', 'zone', 'code', 'label', 'severity', 'status', 'raisedAt', 'clearedAt', 'repeatCount'];
    const rows = filtered.map((a) => [a.id, a.deviceId, a.deviceName, a.deviceType, a.floor, a.zone, a.code, a.label, a.severity, a.status, a.raisedAt, a.clearedAt ?? '', a.repeatCount]);
    const csv = '\uFEFF' + [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hengan-alarms-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <OverlayFrame title="告警中心" en="ALARM CENTER" subtitle="事件总览与处置" icon={<Bell size={20} />} onClose={() => setOverlay(null)} wide>
      <div className="alarm-stats">
        <div className="stat-tile">
          <span className="stat-tile__label">当前活跃</span>
          <b className="stat-tile__num">{active.length}</b>
          <span className="stat-tile__sub">未恢复事件</span>
        </div>
        <div className="stat-tile stat-tile--red">
          <span className="stat-tile__label">紧急</span>
          <b className="stat-tile__num">{crit}</b>
          <span className="stat-tile__sub">需立即处置</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">已确认</span>
          <b className="stat-tile__num">{acked}</b>
          <span className="stat-tile__sub">处置中</span>
        </div>
        <div className="stat-tile stat-tile--green">
          <span className="stat-tile__label">已恢复</span>
          <b className="stat-tile__num">{clearedToday}</b>
          <span className="stat-tile__sub">保留期内</span>
        </div>
        <div className="stat-tile">
          <span className="stat-tile__label">MTTR</span>
          <b className="stat-tile__num">{fmtShortDuration(useAppStore.getState().metrics?.alarms.mttrSeconds ?? 96)}</b>
          <span className="stat-tile__sub">平均恢复时间</span>
        </div>
      </div>
      <div className="overlay-toolbar">
        <div className="seg-tabs" role="tablist">
          {(
            [
              ['all', '全部', alarms.length],
              ['active', '活跃', active.length],
              ['ack', '已确认', acked],
              ['cleared', '已恢复', alarms.filter((a) => a.status === 'cleared').length],
            ] as [typeof tab, string, number][]
          ).map(([id, label, count]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`seg-tab ${tab === id ? 'is-active' : ''}`} onClick={() => setTab(id)}>
              {label} <span>{count}</span>
            </button>
          ))}
        </div>
        <div className="overlay-tools">
          <div className="search-box">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索设备 / 编码 / 异常…" />
          </div>
          <div className="sev-filter">
            {(['all', 'critical', 'warning', 'info'] as const).map((s) => (
              <button key={s} className={`sev-filter__btn ${sevFilter === s ? 'is-active' : ''} ${s !== 'all' ? `is-${s}` : ''}`} onClick={() => setSevFilter(s)}>
                {s === 'all' ? '全部级别' : SEVERITY_LABEL[s]}
              </button>
            ))}
          </div>
          <button className="btn btn--ghost btn--sm" onClick={exportCsv} disabled={!filtered.length}>
            <Download size={13} /> 导出 CSV
          </button>
        </div>
      </div>
      <div className="alarm-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>级别</th>
              <th>设备</th>
              <th>异常事件</th>
              <th>位置</th>
              <th>触发时间</th>
              <th>持续 / 状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <div className="table-empty">
                    <CircleCheck size={18} /> 没有匹配的事件记录
                  </div>
                </td>
              </tr>
            )}
            {filtered.map((a) => {
              const act = isActiveAlarm(a);
              return (
                <tr key={a.id} className={`data-row ${act ? 'is-active' : 'is-cleared'}`} onClick={() => selectAlarm(a.id)}>
                  <td>
                    <span className={`sev-chip sev-chip--${a.severity}`}>
                      {a.severity === 'critical' ? <Siren size={12} /> : a.severity === 'warning' ? <TriangleAlert size={12} /> : <Activity size={12} />}
                      {SEVERITY_LABEL[a.severity]}
                    </span>
                  </td>
                  <td>
                    <div className="cell-device">
                      <b>{a.deviceName || a.deviceId}</b>
                      <small>
                        {a.deviceId} · {a.floor} {a.zone}
                      </small>
                    </div>
                  </td>
                  <td>
                    <div className="cell-event">
                      <b>{a.label}</b>
                      <small>
                        <span className="mono-chip">{a.code}</span>
                        {a.repeatCount > 1 && <span>重复 ×{a.repeatCount}</span>}
                      </small>
                    </div>
                  </td>
                  <td className="cell-mono">{a.location || a.zone}</td>
                  <td className="cell-mono">{fmtDateTime(a.raisedAt)}</td>
                  <td>
                    {act ? (
                      <div className="cell-status">
                        <span className={`status-dot status-dot--${a.status === 'acknowledged' ? 'ack' : a.severity}`} />
                        <span>{a.status === 'acknowledged' ? '已确认' : '未处理'}</span>
                        <small>{elapsedSince(a.raisedAt, now)}</small>
                      </div>
                    ) : (
                      <div className="cell-status">
                        <Check size={12} /> 已恢复 <small>{fmtTimeOnly(a.clearedAt || a.updatedAt)}</small>
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="row-actions">
                      <button
                        className="icon-text-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectAlarm(a.id);
                        }}
                        title="在三维场景中定位"
                      >
                        <MapPin size={13} /> 定位
                      </button>
                      {act && a.status !== 'acknowledged' && (
                        <button
                          className="icon-text-btn"
                          disabled={!!busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            ack(a);
                          }}
                        >
                          {busy === `ack:${a.id}` ? <span className="mini-spinner" /> : <Check size={13} />} 确认
                        </button>
                      )}
                      {act && (
                        <button
                          className="icon-text-btn"
                          disabled={!!busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            clear(a);
                          }}
                        >
                          {busy === `clear:${a.id}` ? <span className="mini-spinner" /> : <RotateCcw size={13} />} {isDemo ? '复位' : '本地关闭'}
                        </button>
                      )}
                      {!act && (
                        <button
                          className="icon-text-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectAlarm(a.id);
                          }}
                        >
                          查看设备 <ArrowUpRight size={12} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="overlay-foot">
        <span>
          <span className="tiny-dot" /> WebSocket 增量事件 · 当前保留 {alarms.length} 条 / 最多 120 条
        </span>
        <span>活跃告警不清空历史；复位后保留在「已恢复」并以绿色标记。</span>
      </div>
    </OverlayFrame>
  );
}

/* ---------------------------------- 设备台账 ---------------------------------- */

const TYPE_ICONS: Record<DeviceType, React.ReactNode> = {
  stacker: <Layers3 size={15} />,
  conveyor: <Waypoints size={15} />,
  agv: <Truck size={15} />,
  arm: <Bot size={15} />,
  lift: <ArrowUpRight size={15} />,
  wrapper: <RefreshCw size={15} />,
};

/** 设备台账只展示堆垛机与输送机两类（其余类型不在本页出现）。 */
const REGISTRY_TYPES = ['stacker', 'conveyor'] as const;
const REGISTRY_TYPE_SET: ReadonlySet<DeviceType> = new Set(REGISTRY_TYPES);

export function DeviceRegistry() {
  const allDevices = useAppStore((s) => s.devices);
  const devices = useMemo(() => allDevices.filter((d) => REGISTRY_TYPE_SET.has(d.type)), [allDevices]);
  const alarms = useAppStore((s) => s.alarms);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const selectDevice = useAppStore((s) => s.selectDevice);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<'all' | DeviceType>('all');
  const [floor, setFloor] = useState<'all' | '1F' | '2F' | '3F'>('all');
  const activeAlarms = useMemo(() => {
    const ids = new Set(devices.map((d) => d.id));
    return alarms.filter((a) => isActiveAlarm(a) && ids.has(a.deviceId));
  }, [alarms, devices]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((d) => {
      if (type !== 'all' && d.type !== type) return false;
      // 堆垛机贯穿全楼，任何楼层视图下都保留；输送机按楼层过滤
      if (floor !== 'all' && d.floor !== floor && d.type !== 'stacker') return false;
      if (q && ![d.id, d.name, d.zone, d.description ?? ''].some((v) => v.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [devices, query, type, floor]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: devices.length };
    for (const d of devices) map[d.type] = (map[d.type] ?? 0) + 1;
    return map;
  }, [devices]);

  return (
    <OverlayFrame title="设备台账" en="DEVICE REGISTRY" subtitle="配置驱动的设备清单" icon={<Cpu size={20} />} onClose={() => setOverlay(null)} wide>
      <div className="registry-summary">
        <div className="registry-summary__copy">
          <b>{devices.length}</b> 台设备已接入配置
          <span>来源 <code>config/devices.yaml</code> · 场景节点自动绑定 · 修改后热重载即可生效</span>
        </div>
        <div className="registry-summary__stats">
          <span><span className="tiny-dot" /> 三维场景节点 182</span>
          <span><span className="tiny-dot is-red" /> 活跃告警 {activeAlarms.length}</span>
        </div>
      </div>
      <div className="overlay-toolbar">
        <div className="seg-tabs seg-tabs--wrap">
          {(['all', ...REGISTRY_TYPES] as const).map((t) => (
            <button key={t} className={`seg-tab ${type === t ? 'is-active' : ''}`} onClick={() => setType(t)}>
              {t === 'all' ? '全部' : typeLabel(t)} <span>{counts[t] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="overlay-tools">
          <div className="search-box">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索设备编码 / 名称 / 区域…" />
          </div>
          <select className="select-mini" value={floor} onChange={(e) => setFloor(e.target.value as typeof floor)}>
            <option value="all">全部楼层</option>
            <option value="1F">1F 出库与缓存层</option>
            <option value="2F">2F 拣选与缠膜层</option>
            <option value="3F">3F 入库与码垛层</option>
          </select>
        </div>
      </div>
      <div className="alarm-table-wrap">
        <table className="data-table registry-table">
          <thead>
            <tr>
              <th>设备</th>
              <th>类型</th>
              <th>楼层 / 区域</th>
              <th>场景节点</th>
              <th>当前状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((d) => {
              const als = activeAlarms.filter((a) => a.deviceId === d.id);
              const top = als[0];
              return (
                <tr key={d.id} className="data-row" onClick={() => selectDevice(d.id)}>
                  <td>
                    <div className="cell-device cell-device--icon">
                      <span className={`type-badge type-badge--${d.type}`}>{TYPE_ICONS[d.type]}</span>
                      <div>
                        <b>{d.name}</b>
                        <small>{d.id}</small>
                      </div>
                    </div>
                  </td>
                  <td>{typeLabel(d.type)}</td>
                  <td className="cell-mono">{d.floor} · {d.zone}</td>
                  <td className="cell-mono">{d.sceneNode ?? d.id}</td>
                  <td>
                    {als.length ? (
                      <span className={`inline-status inline-status--${top.severity}`}>
                        <span className="status-dot status-dot--{top.severity}" /> {als.length} 条告警 · {top.label}
                      </span>
                    ) : (
                      <span className="inline-status inline-status--ok">
                        <span className="status-dot status-dot--ok" /> 运行正常
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="row-arrow">
                      查看 <ArrowUpRight size={13} />
                    </span>
                  </td>
                </tr>
              );
            })}
            {list.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <div className="table-empty">
                    <CircleCheck size={18} /> 没有匹配的设备
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="overlay-foot">
        <span>
          <Cpu size={12} /> 编辑 <code>config/devices.yaml</code> 后调用 <code>POST /api/admin/reload</code> 或等待文件监听自动重载
        </span>
        <span>三维场景设备由 CAD 布局生成，告警/遥测按设备编码绑定。</span>
      </div>
    </OverlayFrame>
  );
}

/* ---------------------------------- 数据链路 ---------------------------------- */

export function LinkPanel() {
  const metrics = useAppStore((s) => s.metrics);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const l = metrics?.link;
  const modeLabel: Record<string, string> = {
    simulator: '演练数据源',
    http: 'S7 边缘网关',
    mqtt: 'MQTT 事件流',
    'redis-streams': 'Redis Streams',
    visu: 'WCS 后端轮询',
  };
  const flow = [
    { no: '01', title: '现场设备', en: 'EDGE', desc: 'S7-1500 · AGV 调度 · 机械臂', icon: <Server size={16} />, metric: '120 ms 轮询', tone: 'blue' },
    { no: '02', title: '边缘事件化', en: 'EDGE AGENT', desc: '边沿检测 · 去抖 · Outbox 持久化', icon: <Cpu size={16} />, metric: '只上报状态变化', tone: 'blue' },
    { no: '03', title: '事件流', en: 'EVENT STREAM', desc: modeLabel[l?.mode ?? 'simulator'] ?? '事件流', icon: <Radio size={16} />, metric: l?.paused ? '已暂停消费' : 'at-least-once', tone: l?.paused ? 'red' : 'amber' },
    { no: '04', title: '幂等状态机', en: 'STATE MACHINE', desc: 'eventId 去重 · 设备+code 聚合', icon: <ShieldAlert size={16} />, metric: `${fmtInt(l?.duplicatesDropped ?? 0)} 重复已丢弃`, tone: 'amber' },
    { no: '05', title: '事实库 + 缓冲', en: 'SQLITE + RING', desc: '活跃告警 · 历史 · seq 环形缓冲', icon: <Database size={16} />, metric: `${fmtInt(l?.bufferDepth ?? 0)} / ${fmtInt(l?.bufferCapacity ?? 4000)}`, tone: 'blue' },
    { no: '06', title: 'WebSocket 推送', en: 'REALTIME PUSH', desc: '增量事件 · 心跳 · lastSeq 续传', icon: <Wifi size={16} />, metric: `${l?.wsClients ?? 0} 个在线客户端`, tone: 'green' },
    { no: '07', title: '3D 数字孪生', en: 'TWIN VIEW', desc: 'Three.js · 增量更新 · 前端零轮询', icon: <Layers3 size={16} />, metric: '遥测 4 Hz · 指标 1 Hz', tone: 'green' },
  ];

  return (
    <OverlayFrame title="数据链路" en="EVENT PIPELINE" subtitle="事件驱动 · 实时推送 · 可追溯" icon={<Network size={20} />} onClose={() => setOverlay(null)} wide>
      <div className="link-hero">
        <div className="link-hero__left">
          <div className={`link-state ${l?.paused ? 'is-paused' : wsStatus === 'live' ? 'is-live' : 'is-warn'}`}>
            <span className="link-state__dot" />
            <div>
              <b>{l?.paused ? '消费已暂停 · 事件积压中' : wsStatus === 'live' ? '链路运行正常 · 实时推送中' : '链路重连中 · 等待续传'}</b>
              <small>
                接入模式 {modeLabel[l?.mode ?? 'simulator'] ?? '—'} · {l?.transportLabel || 'WebSocket + 环形缓冲'} · seq {fmtInt(l?.lastSeq ?? 0)}
              </small>
            </div>
          </div>
          <div className="link-hero__compare">
            <div className="compare-pill compare-pill--old">
              <span className="compare-tag">旧方案</span>
              <span>Redis 原始值 → 10s 定时扫描 → 10/30s 轮询</span>
              <small>采样丢失 · 25–45s 延迟 · 全量轮询</small>
            </div>
            <div className="compare-pill compare-pill--new">
              <span className="compare-tag">新方案</span>
              <span>边沿事件 → 幂等状态机 → WebSocket 增量推送</span>
              <small>Outbox 持久化 · at-least-once · 断线续传 · 前端零轮询</small>
            </div>
          </div>
        </div>
        <div className="link-kpis">
          <div className="link-kpi">
            <span className="link-kpi__label">{l?.mode === 'simulator' ? '演练事件吞吐' : '事件吞吐'}</span>
            <b>{fmtInt(l?.eventsPerMinute ?? 0)}<small>/min</small></b>
          </div>
          <div className="link-kpi">
            <span className="link-kpi__label">{l?.mode === 'simulator' ? '演练链路延迟' : '边缘 → 孪生'}</span>
            <b>{fmtInt(l?.edgeLatencyMs ?? 0)}<small>ms</small></b>
          </div>
          <div className="link-kpi">
            <span className="link-kpi__label">重复已去重</span>
            <b>{fmtInt(l?.duplicatesDropped ?? 0)}</b>
          </div>
          <div className="link-kpi">
            <span className="link-kpi__label">乱序已处理</span>
            <b>{fmtInt(l?.outOfOrderHandled ?? 0)}</b>
          </div>
          <div className="link-kpi">
            <span className="link-kpi__label">续传事件</span>
            <b>{fmtInt(l?.replayedEvents ?? 0)}</b>
          </div>
          <div className="link-kpi">
            <span className="link-kpi__label">运行时长</span>
            <b>{fmtShortDuration(l?.uptimeSeconds ?? 0)}</b>
          </div>
        </div>
      </div>

      <div className="flow-section">
        <div className="block-head">
          <span className="eyebrow">
            事件链路 <i>FROM PLC TO PIXELS</i>
          </span>
          <span className="block-head__meta">每条事件携带 eventId · 单调 seq · 源时间戳</span>
        </div>
        <div className="flow-strip">
          {flow.map((n, i) => (
            <div className="flow-item" key={n.no}>
              <div className={`flow-node flow-node--${n.tone}`}>
                <div className="flow-node__top">
                  <span className="flow-node__no">{n.no}</span>
                  <span className="flow-node__icon">{n.icon}</span>
                </div>
                <b>{n.title}</b>
                <small className="flow-node__en">{n.en}</small>
                <p>{n.desc}</p>
                <span className="flow-node__metric">{n.metric}</span>
              </div>
              {i < flow.length - 1 && (
                <div className="flow-arrow" aria-hidden="true">
                  <ArrowRight size={14} />
                  <span />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="link-grid">
        <div className="link-card">
          <div className="block-head">
            <span className="eyebrow">
              关键设计 <i>GUARANTEES</i>
            </span>
          </div>
          <ul className="guarantee-list">
            <li>
              <span className="guarantee-no">A</span>
              <div>
                <b>幂等与去重</b>
                <p>每条事件带全局唯一 eventId 与边缘单调 edgeSeq；服务端在事务内判重，重复投递只累加 repeatCount，不生成重复告警。</p>
              </div>
            </li>
            <li>
              <span className="guarantee-no">B</span>
              <div>
                <b>不误恢复 · 复燃合并</b>
                <p>恢复事件到达即广播；800ms 复燃窗内再次触发会合并回原实例。边缘侧对 raised/cleared 去抖，短于去抖窗的瞬时抖动会被滤除；采集异常时保持原告警而非批量恢复。</p>
              </div>
            </li>
            <li>
              <span className="guarantee-no">C</span>
              <div>
                <b>断线续传</b>
                <p>浏览器重连携带 lastSeq，落入 4000 条环形缓冲则增量重放；超界自动回退 snapshot，状态以事实库为准。</p>
              </div>
            </li>
            <li>
              <span className="guarantee-no">D</span>
              <div>
                <b>渲染解耦</b>
                <p>告警事件低频强一致；遥测 4 Hz 只驱动动画并可丢弃；WebGL 按设备编码增量映射，不重建场景、不轮询全量。</p>
              </div>
            </li>
          </ul>
        </div>
        <div className="link-card">
          <div className="block-head">
            <span className="eyebrow">
              配置与部署 <i>CONFIG-DRIVEN</i>
            </span>
          </div>
          <div className="config-list">
            <div className="config-row">
              <code>config/devices.yaml</code>
              <span>设备身份 · 场景节点 · 告警字典</span>
              <b>{useAppStore.getState().devices.length} 台</b>
            </div>
            <div className="config-row">
              <code>config/plcs.yaml</code>
              <span>S7 连接 · DB 块读写地址 · 轮询周期</span>
              <b>12 个 PLC</b>
            </div>
            <div className="config-row">
              <code>config/pipeline.yaml</code>
              <span>数据源模式 · 去抖 · 缓冲 · 端口</span>
              <b>{l?.mode ?? 'simulator'}</b>
            </div>
            <div className="config-row">
              <code>config/site.yaml</code>
              <span>站点品牌 · 楼层 · 机位 · 演练剧本</span>
              <b>6 处机位</b>
            </div>
          </div>
          <div className="link-note">
            <ShieldAlert size={14} />
            <p>
              当前为 <b>{l?.mode === 'simulator' ? '演练模式' : '现场接入模式'}</b>。接入真实 PLC 时，将 <code>pipeline.source.mode</code> 改为 <code>http</code>，启动 <code>npm run gateway</code>，按 <code>docs/GATEWAY_S7.md</code> 核对 DB 地址并先以 <code>--dry-run</code> 验证。
            </p>
          </div>
          <div className="link-doc">
            <span>架构方案文档</span>
            <code>docs/ALARM_ARCHITECTURE.md</code>
            <span>·</span>
            <code>docs/API.md</code>
            <span>·</span>
            <code>docs/GATEWAY_S7.md</code>
          </div>
        </div>
      </div>
      <div className="overlay-foot">
        <span>
          <ShieldAlert size={12} /> 遥测为独立高频通道，可丢弃可合并；告警为持久化事件，不允许丢失。
        </span>
        <span>数字孪生客户端不轮询告警接口；仅在重连时请求重放或 snapshot。</span>
      </div>
    </OverlayFrame>
  );
}

void History;
void Zap;
