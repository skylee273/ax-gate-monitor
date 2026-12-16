import { useCallback, useEffect, useRef, useState } from 'react';
import { ADMIN_TOKEN_REQUIRED, toIsoKst, type DailySummary, type Insight, type OnePackAnalysis, type OnePackRangeRow, type Settings, type SettingsResponse, type SimConfig, type SimConfigState, type Snapshot } from '@ax/shared';
import { adminHeaders, readAdminToken } from './adminToken';
import { clockAnchorOf, clockNow, type ClockAnchor } from './clock';

/** 목업 빌드(`vite build --mode mockup`, scripts/mockup.mjs): 주소와 상관없이 데모 모드로 돌고 서버를 부르지 않는다 */
export const isMockup = () => import.meta.env.MODE === 'mockup';

export const isFixture = () => isMockup() || new URLSearchParams(location.search).has('fixture');

export type Conn = 'connecting' | 'open' | 'error' | 'fixture';

/** HTTP 오류. status로 401(관리 비밀번호 필요 · 틀림)을 구분한다. errors: 400 응답의 필드별 오류 문장 목록(있을 때만) */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly errors: string[] = []) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 응답 본문(JSON) 읽기 — 실패면 ApiError. 나눠 불러오는 화면(흐름 분석 flow/flowApi.ts)도 같은 규칙을 쓴다 */
export async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    let errors: string[] = [];
    try {
      const b = await res.json();
      if (Array.isArray(b?.errors)) errors = b.errors.filter((x: unknown): x is string => typeof x === 'string');
      if (b?.message) msg = b.message;
      else if (b?.error === ADMIN_TOKEN_REQUIRED) msg = '관리 비밀번호가 필요합니다. 설정 창에서 저장하면서 입력한 뒤 다시 시도하세요.';
      else if (b?.error) msg = b.error;
    } catch {
      /* noop */
    }
    throw new ApiError(msg, res.status, errors);
  }
  return res.json() as Promise<T>;
}

export const api = {
  /** 데모 모드에서는 표본 스냅샷 */
  snapshot: async (): Promise<Snapshot> => {
    if (isFixture()) return (await import('./dev/fixture')).makeFixture();
    return fetch('/api/snapshot').then((r) => json<Snapshot>(r));
  },
  /** 설정 + 설정 파일 경고(settingsWarnings, 결정 #53). 데모 모드에서는 이 탭의 메모리에 둔 설정 */
  getSettings: async (): Promise<SettingsResponse> => {
    if (isFixture()) return (await import('./dev/fixtureServer')).fixtureGetSettings();
    return fetch('/api/settings').then((r) => json<SettingsResponse>(r));
  },
  /** token: 관리 비밀번호 (서버가 설정 변경을 보호할 때만 필요). 틀리거나 없으면 ApiError(status 401). 데모 모드는 메모리에만 저장 */
  putSettings: async (s: Settings, token: string | null = null): Promise<SettingsResponse> => {
    if (isFixture()) return (await import('./dev/fixtureServer')).fixturePutSettings(s);
    return fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json', ...adminHeaders(token) }, body: JSON.stringify(s) }).then((r) =>
      json<SettingsResponse>(r),
    );
  },
  /** 이 탭에서 설정을 저장하며 입력한 관리 비밀번호가 있으면 함께 보낸다. 데모 모드에서는 표본 인사이트(생성 시각만 지금) */
  refreshInsight: async (): Promise<Insight> => {
    if (isFixture()) {
      const { makeFixture, FIXTURE_AS_OF_MS } = await import('./dev/fixture');
      const i = makeFixture().insight!;
      return { ...i, generatedAt: toIsoKst(FIXTURE_AS_OF_MS) };
    }
    return fetch('/api/insight/refresh', { method: 'POST', headers: adminHeaders(readAdminToken()) }).then((r) => json<Insight>(r));
  },
  /**
   * 일일 요약. date(YYYYMMDD)가 없으면 서버의 오늘. 그날 기록이 없으면 ApiError(status 404), 날짜가 잘못됐으면 400.
   * 데모 모드(?fixture)에서는 서버를 부르지 않고 표본 요약을 돌려준다
   */
  summary: async (date?: string): Promise<DailySummary> => {
    if (isFixture()) {
      const s = (await import('./dev/fixture')).fixtureSummary(date);
      if (!s) throw new ApiError(`${date} 기록이 없습니다`, 404);
      return s;
    }
    return fetch(`/api/summary${date ? `?date=${encodeURIComponent(date)}` : ''}`).then((r) => json<DailySummary>(r));
  },
  /** 이력이 있는 날짜(YYYYMMDD) 목록, 오래된 것부터. 빈 파일만 있는 날짜도 들어 있을 수 있다 (그날 요약은 404) */
  summaryDays: async (): Promise<string[]> => {
    if (isFixture()) return (await import('./dev/fixture')).fixtureSummaryDays();
    return fetch('/api/summary/days').then((r) => json<string[]>(r));
  },
  /**
   * 원패킹 분석 (하루, 출국일 기준). date(YYYYMMDD)가 없으면 서버의 오늘. 자료가 없으면 ApiError(status 404).
   * 집계만 온다 (고객번호 없음). 데모 모드(?fixture)에서는 표본 집계(12월 1일~14일)를 돌려준다
   */
  onePack: async (date?: string): Promise<OnePackAnalysis> => {
    if (isFixture()) {
      const { fixtureOnePack, fixtureOnePackDays } = await import('./dev/onePackFixture');
      const a = fixtureOnePack(date ?? fixtureOnePackDays().at(-1)!);
      if (!a) throw new ApiError(`${date} 원패킹 분석 기록이 없습니다`, 404);
      return a;
    }
    return fetch(`/api/onepack${date ? `?date=${encodeURIComponent(date)}` : ''}`).then((r) => json<OnePackAnalysis>(r));
  },
  /** 원패킹 분석 기록이 있는 날짜(YYYYMMDD) 목록, 오래된 것부터. 기록 기준이라 오늘 첫 기록 전에는 오늘이 없다 */
  onePackDays: async (): Promise<string[]> => {
    if (isFixture()) return (await import('./dev/onePackFixture')).fixtureOnePackDays();
    return fetch('/api/onepack/days').then((r) => json<string[]>(r));
  },
  /**
   * 더미 데이터(시뮬레이터) 설정 상태. 실제 Gateway 연결이면 ApiError(status 404), Mock Gateway에 닿지 않으면 502.
   * 데모 모드(?fixture)에서는 이 탭의 메모리에 둔 표본 시뮬레이터 상태
   */
  simConfig: async (): Promise<SimConfigState> => {
    if (isFixture()) return (await import('./dev/fixtureServer')).fixtureSimState();
    return fetch('/api/sim/config').then((r) => json<SimConfigState>(r));
  },
  /**
   * 더미 데이터 설정 적용 (본문은 SimConfig 전체). 시뮬레이터가 하루를 다시 만들고 서버가 받은 자료를 비운다.
   * 401 관리 비밀번호 필요 · 틀림, 400 검사 실패(ApiError.errors), 404 실제 Gateway, 502 Mock Gateway에 닿지 않음
   */
  putSimConfig: async (c: SimConfig, token: string | null = null): Promise<SimConfigState> => {
    if (isFixture()) {
      const r = (await import('./dev/fixtureServer')).fixturePutSimConfig(c);
      if (!r.ok) throw new ApiError('더미 데이터 설정 검사 실패', 400, r.errors);
      return r.state;
    }
    return fetch('/api/sim/config', { method: 'PUT', headers: { 'content-type': 'application/json', ...adminHeaders(token) }, body: JSON.stringify(c) }).then((r) =>
      json<SimConfigState>(r),
    );
  },
  /** 날짜별 추이 행 (양끝 포함 최대 31일). 자료가 없는 날짜는 행이 없다 */
  onePackRange: async (from: string, to: string): Promise<OnePackRangeRow[]> => {
    if (isFixture()) return (await import('./dev/onePackFixture')).fixtureOnePackRange(from, to);
    return fetch(`/api/onepack/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then((r) => json<OnePackRangeRow[]>(r));
  },
};

/**
 * 스냅샷 구독: 최초 GET /api/snapshot → SSE /api/stream (event: snapshot).
 * EventSource는 끊기면 스스로 재연결한다 (다시 열리면 conn이 'open'으로 돌아온다). 개발 모드에서 백엔드가 없으면 데모 데이터로 대체.
 */
export function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [demo, setDemo] = useState(false);
  /** 화면 시계 기준: 마지막 스냅샷 시각 · 받은 실제 시각 · 배속(mock 빨리 감기) */
  const clockRef = useRef<ClockAnchor | null>(null);

  const accept = useCallback((s: Snapshot) => {
    clockRef.current = clockAnchorOf(s, Date.now());
    setSnap(s);
  }, []);

  useEffect(() => {
    let closed = false;
    let tickTimer: ReturnType<typeof setInterval> | undefined;
    /** advance: 데모 스냅샷을 일정 간격으로 진행시킨다 (목업 · ?fixture에서만, 백엔드가 없어 대체한 경우는 아님) */
    const useFixture = async (advance = false) => {
      const { makeFixture } = await import('./dev/fixture');
      if (closed) return;
      setDemo(true);
      setConn('fixture');
      const kind = new URLSearchParams(location.search).get('fixture');
      const base = makeFixture({ stale: kind === 'stale', agents: kind === 'agents', warn: kind === 'warn' });
      accept(base);
      // 수집이 멈춘 화면(?fixture=stale)은 진행시키지 않는다
      if (!advance || kind === 'stale') return;
      const { advanceFixture, FIXTURE_TICK_MS } = await import('./dev/fixtureTick');
      if (closed) return;
      let tick = 0;
      tickTimer = setInterval(() => {
        tick += 1;
        // 이 창에서 바꾼 설정 · 설정 경고는 그대로 이어 간다
        setSnap((prev) => {
          const next = { ...advanceFixture(base, tick, prev?.settings ?? base.settings), settingsWarnings: prev?.settingsWarnings ?? base.settingsWarnings };
          clockRef.current = clockAnchorOf(next, Date.now());
          return next;
        });
      }, isMockup() ? 3000 : FIXTURE_TICK_MS); // 발표용 목업은 3초마다 (변화가 빨리 보이게)
    };

    if (isFixture()) {
      void useFixture(true);
      return () => {
        closed = true;
        clearInterval(tickTimer);
      };
    }

    api
      .snapshot()
      .then((s) => !closed && accept(s))
      .catch((e: unknown) => {
        // 503(초기 수집 중 — 더미 데이터 적용 직후 등)은 서버가 살아 있으므로 데모로 바꾸지 않고 SSE를 기다린다
        if (e instanceof ApiError && e.status === 503) return;
        if (import.meta.env.DEV && !closed) void useFixture();
      });

    const es = new EventSource('/api/stream');
    /** 한 번이라도 연결됐었는가 */
    let wasOpen = false;
    es.addEventListener('open', () => {
      wasOpen = true;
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
    // 연결됐다가 끊긴 경우는 EventSource가 다시 연결을 시도하는 중이어도 끊긴 것으로 알린다: 그동안 화면의 수치는 갱신되지 않는다
    es.addEventListener('error', () => setConn(wasOpen || es.readyState === EventSource.CLOSED ? 'error' : 'connecting'));
    return () => {
      closed = true;
      es.close();
    };
  }, [accept]);

  return { snap, setSnap, conn, demo, clockRef };
}

/**
 * 1초마다 갱신되는 서버 기준 현재 시각(ms). 스냅샷 시각 사이를 늘린다 — mock 빨리 감기면 배속을 곱하고 기간이 끝났으면 멈춘다 (clock.ts).
 * 스냅샷을 받기 전에는 브라우저 시계.
 */
export function useServerClock(clockRef: React.RefObject<ClockAnchor | null>, asOf: string | null) {
  const [now, setNow] = useState(() => clockNow(clockRef.current, Date.now()));
  // 스냅샷을 받으면 다음 1초를 기다리지 않고 맞춘다 (첫 스냅샷 전에는 브라우저 시계라 시뮬레이터 날짜와 다르게 보인다)
  useEffect(() => {
    setNow(clockNow(clockRef.current, Date.now()));
  }, [clockRef, asOf]);
  useEffect(() => {
    const id = setInterval(() => setNow(clockNow(clockRef.current, Date.now())), 1000);
    return () => clearInterval(id);
  }, [clockRef]);
  return now;
}
