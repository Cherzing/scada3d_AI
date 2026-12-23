import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowDownUp,
  Copy,
  Flame,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useAppStore } from '@/lib/store';
import { TYPE_LABEL } from '@shared/protocol';

const ACTION_META: Record<string, { icon: React.ReactNode; title: string; desc: string }> = {};

export function DemoMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const site = useAppStore((s) => s.site);
  const devices = useAppStore((s) => s.devices);
  const pushToast = useAppStore((s) => s.pushToast);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function run(key: string, payload: { action: string; scenarioId?: string; deviceId?: string; code?: string; count?: number }, okTitle: string, close = false) {
    if (busy) return;
    setBusy(key);
    try {
      const res = await api.demoScenario(payload);
      pushToast({ kind: 'info', title: okTitle, message: res?.detail || undefined });
      if (close) onClose();
    } catch (e) {
      pushToast({ kind: 'error', title: '演练指令未执行', message: e instanceof Error ? e.message : '请检查后端服务' });
    } finally {
      setBusy(null);
    }
  }

  const scenarios = site?.scenarios ?? [];
  const enabled = site?.site.demo !== false;

  return (
    <>
      <div className="demo-scrim" onClick={onClose} />
      <div className="demo-pop" role="dialog" aria-label="演练控制台">
        <div className="demo-pop__head">
          <div>
            <div className="eyebrow">
              演练控制台 <i>DEMO CONSOLE</i>
            </div>
            <h3>真实链路 · 受控注入</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭演练控制台">
            <X size={16} />
          </button>
        </div>
        <p className="demo-pop__note">
          所有按钮都走完整的「边缘事件 → 幂等状态机 → SQLite → WebSocket → 3D」链路，而不是只改前端状态。
        </p>
        {!enabled && <div className="demo-pop__warn">当前为生产模式（site.demo=false），演练接口未启用。</div>}
        <div className="demo-pop__section">
          <span className="demo-label">场景注入</span>
          <div className="demo-scenarios">
            {scenarios.map((s) => {
              const dev = devices.find((d) => d.id === s.deviceId);
              const label = dev ? TYPE_LABEL[dev.type] : '设备';
              return (
                <button
                  key={s.id}
                  className="demo-scenario"
                  disabled={!!busy || !enabled}
                  onClick={() => run(`sc:${s.id}`, { action: 'trigger', scenarioId: s.id, deviceId: s.deviceId, code: s.code }, `已注入 · ${s.label}`, true)}
                >
                  <span className="demo-scenario__icon">
                    {s.id === 'agv-estop' ? <ShieldAlert size={15} /> : s.id === 'crane-fork' ? <ArrowDownUp size={15} /> : <Flame size={15} />}
                  </span>
                  <span className="demo-scenario__text">
                    <b>{s.label}</b>
                    <small>
                      {s.deviceId} · {label} · {s.code}
                    </small>
                  </span>
                  {busy === `sc:${s.id}` ? <span className="mini-spinner" /> : <Play size={13} />}
                </button>
              );
            })}
          </div>
        </div>
        <div className="demo-pop__section">
          <span className="demo-label">链路与一致性演练</span>
          <div className="demo-actions">
            <button className="demo-action" disabled={!!busy || !enabled} onClick={() => run('burst', { action: 'burst', count: 3 }, '突发注入 3 条事件，已按序推送', true)}>
              <Zap size={15} />
              <span>
                <b>突发注入</b>
                <small>3 条事件连发</small>
              </span>
            </button>
            <button className="demo-action" disabled={!!busy || !enabled} onClick={() => run('duplicate', { action: 'duplicate' }, '已重放重复事件，服务端按 eventId 去重')}>
              <Copy size={15} />
              <span>
                <b>重复投递</b>
                <small>验证幂等去重</small>
              </span>
            </button>
            <button className="demo-action" disabled={!!busy || !enabled} onClick={() => run('out-of-order', { action: 'out-of-order' }, '已乱序重放事件，状态机按时间戳纠正')}>
              <ArrowDownUp size={15} />
              <span>
                <b>乱序事件</b>
                <small>验证乱序处理</small>
              </span>
            </button>
            <button className="demo-action" disabled={!!busy || !enabled} onClick={() => run('pause', { action: 'pause-link' }, '链路消费已暂停，事件将在缓冲中积压')}>
              <Pause size={15} />
              <span>
                <b>暂停消费</b>
                <small>模拟链路抖动</small>
              </span>
            </button>
            <button className="demo-action" disabled={!!busy || !enabled} onClick={() => run('resume', { action: 'resume-link' }, '链路已恢复，积压事件按 seq 补发', true)}>
              <Play size={15} />
              <span>
                <b>恢复消费</b>
                <small>续传积压事件</small>
              </span>
            </button>
            <button className="demo-action demo-action--danger" disabled={!!busy || !enabled} onClick={() => run('reset', { action: 'reset' }, '所有活跃告警已复位')}>
              <RotateCcw size={15} />
              <span>
                <b>全部复位</b>
                <small>清空演练告警</small>
              </span>
            </button>
          </div>
        </div>
        <div className="demo-pop__foot">
          <Sparkles size={13} />
          <span>
            演练后可在 <b>数据链路</b> 面板查看去重、乱序与续传计数
          </span>
        </div>
      </div>
    </>
  );
}

void Activity;
void ACTION_META;
