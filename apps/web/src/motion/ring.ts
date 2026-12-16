/**
 * 지도 마커 고리 (순수). 등급이 나빠진 순간에만 둘레로 연한 고리가 한 번 퍼지고 사라진다.
 * 좋아짐 · 같음 · 처음 등급은 고리 없음(색 전환만). 계속 맥박치지 않는다. 움직임 줄이기 중에는 고리 없음.
 */
import type { Change } from './change';

/** 고리 상태: 켜짐 여부와 다시 시작한 차례(gen — ring-a · ring-b를 번갈아 붙여 애니메이션을 처음부터) */
export type RingState = { on: boolean; gen: number };

/** 나빠짐만 고리를 (다시) 켠다. 진행 중이면 쌓지 않고 차례만 올린다 */
export function nextRing(s: RingState, c: Change, reduced: boolean): RingState {
  return c === 'worse' && !reduced ? { on: true, gen: s.gen + 1 } : s;
}

export const ringClass = (s: RingState): string => (s.on ? `ring-worse ${s.gen % 2 ? 'ring-a' : 'ring-b'}` : '');
