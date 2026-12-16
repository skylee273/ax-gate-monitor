import { describe, expect, it } from 'vitest';
import { formatDbTime, toIsoKst, type B00101HRow, type GateCode, type SaleBillHeader } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import { BillStore } from '../store.js';
import {
  ACCURACY_MIN_BUCKETS, bucketActuals, forecastAccuracy, forecastHistoryRecords, summarizeAccuracy,
} from './accuracy.js';

const MIN = 60_000;
/** 구간 시작 기준 시각 12:00 (KST) */
const S = Date.parse('2026-12-14T12:00:00+09:00');
const FROM = S - 12 * 60 * MIN;
const TO = S + 12 * 60 * MIN;
const TARGET = 10;

/** 구간 번호 → 구간 시작 시각 (30분 간격) */
const at = (i: number) => S + i * 30 * MIN;
/** 예측 기록. hours = 몇 시간 전 예측인가 */
const fc = (i: number, hours: number, arrivals: number, waitMin = 0, gate: GateCode = 'T1E'): HistoryRecord => ({
  kind: 'forecast', t: at(i) - hours * 60 * MIN, gate, bucketStart: at(i), arrivals, pickups: 0, waitMin, requiredCounters: 1, counters: 4, targetWaitMin: TARGET,
});
/** 기록 시점 목표 대기가 없는 옛 예측 기록 (결정 #50 이전 형식) */
const oldFc = (i: number, hours: number, arrivals: number, waitMin = 0): HistoryRecord => {
  const { targetWaitMin: _t, ...rest } = fc(i, hours, arrivals, waitMin) as Extract<HistoryRecord, { kind: 'forecast' }>;
  return rest;
};
/** 실제 기록 */
const act = (i: number, arrivals: number, avgWaitMin: number | null = null, gate: GateCode = 'T1E'): HistoryRecord => ({
  kind: 'actual', t: at(i) + 30 * MIN, gate, bucketStart: at(i), arrivals, delivered: avgWaitMin === null ? 0 : 5, avgWaitMin,
});

describe('summarizeAccuracy — 도착 건수 WAPE', () => {
  it('예측 [10, 20] · 실제 [12, 16] → (2 + 4) ÷ (12 + 16) = 6/28', () => {
    const s = summarizeAccuracy([fc(0, 1, 10), fc(1, 1, 20), act(0, 12), act(1, 16)], TARGET, FROM, TO);
    expect(s.n).toBe(2);
    expect(s.arrivalsWape.h1).toBeCloseTo(6 / 28, 10);
    expect(s.arrivalsWape.h2).toBeNull(); // 2시간 전 예측 기록이 없다
    expect(s.from).toBe(toIsoKst(FROM));
    expect(s.to).toBe(toIsoKst(TO));
    // 결정 #27: 실제 비교된 첫 구간 시작(12:00) ~ 마지막 구간 끝(13:00)
    expect(s.spanFrom).toBe(toIsoKst(at(0)));
    expect(s.spanTo).toBe(toIsoKst(at(2)));
    // 결정 #28: 1시간 전 예측 비교 2건, 2시간 전 0건
    expect(s.nH1).toBe(2);
    expect(s.nH2).toBe(0);
  });

  it('1시간 전과 2시간 전 예측을 따로 잰다', () => {
    // 2시간 전: |9 − 12| + |22 − 16| = 9 → 9/28
    const s = summarizeAccuracy([fc(0, 1, 10), fc(1, 1, 20), fc(0, 2, 9), fc(1, 2, 22), act(0, 12), act(1, 16)], TARGET, FROM, TO);
    expect(s.n).toBe(2);
    expect(s.arrivalsWape.h1).toBeCloseTo(6 / 28, 10);
    expect(s.arrivalsWape.h2).toBeCloseTo(9 / 28, 10);
    expect([s.nH1, s.nH2]).toEqual([2, 2]);
  });

  it('1시간 전 · 2시간 전 비교 수를 따로 센다: 구간 0은 둘 다, 구간 1은 2시간 전만, 구간 3은 1시간 전만 → n 3 · nH1 2 · nH2 2', () => {
    const s = summarizeAccuracy([fc(0, 1, 10), fc(0, 2, 10), fc(1, 2, 10), fc(3, 1, 10), act(0, 10), act(1, 10), act(3, 10)], TARGET, FROM, TO);
    expect(s.n).toBe(3);
    expect([s.nH1, s.nH2]).toEqual([2, 2]);
    // 비교 구간은 12:00 · 12:30 · 13:30 → 12:00 ~ 14:00 (사이에 빈 구간이 있어도 첫 시작 ~ 마지막 끝)
    expect([s.spanFrom, s.spanTo]).toEqual([toIsoKst(at(0)), toIsoKst(at(4))]);
  });

  it('인도장이 다르면 다른 구간이다', () => {
    // T1E: 예측 10 · 실제 12, T2: 예측 5 · 실제 8 → (2 + 3) ÷ 20
    const s = summarizeAccuracy([fc(0, 1, 10), act(0, 12), fc(0, 1, 5, 0, 'T2'), act(0, 8, null, 'T2')], TARGET, FROM, TO);
    expect(s.n).toBe(2);
    expect(s.arrivalsWape.h1).toBeCloseTo(5 / 20, 10);
  });

  it('실제가 아직 없는 예측 · 예측이 없는 실제는 비교하지 않는다', () => {
    const s = summarizeAccuracy([fc(0, 1, 10), act(0, 12), fc(1, 1, 99), act(2, 50)], TARGET, FROM, TO);
    expect(s.n).toBe(1);
    expect(s.arrivalsWape.h1).toBeCloseTo(2 / 12, 10);
  });

  it('범위(from 이상 to 이하) 밖에서 시작한 구간은 뺀다', () => {
    const recs = [fc(0, 1, 10), act(0, 12), fc(1, 1, 20), act(1, 16)];
    const s = summarizeAccuracy(recs, TARGET, at(1), TO);
    expect(s.n).toBe(1);
    expect(s.arrivalsWape.h1).toBeCloseTo(4 / 16, 10);
  });

  it('같은 구간의 기록이 두 번 있으면(재시작) 나중 것을 쓴다', () => {
    const s = summarizeAccuracy([fc(0, 1, 99), fc(0, 1, 10), act(0, 99), act(0, 12)], TARGET, FROM, TO);
    expect(s.n).toBe(1);
    expect(s.arrivalsWape.h1).toBeCloseTo(2 / 12, 10);
  });

  it('기록 시각이 정각에서 조금 늦어도(수집 주기) 1시간 전 · 2시간 전으로 읽고, 그 밖의 간격은 버린다', () => {
    const late = (r: HistoryRecord, ms: number): HistoryRecord => ({ ...r, t: r.t + ms });
    const s = summarizeAccuracy([late(fc(0, 1, 10), 40_000), late(fc(0, 2, 9), 59_000), late(fc(0, 1, 77), -30 * MIN), act(0, 12)], TARGET, FROM, TO);
    expect(s.arrivalsWape.h1).toBeCloseTo(2 / 12, 10);
    expect(s.arrivalsWape.h2).toBeCloseTo(3 / 12, 10);
  });

  it('실제 도착 합이 0이면 오차를 낼 수 없으므로 null (0%가 아니다)', () => {
    const s = summarizeAccuracy([fc(0, 1, 3), act(0, 0)], TARGET, FROM, TO);
    expect(s.n).toBe(1);
    expect(s.arrivalsWape.h1).toBeNull();
  });
});

describe('summarizeAccuracy — 정체 예고 적중률 · 재현율', () => {
  // 목표 10분 → 정체 예고 = 예상 대기 20분 초과, 실제 초과도 같은 기준(결정 #25) = 평균 머문 시간 20분 초과.
  // 결정 #25 전에는 실제 초과 기준이 10분 초과였다: 구간 0 · 2의 실제 값을 14 → 24, 15 → 22로 바꿔 같은 판정을 유지한다
  const recs = [
    fc(0, 1, 1, 25), act(0, 1, 24), // 예고 O · 실제 초과 → 적중
    fc(1, 1, 1, 30), act(1, 1, 8), //  예고 O · 실제 이내 → 헛예고
    fc(2, 1, 1, 12), act(2, 1, 22), // 예고 X(주의 수준) · 실제 초과 → 놓침
    fc(3, 1, 1, 5), act(3, 1, 4), //   예고 X · 실제 이내
    fc(4, 1, 1, 40), act(4, 1, null), // 예고 O · 인도가 없어 실제 대기를 알 수 없음 → 판정에서 뺀다
  ];

  it('예고 2건 중 1건 적중 → 1/2, 실제 초과 2건 중 1건 예고 → 1/2', () => {
    const s = summarizeAccuracy(recs, TARGET, FROM, TO);
    expect(s.n).toBe(5);
    expect(s.jamPrecision).toBe(0.5);
    expect(s.jamRecall).toBe(0.5);
  });

  it('1시간 전 · 2시간 전 중 하나라도 정체를 예고했으면 예고한 구간이다', () => {
    // 구간 2: 2시간 전 예측이 정체(22분)를 예고 → 예고 3건 중 2건 적중, 실제 초과 2건 모두 예고
    const s = summarizeAccuracy([...recs, fc(2, 2, 1, 22)], TARGET, FROM, TO);
    expect(s.jamPrecision).toBeCloseTo(2 / 3, 10);
    expect(s.jamRecall).toBe(1);
  });

  it('손계산(결정 #25): 예측 대기 25분 · 실제 15분 · 목표 10분 → 예고 1, 적중 0 (예전 기준 실제 > 목표면 적중 1이었다)', () => {
    const recs = Array.from({ length: ACCURACY_MIN_BUCKETS }, (_, i) => [fc(i, 1, 1, i === 0 ? 25 : 0), act(i, 1, i === 0 ? 15 : 1)]).flat();
    const a = forecastAccuracy(recs, TARGET, FROM, TO)!;
    expect(a).toMatchObject({ jamForecast: 1, jamHit: 0, jamPrecision: 0, jamRecall: null });
  });

  it('경계값: 예상 대기가 목표의 정확히 2배면 정체 예고가 아니고, 실제 평균이 목표의 정확히 2배여도 초과가 아니다', () => {
    const s = summarizeAccuracy([fc(0, 1, 1, 20), act(0, 1, 20)], TARGET, FROM, TO);
    expect(s.jamPrecision).toBeNull();
    expect(s.jamRecall).toBeNull();
  });

  it('예고가 없으면 적중률은 null, 초과한 구간이 없으면 재현율은 null', () => {
    const noCall = summarizeAccuracy([fc(0, 1, 1, 5), act(0, 1, 25)], TARGET, FROM, TO);
    expect(noCall.jamPrecision).toBeNull();
    expect(noCall.jamRecall).toBe(0);
    const noOver = summarizeAccuracy([fc(0, 1, 1, 25), act(0, 1, 3)], TARGET, FROM, TO);
    expect(noOver.jamPrecision).toBe(0);
    expect(noOver.jamRecall).toBeNull();
  });
});

describe('summarizeAccuracy — 기록 시점 목표 대기 (결정 #50)', () => {
  it('예측 기록에 남은 목표 대기로 판정한다: 기록 목표 20분이면 예고 45분 > 40 · 실제 30분 ≤ 40 → 예고 1 · 적중 0 (지금 설정 10분이면 적중이었다)', () => {
    const r = { ...(fc(0, 1, 1, 45) as Extract<HistoryRecord, { kind: 'forecast' }>), targetWaitMin: 20 };
    const s = summarizeAccuracy([r, act(0, 1, 30)], TARGET, FROM, TO);
    expect(s.jamPrecision).toBe(0);
    expect(s.jamRecall).toBeNull();
    expect(s.targetFromSettings).toBe(false);
  });

  it('목표 대기가 없는 옛 기록은 지금 설정으로 판정하고 targetFromSettings = true', () => {
    // 지금 설정 10분: 예고 25 > 20, 실제 24 > 20 → 적중
    const s = summarizeAccuracy([oldFc(0, 1, 1, 25), act(0, 1, 24)], TARGET, FROM, TO);
    expect(s.jamPrecision).toBe(1);
    expect(s.targetFromSettings).toBe(true);
    // 기록 목표가 있는 구간만이면 false
    expect(summarizeAccuracy([fc(0, 1, 1, 25), act(0, 1, 24)], TARGET, FROM, TO).targetFromSettings).toBe(false);
  });

  it('한 구간의 1시간 전 · 2시간 전 기록의 목표가 다르면 더 최근(1시간 전) 기록의 목표 하나로 판정한다', () => {
    // 1시간 전: 목표 20 · 예측 30(≤ 40, 예고 X). 2시간 전: 목표 10 · 예측 25. 구간 목표 20 → 2시간 전 25 ≤ 40도 예고 X
    const h1 = { ...(fc(0, 1, 1, 30) as Extract<HistoryRecord, { kind: 'forecast' }>), targetWaitMin: 20 };
    const s = summarizeAccuracy([h1, fc(0, 2, 1, 25), act(0, 1, 45)], TARGET, FROM, TO);
    expect(s.jamPrecision).toBeNull(); // 예고 없음
    expect(s.jamRecall).toBe(0); //       실제 45 > 40 초과 1건, 예고 0
  });
});

describe('summarizeAccuracy — 표본 없음', () => {
  it('기록이 없으면 n = 0이고 모든 지표가 null', () => {
    expect(summarizeAccuracy([], TARGET, FROM, TO)).toEqual({
      n: 0, nH1: 0, nH2: 0, arrivalsWape: { h1: null, h2: null }, jamPrecision: null, jamRecall: null, from: toIsoKst(FROM), to: toIsoKst(TO),
      spanFrom: null, spanTo: null, actualProxy: 'goods-dwell', targetFromSettings: false, minBuckets: ACCURACY_MIN_BUCKETS,
    });
  });

  it('다른 종류의 기록(구간 요약 · 인사이트)은 무시한다', () => {
    const others: HistoryRecord[] = [{ kind: 'clusters', t: S, items: [] }, { kind: 'insight', t: S, headline: '특이사항 없음', source: 'rule' }];
    expect(summarizeAccuracy(others, TARGET, FROM, TO).n).toBe(0);
  });
});

describe('forecastAccuracy — 스냅샷용', () => {
  // 결정 #25: 실제 초과도 목표 × 2 기준이라 구간 0의 실제 값을 14 → 24로 바꿨다 (예전 기준 14 > 10과 같은 판정)
  const six = Array.from({ length: ACCURACY_MIN_BUCKETS }, (_, i) => [fc(i, 1, 10, i < 2 ? 25 : 0), act(i, 12, i === 0 ? 24 : 5)]).flat();

  it('비교한 구간이 6개 미만이면 null (집계 중)', () => {
    expect(ACCURACY_MIN_BUCKETS).toBe(6);
    expect(forecastAccuracy(six.slice(0, 10), TARGET, FROM, TO)).toBeNull();
    expect(forecastAccuracy([], TARGET, FROM, TO)).toBeNull();
  });

  it('6개 이상이면 요약에 정체 예고 건수 · 적중 건수를 더해 돌려준다', () => {
    // 도착: 구간마다 |10 − 12| = 2 → 12/72. 정체 예고 2건(구간 0 · 1) 중 구간 0만 실제 초과
    const a = forecastAccuracy(six, TARGET, FROM, TO)!;
    expect(a.n).toBe(6);
    expect(a.arrivalsWape.h1).toBeCloseTo(12 / 72, 10);
    expect(a).toMatchObject({ jamForecast: 2, jamHit: 1, jamPrecision: 0.5, jamRecall: 1 });
  });
});

describe('forecastHistoryRecords — 60분 · 120분 뒤 구간만 기록', () => {
  // 예측 구간은 30분 경계에 맞춘다 (결정 #33 — 예전 예측은 예측 시각(S + 20초)부터 잘랐다)
  const bucket = (i: number, arrivals: number, from = S) => ({
    start: toIsoKst(from + i * 30 * MIN), arrivals, pickups: arrivals + 1, backlog: 0, waitMin: i, requiredCounters: 2, level: 'ok' as const,
  });
  const gates = [{ gate: 'T1E' as GateCode, counters: 4, today: [0, 1, 2, 3, 4, 5].map((i) => bucket(i, 10 + i)) }];

  it('인도장마다 2건: 구간 2(60분 뒤) · 구간 4(120분 뒤). 구간 시작은 30분 경계에 맞춘다. 그때의 목표 대기도 남긴다(결정 #50)', () => {
    // 예측 시각 12:00:20 (경계 12:00을 20초 지남)
    const recs = forecastHistoryRecords({ gates, bucketMin: 30, targetWaitMin: 12 }, S + 20_000);
    expect(recs).toEqual([
      { kind: 'forecast', t: S + 20_000, gate: 'T1E', bucketStart: S + 60 * MIN, arrivals: 12, pickups: 13, waitMin: 2, requiredCounters: 2, counters: 4, targetWaitMin: 12 },
      { kind: 'forecast', t: S + 20_000, gate: 'T1E', bucketStart: S + 120 * MIN, arrivals: 14, pickups: 15, waitMin: 4, requiredCounters: 2, counters: 4, targetWaitMin: 12 },
    ]);
  });

  it('경계 기준으로 고른다: 예측 시각이 경계에서 7분 지나도(12:07) 13:00 · 14:00에 시작하는 구간을 남긴다', () => {
    const recs = forecastHistoryRecords({ gates, bucketMin: 30, targetWaitMin: 12 }, S + 7 * MIN);
    expect(recs.map((r) => r.kind === 'forecast' && [r.bucketStart, r.arrivals])).toEqual([[S + 60 * MIN, 12], [S + 120 * MIN, 14]]);
  });

  it('구간 시작이 경계 + 60 · 120분과 맞지 않는 예측(경계에 맞추지 않은 예측)은 남기지 않는다', () => {
    const unaligned = [{ ...gates[0]!, today: [0, 1, 2, 3, 4, 5].map((i) => bucket(i, 10 + i, S + 20_000)) }];
    expect(forecastHistoryRecords({ gates: unaligned, bucketMin: 30, targetWaitMin: 12 }, S + 20_000)).toEqual([]);
  });

  it('구간이 모자라면 있는 것만 남긴다', () => {
    const short = [{ ...gates[0]!, today: gates[0]!.today.slice(0, 3) }];
    expect(forecastHistoryRecords({ gates: short, bucketMin: 30, targetWaitMin: 12 }, S).map((r) => r.kind === 'forecast' && r.bucketStart)).toEqual([S + 60 * MIN]);
  });
});

describe('bucketActuals — 끝난 구간의 실제 값', () => {
  const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
    COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
    DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
  });
  /** 대면 빌: 판매 → (도착 02/31) → (인도 04/41). 시각은 12:00 기준 분 */
  function addBill(store: BillStore, billNo: string, o: { gate?: GateCode | null; arrived?: number; delivered?: number }) {
    store.apply(row(billNo, S - 300 * MIN, '00', '11'));
    const h: SaleBillHeader = {
      COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '1', SALE_DTTM: formatDbTime(S - 300 * MIN, 14),
      DPTR_DTTM: null, FLGT_NO: 'KE001', DEST_NM: null, DLV_GATE_CD: o.gate === undefined ? 'T1E' : o.gate, BRDG_GATE_NO: null, DLV_CUST_NO: null,
    };
    store.applyHeader(h);
    if (o.arrived !== undefined) store.apply(row(billNo, S + o.arrived * MIN, '02', '31'));
    if (o.delivered !== undefined) store.apply(row(billNo, S + o.delivered * MIN, '04', '41'));
  }

  it('구간 [12:00, 12:30)에 도착 · 인도한 건수와 인도된 빌의 도착→인도 평균 시간', () => {
    const s = new BillStore();
    addBill(s, 'A', { arrived: -40, delivered: 5 }); //   도착은 앞 구간, 인도 12:05 → 45분
    addBill(s, 'B', { arrived: 3, delivered: 18 }); //    도착 · 인도 모두 이 구간 → 15분
    addBill(s, 'C', { arrived: 29 }); //                  도착만
    addBill(s, 'D', { arrived: 30 }); //                  12:30 도착 → 다음 구간
    addBill(s, 'E', { arrived: -10, delivered: 30 }); //  12:30 인도 → 다음 구간
    addBill(s, 'F', { arrived: 10, gate: 'T2' }); //      다른 인도장
    addBill(s, 'G', { arrived: 10, gate: null }); //      인도장 모름 → 세지 않는다
    const a = bucketActuals(s, S, 30);
    // T1E: 도착 B · C = 2건, 인도 A · B = 2건, 평균 (45 + 15) ÷ 2 = 30분
    expect(a.T1E).toEqual({ arrivals: 2, delivered: 2, avgWaitMin: 30 });
    expect(a.T2).toEqual({ arrivals: 1, delivered: 0, avgWaitMin: null });
    expect(a.T1W).toEqual({ arrivals: 0, delivered: 0, avgWaitMin: null });
    expect(a.CON).toEqual({ arrivals: 0, delivered: 0, avgWaitMin: null });
  });

  it('도착 기록 없이 인도된 빌은 인도 건수에만 세고 평균 시간에는 넣지 않는다', () => {
    const s = new BillStore();
    addBill(s, 'A', { delivered: 5 });
    expect(bucketActuals(s, S, 30).T1E).toEqual({ arrivals: 0, delivered: 1, avgWaitMin: null });
    addBill(s, 'B', { arrived: 1, delivered: 8 }); // 7분
    addBill(s, 'C', { arrived: 2, delivered: 12 }); // 10분 → 평균 8.5분
    expect(bucketActuals(s, S, 30).T1E).toEqual({ arrivals: 2, delivered: 3, avgWaitMin: 8.5 });
  });
});
