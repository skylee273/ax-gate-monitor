import { useCallback, useEffect, useRef, useState } from 'react';
import type { Insight, Settings, Snapshot } from '@ax/shared';

export const isFixture = () => new URLSearchParams(location.search).has('fixture');

export type Conn = 'connecting' | 'open' | 'error' | 'fixture';

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const b = await res.json();
      if (b?.message) msg = b.message;
      else if (b?.error) msg = b.error;
    } catch {
      /* noop */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  snapshot: () => fetch('/api/snapshot').then((r) => json<Snapshot>(r)),
  getSettings: () => fetch('/api/settings').then((r) => json<Settings>(r)),
  putSettings: (s: Settings) =>
    fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) }).then((r) =>
      json<Settings>(r),
    ),
  refreshInsight: () => fetch('/api/insight/refresh', { method: 'POST' }).then((r) => json<Insight>(r)),
};

/**
 * 스냅샷 구독: 최초 GET /api/snapshot → SSE /api/stream (event: snapshot).
 * EventSource는 끊기면 스스로 재연결한다. 개발 모드에서 백엔드가 없으면 데모 데이터로 대체.
 */
export function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [demo, setDemo] = useState(false);
  /** 서버(시뮬레이터) 시각 - 브라우저 시각 */
  const offsetRef = useRef(0);

  const accept = useCallback((s: Snapshot) => {
    offsetRef.current = Date.parse(s.asOf) - Date.now();
    setSnap(s);
  }, []);

  useEffect(() => {
    let closed = false;
    const useFixture = async () => {
      const { makeFixture } = await import('./dev/fixture');
      if (closed) return;
      setDemo(true);
      setConn('fixture');
      accept(makeFixture());
    };

    if (isFixture()) {
      void useFixture();
      return () => {
        closed = true;
      };
    }

    api
      .snapshot()
      .then((s) => !closed && accept(s))
      .catch(() => {
        if (import.meta.env.DEV && !closed) void useFixture();
      });

    const es = new EventSource('/api/stream');
    es.addEventListener('open', () => {
      setConn('open');
      setDemo(false);
    });
    es.addEventListener('snapshot', (e) => {
      try {
        setDemo(false);
        accept(JSON.parse((e as MessageEvent<string>).data) as Snapshot);
      } catch {
        /* 잘못된 페이로드 무시 */
      }
    });
    es.addEventListener('error', () => setConn(es.readyState === EventSource.CLOSED ? 'error' : 'connecting'));
    return () => {
      closed = true;
      es.close();
    };
  }, [accept]);

  return { snap, setSnap, conn, demo, offsetRef };
}

/** 1초마다 갱신되는 서버 기준 현재 시각(ms) */
export function useServerClock(offsetRef: React.RefObject<number>) {
  const [now, setNow] = useState(() => Date.now() + (offsetRef.current ?? 0));
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + (offsetRef.current ?? 0)), 1000);
    return () => clearInterval(id);
  }, [offsetRef]);
  return now;
}
