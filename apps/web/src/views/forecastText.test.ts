import { describe, expect, it } from 'vitest';
import type { ForecastBucket, GateCode, GateForecast, Level } from '@ax/shared';
import { capacityText, counterGap, firstOverStart, horizonText, longestWait, pickGate, recommendation, waitBasisText } from './forecastText';

/** 2026-12-14 15:20 KST부터 30분 간격 */
const T0 = Date.parse('2026-12-14T15:20:00+09:00');
const iso = (i: number) => new Date(T0 + i * 30 * 60_000).toISOString();

const TARGET = 10;
const levelOfWait = (w: number): Level => (w <= TARGET ? 'ok' : w <= TARGET * 2 ? 'warn' : 'jam');

/** waits · required: 구간별 예상 대기(분)와 필요 창구 수. peak는 타입 설명대로 손으로 넣는다 */
function gate(counters: number, waits: number[], required: number[], peakAt: number | null, code: GateCode = 'T1E'): GateForecast {
  const today: ForecastBucket[] = waits.map((waitMin, i) => ({
    start: iso(i), arrivals: 10, pickups: 10, backlog: 0, waitMin, requiredCounters: required[i]!, level: levelOfWait(waitMin),
  }));
  const p = peakAt == null ? null : today[peakAt]!;
  return {
    gate: code, clusterId: 'gT1E', counters, perCounterPerHour: 40, backlogNow: 0, today,
    peak: p && { start: p.start, waitMin: p.waitMin, requiredCounters: p.requiredCounters, level: p.level },
    drivers: [], tomorrow: [],
  };
}

describe('recommendation', () => {
  it('부족: "부터"는 목표를 넘기 시작하는 구간, 최대 대기와 필요 창구는 가장 긴 구간의 값이다', () => {
    // 대기 8 · 14 · 24분, 목표 10분 → 15:50(둘째 구간)부터 넘고 16:20(셋째 구간)에 최대 24분(정체). 필요 6개 − 현재 4개 = 2개 부족
    const g = gate(4, [8, 14, 24, 0, 0, 0], [4, 5, 6, 3, 2, 2], 2);
    expect(recommendation(g, TARGET)).toEqual({
      tone: 'jam',
      text: '15:50부터 대기 목표 초과 예상 · 16:20 최대 24분 · 창구 6개 필요 (현재 4개, 2개 부족)',
      emphasis: '6개',
      shortBy: 2,
    });
  });

  it('부족: 넘기 시작하는 구간과 가장 긴 구간이 같으면 시각을 한 번만 쓴다', () => {
    // 창구 4개, 15:50 구간에서 처음 넘고 그 구간이 최대 24분, 필요 6개 → 2개 부족. 뒤의 12분 구간은 문장에 나오지 않는다
    const g = gate(4, [8, 24, 12, 0, 0, 0], [4, 6, 5, 3, 2, 2], 1);
    expect(recommendation(g, TARGET)).toEqual({
      tone: 'jam',
      text: '15:50부터 대기 목표 초과 예상 · 최대 24분 · 창구 6개 필요 (현재 4개, 2개 부족)',
      emphasis: '6개',
      shortBy: 2,
    });
  });

  it('부족: 대기시간은 분 단위로 반올림해 보여 준다', () => {
    // 16:20 구간 대기 16.4분 → 16분 (주의), 필요 7개 − 현재 6개 = 1개 부족. 앞 구간 9분은 목표 이내
    const g = gate(6, [0, 9, 16.4, 0, 0, 0], [3, 6, 7, 3, 2, 2], 2);
    const r = recommendation(g, TARGET);
    expect(r.text).toBe('16:20부터 대기 목표 초과 예상 · 최대 16분 · 창구 7개 필요 (현재 6개, 1개 부족)');
    expect(r.tone).toBe('warn');
    expect(r.shortBy).toBe(1);
  });

  it('부족: 굵게 할 부분(emphasis)은 문장 안에서 필요 창구 수 자리에만 나온다', () => {
    // 최대 16분 · 필요 6개 — '16분'의 6과 겹치지 않는다
    const r = recommendation(gate(4, [0, 16, 0], [2, 6, 2], 1), TARGET);
    expect(r.text).toBe('15:50부터 대기 목표 초과 예상 · 최대 16분 · 창구 6개 필요 (현재 4개, 2개 부족)');
    expect(r.text.indexOf(r.emphasis!)).toBe(r.text.indexOf('창구 6개') + 3);
    expect(r.text.split(r.emphasis!).length).toBe(2);
  });

  it('충분: 대기가 목표를 넘지만 필요 창구 수가 현재 창구 수 이하면 부족 0', () => {
    const g = gate(4, [0, 14, 0, 0, 0, 0], [2, 4, 2, 2, 1, 1], 1);
    expect(recommendation(g, TARGET)).toEqual({
      tone: 'warn',
      text: '15:50부터 대기 목표 초과 예상 · 최대 14분 · 필요 창구 4개 (현재 4개로 충분)',
      emphasis: null,
      shortBy: 0,
    });
  });

  it('전부 ok: 예측 범위와 목표 대기시간으로 문제 없음을 말한다', () => {
    // 30분 × 6구간 = 3시간
    const g = gate(4, [0, 3, 8, 10, 0, 0], [2, 3, 4, 4, 2, 1], null);
    expect(recommendation(g, TARGET)).toEqual({
      tone: 'ok',
      text: '앞으로 3시간 대기 10분 이내 예상 · 현재 창구 4개로 충분',
      emphasis: null,
      shortBy: 0,
    });
  });

  it('peak 없음: 구간이 비어 있어도 문장을 만든다', () => {
    const g = gate(3, [], [], null);
    expect(recommendation(g, 15)).toEqual({
      tone: 'ok',
      text: '예측 범위 안 대기 15분 이내 예상 · 현재 창구 3개로 충분',
      emphasis: null,
      shortBy: 0,
    });
  });
});

describe('horizonText', () => {
  it('구간 간격 × 구간 수', () => {
    expect(horizonText(gate(4, [0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1], null))).toBe('앞으로 3시간'); // 30 × 6 = 180분
    expect(horizonText(gate(4, [0, 0, 0], [1, 1, 1], null))).toBe('앞으로 90분'); // 30 × 3
    expect(horizonText(gate(4, [0], [1], null))).toBe('예측 범위 안');
  });
});

describe('longestWait', () => {
  it('peak가 있으면 peak를 그대로 쓴다', () => {
    const g = gate(4, [8, 24, 12], [4, 6, 5], 1);
    expect(longestWait(g)).toEqual({ start: iso(1), waitMin: 24, level: 'jam' });
  });
  it('peak가 없으면 구간 중 가장 긴 대기(같으면 앞 구간)', () => {
    expect(longestWait(gate(4, [2, 7, 7, 1], [1, 1, 1, 1], null))).toEqual({ start: iso(1), waitMin: 7, level: 'ok' });
  });
  it('구간이 없으면 null', () => {
    expect(longestWait(gate(4, [], [], null))).toBeNull();
  });
});

describe('firstOverStart', () => {
  it('대기가 목표를 넘기 시작하는 첫 구간(level이 ok가 아닌 첫 구간)의 시작 시각', () => {
    // 대기 8 · 14 · 24분, 목표 10분 → 둘째 구간(15:50)부터 넘는다. 가장 긴 구간은 셋째
    expect(firstOverStart(gate(4, [8, 14, 24], [4, 5, 6], 2))).toBe(iso(1));
  });
  it('전부 ok면 null', () => {
    expect(firstOverStart(gate(4, [0, 3, 10], [1, 2, 4], null))).toBeNull();
  });
});

describe('pickGate', () => {
  const gates = [
    gate(6, [0, 12], [3, 7], 1, 'T1E'),
    gate(4, [0, 26], [2, 6], 1, 'T1W'),
    gate(3, [0, 0], [1, 1], null, 'CON'),
  ];
  it('해시에 있는 인도장을 고른다', () => {
    expect(pickGate(gates, 'CON')?.gate).toBe('CON');
  });
  it('해시가 없거나 모르는 값이면 peak.waitMin이 가장 큰 인도장', () => {
    expect(pickGate(gates, undefined)?.gate).toBe('T1W');
    expect(pickGate(gates, 'XXX')?.gate).toBe('T1W');
  });
  it('peak가 하나도 없으면 첫 인도장, 목록이 비면 null', () => {
    expect(pickGate([gates[2]!, gate(4, [0], [1], null, 'T2')], undefined)?.gate).toBe('CON');
    expect(pickGate([], 'T1E')).toBeNull();
  });
});

describe('counterGap', () => {
  it('필요 창구 수가 현재보다 클 때만 차이를 붙인다', () => {
    expect(counterGap(6, 4)).toBe('+2');
    expect(counterGap(4, 4)).toBe('');
    expect(counterGap(2, 4)).toBe('');
  });
});

describe('capacityText', () => {
  it('창구 수 × 창구당 시간당 처리 건수를 한 구간 처리량으로 환산한다', () => {
    // 4개 × 40건/시간 = 160건/시간 → 30분에 160 × 30/60 = 80건
    expect(capacityText(gate(4, [0], [1], null), 30)).toBe('창구 4개 × 시간당 40건 = 30분에 80건 처리');
    // 6개 × 40 = 240건/시간 → 30분에 120건
    expect(capacityText(gate(6, [0], [1], null), 30)).toBe('창구 6개 × 시간당 40건 = 30분에 120건 처리');
  });
  it('나누어떨어지지 않으면 소수 첫째 자리까지', () => {
    // 3개 × 25건/시간 = 75건/시간 → 30분에 37.5건, 20분에 25건
    const g = { ...gate(3, [0], [1], null), perCounterPerHour: 25 };
    expect(capacityText(g, 30)).toBe('창구 3개 × 시간당 25건 = 30분에 37.5건 처리');
    expect(capacityText(g, 20)).toBe('창구 3개 × 시간당 25건 = 20분에 25건 처리');
  });
});

describe('waitBasisText', () => {
  it('대기 건수 ÷ 분당 처리량의 실제 숫자와 스냅샷의 예상 대기를 보여 준다', () => {
    // 창구 6개 × 40건/시간 ÷ 60 = 분당 4건. 대기 64건 ÷ 4 = 16분
    const g = gate(6, [16], [7], 0);
    expect(waitBasisText({ ...g.today[0]!, backlog: 64 }, g)).toBe('대기 건수 64건 ÷ 분당 처리량 4건 = 16분 (추정)');
  });
  it('분당 처리량은 소수 둘째 자리까지, 결과는 다시 계산하지 않고 스냅샷 값(소수 첫째 자리)을 쓴다', () => {
    // 창구 4개 × 40 ÷ 60 = 2.666… → 2.67건/분. 대기 76건 ÷ 2.666… = 28.5분 (스냅샷 waitMin 28.5)
    const g = gate(4, [28.5], [6], 0);
    expect(waitBasisText({ ...g.today[0]!, backlog: 76 }, g)).toBe('대기 건수 76건 ÷ 분당 처리량 2.67건 = 28.5분 (추정)');
  });
  it('대기가 없으면 0분', () => {
    const g = gate(4, [0], [1], null);
    expect(waitBasisText(g.today[0]!, g)).toBe('대기 건수 0건 ÷ 분당 처리량 2.67건 = 0분 (추정)');
  });
});
