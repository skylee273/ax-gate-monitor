import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, parseDbTime,
  type B00101HRow, type FlightRow, type GateCode, type SaleBillHeader, type Settings,
} from '@ax/shared';
import { BillStore } from '../store.js';
import { buildFlightLoadModel, forecastNextDay, type FlightLoadModel, type NextDayHour } from './nextday.js';
import type { LeadModel } from './pickup.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 예측 대상일(다음 날) */
const DATE = '20261215';
const DAY = parseDbTime(DATE);
/** 대상일의 h시 m분 */
const at = (h: number, m = 0) => DAY + h * HOUR + m * MIN;
/** 빌을 파는 시각: 전날 15시 */
const SOLD_AT = DAY - 9 * HOUR;

const SETTINGS: Pick<Settings, 'gates' | 'targetWaitMin'> = { gates: DEFAULT_SETTINGS.gates, targetWaitMin: 10 };

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});

interface BillOpts {
  gate?: GateCode | null;
  flightNo?: string | null;
  /** 헤더의 출국 시각. null이면 모름 */
  dep?: number | null;
  saleAt?: number;
  /** 인도(04/41) 시각 */
  deliveredAt?: number;
  /** 판매취소(08) 시각 */
  canceledAt?: number;
}

function addBill(store: BillStore, billNo: string, o: BillOpts = {}) {
  const saleAt = o.saleAt ?? SOLD_AT;
  store.apply(row(billNo, saleAt, '00', '11'));
  const h: SaleBillHeader = {
    COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '1', SALE_DTTM: formatDbTime(saleAt, 14),
    DPTR_DTTM: o.dep == null ? null : formatDbTime(o.dep, 12), FLGT_NO: o.flightNo === undefined ? 'KE001' : o.flightNo,
    DEST_NM: null, DLV_GATE_CD: o.gate === undefined ? 'T1E' : o.gate, BRDG_GATE_NO: null, DLV_CUST_NO: null,
  };
  store.applyHeader(h);
  if (o.deliveredAt !== undefined) store.apply(row(billNo, o.deliveredAt, '04', '41'));
  if (o.canceledAt !== undefined) store.apply(row(billNo, o.canceledAt, '08', '11'));
}

const flight = (
  no: string, schd: number,
  o: { estm?: number; stat?: FlightRow['FLGT_STAT_CD']; tmnl?: FlightRow['TMNL_CD'] } = {},
): FlightRow => ({
  FLGT_NO: no, DPTR_DT: formatDbTime(schd, 8), SCHD_DPTR_DTTM: formatDbTime(schd, 12),
  ESTM_DPTR_DTTM: o.estm === undefined ? null : formatDbTime(o.estm, 12),
  TMNL_CD: o.tmnl ?? 'T1', BRDG_GATE_NO: null, FLGT_STAT_CD: o.stat ?? (o.estm === undefined ? 'SCH' : 'DLY'), DEST_NM: null,
});

/** 선행시간 구간(시작 분) → 비율. 예: { 50: 1 } = 전부 50~60분 구간이고, 구간의 몫은 가운데 값(55분)으로 본다 (leadMinOfBin) */
function leadOf(shares: Record<number, number>): LeadModel {
  const bins = new Array<number>(30).fill(0);
  for (const [min, share] of Object.entries(shares)) bins[+min / 10] = share;
  return { bins, medianMin: 0, source: 'history' };
}
/** 선행시간 전부 50분대 → 출국 55분 전에 온다 */
const ALL_55 = leadOf({ 50: 1 });

/** T1 편당 n건, 전부 T1E로 가는 평시 물량 */
const loadOf = (n: number, share: Partial<Record<GateCode, number>> = { T1E: 1 }): FlightLoadModel => ({
  billsPerFlight: { T1: n, CON: 0, T2: 0 }, gateShare: { T1: share, CON: {}, T2: {} }, flightsSampled: 4,
});
const NO_LOAD: FlightLoadModel = { billsPerFlight: { T1: 0, CON: 0, T2: 0 }, gateShare: { T1: {}, CON: {}, T2: {} }, flightsSampled: 0 };

const pickups = (hours: NextDayHour[]) => hours.map((h) => h.pickups);
/** 시간대 h에만 n건이 있는 24칸 */
const only = (entries: Record<number, number>) => Array.from({ length: 24 }, (_, h) => entries[h] ?? 0);

describe('buildFlightLoadModel', () => {
  it('평시 편 4개 · 빌 80건이면 편당 20건', () => {
    const base = new BillStore();
    const flights: FlightRow[] = [];
    for (let f = 0; f < 4; f++) {
      const dep = at(10 + f);
      flights.push(flight(`KE00${f}`, dep));
      // 편마다 20건: T1E 15건 · T1W 5건
      for (let i = 0; i < 20; i++) addBill(base, `B${f}-${i}`, { flightNo: `KE00${f}`, dep, gate: i < 15 ? 'T1E' : 'T1W' });
    }
    const m = buildFlightLoadModel(base, flights);
    expect(m.billsPerFlight).toEqual({ T1: 20, CON: 0, T2: 0 });
    // 60 ÷ 80 = 0.75, 20 ÷ 80 = 0.25
    expect(m.gateShare).toEqual({ T1: { T1E: 0.75, T1W: 0.25 }, CON: {}, T2: {} });
    expect(m.flightsSampled).toBe(4);
  });

  it('터미널별로 따로 평균을 낸다 (빌이 없는 편도 편 수에 넣는다)', () => {
    const base = new BillStore();
    const flights = [flight('KE001', at(10)), flight('KE002', at(11)), flight('DL001', at(12), { tmnl: 'T2' })];
    for (let i = 0; i < 6; i++) addBill(base, `A${i}`, { flightNo: 'KE001', dep: at(10) });
    for (let i = 0; i < 8; i++) addBill(base, `D${i}`, { flightNo: 'DL001', dep: at(12), gate: 'T2' });
    const m = buildFlightLoadModel(base, flights);
    // T1: 6건 ÷ 2편 = 3, T2: 8건 ÷ 1편 = 8
    expect(m.billsPerFlight).toEqual({ T1: 3, CON: 0, T2: 8 });
    expect(m.gateShare).toEqual({ T1: { T1E: 1 }, CON: {}, T2: { T2: 1 } });
    expect(m.flightsSampled).toBe(3);
  });

  it('결항 편 · 판매취소 빌 · 다른 날 편의 빌 · 편을 못 찾는 빌은 뺀다', () => {
    const base = new BillStore();
    const flights = [flight('KE001', at(10)), flight('KE999', at(11), { stat: 'CNL' })];
    for (let i = 0; i < 4; i++) addBill(base, `OK${i}`, { dep: at(10) });
    addBill(base, 'CANCELED', { dep: at(10), canceledAt: SOLD_AT + 10 * MIN });
    addBill(base, 'CNL', { flightNo: 'KE999', dep: at(11) });
    addBill(base, 'OTHERDAY', { dep: at(10) + 24 * HOUR });
    addBill(base, 'NOFLIGHT', { flightNo: 'OZ777', dep: at(10) });
    addBill(base, 'NODEP', { dep: null });
    const m = buildFlightLoadModel(base, flights);
    expect(m.billsPerFlight.T1).toBe(4);
    expect(m.flightsSampled).toBe(1);
  });

  it('인도장을 모르는 빌은 편당 건수에는 넣고 인도장 비율에서는 뺀다', () => {
    const base = new BillStore();
    for (let i = 0; i < 3; i++) addBill(base, `G${i}`, { dep: at(10), gate: 'T1W' });
    addBill(base, 'NOGATE', { dep: at(10), gate: null });
    const m = buildFlightLoadModel(base, [flight('KE001', at(10))]);
    expect(m.billsPerFlight.T1).toBe(4);
    expect(m.gateShare.T1).toEqual({ T1W: 1 });
  });

  it('평시 운항편이 없으면 편당 건수는 0', () => {
    const base = new BillStore();
    addBill(base, 'B0', { dep: at(10) });
    expect(buildFlightLoadModel(base, [])).toEqual(NO_LOAD);
  });
});

describe('forecastNextDay', () => {
  const run = (o: {
    flights: FlightRow[]; load?: FlightLoadModel; lead?: LeadModel; store?: BillStore; settings?: Pick<Settings, 'gates' | 'targetWaitMin'>;
  }) => forecastNextDay({
    date: DATE, flights: o.flights, load: o.load ?? loadOf(20), lead: o.lead ?? ALL_55,
    store: o.store ?? new BillStore(), settings: o.settings ?? SETTINGS,
  });

  it('10:00 출발 편 하나, 선행시간이 전부 50분대(가운데 55분)이면 09:05 → 9시대에 20건', () => {
    const f = run({ flights: [flight('KE001', at(10))] });
    expect(f.date).toBe(DATE);
    expect(f.gates.T1E).toHaveLength(24);
    expect(f.gates.T1E.map((h) => h.hour)).toEqual(Array.from({ length: 24 }, (_, h) => h));
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 20 }));
    for (const g of ['T1W', 'CON', 'T2'] as const) expect(pickups(f.gates[g])).toEqual(only({}));
    // 창구 6개 × 40건/시 = 240건/시 ≥ 20건 → 대기 0. 필요 창구 = ceil(20 ÷ (40 × 70/60 = 46.7)) = 1
    expect(f.gates.T1E[9]).toEqual({ hour: 9, pickups: 20, requiredCounters: 1, waitMin: 0 });
    expect(f.knownShare).toBe(0);
  });

  it('이미 팔린 빌이 평시보다 많으면(30건) 그 수로 계산하고 knownShare는 1', () => {
    const s = new BillStore();
    for (let i = 0; i < 30; i++) addBill(s, `B${i}`, { dep: at(10) });
    const f = run({ flights: [flight('KE001', at(10))], store: s });
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 30 }));
    expect(f.knownShare).toBe(1);
  });

  it('이미 팔린 빌이 평시보다 적으면(5건) 평시 물량으로 계산하고 knownShare는 팔린 비율', () => {
    const s = new BillStore();
    for (let i = 0; i < 5; i++) addBill(s, `B${i}`, { dep: at(10) });
    const f = run({ flights: [flight('KE001', at(10))], store: s });
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 20 }));
    expect(f.knownShare).toBe(0.25); // 5 ÷ 20
  });

  it('이미 팔린 빌은 그 빌의 인도장에, 나머지 예상 물량은 gateShare대로 넣는다', () => {
    const s = new BillStore();
    for (let i = 0; i < 5; i++) addBill(s, `B${i}`, { dep: at(10), gate: 'CON' });
    const f = run({ flights: [flight('KE001', at(10))], store: s, load: loadOf(20, { T1E: 0.8, T1W: 0.2 }) });
    // 팔린 5건 → CON. 나머지 20 − 5 = 15건 → T1E 15 × 0.8 = 12, T1W 15 × 0.2 = 3
    expect(pickups(f.gates.CON)).toEqual(only({ 9: 5 }));
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 12 }));
    expect(pickups(f.gates.T1W)).toEqual(only({ 9: 3 }));
    expect(f.knownShare).toBe(0.25);
  });

  it('결항 편은 제외한다 (그 편으로 이미 팔린 빌도)', () => {
    const s = new BillStore();
    for (let i = 0; i < 30; i++) addBill(s, `B${i}`, { flightNo: 'KE999', dep: at(12) });
    const f = run({ flights: [flight('KE001', at(10)), flight('KE999', at(12), { stat: 'CNL' })], store: s });
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 20 }));
    expect(f.knownShare).toBe(0);
  });

  it('선행시간 분포대로 시각에 펼쳐 1시간 단위로 합한다', () => {
    // 10:40 출발, 30분대(35분 전) 0.25 → 10:05(10시대) 5건, 60분대(65분 전) 0.5 → 09:35(9시대) 10건, 120분대(125분 전) 0.25 → 08:35(8시대) 5건
    const f = run({ flights: [flight('KE001', at(10, 40))], lead: leadOf({ 30: 0.25, 60: 0.5, 120: 0.25 }) });
    expect(pickups(f.gates.T1E)).toEqual(only({ 8: 5, 9: 10, 10: 5 }));
  });

  it('여러 편의 물량을 시간대별로 더한다', () => {
    const f = run({ flights: [flight('KE001', at(10)), flight('KE002', at(10, 50)), flight('KE003', at(15, 10))] });
    // 09:05 · 09:55 → 9시대 40건, 14:15 → 14시대 20건
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 40, 14: 20 }));
  });

  it('변경 출발시각이 있으면 그 시각을 쓴다', () => {
    const f = run({ flights: [flight('KE001', at(10), { estm: at(11, 30) })] });
    expect(pickups(f.gates.T1E)).toEqual(only({ 10: 20 })); // 11:30 − 55분 = 10:35
  });

  it('오는 시각이 대상일 0시 전이면 버리지 않고 0시 칸에 넣는다 (결정 #32)', () => {
    // 00:30 출발 → 전날 23:35에 온다 → 0시 칸에 20건 (전에는 버렸다)
    const f = run({ flights: [flight('KE001', at(0, 30))] });
    expect(pickups(f.gates.T1E)).toEqual(only({ 0: 20 }));
    // 0시 칸에 넣은 몫도 대상일 물량이므로 knownShare 분모에 들어간다: 팔린 빌 5건 + 평시 나머지 15건 → 5 ÷ 20 = 0.25
    const s = new BillStore();
    for (let i = 0; i < 5; i++) addBill(s, `B${i}`, { dep: at(0, 30) });
    expect(run({ flights: [flight('KE001', at(0, 30))], store: s }).knownShare).toBe(0.25);
  });

  it('오는 시각이 대상일 24시 이후(출발이 다음다음 날 0시 뒤로 밀린 편)면 넣지 않는다', () => {
    // 23:00 계획, 변경 출발 다음다음 날 01:00 → 00:05에 온다 → 대상일 밖
    const f = run({ flights: [flight('KE001', at(23), { estm: at(25) })] });
    expect(pickups(f.gates.T1E)).toEqual(only({}));
  });

  it('대상일이 아닌 운항편과 출국일이 다른 빌은 보지 않는다', () => {
    const s = new BillStore();
    // 편명은 같지만 당일(대상일 전날) 출국하는 빌 30건
    for (let i = 0; i < 30; i++) addBill(s, `B${i}`, { dep: at(10) - 24 * HOUR, saleAt: DAY - 20 * HOUR });
    const f = run({ flights: [flight('KE001', at(10)), flight('KE777', at(10) + 24 * HOUR)], store: s });
    expect(pickups(f.gates.T1E)).toEqual(only({ 9: 20 }));
    expect(f.knownShare).toBe(0);
  });

  it('평시 물량이 없으면(billsPerFlight 0) 이미 팔린 빌만으로 계산한다', () => {
    const s = new BillStore();
    for (let i = 0; i < 3; i++) addBill(s, `B${i}`, { dep: at(10), gate: 'T2' });
    const f = run({ flights: [flight('KE001', at(10))], store: s, load: NO_LOAD });
    expect(pickups(f.gates.T2)).toEqual(only({ 9: 3 }));
    expect(pickups(f.gates.T1E)).toEqual(only({}));
    expect(f.knownShare).toBe(1);
  });

  it('운항 정보에 없는 편이라도 출국일이 대상일인 팔린 빌은 헤더의 출국 시각으로 넣는다', () => {
    const s = new BillStore();
    for (let i = 0; i < 2; i++) addBill(s, `B${i}`, { flightNo: 'OZ777', dep: at(13) });
    const f = run({ flights: [], store: s });
    expect(pickups(f.gates.T1E)).toEqual(only({ 12: 2 }));
    expect(f.knownShare).toBe(1);
  });

  it('이미 인도된 빌 · 판매취소 빌 · 출국 시각을 모르는 빌은 팔린 빌로 세지 않는다', () => {
    const s = new BillStore();
    addBill(s, 'DONE', { dep: at(10), deliveredAt: SOLD_AT + 30 * MIN });
    addBill(s, 'CANCELED', { dep: at(10), canceledAt: SOLD_AT + 30 * MIN });
    addBill(s, 'NODEP', { dep: null });
    const f = run({ flights: [flight('KE001', at(10))], store: s, load: NO_LOAD });
    expect(pickups(f.gates.T1E)).toEqual(only({}));
    expect(f.knownShare).toBe(0);
  });

  it('팔린 빌의 오는 시각은 판매 + 15분보다 이르지 않다', () => {
    const s = new BillStore();
    // 10:20 출발 − 55분 = 09:25이지만 09:50에 팔렸으므로 10:05에 온다
    addBill(s, 'LATE', { dep: at(10, 20), saleAt: at(9, 50) });
    const f = run({ flights: [flight('KE001', at(10, 20))], store: s, load: NO_LOAD });
    expect(pickups(f.gates.T1E)).toEqual(only({ 10: 1 }));
  });

  it('시간대별 대기시간 · 필요 창구 수는 설정의 창구로 계산하고 잔량은 다음 시간대로 넘어간다', () => {
    const settings = { gates: { ...DEFAULT_SETTINGS.gates, T1E: { counters: 1, perCounterPerHour: 10 } }, targetWaitMin: 10 };
    const f = run({ flights: [flight('KE001', at(10))], settings });
    // 9시대: 수요 20, 처리 10 → 잔량 10, 대기 = 10 ÷ (10/60) = 60분, 필요 창구 = ceil(20 ÷ (10 × 70/60 = 11.67)) = 2
    expect(f.gates.T1E[9]).toEqual({ hour: 9, pickups: 20, requiredCounters: 2, waitMin: 60 });
    // 10시대: 수요 0 + 넘어온 10 → 처리 10, 잔량 0, 필요 창구 = ceil(10 ÷ 11.67) = 1
    expect(f.gates.T1E[10]).toEqual({ hour: 10, pickups: 0, requiredCounters: 1, waitMin: 0 });
    // 하루의 시작 잔량은 0
    expect(f.gates.T1E[0]).toEqual({ hour: 0, pickups: 0, requiredCounters: 1, waitMin: 0 });
  });

  it('운항편도 팔린 빌도 없으면 전부 0이고 knownShare는 0', () => {
    const f = run({ flights: [] });
    for (const g of ['T1E', 'T1W', 'CON', 'T2'] as const) expect(pickups(f.gates[g])).toEqual(only({}));
    expect(f.knownShare).toBe(0);
  });
});
