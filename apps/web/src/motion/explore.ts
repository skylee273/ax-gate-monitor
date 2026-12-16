/**
 * 탐색 상태 판단 (순수 함수, step 8-3): 호버 연동 강조(E14) · 누르면 펼침(한 번에 하나) · 히트맵 행과 구간 잇기.
 * 화면(HoverContext · 펼침 행)은 여기서 고른 값만 그린다. 값 · 계산은 바꾸지 않는다.
 */
import type { ClusterId, GateCode } from '@ax/shared';

/**
 * 지금 올려 둔 대상 (App의 HoverContext). 차원마다 비교한다:
 * cluster · clusters = 구간(마커 · 옆 패널 행 · 히트맵 행의 이어진 구간), state = 처리상태(히트맵 행),
 * gate = 인도장, bucketStart = 예측 구간 시작(epoch ms), hour = 시(다음 날 표 · 히트맵 시각).
 */
export type HoverKey = {
  cluster?: ClusterId;
  clusters?: readonly ClusterId[];
  state?: string;
  gate?: GateCode;
  bucketStart?: number;
  hour?: number;
};
export type Hover = HoverKey | null;
export type HoverMatch = 'on' | 'dim' | 'idle';

const clusterSet = (k: HoverKey): readonly ClusterId[] | undefined => (k.cluster !== undefined ? [k.cluster] : k.clusters);

/**
 * 강조 판단: 호버가 없으면 idle. 호버와 항목이 함께 가진 차원이 하나도 없으면 idle(관계 없음 — 흐리지 않음).
 * 함께 가진 차원이 모두 맞으면 on, 하나라도 다르면 dim(투명도 0.4).
 * 구간 차원은 목록끼리 하나라도 겹치면 맞다고 본다 (히트맵 처리상태 행 ↔ 여러 구간).
 */
export function hoverMatch(hover: Hover, item: HoverKey): HoverMatch {
  if (!hover) return 'idle';
  let shared = 0;
  let ok = true;
  const hc = clusterSet(hover);
  const ic = clusterSet(item);
  if (hc && ic) {
    shared++;
    if (!hc.some((c) => ic.includes(c))) ok = false;
  }
  for (const k of ['state', 'gate', 'bucketStart', 'hour'] as const) {
    if (hover[k] === undefined || item[k] === undefined) continue;
    shared++;
    if (hover[k] !== item[k]) ok = false;
  }
  if (shared === 0) return 'idle';
  return ok ? 'on' : 'dim';
}

export const isHighlighted = (hover: Hover, item: HoverKey) => hoverMatch(hover, item) === 'on';

/** CSS 클래스: .hv-on(강조) · .hv-dim(투명도 --dim-opacity 0.4) */
export const hoverClass = (m: HoverMatch): 'hv-on' | 'hv-dim' | null => (m === 'on' ? 'hv-on' : m === 'dim' ? 'hv-dim' : null);

/** 같은 대상인가 (같은 칸 안에서 포인터가 움직일 때 상태를 다시 세우지 않으려고) */
export function sameHover(a: Hover, b: Hover): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ac = a.clusters ?? [];
  const bc = b.clusters ?? [];
  return (
    a.cluster === b.cluster && a.state === b.state && a.gate === b.gate && a.bucketStart === b.bucketStart && a.hour === b.hour &&
    ac.length === bc.length && ac.every((c, i) => c === bc[i])
  );
}

/** 히트맵 처리상태 행과 이어진 구간: 구간 상세 표(rows)에 그 처리상태가 있는 구간 (구간 순서) */
export function linkedClusters(stateId: string, clusters: readonly { id: ClusterId; rows: readonly { processStateId: string }[] }[]): ClusterId[] {
  return clusters.filter((c) => c.rows.some((r) => r.processStateId === stateId)).map((c) => c.id);
}

// ───── 누르면 펼침 (한 번에 하나) ─────

/** 같은 것을 다시 누르면 닫히고, 다른 것을 누르면 그것만 열린다 */
export const toggleOpen = (open: string | null, key: string): string | null => (open === key ? null : key);
/** 펼침 키: Enter · Space */
export const isExpandKey = (key: string) => key === 'Enter' || key === ' ';
/** Esc로 닫기 */
export const closeOnKey = (open: string | null, key: string): string | null => (key === 'Escape' ? null : open);
