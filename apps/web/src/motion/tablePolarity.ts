/**
 * 표 숫자 칸의 변화 방향(polarity) — 화면별 한곳에 모은다 (step 8-1).
 * 바뀐 칸 하이라이트는 나빠진 쪽만 주황(change.ts). 수요 · 물량처럼 늘어도 나쁘다고 할 수 없는 값은 neutral(회색).
 * 수집마다 값이 바뀌는 표(인도장 예측 · 근거 · 다음 날)에만 쓴다. 일일 요약 · 원패킹은 날짜를 고를 때만 바뀌어
 * 날짜 사이 차이를 "바뀜"으로 빛내면 오해를 사므로 하이라이트를 걸지 않는다.
 */
import type { Polarity } from './change';

/** 인도장 예측 · 30분 단위 예측 표 */
export const FORECAST_POLARITY = {
  /** 물건 도착 (건) — 물량 */
  arrivals: 'neutral',
  /** 고객 수령 (건) — 수요 */
  pickups: 'neutral',
  /** 대기 건수 (구간 끝) — 늘면 나쁨 */
  backlog: 'higherWorse',
  /** 예상 대기 (분) — 늘면 나쁨 */
  waitMin: 'higherWorse',
  /** 필요 창구 수 — 늘면 나쁨 */
  requiredCounters: 'higherWorse',
  /** 예측 근거 · 수요가 큰 편 건수 — 수요 */
  driverCount: 'neutral',
} as const satisfies Record<string, Polarity>;

/** 다음 날 계획 표 · 인도장별 하루 요약 */
export const NEXT_DAY_POLARITY = {
  /** 수령 예상 (건) · 하루 합계 — 수요 */
  pickups: 'neutral',
  /** 권고 창구 (개) — 늘면 나쁨 */
  required: 'higherWorse',
} as const satisfies Record<string, Polarity>;
