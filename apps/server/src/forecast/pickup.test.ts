import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, formatDbTime, type B00101HRow, type FlightRow, type GateCode, type SaleBillHeader } from '@ax/shared';
import { BillStore } from '../store.js';
import { buildLeadModel, forecastPickups, type LeadModel } from './pickup.js';

const NOW = Date.parse('2026-12-14T09:00:00+09:00');
const MIN = 60_000;
const OPTS = { horizonMin: 180, bucketMin: 30 };
const FALLBACK = { medianMin: 100, spreadMin: 30 };

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});

interface BillOpts {
  gate?: GateCode | null;
  flightNo?: string | null;
  /** 헤더의 출국 시각 (계획). null이면 모름 */
  dep?: number | null;
  /** 판매 시각. 기본은 5시간 전 */
  saleAt?: number;
  /** 물건이 인도장에 도착(02/31)한 시각 */
  arrivedAt?: number;
  /** 인도(04/41) 시각 */
  deliveredAt?: number;
  /** 미인도(05/31) 시각 */
  undeliveredAt?: number;
  /** 판매취소(08) 시각 */
  canceledAt?: number;
}

/** 대면 빌 하나를 판매 상태로 넣고 헤더를 붙인다 */
function addBill(store: BillStore, billNo: string, o: BillOpts = {}) {
  const saleAt = o.saleAt ?? NOW - 300 * MIN;
  store.apply(row(billNo, saleAt, '00', '11'));
  const h: SaleBillHeader = {
    COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '1', SALE_DTTM: formatDbTime(saleAt, 14),
    DPTR_DTTM: o.dep == null ? null : formatDbTime(o.dep, 12), FLGT_NO: o.flightNo === undefined ? 'KE001' : o.flightNo,
    DEST_NM: null, DLV_GATE_CD: o.gate === undefined ? 'T1E' : o.gate, BRDG_GATE_NO: null, DLV_CUST_NO: null,
  };
  store.applyHeader(h);
  if (o.arrivedAt !== undefined) store.apply(row(billNo, o.arrivedAt, '02', '31'));
  if (o.deliveredAt !== undefined) store.apply(row(billNo, o.deliveredAt, '04', '41'));
  if (o.undeliveredAt !== undefined) store.apply(row(billNo, o.undeliveredAt, '05', '31'));
  if (o.canceledAt !== undefined) store.apply(row(billNo, o.canceledAt, '08', '11'));
}

const flight = (no: string, schd: number, o: { estm?: number; stat?: FlightRow['FLGT_STAT_CD'] } = {}): FlightRow => ({
  FLGT_NO: no, DPTR_DT: formatDbTime(schd, 8), SCHD_DPTR_DTTM: formatDbTime(schd, 12),
  ESTM_DPTR_DTTM: o.estm === undefined ? null : formatDbTime(o.estm, 12),
  TMNL_CD: 'T1', BRDG_GATE_NO: null, FLGT_STAT_CD: o.stat ?? (o.estm === undefined ? 'SCH' : 'DLY'), DEST_NM: null,
});

/**
 * 선행시간 구간(시작 분) → 비율로 분포를 만든다. 예: { 60: 1 } = 전부 60~70분 구간.
 * 구간의 몫은 가운데 값(65분)으로 본다 (leadMinOfBin).
 */
function leadOf(shares: Record<number, number>): LeadModel {
  const bins = new Array<number>(30).fill(0);
  for (const [min, share] of Object.entries(shares)) bins[+min / 10] = share;
  return { bins, medianMin: 0, source: 'history' };
}
const ALL_60 = leadOf({ 60: 1 });

describe('forecastPickups', () => {
  it('선행시간이 전부 60분대(가운데 65분)이면, 95분 뒤 출발 편의 빌 10건은 30분 뒤 구간에 10', () => {
    const s = new BillStore();
    for (let i = 0; i < 10; i++) addBill(s, `B${i}`, { dep: NOW + 95 * MIN });
    const f = forecastPickups(s, [flight('KE001', NOW + 95 * MIN)], ALL_60, NOW, OPTS);
    // 구간 수 = 180 / 30 = 6. 오는 시각 = 95 − 65 = 30분 뒤 → 구간 1 [30, 60)
    expect(f.buckets.T1E).toEqual([0, 10, 0, 0, 0, 0]);
    expect(f.buckets.T2).toEqual([0, 0, 0, 0, 0, 0]);
    expect(f.backlog).toEqual({ T1E: 0, T1W: 0, CON: 0, T2: 0 });
  });

  it('빌 하나를 선행시간 분포대로 나누어 넣는다', () => {
    const s = new BillStore();
    for (let i = 0; i < 4; i++) addBill(s, `B${i}`, { dep: NOW + 100 * MIN, gate: 'T2' });
    // 30분대(35분 전)에 오는 비율 0.5 → 65분 뒤(구간 2)에 4 × 0.5 = 2, 90분대(95분 전)에 오는 비율 0.5 → 5분 뒤(구간 0)에 2
    const f = forecastPickups(s, [flight('KE001', NOW + 100 * MIN)], leadOf({ 30: 0.5, 90: 0.5 }), NOW, OPTS);
    expect(f.buckets.T2).toEqual([2, 0, 2, 0, 0, 0]);
  });

  it('구간 값은 소수 첫째 자리로 반올림한다', () => {
    const s = new BillStore();
    addBill(s, 'B0', { dep: NOW + 130 * MIN });
    // 1건을 1/3씩: 95분 뒤(구간 3) · 65분 뒤(구간 2) · 35분 뒤(구간 1) → 0.333… → 0.3
    const f = forecastPickups(s, [], leadOf({ 30: 1 / 3, 60: 1 / 3, 90: 1 / 3 }), NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 0.3, 0.3, 0.3, 0, 0]);
  });

  it('지연 편(변경 출발시각이 30분 뒤로 밀림)은 수요도 30분 밀린다', () => {
    const s = new BillStore();
    for (let i = 0; i < 10; i++) addBill(s, `B${i}`, { dep: NOW + 95 * MIN });
    const delayed = flight('KE001', NOW + 95 * MIN, { estm: NOW + 125 * MIN });
    const f = forecastPickups(s, [delayed], ALL_60, NOW, OPTS);
    // 오는 시각 = 125 − 65 = 60분 뒤 → 구간 2 [60, 90)
    expect(f.buckets.T1E).toEqual([0, 0, 10, 0, 0, 0]);
    expect(f.drivers.T1E).toEqual([{ flightNo: 'KE001', depTime: NOW + 125 * MIN, delayed: true, count: 10 }]);
  });

  it('운항 정보가 없으면 헤더의 출국 시각을 쓴다', () => {
    const s = new BillStore();
    addBill(s, 'B0', { dep: NOW + 155 * MIN, flightNo: 'OZ777' });
    const f = forecastPickups(s, [flight('KE001', NOW + 95 * MIN)], ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 0, 0, 1, 0, 0]); // 155 − 65 = 90분 뒤 → 구간 3
    expect(f.drivers.T1E).toEqual([{ flightNo: 'OZ777', depTime: NOW + 155 * MIN, delayed: false, count: 1 }]);
  });

  it('헤더에 출국 시각이 없어도 편명으로 운항 정보를 찾아 쓴다', () => {
    const s = new BillStore();
    addBill(s, 'B0', { dep: null });
    const f = forecastPickups(s, [flight('KE001', NOW + 95 * MIN)], ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it('결항 편 · 이미 인도된 빌 · 미인도 · 판매취소 · 인도장이나 출국 시각을 모르는 빌은 제외한다', () => {
    const s = new BillStore();
    const dep = NOW + 95 * MIN; // 오는 시각 30분 뒤 → 구간 1
    addBill(s, 'OK', { dep });
    addBill(s, 'CNL', { dep, flightNo: 'KE999' });
    addBill(s, 'DONE', { dep, deliveredAt: NOW - 10 * MIN });
    addBill(s, 'UNDELIVERED', { dep, undeliveredAt: NOW - 10 * MIN });
    addBill(s, 'CANCELED', { dep, canceledAt: NOW - 10 * MIN });
    addBill(s, 'NOGATE', { dep, gate: null });
    addBill(s, 'NODEP', { dep: null, flightNo: null });
    const flights = [flight('KE001', dep), flight('KE999', dep, { stat: 'CNL' })];
    const f = forecastPickups(s, flights, ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
    expect(f.backlog.T1E).toBe(0);
    expect(f.drivers.T1E.map((d) => d.flightNo)).toEqual(['KE001']);
  });

  it('올 시각이 지난 미인도 빌은 backlog에 들어간다', () => {
    const s = new BillStore();
    for (let i = 0; i < 3; i++) addBill(s, `B${i}`, { dep: NOW + 40 * MIN });
    const f = forecastPickups(s, [flight('KE001', NOW + 40 * MIN)], ALL_60, NOW, OPTS);
    // 오는 시각 = 40 − 65 = 25분 전 → 이미 지남
    expect(f.backlog.T1E).toBe(3);
    expect(f.buckets.T1E).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('분포의 일부만 지났으면 그 몫만 backlog에 더한다', () => {
    const s = new BillStore();
    for (let i = 0; i < 4; i++) addBill(s, `B${i}`, { dep: NOW + 50 * MIN });
    // 30분대(35분 전)에 오는 몫(0.25) → 15분 뒤 구간 0에 1, 90분대(95분 전)에 오는 몫(0.75) → 45분 전 → backlog 3
    const f = forecastPickups(s, [], leadOf({ 30: 0.25, 90: 0.75 }), NOW, OPTS);
    expect(f.buckets.T1E).toEqual([1, 0, 0, 0, 0, 0]);
    expect(f.backlog.T1E).toBe(3);
  });

  it('방금 팔린 빌은 판매 15분 뒤보다 일찍 오지 않는 것으로 본다', () => {
    const s = new BillStore();
    // 5분 전 판매, 40분 뒤 출발: 분포로는 25분 전이지만 판매 + 15분 = 10분 뒤 → 구간 0
    addBill(s, 'B0', { dep: NOW + 40 * MIN, saleAt: NOW - 5 * MIN });
    const f = forecastPickups(s, [], ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([1, 0, 0, 0, 0, 0]);
    expect(f.backlog.T1E).toBe(0);
  });

  it('예측 범위(now + horizonMin) 뒤의 몫은 버리고, 이미 출발한 편의 빌은 세지 않는다', () => {
    const s = new BillStore();
    addBill(s, 'FAR', { dep: NOW + 300 * MIN, flightNo: 'KE300' }); // 235분 뒤 → 범위 밖
    addBill(s, 'EDGE', { dep: NOW + 245 * MIN, flightNo: 'KE240' }); // 정확히 180분 뒤 → 마지막 구간
    addBill(s, 'GONE', { dep: NOW - 10 * MIN, flightNo: 'KE000' }); // 이미 출발
    const f = forecastPickups(s, [], ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 0, 0, 0, 0, 1]);
    expect(f.backlog.T1E).toBe(0);
    expect(f.drivers.T1E.map((d) => d.flightNo)).toEqual(['KE240']);
  });

  it('지난 시각으로 계산하면 그 시각까지의 이력만 본다', () => {
    const s = new BillStore();
    addBill(s, 'B0', { dep: NOW + 95 * MIN, deliveredAt: NOW + 35 * MIN }); // NOW에는 아직 인도 전
    addBill(s, 'B1', { dep: NOW + 95 * MIN, saleAt: NOW + 5 * MIN }); // NOW에는 아직 팔리지 않음
    const f = forecastPickups(s, [], ALL_60, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it('drivers는 인도장별로 수요가 큰 편 5개를 건수 순으로 준다', () => {
    const s = new BillStore();
    const counts: Record<string, number> = { F1: 3, F2: 6, F3: 1, F4: 5, F5: 2, F6: 4 };
    const flights: FlightRow[] = [];
    let n = 0;
    for (const [no, c] of Object.entries(counts)) {
      flights.push(flight(no, NOW + 90 * MIN));
      for (let i = 0; i < c; i++) addBill(s, `B${n++}`, { dep: NOW + 90 * MIN, flightNo: no });
    }
    addBill(s, 'OTHER', { dep: NOW + 90 * MIN, flightNo: 'F3', gate: 'CON' });
    const f = forecastPickups(s, flights, ALL_60, NOW, OPTS);
    expect(f.drivers.T1E.map((d) => [d.flightNo, d.count])).toEqual([['F2', 6], ['F4', 5], ['F6', 4], ['F1', 3], ['F5', 2]]);
    expect(f.drivers.CON).toEqual([{ flightNo: 'F3', depTime: NOW + 90 * MIN, delayed: false, count: 1 }]);
    expect(f.drivers.T2).toEqual([]);
  });

  describe('물건이 와 있는데 인도되지 않은 빌 (창구 설정을 준 경우)', () => {
    // 기본 설정: 창구당 시간당 40건 → 한 건 1.5분, 판정 기준 = 2 × 1.5 = 3분
    const WITH_GATES = { ...OPTS, gates: DEFAULT_SETTINGS.gates };
    // 출발 65분 뒤. 선행시간 30분대(35분) 절반 → 30분 뒤(구간 1), 90분대(95분) 절반 → 30분 전(이미 지남)
    const HALF = leadOf({ 30: 0.5, 90: 0.5 });

    it('물건이 도착한 지 3분 넘게 지났으면 고객이 아직 안 온 것 → 지난 몫을 버리고 남은 몫을 1로 맞춘다', () => {
      const s = new BillStore();
      addBill(s, 'B0', { dep: NOW + 65 * MIN, arrivedAt: NOW - 20 * MIN });
      const f = forecastPickups(s, [], HALF, NOW, WITH_GATES);
      expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
      expect(f.backlog.T1E).toBe(0);
      expect(f.drivers.T1E).toEqual([{ flightNo: 'KE001', depTime: NOW + 65 * MIN, delayed: false, count: 1 }]);
    });

    it('물건이 아직 안 왔거나 방금(3분 이내) 왔으면 지난 몫은 backlog (고객이 와서 기다리는 중일 수 있다)', () => {
      const s = new BillStore();
      addBill(s, 'NOGOODS', { dep: NOW + 65 * MIN });
      addBill(s, 'JUST', { dep: NOW + 65 * MIN, arrivedAt: NOW - 3 * MIN });
      const f = forecastPickups(s, [], HALF, NOW, WITH_GATES);
      expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
      expect(f.backlog.T1E).toBe(1);
    });

    it('올 수 있는 시각이 모두 지났는데 물건이 그대로면 세지 않는다 (미방문 가능성)', () => {
      const s = new BillStore();
      addBill(s, 'B0', { dep: NOW + 65 * MIN, arrivedAt: NOW - 20 * MIN });
      const f = forecastPickups(s, [], leadOf({ 90: 1 }), NOW, WITH_GATES);
      expect(f.buckets.T1E).toEqual([0, 0, 0, 0, 0, 0]);
      expect(f.backlog.T1E).toBe(0);
      expect(f.drivers.T1E).toEqual([]);
    });

    it('기준 시각 뒤의 도착은 보지 않고, 창구 설정을 주지 않으면 예전처럼 지난 몫을 backlog에 넣는다', () => {
      const s = new BillStore();
      addBill(s, 'LATER', { dep: NOW + 65 * MIN, arrivedAt: NOW + 5 * MIN });
      expect(forecastPickups(s, [], HALF, NOW, WITH_GATES).backlog.T1E).toBe(0.5);
      const t = new BillStore();
      addBill(t, 'B0', { dep: NOW + 65 * MIN, arrivedAt: NOW - 20 * MIN });
      const f = forecastPickups(t, [], HALF, NOW, OPTS);
      expect(f.buckets.T1E).toEqual([0, 0.5, 0, 0, 0, 0]);
      expect(f.backlog.T1E).toBe(0.5);
    });
  });

  describe('지금 대기 나누기: 창구 앞 줄 · 물건 기다리는 고객 (결정 #24)', () => {
    const WITH_GATES = { ...OPTS, gates: DEFAULT_SETTINGS.gates };
    // 출발 65분 뒤. 선행시간 30분대(35분) 절반 → 30분 뒤, 90분대(95분) 절반 → 30분 전(이미 지남)
    const HALF = leadOf({ 30: 0.5, 90: 0.5 });

    it('손계산: 접수된 빌 2건(오는 몫 각 0.5) + 미접수 빌 1건(오는 몫 1) → 창구 앞 1, 물건 기다림 1, 합 2', () => {
      const s = new BillStore();
      // 출발 65분 뒤, 물건은 1분 전 접수(판정 창 2 × 1.5 = 3분 안) → 30분 전에 오는 몫 0.5가 창구 앞 줄, 30분 뒤 몫 0.5는 구간 1
      addBill(s, 'A1', { dep: NOW + 65 * MIN, arrivedAt: NOW - MIN });
      addBill(s, 'A2', { dep: NOW + 65 * MIN, arrivedAt: NOW - MIN });
      // 물건 미접수, 출발 30분 뒤 → 오는 시각 5분 전 · 65분 전 → 몫 1이 모두 지남 → 물건 기다리는 고객 1
      addBill(s, 'W1', { dep: NOW + 30 * MIN, flightNo: 'OZ001' });
      const f = forecastPickups(s, [], HALF, NOW, WITH_GATES);
      expect(f.counterQueue.T1E).toBe(1);
      expect(f.waitingGoods.T1E).toBe(1);
      expect(f.backlog.T1E).toBe(2);
      expect(f.buckets.T1E).toEqual([0, 1, 0, 0, 0, 0]);
    });

    it('창구 앞 줄은 "줄 대기 + 2 × 처리시간" 창 안에 왔다고 볼 몫만 센다 — 줄 대기는 창구 앞 줄 ÷ 처리량을 되풀이해 구한다', () => {
      // 창구 1개 × 시간당 60건 → 처리시간 1분, 분당 1건. 창 = W + 2분
      const gates = { ...DEFAULT_SETTINGS.gates, T1E: { counters: 1, perCounterPerHour: 60 } };
      const s = new BillStore();
      // 선행시간 전부 65분(ALL_60). 물건은 모두 30분 전 접수, 아직 인도 안 됨. 오는 시각 = 출발 − 65분
      addBill(s, 'A', { dep: NOW + 64 * MIN, arrivedAt: NOW - 30 * MIN }); // 1분 전
      addBill(s, 'B', { dep: NOW + 63 * MIN, arrivedAt: NOW - 30 * MIN }); // 2분 전
      addBill(s, 'C', { dep: NOW + 62 * MIN, arrivedAt: NOW - 30 * MIN }); // 3분 전
      addBill(s, 'D', { dep: NOW + 59 * MIN, arrivedAt: NOW - 30 * MIN }); // 6분 전
      // W = 0 → 창 2분: A · B → 2건 → W = 2 ÷ 1 = 2분 → 창 4분: + C → 3건 → W = 3 → 창 5분: D(6분 전)는 밖 → 3건에서 멈춤
      const f = forecastPickups(s, [], ALL_60, NOW, { ...OPTS, gates });
      expect(f.counterQueue.T1E).toBe(3);
      expect(f.waitingGoods.T1E).toBe(0);
      // D는 올 수 있는 시각이 지났고 줄에도 없다고 보아 세지 않는다
      expect(f.drivers.T1E.reduce((a, d) => a + d.count, 0)).toBe(3);
    });

    it('물건이 창 안에 접수됐으면 그 전에 와서 물건을 기다리던 고객도 지금 창구 앞 줄에 있다', () => {
      const gates = { ...DEFAULT_SETTINGS.gates, T1E: { counters: 1, perCounterPerHour: 60 } };
      const s = new BillStore();
      // 오는 시각 20분 전(물건 기다림), 물건은 1분 전 접수 → 창(2분) 안 → 창구 앞 1
      addBill(s, 'A', { dep: NOW + 45 * MIN, arrivedAt: NOW - MIN });
      const f = forecastPickups(s, [], ALL_60, NOW, { ...OPTS, gates });
      expect(f.counterQueue.T1E).toBe(1);
      expect(f.waitingGoods.T1E).toBe(0);
    });
  });

  describe('30분 경계에 맞춘 구간 (startAt, 결정 #33)', () => {
    // 지금 09:07, 첫 구간 09:00~09:30(남은 23분만), 다음 구간 09:30 · 10:00 …, 마지막 구간 11:30~12:00
    const NOW7 = NOW + 7 * MIN;
    const ALIGNED = { ...OPTS, startAt: NOW };

    it('오는 시각을 경계 기준 구간에 넣는다 (09:20 → 구간 0, 09:30 → 구간 1, 11:59 → 구간 5, 12:00 → 마지막 구간, 12:01 → 버림)', () => {
      const s = new BillStore();
      addBill(s, 'A', { dep: NOW + (20 + 65) * MIN, flightNo: 'A1' }); // 09:20
      addBill(s, 'B', { dep: NOW + (30 + 65) * MIN, flightNo: 'B1' }); // 09:30
      addBill(s, 'C', { dep: NOW + (179 + 65) * MIN, flightNo: 'C1' }); // 11:59
      addBill(s, 'D', { dep: NOW + (180 + 65) * MIN, flightNo: 'D1' }); // 12:00
      addBill(s, 'E', { dep: NOW + (181 + 65) * MIN, flightNo: 'E1' }); // 12:01
      const f = forecastPickups(s, [], ALL_60, NOW7, ALIGNED);
      expect(f.buckets.T1E).toEqual([1, 1, 0, 0, 0, 2]);
      expect(f.backlog.T1E).toBe(0);
    });

    it('경계 뒤 지금 전(09:03)에 오는 몫은 구간 0이 아니라 지금 대기다', () => {
      const s = new BillStore();
      addBill(s, 'A', { dep: NOW + (3 + 65) * MIN });
      const f = forecastPickups(s, [], ALL_60, NOW7, ALIGNED);
      expect(f.buckets.T1E).toEqual([0, 0, 0, 0, 0, 0]);
      expect(f.waitingGoods.T1E).toBe(1);
    });
  });

  it('구간 수는 ceil(horizonMin / bucketMin)', () => {
    const f = forecastPickups(new BillStore(), [], ALL_60, NOW, { horizonMin: 100, bucketMin: 30 });
    expect(f.buckets.T1W).toEqual([0, 0, 0, 0]);
  });
});

describe('buildLeadModel', () => {
  /** 출국 leads[i]분 전에 인도된 빌들 */
  const delivered = (leads: number[]) => {
    const s = new BillStore();
    const dep = NOW + 200 * MIN;
    leads.forEach((lead, i) => addBill(s, `B${i}`, { dep, deliveredAt: dep - lead * MIN }));
    return s;
  };
  const rep = (lead: number, n: number) => new Array<number>(n).fill(lead);

  it('평시 이력의 출국 시각 − 인도 시각으로 10분 간격 분포를 만든다', () => {
    // 65분 12건 · 95분 9건 · 125분 9건 = 30건
    const m = buildLeadModel(delivered([...rep(65, 12), ...rep(95, 9), ...rep(125, 9)]), FALLBACK);
    expect(m.source).toBe('history');
    expect(m.bins[6]).toBeCloseTo(0.4, 10); // [60, 70) 12/30
    expect(m.bins[9]).toBeCloseTo(0.3, 10); // [90, 100) 9/30
    expect(m.bins[12]).toBeCloseTo(0.3, 10); // [120, 130) 9/30
    expect(m.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(m.medianMin).toBe(95); // 정렬하면 15 · 16번째가 모두 95
  });

  it('인도되지 않은 빌과 출국 뒤에 인도된 빌은 표본에서 뺀다', () => {
    const s = delivered([...rep(65, 29), -20]);
    addBill(s, 'OPEN', { dep: NOW + 200 * MIN });
    const m = buildLeadModel(s, FALLBACK); // 쓸 수 있는 표본 29건
    expect(m.source).toBe('default');
  });

  it('표본이 30건 미만이면 설정 기본값으로 삼각 분포를 만든다', () => {
    const m = buildLeadModel(delivered(rep(65, 29)), FALLBACK);
    expect(m.source).toBe('default');
    expect(m.medianMin).toBe(100);
    // 꼭짓점 100분, 양쪽 2 × 30 = 60분 → 40~160분. 누적 F(x) = (x − 40)² / 7200 (x ≤ 100)
    expect(m.bins[3]).toBe(0);
    expect(m.bins[4]).toBeCloseTo(100 / 7200, 10); // [40, 50)
    expect(m.bins[9]).toBeCloseTo(0.5 - 2500 / 7200, 10); // [90, 100)
    expect(m.bins[10]).toBeCloseTo(0.5 - 2500 / 7200, 10); // 좌우 대칭
    expect(m.bins[15]).toBeCloseTo(100 / 7200, 10); // [150, 160)
    expect(m.bins[16] ?? 0).toBe(0);
    expect(m.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });

  describe('창구 설정을 준 경우: 물건을 기다린 고객은 "적어도 이만큼 일찍 왔다"로만 센다', () => {
    /*
     * 손계산 (Kaplan–Meier). 창구당 시간당 40건 → 한 건 1.5분, 판정 기준 3분.
     *  - 50 · 90 · 110분 전에 온 고객 각 10건: 물건은 미리 와 있었고 인도 시각 = 온 시각 + 1.5분 (출국 48.5 · 88.5 · 108.5분 전)
     *  - 10건: 물건이 출국 70분 전에 도착하고 2분 뒤 인도 → 고객이 먼저 와 있었다. 선행시간 ≥ 70분이라는 것만 안다
     * 작은 값부터: 50분(관측 10/40) → 남은 비율 3/4, 몫 1/4
     *              70분(절단 10) → 남은 표본 20
     *              90분(관측 10/20) → 남은 비율 3/8, 몫 3/8
     *              110분(관측 10/10) → 몫 3/8
     */
    const dep = NOW + 300 * MIN;
    const s = new BillStore();
    let n = 0;
    for (const lead of [50, 90, 110]) {
      for (let i = 0; i < 10; i++) addBill(s, `E${n++}`, { dep, arrivedAt: dep - 250 * MIN, deliveredAt: dep - (lead - 1.5) * MIN });
    }
    for (let i = 0; i < 10; i++) addBill(s, `C${i}`, { dep, arrivedAt: dep - 70 * MIN, deliveredAt: dep - 68 * MIN });

    it('절단된 표본의 몫은 그보다 큰 선행시간에 나누어진다', () => {
      const m = buildLeadModel(s, FALLBACK, DEFAULT_SETTINGS.gates);
      expect(m.source).toBe('history');
      expect(m.bins[5]).toBeCloseTo(1 / 4, 10);
      expect(m.bins[7] ?? 0).toBe(0);
      expect(m.bins[9]).toBeCloseTo(3 / 8, 10);
      expect(m.bins[11]).toBeCloseTo(3 / 8, 10);
      expect(m.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
      expect(m.medianMin).toBeCloseTo(90, 10); // 누적 1/4 → 5/8
    });

    it('창구 설정을 주지 않으면 예전처럼 출국 − 인도 시각을 그대로 센다 (물건 대기가 섞여 짧게 나온다)', () => {
      const m = buildLeadModel(s, FALLBACK);
      expect(m.bins[4]).toBeCloseTo(1 / 4, 10); // 48.5분
      expect(m.bins[6]).toBeCloseTo(1 / 4, 10); // 68분
      expect(m.bins[8]).toBeCloseTo(1 / 4, 10); // 88.5분
      expect(m.bins[10]).toBeCloseTo(1 / 4, 10); // 108.5분
    });

    it('관측(절단이 아닌) 표본이 30건 미만이면 기본값', () => {
      const few = new BillStore();
      for (let i = 0; i < 29; i++) addBill(few, `E${i}`, { dep, arrivedAt: dep - 250 * MIN, deliveredAt: dep - 60 * MIN });
      for (let i = 0; i < 20; i++) addBill(few, `C${i}`, { dep, arrivedAt: dep - 70 * MIN, deliveredAt: dep - 68 * MIN });
      expect(buildLeadModel(few, FALLBACK, DEFAULT_SETTINGS.gates).source).toBe('default');
    });

    it('가장 큰 값이 절단 표본이면 남은 몫은 그 값(적어도 그만큼 일찍 왔다)에 둔다', () => {
      const t = new BillStore();
      for (let i = 0; i < 30; i++) addBill(t, `E${i}`, { dep, arrivedAt: dep - 250 * MIN, deliveredAt: dep - 58.5 * MIN }); // 60분
      for (let i = 0; i < 10; i++) addBill(t, `C${i}`, { dep, arrivedAt: dep - 120 * MIN, deliveredAt: dep - 119 * MIN }); // ≥ 120분
      const m = buildLeadModel(t, FALLBACK, DEFAULT_SETTINGS.gates);
      expect(m.bins[6]).toBeCloseTo(3 / 4, 10);
      expect(m.bins[12]).toBeCloseTo(1 / 4, 10);
      expect(m.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    });
  });

  it('평시 이력이 없으면 기본값', () => {
    const m = buildLeadModel(null, FALLBACK);
    expect(m.source).toBe('default');
    expect(m.medianMin).toBe(100);
  });

  it('기본 분포가 0분 아래로 내려가면 잘라내고 합을 1로 맞춘다', () => {
    const m = buildLeadModel(null, { medianMin: 20, spreadMin: 30 }); // −40~80분
    expect(m.bins.every((v) => v >= 0)).toBe(true);
    expect(m.bins.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(m.bins.length).toBe(8);
  });
});
