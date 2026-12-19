'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { type ApiBody, api } from './api';
import { currentToken, readSession } from './auth';
import { loadConfig } from './config';

export type LiveMessage = { type: string; [k: string]: any };
type Listener = (m: LiveMessage) => void;

interface LiveCtx {
  connected: boolean;
  subscribe: (l: Listener) => () => void;
  /** Bumps whenever the server says something changed (or every poll tick when offline). */
  tick: number;
}

const Ctx = createContext<LiveCtx | null>(null);

/**
 * One WebSocket per signed-in tab (API Gateway WebSocket in AWS, `ws` locally). While the socket
 * is down the app polls every 2 s instead, so nothing depends on the push arriving.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const listeners = useRef(new Set<Listener>());
  const [connected, setConnected] = useState(false);
  const [tick, setTick] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);

  useEffect(() => {
    const bump = () => setSessionKey((k) => k + 1);
    window.addEventListener('kk-session', bump);
    return () => window.removeEventListener('kk-session', bump);
  }, []);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let ping: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastBump = 0;

    const bump = () => {
      const now = Date.now();
      if (now - lastBump < 300) return;
      lastBump = now;
      setTick((t) => t + 1);
    };

    async function open() {
      if (closed || !readSession()) return;
      const [cfg, token] = await Promise.all([loadConfig(), currentToken()]);
      if (!token || closed) return;
      ws = new WebSocket(`${cfg.wsUrl}?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        bump();
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'ping' })), 5 * 60_000);
      };
      ws.onmessage = (e) => {
        let m: LiveMessage;
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (m.type === 'changed' || m.type === 'invariant' || m.type === 'reroute-offer' || m.type === 'lease-expired') bump();
        for (const l of listeners.current) l(m);
      };
      ws.onclose = () => {
        setConnected(false);
        clearInterval(ping);
        if (closed) return;
        retry++;
        timer = setTimeout(open, Math.min(15_000, 1000 * 2 ** Math.min(retry, 4)));
      };
    }
    void open();
    return () => {
      closed = true;
      clearInterval(ping);
      clearTimeout(timer);
      ws?.close();
      setConnected(false);
    };
  }, [sessionKey]);

  // Polling fallback while the socket is down; a slow safety refresh while it is up.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), connected ? 20_000 : 2_000);
    return () => clearInterval(id);
  }, [connected]);

  const subscribe = useCallback((l: Listener) => {
    listeners.current.add(l);
    return () => void listeners.current.delete(l);
  }, []);

  return <Ctx.Provider value={{ connected, subscribe, tick }}>{children}</Ctx.Provider>;
}

export function useLive(): LiveCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLive outside LiveProvider');
  return v;
}

export function useLiveMessage(handler: Listener) {
  const { subscribe } = useLive();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe((m) => ref.current(m)), [subscribe]);
}

/** GET a path and keep it fresh: refetches on every live tick. */
export function useApiData<T extends ApiBody>(path: string | null) {
  const { tick } = useLive();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiBody | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true);
    void api<T>('GET', path).then((r) => {
      if (cancelled) return;
      setLoading(false);
      if (r.body.ok) {
        setData(r.body);
        setError(null);
      } else setError(r.body);
    });
    return () => {
      cancelled = true;
    };
  }, [path, tick, nonce]);

  return { data, error, loading, reload };
}
