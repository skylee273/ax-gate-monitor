import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type Insight, type Page, type SaleBillHeader, type Settings, type VocRow,
} from '@ax/shared';
import { Engine } from './engine.js';
import type { GatewayClient } from './gateway.js';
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
function fakeGateway(opts: { flightsFail?: boolean } = {}) {
  const calls: string[] = [];
  const page = <T,>(items: T[]): Page<T> => ({ items, nextCursor: 'c', hasMore: false, asOf: toIsoKst(NOW) });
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

function makeEngine(gateway: GatewayClient, settings: () => Settings = () => DEFAULT_SETTINGS) {
  return new Engine({
    gateway, baselineGateway: null, mode: 'gateway', pollMs: 3_600_000, backfillFrom: formatDbTime(NOW - 9 * 60 * MIN),
    settings: { get: settings } as unknown as SettingsStore,
    insight: { generate: async () => RULE_INSIGHT } as unknown as InsightService,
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
