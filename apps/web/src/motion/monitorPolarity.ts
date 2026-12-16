/**
 * 관제 탭 숫자의 극성 표 (순수). 값이 늘면 나쁜가(higherWorse) · 좋은가(higherBetter) · 방향이 없는가(neutral).
 * <Num polarity> · 칸 하이라이트가 여기서만 극성을 가져온다 — 컴포넌트에 'higherWorse'를 흩어 쓰지 않는다.
 * 나빠진 쪽만 주황, 좋아짐 · 방향 없음은 회색 (change.ts).
 */
import type { Level, Stage } from '@ax/shared';
import type { Polarity } from './change';

export const MONITOR_POLARITY = {
  /** 머리: 처리 중 빌 */
  inProcess: 'higherWorse',
  /** 머리: 주문→인도 리드타임(분) */
  avgLeadMin: 'higherWorse',
  /** 머리: 최근 1시간 인도 */
  delivered1h: 'higherBetter',
  /** 단계별 현황 0~3단계 체류 빌 */
  stageCount: 'higherWorse',
  /** 단계별 현황 4단계 수령(최근 1시간 고객인도) */
  receivedCount: 'higherBetter',
  /** 구간 체류 빌 (마커 · TOP 5 · 상세) */
  dwellCount: 'higherWorse',
  /** 평균 체류(분) */
  avgDwellMin: 'higherWorse',
  /** SLA 대비 비율 */
  slaRatio: 'higherWorse',
  /** 히트맵 칸 (SLA 대비 또는 평시 대비 건수) */
  heatCell: 'higherWorse',
  /** VOC 건수 (전체 · 구간별) */
  vocCount: 'higherWorse',
  /** VOC 평시 대비 % */
  vocVsBaselinePct: 'higherWorse',
  /** 주의 · 정체 구간 연관 VOC 비율 % */
  vocCongestedSharePct: 'higherWorse',
  /** 체류–VOC 상관 r — 방향 없음 */
  correlationR: 'neutral',
  /** VOC 매핑 방식별 건수 (빌 · 추정 · 미매핑) — 방향 없음 */
  vocMapping: 'neutral',
  /** 빌상태 × 상품위치 칸 건수 — 처리 중 + 최근 1시간 인도가 섞여 방향 없음 */
  matrixCount: 'neutral',
  /** 판매형태별 처리 중 빌 */
  saleInProcess: 'higherWorse',
  /** 판매형태별 주문→인도장 도착(분) */
  saleLeadMin: 'higherWorse',
  /** 미인도 건수 (전체 · 인도장별) */
  undelivered: 'higherWorse',
  /** 반입면장 처리 중 (06 등록 · 07 확정) */
  returnPending: 'higherWorse',
  /** 출국 임박 미도착 빌 */
  departureRisk: 'higherWorse',
} as const satisfies Record<string, Polarity>;

/** 단계별 현황: 수령(4단계)만 늘면 좋음 */
export const stagePolarity = (stage: Stage | number): Polarity => (stage === 4 ? MONITOR_POLARITY.receivedCount : MONITOR_POLARITY.stageCount);

/** 도면 등급별 구간 수: 정체 · 주의는 늘면 나쁨, 원활은 늘면 좋음 */
export const levelCountPolarity = (l: Level): Polarity => (l === 'ok' ? 'higherBetter' : 'higherWorse');
