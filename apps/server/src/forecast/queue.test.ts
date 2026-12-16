import { describe, expect, it } from 'vitest';
import { simulateQueue, type QueueInput } from './queue.js';

const base: QueueInput = {
  backlog: 20,
  demand: [60],
  counters: 2,
  perCounterPerHour: 40,
  bucketMin: 30,
  targetWaitMin: 10,
};

describe('simulateQueue', () => {
  it('손계산 예제: 잔량 20, 수요 [60], 창구 2개 × 40건/시간, 구간 30분, 목표 10분', () => {
    // cap = 2 × 40 × 30/60 = 40, served = min(20 + 60, 40) = 40, backlogEnd = 80 − 40 = 40
    // waitMin = 40 ÷ (2 × 40/60) = 30
    // requiredCounters = ceil(80 ÷ (40 × (30 + 10)/60)) = ceil(80 ÷ 26.67) = 3
    expect(simulateQueue(base)).toEqual([
      { demand: 60, served: 40, backlogEnd: 40, waitMin: 30, requiredCounters: 3 },
    ]);
  });

  it('손계산 예제의 확인: 창구 3개면 cap 60 → 잔량 20 → 대기 10분', () => {
    expect(simulateQueue({ ...base, counters: 3 })).toEqual([
      { demand: 60, served: 60, backlogEnd: 20, waitMin: 10, requiredCounters: 3 },
    ]);
  });

  it('수요가 처리량보다 작으면 잔량 0, 대기 0, 필요 창구 수는 1 이상', () => {
    // cap = 40, 수요 10 + 잔량 5 = 15 → 모두 처리. 필요 창구 = ceil(15 ÷ 26.67) = 1
    const out = simulateQueue({ ...base, backlog: 5, demand: [10, 0, 3] });
    expect(out).toEqual([
      { demand: 10, served: 15, backlogEnd: 0, waitMin: 0, requiredCounters: 1 },
      { demand: 0, served: 0, backlogEnd: 0, waitMin: 0, requiredCounters: 1 },
      { demand: 3, served: 3, backlogEnd: 0, waitMin: 0, requiredCounters: 1 },
    ]);
  });

  it('첫 구간이 짧으면(firstBucketMin, 30분 경계 정렬 — 결정 #33) 첫 구간의 처리량 · 필요 창구 기준만 그 길이로 계산한다', () => {
    // 첫 구간 10분: cap = 2 × 40 × 10/60 = 13.33, 부하 20 + 10 = 30 → 처리 13.3, 잔량 16.67 → 16.7
    //   대기 = 16.67 ÷ (80/60) = 12.5분, 필요 창구 = ceil(30 ÷ (40 × (10 + 10)/60 = 13.33)) = ceil(2.25) = 3
    // 둘째 구간 30분: 부하 16.67 + 60 = 76.67, cap 40 → 처리 40, 잔량 36.67 → 36.7, 대기 27.5분,
    //   필요 창구 = ceil(76.67 ÷ 26.67) = ceil(2.875) = 3
    expect(simulateQueue({ ...base, demand: [10, 60], firstBucketMin: 10 })).toEqual([
      { demand: 10, served: 13.3, backlogEnd: 16.7, waitMin: 12.5, requiredCounters: 3 },
      { demand: 60, served: 40, backlogEnd: 36.7, waitMin: 27.5, requiredCounters: 3 },
    ]);
  });

  it('구간 수는 수요 배열 길이와 같고, 수요가 없으면 빈 배열', () => {
    expect(simulateQueue({ ...base, demand: [] })).toEqual([]);
    expect(simulateQueue({ ...base, demand: [1, 2, 3, 4] })).toHaveLength(4);
  });

  it('잔량이 다음 구간으로 넘어간다 (수요 [100, 0, 0])', () => {
    // 창구 2 × 40건/시간 × 30분 → cap 40, 처리 속도 4/3건/분
    // 구간0: 100 → 처리 40, 남음 60, 대기 45분, 필요 ceil(100 ÷ 26.67) = 4
    // 구간1: 60 → 처리 40, 남음 20, 대기 15분, 필요 ceil(60 ÷ 26.67) = 3
    // 구간2: 20 → 처리 20, 남음 0, 대기 0분, 필요 1
    expect(simulateQueue({ ...base, backlog: 0, demand: [100, 0, 0] })).toEqual([
      { demand: 100, served: 40, backlogEnd: 60, waitMin: 45, requiredCounters: 4 },
      { demand: 0, served: 40, backlogEnd: 20, waitMin: 15, requiredCounters: 3 },
      { demand: 0, served: 20, backlogEnd: 0, waitMin: 0, requiredCounters: 1 },
    ]);
  });

  it('창구 수를 1씩 늘리면 모든 구간의 대기시간이 늘지 않는다 (단조성)', () => {
    const demand = [35.5, 80, 12.3, 0, 140, 60, 5, 0];
    let prev = simulateQueue({ ...base, backlog: 33, demand, counters: 1 });
    for (let counters = 2; counters <= 12; counters++) {
      const cur = simulateQueue({ ...base, backlog: 33, demand, counters });
      cur.forEach((b, i) => expect(b.waitMin).toBeLessThanOrEqual(prev[i]!.waitMin));
      prev = cur;
    }
  });

  it('requiredCounters만큼 창구를 두고 다시 계산하면 그 구간의 대기시간이 목표 이하', () => {
    const cases: QueueInput[] = [
      base,
      { ...base, backlog: 0, demand: [100] },
      { ...base, backlog: 7.5, demand: [3.2] },
      { ...base, backlog: 260, demand: [0], perCounterPerHour: 37, bucketMin: 15, targetWaitMin: 7.5 },
      { ...base, backlog: 12, demand: [333.3], perCounterPerHour: 55, bucketMin: 60, targetWaitMin: 20 },
    ];
    for (const inp of cases) {
      const need = simulateQueue(inp)[0]!.requiredCounters;
      expect(need).toBeGreaterThanOrEqual(1);
      expect(simulateQueue({ ...inp, counters: need })[0]!.waitMin).toBeLessThanOrEqual(inp.targetWaitMin);
      // 최소 창구 수: 하나 줄이면 목표를 넘는다 (1개가 최소인 경우 제외. 반올림 경계에 걸리지 않는 예제만 둔다)
      if (need > 1) {
        expect(simulateQueue({ ...inp, counters: need - 1 })[0]!.waitMin).toBeGreaterThan(inp.targetWaitMin);
      }
    }
  });

  it('뒤 구간의 requiredCounters는 현재 창구 수로 넘어온 잔량을 기준으로 한다', () => {
    // 수요 [100, 30], 창구 2개: 구간1 시작 잔량 60 → 필요 ceil(90 ÷ 26.67) = 4
    const inp = { ...base, backlog: 0, demand: [100, 30] };
    const out = simulateQueue(inp);
    expect(out[1]).toEqual({ demand: 30, served: 40, backlogEnd: 50, waitMin: 37.5, requiredCounters: 4 });
    // 그 잔량 60에서 구간1만 창구 4개로 돌리면: cap 80, 남음 10, 대기 10 ÷ (4 × 40/60) = 3.75 → 3.8분
    const again = simulateQueue({ ...inp, backlog: 60, demand: [30], counters: 4 });
    expect(again[0]!.waitMin).toBe(3.8);
    expect(again[0]!.waitMin).toBeLessThanOrEqual(inp.targetWaitMin);
  });

  it('결과는 소수 첫째 자리로 반올림한다', () => {
    // 창구 1 × 37건/시간 × 10분 → cap 6.1667, 처리 속도 0.6167건/분
    // 수요 10.25 → 처리 6.1667(6.2), 남음 4.0833(4.1), 대기 4.0833 ÷ 0.6167 = 6.62(6.6)
    const out = simulateQueue({ backlog: 0, demand: [10.25], counters: 1, perCounterPerHour: 37, bucketMin: 10, targetWaitMin: 10 });
    expect(out[0]).toEqual({ demand: 10.25, served: 6.2, backlogEnd: 4.1, waitMin: 6.6, requiredCounters: 1 });
  });

  it('창구 수 · 처리량 · 구간 길이가 0 이하이면 1로 올려 계산한다 (0으로 나누지 않음)', () => {
    // 창구 0 → 1, 40건/시간, 30분 → cap 20, 수요 30 → 남음 10, 대기 10 ÷ (40/60) = 15분
    expect(simulateQueue({ ...base, backlog: 0, demand: [30], counters: 0 })).toEqual([
      { demand: 30, served: 20, backlogEnd: 10, waitMin: 15, requiredCounters: 2 },
    ]);
    // 처리량 0 → 1건/시간: cap = 2 × 1 × 30/60 = 1, 남음 29, 대기 29 ÷ (2/60) = 870분, 필요 ceil(30 ÷ (40/60)) = 45
    expect(simulateQueue({ ...base, backlog: 0, demand: [30], perCounterPerHour: 0 })).toEqual([
      { demand: 30, served: 1, backlogEnd: 29, waitMin: 870, requiredCounters: 45 },
    ]);
    for (const bad of [0, -3, Number.NaN]) {
      for (const key of ['counters', 'perCounterPerHour', 'bucketMin'] as const) {
        const out = simulateQueue({ ...base, demand: [60, 10], [key]: bad });
        for (const b of out) {
          for (const v of [b.served, b.backlogEnd, b.waitMin, b.requiredCounters]) expect(Number.isFinite(v)).toBe(true);
          expect(b.requiredCounters).toBeGreaterThanOrEqual(1);
        }
      }
    }
  });

  it('음수 잔량 · 수요는 0으로 본다', () => {
    expect(simulateQueue({ ...base, backlog: -5, demand: [-10] })).toEqual([
      { demand: 0, served: 0, backlogEnd: 0, waitMin: 0, requiredCounters: 1 },
    ]);
  });

  it('입력을 바꾸지 않는다', () => {
    const inp = { ...base, demand: [100, 0, 0] };
    const copy = structuredClone(inp);
    simulateQueue(inp);
    expect(inp).toEqual(copy);
  });
});
