import { describe, expect, it } from 'vitest';
import { formatDbTime, type B00101HRow, type FlightRow, type GateCode, type SaleBillHeader } from '@ax/shared';
import { BillStore, current } from '../store.js';
import type { LeadModel } from './pickup.js';
import { buildSalesModel, forecastUnsold, type SalesModel } from './unsold.js';

const NOW = Date.parse('2026-12-14T09:00:00+09:00');
const MIN = 60_000;

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});

interface BillOpts { gate?: GateCode | null; flightNo?: string; dep?: number | null; saleAt: number; arrivedAt?: number; canceledAt?: number }

/** 전시통물 경로(통물 경유뿐)의 kinds 순번: 대면 직행 · 대면 경유 · 전시점 직행 · 전시점 경유 · 전시통물 경유 */
const K_CENTER = 4;

/** 전시통물 빌 하나: 판매(00/02) → (있으면) 인도장 도착(02/31) */
function addBill(store: BillStore, billNo: string, o: BillOpts) {
  store.apply(row(billNo, o.saleAt, '00', '02'));
  const h: SaleBillHeader = {
    COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(o.saleAt, 14),
    DPTR_DTTM: o.dep == null ? null : formatDbTime(o.dep, 12), FLGT_NO: o.flightNo ?? 'KE001',
    DEST_NM: null, DLV_GATE_CD: o.gate === undefined ? 'T1E' : o.gate, BRDG_GATE_NO: null, DLV_CUST_NO: null,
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
const EMPTY: SalesModel = { rateBins: [], kinds: [], gapBins: { T1: [], CON: [], T2: [] }, sampled: 0 };

describe('buildSalesModel', () => {
  /*
   * 손계산. 평시 운항편: T1 3편(KE001 · KE002 · KE003, KE003은 빌 없음), T2 1편(DL001), 결항 1편(KE999).
   * 05:00에 전시통물 4건 판매: KE001(출국 155분 뒤) 2건, KE002(215분 뒤) 1건, DL001(215분 뒤) 1건.
   *  - 판매 속도: 05:00~05:10 칸(30번째)에 4건 → 앞뒤 30분과 평균하면 27~33번째 칸이 4 ÷ 7
   *  - 종류: 전시통물 · 통물 경유 4/4
   *  - T1 편 하나가 출국 150분대 전에 판 건수 = 2건 ÷ 3편, 210분대 = 1건 ÷ 3편. T2는 210분대 1건 ÷ 1편
   */
  const T0 = Date.parse('2026-12-14T05:00:00+09:00');
  const s = new BillStore();
  addBill(s, 'A', { saleAt: T0, dep: T0 + 155 * MIN });
  addBill(s, 'B', { saleAt: T0, dep: T0 + 155 * MIN });
  addBill(s, 'C', { saleAt: T0, dep: T0 + 215 * MIN, flightNo: 'KE002' });
  addBill(s, 'D', { saleAt: T0, dep: T0 + 215 * MIN, flightNo: 'DL001', gate: 'T2' });
  // 표본에서 빠지는 것: 판매취소, 출국 시각 모름, 평시 운항편에 없는 편, 결항 편, 아직 경로가 갈리지 않은 대면 빌
  addBill(s, 'X', { saleAt: T0, dep: T0 + 100 * MIN, canceledAt: T0 + 5 * MIN });
  addBill(s, 'Y', { saleAt: T0, dep: null });
  addBill(s, 'Z', { saleAt: T0, dep: T0 + 155 * MIN, flightNo: 'OZ777' });
  addBill(s, 'W', { saleAt: T0, dep: T0 + 155 * MIN, flightNo: 'KE999' });
  s.apply(row('FACE', T0, '00', '00'));
  s.applyHeader({
    COMP_CD: '01', STOR_CD: '11', BILL_NO: 'FACE', SALE_TYPE_CD: '1', SALE_DTTM: formatDbTime(T0, 14),
    DPTR_DTTM: formatDbTime(T0 + 155 * MIN, 12), FLGT_NO: 'KE001', DEST_NM: null, DLV_GATE_CD: 'T1E', BRDG_GATE_NO: null, DLV_CUST_NO: null,
  });
  const flights = [
    flight('KE001', T0 + 155 * MIN), flight('KE002', T0 + 215 * MIN), flight('KE003', T0 + 300 * MIN),
    flight('DL001', T0 + 215 * MIN, { tmnl: 'T2' }), flight('KE999', T0 + 155 * MIN, { stat: 'CNL' }),
  ];
  const m = buildSalesModel(s, flights);

  it('가정한 처리상태: 00/02는 전시통물 판매(P01), 00/00은 대면 판매(P01)', () => {
    expect(current(s.bills.get('A')!).stateId).toBe('P01');
    expect(s.bills.get('A')!.saleType).toBe('전시통물');
    expect(s.bills.get('FACE')!.saleType).toBe('대면');
  });

  it('판매 속도: 판매가 있던 칸과 앞뒤 30분 칸의 평균', () => {
    expect(m.sampled).toBe(4);
    expect(m.rateBins).toHaveLength(144);
    for (let i = 27; i <= 33; i++) expect(m.rateBins[i]).toBeCloseTo(4 / 7, 12);
    expect(m.rateBins[26]).toBe(0);
    expect(m.rateBins[34]).toBe(0);
  });

  it('종류(판매형태 · 경로) 비율: 표준 경로 순서, 합 1', () => {
    expect(m.kinds.map((k) => `${k.saleType}/${k.route}`)).toEqual(['대면/direct', '대면/viaCenter', '전시점/direct', '전시점/viaCenter', '전시통물/viaCenter']);
    expect(m.kinds.map((k) => k.share)).toEqual([0, 0, 0, 0, 1]);
  });

  it('터미널 편 하나가 출국 몇 분 전에 판 건수', () => {
    expect(m.gapBins.T1[K_CENTER][15]).toBeCloseTo(2 / 3, 12);
    expect(m.gapBins.T1[K_CENTER][21]).toBeCloseTo(1 / 3, 12);
    expect(m.gapBins.T2[K_CENTER][21]).toBeCloseTo(1, 12);
    expect(m.gapBins.CON[K_CENTER]).toEqual([]);
    expect(m.gapBins.T1[0]).toEqual([]); // 대면 직행 표본 없음
  });

  it('표본이나 평시 운항편이 없으면 빈 모델', () => {
    expect(buildSalesModel(new BillStore(), flights)).toEqual(EMPTY);
    expect(buildSalesModel(s, [])).toEqual(EMPTY);
  });
});

describe('forecastUnsold', () => {
  /*
   * 손계산 예제. 기준 시각 09:00.
   * 평시 판매 속도: 10분에 12건. 종류: 대면 직행 0.25 · 전시통물 통물 경유 0.75.
   * T1 편은 두 종류 모두 출국 150~160분 전에만 팔린다. T1 인도장 비율 T1E 0.6 · T1W 0.4.
   * T1 편 KE001: 계획 출발 now+200분 → 판매 슬롯(10분) 가운데가 출국 150분대 전인 것은 [now+40, now+50) 하나 (가운데 now+45, 155분 전).
   *   그 슬롯의 12건(대면 직행 3 · 전시통물 9)이 모두 KE001로 간다. 다른 슬롯은 팔 수 있는 편이 없어 0.
   *   판매(inflow): now+45분에 대면 직행 T1E 1.8 · T1W 1.2, 전시통물 T1E 5.4 · T1W 3.6
   * 수령: 선행시간 100분대(가운데 105분) → 출국 − 105분 = now+95분(구간 3), 판매 + 15분(now+60분)보다 늦으므로 그대로 → T1E 7.2 · T1W 4.8.
   */
  const load = { gateShare: { T1: { T1E: 0.6, T1W: 0.4 }, CON: {}, T2: { T2: 1 } } };
  const sales: SalesModel = {
    rateBins: new Array<number>(144).fill(12),
    kinds: [{ saleType: '대면', route: 'direct', share: 0.25 }, { saleType: '전시통물', route: 'viaCenter', share: 0.75 }],
    gapBins: { T1: [binsOf({ 150: 1 }), binsOf({ 150: 1 })], CON: [[], []], T2: [[], binsOf({ 150: 3 })] },
    sampled: 100,
  };
  const lead: LeadModel = { bins: binsOf({ 100: 1 }), medianMin: 100, source: 'history' };
  const base = { load, sales, lead, now: NOW, horizonMin: 180, bucketMin: 30 };
  const KE001 = flight('KE001', NOW + 200 * MIN);
  const r6 = (v: number[]) => v.map((x) => +x.toFixed(6));
  const inflowOf = (f: ReturnType<typeof forecastUnsold>) =>
    f.inflow.map((x) => `${(x.at - NOW) / MIN}분 ${x.saleType}/${x.route} ${x.gate} ${+x.amount.toFixed(6)}`).sort();

  it('평시 판매 속도 × 종류 비율을 팔 수 있는 편에 나누고, 인도장 비율대로 판매(inflow) · 수령 구간에 넣는다', () => {
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [KE001] });
    expect(f.expectedSales).toBeCloseTo(12, 9);
    expect(inflowOf(f)).toEqual([
      '45분 대면/direct T1E 1.8', '45분 대면/direct T1W 1.2', '45분 전시통물/viaCenter T1E 5.4', '45분 전시통물/viaCenter T1W 3.6',
    ]);
    expect(r6(f.pickups.T1E)).toEqual([0, 0, 0, 7.2, 0, 0]);
    expect(r6(f.pickups.T1W)).toEqual([0, 0, 0, 4.8, 0, 0]);
    expect(f.pickups.CON).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('같은 때 팔 수 있는 편이 여럿이면 평시 편당 판매 건수의 비율대로 나눈다 (합은 판매 속도 그대로)', () => {
    // T2 편 DL002도 now+200분 출발. 대면 직행은 T2에 팔리지 않으므로 3건 모두 KE001.
    // 전시통물 9건은 KE001 : DL002 = 1 : 3 → 2.25 · 6.75
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [KE001, flight('DL002', NOW + 200 * MIN, { tmnl: 'T2' })] });
    expect(f.expectedSales).toBeCloseTo(12, 9);
    expect(r6(f.pickups.T1E)).toEqual([0, 0, 0, +((3 + 2.25) * 0.6).toFixed(6), 0, 0]); // 3.15
    expect(r6(f.pickups.T1W)).toEqual([0, 0, 0, 2.1, 0, 0]);
    expect(r6(f.pickups.T2)).toEqual([0, 0, 0, 6.75, 0, 0]);
    expect(inflowOf(f)).toContain('45분 전시통물/viaCenter T2 6.75');
  });

  it('그 편의 빌이 이미 팔렸으면 그 빌들의 인도장 비율을 쓴다', () => {
    const s = new BillStore();
    for (let i = 0; i < 3; i++) addBill(s, `S${i}`, { saleAt: NOW - 30 * MIN, dep: NOW + 200 * MIN, gate: 'T1W' });
    // 기준 시각 뒤에 팔린 빌은 아직 모르는 것이므로 보지 않는다
    addBill(s, 'LATER', { saleAt: NOW + 5 * MIN, dep: NOW + 200 * MIN, gate: 'T1E' });
    const f = forecastUnsold({ ...base, store: s, flights: [KE001] });
    expect(r6(f.pickups.T1W)).toEqual([0, 0, 0, 12, 0, 0]);
    expect(f.pickups.T1E).toEqual([0, 0, 0, 0, 0, 0]);
    expect(inflowOf(f)).toEqual(['45분 대면/direct T1W 3', '45분 전시통물/viaCenter T1W 9']);
  });

  it('지연 편: 판매 시점은 계획 출발 기준, 수령은 변경 출발 기준(30분 밀림)', () => {
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [flight('KE001', NOW + 200 * MIN, { estm: NOW + 230 * MIN })] });
    expect(inflowOf(f)[0]).toBe('45분 대면/direct T1E 1.8'); // 판매는 그대로
    expect(r6(f.pickups.T1E)).toEqual([0, 0, 0, 0, 7.2, 0]); // 230 − 105 = 125분 뒤 → 구간 4
  });

  it('30분 경계에 맞춘 구간 (startAt, 결정 #33): 수령 구간은 startAt부터 자르고 startAt + horizonMin 뒤는 버린다', () => {
    // 지금 NOW+10분, 첫 구간 시작 NOW. KE001(NOW+200분) 수령 NOW+95분 → 경계 기준 95분 → 구간 3 (지금 기준이면 85분 → 구간 2)
    const now = NOW + 10 * MIN;
    const aligned = forecastUnsold({ ...base, now, startAt: NOW, store: new BillStore(), flights: [KE001] });
    expect(r6(aligned.pickups.T1E)).toEqual([0, 0, 0, 7.2, 0, 0]);
    const plain = forecastUnsold({ ...base, now, store: new BillStore(), flights: [KE001] });
    expect(r6(plain.pickups.T1E)).toEqual([0, 0, 7.2, 0, 0, 0]);
    // KE290(NOW+290분): 판매 NOW+135분, 수령 NOW+185분 → 경계 기준 185분 > 180 → 버림 (지금 기준이면 175분 → 구간 5)
    const far = flight('KE290', NOW + 290 * MIN);
    expect(forecastUnsold({ ...base, now, startAt: NOW, store: new BillStore(), flights: [far] }).pickups.T1E).toEqual([0, 0, 0, 0, 0, 0]);
    expect(r6(forecastUnsold({ ...base, now, store: new BillStore(), flights: [far] }).pickups.T1E)).toEqual([0, 0, 0, 0, 0, 7.2]);
  });

  it('판매 + 15분보다 일찍 올 수는 없다', () => {
    // 선행시간 170분대(175분) → 출국 − 175분 = now+25분이지만 판매(now+45분) + 15분 = now+60분 → 구간 2
    const early: LeadModel = { bins: binsOf({ 170: 1 }), medianMin: 170, source: 'history' };
    const f = forecastUnsold({ ...base, lead: early, store: new BillStore(), flights: [KE001] });
    expect(r6(f.pickups.T1E)).toEqual([0, 0, 7.2, 0, 0, 0]);
  });

  it('판매 속도는 판매 시각의 하루 중 칸에서 읽는다 (그 칸이 0이면 팔리지 않는다)', () => {
    // now+45분 = 09:45 → 58번째 칸
    const only = (i: number) => { const b = new Array<number>(144).fill(0); b[i] = 12; return b; };
    const hit = forecastUnsold({ ...base, sales: { ...sales, rateBins: only(58) }, store: new BillStore(), flights: [KE001] });
    expect(hit.expectedSales).toBeCloseTo(12, 9);
    const miss = forecastUnsold({ ...base, sales: { ...sales, rateBins: only(57) }, store: new BillStore(), flights: [KE001] });
    expect(miss.expectedSales).toBe(0);
  });

  it('결항 · 이미 출발한 편 · 판매가 끝난 편 · 그 종류가 팔리지 않는 터미널은 0', () => {
    const none = [0, 0, 0, 0, 0, 0];
    const cases: FlightRow[] = [
      flight('KE001', NOW + 200 * MIN, { stat: 'CNL' }),
      flight('KE002', NOW - 10 * MIN, { stat: 'DEP' }),
      flight('KE003', NOW + 100 * MIN), // 출국 150분 전을 이미 지났다
      flight('KE004', NOW + 200 * MIN, { tmnl: 'CON' }), // 탑승동 편의 평시 판매 없음
    ];
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: cases });
    expect(f.expectedSales).toBe(0);
    expect(f.inflow).toEqual([]);
    expect(f.pickups.T1E).toEqual(none);
  });

  it('예측 범위를 넘는 수령 몫은 버린다 (판매는 범위 안이면 inflow에 남는다)', () => {
    // 출발 now+330분: 판매 now+175분(마지막 슬롯), 수령 now+225분 → 범위(180분) 밖
    const f = forecastUnsold({ ...base, store: new BillStore(), flights: [flight('KE009', NOW + 330 * MIN)] });
    expect(f.expectedSales).toBeCloseTo(12, 9);
    expect(inflowOf(f)[0]).toBe('175분 대면/direct T1E 1.8');
    expect(f.pickups.T1E).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('평시 판매 패턴이 없으면 아무것도 더하지 않는다', () => {
    const f = forecastUnsold({ ...base, sales: EMPTY, store: new BillStore(), flights: [KE001] });
    expect(f.expectedSales).toBe(0);
    expect(f.inflow).toEqual([]);
  });
});
