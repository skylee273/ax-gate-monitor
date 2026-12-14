import { describe, expect, it } from 'vitest';
import { simulateQueue } from '../forecast/queue.js';

const base = { backlog: 0, demand: [30, 90, 10], counters: 3, perCounterPerHour: 30, bucketMin: 30, targetWaitMin: 15 };

describe('대기열 계산', () => {
  it('세 구간 손계산과 일치', () => {
    const r = simulateQueue(base);
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ demand: 30, served: 30, backlogEnd: 0, waitMin: 0, requiredCounters: 2 });
    expect(r[1].served).toBeCloseTo(45, 1);
    expect(r[1].backlogEnd).toBeCloseTo(45, 1);
    expect(r[1].waitMin).toBeCloseTo(30, 1);
    expect(r[1].requiredCounters).toBe(4);
    expect(r[2].served).toBeCloseTo(45, 1);
    expect(r[2].backlogEnd).toBeCloseTo(10, 1);
    expect(r[2].waitMin).toBeCloseTo(6.7, 1);
    expect(r[2].requiredCounters).toBe(3);
  });
  it('잔량이 다음 구간으로 넘어간다', () => {
    const r = simulateQueue({ ...base, demand: [100, 0, 0] });
    expect(r.map((b) => b.backlogEnd)).toEqual([55, 10, 0]);
  });
  it('수요가 없어도 필요 창구 수는 1 이상', () => {
    const r = simulateQueue({ ...base, demand: [0, 0] });
    expect(r.every((b) => b.requiredCounters >= 1 && b.waitMin === 0 && b.backlogEnd === 0)).toBe(true);
  });
  it('창구를 늘리면 대기가 늘지 않는다', () => {
    const demand = [40, 120, 80, 20, 150, 10];
    let prev = simulateQueue({ ...base, demand, backlog: 25, counters: 1 });
    for (let c = 2; c <= 8; c++) {
      const cur = simulateQueue({ ...base, demand, backlog: 25, counters: c });
      cur.forEach((b, i) => expect(b.waitMin).toBeLessThanOrEqual(prev[i].waitMin));
      prev = cur;
    }
  });
  it('필요 창구 수만큼 두면 목표 대기를 지킨다', () => {
    for (const [backlog, d] of [[20, 60], [0, 200], [75, 5], [3, 3]] as const) {
      const inp = { backlog, demand: [d], counters: 2, perCounterPerHour: 40, bucketMin: 30, targetWaitMin: 10 };
      const need = simulateQueue(inp)[0].requiredCounters;
      expect(simulateQueue({ ...inp, counters: need })[0].waitMin).toBeLessThanOrEqual(10);
      if (need > 1) expect(simulateQueue({ ...inp, counters: need - 1 })[0].waitMin).toBeGreaterThan(10);
    }
  });
  it('소수 첫째 자리로 반올림', () => {
    const r = simulateQueue({ backlog: 0, demand: [50], counters: 1, perCounterPerHour: 37, bucketMin: 30, targetWaitMin: 10 });
    expect(r[0].served).toBe(18.5);
    expect(r[0].backlogEnd).toBe(31.5);
    expect(r[0].waitMin).toBe(51.1);
  });
  it('창구 수·처리 건수가 0 이하여도 깨지지 않는다', () => {
    for (const patch of [{ counters: 0 }, { perCounterPerHour: 0 }, { counters: -2 }]) {
      const r = simulateQueue({ ...base, ...patch });
      for (const b of r) for (const v of Object.values(b)) expect(Number.isFinite(v)).toBe(true);
    }
    const one = simulateQueue({ ...base, counters: 1 });
    expect(simulateQueue({ ...base, counters: 0 })).toEqual(one);
  });
  it('입력을 바꾸지 않는다', () => {
    const inp = { ...base, demand: [10, 20] };
    simulateQueue(inp);
    expect(inp.demand).toEqual([10, 20]);
  });
});
