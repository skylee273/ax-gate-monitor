/**
 * 검증 스크립트(scripts/backtest.ts)의 계산 부분 테스트. 스크립트는 실행할 때만 출력 · 종료 코드를 낸다.
 */
import { describe, expect, it } from 'vitest';
import {
  BACKTEST_LIMIT, BACKTEST_TIMES, countByBucket, formatTable, overLimit, runBacktest, wape, type BacktestReport,
} from '../../../../scripts/backtest.js';

const MIN = 60_000;
const DAY = Date.parse('2026-12-14T00:00:00+09:00');

describe('wape', () => {
  it('손계산: 예측 [10, 20] · 실제 [12, 16] → (2 + 4) ÷ 28', () => {
    expect(wape([10, 20], [12, 16])).toBeCloseTo(6 / 28, 12);
  });
  it('손계산: 예측 [10, 0, 5] · 실제 [8, 2, 5] → 4 ÷ 15', () => {
    expect(wape([10, 0, 5], [8, 2, 5])).toBeCloseTo(4 / 15, 12);
  });
  it('모두 맞으면 0', () => {
    expect(wape([3, 4], [3, 4])).toBe(0);
  });
  it('실제 합이 0이면 나눌 수 없어 null', () => {
    expect(wape([1, 2], [0, 0])).toBeNull();
    expect(wape([], [])).toBeNull();
  });
  it('길이가 다르면 오류', () => {
    expect(() => wape([1], [1, 2])).toThrow();
  });
});

describe('countByBucket', () => {
  const from = DAY + 11 * 60 * MIN;
  it('구간 i = [from + i·30분, +30분): 아래 끝은 넣고 위 끝은 다음 구간', () => {
    const times = [
      from - 1, // 범위 앞 → 버림
      from, // 구간 0
      from + 29 * MIN + 59_999, // 구간 0
      from + 30 * MIN, // 구간 1
      from + 89 * MIN, // 구간 2
      from + 90 * MIN - 1, // 구간 2
      from + 90 * MIN, // 구간 3 → n = 3이라 버림
    ];
    expect(countByBucket(times, from, 30, 3)).toEqual([2, 1, 2]);
  });
  it('없으면 0으로 채운다', () => {
    expect(countByBucket([], from, 30, 6)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('overLimit', () => {
  const total = (arrivalWape: number | null, pickupWape: number | null) =>
    ({ arrivalWape, pickupWape, arrivalActual: 1, arrivalForecast: 1, pickupActual: 1, pickupForecast: 1 });
  it('도착 · 수령 어느 한쪽이라도 기준(20%)을 넘으면 true', () => {
    expect(BACKTEST_LIMIT).toBe(0.2);
    expect(overLimit(total(0.2, 0.2))).toBe(false);
    expect(overLimit(total(0.21, 0.1))).toBe(true);
    expect(overLimit(total(0.1, 0.21))).toBe(true);
  });
  it('계산할 수 없으면(null) 통과로 보지 않는다', () => {
    expect(overLimit(total(null, 0.1))).toBe(true);
  });
});

describe('runBacktest — 시뮬레이터 하루치', () => {
  const report: BacktestReport = runBacktest({ dayMs: DAY });

  it('기준 시각 4개, 구간은 인도장 4곳 × 6개', () => {
    expect(BACKTEST_TIMES).toEqual(['11:00', '13:00', '15:20', '17:00']);
    expect(report.rows.map((r) => r.time)).toEqual(['11:00', '13:00', '15:20', '17:00']);
    expect(report.bucketMin).toBe(30);
    expect(report.horizonMin).toBe(180);
    for (const r of report.rows) expect(r.cells).toHaveLength(24);
  });

  it('행의 합 · WAPE는 구간 값에서 나온다', () => {
    for (const r of report.rows) {
      const sum = (k: 'arrivalActual' | 'arrivalForecast' | 'pickupActual' | 'pickupForecast') => r.cells.reduce((a, c) => a + c[k], 0);
      expect(r.arrivalActual).toBeCloseTo(sum('arrivalActual'), 6);
      expect(r.arrivalForecast).toBeCloseTo(sum('arrivalForecast'), 6);
      expect(r.pickupActual).toBeCloseTo(sum('pickupActual'), 6);
      expect(r.pickupForecast).toBeCloseTo(sum('pickupForecast'), 6);
      expect(r.arrivalWape).toBeCloseTo(wape(r.cells.map((c) => c.arrivalForecast), r.cells.map((c) => c.arrivalActual))!, 12);
      expect(r.pickupWape).toBeCloseTo(wape(r.cells.map((c) => c.pickupForecast), r.cells.map((c) => c.pickupActual))!, 12);
    }
  });

  it('전체 WAPE는 모든 기준 시각의 구간을 합쳐 낸다 (행 WAPE의 평균이 아니다)', () => {
    const cells = report.rows.flatMap((r) => r.cells);
    expect(report.total.arrivalWape).toBeCloseTo(wape(cells.map((c) => c.arrivalForecast), cells.map((c) => c.arrivalActual))!, 12);
    expect(report.total.pickupWape).toBeCloseTo(wape(cells.map((c) => c.pickupForecast), cells.map((c) => c.pickupActual))!, 12);
    expect(report.total.arrivalActual).toBe(report.rows.reduce((a, r) => a + r.arrivalActual, 0));
    expect(report.pass).toBe(!overLimit(report.total));
  });

  it('실제 값은 정수 건수이고 0보다 크다', () => {
    for (const r of report.rows) {
      expect(r.arrivalActual).toBeGreaterThan(0);
      expect(r.pickupActual).toBeGreaterThan(0);
      for (const c of r.cells) {
        expect(Number.isInteger(c.arrivalActual)).toBe(true);
        expect(Number.isInteger(c.pickupActual)).toBe(true);
      }
    }
  });

  it('표에는 기준 시각 4줄과 전체 줄이 있고 추정 대 실제임을 밝힌다', () => {
    const text = formatTable(report);
    for (const t of BACKTEST_TIMES) expect(text).toContain(t);
    expect(text).toContain('전체');
    expect(text).toContain('WAPE');
    expect(text.trimEnd().split('\n').some((l) => l.startsWith('전체'))).toBe(true);
  });
});
