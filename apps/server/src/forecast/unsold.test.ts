import { describe, expect, it } from 'vitest';
import { formatDbTime, type B00101HRow, type FlightRow, type GateCode, type SaleBillHeader } from '@ax/shared';
import { BillStore, current } from '../store.js';
import type { FlightLoadModel } from './nextday.js';
import type { LeadModel } from './pickup.js';
import { buildSalesModel, forecastUnsold, type SalesModel } from './unsold.js';

const NOW = Date.parse('2026-12-14T09:00:00+09:00');
const MIN = 60_000;

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});

interface BillOpts { gate?: GateCode | null; flightNo?: string; dep?: number | null; saleAt: number; arrivedAt?: number; canceledAt?: number }

/** 전시통물 빌 하나: 판매(00/02) → (있으면) 인도장 도착(02/31) */
function addBill(store: BillStore, billNo: string, o: BillOpts) {
  store.apply(row(billNo, o.saleAt, '00', '02'));
  const h: SaleBillHeader = {
    COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(o.saleAt, 14),
    DPTR_DTTM: o.dep == null ? null : formatDbTime(o.dep, 12), FLGT_NO: o.flightNo ?? 'KE001',
    DEST_NM: null, DLV_GATE_CD: o.gate === undefined ? 'T1E' : o.gate, BRDG_GATE_NO: null,
  };
  store.applyHeader(h);
  if (o.arrivedAt !== undefined) store.apply(row(billNo, o.arrivedAt, '02', '31'));
  if (o.canceledAt !== undefined) store.apply(row(billNo, o.canceledAt, '08', '02'));
}

const flight = (
  no: string, schd: number,
  o: { estm?: number; stat?: FlightRow['FLGT_STAT_CD']; tmnl?: FlightRow['TMNL_CD'] } = {},
): FlightRow => ({
  FLGT_NO: no, DPTR_DT: formatDbTime(schd, 8), SCHD_DPTR_DTTM: formatDbTime(schd, 12),
  ESTM_DPTR_DTTM: o.estm === undefined ? null : formatDbTime(o.estm, 12),
  TMNL_CD: o.tmnl ?? 'T1', BRDG_GATE_NO: null, FLGT_STAT_CD: o.stat ?? (o.estm === undefined ? 'SCH' : 'DLY'), DEST_NM: null,
});

/** 값(분) → 비율로 10분 간격 분포를 만든다. 예: { 150: 1 } = 전부 150~160분 구간 */
function binsOf(shares: Record<number, number>, length = 30): number[] {
  const bins = new Array<number>(length).fill(0);
  for (const [min, share] of Object.entries(shares)) bins[+min / 10] = share;
  return bins;
}
const NO_GATE_BINS = { T1E: [], T1W: [], CON: [], T2: [] } as Record<GateCode, number[]>;

describe('buildSalesModel', () => {
  const T0 = NOW - 600 * MIN;
  const s = new BillStore();
  // 출국 155분 전 판매 2건, 215분 전 판매 2건 (T1E 3건 · T2 1건)
  addBill(s, 'A', { saleAt: T0, dep: T0 + 155 * MIN, arrivedAt: T0 + 35 * MIN }); // 35분 뒤 도착
  addBill(s, 'B', { saleAt: T0, dep: T0 + 155 * MIN, arrivedAt: T0 + 48 * MIN }); // 48분 뒤 도착
  addBill(s, 'C', { saleAt: T0, dep: T0 + 215 * MIN }); // 도착하지 못함
  addBill(s, 'D', { saleAt: T0, dep: T0 + 215 * MIN, gate: 'T2', arrivedAt: T0 + 90 * MIN });
  // 표본에서 빠지는 것: 판매취소, 출국 시각 모름
  addBill(s, 'X', { saleAt: T0, dep: T0 + 100 * MIN, canceledAt: T0 + 5 * MIN });
  addBill(s, 'Y', { saleAt: T0, dep: null });
  const m = buildSalesModel(s);

  it('가정한 처리상태: 02/31은 인도장 도착(P13)', () => {
    expect(current(s.bills.get('A')!).stateId).toBe('P13');
  });

  it('출국 몇 분 전에 팔렸는지: 150분대 2/4, 210분대 2/4', () => {
    expect(m.sampled).toBe(4);
    expect(m.gapBins[15]).toBeCloseTo(0.5, 12);
    expect(m.gapBins[21]).toBeCloseTo(0.5, 12);
    expect(m.gapBins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('판매 뒤 인도장 도착까지: T1E 3건 중 30분대 1 · 40분대 1 · 미도착 1, T2는 90분대 1', () => {
    expect(m.toGateBins.T1E[3]).toBeCloseTo(1 / 3, 12);
    expect(m.toGateBins.T1E[4]).toBeCloseTo(1 / 3, 12);
    expect(m.toGateBins.T1E.reduce((a, b) => a + b, 0)).toBeCloseTo(2 / 3, 12); // 도착하지 못한 빌만큼 1보다 작다
    expect(m.toGateBins.T2[9]).toBeCloseTo(1, 12);
    expect(m.toGateBins.CON).toEqual([]);
  });

  it('표본이 없으면 빈 분포', () => {
    const e = buildSalesModel(new BillStore());
    expect(e).toEqual({ gapBins: [], toGateBins: NO_GATE_BINS, sampled: 0 });
  });
});

describe('forecastUnsold', () => {
  /*
   * 손계산 예제.
   * T1 편 KE001: 계획 출발 now+200분, 편당 평시 물량 10건, 인도장 비율 T1E 0.6 · T1W 0.4.
   * 평시 판매는 모두 출국 150~160분 전 → 판매 슬롯(10분) 가운데가 그 구간에 드는 것은 [now+40, now+50) 하나 (가운데 now+45, 출국 155분 전).
   *   → now+45분에 10건이 팔린다고 본다.
   * 도착: T1E는 판매 뒤 30분대 0.5 · 40분대 0.5 → now+45+35 = 80분(구간 2)에 10×0.6×0.5 = 3, now+45+45 = 90분(구간 3)에 3.
   *       T1W는 60분대 1 → now+45+65 = 110분(구간 3)에 10×0.4 = 4.
   * 수령: 선행시간 100분대 → 출국 − 100~110분 = now+90~100분(구간 3), 판매 + 15분(now+60분)보다 늦으므로 그대로 → T1E 6 · T1W 4.
   */
  const load: FlightLoadModel = {
    billsPerFlight: { T1: 10, CON: 0, T2: 0 },
    gateShare: { T1: { T1E: 0.6, T1W: 0.4 }, CON: {}, T2: {} },
    flightsSampled: 1,
  };
  const sales: SalesModel = {
    gapBins: binsOf({ 150: 1 }),
    toGateBins: { ...NO_GATE_BINS, T1E: binsOf({ 30: 0.5, 40: 0.5 }), T1W: binsOf({ 60: 1 }) },
    sampled: 100,
  };
  const lead: LeadModel = { bins: binsOf({ 100: 1 }), medianMin: 100, source: 'history' };
  const base = { load, sales, lead, now: NOW, horizonMin: 180, bucketMin: 30 };
  const KE001 = flight('KE001', NOW + 200 * MIN);

  it('편당 평시 물량 × 남은 판매 비율을 인도장 비율대로 나누어 도착 · 수령 구간에 넣는다', () => {
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [KE001] });
    expect(f.expectedSales).toBeCloseTo(10, 9);
    expect(f.arrivals.T1E.map((v) => +v.toFixed(6))).toEqual([0, 0, 3, 3, 0, 0]);
    expect(f.arrivals.T1W.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 4, 0, 0]);
    expect(f.pickups.T1E.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 6, 0, 0]);
    expect(f.pickups.T1W.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 4, 0, 0]);
    expect(f.arrivals.T2).toEqual([0, 0, 0, 0, 0, 0]);
    expect(f.pickups.CON).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('그 편의 빌이 이미 팔렸으면 그 빌들의 인도장 비율을 쓴다', () => {
    const s = new BillStore();
    for (let i = 0; i < 3; i++) addBill(s, `S${i}`, { saleAt: NOW - 30 * MIN, dep: NOW + 200 * MIN, gate: 'T1W' });
    // 기준 시각 뒤에 팔린 빌은 아직 모르는 것이므로 보지 않는다
    addBill(s, 'LATER', { saleAt: NOW + 5 * MIN, dep: NOW + 200 * MIN, gate: 'T1E' });
    const f = forecastUnsold({ ...base, store: s, flights: [KE001] });
    expect(f.pickups.T1W.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 10, 0, 0]);
    expect(f.pickups.T1E).toEqual([0, 0, 0, 0, 0, 0]);
    expect(f.arrivals.T1W.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 10, 0, 0]);
  });

  it('지연 편: 판매 시점은 계획 출발 기준, 수령은 변경 출발 기준(30분 밀림)', () => {
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [flight('KE001', NOW + 200 * MIN, { estm: NOW + 230 * MIN })] });
    expect(f.arrivals.T1E.map((v) => +v.toFixed(6))).toEqual([0, 0, 3, 3, 0, 0]); // 도착은 그대로
    expect(f.pickups.T1E.map((v) => +v.toFixed(6))).toEqual([0, 0, 0, 0, 6, 0]); // 230 − 100~110 = 120~130분 뒤 → 구간 4
  });

  it('판매 + 15분보다 일찍 올 수는 없다', () => {
    // 선행시간 170분대 → 출국 − 170~180분 = now+20~30분이지만 판매(now+45분) + 15분 = now+60분 → 구간 2
    const early: LeadModel = { bins: binsOf({ 170: 1 }), medianMin: 170, source: 'history' };
    const f = forecastUnsold({ ...base, lead: early, store: new BillStore(), flights: [KE001] });
    expect(f.pickups.T1E.map((v) => +v.toFixed(6))).toEqual([0, 0, 6, 0, 0, 0]);
  });

  it('결항 · 이미 출발한 편 · 판매가 끝난 편 · 평시 물량이 없는 터미널은 0', () => {
    const none = [0, 0, 0, 0, 0, 0];
    const cases: FlightRow[] = [
      flight('KE001', NOW + 200 * MIN, { stat: 'CNL' }),
      flight('KE002', NOW - 10 * MIN, { stat: 'DEP' }),
      flight('KE003', NOW + 100 * MIN), // 출국 150분 전을 이미 지났다
      flight('KE004', NOW + 200 * MIN, { tmnl: 'T2' }), // billsPerFlight.T2 = 0
    ];
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: cases });
    expect(f.expectedSales).toBe(0);
    expect(f.pickups.T1E).toEqual(none);
    expect(f.arrivals.T1E).toEqual(none);
  });

  it('예측 범위를 넘는 몫은 버린다', () => {
    // 출발 now+330분: 판매 now+175분(마지막 슬롯), 도착 now+210분 · 수령 now+220분 → 범위(180분) 밖
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [flight('KE009', NOW + 330 * MIN)] });
    expect(f.expectedSales).toBeCloseTo(10, 9);
    expect(f.arrivals.T1E).toEqual([0, 0, 0, 0, 0, 0]);
    expect(f.pickups.T1E).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('평시 판매 분포가 없으면 아무것도 더하지 않는다', () => {
    const f = forecastUnsold({ ...base, sales: { gapBins: [], toGateBins: NO_GATE_BINS, sampled: 0 }, store: new BillStore(), flights: [KE001] });
    expect(f.expectedSales).toBe(0);
  });
});
