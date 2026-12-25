import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Info, RotateCcw, X } from 'lucide-react';
import { BrandMark } from './Logo';
import { useAppStore } from '@/lib/store';
import { fmtInt, typeLabel } from '@/lib/format';
import { SITE_LAYOUT } from '@/three/WarehouseScene';
import type { DeviceType } from '@shared/protocol';

const sceneStats = SITE_LAYOUT.stats as { agvs?: number; cranes?: number; conveyors?: number };

/* ---------------------------------- 启动加载 ---------------------------------- */

export function LoadingScreen({ ready, sceneReady, error, onRetry }: { ready: boolean; sceneReady: boolean; error: string | null; onRetry: () => void }) {
  const [pct, setPct] = useState(4);
  const [leaving, setLeaving] = useState(false);
  const [done, setDone] = useState(false);
  const allReady = ready && sceneReady;

  useEffect(() => {
    if (done) return;
    const id = window.setInterval(() => {
      setPct((p) => {
        const cap = allReady ? 100 : error ? 16 : 88;
        if (p >= cap) return p;
        return Math.min(cap, p + Math.max(0.8, (cap - p) * 0.075));
      });
    }, 90);
    return () => window.clearInterval(id);
  }, [allReady, error, done]);

  useEffect(() => {
    if (!allReady || pct < 99.9) return;
    const t1 = window.setTimeout(() => setLeaving(true), 320);
    const t2 = window.setTimeout(() => setDone(true), 1180);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [allReady, pct]);

  if (done) return null;
  const stage = !ready ? 0 : !sceneReady ? 1 : 2;
  const states = [
    { label: '读取 CAD 布局与设备台账', en: 'PARSE LAYOUT' },
    { label: '加载 PBR 模型与光照环境', en: 'BUILD TWIN' },
    { label: '接入事件流与渲染管线', en: 'LINK & COMPILE' },
  ];

  return (
    <div className={`boot-screen ${leaving ? 'is-leaving' : ''}`} aria-busy={!allReady}>
      <div className="boot-grid" aria-hidden="true" />
      <div className="boot-watermark" aria-hidden="true">HENGAN</div>
      <div className="boot-top">
        <div className="boot-brand">
          <BrandMark size={40} />
          <div>
            <b>HENGAN</b>
            <span>恒安纸业 · 重庆三期</span>
          </div>
        </div>
        <div className="boot-top__meta">
          <span>DIGITAL TWIN</span>
          <span>3D-SCADA</span>
          <span>CHONGQING · PHASE III</span>
        </div>
      </div>

      <div className="boot-center">
        <span className="boot-kicker">PAPERFLOW · INTELLIGENT WAREHOUSE</span>
        <h1>
          纸品智能立体库
          <small>数字孪生运营中心</small>
        </h1>
        <p className="boot-lead">把 12 条巷道、42,336 个货位与三层作业面，放进同一束光里。</p>
        <div className="boot-meter">
          <span className="boot-meter__fill" style={{ width: `${pct}%` }} />
          <span className="boot-meter__head" style={{ left: `${pct}%` }} />
          <span className="boot-meter__ticks" />
        </div>
        <div className="boot-status">
          <span className="boot-status__dot" />
          {error && !ready ? (
            <span>
              暂时无法连接后端服务：{error}
              <button className="boot-retry" onClick={onRetry}>
                <RotateCcw size={12} /> 重新接入
              </button>
            </span>
          ) : !allReady ? (
            <span>{stage === 0 ? '正在校验事件链路与设备配置…' : '正在装载工业资产、编译光照与材质…'}</span>
          ) : (
            <span>数字孪生已就绪，进入运营视图…</span>
          )}
          <b>{String(Math.round(pct)).padStart(2, '0')}%</b>
        </div>
      </div>

      <div className="boot-steps">
        {states.map((s, i) => (
          <div key={s.en} className={`boot-step ${i < stage ? 'is-done' : i === stage ? 'is-active' : ''}`}>
            <span className="boot-step__no">0{i + 1}</span>
            <div>
              <b>{s.label}</b>
              <small>{s.en}</small>
            </div>
            <span className="boot-step__state">{i < stage ? <Check size={13} /> : i === stage ? <span className="mini-spinner" /> : null}</span>
          </div>
        ))}
      </div>

      <div className="boot-foot">
        <span>12 巷道 · 42,336 货位</span>
        <span>{sceneStats.agvs} AGV · {sceneStats.cranes} 堆垛机 · {sceneStats.conveyors} 输送段</span>
        <span>实时事件 · WebSocket 推送 · 前端零轮询</span>
      </div>
    </div>
  );
}

/* ---------------------------------- 悬停提示 ---------------------------------- */

export function HoverTip() {
  const hover = useAppStore((s) => s.hover);
  const devices = useAppStore((s) => s.devices);
  const alarms = useAppStore((s) => s.alarms);
  const overlay = useAppStore((s) => s.overlay);
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId);
  if (!hover || overlay || selectedDeviceId) return null;
  const dev = devices.find((d) => d.id === hover.deviceId);
  if (!dev) return null;
  const active = alarms.filter((a) => a.deviceId === dev.id && (a.status === 'active' || a.status === 'acknowledged'));
  const left = Math.min(window.innerWidth - 270, hover.x + 18);
  const top = Math.min(window.innerHeight - 110, hover.y + 20);
  return (
    <div className="hover-tip" style={{ left, top }}>
      <div className="hover-tip__head">
        <span className={`type-badge type-badge--${dev.type}`}>{typeLabel(dev.type).slice(0, 1)}</span>
        <div>
          <b>{dev.name}</b>
          <small>
            {dev.id} · {dev.floor} · {dev.zone}
          </small>
        </div>
        {active.length > 0 ? <span className={`hover-tip__state is-${active[0].severity}`}>{active.length} 条告警</span> : <span className="hover-tip__state is-ok">正常</span>}
      </div>
      <div className="hover-tip__foot">
        <span>点击查看实时遥测与处置</span>
        <span className="hover-tip__key">CLICK</span>
      </div>
    </div>
  );
}

/* ---------------------------------- 轻提示 ---------------------------------- */

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const overlay = useAppStore((s) => s.overlay);

  useEffect(() => {
    if (!toasts.length) return;
    const timers = toasts.map((t) => window.setTimeout(() => dismissToast(t.id), 5600));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [toasts, dismissToast]);

  const visible = toasts.slice(-2);
  if (!visible.length) return null;
  return (
    <div className={`toast-stack ${overlay ? 'is-under-overlay' : ''}`} aria-live="polite">
      {visible.map((t) => (
        <div key={t.id} className={`toast toast--${t.kind}`}>
          <span className="toast__icon">
            {t.kind === 'alarm' ? <AlertTriangle size={16} /> : t.kind === 'clear' ? <CheckCircle2 size={16} /> : t.kind === 'error' ? <X size={16} /> : <Info size={16} />}
          </span>
          <div className="toast__copy">
            <b>{t.title}</b>
            {t.message && <small>{t.message}</small>}
          </div>
          <button className="toast__close" onClick={() => dismissToast(t.id)} aria-label="关闭提示">
            <X size={13} />
          </button>
          <span className="toast__life" />
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------- 底部状态 ---------------------------------- */

export function BottomStats() {
  const stats = useAppStore((s) => s.sceneStats);
  const hasRealStats = !!stats && stats.calls > 10;
  return (
    <div className="bottom-stats" aria-label="渲染与链路状态">
      <span className="bottom-stats__item">
        <b>{stats?.fps ?? '—'}</b> FPS
      </span>
      <span className="bottom-stats__sep" />
      {hasRealStats ? (
        <>
          <span className="bottom-stats__item">
            DC <b>{fmtInt(stats!.calls)}</b>
          </span>
          <span className="bottom-stats__sep" />
          <span className="bottom-stats__item">
            TRI <b>{(stats!.triangles / 1_000_000).toFixed(2) + 'M'}</b>
          </span>
        </>
      ) : (
        <span className="bottom-stats__item">POST <b>GTAO · BLOOM</b></span>
      )}
      <span className="bottom-stats__sep" />
      <span className="bottom-stats__item bottom-stats__item--dim">
        WEBGL2 · ACES · {stats && stats.totalModels > 0 && stats.loadedModels === stats.totalModels ? 'GLB PBR' : stats ? 'HYBRID' : '—'}
      </span>
    </div>
  );
}

export function CornerHint() {
  return (
    <div className="corner-hint">
      <span className="corner-hint__mouse" aria-hidden="true">
        <i />
      </span>
      <span>拖拽旋转</span>
      <span className="dot-sep" />
      <span>滚轮缩放</span>
      <span className="dot-sep" />
      <span>右键平移</span>
      <span className="dot-sep" />
      <span>单击选中 · 双击聚焦放大</span>
    </div>
  );
}

/* ---------------------------------- 辅助 ---------------------------------- */

export function MiniLegend() {
  return (
    <div className="mini-legend">
      <span><i className="legend-dot legend-dot--critical" /> 紧急</span>
      <span><i className="legend-dot legend-dot--warning" /> 警告</span>
      <span><i className="legend-dot legend-dot--info" /> 提示</span>
    </div>
  );
}

void useMemo;
void fmtInt;
void CheckCircle2;
void typeLabel;
void (null as unknown as DeviceType);
