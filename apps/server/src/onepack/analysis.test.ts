import { describe, expect, it } from 'vitest';
import { parseDbTime, type GateCode } from '@ax/shared';
import { analyzeOnePack, groupStat, median, percentile90, rateDiff, verdictOf } from './analysis.js';
import type { SplitInfo } from './split.js';

const at = (s: string) => parseDbTime(s);
const DATE = '20261215';
const DEP = at('20261215090000');
/** 출국(09:00)이 지난 시각 */
const AFTER = at('20261215120000');
const OPTS = { minSample: 30, mergeMinPerBill: 4 };

let seq = 0;
/** 고객 묶음 하나의 지표. 기본: T1E, 빌 2건이 한 번에 접수 · 인도 전 */
function info(over: Partial<SplitInfo> = {}): SplitInfo {
  const gate: GateCode = over.gate ?? 'T1E';
  const billCount = over.billCount ?? 2;
  return {
    key: `${gate}|${DATE}|A${String(++seq).padStart(4, '0')}`, gate, depAt: DEP, billCount, receivedCount: billCount,
    batches: 1, split: false, firstAt: at('20261214200000'), lastAt: at('20261214200000'), spreadMin: 0,
    lateBills: 0, lateAt: [], complete: true, undelivered: false, deliveredAt: null, handoverMin: null,
    ...over,
  };
}
/** 분할 고객: 늦은 빌 1건이 lateAt에 접수 */
const splitOf = (over: Partial<SplitInfo> = {}) =>
  info({ batches: 2, split: true, lateBills: 1, lateAt: [at('20261214230500')], lastAt: at('20261214230500'), spreadMin: 185, ...over });
/** n명 중 앞의 bad명이 미인도 */
const many = (n: number, bad: number, make: (over: Partial<SplitInfo>) => SplitInfo) =>
  Array.from({ length: n }, (_, i) => make({ undelivered: i < bad }));

describe('rateDiff · verdictOf — 손계산 예제', () => {
  it('1. 원패킹 200명 중 10명(5%), 분할 100명 중 12명(12%) → 0.07, 구간 [−0.0005, 0.1405], 차이 없음', () => {
    // 표준오차 sqrt(0.05×0.95/200 + 0.12×0.88/100) = sqrt(0.0002375 + 0.001056) = 0.03597
    const d = rateDiff({ n: 200, bad: 10 }, { n: 100, bad: 12 })!;
    expect(d.value).toBeCloseTo(0.07, 10);
    expect(d.low).toBeCloseTo(-0.0005, 4);
    expect(d.high).toBeCloseTo(0.1405, 4);
    expect(verdictOf(200, 100, d, 30)).toBe('no-difference');
  });

  it('2. 원패킹 400명 중 20명, 분할 200명 중 24명 → 0.07, 구간 [0.0202, 0.1198], 분할이 높음', () => {
    // 표준오차 sqrt(0.05×0.95/400 + 0.12×0.88/200) = sqrt(0.00011875 + 0.000528) = 0.02543
    const d = rateDiff({ n: 400, bad: 20 }, { n: 200, bad: 24 })!;
    expect(d.value).toBeCloseTo(0.07, 10);
    expect(d.low).toBeCloseTo(0.0202, 4);
    expect(d.high).toBeCloseTo(0.1198, 4);
    expect(verdictOf(400, 200, d, 30)).toBe('split-worse');
  });

  it('3. 분할 12명, minSample 30 → 표본 부족. 차이는 그대로 계산해 준다', () => {
    const d = rateDiff({ n: 400, bad: 20 }, { n: 12, bad: 6 });
    expect(d).not.toBeNull();
    expect(d!.value).toBeCloseTo(0.45, 10);
    // 구간이 0보다 한참 위여도 표본이 모자라면 판정하지 않는다
    expect(d!.low).toBeGreaterThan(0);
    expect(verdictOf(400, 12, d, 30)).toBe('insufficient');
  });

  it('반대 방향이면 onepack-worse, 한쪽이 0명이면 차이 null · 표본 부족', () => {
    const d = rateDiff({ n: 200, bad: 24 }, { n: 400, bad: 20 })!;
    expect(d.value).toBeCloseTo(-0.07, 10);
    expect(verdictOf(200, 400, d, 30)).toBe('onepack-worse');
    expect(rateDiff({ n: 0, bad: 0 }, { n: 100, bad: 12 })).toBeNull();
    expect(verdictOf(0, 100, null, 0)).toBe('insufficient');
  });

  it('표본이 정확히 minSample이면 판정한다 (미만일 때만 부족)', () => {
    const d = rateDiff({ n: 400, bad: 20 }, { n: 30, bad: 15 })!;
    expect(verdictOf(400, 30, d, 30)).toBe('split-worse');
    expect(verdictOf(400, 29, d, 30)).toBe('insufficient');
  });
});

describe('median · percentile90 — 손계산 예제 4', () => {
  it('중앙값: [10, 20, 90] → 20, [10, 20, 30, 90] → 25', () => {
    expect(median([90, 10, 20])).toBe(20);
    expect(median([10, 90, 30, 20])).toBe(25);
    expect(median([])).toBeNull();
  });
  it('P90: 정렬 후 ceil(0.9 × n)번째 — 10개면 9번째 값 90', () => {
    expect(percentile90([100, 90, 80, 70, 60, 50, 40, 30, 20, 10])).toBe(90);
    // 3개: ceil(2.7) = 3번째, 1개: 1번째
    expect(percentile90([10, 20, 90])).toBe(90);
    expect(percentile90([7])).toBe(7);
    expect(percentile90([])).toBeNull();
  });
});

describe('groupStat', () => {
  it('고객 · 빌 수, 미인도 고객 비율, 인도까지 시간(값이 있는 고객만)', () => {
    const s = groupStat([
      info({ billCount: 2, handoverMin: 10 }), info({ billCount: 3, handoverMin: 20 }),
      info({ billCount: 2, handoverMin: 90 }), info({ billCount: 5, undelivered: true }),
    ]);
    expect(s).toEqual({ customers: 4, bills: 12, undeliveredRate: 0.25, handoverMedianMin: 20, handoverP90Min: 90 });
  });
  it('고객이 없으면 비율 · 시간 모두 null', () => {
    expect(groupStat([])).toEqual({ customers: 0, bills: 0, undeliveredRate: null, handoverMedianMin: null, handoverP90Min: null });
  });
});

describe('analyzeOnePack', () => {
  it('예제 1을 통째로: 원패킹 200명(미인도 10) · 분할 100명(미인도 12) → no-difference', () => {
    const r = analyzeOnePack(DATE, [...many(200, 10, info), ...many(100, 12, splitOf)], AFTER, OPTS, 3);
    expect(r.date).toBe(DATE);
    expect(r.noKey).toBe(3);
    expect(r.onePack.customers).toBe(200);
    expect(r.onePack.bills).toBe(400);
    expect(r.onePack.undeliveredRate).toBeCloseTo(0.05, 10);
    expect(r.split.customers).toBe(100);
    expect(r.split.undeliveredRate).toBeCloseTo(0.12, 10);
    expect(r.undeliveredDiff!.value).toBeCloseTo(0.07, 10);
    expect(r.undeliveredDiff!.low).toBeCloseTo(-0.0005, 4);
    expect(r.undeliveredDiff!.high).toBeCloseTo(0.1405, 4);
    expect(r.verdict).toBe('no-difference');
  });

  it('예제 2를 통째로 → split-worse', () => {
    const r = analyzeOnePack(DATE, [...many(400, 20, info), ...many(200, 24, splitOf)], AFTER, OPTS, 0);
    expect(r.undeliveredDiff!.low).toBeCloseTo(0.0202, 4);
    expect(r.undeliveredDiff!.high).toBeCloseTo(0.1198, 4);
    expect(r.verdict).toBe('split-worse');
  });

  it('예제 3: 분할 12명이면 insufficient, undeliveredDiff는 있다', () => {
    const r = analyzeOnePack(DATE, [...many(400, 20, info), ...many(12, 6, splitOf)], AFTER, OPTS, 0);
    expect(r.split.customers).toBe(12);
    expect(r.verdict).toBe('insufficient');
    expect(r.undeliveredDiff!.value).toBeCloseTo(0.45, 10);
  });

  it('예제 5: 늦은 빌 45건 × 건당 4분 → 180분, 3인시. 인도장별로도 나눈다', () => {
    const infos = [
      ...Array.from({ length: 10 }, () => splitOf({ gate: 'T1E', billCount: 4, lateBills: 3, lateAt: [1, 2, 3].map(() => at('20261214230500')) })),
      ...Array.from({ length: 15 }, () => splitOf({ gate: 'T2', billCount: 2, lateBills: 1 })),
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.workload.lateBills).toBe(45);
    expect(r.workload.estimated).toBe(true);
    expect(r.workload.minPerBill).toBe(4);
    expect(r.workload.totalMin).toBe(180);
    expect(r.workload.personHours).toBe(3);
    expect(r.workload.byGate).toEqual([
      { gate: 'T1E', totalMin: 120 }, { gate: 'T1W', totalMin: 0 }, { gate: 'CON', totalMin: 0 }, { gate: 'T2', totalMin: 60 },
    ]);
    // 건당 작업시간은 인자를 그대로 쓴다
    expect(analyzeOnePack(DATE, infos, AFTER, { minSample: 30, mergeMinPerBill: 2.5 }, 0).workload.totalMin).toBe(112.5);
  });

  it('예제 6: 빌 1건 고객 50명은 onePack · split · occurrence 어디에도 세지 않는다', () => {
    const singles = Array.from({ length: 50 }, (_, i) => info({ billCount: 1, receivedCount: 1, undelivered: i < 5 }));
    const r = analyzeOnePack(DATE, [...singles, info(), splitOf()], AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(1);
    expect(r.split.customers).toBe(1);
    expect(r.occurrence.customers).toBe(2);
    expect(r.occurrence.byBatches).toEqual([
      { batches: '1', customers: 1 }, { batches: '2', customers: 1 }, { batches: '3+', customers: 0 },
    ]);
    expect(r.byBillCount.reduce((a, b) => a + b.onePack.customers + b.split.customers, 0)).toBe(2);
  });

  it('비교는 출국이 지난 고객만, 발생 현황은 출국 전 고객도 센다', () => {
    const later = at('20261215230000'); // 같은 출국일, now 이후 출국
    const infos = [info(), splitOf(), info({ depAt: later }), splitOf({ depAt: later }), splitOf({ depAt: null })];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(1);
    expect(r.split.customers).toBe(1);
    expect(r.occurrence.customers).toBe(5);
    expect(r.occurrence.splitCustomers).toBe(3);
    expect(r.occurrence.splitRate).toBeCloseTo(0.6, 10);
    expect(r.occurrence.lateBills).toBe(3);
  });

  it('출국일이 다른 고객은 뺀다 (키의 출국일 기준)', () => {
    const other = info({ key: 'T1E|20261216|A9999' });
    const r = analyzeOnePack(DATE, [info(), other], AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(1);
    expect(r.occurrence.customers).toBe(1);
  });

  it('접수된 물건이 없는 고객은 원패킹도 분할도 아니다 — 비교 · 발생 현황에서 뺀다', () => {
    const none = info({ receivedCount: 0, batches: 0, firstAt: null, lastAt: null, complete: false, undelivered: true });
    const r = analyzeOnePack(DATE, [none, info()], AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(1);
    expect(r.onePack.undeliveredRate).toBe(0);
    expect(r.occurrence.customers).toBe(1);
  });

  it('빌 수 구간별 비교: 2-3 · 4-8 · 9+ (경계 3 | 4, 8 | 9)', () => {
    const infos = [
      info({ billCount: 2 }), info({ billCount: 3, undelivered: true }), splitOf({ billCount: 3 }),
      info({ billCount: 4 }), splitOf({ billCount: 8, undelivered: true }),
      splitOf({ billCount: 9 }), splitOf({ billCount: 13 }),
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.byBillCount.map((b) => [b.bucket, b.onePack.customers, b.split.customers])).toEqual([
      ['2-3', 2, 1], ['4-8', 1, 1], ['9+', 0, 2],
    ]);
    expect(r.byBillCount[0].onePack.undeliveredRate).toBe(0.5);
    expect(r.byBillCount[0].undeliveredDiff!.value).toBeCloseTo(-0.5, 10);
    expect(r.byBillCount[1].undeliveredDiff!.value).toBeCloseTo(1, 10);
    // 한쪽 집단이 비면 차이를 내지 않는다
    expect(r.byBillCount[2].undeliveredDiff).toBeNull();
  });

  it('발생 현황: 인도장별 · 늦은 빌 접수 시(KST)별 · 회차 수 분포', () => {
    const infos = [
      info({ gate: 'T1E' }),
      // 20:54 첫 접수, 늦은 빌 6건이 다음 날 00:23
      splitOf({ gate: 'T1E', billCount: 13, lateBills: 6, lateAt: Array.from({ length: 6 }, () => at('20261215002310')) }),
      // 3회: 늦은 빌이 23:05, 23:59에 한 건씩
      splitOf({ gate: 'T2', billCount: 3, batches: 3, lateBills: 2, lateAt: [at('20261214230500'), at('20261214235959')] }),
      info({ gate: 'CON', billCount: 4 }),
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.occurrence.customers).toBe(4);
    expect(r.occurrence.splitCustomers).toBe(2);
    expect(r.occurrence.splitRate).toBe(0.5);
    expect(r.occurrence.lateBills).toBe(8);
    expect(r.occurrence.byGate).toEqual([
      { gate: 'T1E', customers: 2, splitCustomers: 1, lateBills: 6 },
      { gate: 'T1W', customers: 0, splitCustomers: 0, lateBills: 0 },
      { gate: 'CON', customers: 1, splitCustomers: 0, lateBills: 0 },
      { gate: 'T2', customers: 1, splitCustomers: 1, lateBills: 2 },
    ]);
    expect(r.occurrence.byHour).toHaveLength(24);
    expect(r.occurrence.byHour.map((h) => h.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(r.occurrence.byHour.filter((h) => h.lateBills > 0)).toEqual([{ hour: 0, lateBills: 6 }, { hour: 23, lateBills: 2 }]);
    expect(r.occurrence.byBatches).toEqual([
      { batches: '1', customers: 2 }, { batches: '2', customers: 1 }, { batches: '3+', customers: 1 },
    ]);
    expect(r.workload.lateBills).toBe(8);
  });

  it('인도까지 시간: 집단별 중앙값 · P90', () => {
    const infos = [
      info({ handoverMin: 10 }), info({ handoverMin: 20 }), info({ handoverMin: 30 }), info({ handoverMin: 90 }), info({ undelivered: true }),
      splitOf({ handoverMin: 10 }), splitOf({ handoverMin: 20 }), splitOf({ handoverMin: 90 }),
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.onePack.handoverMedianMin).toBe(25);
    expect(r.onePack.handoverP90Min).toBe(90);
    expect(r.split.handoverMedianMin).toBe(20);
  });

  it('자료가 없으면 0과 null로 채우고 insufficient', () => {
    const r = analyzeOnePack(DATE, [], AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(0);
    expect(r.undeliveredDiff).toBeNull();
    expect(r.verdict).toBe('insufficient');
    expect(r.occurrence.splitRate).toBeNull();
    expect(r.workload).toMatchObject({ lateBills: 0, totalMin: 0, personHours: 0 });
  });

  it('같은 입력이면 now만으로 결과가 정해진다 (출국 전이면 비교 대상이 아니다)', () => {
    const infos = [...many(40, 2, info), ...many(40, 10, splitOf)];
    const before = analyzeOnePack(DATE, infos, at('20261215080000'), OPTS, 0);
    expect(before.onePack.customers).toBe(0);
    expect(before.verdict).toBe('insufficient');
    expect(before.occurrence.customers).toBe(80);
    expect(analyzeOnePack(DATE, infos, AFTER, OPTS, 0).onePack.customers).toBe(40);
  });
});
