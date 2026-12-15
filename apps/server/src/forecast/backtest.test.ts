/**
 * 검증 스크립트(scripts/backtest.ts)의 계산 부분 테스트. 스크립트는 실행할 때만 출력 · 종료 코드를 낸다.
 */
import { describe, expect, it } from 'vitest';
import {
  aggregateCells, ARRIVAL_PARTS, BACKTEST_LIMIT, BACKTEST_TIMES, countByBucket, formatSeeds, formatTable, mean, overLimit, partErrors,
  poissonWape, runBacktest, runSeeds, seedAt, seedMeanWape, stdev, wape, type BacktestCell, type BacktestReport,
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

describe('성분별 오차 · 단위 합치기 · 잡음 바닥 (손계산)', () => {
  const cell = (gate: BacktestCell['gate'], i: number, af: number, aa: number, parts: [number, number][]): BacktestCell => ({
    gate, start: `S${i}`, arrivalForecast: af, arrivalActual: aa, pickupForecast: af * 2, pickupActual: aa * 2,
    arrivalParts: Object.fromEntries(ARRIVAL_PARTS.map((p, k) => [p, { forecast: parts[k][0], actual: parts[k][1] }])) as BacktestCell['arrivalParts'],
  });
  // 인도장 2곳 × 30분 구간 4개. [예측, 실제]
  const cells = [
    cell('T1E', 0, 10, 12, [[4, 6], [6, 6], [0, 0]]), cell('T1E', 1, 8, 6, [[0, 0], [5, 2], [3, 4]]),
    cell('T1E', 2, 5, 5, [[0, 0], [1, 2], [4, 3]]), cell('T1E', 3, 7, 9, [[0, 0], [0, 0], [7, 9]]),
    cell('T2', 0, 3, 1, [[3, 1], [0, 0], [0, 0]]), cell('T2', 1, 2, 4, [[0, 0], [2, 4], [0, 0]]),
    cell('T2', 2, 6, 6, [[0, 0], [2, 3], [4, 3]]), cell('T2', 3, 1, 1, [[0, 0], [0, 0], [1, 1]]),
  ];

  it('partErrors: 성분별 실제 · 예측 합과 Σ|예측 − 실제| ÷ 도착 실제 전체(44)', () => {
    const p = partErrors(cells);
    expect(p.map((x) => x.part)).toEqual(['transit', 'upstream', 'unsold']);
    expect(p.map((x) => [x.actual, x.forecast])).toEqual([[7, 7], [17, 16], [20, 19]]);
    expect(p[0].contribution).toBeCloseTo((2 + 2) / 44, 12); // |4−6| + |3−1|
    expect(p[1].contribution).toBeCloseTo((0 + 3 + 1 + 2 + 1) / 44, 12);
    expect(p[2].contribution).toBeCloseTo((1 + 1 + 2 + 1) / 44, 12);
  });

  it('aggregateCells: 60분이면 구간 두 개씩, 인도장 합산이면 인도장을 더한다', () => {
    expect(aggregateCells(cells, { bucketMin: 30, byGate: true }, 'arrival')).toEqual({ forecast: [10, 8, 5, 7, 3, 2, 6, 1], actual: [12, 6, 5, 9, 1, 4, 6, 1] });
    expect(aggregateCells(cells, { bucketMin: 60, byGate: true }, 'arrival')).toEqual({ forecast: [18, 12, 5, 7], actual: [18, 14, 5, 7] });
    expect(aggregateCells(cells, { bucketMin: 30, byGate: false }, 'arrival')).toEqual({ forecast: [13, 10, 11, 8], actual: [13, 10, 11, 10] });
    expect(aggregateCells(cells, { bucketMin: 60, byGate: false }, 'pickup')).toEqual({ forecast: [46, 38], actual: [46, 42] });
  });

  it('seedMeanWape: 칸마다 다른 시드들의 평균을 예측으로 쓴다', () => {
    // 시드 3개 × 칸 2개. 시드 0의 예측 = (나머지 평균) = [(4+6)/2, (10+10)/2] = [5, 10] → (|5−2| + |10−10|) ÷ 12 = 0.25
    const w = seedMeanWape([[2, 10], [4, 10], [6, 10]]);
    expect(w[0]).toBeCloseTo(3 / 12, 12);
    expect(w[1]).toBeCloseTo(0, 12); // 예측 [4, 10]
    expect(w[2]).toBeCloseTo(3 / 16, 12); // 예측 [3, 10]
    expect(seedMeanWape([[1, 2]])).toEqual([]);
  });

  it('poissonWape: Σ√(2m/π) ÷ Σm', () => {
    // 칸 평균 2 · 8 → (√(4/π) + √(16/π)) ÷ 10
    expect(poissonWape([[1, 8], [3, 8]])).toBeCloseTo((Math.sqrt(4 / Math.PI) + Math.sqrt(16 / Math.PI)) / 10, 12);
    expect(poissonWape([])).toBeNull();
  });

  it('mean · stdev(n − 1)', () => {
    expect(mean([1, 2, 3, 6])).toBe(3);
    expect(stdev([1, 2, 3, 6])).toBeCloseTo(Math.sqrt(14 / 3), 12);
    expect(stdev([5])).toBe(0);
  });
});

describe('runBacktest — 성분 · 시드', () => {
  const base = runBacktest({ dayMs: DAY });

  it('성분별 실제의 합은 도착 실제와 같고, 성분별 예측의 합은 도착 예측(소수 첫째 자리)과 같다', () => {
    for (const r of base.rows) for (const c of r.cells) {
      const p = c.arrivalParts;
      expect(p.transit.actual + p.upstream.actual + p.unsold.actual).toBe(c.arrivalActual);
      expect(Math.abs(p.transit.forecast + p.upstream.forecast + p.unsold.forecast - c.arrivalForecast)).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it('성분마다 실제 건수가 있다 (비어 있는 비교가 아니다)', () => {
    for (const p of partErrors(base.rows.flatMap((r) => r.cells))) {
      expect(p.actual).toBeGreaterThan(100);
      expect(p.forecast).toBeGreaterThan(100);
    }
  });

  it('시드를 주면 다른 하루가 되고, 같은 시드는 같은 결과다', () => {
    const a = runBacktest({ dayMs: DAY, seed: seedAt(0) });
    expect(a.total.arrivalActual).not.toBe(base.total.arrivalActual);
    expect(runBacktest({ dayMs: DAY, seed: seedAt(0) })).toEqual(a);
  });

  it('runSeeds: 시드별 전체 WAPE의 평균 ± 표준편차와 단위별 참고값', () => {
    const seeds = [seedAt(0), seedAt(1), seedAt(2)];
    const each = seeds.map((seed) => runBacktest({ dayMs: DAY, seed }).total);
    const r = runSeeds({ dayMs: DAY, seeds });
    expect(r.arrival.mean).toBeCloseTo(mean(each.map((t) => t.arrivalWape!)), 12);
    expect(r.arrival.sd).toBeCloseTo(stdev(each.map((t) => t.arrivalWape!)), 12);
    expect(r.pickup.mean).toBeCloseTo(mean(each.map((t) => t.pickupWape!)), 12);
    expect(r.byTime.map((t) => t.time)).toEqual([...BACKTEST_TIMES]);
    expect(r.units).toHaveLength(4);
    // 첫 단위(30분 × 인도장 4곳)는 완료 기준과 같은 값
    expect(r.units[0].arrival.mean).toBeCloseTo(r.arrival.mean, 12);
    for (const u of r.units) {
      for (const v of [u.arrival.mean, u.pickup.mean, u.seedMeanArrival.mean, u.seedMeanPickup.mean, u.poissonArrival!, u.poissonPickup!]) {
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(1);
      }
    }
    const text = formatSeeds(r);
    expect(text).toContain('여러 시드 (3개');
    expect(text).toContain('60분 × 인도장 합산');
    // 하루치 시뮬레이션을 6번 돌린다 — 전체 검사 부하에서 기본 5초를 넘겨 제한 시간만 늘린다 (기대값은 그대로)
  }, 30_000);
});
