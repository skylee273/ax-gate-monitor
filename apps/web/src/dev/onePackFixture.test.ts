import { describe, expect, it } from 'vitest';
import { fixtureOnePack, fixtureOnePackDays, fixtureOnePackRange, rateDiff, splitTotal, verdictOf } from './onePackFixture';

describe('splitTotal (가장 큰 나머지 배분)', () => {
  it('같은 가중치는 앞쪽부터 나머지를 받는다: 10 → 4 · 3 · 3', () => {
    expect(splitTotal(10, [1, 1, 1])).toEqual([4, 3, 3]);
  });
  it('7을 2:1:0으로 나누면 4.67 · 2.33 · 0 → 5 · 2 · 0 (나머지는 소수부가 큰 쪽)', () => {
    expect(splitTotal(7, [2, 1, 0])).toEqual([5, 2, 0]);
  });
  it('가중치 합이 0이면 모두 0', () => {
    expect(splitTotal(5, [0, 0])).toEqual([0, 0]);
  });
});

describe('rateDiff (분할 − 원패킹, 정규 근사 95% 구간)', () => {
  it('손 계산: 원패킹 5/100, 분할 10/50 → 차 0.15, 구간 0.0312~0.2688', () => {
    // se = sqrt(0.05·0.95/100 + 0.2·0.8/50) = sqrt(0.003675) = 0.060622, 1.96·se = 0.118819
    const d = rateDiff({ customers: 100, undelivered: 5 }, { customers: 50, undelivered: 10 })!;
    expect(d.value).toBeCloseTo(0.15, 6);
    expect(d.low!).toBeCloseTo(0.031181, 5);
    expect(d.high!).toBeCloseTo(0.268819, 5);
  });
  it('한쪽 집단이 비면 null', () => {
    expect(rateDiff({ customers: 0, undelivered: 0 }, { customers: 10, undelivered: 1 })).toBeNull();
  });
  it('두 비율이 모두 0이면 구간 없음 (결정 #47)', () => {
    expect(rateDiff({ customers: 40, undelivered: 0 }, { customers: 35, undelivered: 0 })).toEqual({ value: 0, low: null, high: null });
  });
});

describe('verdictOf', () => {
  it('표본이 최소 고객 수 미만이면 insufficient', () => {
    expect(verdictOf({ value: 0.1, low: 0.05, high: 0.15 }, 29, 100, 30)).toBe('insufficient');
  });
  it('구간이 0보다 위 → split-worse, 0을 포함 → no-difference, 0보다 아래 → onepack-worse', () => {
    expect(verdictOf({ value: 0.1, low: 0.05, high: 0.15 }, 30, 30, 30)).toBe('split-worse');
    expect(verdictOf({ value: 0.01, low: -0.02, high: 0.04 }, 30, 30, 30)).toBe('no-difference');
    expect(verdictOf({ value: -0.1, low: -0.15, high: -0.05 }, 30, 30, 30)).toBe('onepack-worse');
  });
});

describe('fixtureOnePack (데모 원패킹 분석)', () => {
  it('표본 날짜는 12월 1일 ~ 14일, 없는 날짜는 null', () => {
    const days = fixtureOnePackDays();
    expect(days[0]).toBe('20261201');
    expect(days.at(-1)).toBe('20261214');
    expect(days).toHaveLength(14);
    expect(fixtureOnePack('20261130')).toBeNull();
  });

  it.each(fixtureOnePackDays())('%s: 부분 합이 전체와 맞는다', (date) => {
    const a = fixtureOnePack(date)!;
    const occ = a.occurrence;
    expect(occ.byGate.reduce((n, g) => n + g.customers, 0)).toBe(occ.customers);
    expect(occ.byGate.reduce((n, g) => n + g.splitCustomers, 0)).toBe(occ.splitCustomers);
    expect(occ.byGate.reduce((n, g) => n + g.lateBills, 0)).toBe(occ.lateBills);
    expect(occ.byBatches.reduce((n, b) => n + b.customers, 0)).toBe(occ.customers);
    expect(occ.byBatches[0].customers).toBe(occ.customers - occ.splitCustomers);
    const hourSum = occ.byHour.reduce((n, h) => n + h.lateBills, 0) + (occ.byHourPrevDay ?? []).reduce((n, h) => n + h.lateBills, 0);
    expect(hourSum).toBe(occ.lateBills);
    expect(a.byBillCount.reduce((n, b) => n + b.onePack.customers, 0)).toBe(a.onePack.customers);
    expect(a.byBillCount.reduce((n, b) => n + b.split.customers, 0)).toBe(a.split.customers);
    expect(a.workload.lateBills).toBe(occ.lateBills);
    expect(a.workload.totalMin).toBe(occ.lateBills * a.workload.minPerBill);
    expect(a.workload.byGate.reduce((n, g) => n + g.totalMin, 0)).toBe(a.workload.totalMin);
    expect(a.workload.estimated).toBe(true);
  });

  it('14일(오늘 · 진행 중)은 기준 시각 14:32 계산, 1일은 옛 기록 꼴(partial · minSample null)', () => {
    expect(fixtureOnePack('20261214')!.computedAt).toBe('2026-12-14T14:32:07+09:00');
    const old = fixtureOnePack('20261201')!;
    expect(old.partial).toBeNull();
    expect(old.minSample).toBeNull();
    expect(old.occurrence.byHourPrevDay).toBeNull();
  });

  it('추이 행은 범위 안의 표본 날짜만, 분석 값과 같다', () => {
    const rows = fixtureOnePackRange('20261210', '20261220');
    expect(rows.map((r) => r.date)).toEqual(['20261210', '20261211', '20261212', '20261213', '20261214']);
    const a = fixtureOnePack('20261213')!;
    expect(rows[3]).toEqual({
      date: '20261213', splitRate: a.occurrence.splitRate, lateBills: a.occurrence.lateBills,
      onePackUndeliveredRate: a.onePack.undeliveredRate, splitUndeliveredRate: a.split.undeliveredRate,
    });
  });
});

describe('진행 중인 오늘', () => {
  it('14일 당일 접수 늦은 빌은 기준 시각(14시) 뒤 시간대에 없다', () => {
    const a = fixtureOnePack('20261214')!;
    expect(a.occurrence.byHour.filter((h) => h.hour > 14).every((h) => h.lateBills === 0)).toBe(true);
  });
});
