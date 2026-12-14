import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type Insight, type Page, type SaleBillHeader, type Settings, type VocRow,
} from '@ax/shared';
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
  FLGT_NO: 'AA101', DEST_NM: '도쿄', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30',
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

type HistoryPort = Pick<HistoryStore, 'append' | 'prune'>;
function makeEngine(
  gateway: GatewayClient, settings: () => Settings = () => DEFAULT_SETTINGS,
  extra: { history?: HistoryPort; historyKeepDays?: number; insight?: () => Promise<Insight> } = {},
) {
  return new Engine({
    history: extra.history, historyKeepDays: extra.historyKeepDays,
    gateway, baselineGateway: null, mode: 'gateway', pollMs: 3_600_000, backfillFrom: formatDbTime(NOW - 9 * 60 * MIN),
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

  it('이력 저장소가 없으면 아무 일도 하지 않는다', async () => {
    engine = makeEngine(fakeGateway());
    await engine.start();
    await engine.refreshInsight();
    expect(engine.snapshot).not.toBeNull();
  });
});
