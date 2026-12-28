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
import {
  STACKER_DEVICE_MODE_LABEL,
  STACKER_DEVICE_STATUS_LABEL,
  STACKER_STEP_LABEL,
  STACKER_ACTION_LABEL,
  FORK_STATUS_LABEL,
} from '@shared/s7-block';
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

/**
 * 原始字段单元格：标签/数值被截断或较长时，鼠标悬停在单元格上显示完整字段名与完整值。
 * `full` 用于值是 JSX（如带 `small` 说明）时，显式提供悬停提示里的完整文本。
 */
function RawField({ label, value, full, wide, bad }: { label: string; value: React.ReactNode; full?: string; wide?: boolean; bad?: boolean }) {
  const fullText = full ?? (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
  return (
    <div className={wide ? 'raw-grid__wide' : undefined} title={fullText ? `${label}：${fullText}` : label}>
      <span>{label}</span>
      <b className={bad ? 'raw-bad' : undefined}>{value}</b>
    </div>
  );
}

function DeviceTelemetry({ device }: { device: { id: string; type: DeviceType; floor?: string } }) {
  const telemetry = useAppStore((s) => s.telemetry);
  const now = useNow(1000);
  const crane = telemetry?.cranes?.find((c) => c.id === device.id);
  const agv = telemetry?.agvs?.find((a) => a.id === device.id);
  const arm = telemetry?.arms?.find((a) => a.id === device.id);
  const lift = telemetry?.lifts?.find((l) => l.id === device.id);
  const stackerState = telemetry?.stackerStates?.find((s) => s.id === device.id);
  const conveyorState = telemetry?.conveyorStates?.find((s) => s.id === device.id);
  const floorElev = device.type === 'stacker' || device.type === 'lift' ? 0 : device.type === 'arm' ? 12 : undefined;

  if (device.type === 'stacker') {
    if (!crane) return <div className="telemetry-empty">堆垛机模型已就位；尚未接入现场数据（S7 整块采集），保持静态，不显示演示位置与运行状态。</div>;
    const load = crane.load;
    // S7 整块采集：堆垛机原始字段（DB1000，238B，每台独立 PLC）。
    // 字典来自 TIA 注释 / 旧 srmFormat；exceptionCode 1–128 单工位，UL05–08 双工位 1001–1128。
    const s = stackerState;
    const modeLabel = s?.deviceMode !== undefined ? STACKER_DEVICE_MODE_LABEL[s.deviceMode] ?? '未启动' : undefined;
    const statusLabel = s?.deviceStatus !== undefined ? STACKER_DEVICE_STATUS_LABEL[s.deviceStatus] : undefined;
    const stepLabel = s?.currStep !== undefined ? STACKER_STEP_LABEL[s.currStep] : undefined;
    const frontAction = s?.currActionFront !== undefined ? STACKER_ACTION_LABEL[s.currActionFront] : undefined;
    const backAction = s?.currActionBack !== undefined ? STACKER_ACTION_LABEL[s.currActionBack] : undefined;
    const forkLabel = (v: number | undefined) => (v === undefined ? '—' : `${FORK_STATUS_LABEL[v] ?? '未知'}（${v}）`);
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
        {s ? (
          <div className="raw-table">
            <div className="raw-table__head">
              <span>S7 整块采集 · DB1000（238 B）</span>
              <span className={`raw-badge ${s.online ? 'raw-badge--ok' : 'raw-badge--bad'}`}>{s.online ? '在线 0x7004' : `离线 commStatus=${s.commStatus ?? '—'}`}</span>
            </div>
            <div className="raw-grid">
              <RawField label="设备模式" value={`${s.deviceMode ?? '—'} · ${modeLabel ?? '—'}`} />
              <RawField label="设备状态" value={`${s.deviceStatus ?? '—'} · ${statusLabel ?? '—'}`} />
              <RawField label="原始位置 xPos / yPos" value={`${s.xPos ?? '—'} / ${s.yPos ?? '—'}`} />
              <RawField label="通讯状态 commStatus" value={`${s.commStatus ?? '—'}${s.commStatus === 0x7004 ? '（在线）' : '（离线）'}`} />
              <RawField label="是否异常 isException" value={s.isException ? '是' : '否'} bad={s.isException} />
              <RawField label="异常代码 exceptionCode" value={`${s.exceptionCode ?? '—'}`} />
              <RawField label="异常描述 exceptionDesc" value={s.exceptionDesc ? s.exceptionDesc : '—'} wide />
              <RawField label="异常时间 exceptionTime（DTL，PLC 本地时间）" value={s.exceptionTime || '—'} wide />
              <RawField label="当前步 currStep" value={`${s.currStep ?? '—'} · ${stepLabel ?? '—'}`} />
              <RawField label="前工位动作 currActionFront" value={`${s.currActionFront ?? '—'} · ${frontAction ?? '—'}`} />
              <RawField label="后工位动作 currActionBack" value={`${s.currActionBack ?? '—'} · ${backAction ?? '—'}`} />
              <RawField label="任务开始 / 结束" value={`${s.taskStart ? '开始' : '—'} / ${s.taskFinish ? '结束' : '—'}`} />
              <RawField label="前容器码 containerCodeFront" value={s.containerCodeFront || '—'} />
              <RawField label="后容器码 containerCodeBack" value={s.containerCodeBack || '—'} />
              <RawField label="前取货地址 startPosFront" value={s.startPosFront || '—'} />
              <RawField label="前放货地址 targetPosFront" value={s.targetPosFront || '—'} />
              <RawField label="后取货地址 startPosBack" value={s.startPosBack || '—'} />
              <RawField label="后放货地址 targetPosBack" value={s.targetPosBack || '—'} />
              <RawField label="前长/短货叉状态" value={`${forkLabel(s.forkLongStatusFront)} / ${forkLabel(s.forkShortStatusFront)}`} />
              <RawField label="后长/短货叉状态" value={`${forkLabel(s.forkLongStatusBack)} / ${forkLabel(s.forkShortStatusBack)}`} />
              <RawField label="前/后载台有货" value={`${s.platformHasGoodsFront ? '有' : '无'} / ${s.platformHasGoodsBack ? '有' : '无'}`} />
              <RawField label="长/短前位置 zLong/zShort" value={`${s.zLongPosFront ?? '—'} / ${s.zShortPosFront ?? '—'}`} />
            </div>
          </div>
        ) : (
          <div className="raw-table__note">尚未收到 S7 整块状态（stackerStates）；当前仅显示遥测位置，无原始字段。</div>
        )}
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
    const hasBatt = typeof agv.battery === 'number' && agv.battery >= 0;
    const batt = hasBatt ? Math.max(0, Math.min(100, agv.battery as number)) : 0;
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
              <b>{hasBatt ? `${Math.round(batt)}%` : '—'}</b>
            </div>
          </div>
          <div className="agv-battery__copy">
            <span className="eyebrow">POWER &amp; MOTION</span>
            <b>{agv.state === 'running' ? '执行搬运任务' : agv.state === 'charging' ? '充电中' : agv.state === 'alarm' ? '异常停机' : '待命'}</b>
            <small>{hasBatt ? `本体电量 · 预计续航 ${Math.max(0, Math.round((batt / 100) * 6.5 * 10) / 10)} h` : '本体电量未知 · 无遥测'}</small>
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

  if (device.type === 'lift') {
    if (!lift) return <div className="telemetry-empty">静态模型 · 未接入电控数据；不显示运行状态或载货台高度。</div>;
    return (
      <div className="telemetry">
        <div className="mini-grid">
          <MiniStat label="运行状态" value={lift.state === 'alarm' ? '异常' : lift.state === 'running' ? '运行中' : '待机'} tone={lift.state === 'alarm' ? 'red' : lift.state === 'running' ? 'amber' : 'default'} />
          <MiniStat label="载货台高度 · Y" value={lift.carriageY.toFixed(2)} unit="m" />
        </div>
        <div className="telemetry-meta"><span>来源 · 已接入遥测</span></div>
      </div>
    );
  }

  if (device.type === 'arm') {
    if (!arm) return <div className="telemetry-empty">机械臂模型已恢复；电控数据尚未提供，等待在配置的接入通道接入后显示运行状态与节拍。</div>;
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
    // 输送机：两种设备
    //  a) 逐台 P/R 设备（36 台，S7 整块采集，DB7000 每台 64B）→ 显示该台原始字段；
    //  b) 逻辑输送线 CP11/CP32/CP41（旧演示/逻辑设备）→ 显示该楼层/整线汇总。
    // 说明：deviceMode/deviceStatus/motorDriver 的数值字典、abnormalCode 故障码表、
    //       abnormalDesc 语义现场未提供 → 只显示原值，不翻译、不推导运行态。
    const isPerDevice = conveyorState !== undefined || /^(P3[234]\d{3}|R130[234]\d)$/.test(device.id);
    const cs = conveyorState;
    // 逻辑线（devices.yaml 里的旧设备）：CP11=1F、CP32=2F、CP41=3F。
    // S7 整块采集只接了 3F 的 CP32/CP33/CP34 三条线（36 台 P/R）：
    //  - CP41（3F 逻辑线）→ 汇总这三条线的在线/异常/整线告警；
    //  - CP11（1F）、CP32（2F）→ 本版无真实遥测，明确提示未接入，不拿 3F 数据冒充。
    // 演示模式（无 conveyorStates）→ 保持按楼层旧逻辑。
    const blockMode = (telemetry?.conveyorStates?.length ?? 0) > 0;
    const realLines = (telemetry?.conveyors ?? []).filter((c) => c.id === 'CP32' || c.id === 'CP33' || c.id === 'CP34');
    const aggLines = realLines.reduce(
      (acc, c) => ({
        total: acc.total + (c.total ?? 0),
        online: acc.online + (c.online ?? 0),
        abnormal: acc.abnormal + (c.abnormal ?? 0),
        alarm: acc.alarm || c.alarm === true,
      }),
      { total: 0, online: 0, abnormal: 0, alarm: false },
    );
    if (isPerDevice) {
      if (!cs) return <div className="telemetry-empty">等待 S7 整块采集数据（conveyorStates）…</div>;
      const alarm = cs.isAbnormal === true;
      return (
        <div className="telemetry">
          <div className="mini-grid">
            <MiniStat label="在线状态" value={cs.online ? '在线' : '离线'} tone={cs.online ? 'green' : 'red'} />
            <MiniStat label="异常状态" value={alarm ? '异常' : '正常'} tone={alarm ? 'red' : 'green'} />
            <MiniStat label="所属输送线" value={cs.line ?? '—'} />
            <MiniStat label="所属楼层" value={cs.floor ?? '3F'} />
          </div>
          <div className="raw-table">
            <div className="raw-table__head">
              <span>S7 整块采集 · DB7000（64 B）</span>
              <span className={`raw-badge ${cs.online ? 'raw-badge--ok' : 'raw-badge--bad'}`}>{cs.online ? '在线 0x7004' : `离线 commStatus=${cs.commStatus ?? '—'}`}</span>
            </div>
            <div className="raw-grid">
              <RawField label="PLC 名称 plcName" value={cs.plcName || '—'} />
              <RawField label="设备名称 deviceName" value={cs.deviceName || '—'} />
              <RawField label="设备模式 deviceMode（原值）" value={<>{cs.deviceMode ?? '—'} <small>字典待现场提供</small></>} full={`${cs.deviceMode ?? '—'}（字典待现场提供）`} />
              <RawField label="设备状态 deviceStatus（原值）" value={<>{cs.deviceStatus ?? '—'} <small>字典待现场提供</small></>} full={`${cs.deviceStatus ?? '—'}（字典待现场提供）`} />
              <RawField label="马达驱动 motorDriver（原值）" value={<>{cs.motorDriver ?? '—'} <small>字典待现场提供</small></>} full={`${cs.motorDriver ?? '—'}（字典待现场提供）`} />
              <RawField label="通讯状态 commStatus" value={`${cs.commStatus ?? '—'}${cs.commStatus === 0x7004 ? '（在线）' : '（离线）'}`} />
              <RawField label="是否有托盘 location" value={cs.location ? '有' : '无'} />
              <RawField label="容器码 containerNo" value={cs.containerNo || '—'} />
              <RawField label="是否异常 isAbnormal" value={alarm ? '是' : '否'} bad={alarm} />
              <RawField label="异常代码 abnormalCode（原值）" value={<>{cs.abnormalCode ?? '—'} <small>故障码表待提供</small></>} full={`${cs.abnormalCode ?? '—'}（故障码表待提供）`} />
              <RawField label="异常描述 abnormalDesc（int 语义码）" value={<>{cs.abnormalDesc ?? '—'} <small>语义待现场提供</small></>} full={`${cs.abnormalDesc ?? '—'}（语义待现场提供）`} />
              <RawField label="发生时间 abnormalTime" value={cs.abnormalTime || '—'} wide />
            </div>
          </div>
          <div className="raw-table__note">
            告警粒度：整条线 —— 该线任一 P/R 设备 isAbnormal → {cs.line ?? '整线'} 整线报红（3D 3F 输送段整线染色）。
            运行状态字典未提供，当前不推导“运行中”。
          </div>
          <div className="telemetry-meta">
            <span>遥测流 · 4 Hz</span>
            <span className="dot-sep" />
            <span>采样 {fmtTimeOnly(new Date(now).toISOString())}</span>
          </div>
        </div>
      );
    }
    // 逻辑输送线（CP11 1F / CP32 2F / CP41 3F）
    const floorOfLine = device.id === 'CP11' ? '1F' : device.id === 'CP41' ? '3F' : '2F';
    if (blockMode) {
      // 真实整块采集：只有 3F 的 CP32/CP33/CP34 有数据；CP41 汇总三者；CP11/CP32 明确未接入。
      if (device.id === 'CP41') {
        const alarm = aggLines.alarm;
        return (
          <div className="telemetry">
            <div className="mini-grid">
              <MiniStat label="整线告警" value={alarm ? '异常' : '正常'} tone={alarm ? 'red' : 'green'} />
              <MiniStat label="在线" value={`${aggLines.online}/${aggLines.total}`} tone={aggLines.online === aggLines.total && aggLines.total > 0 ? 'green' : 'amber'} />
              <MiniStat label="异常台数" value={String(aggLines.abnormal)} tone={aggLines.abnormal > 0 ? 'red' : 'green'} />
              <MiniStat label="所属楼层" value="3F" />
            </div>
            <div className="raw-table__note">
              3F 入库输送由 3 条线组成：CP32（13 台）/ CP33（11 台）/ CP34（12 台），共 {aggLines.total} 台，来自 S7 整块采集（DB7000）。
              告警口径：整线告警 —— 任一 P/R 设备 isAbnormal → 该线整线报红（3D 3F 输送段整线染色）。
              逐台原始字段请在设备台账里选择 P32/P33/P34/R13 设备查看。
            </div>
            <div className="telemetry-meta">
              <span>输送机运行字典未提供 → 不推导“运行中”</span>
            </div>
          </div>
        );
      }
      return (
        <div className="telemetry">
          <div className="telemetry-empty">
            {device.id}（{floorOfLine}）本版未接入 S7 整块采集（本次只采 3F 的 CP32/CP33/CP34 共 36 台）。
            演示模式下显示内置遥测。
          </div>
        </div>
      );
    }
    // 演示模式：按楼层旧遥测
    const lineState = telemetry?.conveyors?.find((c) => c.floor === floorOfLine);
    const running = lineState?.running;
    return (
      <div className="telemetry">
        <div className="mini-grid">
          <MiniStat label="运行状态" value={running === undefined ? '—' : running ? '运行中' : '停止'} tone={running === undefined ? 'default' : running ? 'green' : 'red'} />
          <MiniStat label="整线告警" value={lineState?.alarm ? '异常' : '正常'} tone={lineState?.alarm ? 'red' : 'green'} />
          <MiniStat label="所属楼层" value={floorOfLine} />
          <MiniStat label="设备数" value={lineState?.total ? `${lineState.online ?? 0}/${lineState.total}` : '—'} unit="在线" />
        </div>
        <div className="raw-table__note">演示模式：显示内置楼层遥测。真实整块采集（S7）接入后这里显示 3F 的 CP32/CP33/CP34 汇总。</div>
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
        <MiniStat label="所属楼层" value={device.type === 'wrapper' ? (device.floor ?? '—') : '1F—3F'} />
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
  const liveCrane = useAppStore((s) => s.telemetry?.cranes?.find((c) => c.id === selectedDeviceId));
  const liveArm = useAppStore((s) => s.telemetry?.arms?.find((a) => a.id === selectedDeviceId));
  const liveLift = useAppStore((s) => s.telemetry?.lifts?.find((l) => l.id === selectedDeviceId));
  const liveAgv = useAppStore((s) => s.telemetry?.agvs?.find((a) => a.id === selectedDeviceId));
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
    selectedDeviceKind === 'agv' ? 'agv' : selectedDeviceKind === 'crane' ? 'stacker' : selectedDeviceKind === 'arm' ? 'arm' : selectedDeviceKind === 'lift' ? 'lift' : undefined;
  const type = (dev?.type ?? fallback?.deviceType ?? sceneType ?? 'conveyor') as DeviceType;
  const name = dev?.name ?? fallback?.deviceName ?? selectedDeviceId;
  const zone = dev?.zone ?? fallback?.zone ?? '未分区';
  const armInLayout = SITE_LAYOUT.arms.find((a) => a.id === selectedDeviceId);
  const liftInLayout = SITE_LAYOUT.lifts.find((l) => l.id === selectedDeviceId);
  const floor = dev?.floor ?? fallback?.floor ?? armInLayout?.floor ?? (liftInLayout ? '1F–3F' : '1F');
  const isStaticLift = !dev && type === 'lift' && !!liftInLayout;
  const description = dev?.description ?? (isStaticLift
    ? 'DWG HT1/HT2 提升机 · 1F–3F 三层贯通静态模型；无设备台账、无电控点表。'
    : '该设备由现场配置接入，三维场景已同步定位。');
  const activeCritical = active.some((a) => a.severity === 'critical' && a.status === 'active');
  const acknowledged = active.length > 0 && active.every((a) => a.status === 'acknowledged');
  const isTelemetryPending = (type === 'arm' && !liveArm) || (type === 'lift' && !liveLift) || (type === 'stacker' && !liveCrane && active.length === 0) || (type === 'agv' && !liveAgv && active.length === 0);
  const statusText = isStaticLift ? '静态模型 · 未接数据' : isTelemetryPending ? '遥测待接入' : active.length === 0 ? '运行正常' : acknowledged ? '已确认 · 处理中' : activeCritical ? '紧急告警' : '告警中';
  const statusTone = isStaticLift || isTelemetryPending ? 'default' : active.length === 0 ? 'ok' : acknowledged ? 'ack' : activeCritical ? 'critical' : 'warning';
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
          <DeviceTelemetry device={{ id: selectedDeviceId, type, floor }} />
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
