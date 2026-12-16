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
  /** 선행시간 기본값(분): 꼭짓점 100분 전, 100−2×30 ~ 100+2×30 = 40~160분 전 삼각 분포 (forecast/pickup.ts, 0분 아래는 잘라 냄) — 임시값 */
  pickupLead: { medianMin: 100, spreadMin: 30 },
  /** 원패킹 분할 분석: 비교에 필요한 집단별 최소 고객 수 · 늦은 빌 1건을 다시 합치는 시간(분) — 임시값 (현장 확인 전) */
  onePack: { minSample: 30, mergeMinPerBill: 4 },
};

export const LEVEL_LABEL: Record<Level, string> = { ok: '원활', warn: '주의', jam: '정체' };

/**
 * 설정 항목의 입력 범위 (양끝 포함). 서버 검증(apps/server/src/settings.ts)과 설정 화면(SettingsDrawer)이 함께 쓴다.
 * int가 true인 항목은 정수만 받는다. threshold는 비율(1.1 = 110%)이고 주의 < 정체여야 한다.
 */
export const SETTINGS_RANGE = {
  sla: { min: 1, max: 600, int: false },
  threshold: { min: 0.5, max: 5, int: false },
  vocBadgeMin: { min: 1, max: 100, int: true },
  vocSpikeRatio: { min: 1, max: 20, int: false },
  riskWindowMin: { min: 15, max: 480, int: true },
  counters: { min: 1, max: 50, int: true },
  perCounterPerHour: { min: 1, max: 300, int: false },
  targetWaitMin: { min: 1, max: 120, int: false },
  leadMedianMin: { min: 10, max: 600, int: false },
  leadSpreadMin: { min: 1, max: 300, int: false },
  onePackMinSample: { min: 5, max: 1000, int: true },
  onePackMergeMinPerBill: { min: 0.5, max: 60, int: false },
} as const satisfies Record<string, SettingRange>;
export interface SettingRange {
  min: number;
  max: number;
  int: boolean;
}

/** 설정 변경 보호(ADR-007): 관리 토큰을 싣는 요청 머리말 이름과, 토큰이 없거나 틀릴 때 서버가 401과 함께 돌려주는 error 값 */
export const ADMIN_TOKEN_HEADER = 'x-admin-token';
export const ADMIN_TOKEN_REQUIRED = 'admin_token_required';
