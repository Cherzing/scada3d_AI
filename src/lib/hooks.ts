import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useAppStore } from './store';
import type { AlarmRecord } from '@shared/protocol';

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => (typeof window !== 'undefined' ? window.matchMedia(query).matches : false));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const fn = () => setMatches(mq.matches);
    fn();
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [query]);
  return matches;
}

export function useAlarmAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const pushToast = useAppStore((s) => s.pushToast);
  const run = useCallback(
    async (kind: 'ack' | 'clear', rec: AlarmRecord) => {
      const key = `${kind}:${rec.id}`;
      if (busy) return;
      setBusy(key);
      try {
        const mode = useAppStore.getState().metrics?.link.mode;
        if (kind === 'ack') await api.ackAlarm(rec.id);
        else await api.clearAlarm(rec.id);
        const localOnly = kind === 'clear' && mode !== 'simulator';
        pushToast({
          kind: kind === 'ack' ? 'info' : 'clear',
          title: kind === 'ack' ? '告警已确认' : localOnly ? '已本地关闭（现场未复位）' : '告警已复位',
          message: localOnly ? `${rec.deviceName} · ${rec.label} · 请在 PLC / 现场完成复位` : `${rec.deviceName} · ${rec.label}`,
        });
      } catch (e) {
        pushToast({ kind: 'error', title: '操作失败', message: e instanceof Error ? e.message : '请稍后重试' });
      } finally {
        setBusy(null);
      }
    },
    [busy, pushToast],
  );
  return { busy, ack: (r: AlarmRecord) => run('ack', r), clear: (r: AlarmRecord) => run('clear', r) };
}

export function useInterval(callback: () => void, delay: number | null) {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  }, [callback]);
  useEffect(() => {
    if (delay == null) return;
    const id = window.setInterval(() => saved.current(), delay);
    return () => window.clearInterval(id);
  }, [delay]);
}

export function useCopy() {
  const pushToast = useAppStore((s) => s.pushToast);
  return useCallback(
    async (text: string, label = '已复制') => {
      try {
        await navigator.clipboard.writeText(text);
        pushToast({ kind: 'info', title: label, message: text });
      } catch {
        pushToast({ kind: 'error', title: '复制失败', message: '当前浏览器未授权剪贴板' });
      }
    },
    [pushToast],
  );
}
