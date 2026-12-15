import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, GATE_CLUSTER, formatDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type GateCode, type SaleBillHeader, type Settings,
} from '@ax/shared';
import { flightsAsOf, scheduleFor, simulateDay } from '../../../mock-gateway/src/sim.js';
import { BillStore, current } from '../store.js';
import { buildForecast, buildForecastModels, waitLevel, type ForecastModels } from './index.js';

const MIN = 60_000;
const DAY = Date.parse('2026-12-14T00:00:00+09:00');
/** 기준 시각 15:20 */
const NOW = DAY + (15 * 60 + 20) * MIN;
const GATE_CODES: GateCode[] = ['T1E', 'T1W', 'CON', 'T2'];

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string, flight: string, dep: number, saleAt: number): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(saleAt, 14), DPTR_DTTM: formatDbTime(dep, 12),
  FLGT_NO: flight, DEST_NM: '도쿄', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
});
const flight = (no: string, schd: number, estm: number | null): FlightRow => ({
  FLGT_NO: no, DPTR_DT: formatDbTime(schd, 8), SCHD_DPTR_DTTM: formatDbTime(schd, 12), ESTM_DPTR_DTTM: estm === null ? null : formatDbTime(estm, 12),
  TMNL_CD: 'T1', BRDG_GATE_NO: null, FLGT_STAT_CD: estm === null ? 'SCH' : 'DLY', DEST_NM: '도쿄',
});
const withGate = (gate: GateCode, ops: Settings['gates'][GateCode]): Settings => ({ ...DEFAULT_SETTINGS, gates: { ...DEFAULT_SETTINGS.gates, [gate]: ops } });

describe('waitLevel', () => {
  it('목표 이하 ok · 목표의 2배 이하 warn · 그보다 크면 jam (경계 포함)', () => {
    expect(waitLevel(0, 10)).toBe('ok');
    expect(waitLevel(10, 10)).toBe('ok');
    expect(waitLevel(10.1, 10)).toBe('warn');
    expect(waitLevel(20, 10)).toBe('warn');
    expect(waitLevel(20.1, 10)).toBe('jam');
  });
});

describe('buildForecast — 손으로 계산한 예제', () => {
  /*
   * T1E, 창구 1개 × 시간당 40건 → 30분 구간 처리량 20건, 분당 2/3건. 목표 대기 10분.
   * 선행시간은 모두 30분대(분포의 30~40분 구간에 전부 → 가운데 35분), 처리상태별 평시 처리시간은 모두 20분으로 둔다
   * (같은 시각대 표본 · 배차 모델이 없어 중앙값 한 점으로 계산되는 경우).
   *
   * AA편 30건: 출국 now+45분 → 오는 시각 now+10분 → 구간 0. 물건은 5분 전부터 운송(P12) 중 → 남은 15분 → 도착 구간 0.
   * BB편 50건: 헤더 출국 now+40분이지만 운항 정보는 now+100분으로 지연 → 오는 시각 now+65분 → 구간 2.
   *            물건은 60분 전 판매(P01)에 머물러 있음 → 남은 0 + 뒤 6개 상태 × 20분 = 120분 → 도착 구간 4.
   *
   * 구간 0: 수요 30, 처리 20, 잔량 10, 대기 10 ÷ (2/3) = 15분(warn), 필요 창구 ceil(30 ÷ (40 × 40/60 = 26.67)) = 2
   * 구간 1: 수요 0, 잔량 10 처리, 잔량 0, 대기 0(ok), 필요 창구 1
   * 구간 2: 수요 50, 처리 20, 잔량 30, 대기 45분(jam), 필요 창구 ceil(50 ÷ 26.67) = 2
   * 구간 3: 잔량 30 중 20 처리, 잔량 10, 대기 15분(warn), 필요 창구 ceil(30 ÷ 26.67) = 2
   * 구간 4: 잔량 10 처리, 잔량 0, 필요 창구 1
   * 구간 5: 0
   */
  const store = new BillStore();
  for (let i = 0; i < 30; i++) {
    store.apply(row(`A${i}`, NOW - 60 * MIN, '00', '02'));
    store.apply(row(`A${i}`, NOW - 5 * MIN, '02', '23'));
    store.applyHeader(header(`A${i}`, 'AA101', NOW + 45 * MIN, NOW - 60 * MIN));
  }
  for (let i = 0; i < 50; i++) {
    store.apply(row(`B${i}`, NOW - 60 * MIN, '00', '02'));
    store.applyHeader(header(`B${i}`, 'BB202', NOW + 40 * MIN, NOW - 60 * MIN));
  }
  const models: ForecastModels = {
    remaining: { medianMin: () => 20, stay: () => null, viaCenterShare: () => null, dispatch: () => null },
    lead: { bins: [0, 0, 0, 1], medianMin: 30, source: 'history' },
    load: { billsPerFlight: { T1: 0, CON: 0, T2: 0 }, gateShare: { T1: {}, CON: {}, T2: {} }, flightsSampled: 0 },
    sales: { rateBins: [], kinds: [], gapBins: { T1: [], CON: [], T2: [] }, sampled: 0 },
  };
  const flightsToday = [flight('AA101', NOW + 45 * MIN, null), flight('BB202', NOW + 40 * MIN, NOW + 100 * MIN)];
  const f = buildForecast({
    store, baseline: null, flightsToday, flightsTomorrow: null, baselineFlights: null,
    settings: withGate('T1E', { counters: 1, perCounterPerHour: 40 }), now: NOW, models,
  });
  const g = f.gates.find((x) => x.gate === 'T1E')!;

  it('예제 빌의 처리상태가 가정한 대로다', () => {
    expect(current(store.bills.get('A0')!).stateId).toBe('P12');
    expect(current(store.bills.get('B0')!).stateId).toBe('P01');
  });

  it('구간별 수요 · 잔량 · 대기 · 필요 창구 · 등급', () => {
    expect(g.today.map((b) => b.pickups)).toEqual([30, 0, 50, 0, 0, 0]);
    expect(g.today.map((b) => b.arrivals)).toEqual([30, 0, 0, 0, 50, 0]);
    expect(g.today.map((b) => b.backlog)).toEqual([10, 0, 30, 10, 0, 0]);
    expect(g.today.map((b) => b.waitMin)).toEqual([15, 0, 45, 15, 0, 0]);
    expect(g.today.map((b) => b.requiredCounters)).toEqual([2, 1, 2, 2, 1, 1]);
    expect(g.today.map((b) => b.level)).toEqual(['warn', 'ok', 'jam', 'warn', 'ok', 'ok']);
    expect(g.today.map((b) => b.start)).toEqual([0, 30, 60, 90, 120, 150].map((m) => toIsoKst(NOW + m * MIN)));
  });

  it('peak는 대기가 가장 긴 구간', () => {
    expect(g.peak).toEqual({ start: toIsoKst(NOW + 60 * MIN), waitMin: 45, requiredCounters: 2, level: 'jam' });
    expect(g.backlogNow).toBe(0);
    expect(g).toMatchObject({ clusterId: 'gT1E', counters: 1, perCounterPerHour: 40 });
  });

  it('수요가 큰 편: 변경 출발시각(ISO, KST)과 지연 여부', () => {
    expect(g.drivers).toEqual([
      { flightNo: 'BB202', depTime: toIsoKst(NOW + 100 * MIN), delayed: true, count: 50 },
      { flightNo: 'AA101', depTime: toIsoKst(NOW + 45 * MIN), delayed: false, count: 30 },
    ]);
  });

  it('수요가 없는 인도장은 전부 ok이고 peak가 없다', () => {
    const t2 = f.gates.find((x) => x.gate === 'T2')!;
    expect(t2.today.every((b) => b.level === 'ok' && b.waitMin === 0)).toBe(true);
    expect(t2.peak).toBeNull();
  });

  it('추정임과 근거를 드러낸다', () => {
    expect(f).toMatchObject({
      generatedAt: toIsoKst(NOW), estimated: true, bucketMin: 30, horizonMin: 180, targetWaitMin: 10,
      leadSource: 'history', flightsMissing: false, arrivalBasis: { unknownGate: 0, fallbackUsed: 0 },
    });
    expect(f.caveats.length).toBeGreaterThan(0);
  });

  it('다음 날 운항 정보가 없으면 tomorrow는 null · 인도장별 tomorrow는 빈 배열', () => {
    expect(f.tomorrow).toBeNull();
    expect(f.gates.every((x) => x.tomorrow.length === 0)).toBe(true);
  });

  it('운항 정보를 못 받았으면 flightsMissing이고 헤더의 출국 시각만 쓴다', () => {
    const m = buildForecast({
      store, baseline: null, flightsToday: null, flightsTomorrow: null, baselineFlights: null,
      settings: withGate('T1E', { counters: 1, perCounterPerHour: 40 }), now: NOW, models,
    });
    expect(m.flightsMissing).toBe(true);
    // BB편도 헤더 출국(now+40분) 기준 → 오는 시각 now+5분 → 구간 0에 80건
    expect(m.gates.find((x) => x.gate === 'T1E')!.today.map((b) => b.pickups)).toEqual([80, 0, 0, 0, 0, 0]);
    expect(m.caveats.some((c) => c.includes('운항'))).toBe(true);
  });

  it('아직 팔리지 않은 물량(평시 판매 속도를 운항편에 나눔)을 도착 · 수령에 더한다', () => {
    /*
     * 평시 판매 속도: 10분에 10건, 모두 전시통물(통물 경유). T1 편은 출국 150~160분 전에만 팔린다.
     * CC편(T1, 계획 출발 now+200분, 아직 한 건도 안 팔림, T1 인도장 비율 T1E 1):
     *   판매 슬롯 가운데가 출국 150~160분 전인 것은 [now+40, now+50) 하나 → now+45분에 10건 판매로 본다
     *   (다른 슬롯은 그 시점에 팔 수 있는 편이 없어 팔리지 않는다고 본다. AA · BB편은 그 시점을 이미 지남).
     * 처리상태별 평시 처리시간을 모두 5분으로 두면
     *   도착: AA(운송 5분째) → 남은 0분 → 구간 0에 30. BB(판매 상태 60분째) → 뒤 6개 상태 × 5분 = 30분 뒤 → 구간 1에 50.
     *         CC → 판매 now+45분 + 7개 상태 × 5분 = now+80분 → 구간 2에 +10.
     *   수령: 선행시간 30분대(35분) → CC는 now+165분 → 구간 5에 +10.
     * 구간 5: 수요 10, 처리량 20 → 잔량 0, 대기 0.
     */
    const bins = (i: number) => { const b = new Array<number>(i + 1).fill(0); b[i] = 1; return b; };
    const withSales: ForecastModels = {
      ...models,
      remaining: { ...models.remaining, medianMin: () => 5 },
      load: { billsPerFlight: { T1: 10, CON: 0, T2: 0 }, gateShare: { T1: { T1E: 1 }, CON: {}, T2: {} }, flightsSampled: 1 },
      sales: {
        rateBins: new Array<number>(144).fill(10),
        kinds: [{ saleType: '전시통물', route: 'viaCenter', share: 1 }],
        gapBins: { T1: [bins(15)], CON: [[]], T2: [[]] },
        sampled: 100,
      },
    };
    const u = buildForecast({
      store, baseline: null, flightsToday: [...flightsToday, flight('CC303', NOW + 200 * MIN, null)], flightsTomorrow: null, baselineFlights: null,
      settings: withGate('T1E', { counters: 1, perCounterPerHour: 40 }), now: NOW, models: withSales,
    });
    const t1e = u.gates.find((x) => x.gate === 'T1E')!;
    expect(t1e.today.map((b) => b.arrivals)).toEqual([30, 50, 10, 0, 0, 0]);
    expect(t1e.today.map((b) => b.pickups)).toEqual([30, 0, 50, 0, 0, 10]);
    expect(t1e.today.map((b) => b.backlog)).toEqual([10, 0, 30, 10, 0, 0]);
    expect(u.caveats.some((c) => c.includes('아직 팔리지 않은 물량') && c.includes('추정'))).toBe(true);
    // 근거 편(drivers)은 이미 팔린 빌만 센다
    expect(t1e.drivers.map((d) => d.flightNo)).toEqual(['BB202', 'AA101']);
  });

  it('평시 판매 패턴이나 운항 정보가 없으면 아직 팔리지 않은 물량을 넣지 못했다고 밝힌다', () => {
    expect(f.caveats.some((c) => c.includes('아직 팔리지 않은 물량') && c.includes('넣지 못'))).toBe(true);
  });

  it('평시 기준선 없이 모델을 만들면 선행시간 출처는 default', () => {
    const built = buildForecastModels({ store, baseline: null, baselineFlights: null, flightsToday, settings: DEFAULT_SETTINGS, now: NOW });
    expect(built.lead.source).toBe('default');
    const d = buildForecast({ store, baseline: null, flightsToday, flightsTomorrow: null, baselineFlights: null, settings: DEFAULT_SETTINGS, now: NOW });
    expect(d.leadSource).toBe('default');
  });
});

describe('buildForecast — 시뮬레이터 하루치, 15:20 시점', () => {
  const live = simulateDay(DAY);
  const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
  // 15:20까지 Gateway로 받을 수 있는 것만 넣는다
  const store = new BillStore();
  for (const e of live.events) if (e.t <= NOW) store.apply(e.row);
  for (const no of store.pendingHeaders()) store.applyHeader(live.headers.get(no)!);
  const baseline = new BillStore();
  for (const e of normal.events) baseline.apply(e.row);
  for (const no of baseline.pendingHeaders()) baseline.applyHeader(normal.headers.get(no)!);
  const input = {
    store, baseline,
    flightsToday: flightsAsOf(live.flights, NOW),
    flightsTomorrow: flightsAsOf(scheduleFor(DAY + 24 * 60 * MIN), NOW),
    baselineFlights: flightsAsOf(normal.flights, NOW, { noDelay: true }),
    now: NOW,
  };
  const f = buildForecast({ ...input, settings: DEFAULT_SETTINGS });
  const sumWait = (x: typeof f) => x.gates.reduce((a, g) => a + g.today.reduce((s, b) => s + b.waitMin, 0), 0);

  it('인도장 4곳 · 구간 6개', () => {
    expect(f.gates.map((g) => g.gate)).toEqual(GATE_CODES);
    for (const g of f.gates) {
      expect(g.clusterId).toBe(GATE_CLUSTER[g.gate]);
      expect(g.today).toHaveLength(6);
      expect(g.today[0].start).toBe('2026-12-14T15:20:00+09:00');
      expect(g.today[5].start).toBe('2026-12-14T17:50:00+09:00');
    }
  });

  it('값이 음수 · NaN이 아니다', () => {
    const nums: number[] = [];
    for (const g of f.gates) {
      nums.push(g.backlogNow, g.counters, g.perCounterPerHour);
      for (const b of g.today) nums.push(b.arrivals, b.pickups, b.backlog, b.waitMin, b.requiredCounters);
      for (const d of g.drivers) nums.push(d.count);
      for (const h of g.tomorrow) nums.push(h.hour, h.pickups, h.requiredCounters, h.waitMin);
      if (g.peak) nums.push(g.peak.waitMin, g.peak.requiredCounters);
    }
    expect(nums.length).toBeGreaterThan(100);
    for (const v of nums) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    for (const g of f.gates) for (const b of g.today) expect(b.requiredCounters).toBeGreaterThanOrEqual(1);
  });

  it('도착 · 수령 수요가 실제로 잡힌다', () => {
    const total = (k: 'arrivals' | 'pickups') => f.gates.reduce((a, g) => a + g.today.reduce((s, b) => s + b[k], 0), 0);
    expect(total('arrivals')).toBeGreaterThan(100);
    expect(total('pickups')).toBeGreaterThan(100);
  });

  it('평시 이력으로 선행시간을 구하고, 다음 날은 24시간대 · 확정 물량 비율을 낸다', () => {
    expect(f.leadSource).toBe('history');
    expect(f.flightsMissing).toBe(false);
    expect(f.tomorrow?.date).toBe('20261215');
    expect(f.tomorrow!.knownShare).toBeGreaterThanOrEqual(0);
    expect(f.tomorrow!.knownShare).toBeLessThanOrEqual(1);
    for (const g of f.gates) expect(g.tomorrow.map((h) => h.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(f.gates.reduce((a, g) => a + g.tomorrow.reduce((s, h) => s + h.pickups, 0), 0)).toBeGreaterThan(100);
  });

  it('peak는 today에서 대기가 가장 긴 구간이고, 전부 ok면 null', () => {
    for (const g of f.gates) {
      const max = Math.max(...g.today.map((b) => b.waitMin));
      if (g.today.every((b) => b.level === 'ok')) expect(g.peak).toBeNull();
      else expect(g.peak?.waitMin).toBe(max);
    }
  });

  it('창구 수 설정을 늘리면 waitMin 합이 줄어든다', () => {
    const gatesWith = (counters: number) =>
      Object.fromEntries(GATE_CODES.map((g) => [g, { counters, perCounterPerHour: 40 }])) as Settings['gates'];
    const few = buildForecast({ ...input, settings: { ...DEFAULT_SETTINGS, gates: gatesWith(1) } });
    const many = buildForecast({ ...input, settings: { ...DEFAULT_SETTINGS, gates: gatesWith(8) } });
    expect(sumWait(few)).toBeGreaterThan(0);
    expect(sumWait(many)).toBeLessThan(sumWait(few));
  });

  it('미리 만든 모델을 넘겨도 결과가 같다 (엔진의 재사용 경로)', () => {
    const models = buildForecastModels({ store, baseline, baselineFlights: input.baselineFlights, flightsToday: input.flightsToday, settings: DEFAULT_SETTINGS, now: NOW });
    expect(buildForecast({ ...input, settings: DEFAULT_SETTINGS, models })).toEqual(f);
  });
});
