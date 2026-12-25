import { useCallback, useEffect, useRef, useState } from 'react';
import { TopBar } from '@/components/TopBar';
import { LeftRail } from '@/components/LeftRail';
import { AlarmPanel } from '@/components/AlarmPanel';
import { DevicePanel } from '@/components/DevicePanel';
import { LocationPanel } from '@/components/LocationPanel';
import { BottomDock } from '@/components/BottomDock';
import { RailToggle } from '@/components/RailToggle';
import { HoverTip, LoadingScreen, Toasts, BottomStats, CornerHint } from '@/components/Overlays';
import { AlarmCenter, DeviceRegistry, LinkPanel } from '@/components/OverlayPanels';
import { api } from '@/lib/api';
import { RealtimeClient } from '@/lib/realtime';
import { useAppStore } from '@/lib/store';
import { createWarehouseScene } from '@/three/WarehouseScene';

export default function App() {
  const status = useAppStore((s) => s.status);
  const site = useAppStore((s) => s.site);
  const error = useAppStore((s) => s.error);
  const sceneReady = useAppStore((s) => s.sceneReady);
  const selectedDeviceId = useAppStore((s) => s.selectedDeviceId);
  const selectedSlot = useAppStore((s) => s.selectedSlot);
  const overlay = useAppStore((s) => s.overlay);
  const leftRailCollapsed = useAppStore((s) => s.leftRailCollapsed);
  const rightRailCollapsed = useAppStore((s) => s.rightRailCollapsed);
  const toggleRail = useAppStore((s) => s.toggleRail);
  const alarms = useAppStore((s) => s.alarms);
  const [retryTick, setRetryTick] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneDisposeRef = useRef<(() => void) | null>(null);
  const realtimeRef = useRef<RealtimeClient | null>(null);
  const activeAlarmCount = alarms.filter((a) => a.status === 'active' || a.status === 'acknowledged').length;

  /* ---------------------------- 1. 拉取配置与初始快照 ---------------------------- */
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    async function run() {
      while (!cancelled) {
        try {
          const boot = await api.bootstrap();
          if (cancelled) return;
          useAppStore.getState().applyBootstrap(boot);
          return;
        } catch (e) {
          if (cancelled) return;
          useAppStore.getState().setError(e instanceof Error ? e.message : '无法连接后端服务');
          await new Promise<void>((resolve) => {
            timer = window.setTimeout(resolve, 1800);
          });
        }
      }
    }
    void run();
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [retryTick]);

  /* ---------------------------- 2. 初始化三维场景 ---------------------------- */
  useEffect(() => {
    if (status !== 'ready' || !site || !stageRef.current) return;
    let cancelled = false;
    const el = stageRef.current;
    void createWarehouseScene({
      container: el,
      onHover: (deviceId, x, y) => {
        useAppStore.getState().setHover(deviceId ? { deviceId, x, y } : null);
      },
      onStats: (stats) => {
        useAppStore.getState().setSceneStats({
          fps: stats.fps,
          calls: stats.calls,
          triangles: stats.triangles,
          loadedModels: stats.loadedModels,
          totalModels: stats.totalModels,
        });
      },
    })
      .then((handle) => {
        if (cancelled) {
          handle.dispose();
          return;
        }
        sceneDisposeRef.current = handle.dispose;
        useAppStore.getState().setSceneReady();
      })
      .catch((e) => {
        console.error('[scene] init failed', e);
        useAppStore.getState().pushToast({ kind: 'error', title: '三维场景初始化失败', message: e instanceof Error ? e.message : '请检查 WebGL 支持' });
        useAppStore.getState().setSceneReady();
      });
    return () => {
      cancelled = true;
      sceneDisposeRef.current?.();
      sceneDisposeRef.current = null;
    };
  }, [status, site]);

  /* ---------------------------- 3. 建立实时连接 ---------------------------- */
  useEffect(() => {
    // 等三维场景初始化完成后再建立 WS：首屏编译/装载期间主线程繁忙，
    // 过早连接会让心跳看门狗误判为静默并触发一次不必要的重连。
    if (status !== 'ready' || !sceneReady) return;
    const client = new RealtimeClient({
      onBootstrapRefresh: async () => {
        try {
          const boot = await api.bootstrap();
          useAppStore.getState().applyBootstrap(boot);
        } catch {
          /* 重连或下一次消息会恢复 */
        }
      },
    });
    realtimeRef.current = client;
    (window as unknown as { __twinRealtime?: RealtimeClient }).__twinRealtime = client;
    client.start();
    return () => {
      client.stop();
      if ((window as unknown as { __twinRealtime?: RealtimeClient }).__twinRealtime === client) {
        delete (window as unknown as { __twinRealtime?: RealtimeClient }).__twinRealtime;
      }
      if (realtimeRef.current === client) realtimeRef.current = null;
    };
  }, [status === 'ready' && sceneReady ? 1 : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRetry = useCallback(() => {
    useAppStore.setState({ status: 'loading', error: null });
    setRetryTick((v) => v + 1);
  }, []);

  return (
    <div
      className="app-shell"
      data-rail-left={leftRailCollapsed ? 'collapsed' : 'expanded'}
      data-rail-right={rightRailCollapsed ? 'collapsed' : 'expanded'}
    >
      {/* 框架式布局：顶栏/左栏/画布/右栏/底栏 全部在网格流内，
          画布是内嵌视口，不再有 scrim / vignette / 悬浮 dock 叠在 3D 上。 */}
      <div className="app-frame">
        <TopBar />
        {!leftRailCollapsed && <LeftRail />}
        {/* 画布外壳：three.js 会往 .scene-stage 里 appendChild(canvas, markers)，
            把手必须是它的 React 兄弟节点，不能写成 .scene-stage 的子节点。 */}
        <div className="stage-shell">
          <div className="scene-stage" ref={stageRef} />
          <RailToggle side="left" collapsed={leftRailCollapsed} onToggle={toggleRail} />
          <RailToggle side="right" collapsed={rightRailCollapsed} onToggle={toggleRail} badge={rightRailCollapsed ? activeAlarmCount : 0} />
        </div>
        {!rightRailCollapsed && (selectedDeviceId ? <DevicePanel /> : selectedSlot ? <LocationPanel /> : <AlarmPanel />)}
        <BottomDock left={<CornerHint />} right={<BottomStats />} />
      </div>

      <HoverTip />
      <Toasts />

      {overlay === 'alarms' && <AlarmCenter />}
      {overlay === 'devices' && <DeviceRegistry />}
      {overlay === 'link' && <LinkPanel />}

      <LoadingScreen ready={status === 'ready' && !!site} sceneReady={sceneReady} error={error} onRetry={onRetry} />
      {status === 'error' && !site && (
        <div className="boot-error-backdrop">
          <div className="boot-error-card">
            <span className="eyebrow">CONNECTION LOST</span>
            <h2>无法接入孪生服务</h2>
            <p>{error || '后端服务尚未启动'}</p>
            <code>请在 scada3d 目录运行 npm run dev，或访问 http://127.0.0.1:8787</code>
            <button className="btn btn--primary" onClick={onRetry}>重新连接</button>
          </div>
        </div>
      )}
    </div>
  );
}
