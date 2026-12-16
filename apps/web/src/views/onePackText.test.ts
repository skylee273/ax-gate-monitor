import { describe, expect, it } from 'vitest';
import type { GroupStat, OnePackAnalysis } from '@ax/shared';
import { barPct, bucketDiffText, bucketLabel, minText, pct, pickDate, trendRange, verdictLine, workloadLine } from './onePackText';

const stat = (customers: number, undeliveredRate: number | null = null): GroupStat => ({
  customers, bills: customers * 2, undeliveredRate, handoverMedianMin: null, handoverP90Min: null,
});

describe('pct', () => {
  it('비율을 소수 1자리 %로, 없으면 –', () => {
    expect(pct(0.123)).toBe('12.3%');
    expect(pct(null)).toBe('–');
    expect(pct(0)).toBe('0.0%');
    expect(pct(1)).toBe('100.0%');
    // 분할 42명 ÷ 대상 530명 = 0.07924… → 7.9%
    expect(pct(42 / 530)).toBe('7.9%');
  });
});

describe('minText', () => {
  it('분은 받은 값 그대로, 없으면 –', () => {
    expect(minText(8.1)).toBe('8.1분');
    expect(minText(14)).toBe('14분');
    expect(minText(null)).toBe('–');
  });
});

describe('verdictLine', () => {
  it('split-worse: step 문서의 예', () => {
    expect(verdictLine({ verdict: 'split-worse', undeliveredDiff: { value: 0.07, low: 0.0202, high: 0.1198 }, onePack: stat(400), split: stat(100) }, 30)).toBe(
      '분할 고객의 미인도 비율이 원패킹보다 7.0%p 높습니다 (95% 구간 2.0~12.0%p). 상관관계이며 원인으로 단정할 수 없습니다.',
    );
  });

  it('no-difference: 차이와 구간을 부호 그대로 적는다 (분할 − 원패킹)', () => {
    // 시뮬레이터 하루치: 차 +0.049, 구간 −0.060 ~ +0.158
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0.049, low: -0.06, high: 0.158 }, onePack: stat(488), split: stat(42) }, 30)).toBe(
      '두 집단의 미인도 비율 차이는 오차 범위 안입니다 (4.9%p, 구간 -6.0~15.8%p).',
    );
  });

  it('onepack-worse: 방향을 뒤집어 양수로 적는다', () => {
    // 분할 − 원패킹 = −5%p, 구간 −9 ~ −1 → 원패킹이 5%p 높음, 구간 1 ~ 9
    expect(verdictLine({ verdict: 'onepack-worse', undeliveredDiff: { value: -0.05, low: -0.09, high: -0.01 }, onePack: stat(300), split: stat(200) }, 30)).toBe(
      '원패킹 고객의 미인도 비율이 분할보다 5.0%p 높습니다 (95% 구간 1.0~9.0%p). 상관관계이며 원인으로 단정할 수 없습니다.',
    );
  });

  it('insufficient: 차이를 적지 않고 고객 수와 기준만 적는다', () => {
    const line = verdictLine({ verdict: 'insufficient', undeliveredDiff: { value: 0.2, low: 0.05, high: 0.35 }, onePack: stat(488), split: stat(12) }, 30);
    expect(line).toBe('비교할 고객 수가 모자랍니다 (원패킹 488명, 분할 12명 · 집단별 최소 30명).');
    expect(line).not.toContain('%p');
  });

  it('판정이 있어도 차이가 없으면(null) 결론을 쓰지 않는다', () => {
    expect(verdictLine({ verdict: 'split-worse', undeliveredDiff: null, onePack: stat(40), split: stat(0) }, 30)).toBe(
      '비교할 고객 수가 모자랍니다 (원패킹 40명, 분할 0명 · 집단별 최소 30명).',
    );
  });

  it('-0.0은 0.0으로 적는다', () => {
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: -0.0001, low: -0.05, high: 0.05 }, onePack: stat(100), split: stat(100) }, 30)).toBe(
      '두 집단의 미인도 비율 차이는 오차 범위 안입니다 (0.0%p, 구간 -5.0~5.0%p).',
    );
  });
});

describe('verdictLine — 구간 없음 (결정 #47, 서버가 두 비율이 모두 0 또는 모두 1일 때 low · high를 null로 준다)', () => {
  it('둘 다 0%: 구간을 적지 않고 "둘 다 0.0%"', () => {
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0, low: null, high: null }, onePack: stat(40, 0), split: stat(35, 0) }, 30)).toBe(
      '두 집단의 미인도 비율이 같습니다 (둘 다 0.0%).',
    );
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0, low: null, high: null }, onePack: stat(40, 1), split: stat(35, 1) }, 30)).toBe(
      '두 집단의 미인도 비율이 같습니다 (둘 다 100.0%).',
    );
  });
});

describe('workloadLine', () => {
  const w = (lateBills: number, minPerBill: number, totalMin: number, personHours: number): OnePackAnalysis['workload'] => ({
    estimated: true, lateBills, minPerBill, totalMin, personHours, byGate: [],
  });

  it('step 문서의 예: 45건 × 4분 = 180분 = 3시간', () => {
    expect(workloadLine(w(45, 4, 180, 3))).toBe('늦은 물건 45건 × 건당 4분 = 약 3시간 (추정)');
  });

  it('서버가 준 시간(소수 1자리)을 그대로 적는다: 53건 × 4분 = 212분 = 3.5시간', () => {
    expect(workloadLine(w(53, 4, 212, 3.5))).toBe('늦은 물건 53건 × 건당 4분 = 약 3.5시간 (추정)');
    expect(workloadLine(w(12, 2.5, 30, 0.5))).toBe('늦은 물건 12건 × 건당 2.5분 = 약 0.5시간 (추정)');
    expect(workloadLine(w(0, 4, 0, 0))).toBe('늦은 물건 0건 × 건당 4분 = 약 0시간 (추정)');
  });
});

describe('bucketDiffText (빌 수별 표의 차이 칸)', () => {
  const row = (o: number, s: number, d: OnePackAnalysis['undeliveredDiff']) => ({ onePack: stat(o), split: stat(s), undeliveredDiff: d });

  it('두 집단 모두 기준 이상이면 차이와 구간', () => {
    expect(bucketDiffText(row(445, 38, { value: 0.04, low: -0.07, high: 0.15 }), 30)).toEqual({ short: false, text: '4.0%p (95% 구간 -7.0~15.0%p)' });
    // 딱 기준만큼이면 보여 준다
    expect(bucketDiffText(row(30, 30, { value: 0.1, low: 0.01, high: 0.19 }), 30)).toEqual({ short: false, text: '10.0%p (95% 구간 1.0~19.0%p)' });
  });

  it('한 집단이라도 기준 미만이면 차이 · 구간을 숨긴다', () => {
    expect(bucketDiffText(row(43, 4, { value: 0.3, low: 0.1, high: 0.5 }), 30)).toEqual({ short: true, text: '표본 부족' });
    expect(bucketDiffText(row(29, 500, { value: 0.3, low: 0.1, high: 0.5 }), 30)).toEqual({ short: true, text: '표본 부족' });
    expect(bucketDiffText(row(0, 0, null), 30)).toEqual({ short: true, text: '표본 부족' });
  });

  it('구간이 없으면(결정 #47) 차이 0과 "둘 다 N%"', () => {
    const both0 = { onePack: stat(40, 0), split: stat(40, 0), undeliveredDiff: { value: 0, low: null, high: null } };
    expect(bucketDiffText(both0, 30)).toEqual({ short: false, text: '0.0%p (둘 다 0.0%)' });
  });

  it('차이가 없으면(null) 표본 부족', () => {
    expect(bucketDiffText(row(100, 100, null), 30)).toEqual({ short: true, text: '표본 부족' });
  });
});

describe('표시 보조', () => {
  it('bucketLabel', () => {
    expect(bucketLabel('2-3')).toBe('2~3건');
    expect(bucketLabel('4-8')).toBe('4~8건');
    expect(bucketLabel('9+')).toBe('9건 이상');
  });

  it('trendRange: 고른 날짜까지 14일 (양끝 포함)', () => {
    expect(trendRange('20261214', 14)).toEqual({ from: '20261201', to: '20261214' });
    // 해 · 달을 넘는다: 1월 5일에서 13일 전 = 12월 23일
    expect(trendRange('20270105', 14)).toEqual({ from: '20261223', to: '20270105' });
    expect(trendRange('20261214', 1)).toEqual({ from: '20261214', to: '20261214' });
  });

  it('pickDate: 주소의 날짜가 YYYYMMDD면 그 날짜, 아니면 오늘', () => {
    expect(pickDate('20261213', '20261214')).toBe('20261213');
    expect(pickDate(undefined, '20261214')).toBe('20261214');
    expect(pickDate('2026-12-13', '20261214')).toBe('20261214');
    expect(pickDate('abc', '20261214')).toBe('20261214');
  });

  it('barPct: 가장 큰 값에 대한 막대 길이(%)', () => {
    expect(barPct(5, 20)).toBe(25);
    expect(barPct(20, 20)).toBe(100);
    expect(barPct(0, 20)).toBe(0);
    expect(barPct(0, 0)).toBe(0);
  });
});
