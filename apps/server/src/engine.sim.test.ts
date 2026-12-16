/**
 * 시뮬레이터(mock) 모드의 엔진: 첫 수집 시작 시각, 스냅샷 collector.sim, 설정 적용 뒤 초기화(resetForSim).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, DEFAULT_SIM_CONFIG, SIM_RANGE_DISCARDED, formatDbTime, kstDayStart, parseDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type Insight, type Page, type SaleBillHeader, type SimConfig, type VocRow,
} from '@ax/shared';
import { Engine } from './engine.js';
import { GatewayHttpError, type GatewayClient, type SimInfo } from './gateway.js';
import type { HistoryRecord, HistoryStore } from './history.js';
import type { InsightService } from './insight.js';
import type { SettingsStore } from './settings.js';

const MIN = 60_000;
/** 실제 오늘과 겹치지 않는 시뮬레이터 날짜 */
const DAY_A = '20250301';
const DAY_B = '20250415';

interface SimState {
  day: string; generation: number; appliedAt: string; config: SimConfig; bills: number;
  /** 시뮬레이터 시각 (없으면 그날 15:20) */
  simNow?: number;
  speed?: number; dayIndex?: number; days?: number; ended?: boolean;
  /** 다음 커서 조회에 줄 행 (준 뒤 비운다) */
  next?: B00101HRow[];
  /** 헤더에 고객번호를 넣는다 (원패킹 분석용) */
  custNo?: boolean;
  /** 운항 정보: 날짜마다 17:00 출발 1편을 준다 */
  flights?: boolean;
  /** 다음 빌 조회에서 이 오류를 한 번 던진다 */
  failNext?: Error;
  /** 실황 빌 조회마다 부른다 (수집이 오래 걸리는 것 흉내) */
  onPoll?: () => void;
}

const row = (bill: string, t: number): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: '00', GOOS_LOC_CLS_CD: '02', BOND_RCEP_DT: null,
});
/** 시뮬레이터 시각: 그날 15:20 */
const simNowOf = (day: string) => parseDbTime(day) + (15 * 60 + 20) * MIN;

/**
 * HTTP 없이 Mock Gateway처럼 응답하는 가짜. 상태(st)를 바꾸면 "설정이 적용된" 것처럼 새 하루를 준다.
 * from으로 오면 그 세대의 빌을 모두 주고(빌번호 G{세대}-B{i}), cursor로 오면 빈 페이지. 받은 시작점을 남긴다.
 */
function simGateway(st: SimState, profile: 'live' | 'normal' = 'live') {
  const starts: { kind: 'bill' | 'voc'; start: { from?: string; cursor?: string } }[] = [];
  const flightCalls: string[] = [];
  let infoCalls = 0;
  let block: Promise<B00101HRow[]> | null = null;
  const nowOf = () => st.simNow ?? simNowOf(st.day);
  const page = <T,>(items: T[]): Page<T> => ({ items, nextCursor: `c${st.generation}`, hasMore: false, asOf: toIsoKst(nowOf()) });
  const g = {
    starts, flightCalls,
    get infoCalls() { return infoCalls; },
    /** 다음 커서 조회를 이 Promise가 풀릴 때까지 붙잡는다 (진행 중인 수집 흉내) */
    holdNext(p: Promise<B00101HRow[]>) { block = p; },
    simInfo: async (): Promise<SimInfo> => {
      infoCalls++;
      return {
        simNow: toIsoKst(nowOf()), day: st.day, generation: st.generation, appliedAt: st.appliedAt, config: st.config,
        speed: st.speed ?? st.config.speed, dayIndex: st.dayIndex ?? 0, days: st.days ?? 1, ended: st.ended ?? false,
        today: { bills: st.bills, events: st.bills, voc: 0 },
      };
    },
    billLocHist: async (c: { from?: string; cursor?: string }) => {
      starts.push({ kind: 'bill', start: c });
      if (profile === 'live') st.onPoll?.();
      if (st.failNext && profile === 'live') {
        const e = st.failNext;
        st.failNext = undefined;
        throw e;
      }
      if (c.cursor && st.next && profile === 'live') {
        const rows = st.next;
        st.next = undefined;
        return page(rows);
      }
      if (c.cursor && block) {
        const p = block;
        block = null;
        return page(await p);
      }
      if (!c.from) return page<B00101HRow>([]);
      const t = nowOf() - 60 * MIN;
      const n = profile === 'normal' ? 3 : st.bills;
      return page(Array.from({ length: n }, (_, i) => row(`G${st.generation}${profile === 'normal' ? 'N' : ''}-B${i}`, t)));
    },
    voc: async (c: { from?: string; cursor?: string }) => {
      starts.push({ kind: 'voc', start: c });
      return page<VocRow>([]);
    },
    billHeaders: async (nos: string[]): Promise<SaleBillHeader[]> => nos.map((n) => ({
      COMP_CD: '01', STOR_CD: '11', BILL_NO: n, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(nowOf() - 90 * MIN, 14),
      DPTR_DTTM: formatDbTime(nowOf() + 100 * MIN, 12), FLGT_NO: 'AA101', DEST_NM: '도쿄', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30',
      DLV_CUST_NO: st.custNo ? `C${n}` : null,
    })),
    flights: async (date: string): Promise<FlightRow[]> => {
      flightCalls.push(date);
      if (!st.flights) return [];
      return [{
        FLGT_NO: 'AA101', DPTR_DT: date, SCHD_DPTR_DTTM: `${date}1700`, ESTM_DPTR_DTTM: null, TMNL_CD: 'T1', BRDG_GATE_NO: null,
        FLGT_STAT_CD: 'SCH', DEST_NM: '도쿄',
      }];
    },
    async drain<T>(fetchPage: (c: { from?: string; cursor?: string }) => Promise<Page<T>>, start: { from?: string; cursor?: string }, onItems: (items: T[]) => void) {
      const p = await fetchPage(start);
      onItems(p.items);
      return { cursor: p.nextCursor, asOf: p.asOf, pages: 1 };
    },
  };
  return g as typeof g & GatewayClient;
}

const RULE_INSIGHT: Insight = {
  generatedAt: toIsoKst(simNowOf(DAY_A)), source: 'rule', model: null, headline: { title: '특이사항 없음', clusterId: null },
  summary: '', causes: [], actions: [], cards: [], clusterNotes: {},
};

function memoryHistory() {
  const recs: HistoryRecord[] = [];
  const port: Pick<HistoryStore, 'append' | 'prune'> = { append: async (r) => void recs.push(r), prune: async () => 0 };
  return { recs, port };
}

function makeEngine(
  st: SimState,
  o: { mode?: 'mock' | 'gateway'; history?: Pick<HistoryStore, 'append' | 'prune'>; backfillFrom?: string | null; pollMs?: number } = {},
) {
  const live = simGateway(st);
  const normal = simGateway(st, 'normal');
  const mode = o.mode ?? 'mock';
  const engine = new Engine({
    gateway: live, baselineGateway: mode === 'mock' ? normal : null, mode, pollMs: o.pollMs ?? 3_600_000, backfillFrom: o.backfillFrom ?? null,
    settings: { get: () => DEFAULT_SETTINGS } as unknown as SettingsStore,
    insight: { generate: async () => RULE_INSIGHT } as unknown as InsightService,
    insightIntervalMs: 3_600_000, history: o.history,
  });
  return { engine, live, normal };
}
const tick = (e: Engine) => (e as unknown as { tick(): Promise<void> }).tick();
const idle = () => new Promise((r) => setTimeout(r, 0));
const billStarts = (g: ReturnType<typeof simGateway>) => g.starts.filter((s) => s.kind === 'bill').map((s) => s.start);
const vocStarts = (g: ReturnType<typeof simGateway>) => g.starts.filter((s) => s.kind === 'voc').map((s) => s.start);

/** Mock Gateway의 버린 날 400 본문 (app.ts keyset) */
const discardedBody = () =>
  JSON.stringify({ code: SIM_RANGE_DISCARDED, message: '요청한 범위는 이미 버린 날입니다 — Mock Gateway는 어제 · 오늘 · 내일만 보관합니다. 20250304 0시 이후부터 다시 받으세요' });

const stateA = (over: Partial<SimState> = {}): SimState => ({
  day: DAY_A, generation: 1, appliedAt: '2026-12-16T09:00:00+09:00', config: structuredClone(DEFAULT_SIM_CONFIG), bills: 10, ...over,
});

describe('Engine — 시뮬레이터(mock) 모드', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });

  it('첫 수집 시작 시각은 /_sim/info의 시뮬레이터 날짜 06:00이다 (실제 오늘이 아니다)', async () => {
    expect(formatDbTime(kstDayStart(Date.now()), 8)).not.toBe(DAY_A);
    const st = stateA();
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    expect(billStarts(m.live)[0]).toEqual({ from: `${DAY_A}06000000` });
    expect(vocStarts(m.live)[0]).toEqual({ from: `${DAY_A}060000` });
    expect(billStarts(m.normal)[0]).toEqual({ from: `${DAY_A}06000000` }); // 평시 기준선도 같은 날
    expect(m.live.flightCalls).toEqual([DAY_A, '20250302']);
    expect(engine.store.bills.size).toBe(10);
  });

  it('이력 정리(prune)는 시뮬레이터 날짜가 아니라 서버 시계 날짜를 기준으로 한다 (미래 날짜를 적용해도 이력을 지우지 않는다)', async () => {
    const prunes: number[] = [];
    const history: Pick<HistoryStore, 'append' | 'prune'> = { append: async () => {}, prune: async (now) => (prunes.push(now), 0) };
    for (const day of ['20991231', DAY_A]) {
      const m = makeEngine(stateA({ day }), { history });
      engine = m.engine;
      await engine.start();
      await vi.waitFor(() => expect(prunes.length).toBeGreaterThan(0));
      const wallDay = formatDbTime(kstDayStart(Date.now()), 8);
      expect(formatDbTime(kstDayStart(prunes.at(-1)!), 8)).toBe(wallDay);
      engine.stop();
      prunes.length = 0;
    }
  });

  it('BACKFILL_FROM이 있으면 그 값을 쓴다 (mock 모드여도)', async () => {
    const m = makeEngine(stateA(), { backfillFrom: '20250301120000000' });
    engine = m.engine;
    await engine.start();
    expect(billStarts(m.live)[0]).toEqual({ from: '20250301120000000' });
  });

  it('실제 Gateway 모드는 지금처럼 실제 오늘 06:00이고 /_sim/info를 부르지 않는다', async () => {
    const m = makeEngine(stateA(), { mode: 'gateway' });
    engine = m.engine;
    await engine.start();
    expect(billStarts(m.live)[0]).toEqual({ from: `${formatDbTime(kstDayStart(Date.now()), 8)}06000000` });
    expect(m.live.infoCalls).toBe(0);
    expect(engine.snapshot!.collector.sim).toBeNull();
  });

  it('스냅샷 collector.sim: 세대 · 적용 시각 · 기본 설정 여부 (시간만 바꾼 것은 기본)', async () => {
    const st = stateA({ config: { ...structuredClone(DEFAULT_SIM_CONFIG), speed: 10, start: '08:00', date: DAY_A } });
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    expect(engine.snapshot!.collector.sim).toEqual({
      generation: 1, appliedAt: '2026-12-16T09:00:00+09:00', isDefault: true, speed: 10, dayIndex: 0, days: 1, ended: false,
    });
  });

  it('스냅샷 collector.sim: 하루를 만드는 값이 다르면 isDefault false', async () => {
    const m = makeEngine(stateA({ config: { ...structuredClone(DEFAULT_SIM_CONFIG), salesScale: 1.5 } }));
    engine = m.engine;
    await engine.start();
    expect(engine.snapshot!.collector.sim).toMatchObject({ isDefault: false });
  });

  it('resetForSim: 받은 자료를 비우고 새 시뮬레이터 날짜 06:00부터 다시 받는다', async () => {
    const st = stateA();
    const h = memoryHistory();
    const m = makeEngine(st, { history: h.port });
    engine = m.engine;
    await engine.start();
    await tick(engine);
    await idle();
    expect([...engine.store.bills.keys()].every((k) => k.startsWith('G1-'))).toBe(true);
    const clustersBefore = h.recs.filter((r) => r.kind === 'clusters').length;
    expect(clustersBefore).toBe(1);

    // 설정 적용 → 새 하루 (다른 날짜 · 다른 물량)
    Object.assign(st, { day: DAY_B, generation: 2, appliedAt: '2026-12-16T10:00:00+09:00', bills: 4 });
    await engine.resetForSim();
    await idle();

    expect([...engine.store.bills.keys()].sort()).toEqual(['G2-B0', 'G2-B1', 'G2-B2', 'G2-B3']);
    expect(billStarts(m.live).at(-1)).toEqual({ from: `${DAY_B}06000000` });
    expect(vocStarts(m.live).at(-1)).toEqual({ from: `${DAY_B}060000` });
    expect(billStarts(m.normal).at(-1)).toEqual({ from: `${DAY_B}06000000` }); // 평시 기준선도 새 날짜로 다시
    expect(m.live.flightCalls.slice(-2)).toEqual([DAY_B, '20250416']); // 운항 정보 캐시도 비웠다
    const snap = engine.snapshot!;
    expect(snap.asOf).toBe(toIsoKst(simNowOf(DAY_B)));
    expect(snap.collector).toMatchObject({ billsTracked: 4, error: null, sim: { generation: 2, appliedAt: '2026-12-16T10:00:00+09:00', isDefault: true } });
    expect(JSON.stringify(snap.events)).not.toContain('G1-');
    // 이력 칸 기록 상태도 비워서 새 하루의 구간 요약이 바로 1건 쓰인다
    const clusters = h.recs.filter((r) => r.kind === 'clusters');
    expect(clusters).toHaveLength(2);
    expect(formatDbTime(clusters[1].t, 8)).toBe(DAY_B);
  });

  it('resetForSim: 진행 중인 수집이 있으면 끝난 뒤 초기화한다 (늦게 도착한 예전 자료가 남지 않는다)', async () => {
    const st = stateA();
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    let release!: (rows: B00101HRow[]) => void;
    m.live.holdNext(new Promise((r) => { release = r; }));
    const running = tick(engine); // 커서 조회에서 멈춰 있다
    await idle();

    Object.assign(st, { day: DAY_B, generation: 2, appliedAt: '2026-12-16T10:00:00+09:00', bills: 2 });
    let resetDone = false;
    const reset = engine.resetForSim().then(() => { resetDone = true; });
    await idle();
    expect(resetDone).toBe(false);
    expect(engine.store.bills.has('G1-B0')).toBe(true); // 아직 비우지 않았다

    release([row('G1-LATE', simNowOf(DAY_A) - 5 * MIN)]);
    await running;
    await reset;
    expect([...engine.store.bills.keys()].sort()).toEqual(['G2-B0', 'G2-B1']);
    expect(billStarts(m.live).at(-1)).toEqual({ from: `${DAY_B}06000000` });
  });

  it('수집 주기에 /_sim/info의 세대가 바뀐 것을 보면(서버를 거치지 않은 적용 · 재기동) 스스로 처음부터 다시 받는다', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const st = stateA();
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    Object.assign(st, { day: DAY_B, generation: 2, appliedAt: '2026-12-16T10:00:00+09:00', bills: 3 });
    await tick(engine);
    expect([...engine.store.bills.keys()].sort()).toEqual(['G2-B0', 'G2-B1', 'G2-B2']);
    expect(billStarts(m.live).at(-1)).toEqual({ from: `${DAY_B}06000000` });
    expect(engine.snapshot!.collector.sim).toMatchObject({ generation: 2 });
    expect(log.mock.calls.some((c) => String(c[0]).includes('[sim]'))).toBe(true);
  });

  it('세대가 같으면 커서를 이어 간다 (다시 받지 않는다)', async () => {
    const m = makeEngine(stateA());
    engine = m.engine;
    await engine.start();
    await tick(engine);
    expect(billStarts(m.live)).toEqual([{ from: `${DAY_A}06000000` }, { cursor: 'c1' }]);
    expect(engine.store.bills.size).toBe(10);
  });
});

describe('Engine — 빨리 감기 (배속을 따르는 수집 주기 · 시계 · 날 넘어감)', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });

  /** 서버 시계를 고정한다 (wall.t를 바꾸면 Date.now가 따라간다) */
  function fixWall() {
    const wall = { t: Date.parse('2026-12-16T12:00:00+09:00') };
    vi.spyOn(Date, 'now').mockImplementation(() => wall.t);
    return wall;
  }
  /** 마지막으로 예약한 다음 tick의 대기 시간 */
  function lastDelay(spy: { mock: { calls: unknown[][] } }) {
    return spy.mock.calls.at(-1)![1] as number;
  }
  const fast = (speed: number, over: Partial<SimState> = {}) =>
    stateA({ speed, config: { ...structuredClone(DEFAULT_SIM_CONFIG), speed }, ...over });

  it.each([
    [1440, 60_000, 250], // 300000 ÷ 1440 = 208ms → 최소 250ms
    [60, 60_000, 5_000], // 300000 ÷ 60
    [1, 60_000, 60_000], // min(60초, 300초) — 지금과 같다
  ])('mock %i배속 · pollMs %i → 다음 수집 %ims 뒤', async (speed, pollMs, want) => {
    fixWall();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const m = makeEngine(fast(speed), { pollMs });
    engine = m.engine;
    await engine.start();
    expect(lastDelay(timers)).toBe(want);
  });

  it('실제 Gateway 모드는 배속과 상관없이 pollMs', async () => {
    fixWall();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const m = makeEngine(fast(1440), { mode: 'gateway', pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    expect(lastDelay(timers)).toBe(60_000);
  });

  it('mock 기간이 끝나 시각이 멈췄으면 pollMs', async () => {
    fixWall();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const m = makeEngine(fast(1440, { ended: true }), { pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    expect(lastDelay(timers)).toBe(60_000);
  });

  it('tick이 간격 안에 끝나면 남은 시간만(250 − 100 = 150ms), 간격보다 오래 걸리면 끝나자마자(0) 다음 tick', async () => {
    const wall = fixWall();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const st = fast(1440, { onPoll: () => { wall.t += 100; } });
    const m = makeEngine(st, { pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    expect(lastDelay(timers)).toBe(150);
    st.onPoll = () => { wall.t += 400; };
    engine.stop();
    await tick(engine);
    expect(lastDelay(timers)).toBe(0);
  });

  it('시계: mock 60배속이면 실제 1초 뒤 시뮬레이터 1분 뒤, 실제 Gateway는 1초 뒤', async () => {
    const wall = fixWall();
    const asOf = simNowOf(DAY_A);
    const m = makeEngine(fast(60), { pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    wall.t += 1_000;
    expect(engine.now()).toBe(asOf + MIN);
    engine.stop();

    const g = makeEngine(fast(60), { mode: 'gateway', pollMs: 60_000 });
    engine = g.engine;
    await engine.start();
    wall.t += 1_000;
    expect(engine.now()).toBe(asOf + 1_000);
  });

  it('시계: 기간 끝을 넘지 않고(끝 10초 전 + 실제 1초 × 60), 끝났으면 멈춘다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const wall = fixWall();
    const end = parseDbTime('20250302'); // days 1 → 시작일 다음 날 0시
    const st = fast(60, { simNow: end - 10_000 });
    const m = makeEngine(st, { pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    wall.t += 1_000;
    expect(engine.now()).toBe(end);

    Object.assign(st, { simNow: end, ended: true });
    engine.stop();
    await tick(engine);
    wall.t += 5_000;
    expect(engine.now()).toBe(end);
  });

  it('수집 지연(stale)은 실제 수집 간격 기준: 1440배속(250ms)이면 750ms를 넘으면 stale, 1배속(60초)이면 아니다', async () => {
    const wall = fixWall();
    const m = makeEngine(fast(1440), { pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    engine.stop();
    wall.t += 700;
    engine.rebuild();
    expect(engine.snapshot!.collector.stale).toBe(false);
    wall.t += 300; // 1000ms > 250 × 3
    engine.rebuild();
    expect(engine.snapshot!.collector.stale).toBe(true);

    const slow = makeEngine(fast(1), { pollMs: 60_000 });
    engine = slow.engine;
    await engine.start();
    engine.stop();
    wall.t += 1_000;
    engine.rebuild();
    expect(engine.snapshot!.collector.stale).toBe(false);
  });

  it('날 넘어감 23:55 → 00:10: 받은 자료를 비우지 않고 이력 · 원패킹 · 다음 날 예측 · 평시 기준선이 새 날로 간다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const DAY_A1 = '20250302';
    const st = fast(1440, {
      simNow: parseDbTime(`${DAY_A}2355`), days: 7, dayIndex: 0, custNo: true, flights: true,
      config: { ...structuredClone(DEFAULT_SIM_CONFIG), speed: 1440, days: 7 },
    });
    const h = memoryHistory();
    const m = makeEngine(st, { history: h.port, pollMs: 60_000 });
    engine = m.engine;
    await engine.start();
    engine.stop();
    expect(engine.snapshot!.today).toBe(DAY_A);
    expect(engine.snapshot!.forecast!.tomorrow?.date).toBe(DAY_A1);

    // 자정을 넘었다: 같은 세대, 날 1. 새 빌 2건이 00:05에 들어온다
    Object.assign(st, {
      simNow: parseDbTime(`${DAY_A1}0010`), day: DAY_A1, dayIndex: 1,
      next: [row('G1-N0', parseDbTime(`${DAY_A1}0005`)), row('G1-N1', parseDbTime(`${DAY_A1}0005`))],
    });
    await tick(engine);
    engine.stop();
    await idle();

    const snap = engine.snapshot!;
    expect(snap.collector.error).toBeNull();
    expect(snap.today).toBe(DAY_A1);
    expect(snap.collector.sim).toMatchObject({ generation: 1, dayIndex: 1, days: 7, ended: false, speed: 1440 });
    // 비우지 않고 커서를 이어 간다
    expect(billStarts(m.live).at(-1)).toEqual({ cursor: 'c1' });
    expect(engine.store.bills.has('G1-B0')).toBe(true);
    expect(engine.store.bills.has('G1-N0')).toBe(true);
    // 다음 날 예측 · 운항 정보가 새 날 기준
    expect(snap.forecast).not.toBeNull();
    expect(snap.forecast!.tomorrow?.date).toBe('20250303');
    expect(m.live.flightCalls).toEqual(expect.arrayContaining([DAY_A1, '20250303']));
    // 이력: 구간 요약이 새 날 파일(기록 t의 날짜)로, 원패킹 분석은 새 날 출국분
    const clusters = h.recs.filter((r) => r.kind === 'clusters');
    expect(clusters.map((r) => formatDbTime(r.t, 8))).toEqual([DAY_A, DAY_A1]);
    const onepack = h.recs.filter((r) => r.kind === 'onepack');
    expect(onepack.at(-1)).toMatchObject({ analysis: { date: DAY_A1 } });
    expect(formatDbTime(onepack.at(-1)!.t, 8)).toBe(DAY_A1);
    // 평시 기준선은 새 날 06:00부터 다시 받는다 (평시도 날마다 다르다)
    expect(billStarts(m.normal).at(-1)).toEqual({ from: `${DAY_A1}06000000` });
    expect(warn).not.toHaveBeenCalled();
  });

  it('Mock Gateway가 버린 날 범위라 400을 주면(서버가 하루 넘게 멈췄다) 받은 자료를 비우고 진행 중인 날 06:00부터 다시 받는다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const st = fast(1440, { days: 7 });
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    engine.stop();
    Object.assign(st, {
      day: '20250305', dayIndex: 4, simNow: parseDbTime('202503051000'), bills: 3,
      failNext: new GatewayHttpError(400, '/v1/bond/bill-loc-hist',
        discardedBody()),
    });
    await tick(engine);
    engine.stop();
    expect(billStarts(m.live).slice(-2)).toEqual([{ cursor: 'c1' }, { from: '2025030506000000' }]);
    expect(engine.snapshot!.collector.error).toBeNull();
    expect([...engine.store.bills.keys()].sort()).toEqual(['G1-B0', 'G1-B1', 'G1-B2']);
  });

  it('버린 날에서 다시 받을 때는 BACKFILL_FROM을 쓰지 않고 진행 중인 날 06:00부터 받는다 (BACKFILL_FROM도 이미 버린 날일 수 있다)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const st = fast(1440, { days: 7 });
    const m = makeEngine(st, { backfillFrom: '20250301120000000' });
    engine = m.engine;
    await engine.start();
    engine.stop();
    expect(billStarts(m.live)[0]).toEqual({ from: '20250301120000000' }); // 처음은 지금처럼 BACKFILL_FROM
    Object.assign(st, {
      day: '20250305', dayIndex: 4, simNow: parseDbTime('202503051000'), bills: 3,
      failNext: new GatewayHttpError(400, '/v1/bond/bill-loc-hist', discardedBody()),
    });
    await tick(engine);
    engine.stop();
    expect(billStarts(m.live).slice(-2)).toEqual([{ cursor: 'c1' }, { from: '2025030506000000' }]);
    expect(vocStarts(m.live).at(-1)).toEqual({ from: '20250305060000' });
    expect(engine.snapshot!.collector.error).toBeNull();
  });

  it('버린 날은 오류 코드로만 알아본다: 문장에 "버린 날"이 있어도 코드가 다르면 지금처럼 오류로 남기고 자료를 비우지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const st = fast(1440, { days: 7 });
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    engine.stop();
    st.failNext = new GatewayHttpError(400, '/v1/bond/bill-loc-hist', JSON.stringify({ code: 'BAD_REQUEST', message: '요청한 범위는 이미 버린 날입니다' }));
    await tick(engine);
    engine.stop();
    expect(engine.snapshot!.collector.error).toContain('Gateway 400');
    expect(engine.store.bills.size).toBe(10);
    expect(billStarts(m.live).at(-1)).toEqual({ cursor: 'c1' });
  });

  it('실제 Gateway 모드는 버린 날 400(코드 · 문장 모두)이어도 받은 자료를 비우지 않고 오류로 남긴다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const st = fast(1440, { days: 7 });
    const m = makeEngine(st, { mode: 'gateway' });
    engine = m.engine;
    await engine.start();
    engine.stop();
    expect(engine.store.bills.size).toBe(10);
    const cursorBefore = billStarts(m.live).at(-1);
    st.failNext = new GatewayHttpError(400, '/v1/bond/bill-loc-hist', discardedBody());
    await tick(engine);
    engine.stop();
    expect(engine.snapshot!.collector.error).toContain('Gateway 400');
    expect(engine.store.bills.size).toBe(10);
    // 다시 받지 않았다 (처음부터 받는 from 요청이 새로 없다)
    expect(billStarts(m.live).filter((s) => s.from)).toHaveLength(1);
    expect(cursorBefore).toEqual({ from: expect.any(String) });
  });

  it('그 밖의 오류는 지금처럼 오류로 남기고 커서를 그대로 둔다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const st = fast(1440, { days: 7 });
    const m = makeEngine(st);
    engine = m.engine;
    await engine.start();
    engine.stop();
    st.failNext = new GatewayHttpError(500, '/v1/bond/bill-loc-hist', 'boom');
    await tick(engine);
    engine.stop();
    expect(engine.snapshot!.collector.error).toContain('Gateway 500');
    expect(engine.store.bills.size).toBe(10);
    await tick(engine);
    expect(billStarts(m.live).at(-1)).toEqual({ cursor: 'c1' });
  });
});

describe('Engine — 흐름 이력 (구간 이동 건수, phase 9)', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });

  const move = (bill: string, hm: string, day: string, b: string, l: string): B00101HRow => ({ ...row(bill, parseDbTime(`${day}${hm}`)), BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l });

  it('1,440배 이틀: 시마다 1건, 날이 바뀌면 새 날 파일로 나뉘어 쌓이고, 오늘의 진행 중인 시는 API에서 합쳐진다. 빌번호 · 고객번호는 기록 · 응답에 없다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const DAY_A1 = '20250302';
    // 빌 2건(G1-B0 · G1-B1)이 22:20에 통합물류센터(전시통물 판매, 00/02)에 들어와 있다. 인도장 T1E, 고객번호 있음
    const st = stateA({
      bills: 2, simNow: parseDbTime(`${DAY_A}2330`), speed: 1440, days: 2, dayIndex: 0, custNo: true,
      config: { ...structuredClone(DEFAULT_SIM_CONFIG), speed: 1440, days: 2 },
    });
    const h = memoryHistory();
    const m = makeEngine(st, { history: h.port, pollMs: 60_000 });
    engine = m.engine;
    await engine.start(); // 23:30 — 기준만 잡는다
    engine.stop();
    expect(engine.pendingFlows()).toMatchObject({ hour: 23, links: [] });

    // 23:40 — G1-B0 운송면장 확정(02/23) → 통물→T1 (tcenter → t2g1)
    Object.assign(st, { simNow: parseDbTime(`${DAY_A}2340`), next: [move('G1-B0', '2335', DAY_A, '02', '23')] });
    await tick(engine);
    engine.stop();
    // 다음 날 00:10 — 23시를 닫아 쓰고, G1-B1의 같은 이동은 0시로 센다
    Object.assign(st, { simNow: parseDbTime(`${DAY_A1}0010`), day: DAY_A1, dayIndex: 1, next: [move('G1-B1', '0005', DAY_A1, '02', '23')] });
    await tick(engine);
    engine.stop();
    // 01:10 — 0시를 닫아 쓰고, G1-B0 인도장 접수(02/31, t2g1 → gT1E)는 1시(메모리)
    Object.assign(st, { simNow: parseDbTime(`${DAY_A1}0110`), next: [move('G1-B0', '0105', DAY_A1, '02', '31')] });
    await tick(engine);
    engine.stop();
    await idle();

    const flows = h.recs.filter((r): r is Extract<HistoryRecord, { kind: 'flows' }> => r.kind === 'flows');
    const one = { from: 'tcenter', to: 't2g1', count: 1, bySaleType: { 전시통물: 1 }, byGate: { T1E: 1 } };
    expect(flows.map((r) => [formatDbTime(r.t, 8), r.hour, r.links])).toEqual([
      [DAY_A, 23, [one]],
      [DAY_A1, 0, [one]],
    ]);
    expect(engine.pendingFlows()).toMatchObject({ hour: 1, links: [{ from: 't2g1', to: 'gT1E', count: 1 }] });

    // 같은 이력 · 엔진으로 API를 열어 본다
    const { registerFlowRoutes } = await import('./flow/routes.js');
    const Fastify = (await import('fastify')).default;
    const app = Fastify();
    const dayOf = (t: number) => formatDbTime(t, 8);
    registerFlowRoutes(app, {
      history: {
        days: async () => [...new Set(h.recs.map((r) => dayOf(r.t)))].sort(),
        read: async (from, to, kind) => h.recs.filter((r) => dayOf(r.t) >= from && dayOf(r.t) <= to && (!kind || r.kind === kind)),
      },
      now: () => parseDbTime(`${DAY_A1}0110`),
      pending: () => engine!.pendingFlows(),
    });
    const bodies: string[] = [];
    for (const url of [
      '/api/flow/days', `/api/flow/timeline?date=${DAY_A}`, `/api/flow/timeline?date=${DAY_A1}`,
      `/api/flow/sankey?date=${DAY_A}&by=saleType`, `/api/flow/sankey?date=${DAY_A1}&by=gate`, `/api/flow/network?date=${DAY_A1}&minSamples=3`,
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      bodies.push(res.body);
    }
    await app.close();
    expect(JSON.parse(bodies[0])).toEqual([DAY_A, DAY_A1]);
    const today = JSON.parse(bodies[4]);
    expect(today).toMatchObject({ hours: [0, 1], includesLive: true });
    expect(today.links.map((l: { source: string; target: string; count: number }) => [l.source, l.target, l.count])).toEqual([['tcenter', 't2g1', 1], ['t2g1', 'gT1E', 1]]);
    // 빌번호(G1-B0) · 고객번호(CG1-B0)가 이력 · 응답 어디에도 없다
    for (const text of [JSON.stringify(flows), JSON.stringify(engine.pendingFlows()), ...bodies]) expect(text).not.toMatch(/G1-|CG1/);
  });
});
