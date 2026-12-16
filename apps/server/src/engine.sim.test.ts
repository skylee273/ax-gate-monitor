/**
 * 시뮬레이터(mock) 모드의 엔진: 첫 수집 시작 시각, 스냅샷 collector.sim, 설정 적용 뒤 초기화(resetForSim).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, DEFAULT_SIM_CONFIG, formatDbTime, kstDayStart, parseDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type Insight, type Page, type SaleBillHeader, type SimConfig, type VocRow,
} from '@ax/shared';
import { Engine } from './engine.js';
import type { GatewayClient, SimInfo } from './gateway.js';
import type { HistoryRecord, HistoryStore } from './history.js';
import type { InsightService } from './insight.js';
import type { SettingsStore } from './settings.js';

const MIN = 60_000;
/** 실제 오늘과 겹치지 않는 시뮬레이터 날짜 */
const DAY_A = '20250301';
const DAY_B = '20250415';

interface SimState { day: string; generation: number; appliedAt: string; config: SimConfig; bills: number }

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
  const page = <T,>(items: T[]): Page<T> => ({ items, nextCursor: `c${st.generation}`, hasMore: false, asOf: toIsoKst(simNowOf(st.day)) });
  const g = {
    starts, flightCalls,
    get infoCalls() { return infoCalls; },
    /** 다음 커서 조회를 이 Promise가 풀릴 때까지 붙잡는다 (진행 중인 수집 흉내) */
    holdNext(p: Promise<B00101HRow[]>) { block = p; },
    simInfo: async (): Promise<SimInfo> => {
      infoCalls++;
      return { simNow: toIsoKst(simNowOf(st.day)), day: st.day, generation: st.generation, appliedAt: st.appliedAt, config: st.config };
    },
    billLocHist: async (c: { from?: string; cursor?: string }) => {
      starts.push({ kind: 'bill', start: c });
      if (c.cursor && block) {
        const p = block;
        block = null;
        return page(await p);
      }
      if (!c.from) return page<B00101HRow>([]);
      const t = simNowOf(st.day) - 60 * MIN;
      const n = profile === 'normal' ? 3 : st.bills;
      return page(Array.from({ length: n }, (_, i) => row(`G${st.generation}${profile === 'normal' ? 'N' : ''}-B${i}`, t)));
    },
    voc: async (c: { from?: string; cursor?: string }) => {
      starts.push({ kind: 'voc', start: c });
      return page<VocRow>([]);
    },
    billHeaders: async (nos: string[]): Promise<SaleBillHeader[]> => nos.map((n) => ({
      COMP_CD: '01', STOR_CD: '11', BILL_NO: n, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(simNowOf(st.day) - 90 * MIN, 14),
      DPTR_DTTM: formatDbTime(simNowOf(st.day) + 100 * MIN, 12), FLGT_NO: 'AA101', DEST_NM: '도쿄', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
    })),
    flights: async (date: string): Promise<FlightRow[]> => {
      flightCalls.push(date);
      return [];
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
  o: { mode?: 'mock' | 'gateway'; history?: Pick<HistoryStore, 'append' | 'prune'>; backfillFrom?: string | null } = {},
) {
  const live = simGateway(st);
  const normal = simGateway(st, 'normal');
  const mode = o.mode ?? 'mock';
  const engine = new Engine({
    gateway: live, baselineGateway: mode === 'mock' ? normal : null, mode, pollMs: 3_600_000, backfillFrom: o.backfillFrom ?? null,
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
    expect(engine.snapshot!.collector.sim).toEqual({ generation: 1, appliedAt: '2026-12-16T09:00:00+09:00', isDefault: true });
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
