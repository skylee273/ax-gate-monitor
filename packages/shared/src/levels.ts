import { CLUSTERS, type ClusterId } from './clusters.js';
import type { Level, Settings } from './types.js';

export function levelOf(ratio: number, t: Settings['thresholds']): Level {
  if (ratio > t.jam) return 'jam';
  if (ratio > t.warn) return 'warn';
  return 'ok';
}

export const DEFAULT_SETTINGS: Settings = {
  sla: Object.fromEntries(CLUSTERS.map((c) => [c.id, c.defaultSla])) as Record<ClusterId, number>,
  thresholds: { warn: 1.1, jam: 1.4 },
  vocBadgeMin: 5,
  vocSpikeRatio: 2.5,
  riskWindowMin: 120,
  // 아래 예측 기준값은 모두 현장 확인 전 임시값이다 (시뮬레이터 기준값과 같은 수치). 실제 운영값을 받으면 바꾼다.
  /** 인도장별 창구 수 · 창구 1개의 시간당 처리 건수 — 임시값 */
  gates: {
    T1E: { counters: 6, perCounterPerHour: 40 },
    T1W: { counters: 4, perCounterPerHour: 40 },
    CON: { counters: 3, perCounterPerHour: 40 },
    T2: { counters: 5, perCounterPerHour: 40 },
  },
  /** 고객 대기시간 목표(분) — 임시값 */
  targetWaitMin: 10,
  /** 선행시간 기본값(분): 출국 약 100분 전 ± 30분 — 임시값 */
  pickupLead: { medianMin: 100, spreadMin: 30 },
};

export const LEVEL_LABEL: Record<Level, string> = { ok: '원활', warn: '주의', jam: '정체' };
