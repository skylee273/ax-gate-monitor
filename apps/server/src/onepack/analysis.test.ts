import { describe, expect, it } from 'vitest';
import { parseDbTime, toIsoKst, type GateCode } from '@ax/shared';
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
  // 출국 판정 시각(departAt)을 따로 주지 않으면 헤더 출국 시각(depAt)과 같다 (운항 정보 없음)
  const departAt = 'departAt' in over ? over.departAt! : 'depAt' in over ? over.depAt! : DEP;
  return {
    key: `${gate}|${DATE}|A${String(++seq).padStart(4, '0')}`, gate, depAt: DEP, departAt, billCount, receivedCount: billCount,
    batches: 1, split: false, firstAt: at('20261214200000'), lastAt: at('20261214200000'), spreadMin: 0,
    lateBills: 0, lateAt: [], complete: true, undelivered: false, deliveredAt: null, handoverMin: null, canceledBills: 0,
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
    // 결정 #46: 출국일(12-15) 당일 접수는 byHour, 전날(12-14) 접수는 byHourPrevDay로 나눈다.
    // 예전 기대값은 byHour 하나에 {0시 6건, 23시 2건}이었다 — 23:05 · 23:59는 전날 접수라 byHourPrevDay로 옮겨 간다
    expect(r.occurrence.byHour.filter((h) => h.lateBills > 0)).toEqual([{ hour: 0, lateBills: 6 }]);
    expect(r.occurrence.byHourPrevDay).toHaveLength(24);
    expect(r.occurrence.byHourPrevDay!.filter((h) => h.lateBills > 0)).toEqual([{ hour: 23, lateBills: 2 }]);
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

describe('analyzeOnePack — 결정 #40 #41 #45: 계산 조건 · 취소 · 계산 시각', () => {
  it('계산에 쓴 minSample · mergeMinPerBill, 계산 시각(ISO KST), 취소 빌 수를 싣는다', () => {
    const r = analyzeOnePack(DATE, [info()], AFTER, { minSample: 12, mergeMinPerBill: 2.5 }, 0, 7);
    expect(r.minSample).toBe(12);
    expect(r.mergeMinPerBill).toBe(2.5);
    expect(r.computedAt).toBe('2026-12-15T12:00:00+09:00');
    expect(r.computedAt).toBe(toIsoKst(AFTER));
    expect(r.canceledBills).toBe(7);
    // 취소 수를 주지 않으면 0
    expect(analyzeOnePack(DATE, [info()], AFTER, OPTS, 0).canceledBills).toBe(0);
  });

  it('일부만 취소된 고객 수: 이 출국일 고객 중 canceledBills ≥ 1 (빌 1건만 남은 고객도 센다). 판단은 남은 빌로 한다', () => {
    const infos = [
      info({ canceledBills: 1 }), // 남은 2건 원패킹 — 비교에 원패킹으로 들어간다
      splitOf({ canceledBills: 2 }),
      info({ billCount: 1, receivedCount: 1, canceledBills: 1 }), // 남은 1건 — 비교 · 발생 현황 밖이지만 일부 취소 고객이다
      info(),
      info({ key: 'T1E|20261216|A9999', canceledBills: 1 }), // 다른 출국일
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, OPTS, 0);
    expect(r.partlyCanceledCustomers).toBe(3);
    expect(r.onePack.customers).toBe(2);
    expect(r.split.customers).toBe(1);
  });
});

describe('analyzeOnePack — 결정 #43: 일부만 도착 고객 분리', () => {
  it('출국이 지난 고객 중 접수 < 빌 수는 partial로 빼고, 비교에는 모두 접수된 고객만 넣는다', () => {
    const infos = [
      // 모두 접수: 원패킹 3명(미인도 1) · 분할 2명(미인도 0)
      info({ undelivered: true }), info(), info(), splitOf(), splitOf(),
      // 일부만 도착 4명: 빌 3건 중 1~2건 접수, 미인도 3명 → 미인도 비율 3/4 = 0.75
      info({ billCount: 3, receivedCount: 2, complete: false, undelivered: true }),
      info({ billCount: 3, receivedCount: 1, complete: false, undelivered: true }),
      splitOf({ billCount: 3, receivedCount: 2, complete: false, undelivered: true }),
      info({ billCount: 2, receivedCount: 1, complete: false }),
      // 한 건도 접수되지 않은 고객 2명 (빌 2건 이상)
      info({ receivedCount: 0, batches: 0, firstAt: null, lastAt: null, complete: false, undelivered: true }),
      info({ billCount: 4, receivedCount: 0, batches: 0, firstAt: null, lastAt: null, complete: false }),
      // 출국 전 일부 도착 — partial이 아니다 (아직 오는 중일 수 있다)
      info({ billCount: 3, receivedCount: 1, complete: false, departAt: at('20261215230000') }),
    ];
    const r = analyzeOnePack(DATE, infos, AFTER, { minSample: 1, mergeMinPerBill: 4 }, 0);
    expect(r.onePack.customers).toBe(3);
    expect(r.onePack.undeliveredRate).toBeCloseTo(1 / 3, 10);
    expect(r.split.customers).toBe(2);
    expect(r.split.undeliveredRate).toBe(0);
    expect(r.partial).toEqual({ customers: 4, undeliveredRate: 0.75 });
    expect(r.noneReceived).toBe(2);
    expect(r.byBillCount.reduce((a, b) => a + b.onePack.customers + b.split.customers, 0)).toBe(5);
    // 발생 현황은 그대로 접수가 한 건이라도 있는 빌 2건 이상 고객 전체(출국 전 포함): 5 + 4 + 1 = 10
    expect(r.occurrence.customers).toBe(10);
  });

  it('partial 고객이 없으면 0명 · 비율 null', () => {
    const r = analyzeOnePack(DATE, [info()], AFTER, OPTS, 0);
    expect(r.partial).toEqual({ customers: 0, undeliveredRate: null });
    expect(r.noneReceived).toBe(0);
  });
});

describe('analyzeOnePack — 결정 #44: 출국 판정은 departAt (운항 변경 출발)', () => {
  it('헤더 출국(09:00)은 지났어도 변경 출발(13:00)이 now(12:00) 뒤면 비교에 넣지 않는다', () => {
    const delayed = info({ departAt: at('20261215130000') });
    const r = analyzeOnePack(DATE, [delayed, info()], AFTER, OPTS, 0);
    expect(r.onePack.customers).toBe(1);
    expect(r.occurrence.customers).toBe(2);
    // 반대로 헤더 출국은 now 뒤여도 변경 출발(당겨짐)이 지났으면 넣는다
    const early = info({ depAt: at('20261215130000'), departAt: at('20261215110000') });
    expect(analyzeOnePack(DATE, [early], AFTER, OPTS, 0).onePack.customers).toBe(1);
  });
});

describe('analyzeOnePack — 결정 #46: 늦은 빌을 출국일 당일 / 전날 접수로 나눈다', () => {
  it('출국일 12-15: 12-15 00:23 · 12-15 08:10 → byHour 0시 · 8시, 12-14 23:05 · 12-14 21:00 → byHourPrevDay 23시 · 21시', () => {
    const s = splitOf({
      billCount: 5, batches: 4, lateBills: 4,
      lateAt: [at('20261214210000'), at('20261214230500'), at('20261215002300'), at('20261215081000')],
    });
    const r = analyzeOnePack(DATE, [s], AFTER, OPTS, 0);
    expect(r.occurrence.byHour.filter((h) => h.lateBills > 0)).toEqual([{ hour: 0, lateBills: 1 }, { hour: 8, lateBills: 1 }]);
    expect(r.occurrence.byHourPrevDay!.filter((h) => h.lateBills > 0)).toEqual([{ hour: 21, lateBills: 1 }, { hour: 23, lateBills: 1 }]);
    expect(r.occurrence.lateBills).toBe(4);
  });

  it('출국일 이틀 전 접수도 byHourPrevDay에 넣는다 (두 표의 합 = lateBills)', () => {
    const s = splitOf({ lateAt: [at('20261213220000')] });
    const r = analyzeOnePack(DATE, [s], AFTER, OPTS, 0);
    expect(r.occurrence.byHourPrevDay!.filter((h) => h.lateBills > 0)).toEqual([{ hour: 22, lateBills: 1 }]);
    const total = [...r.occurrence.byHour, ...r.occurrence.byHourPrevDay!].reduce((a, h) => a + h.lateBills, 0);
    expect(total).toBe(r.occurrence.lateBills);
  });
});

describe('결정 #47: 두 집단 비율이 모두 0 또는 모두 1이면 구간 없음', () => {
  it('rateDiff: 0/40 vs 0/40 → 차이 0, 구간 null. 40/40 vs 30/30 → 같다', () => {
    expect(rateDiff({ n: 40, bad: 0 }, { n: 40, bad: 0 })).toEqual({ value: 0, low: null, high: null });
    expect(rateDiff({ n: 40, bad: 40 }, { n: 30, bad: 30 })).toEqual({ value: 0, low: null, high: null });
    // 한쪽만 0이면 그대로 계산: 0/40 vs 3/40 → 0.075, se = sqrt(0.075×0.925/40) = 0.041646, 구간 [−0.0066, 0.1566]
    const d = rateDiff({ n: 40, bad: 0 }, { n: 40, bad: 3 })!;
    expect(d.low).toBeCloseTo(-0.0066, 4);
    expect(d.high).toBeCloseTo(0.1566, 4);
  });

  it('verdictOf: 구간이 없으면 no-difference. 표본이 모자라면 여전히 insufficient', () => {
    const d = { value: 0, low: null, high: null };
    expect(verdictOf(40, 40, d, 30)).toBe('no-difference');
    expect(verdictOf(40, 10, d, 30)).toBe('insufficient');
  });

  it('analyzeOnePack: 원패킹 40명 · 분할 40명 모두 인도 → no-difference, 구간 null', () => {
    const r = analyzeOnePack(DATE, [...many(40, 0, info), ...many(40, 0, splitOf)], AFTER, OPTS, 0);
    expect(r.undeliveredDiff).toEqual({ value: 0, low: null, high: null });
    expect(r.verdict).toBe('no-difference');
  });
});
