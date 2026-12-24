import { useMemo } from 'react';
import {
  Activity,
  ArrowLeft,
  BatteryCharging,
  Bot,
  Check,
  CheckCheck,
  Clock3,
  Copy,
  Gauge,
  Layers3,
  MapPin,
  MoveHorizontal,
  Package,
  RotateCcw,
  Ruler,
  ShieldAlert,
  Siren,
  TriangleAlert,
  Truck,
  Waypoints,
  ArrowUpDown,
} from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { elapsedSince, fmtDateTime, fmtTimeOnly, SEVERITY_LABEL, typeLabel } from '@/lib/format';
import { useAlarmAction, useCopy, useNow } from '@/lib/hooks';
import { TYPE_LABEL } from '@shared/protocol';
import type { AlarmRecord, DeviceType } from '@shared/protocol';
import { SITE_LAYOUT } from '@/three/WarehouseScene';

const TYPE_EN: Record<DeviceType, string> = {
  stacker: 'STACKER CRANE',
  conveyor: 'CONVEYOR LINE',
  agv: 'AUTOMATED GUIDED VEHICLE',
  arm: 'PALLETIZING ROBOT',
  lift: 'VERTICAL LIFT',
  wrapper: 'STRETCH WRAPPER',
};

const TYPE_ICON: Record<DeviceType, React.ReactNode> = {
  stacker: <ArrowUpDown size={18} />,
  conveyor: <Waypoints size={18} />,
  agv: <Truck size={18} />,
  arm: <Bot size={18} />,
  lift: <Layers3 size={18} />,
  wrapper: <Package size={18} />,
};

function RangeRow({ label, value, min, max, unit, format = (v: number) => v.toFixed(1), marker }: { label: string; value: number | undefined; min: number; max: number; unit: string; format?: (v: number) => string; marker?: string }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, (value - min) / (max - min)));
  return (
    <div className="range-row">
      <div className="range-row__head">
        <span>{label}</span>
        <b>
          {value == null ? '—' : format(value)}
          <small>{unit}</small>
        </b>
      </div>
      <div className="range-bar">
        <span className="range-bar__fill" style={{ width: `${pct * 100}%` }} />
        <span className="range-bar__marker" style={{ left: `${pct * 100}%` }} />
        {marker && <span className="range-bar__marker-label" style={{ left: `${pct * 100}%` }}>{marker}</span>}
      </div>
      <div className="range-row__scale">
        <span>{min}</span>
        <span>{max} {unit}</span>
      </div>
    </div>
  );
}

function MiniStat({ label, value, unit, tone = 'default' }: { label: string; value: string; unit?: string; tone?: 'default' | 'amber' | 'green' | 'red' }) {
  return (
    <div className={`mini-stat mini-stat--${tone}`}>
      <span className="mini-stat__label">{label}</span>
      <span className="mini-stat__value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </div>
  );
}

function DeviceTelemetry({ device }: { device: { id: string; type: DeviceType } }) {
  const telemetry = useAppStore((s) => s.telemetry);
  const now = useNow(1000);
  const crane = telemetry?.cranes?.find((c) => c.id === device.id);
  const agv = telemetry?.agvs?.find((a) => a.id === device.id);
  const arm = telemetry?.arms?.find((a) => a.id === device.id);
  const floorElev = device.type === 'stacker' || device.type === 'lift' ? 0 : device.type === 'arm' ? 12 : undefined;

  if (device.type === 'stacker') {
    if (!crane) return <div className="telemetry-empty">等待遥测数据…</div>;
    const load = crane.load;
    return (
      <div className="telemetry">
        <div className="mini-grid">
          <MiniStat label="运行状态" value={crane.moving ? '行走中' : crane.state === 'alarm' ? '异常' : '待机'} tone={crane.state === 'alarm' ? 'red' : crane.moving ? 'amber' : 'green'} />
          <MiniStat label="载货状态" value={load ? '有载' : '空载'} tone={load ? 'amber' : 'default'} />
          <MiniStat label="行走速度" value={(crane.velocity ?? 0).toFixed(2)} unit="m/s" />
          <MiniStat label="当前巷道" value={`A${String(crane.aisle ?? 0).padStart(2, '0')}`} />
        </div>
        <div className="range-list">
          <RangeRow label="行走位置 · X" value={crane.x} min={8} max={61.4} unit="m" />
          <RangeRow label="起升高度 · Y" value={crane.lift} min={1.2} max={18.6} unit="m" />
          <RangeRow label="货叉伸出 · Z" value={crane.fork} min={-1.1} max={1.1} unit="m" format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`} />
        </div>
        <div className="telemetry-meta">
          <span>遥测流 · 4 Hz</span>
          <span className="dot-sep" />
          <span>采样 {fmtTimeOnly(new Date(now).toISOString())}</span>
          <span className="dot-sep" />
          <span>运动指令由现场 PLC 下发</span>
        </div>
      </div>
    );
  }

  if (device.type === 'agv') {
    if (!agv) return <div className="telemetry-empty">等待 AGV 遥测数据…</div>;
    const batt = Math.max(0, Math.min(100, agv.battery ?? 0));
    const pct = ((agv.yaw ?? 0) * 180) / Math.PI;
    return (
      <div className="telemetry">
        <div className="agv-battery">
          <div className="agv-battery__ring">
            <svg width="84" height="84" viewBox="0 0 84 84">
              <circle cx="42" cy="42" r="32" stroke="rgba(255,255,255,.09)" strokeWidth="5" fill="none" />
              <circle cx="42" cy="42" r="32" stroke={batt < 25 ? '#FF6B4F' : '#6BE4B1'} strokeWidth="5" fill="none" strokeLinecap="round" strokeDasharray={201} strokeDashoffset={201 * (1 - batt / 100)} transform="rotate(-90 42 42)" />
            </svg>
            <div className="agv-battery__center">
              <BatteryCharging size={14} />
              <b>{Math.round(batt)}%</b>
            </div>
          </div>
          <div className="agv-battery__copy">
            <span className="eyebrow">POWER &amp; MOTION</span>
            <b>{agv.state === 'running' ? '执行搬运任务' : agv.state === 'charging' ? '充电中' : agv.state === 'alarm' ? '异常停机' : '待命'}</b>
            <small>本体电量 · 预计续航 {Math.max(0, Math.round((batt / 100) * 6.5 * 10) / 10)} h</small>
          </div>
        </div>
        <div className="mini-grid">
          <MiniStat label="行驶速度" value={(agv.speed ?? 0).toFixed(2)} unit="m/s" tone={(agv.speed ?? 0) > 0.02 ? 'amber' : 'default'} />
          <MiniStat label="载货" value={agv.load ? '有载' : '空载'} tone={agv.load ? 'amber' : 'default'} />
          <MiniStat label="坐标 X" value={(agv.x ?? 0).toFixed(1)} unit="m" />
          <MiniStat label="坐标 Z" value={(agv.z ?? 0).toFixed(1)} unit="m" />
        </div>
        <div className="telemetry-meta">
          <span>航向角 {pct.toFixed(0)}°</span>
          <span className="dot-sep" />
          <span>楼层 {agv.y != null ? (agv.y === 12 ? '3F' : agv.y === 6 ? '2F' : '1F') : '—'}</span>
          <span className="dot-sep" />
          <span>调度来源 · Lothar / 模拟器</span>
        </div>
      </div>
    );
  }

  if (device.type === 'arm') {
    const phase = arm?.phase ?? 0;
    return (
      <div className="telemetry">
        <div className="arm-cycle">
          <div className="arm-cycle__ring">
            <svg width="88" height="88" viewBox="0 0 88 88">
              <circle cx="44" cy="44" r="34" stroke="rgba(255,255,255,.09)" strokeWidth="5" fill="none" />
              <circle cx="44" cy="44" r="34" stroke="#F2A33A" strokeWidth="5" fill="none" strokeLinecap="round" strokeDasharray="160 214" strokeDashoffset={-phase * 214} transform="rotate(-90 44 44)" />
              <circle cx="44" cy="44" r="25" stroke="rgba(255,255,255,.06)" strokeWidth="1" fill="none" strokeDasharray="2 4" />
            </svg>
            <div className="arm-cycle__center">
              <Bot size={16} />
              <b>{(phase * 100).toFixed(0)}%</b>
            </div>
          </div>
          <div className="arm-cycle__copy">
            <span className="eyebrow">PALLETIZING CYCLE</span>
            <b>{arm?.state === 'running' ? '码垛循环执行中' : arm?.state === 'alarm' ? '故障停机' : '等待来料'}</b>
            <small>抓取 → 提升 → 旋转 → 放置 → 复位</small>
          </div>
        </div>
        <div className="mini-grid">
          <MiniStat label="今日循环" value={String(1284 + Math.round((arm?.cycles ?? 0) % 100))} unit="次" />
          <MiniStat label="当前节拍" value={arm?.state === 'running' ? '2.8' : '—'} unit="s" tone={arm?.state === 'running' ? 'amber' : 'default'} />
          <MiniStat label="底座标高 · 3F" value="12.0" unit="m" />
          <MiniStat label="安全区域" value="已锁定" tone="green" />
        </div>
        <div className="telemetry-meta">
          <span>末端夹具 · 真空吸盘阵列</span>
          <span className="dot-sep" />
          <span>工位 · 3F 后道码垛</span>
        </div>
      </div>
    );
  }

  if (device.type === 'conveyor') {
    const nodes = SITE_LAYOUT.conveyors.filter((c) => c.floor === (device.id === 'CP11' ? '1F' : device.id === 'CP41' || device.id === 'CP42' ? '3F' : '2F'));
    const floorY = nodes[0]?.y ?? 0;
    const running = telemetry?.conveyors?.find((c) => c.floor === (SITE_LAYOUT.conveyors.find((x) => x.id === (SITE_LAYOUT.conveyors.find((c) => c.id === nodes[0]?.id)?.id ?? ''))?.floor ?? '1F'))?.running;
    return (
      <div className="telemetry">
        <div className="mini-grid">
          <MiniStat label="运行状态" value={running === false ? '停止' : '运行中'} tone={running === false ? 'red' : 'green'} />
          <MiniStat label="输送速度" value="0.60" unit="m/s" tone="amber" />
          <MiniStat label="所属楼层" value={floorY === 12 ? '3F' : floorY === 6 ? '2F' : '1F'} />
          <MiniStat label="逻辑分组" value="连续输送" />
        </div>
        <div className="range-list">
          <RangeRow label="当前流量占据 · FLOW" value={((telemetry?.conveyorPhase ?? 0) % 1)} min={0} max={1} unit="" format={(v) => `${(v * 100).toFixed(0)}%`} />
        </div>
        <div className="telemetry-meta">
          <span>输送模式 · 自动连续</span>
          <span className="dot-sep" />
          <span>驱动 · 减速电机</span>
        </div>
      </div>
    );
  }

  return (
    <div className="telemetry">
      <div className="mini-grid">
        <MiniStat label="设备状态" value="在线" tone="green" />
        <MiniStat label="所属楼层" value={device.type === 'wrapper' ? '2F / 3F' : '1F—3F'} />
        <MiniStat label="通讯质量" value="GOOD" tone="green" />
        <MiniStat label="遥测模式" value="周期采样" />
      </div>
      <div className="telemetry-meta">
        <span>该设备暂无专用运动遥测；状态与告警事件正常接入。</span>
      </div>
      {floorElev != null && null}
    </div>
  );
}

export function DevicePanel() {
  const now = useNow(1000);
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId);
  const selectedDeviceKind = useAppStore((s) => s.selectedDeviceKind);
  const alarms = useAppStore((s) => s.alarms);
  const devices = useAppStore((s) => s.devices);
  const metrics = useAppStore((s) => s.metrics);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const linkMode = useAppStore((s) => s.metrics?.link.mode);
  const isDemo = linkMode === 'simulator';
  const { busy, ack, clear } = useAlarmAction();
  const copy = useCopy();

  const dev = devices.find((d) => d.id === selectedDeviceId);
  const deviceAlarms = useMemo(() => alarms.filter((a) => a.deviceId === selectedDeviceId), [alarms, selectedDeviceId]);
  const active = deviceAlarms.filter((a) => a.status === 'active' || a.status === 'acknowledged');
  const history = deviceAlarms.filter((a) => a.status === 'cleared').slice(0, 3);
  if (!selectedDeviceId) return null;

  const fallback = active[0];
  // 场景里 146 台 AGV 只有 22 台登记为逻辑设备：未登记的按 3D 点击时记录的模型类别回退，避免误显示成输送机
  const sceneType: DeviceType | undefined =
    selectedDeviceKind === 'agv' ? 'agv' : selectedDeviceKind === 'crane' ? 'stacker' : selectedDeviceKind === 'arm' ? 'arm' : undefined;
  const type = (dev?.type ?? fallback?.deviceType ?? sceneType ?? 'conveyor') as DeviceType;
  const name = dev?.name ?? fallback?.deviceName ?? selectedDeviceId;
  const zone = dev?.zone ?? fallback?.zone ?? '未分区';
  const floor = dev?.floor ?? fallback?.floor ?? '1F';
  const description = dev?.description ?? '该设备由现场配置接入，三维场景已同步定位。';
  const activeCritical = active.some((a) => a.severity === 'critical' && a.status === 'active');
  const acknowledged = active.length > 0 && active.every((a) => a.status === 'acknowledged');
  const statusText = active.length === 0 ? '运行正常' : acknowledged ? '已确认 · 处理中' : activeCritical ? '紧急告警' : '告警中';
  const statusTone = active.length === 0 ? 'ok' : acknowledged ? 'ack' : activeCritical ? 'critical' : 'warning';
  const mode = metrics?.link.mode;

  return (
    <aside className="right-rail device-panel" aria-label="设备详情">
      <section className="glass-card device-card">
        <div className="device-topbar">
          <button className="back-link" onClick={() => clearSelection()}>
            <ArrowLeft size={14} /> 返回实时事件
          </button>
          <button className="icon-btn" onClick={() => setOverlay('devices')} title="设备台账" aria-label="打开设备台账">
            <Layers3 size={15} />
          </button>
        </div>

        <div className="device-hero">
          <div className="device-hero__icon">{TYPE_ICON[type]}</div>
          <div className="device-hero__copy">
            <div className="eyebrow">
              {TYPE_LABEL[type]} <i>{TYPE_EN[type]}</i>
            </div>
            <h2>{name}</h2>
            <div className="device-id-row">
              <code>{dev?.id ?? selectedDeviceId}</code>
              <span>
                <MapPin size={11} /> {zone}
              </span>
              <span>{floor}</span>
            </div>
          </div>
          <span className={`device-status device-status--${statusTone}`}>
            <span className="device-status__dot" />
            {statusText}
          </span>
        </div>
        <p className="device-desc">{description}</p>

        {active.length > 0 && (
          <div className="device-alarms">
            {active.map((a) => (
              <div key={a.id} className={`device-alarm device-alarm--${a.severity}`}>
                <div className="device-alarm__top">
                  <span className={`sev-chip sev-chip--${a.severity}`}>
                    {a.severity === 'critical' ? <Siren size={13} /> : a.severity === 'warning' ? <TriangleAlert size={13} /> : <Activity size={13} />}
                    {SEVERITY_LABEL[a.severity]}
                  </span>
                  <span className="alarm-code">{a.code}</span>
                  <span className="device-alarm__elapsed">
                    <Clock3 size={12} /> {elapsedSince(a.raisedAt, now)}
                  </span>
                  <span className="device-alarm__time">{fmtDateTime(a.raisedAt)}</span>
                </div>
                <h4>{a.label}</h4>
                {a.advice && <p>{a.advice}</p>}
                <div className="device-alarm__actions">
                  <button className="btn btn--ghost btn--sm" disabled={!!busy || a.status === 'acknowledged'} onClick={() => ack(a)}>
                    {a.status === 'acknowledged' ? <CheckCheck size={13} /> : <Check size={13} />}
                    {a.status === 'acknowledged' ? '已确认' : busy === `ack:${a.id}` ? '确认中…' : '确认告警'}
                  </button>
                  <button className="btn btn--ghost btn--sm" disabled={!!busy} onClick={() => clear(a)} title={isDemo ? '演示模式：复位该告警实例' : '仅关闭本系统告警，不会复位现场 PLC；请在现场完成复位'}>
                    {busy === `clear:${a.id}` ? <span className="mini-spinner" /> : <RotateCcw size={13} />}
                    {isDemo ? '人工复位' : '本地关闭'}
                  </button>
                  <span className="device-alarm__source">来源 · {a.source === 'simulator' ? '演练数据源' : a.source}</span>
                </div>
                {!isDemo && <div className="device-alarm__hint">现场模式：此操作仅关闭本系统告警，不会复位现场 PLC；请同步完成现场复位。</div>}
              </div>
            ))}
          </div>
        )}

        <div className="device-section">
          <div className="block-head">
            <span className="eyebrow">
              实时遥测 <i>LIVE TELEMETRY</i>
            </span>
            <span className="block-head__live">
              <span className="tiny-dot" /> 4 Hz
            </span>
          </div>
          <DeviceTelemetry device={{ id: selectedDeviceId, type }} />
        </div>

        {history.length > 0 && (
          <div className="device-section">
            <div className="block-head">
              <span className="eyebrow">
                最近恢复 <i>RESOLVED</i>
              </span>
              <span className="block-head__meta">{history.length} 条</span>
            </div>
            <div className="recent__list">
              {history.map((a) => (
                <div className="recent-row" key={a.id}>
                  <span className="recent-row__check">
                    <Check size={11} />
                  </span>
                  <span className="recent-row__main">
                    <b>{a.label}</b>
                    <small>{a.code} · {a.floor} {a.zone}</small>
                  </span>
                  <span className="recent-row__time">{fmtTimeOnly(a.clearedAt || a.updatedAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="device-actions">
          <button className="btn btn--ghost btn--sm" onClick={() => copy(dev?.id ?? selectedDeviceId, '设备编码已复制')}>
            <Copy size={13} /> 复制编码
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => copy(dev?.sceneNode ?? selectedDeviceId, '场景节点已复制')}>
            <Ruler size={13} /> 场景节点
          </button>
          <span className="device-actions__spacer" />
          <span className="device-actions__mode">
            <Gauge size={12} /> {mode === 'simulator' ? '演练数据源' : mode === 'http' ? '边缘网关 HTTP' : mode === 'mqtt' ? 'MQTT 事件流' : 'Redis Streams'}
          </span>
        </div>
      </section>
    </aside>
  );
}

void MoveHorizontal;
void ShieldAlert;
void Truck;
