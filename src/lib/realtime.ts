import type { ClientMessage, ServerMessage } from '@shared/protocol';
import { wsUrl } from './api';
import { useAppStore } from './store';

/**
 * 浏览器端实时连接：
 *  - 首连：hello + snapshot；
 *  - 断线重连：携带 lastSeq，服务端从环形缓冲重放遗漏事件；无法续传时回退 snapshot；
 *  - 应用层心跳 + 静默超时检测；不轮询告警接口。
 */
export class RealtimeClient {
  private ws: WebSocket | null = null;
  private lastSeq = 0;
  private attempts = 0;
  private closedByUser = false;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private lastMessageAt = 0;
  private helloAck = false;

  constructor(
    private readonly opts: {
      onBootstrapRefresh?: () => Promise<void>;
      onHello?: (mode: string) => void;
    } = {},
  ) {}

  start() {
    this.closedByUser = false;
    this.connect();
  }

  stop() {
    this.closedByUser = true;
    this.clearTimers();
    this.ws?.close();
    this.ws = null;
  }

  getLastSeq() {
    return this.lastSeq;
  }

  /** 仅供 E2E / 现场排障：强制断开当前 WS，走正常续传重连路径 */
  debugDrop() {
    try {
      this.ws?.close();
    } catch {
      /* noop */
    }
  }

  private clearTimers() {
    if (this.reconnectTimer != null) window.clearTimeout(this.reconnectTimer);
    if (this.heartbeatTimer != null) window.clearInterval(this.heartbeatTimer);
    if (this.watchdogTimer != null) window.clearInterval(this.watchdogTimer);
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.watchdogTimer = null;
  }

  private connect() {
    if (this.closedByUser) return;
    const store = useAppStore.getState();
    store.setWsStatus(this.attempts === 0 ? 'connecting' : 'reconnecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(this.lastSeq));
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.helloAck = false;
    this.lastMessageAt = Date.now();

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      const hello: ClientMessage = { type: 'hello', lastSeq: this.lastSeq, client: 'hengan-twin-web' };
      ws.send(JSON.stringify(hello));
      this.startTimers();
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      this.handleMessage(msg);
    };

    ws.onerror = () => {
      // onclose 会负责重连
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (this.closedByUser) return;
      useAppStore.getState().setWsStatus('reconnecting');
      this.scheduleReconnect();
    };
  }

  private startTimers() {
    if (this.heartbeatTimer != null) window.clearInterval(this.heartbeatTimer);
    if (this.watchdogTimer != null) window.clearInterval(this.watchdogTimer);
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        const ping: ClientMessage = { type: 'ping', ts: Date.now() };
        this.ws.send(JSON.stringify(ping));
      }
    }, 10_000);
    this.watchdogTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastMessageAt > 28_000) {
        // 链路静默：主动断开并走续传重连
        try {
          this.ws.close();
        } catch {
          /* noop */
        }
      }
    }, 5_000);
  }

  private scheduleReconnect() {
    if (this.closedByUser) return;
    this.attempts += 1;
    const delay = Math.min(8000, 600 + this.attempts * 650);
    if (this.reconnectTimer != null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private handleMessage(msg: ServerMessage) {
    const store = useAppStore.getState();
    // 重连成功（hello）或续传重放期间也必须立即从 reconnecting 恢复为 live；
    // 否则页面状态会永久停在“重连中”。（首连由 applyBootstrap 置 live，此处兜底重连）
    if (store.wsStatus !== 'live' && msg.type !== 'resync.required' && msg.type !== 'demo.event' && msg.type !== 'config.reloaded') {
      store.setWsStatus('live');
    }
    if (msg.type === 'hello') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      this.helloAck = true;
      this.attempts = 0;
      this.opts.onHello?.(msg.mode);
      return;
    }
    if (msg.type === 'snapshot') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      this.attempts = 0;
      store.applySnapshot(msg);
      return;
    }
    if (msg.type === 'resync.required') {
      this.lastSeq = 0;
      this.send({ type: 'resync' });
      return;
    }
    if (msg.type === 'alarm') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      store.applyAlarm(msg);
      return;
    }
    if (msg.type === 'metrics') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      store.applyMetrics(msg);
      return;
    }
    if (msg.type === 'telemetry') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      store.applyTelemetry(msg);
      return;
    }
    if (msg.type === 'inventory') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      store.applyInventory(msg);
      return;
    }
    if (msg.type === 'config.reloaded') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      store.pushToast({ kind: 'info', title: '配置已热重载', message: `设备 ${msg.devices} 台 · 版本 ${msg.configVersion}` });
      void this.opts.onBootstrapRefresh?.();
      return;
    }
    if (msg.type === 'demo.event') {
      this.lastSeq = Math.max(this.lastSeq, msg.seq ?? 0);
      if (msg.kind === 'link.paused') {
        store.pushToast({ kind: 'info', title: '链路消费已暂停', message: '事件仍在边缘/缓冲队列中积压，恢复后按 seq 补发' });
      } else if (msg.kind === 'link.resumed') {
        store.pushToast({ kind: 'info', title: '链路消费已恢复', message: '积压事件已按序补发' });
      }
      return;
    }
    if (msg.type === 'pong') {
      return;
    }
  }

  private send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  resync() {
    this.send({ type: 'resync' });
  }
}
