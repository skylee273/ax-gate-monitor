import { describe, expect, it } from 'vitest';
import type { ClusterId, Forecast, GateCode, GateForecast, Level } from '@ax/shared';
import { gateNotices } from './AirportMap';

/** 2026-12-14 14:30 KST부터 30분 간격 */
const T0 = Date.parse('2026-12-14T14:30:00+09:00');
const iso = (i: number) => new Date(T0 + i * 30 * 60_000).toISOString();

const CLUSTER: Record<GateCode, ClusterId> = { T1E: 'gT1E', T1W: 'gT1W', CON: 'gCon', T2: 'gT2' };

/** peak: [구간 번호, 예상 대기(분), 수준] 또는 null(전부 원활) */
function gate(code: GateCode, peak: [number, number, Level] | null): GateForecast {
  return {
    gate: code, clusterId: CLUSTER[code], counters: 4, perCounterPerHour: 40, backlogNow: 0, counterQueueNow: 0, waitingGoodsNow: 0, today: [],
    peak: peak && { start: iso(peak[0]), waitMin: peak[1], requiredCounters: 6, level: peak[2] },
    drivers: [], tomorrow: [],
  };
}

function forecast(gates: GateForecast[]): Forecast {
  return {
    generatedAt: iso(0), estimated: true, bucketMin: 30, horizonMin: 180, targetWaitMin: 10, leadSource: 'history',
    tomorrow: null, flightsMissing: false, arrivalBasis: { unknownGate: 0, fallbackUsed: 0 }, caveats: [], gates, accuracy: null,
  };
}

const now = (levels: Partial<Record<ClusterId, Level>>) => Object.entries(levels).map(([id, level]) => ({ id: id as ClusterId, level: level as Level }));

describe('gateNotices — 도면의 정체 예고', () => {
  it('지금은 원활이지만 예측 범위 안에 주의 이상이 있으면 가장 긴 구간의 시각과 대기시간을 적는다', () => {
    // 14:30 기준 넷째 구간(16:00~16:30)에 최대 23.6분 → 반올림 24분, 목표 10분의 2배를 넘어 정체 수준.
    // 대기는 구간 끝 값이라 칸 끝 시각 16:30을 쓴다 (결정 #13: 예전 기대값 '16:00 대기 24분')
    const n = gateNotices(now({ gT1E: 'ok' }), forecast([gate('T1E', [3, 23.6, 'jam'])]));
    expect(n).toEqual({ gT1E: { gate: 'T1E', level: 'jam', text: '16:30 기준 대기 24분', stale: false } });
  });

  it('예측이 전부 원활(peak 없음)이면 예고가 없다', () => {
    expect(gateNotices(now({ gT1E: 'ok', gT2: 'warn' }), forecast([gate('T1E', null), gate('T2', null)]))).toEqual({});
  });

  it('현재가 이미 정체인 인도장에는 붙이지 않고, 현재 주의인 인도장에는 붙인다', () => {
    // T1E: 현재 정체 → 제외. T1W: 현재 주의, 15:00(둘째 구간, 끝 15:30) 14분 주의 → 표시. CON: 현재 원활, peak 없음 → 제외.
    // T2: 현재 원활, 17:00(여섯째 구간, 끝 17:30) 31분 → 표시. 문구는 칸 끝 시각 (결정 #13)
    const n = gateNotices(
      now({ gT1E: 'jam', gT1W: 'warn', gCon: 'ok', gT2: 'ok' }),
      forecast([gate('T1E', [2, 40, 'jam']), gate('T1W', [1, 14, 'warn']), gate('CON', null), gate('T2', [5, 31, 'jam'])]),
    );
    expect(n).toEqual({
      gT1W: { gate: 'T1W', level: 'warn', text: '15:30 기준 대기 14분', stale: false },
      gT2: { gate: 'T2', level: 'jam', text: '17:30 기준 대기 31분', stale: false },
    });
    expect(Object.keys(n)).toHaveLength(2); // 구간 상태 카드의 '예고 2'
  });

  it('예측이 없거나 도면에 그 구간이 없으면 예고가 없다', () => {
    expect(gateNotices(now({ gT1E: 'ok' }), null)).toEqual({});
    expect(gateNotices(now({ gT1E: 'ok' }), undefined)).toEqual({});
    expect(gateNotices(now({ shop: 'ok' }), forecast([gate('T1E', [3, 24, 'jam'])]))).toEqual({});
  });

  it('수집 지연 중의 예측(gates[].stale)이면 예고에 stale을 표시한다 (결정 #12)', () => {
    const g = { ...gate('T1E', [0, 15, 'warn']), stale: true };
    // 14:30 구간의 끝 15:00
    expect(gateNotices(now({ gT1E: 'ok' }), forecast([g]))).toEqual({ gT1E: { gate: 'T1E', level: 'warn', text: '15:00 기준 대기 15분', stale: true } });
  });

  it('peak 수준이 원활로 온 값은 예고로 치지 않는다', () => {
    expect(gateNotices(now({ gT1E: 'ok' }), forecast([gate('T1E', [0, 9, 'ok'])]))).toEqual({});
  });
});
