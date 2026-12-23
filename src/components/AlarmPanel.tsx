import { Activity, ArrowUpRight, Check, ChevronRight, Clock3, MapPin, RotateCcw, ShieldAlert, Siren, TriangleAlert, X, CheckCheck } from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { elapsedSince, fmtTimeOnly, isActiveAlarm, SEVERITY_LABEL, typeLabel } from '@/lib/format';
import { useAlarmAction, useNow } from '@/lib/hooks';
import type { AlarmRecord, Severity } from '@shared/protocol';

function severityIcon(s: Severity) {
  if (s === 'critical') return <Siren size={14} />;
  if (s === 'warning') return <TriangleAlert size={14} />;
  return <Activity size={14} />;
}

export function AlarmPanel() {
  const now = useNow(1000);
  const alarms = useAppStore((s) => s.alarms);
  const site = useAppStore((s) => s.site);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const selectAlarm = useAppStore((s) => s.selectAlarm);
  const selectDevice = useAppStore((s) => s.selectDevice);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const isDemo = useAppStore((s) => s.metrics?.link.mode === 'simulator');
  const { busy, ack, clear } = useAlarmAction();

  const sevRank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  const active = alarms
    .filter(isActiveAlarm)
    .sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || new Date(b.raisedAt).getTime() - new Date(a.raisedAt).getTime());
  const focus = active[0];
  const queue = active.slice(1, 7);
  const recent = alarms
    .filter((a) => a.status === 'cleared')
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 3);
  const activeCount = active.length;
  const criticalCount = active.filter((a) => a.severity === 'critical').length;

  const onAck = async (e: React.MouseEvent, rec: AlarmRecord) => {
    e.stopPropagation();
    await ack(rec);
  };
  const onClear = async (e: React.MouseEvent, rec: AlarmRecord) => {
    e.stopPropagation();
    await clear(rec);
  };

  return (
    <aside className="right-rail alarm-panel" aria-label="实时告警">
      <section className="glass-card alarm-card">
        <div className="alarm-head">
          <div>
            <div className="eyebrow">
              实时事件 <i>LIVE EVENTS</i>
            </div>
            <div className="alarm-head__title">
              <h2>告警与异常</h2>
              <span className={`alarm-total ${criticalCount > 0 ? 'is-critical' : activeCount > 0 ? 'is-warning' : 'is-ok'}`}>
                <span className="alarm-total__dot" />
                {activeCount > 0 ? `${activeCount} 条活跃` : '运行平稳'}
              </span>
            </div>
          </div>
          <button className="all-link" onClick={() => setOverlay('alarms')}>
            全部记录 <ChevronRight size={14} />
          </button>
        </div>

        {focus ? (
          <article
            className={`spotlight spotlight--${focus.severity}`}
            onClick={() => selectAlarm(focus.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && selectAlarm(focus.id)}
          >
            <div className="spotlight__top">
              <span className={`sev-chip sev-chip--${focus.severity}`}>
                {severityIcon(focus.severity)}
                {SEVERITY_LABEL[focus.severity]}
              </span>
              <span className="alarm-code">{focus.code}</span>
              <span className="spotlight__elapsed">
                <Clock3 size={12} /> 已持续 {elapsedSince(focus.raisedAt, now)}
              </span>
            </div>
            <h3 className="spotlight__title">{focus.label}</h3>
            <div className="spotlight__device">
              <span className="device-type-icon">{typeLabel(focus.deviceType)}</span>
              <b>{focus.deviceName || focus.deviceId}</b>
              <span className="spotlight__loc">
                <MapPin size={12} /> {focus.zone} · {focus.floor}
              </span>
            </div>
            <p className="spotlight__advice">{focus.advice || '请前往现场确认设备状态并排除异常。'}</p>
            <div className="spotlight__meta">
              <span>触发 {fmtTimeOnly(focus.raisedAt)}</span>
              <span className="dot-sep" />
              <span>来源 {focus.source === 'simulator' ? '演练数据源' : focus.source.toUpperCase()}</span>
              {focus.repeatCount > 1 && (
                <>
                  <span className="dot-sep" />
                  <span>重复上报 ×{focus.repeatCount}</span>
                </>
              )}
            </div>
            <div className="spotlight__actions">
              <button
                className="btn btn--primary"
                onClick={(e) => {
                  e.stopPropagation();
                  selectDevice(focus.deviceId, { alarmId: focus.id });
                }}
              >
                <MapPin size={14} /> 定位设备
              </button>
              <button className="btn btn--ghost" disabled={!!busy || focus.status === 'acknowledged'} onClick={(e) => onAck(e, focus)}>
                {focus.status === 'acknowledged' ? <CheckCheck size={14} /> : <Check size={14} />}
                {focus.status === 'acknowledged' ? '已确认' : busy === `ack:${focus.id}` ? '确认中…' : '确认'}
              </button>
              <button className="btn btn--ghost" disabled={!!busy} onClick={(e) => onClear(e, focus)} title={isDemo ? '演示模式：复位该告警实例' : '仅关闭本系统告警，不会复位现场 PLC；请在现场完成复位'}>
                {busy === `clear:${focus.id}` ? <span className="mini-spinner" /> : <RotateCcw size={14} />}
                {isDemo ? '复位' : '本地关闭'}
              </button>
            </div>
          </article>
        ) : (
          <div className="alarm-empty">
            <div className="alarm-empty__visual" aria-hidden="true">
              <svg viewBox="0 0 160 80" width="160" height="80">
                <defs>
                  <radialGradient id="emptyGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="0" stopColor="#64E0AE" stopOpacity=".22" />
                    <stop offset="1" stopColor="#64E0AE" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <ellipse cx="80" cy="44" rx="72" ry="34" fill="url(#emptyGlow)" />
                <circle cx="80" cy="44" r="8" fill="none" stroke="rgba(100,224,174,.45)" />
                <circle cx="80" cy="44" r="20" fill="none" stroke="rgba(100,224,174,.26)" strokeDasharray="2 5" />
                <circle cx="80" cy="44" r="34" fill="none" stroke="rgba(100,224,174,.15)" strokeDasharray="2 7" />
                <circle cx="80" cy="44" r="4" fill="#78E8BC" />
                <path d="M76 44.5l3 3 5.5-6" stroke="#08110E" strokeWidth="1.7" fill="none" />
              </svg>
            </div>
            <b>当前无活跃告警</b>
            <p>12 条巷道 · 三层作业面运行平稳，链路持续监听中。</p>
            <div className="alarm-empty__meta">
              <span className="tiny-dot" /> {wsStatus === 'live' ? 'WebSocket 实时监听中' : '链路重连中'}
              {site?.site.name ? ` · ${site.site.name}` : ''}
            </div>
          </div>
        )}

        {queue.length > 0 && (
          <div className="queue">
            <div className="queue__head">
              <span className="eyebrow">
                待处理队列 <i>QUEUE</i>
              </span>
              <span className="queue__count">{String(activeCount - 1).padStart(2, '0')}</span>
            </div>
            <div className="queue__list">
              {queue.map((a) => (
                <button key={a.id} className={`alarm-row alarm-row--${a.severity}`} onClick={() => selectAlarm(a.id)}>
                  <span className="alarm-row__bar" />
                  <span className="alarm-row__body">
                    <span className="alarm-row__top">
                      <b>{a.deviceName || a.deviceId}</b>
                      <span className="mono-chip">{a.code}</span>
                      {a.status === 'acknowledged' && <span className="ack-chip">已确认</span>}
                    </span>
                    <span className="alarm-row__label">{a.label}</span>
                    <span className="alarm-row__meta">
                      <span>{a.zone}</span>
                      <span className="dot-sep" />
                      <span>{a.floor}</span>
                      <span className="dot-sep" />
                      <span>{fmtTimeOnly(a.raisedAt)}</span>
                    </span>
                  </span>
                  <span className="alarm-row__side">
                    <span className="alarm-row__elapsed">{elapsedSince(a.raisedAt, now)}</span>
                    <ArrowUpRight size={14} />
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {recent.length > 0 && (
          <div className="recent">
            <span className="eyebrow">
              最近恢复 <i>RESOLVED</i>
            </span>
            <div className="recent__list">
              {recent.map((a) => (
                <div className="recent-row" key={a.id}>
                  <span className="recent-row__check">
                    <Check size={11} />
                  </span>
                  <span className="recent-row__main">
                    <b>{a.deviceName || a.deviceId}</b>
                    <small>{a.label}</small>
                  </span>
                  <span className="recent-row__time">{fmtTimeOnly(a.clearedAt || a.updatedAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="alarm-foot">
          <span className="alarm-foot__live">
            <span className={`tiny-dot ${wsStatus === 'live' ? '' : 'is-warn'}`} />
            {wsStatus === 'live' ? 'WebSocket 实时推送' : wsStatus === 'reconnecting' ? '链路重连 · 续传中' : '链路接入中'}
          </span>
          <span className="alarm-foot__sep" />
          <span>前端零轮询 · 增量推送</span>
          <span className="alarm-foot__right">
            <ShieldAlert size={12} /> 巡检正常
          </span>
        </div>
      </section>
    </aside>
  );
}

void X;
