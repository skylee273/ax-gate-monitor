import { describe, expect, it } from 'vitest';
import type { ForecastAccuracy, ForecastBucket, GateCode, GateForecast, Level } from '@ax/shared';
import { accuracyText, bucketHeads, capacityText, counterGap, firstBucketNote, firstOverStart, horizonText, knownShareText, longestWait, nextDayDateText, nextDayRows, nextDayStale, nextDaySummary, nowQueueText, pickGate, recommendation, targetText, waitBasisText } from './forecastText';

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
    gate: code, clusterId: 'gT1E', counters, perCounterPerHour: 40, backlogNow: 0, counterQueueNow: 0, waitingGoodsNow: 0, today,
    peak: p && { start: p.start, waitMin: p.waitMin, requiredCounters: p.requiredCounters, level: p.level },
    drivers: [], tomorrow: [],
  };
}

describe('accuracyText — 예측 정확도 한 줄', () => {
  const acc = (o: Partial<ForecastAccuracy> = {}): ForecastAccuracy => ({
    n: 180, nH1: 180, nH2: 176, minBuckets: 6, arrivalsWape: { h1: 0.12, h2: 0.2 }, jamPrecision: 6 / 7, jamRecall: 0.75, jamForecast: 7, jamHit: 6,
    actualProxy: 'goods-dwell', targetFromSettings: false,
    from: '2026-12-13T15:20:00+09:00', to: '2026-12-14T15:20:00+09:00', spanFrom: '2026-12-13T15:30:00+09:00', spanTo: '2026-12-14T15:00:00+09:00', ...o,
  });

  // 결정 #25 · #27 · #28: 기간은 실제 비교된 spanFrom~spanTo, 표본은 1시간 전 비교 구간 수(nH1), 실제 값이 대용값임을 적는다
  it('실제 비교 기간 · 1시간 전 오차와 그 표본(nH1) · 정체 예고 적중 건수 · 실제 값의 뜻을 적는다', () => {
    // spanFrom 12-13 15:30 ~ spanTo 12-14 15:00 = 23시간 30분. 오차 0.12 → 12%, 표본 nH1 180개 (n 180 · nH2 176과 구별)
    expect(accuracyText(acc({ nH1: 172 }))).toBe('최근 23시간 30분 1시간 전 예측 오차 12% (도착 건수 · 구간 172개) · 정체 예고 7건 중 6건 적중 (실제 = 물건이 인도장에 머문 시간, 대용값)');
  });

  it('실제 비교 기간이 없으면(span null) 기간 없이 "최근"', () => {
    expect(accuracyText(acc({ spanFrom: null, spanTo: null }))).toMatch(/^최근 1시간 전 예측 오차 12% /);
  });

  it('기간이 시간으로 나누어떨어지면 분을 붙이지 않는다', () => {
    // 12-14 09:00 ~ 15:00 = 6시간
    expect(accuracyText(acc({ spanFrom: '2026-12-14T09:00:00+09:00', spanTo: '2026-12-14T15:00:00+09:00' }))).toMatch(/^최근 6시간 1시간 전/);
  });

  it('값이 없으면(비교한 구간 부족) "정확도 집계 중"', () => {
    expect(accuracyText(null)).toBe('정확도 집계 중');
    expect(accuracyText(undefined)).toBe('정확도 집계 중');
  });

  it('비교 구간이 최소보다 적으면 비율 대신 "비교 구간 부족"', () => {
    // n 4 < minBuckets 6
    expect(accuracyText(acc({ n: 4, nH1: 4, nH2: 2, arrivalsWape: { h1: null, h2: null }, jamPrecision: null, jamRecall: null, jamForecast: 1, jamHit: 0 })))
      .toBe('최근 23시간 30분 비교 구간 부족 (구간 4개, 최소 6개)');
  });

  it('오차를 낼 수 없거나 정체 예고가 없었으면 0으로 적지 않는다', () => {
    const t = accuracyText(acc({ nH1: 0, arrivalsWape: { h1: null, h2: null }, jamPrecision: null, jamForecast: 0, jamHit: 0 }));
    expect(t).toBe('최근 23시간 30분 1시간 전 예측 오차 집계 중 (도착 건수 · 구간 0개) · 정체 예고 없음 (실제 = 물건이 인도장에 머문 시간, 대용값)');
    expect(t).not.toContain('0%');
  });

  it('오차는 % 단위로 반올림한다 (6/28 → 21%)', () => {
    expect(accuracyText(acc({ arrivalsWape: { h1: 6 / 28, h2: null } }))).toContain('예측 오차 21% (');
  });

  it('옛 기록을 지금 목표로 판정했으면 그 사실을 붙인다 (결정 #50)', () => {
    expect(accuracyText(acc({ targetFromSettings: true }))).toMatch(/ · 옛 기록은 지금 목표로 판정$/);
  });
});

describe('nowQueueText — 지금 기다리는 고객 (결정 #24)', () => {
  it('창구 앞 줄과 물건 기다리는 고객을 나눠 적는다', () => {
    const g = { ...gate(4, [0], [1], null), counterQueueNow: 40, waitingGoodsNow: 24, backlogNow: 64 };
    expect(nowQueueText(g)).toBe('창구 앞 줄 40건 · 물건 기다리는 고객 24건 (추정)');
  });
  it('기댓값이라 소수 첫째 자리까지', () => {
    const g = { ...gate(4, [0], [1], null), counterQueueNow: 3.46, waitingGoodsNow: 0, backlogNow: 3.46 };
    expect(nowQueueText(g)).toBe('창구 앞 줄 3.5건 · 물건 기다리는 고객 0건 (추정)');
  });
});

describe('targetText — 목표 대기 표기 (결정 #36)', () => {
  it('정수면 정수, 아니면 소수 첫째 자리 (반올림해 정수로 만들지 않는다)', () => {
    expect(targetText(10)).toBe('10');
    expect(targetText(7.5)).toBe('7.5');
    expect(targetText(12.34)).toBe('12.3');
  });
});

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

  it('전부 ok: 목표 대기를 반올림하지 않는다 (결정 #36, 7.5분 → 7.5분)', () => {
    const g = gate(4, [0, 3, 7, 0, 0, 0], [2, 3, 4, 2, 2, 1], null);
    expect(recommendation(g, 7.5).text).toBe('앞으로 3시간 대기 7.5분 이내 예상 · 현재 창구 4개로 충분');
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

describe('bucketHeads · firstBucketNote — 30분 경계 열 머리 (결정 #33)', () => {
  /** 15:00 경계부터 30분 간격 3칸 */
  const B0 = Date.parse('2026-12-14T15:00:00+09:00');
  const aligned = (): GateForecast => {
    const g = gate(4, [0, 0, 0], [1, 1, 1], null);
    return { ...g, today: g.today.map((b, i) => ({ ...b, start: new Date(B0 + i * 30 * 60_000).toISOString() })) };
  };
  it('지금이 경계 뒤면 첫 칸은 "지금~"(남은 부분), 나머지는 구간 시작', () => {
    expect(bucketHeads(aligned(), '2026-12-14T15:20:00+09:00')).toEqual(['15:20~', '15:30', '16:00']);
  });
  it('지금이 경계와 같으면 첫 칸도 구간 시작', () => {
    expect(bucketHeads(aligned(), '2026-12-14T15:00:00+09:00')).toEqual(['15:00', '15:30', '16:00']);
  });
  it('첫 칸 설명: 15:20 기준 30분 칸이면 15:30까지 남은 10분만', () => {
    expect(firstBucketNote(aligned(), '2026-12-14T15:20:00+09:00', 30)).toBe('첫 칸(15:20~15:30)은 지금 뒤 남은 10분만 담습니다');
    expect(firstBucketNote(aligned(), '2026-12-14T15:00:00+09:00', 30)).toBeNull();
    expect(firstBucketNote(gate(4, [], [], null), '2026-12-14T15:20:00+09:00', 30)).toBeNull();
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

/** 다음 날 시간대별 값. hours: [시, 수령 건수, 권고 창구 수] — 적지 않은 시간은 0건 · 1개 (서버는 0~23시를 모두 준다) */
function nextDayGate(code: GateCode, counters: number, hours: [number, number, number][]): GateForecast {
  const by = new Map(hours.map(([h, p, r]) => [h, { p, r }]));
  return {
    ...gate(counters, [], [], null, code),
    tomorrow: Array.from({ length: 24 }, (_, hour) => ({ hour, pickups: by.get(hour)?.p ?? 0, requiredCounters: by.get(hour)?.r ?? 1, waitMin: 0 })),
  };
}

describe('nextDayRows', () => {
  it('어느 인도장에도 물량이 없는 시간대는 빠지고, 한 곳이라도 있으면 남는다', () => {
    // T1E: 6시 12.5건 · 7시 40건, T2: 7시 30건 · 22시 3건. 나머지 시간은 모두 0건 → 행은 6 · 7 · 22시 세 개
    const rows = nextDayRows([
      nextDayGate('T1E', 4, [[6, 12.5, 1], [7, 40, 2]]),
      nextDayGate('T2', 3, [[7, 30, 1], [22, 3, 1]]),
    ]);
    expect(rows.map((r) => r.hour)).toEqual([6, 7, 22]);
    expect(rows[0]!.cells.T1E).toEqual({ pickups: 12.5, required: 1, over: false, none: false });
    // 6시에 T2는 0건이지만 T1E에 물량이 있어 행은 남는다. 결정 #31: 그 칸은 물량 없음(none)으로 표시해 '0건 / 1개' 대신 '—'로 보인다
    expect(rows[0]!.cells.T2).toEqual({ pickups: 0, required: 1, over: false, none: true });
    expect(rows[2]!.cells.T2).toEqual({ pickups: 3, required: 1, over: false, none: false });
  });

  it('권고 창구 수가 설정 창구 수보다 클 때만 over다 (같으면 아니다)', () => {
    // 창구 4개: 9시 권고 4개 → 충분, 15시 권고 6개 → 초과
    const rows = nextDayRows([nextDayGate('T1E', 4, [[9, 150, 4], [15, 203, 6]])]);
    expect(rows.map((r) => [r.hour, r.cells.T1E.over])).toEqual([[9, false], [15, true]]);
  });

  it('물량이 0이면 권고 창구가 현재보다 커도 over가 아니다 (물량 없음 칸)', () => {
    // T2 3시: 0건인데 권고 3개(창구 2개) — 물량이 없어 '—'로 보이고 강조하지 않는다
    const rows = nextDayRows([nextDayGate('T1E', 4, [[3, 5, 1]]), nextDayGate('T2', 2, [[3, 0, 3]])]);
    expect(rows[0]!.cells.T2).toEqual({ pickups: 0, required: 3, over: false, none: true });
  });

  it('예측에 없는 인도장의 칸은 물량 없음(0건 · 0개, none)으로 채운다', () => {
    const rows = nextDayRows([nextDayGate('T1E', 4, [[9, 150, 4]])]);
    expect(rows[0]!.cells.CON).toEqual({ pickups: 0, required: 0, over: false, none: true });
  });

  it('다음 날 값이 없으면(빈 배열) 행이 없다', () => {
    expect(nextDayRows([gate(4, [], [], null)])).toEqual([]);
  });
});

describe('nextDaySummary', () => {
  // 결정 #29: 가장 바쁜 시간(수령 최대)과 함께 권고 창구가 가장 큰 시간 · 그 값, 부족은 하루 중 최대 부족
  it('하루 합계와 가장 바쁜 시간, 그때의 권고 창구 수, 권고 창구가 가장 큰 시간과 부족', () => {
    // 12.5 + 40.2 + 203.1 + 9 = 264.8건. 가장 많은 15시(203.1건)의 권고 창구 6개 = 하루 중 가장 큰 권고. 6 − 창구 4 = 2개 부족
    const g = nextDayGate('T1E', 4, [[6, 12.5, 1], [7, 40.2, 2], [15, 203.1, 6], [23, 9, 1]]);
    expect(nextDaySummary(g)).toEqual({ total: 264.8, peakHour: 15, peakRequired: 6, maxHour: 15, maxRequired: 6, shortBy: 2 });
  });

  it('가장 바쁜 시간과 권고 창구가 가장 큰 시간이 다를 수 있다 (넘어온 줄 때문에)', () => {
    // 10시 150건 · 권고 4개, 18시 120건 · 권고 5개, 창구 4개 → 가장 바쁜 10시(4개, 충분), 권고 최대 18시 5개 → 1개 부족
    const g = nextDayGate('T1E', 4, [[10, 150, 4], [18, 120, 5]]);
    expect(nextDaySummary(g)).toEqual({ total: 270, peakHour: 10, peakRequired: 4, maxHour: 18, maxRequired: 5, shortBy: 1 });
  });

  it('권고 최대는 물량이 있는 시간만 보고, 같으면 앞 시간', () => {
    // 3시는 0건 · 권고 3개라 빠진다. 9시 · 12시 모두 권고 2개 → 앞 시간 9시. 창구 4개라 부족 0
    const g = nextDayGate('T1E', 4, [[3, 0, 3], [9, 10, 2], [12, 30, 2]]);
    expect(nextDaySummary(g)).toEqual({ total: 40, peakHour: 12, peakRequired: 2, maxHour: 9, maxRequired: 2, shortBy: 0 });
  });

  it('건수가 같으면 앞 시간대가 가장 바쁜 시간이다', () => {
    const g = nextDayGate('T1E', 4, [[10, 80, 3], [14, 80, 2]]);
    expect(nextDaySummary(g)).toEqual({ total: 160, peakHour: 10, peakRequired: 3, maxHour: 10, maxRequired: 3, shortBy: 0 });
  });

  it('물량이 없으면 가장 바쁜 시간 · 권고 최대가 없다', () => {
    const none = { total: 0, peakHour: null, peakRequired: 0, maxHour: null, maxRequired: 0, shortBy: 0 };
    expect(nextDaySummary(nextDayGate('T1E', 4, []))).toEqual(none);
    expect(nextDaySummary(gate(4, [], [], null))).toEqual(none);
  });
});

describe('nextDayStale — 다음 날 화면 수집 지연 표시 (결정 #38)', () => {
  it('인도장 예측 중 하나라도 stale이면 true', () => {
    expect(nextDayStale([gate(4, [], [], null), { ...gate(4, [], [], null, 'T2'), stale: true }])).toBe(true);
    expect(nextDayStale([gate(4, [], [], null)])).toBe(false);
  });
});

describe('nextDayDateText', () => {
  it('YYYYMMDD → 날짜와 요일', () => {
    // 2026-12-15는 화요일, 2027-01-01은 금요일
    expect(nextDayDateText('20261215')).toBe('2026-12-15 (화)');
    expect(nextDayDateText('20270101')).toBe('2027-01-01 (금)');
  });

  it('형식이 다르면 받은 값을 그대로 돌려준다', () => {
    expect(nextDayDateText('내일')).toBe('내일');
  });
});

describe('knownShareText', () => {
  it('확정 물량 비율과 나머지가 평시 평균임을 함께 적는다', () => {
    // 0.62 → 확정 62%, 나머지 38%
    expect(knownShareText(0.62)).toEqual({ label: '확정 물량 62%', note: '이미 팔린 물량이 62%이고, 나머지 38%는 평시 평균(운항편 × 편당 평시 물량)으로 채운 추정값입니다.' });
  });

  it('확정 물량이 없으면 전부 평시 평균이라고 적는다', () => {
    expect(knownShareText(0)).toEqual({ label: '확정 물량 0%', note: '이미 팔린 물량이 아직 없어 전부 평시 평균(운항편 × 편당 평시 물량)입니다. 실제 예약 상황은 반영되지 않았습니다.' });
  });
});
