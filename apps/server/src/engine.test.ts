import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type Insight, type Page, type SaleBillHeader, type Settings, type VocRow,
} from '@ax/shared';
import type { AgentResult } from './agentResult.js';
import { Engine } from './engine.js';
import type { GatewayClient } from './gateway.js';
import { HistoryStore, type HistoryRecord } from './history.js';
import type { InsightService } from './insight.js';
import type { SettingsStore } from './settings.js';

const MIN = 60_000;
const NOW = Date.parse('2026-12-14T15:20:00+09:00');

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(NOW - 60 * MIN, 14), DPTR_DTTM: formatDbTime(NOW + 100 * MIN, 12),
  FLGT_NO: 'AA101', DEST_NM: '도쿄', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
});
const flight = (date: string): FlightRow => ({
  FLGT_NO: 'AA101', DPTR_DT: date, SCHD_DPTR_DTTM: `${date}1700`, ESTM_DPTR_DTTM: null, TMNL_CD: 'T1', BRDG_GATE_NO: null, FLGT_STAT_CD: 'SCH', DEST_NM: '도쿄',
});

/** HTTP 없이 정해진 응답을 주는 Gateway. 빌 10건이 판매 상태로 있고, 운항 정보 호출을 센다 */
function fakeGateway(opts: { flightsFail?: boolean; asOf?: () => number } = {}) {
  const calls: string[] = [];
  const page = <T,>(items: T[]): Page<T> => ({ items, nextCursor: 'c', hasMore: false, asOf: toIsoKst(opts.asOf?.() ?? NOW) });
  let served = false;
  const g = {
    calls,
    billLocHist: async () => {
      const items = served ? [] : Array.from({ length: 10 }, (_, i) => row(`B${i}`, NOW - 60 * MIN, '00', '02'));
      served = true;
      return page(items);
    },
    voc: async () => page<VocRow>([]),
    billHeaders: async (nos: string[]) => nos.map(header),
    flights: async (date: string) => {
      calls.push(date);
      if (opts.flightsFail) throw new Error('Gateway 503 /v1/flights');
      return [flight(date)];
    },
    async drain<T>(fetchPage: (c: object) => Promise<Page<T>>, _start: object, onItems: (items: T[]) => void) {
      const p = await fetchPage({});
      onItems(p.items);
      return { cursor: p.nextCursor, asOf: p.asOf, pages: 1 };
    },
  };
  return g as typeof g & GatewayClient;
}

const RULE_INSIGHT: Insight = {
  generatedAt: toIsoKst(NOW), source: 'rule', model: null, headline: { title: '특이사항 없음', clusterId: null },
  summary: '', causes: [], actions: [], cards: [], clusterNotes: {},
};

type HistoryPort = Pick<HistoryStore, 'append' | 'prune'> & Partial<Pick<HistoryStore, 'read'>>;
function makeEngine(
  gateway: GatewayClient, settings: () => Settings = () => DEFAULT_SETTINGS,
  extra: { history?: HistoryPort; historyKeepDays?: number; insight?: () => Promise<Insight>; pollMs?: number } = {},
) {
  return new Engine({
    history: extra.history, historyKeepDays: extra.historyKeepDays,
    gateway, baselineGateway: null, mode: 'gateway', pollMs: extra.pollMs ?? 3_600_000, backfillFrom: formatDbTime(NOW - 9 * 60 * MIN),
    settings: { get: settings } as unknown as SettingsStore,
    insight: { generate: extra.insight ?? (async () => RULE_INSIGHT) } as unknown as InsightService,
    insightIntervalMs: 3_600_000,
  });
}
/** 수집 주기 한 번을 직접 돌린다 (타이머를 기다리지 않는다) */
const tick = (e: Engine) => (e as unknown as { tick(): Promise<void> }).tick();

describe('Engine — 예측 연결', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });

  it('스냅샷에 예측을 넣고, 운항 정보는 수집 주기마다 다시 받지 않는다', async () => {
    const g = fakeGateway();
    engine = makeEngine(g);
    await engine.start();
    const f = engine.snapshot!.forecast!;
    expect(f).toMatchObject({ estimated: true, flightsMissing: false, leadSource: 'default', tomorrow: { date: '20261215' } });
    expect(f.gates).toHaveLength(4);
    expect(g.calls).toEqual(['20261214', '20261215']);
    engine.stop();
    await tick(engine);
    expect(g.calls).toEqual(['20261214', '20261215']); // 5분 · 30분이 지나지 않았다
    expect(engine.snapshot!.forecast).not.toBeNull();
  });

  it('운항 정보를 한 번도 못 받으면 flightsMissing으로 계산하고 다음 주기에 다시 시도한다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = fakeGateway({ flightsFail: true });
    engine = makeEngine(g);
    await engine.start();
    const f = engine.snapshot!.forecast!;
    expect(f.flightsMissing).toBe(true);
    expect(f.tomorrow).toBeNull();
    // 헤더 출국(now + 100분) 기준으로는 수요가 잡힌다
    const t1e = f.gates.find((x) => x.gate === 'T1E')!;
    expect(t1e.today.reduce((a, b) => a + b.pickups, 0) + t1e.backlogNow).toBeGreaterThan(0);
    engine.stop();
    await tick(engine);
    expect(g.calls).toEqual(['20261214', '20261215', '20261214', '20261215']);
  });

  it('예측 계산에서 예외가 나도 스냅샷은 나가고 forecast만 null이다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 창구 설정이 빠진 잘못된 설정 → 예측 계산만 실패한다
    const broken = { ...DEFAULT_SETTINGS, gates: undefined } as unknown as Settings;
    engine = makeEngine(fakeGateway(), () => broken);
    await engine.start();
    expect(engine.snapshot).not.toBeNull();
    expect(engine.snapshot!.clusters.length).toBeGreaterThan(0);
    expect(engine.snapshot!.forecast).toBeNull();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[forecast]'))).toBe(true);
  });

  it('에이전트용 자료는 스냅샷이 있기 전에는 null이고, 그 뒤에는 스냅샷과 같은 시점 · 같은 값이다', async () => {
    engine = makeEngine(fakeGateway());
    expect(engine.agentFeed()).toBeNull();
    await engine.start();
    const snap = engine.snapshot!;
    const feed = engine.agentFeed(60)!;
    expect(feed.asOf).toBe(snap.asOf);
    expect(feed.stale).toBe(false);
    expect(feed.forecast).toBe(snap.forecast);
    expect(feed.congestion.clusters.map((c) => [c.id, c.level, c.ratio])).toEqual(snap.clusters.map((c) => [c.id, c.level, c.ratio]));
    expect(feed.signals.dispatch.map((d) => d.clusterId)).toEqual(['t2g1', 't2g2', 's2g']);
    expect(feed.voc).toEqual([]);
    expect(JSON.stringify(feed)).not.toMatch(/"B\d"/); // 빌번호(B0~B9)는 나가지 않는다
  });

  it('설정이 바뀌면 예측을 다시 계산한다', async () => {
    let settings: Settings = DEFAULT_SETTINGS;
    engine = makeEngine(fakeGateway(), () => settings);
    await engine.start();
    expect(engine.snapshot!.forecast!.targetWaitMin).toBe(10);
    settings = { ...DEFAULT_SETTINGS, targetWaitMin: 5, gates: { ...DEFAULT_SETTINGS.gates, T1E: { counters: 9, perCounterPerHour: 40 } } };
    engine.onSettingsChanged();
    const f = engine.snapshot!.forecast!;
    expect(f.targetWaitMin).toBe(5);
    expect(f.gates.find((x) => x.gate === 'T1E')!.counters).toBe(9);
  });
});

describe('Engine — 이력 기록', () => {
  let engine: Engine | null = null;
  let dir = '';
  afterEach(async () => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = '';
  });
  const tmp = async () => (dir = await mkdtemp(join(tmpdir(), 'ax-engine-history-')));
  /** 기록을 모으기만 하는 가짜 저장소 */
  function memoryHistory() {
    const recs: HistoryRecord[] = [];
    const prunes: { now: number; keepDays: number }[] = [];
    const port: HistoryPort = {
      append: async (r) => void recs.push(r),
      prune: async (now, keepDays) => (prunes.push({ now, keepDays }), 0),
    };
    return { recs, prunes, port, of: (k: HistoryRecord['kind']) => recs.filter((r) => r.kind === k) };
  }
  const idle = () => new Promise((r) => setTimeout(r, 0));

  it('구간 요약은 Gateway 시각으로 10분 칸이 바뀔 때만 1건 쓴다 (수집 주기마다 쓰지 않는다)', async () => {
    let asOf = NOW; // 15:20
    const h = memoryHistory();
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: h.port });
    await engine.start();
    engine.stop();
    expect(h.of('clusters')).toHaveLength(1);
    // 15:21 · 15:29 → 같은 칸이라 쓰지 않는다
    for (const m of [1, 9]) {
      asOf = NOW + m * MIN;
      await tick(engine);
      engine.stop();
    }
    expect(h.of('clusters')).toHaveLength(1);
    // 15:30 → 다음 칸
    asOf = NOW + 10 * MIN;
    await tick(engine);
    engine.stop();
    // 설정 변경 · 인사이트로 스냅샷이 다시 만들어져도 더 쓰지 않는다
    engine.onSettingsChanged();
    await engine.refreshInsight();
    expect(h.of('clusters')).toHaveLength(2);

    const snap = engine.snapshot!;
    const last = h.of('clusters')[1]!;
    expect(last.t).toBe(Date.parse(snap.asOf));
    expect(Math.abs(last.t - (NOW + 10 * MIN))).toBeLessThan(5_000);
    if (last.kind !== 'clusters') throw new Error('clusters 기록이 아님');
    expect(last.items).toEqual(snap.clusters.map((c) => ({ id: c.id, count: c.count, avgDwellMin: c.avgDwellMin, ratio: c.ratio, level: c.level, voc1h: c.voc.count1h })));
    // 요약만: 구간 수만큼의 항목과 정해진 필드뿐이고 빌번호(B0~B9)는 없다
    expect(Object.keys(last).sort()).toEqual(['items', 'kind', 't']);
    expect(JSON.stringify(h.recs)).not.toMatch(/"?B\d"?[,\s}]/);
  });

  it('인사이트가 새로 만들어질 때마다 1건 쓰고, 머리 문장의 개인정보는 가린다', async () => {
    const h = memoryHistory();
    let title = '특이사항 없음';
    const gen = async (): Promise<Insight> => ({ ...RULE_INSIGHT, headline: { title, clusterId: null } });
    engine = makeEngine(fakeGateway(), undefined, { history: h.port, insight: gen });
    let made = 0;
    engine.on('snapshot', (s) => { if (s.insight) made += 1; }); // 인사이트가 만들어지면 스냅샷을 다시 낸다
    await engine.start(); // 첫 수집 뒤 인사이트 1회 (기다리지 않고 시작된다)
    await vi.waitFor(() => expect(h.of('insight')).toHaveLength(1));
    expect(h.of('insight')).toEqual([{ kind: 'insight', t: expect.any(Number), headline: '특이사항 없음', source: 'rule' }]);
    expect(Math.abs(h.of('insight')[0]!.t - NOW)).toBeLessThan(5_000);
    expect(made).toBe(1);

    title = 'T2 인도장 정체 · 문의 010-1234-5678';
    await engine.refreshInsight();
    await idle();
    const second = h.of('insight')[1]!;
    expect(h.of('insight')).toHaveLength(2);
    expect(made).toBe(2); // 만들어진 횟수와 기록 수가 같다
    expect(second.kind === 'insight' && second.headline).toContain('T2 인도장 정체');
    expect(JSON.stringify(second)).not.toContain('1234');
    // 머리 문장과 출처만 남긴다 (요약 · 원인 · 조치 본문은 쓰지 않는다)
    expect(Object.keys(second).sort()).toEqual(['headline', 'kind', 'source', 't']);
  });

  it('prune은 날짜가 바뀔 때 하루 한 번, 설정한 보관 일수로 부른다', async () => {
    let asOf = NOW;
    const h = memoryHistory();
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: h.port, historyKeepDays: 7 });
    await engine.start();
    engine.stop();
    asOf = NOW + 30 * MIN;
    await tick(engine);
    engine.stop();
    expect(h.prunes).toHaveLength(1);
    expect(h.prunes[0]!.keepDays).toBe(7);
    asOf = Date.parse('2026-12-15T00:01:00+09:00');
    await tick(engine);
    engine.stop();
    asOf += 20 * MIN;
    await tick(engine);
    engine.stop();
    expect(h.prunes).toHaveLength(2);
    expect(Math.abs(h.prunes[1]!.now - Date.parse('2026-12-15T00:01:00+09:00'))).toBeLessThan(5_000);
  });

  it('보관 일수를 주지 않으면 35일이다', async () => {
    const h = memoryHistory();
    engine = makeEngine(fakeGateway(), undefined, { history: h.port });
    await engine.start();
    expect(h.prunes.map((p) => p.keepDays)).toEqual([35]);
  });

  it('쓰기 · 정리가 실패해도 경고만 남기고 수집과 스냅샷은 계속된다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let asOf = NOW;
    const failing: HistoryPort = {
      append: async () => { throw new Error('ENOSPC: no space left on device'); },
      prune: async () => { throw new Error('EACCES'); },
    };
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: failing });
    await engine.start();
    engine.stop();
    asOf = NOW + 10 * MIN;
    await tick(engine);
    engine.stop();
    await engine.refreshInsight();
    await idle();
    expect(engine.snapshot).not.toBeNull();
    expect(engine.snapshot!.collector.error).toBeNull();
    expect(Math.abs(Date.parse(engine.snapshot!.asOf) - (NOW + 10 * MIN))).toBeLessThan(5_000);
    const logs = warn.mock.calls.filter((c) => String(c[0]).includes('[history]'));
    expect(logs.length).toBeGreaterThanOrEqual(3); // 구간 요약 · 인사이트 · 정리
  });

  it('수집에 한 번도 성공하지 못했으면(Gateway 시각을 모르면) 쓰지도 지우지도 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = memoryHistory();
    const g = fakeGateway();
    g.billLocHist = async () => { throw new Error('Gateway 503'); };
    engine = makeEngine(g, undefined, { history: h.port });
    await engine.start();
    await idle();
    expect(engine.snapshot).not.toBeNull();
    expect(h.of('clusters')).toEqual([]);
    expect(h.prunes).toEqual([]);
  });

  it('실제 파일 저장소와 연결하면 KST 날짜 파일에 쌓인다', async () => {
    const store = new HistoryStore(await tmp());
    engine = makeEngine(fakeGateway(), undefined, { history: store });
    await engine.start();
    await vi.waitFor(async () => expect(await store.read('20261214', '20261214')).toHaveLength(2));
    expect((await store.read('20261214', '20261214')).map((r) => r.kind).sort()).toEqual(['clusters', 'insight']);
  });

  it('30분 경계를 지난 첫 수집 때 끝난 구간의 실제 값과 60 · 120분 뒤 구간의 예측만 남긴다', async () => {
    let asOf = NOW; // 15:20
    const h = memoryHistory();
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: h.port });
    await engine.start();
    engine.stop();
    // 기동 뒤 첫 수집은 경계가 아니다
    expect(h.of('forecast')).toEqual([]);
    expect(h.of('actual')).toEqual([]);
    asOf = NOW + 9 * MIN; // 15:29 → 같은 구간
    await tick(engine);
    engine.stop();
    expect(h.of('forecast')).toEqual([]);

    asOf = NOW + 10 * MIN + 30_000; // 15:30:30 → 경계를 지남
    await tick(engine);
    engine.stop();
    const snap = engine.snapshot!;
    const t = Date.parse(snap.asOf);
    const at = (hm: string) => Date.parse(`2026-12-14T${hm}:00+09:00`);
    // 실제: 방금 끝난 15:00~15:30 구간, 인도장 4곳 (가짜 Gateway의 빌은 모두 판매 상태라 0건)
    expect(h.of('actual')).toEqual(['T1E', 'T1W', 'CON', 'T2'].map((gate) => (
      { kind: 'actual', t, gate, bucketStart: at('15:00'), arrivals: 0, delivered: 0, avgWaitMin: null }
    )));
    // 예측: 인도장 4곳 × (16:30 · 17:30 시작 구간) = 8건, 값은 그때 스냅샷의 구간 2 · 4
    const fc = h.of('forecast');
    expect(fc).toHaveLength(8);
    expect(fc.map((r) => r.kind === 'forecast' && [r.gate, r.bucketStart])).toEqual(
      ['T1E', 'T1W', 'CON', 'T2'].flatMap((gate) => [[gate, at('16:30')], [gate, at('17:30')]]),
    );
    const t1e = snap.forecast!.gates.find((g) => g.gate === 'T1E')!;
    expect(fc[0]).toEqual({
      kind: 'forecast', t, gate: 'T1E', bucketStart: at('16:30'), counters: t1e.counters,
      arrivals: t1e.today[2]!.arrivals, pickups: t1e.today[2]!.pickups, waitMin: t1e.today[2]!.waitMin, requiredCounters: t1e.today[2]!.requiredCounters,
    });
    expect(fc[1]).toMatchObject({ gate: 'T1E', bucketStart: at('17:30'), pickups: t1e.today[4]!.pickups });

    asOf = NOW + 12 * MIN; // 15:32 → 같은 구간이라 더 쓰지 않는다
    await tick(engine);
    engine.stop();
    expect(h.of('forecast')).toHaveLength(8);
    expect(h.of('actual')).toHaveLength(4);
  });

  it('경계보다 5분 넘게 늦은 수집에서는 예측을 남기지 않고, 건너뛴 구간의 실제 값은 채워 쓴다', async () => {
    let asOf = NOW; // 15:20
    const h = memoryHistory();
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: h.port });
    await engine.start();
    engine.stop();
    asOf = NOW + 50 * MIN; // 16:10 → 경계 16:00에서 10분 지남
    await tick(engine);
    engine.stop();
    expect(h.of('forecast')).toEqual([]);
    // 15:00~15:30, 15:30~16:00 두 구간 × 인도장 4곳
    const starts = h.of('actual').map((r) => r.kind === 'actual' && r.bucketStart);
    expect(starts).toEqual([...Array(4).fill(Date.parse('2026-12-14T15:00:00+09:00')), ...Array(4).fill(Date.parse('2026-12-14T15:30:00+09:00'))]);
  });

  it('이력에서 최근 24시간 정확도를 계산해 예측에 싣고, 비교한 구간이 6개 미만이면 null(집계 중)이다', async () => {
    const S = Date.parse('2026-12-14T12:00:00+09:00');
    /** 구간 i(30분 간격): 1시간 전 예측 도착 10건 · 실제 12건. 구간 0만 정체 예고(25분) · 실제 평균 14분 */
    const pair = (i: number): HistoryRecord[] => {
      const bucketStart = S + i * 30 * MIN;
      return [
        { kind: 'forecast', t: bucketStart - 60 * MIN, gate: 'T1E', bucketStart, arrivals: 10, pickups: 9, waitMin: i === 0 ? 25 : 3, requiredCounters: 4, counters: 4 },
        { kind: 'actual', t: bucketStart + 30 * MIN, gate: 'T1E', bucketStart, arrivals: 12, delivered: 9, avgWaitMin: i === 0 ? 14 : 4 },
      ];
    };
    let stored: HistoryRecord[] = [0, 1, 2, 3, 4].flatMap(pair);
    const reads: [string, string, string | undefined][] = [];
    const h = memoryHistory();
    const port = {
      ...h.port,
      read: async (fromDay: string, toDay: string, kind?: HistoryRecord['kind']) => {
        reads.push([fromDay, toDay, kind]);
        return stored.filter((r) => !kind || r.kind === kind);
      },
    };
    let asOf = NOW;
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { history: port });
    await engine.start();
    engine.stop();
    await idle();
    // 어제(24시간 + 2시간 전의 날짜)부터 오늘까지, 예측 · 실제 기록만 읽는다
    expect(reads).toEqual([['20261213', '20261214', 'forecast'], ['20261213', '20261214', 'actual']]);
    engine.rebuild();
    expect(engine.snapshot!.forecast!.accuracy).toBeNull(); // 5구간뿐

    stored = [0, 1, 2, 3, 4, 5].flatMap(pair);
    asOf = NOW + 5 * MIN; // 같은 10분 칸 → 다시 계산하지 않는다
    await tick(engine);
    engine.stop();
    await idle();
    expect(reads).toHaveLength(2);
    asOf = NOW + 10 * MIN; // 15:30 → 다음 칸
    await tick(engine);
    engine.stop();
    await idle();
    expect(reads).toHaveLength(4);
    engine.rebuild();
    const a = engine.snapshot!.forecast!.accuracy!;
    // 도착: 구간마다 |10 − 12| = 2 → 12/72. 정체 예고 1건 중 1건 적중
    expect(a.n).toBe(6);
    expect(a.arrivalsWape.h1).toBeCloseTo(12 / 72, 10);
    expect(a).toMatchObject({ arrivalsWape: { h2: null }, jamForecast: 1, jamHit: 1, jamPrecision: 1, jamRecall: 1 });
    expect(Date.parse(a.to) - Date.parse(a.from)).toBe(24 * 60 * MIN);
  });

  it('이력을 읽을 수 없으면 정확도는 null이고 스냅샷은 계속 나간다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = memoryHistory();
    engine = makeEngine(fakeGateway(), undefined, { history: { ...h.port, read: async () => { throw new Error('EIO'); } } });
    await engine.start();
    await idle();
    engine.rebuild();
    expect(engine.snapshot!.forecast).not.toBeNull();
    expect(engine.snapshot!.forecast!.accuracy).toBeNull();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('[history] 예측 정확도'))).toBe(true);
    // 읽기 기능이 없는 저장소 · 저장소 없음도 null
    engine.stop();
    engine = makeEngine(fakeGateway(), undefined, { history: h.port });
    await engine.start();
    expect(engine.snapshot!.forecast!.accuracy).toBeNull();
  });

  it('이력 저장소가 없으면 아무 일도 하지 않는다', async () => {
    engine = makeEngine(fakeGateway());
    await engine.start();
    await engine.refreshInsight();
    expect(engine.snapshot).not.toBeNull();
  });
});

describe('Engine — 수집 이상 표시', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });
  /** 서버 시계 (수집 상태는 서버 시계로 잰다). 시작 시각은 Gateway 시각과 같게 둔다 */
  const WALL0 = NOW;
  /** 켜고 끌 수 있는 Gateway 장애 */
  function flakyGateway(asOf: () => number) {
    const g = fakeGateway({ asOf });
    const ok = g.billLocHist;
    const state = { down: false };
    g.billLocHist = async () => {
      if (state.down) throw new Error('Gateway 503 /v1/bond/bill-loc-hist');
      return ok();
    };
    return { g, state };
  }
  function memoryHistory() {
    const recs: HistoryRecord[] = [];
    const port: HistoryPort = { append: async (r) => void recs.push(r), prune: async () => 0 };
    return { recs, port, of: (k: HistoryRecord['kind']) => recs.filter((r) => r.kind === k) };
  }
  const idle = () => new Promise((r) => setTimeout(r, 0));

  it('수집이 실패해도 스냅샷은 계속 나가고, 마지막 성공이 주기의 3배보다 오래되면 stale과 인도장 예측의 stale을 표시한다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let wall = WALL0;
    vi.spyOn(Date, 'now').mockImplementation(() => wall);
    const { g, state } = flakyGateway(() => wall);
    engine = makeEngine(g, undefined, { pollMs: 60_000 });
    let emitted = 0;
    engine.on('snapshot', () => { emitted += 1; });
    await engine.start();
    engine.stop();
    expect(engine.snapshot!.collector).toMatchObject({ stale: false, staleMin: 0, lagSec: 0, error: null });
    expect(engine.snapshot!.forecast!.gates.every((x) => x.stale === undefined)).toBe(true);

    // 2분 뒤(주기의 2배): 수집은 실패했지만 아직 이상으로 보지 않는다
    state.down = true;
    wall = WALL0 + 2 * MIN;
    let before = emitted;
    await tick(engine);
    engine.stop();
    expect(emitted).toBeGreaterThan(before);
    expect(engine.snapshot!.collector).toMatchObject({ stale: false, staleMin: 2, lagSec: 120 });
    expect(engine.snapshot!.collector.error).toContain('Gateway 503');
    expect(engine.snapshot!.forecast!.gates.every((x) => x.stale === undefined)).toBe(true);
    // 에이전트용 자료는 수집이 한 번만 실패해도 낡은 것으로 본다 (기존 규칙)
    expect(engine.agentFeed()!.stale).toBe(true);

    // 7분 뒤: 420초 > 180초 → 이상. 스냅샷은 계속 나가고 asOf는 마지막 성공 시각(15:20)에서 7분 흘러간 15:27이다
    wall = WALL0 + 7 * MIN;
    before = emitted;
    await tick(engine);
    engine.stop();
    expect(emitted).toBeGreaterThan(before);
    const snap = engine.snapshot!;
    expect(snap.collector).toMatchObject({ stale: true, staleMin: 7, lagSec: 420, lastPollAt: new Date(WALL0).toISOString() });
    expect(Date.parse(snap.asOf)).toBe(NOW + 7 * MIN);
    expect(snap.forecast!.gates).toHaveLength(4);
    expect(snap.forecast!.gates.every((x) => x.stale === true)).toBe(true);
    expect(snap.forecast!.estimated).toBe(true);
    expect(engine.agentFeed()!.stale).toBe(true);

    // 수집이 돌아오면 표시가 사라진다
    state.down = false;
    wall = WALL0 + 8 * MIN;
    await tick(engine);
    engine.stop();
    expect(engine.snapshot!.collector).toMatchObject({ stale: false, staleMin: 0, lagSec: 0, error: null });
    expect(engine.snapshot!.forecast!.gates.every((x) => x.stale === undefined)).toBe(true);
    expect(engine.agentFeed()!.stale).toBe(false);
  });

  it('한 번도 수집에 성공하지 못했으면 처음부터 stale이고 멈춘 시간은 0분이다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { g, state } = flakyGateway(() => NOW);
    state.down = true;
    engine = makeEngine(g, undefined, { pollMs: 60_000 });
    await engine.start();
    expect(engine.snapshot).not.toBeNull();
    expect(engine.snapshot!.collector).toMatchObject({ stale: true, staleMin: 0, lagSec: 0, lastPollAt: null });
  });

  it('수집 이상인 동안은 구간 요약 · 예측 · 실제 기록을 이력에 쓰지 않고, 돌아온 첫 수집 때 쓴다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let wall = WALL0; // Gateway 시각 15:20과 같이 간다
    vi.spyOn(Date, 'now').mockImplementation(() => wall);
    const { g, state } = flakyGateway(() => wall);
    const h = memoryHistory();
    engine = makeEngine(g, undefined, { history: h.port, pollMs: 60_000 });
    await engine.start();
    engine.stop();
    await idle();
    expect(h.of('clusters')).toHaveLength(1);

    // 15:24 · 15:31 수집 실패 (4분 · 11분째). 15:31은 10분 칸과 30분 경계를 넘었지만 직전 자료라 쓰지 않는다
    state.down = true;
    for (const m of [4, 11]) {
      wall = WALL0 + m * MIN;
      await tick(engine);
      engine.stop();
      await idle();
    }
    expect(engine.snapshot!.collector).toMatchObject({ stale: true, staleMin: 11 });
    expect(h.of('clusters')).toHaveLength(1);
    expect(h.of('actual')).toEqual([]);
    expect(h.of('forecast')).toEqual([]);

    // 15:32 수집 성공 → 15:30 칸의 구간 요약 1건, 끝난 15:00~15:30 구간의 실제 값(인도장 4곳), 예측(경계에서 2분 뒤라 남긴다)
    state.down = false;
    wall = WALL0 + 12 * MIN;
    await tick(engine);
    engine.stop();
    await idle();
    expect(h.of('clusters')).toHaveLength(2);
    expect(h.of('clusters')[1]!.t).toBe(NOW + 12 * MIN);
    expect(h.of('actual').map((r) => r.kind === 'actual' && r.bucketStart)).toEqual(Array(4).fill(Date.parse('2026-12-14T15:00:00+09:00')));
    expect(h.of('forecast')).toHaveLength(8);
  });
});

describe('Engine — 에이전트 결과', () => {
  let engine: Engine | null = null;
  afterEach(() => {
    engine?.stop();
    engine = null;
    vi.restoreAllMocks();
  });
  const idle = () => new Promise((r) => setTimeout(r, 0));
  const result = (asOf: number, headline = '통물→T1 정체 추정'): AgentResult => ({
    runId: '20261214-152000', asOf: toIsoKst(asOf),
    report: { gate: ['T1 인도장 동 창구 6개 운영을 권합니다.'], hq: ['요청: 배차 간격 확인'] },
    analysis: {
      headline,
      findings: [{ clusterId: 't2g1', kind: 'current', cause: '배차 간격 확대(추정)', confidence: 0.7, evidence: [] }],
      actions: [{ owner: 'gate', text: '창구 6개 운영' }], requests: [], caveats: [],
    },
  });
  function memoryHistory() {
    const recs: HistoryRecord[] = [];
    const port: HistoryPort = { append: async (r) => void recs.push(r), prune: async () => 0 };
    return { recs, port, of: (k: HistoryRecord['kind']) => recs.filter((r) => r.kind === k) };
  }

  it('수집 전에는 받지 않는다 (기준 시각을 견줄 Gateway 시각을 모른다)', () => {
    engine = makeEngine(fakeGateway());
    expect(engine.acceptAgentResult(result(NOW))).toMatchObject({ ok: false, reason: 'not_ready' });
  });

  it('받으면 바로 스냅샷을 다시 만들어 에이전트 분석을 내보내고, 머리 문장을 이력에 1건 남긴다', async () => {
    const h = memoryHistory();
    engine = makeEngine(fakeGateway(), undefined, { history: h.port });
    await engine.start();
    engine.stop();
    await vi.waitFor(() => expect(engine!.snapshot!.insight?.source).toBe('rule'));
    await idle();
    const before = h.of('insight').length;
    const pushed: (Insight | null)[] = [];
    engine.on('snapshot', (s) => pushed.push(s.insight));

    const out = engine.acceptAgentResult(result(NOW, '통물→T1 정체 추정 · 문의 010-1234-5678'));
    expect(out.ok).toBe(true);
    expect(pushed).toHaveLength(1);
    const ins = engine.snapshot!.insight!;
    expect(ins).toMatchObject({ source: 'agents', generatedAt: toIsoKst(NOW), summary: 'T1 인도장 동 창구 6개 운영을 권합니다.' });
    expect(ins.agentRun).toMatchObject({ runId: '20261214-152000', hq: ['요청: 배차 간격 확인'] });
    expect(Math.abs(Date.parse(ins.agentRun!.receivedAt) - NOW)).toBeLessThan(5_000);
    await idle();
    const recs = h.of('insight').slice(before);
    expect(recs).toEqual([{ kind: 'insight', t: expect.any(Number), headline: expect.stringContaining('통물→T1 정체 추정'), source: 'agents' }]);
    expect(JSON.stringify(recs)).not.toContain('1234'); // 이력의 머리 문장은 기존 인사이트와 같이 가리기를 거친다
  });

  it('신선한 결과가 있는 동안은 수집 주기가 돌아도 에이전트 분석을 유지하고, 서버가 따로 인사이트를 만들지 않는다', async () => {
    let asOf = NOW;
    let made = 0;
    const gen = async (): Promise<Insight> => (made += 1, RULE_INSIGHT);
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { insight: gen });
    (engine as unknown as { cfg: { insightIntervalMs: number } }).cfg.insightIntervalMs = 0; // 주기마다 만들 차례가 되게
    await engine.start();
    engine.stop();
    await vi.waitFor(() => expect(made).toBe(1));
    await idle();
    engine.acceptAgentResult(result(NOW));
    asOf = NOW + 20 * MIN;
    await tick(engine);
    engine.stop();
    await idle();
    expect(engine.snapshot!.insight!.source).toBe('agents');
    expect(made).toBe(1);
  });

  it('받은 지 45분이 넘으면 기존 방식(규칙 · 직접 AI)으로 돌아간다', async () => {
    let asOf = NOW;
    let made = 0;
    const gen = async (): Promise<Insight> => (made += 1, RULE_INSIGHT);
    engine = makeEngine(fakeGateway({ asOf: () => asOf }), undefined, { insight: gen });
    await engine.start();
    engine.stop();
    await vi.waitFor(() => expect(made).toBe(1));
    await idle();
    engine.acceptAgentResult(result(NOW));
    expect(engine.snapshot!.insight!.source).toBe('agents');
    asOf = NOW + 46 * MIN;
    await tick(engine);
    engine.stop();
    expect(engine.snapshot!.insight!.source).toBe('rule'); // 갖고 있던 기존 인사이트로 바로 돌아간다
    await vi.waitFor(() => expect(made).toBe(2)); // 그리고 새로 만든다
  });

  it('기준 시각이 오래됐거나, 갖고 있는 것보다 옛 결과는 받지 않고 화면도 그대로 둔다', async () => {
    engine = makeEngine(fakeGateway());
    await engine.start();
    engine.stop();
    expect(engine.acceptAgentResult(result(NOW - 50 * MIN))).toMatchObject({ ok: false, reason: 'timing' });
    expect(engine.snapshot!.insight?.source).not.toBe('agents');
    expect(engine.acceptAgentResult(result(NOW - 5 * MIN, '새 결과')).ok).toBe(true);
    expect(engine.acceptAgentResult(result(NOW - 10 * MIN, '늦게 온 옛 결과'))).toMatchObject({ ok: false, reason: 'timing' });
    expect(engine.snapshot!.insight!.headline.title).toBe('새 결과');
  });
});
