/**
 * 변화 판단 (순수 함수). 화면 하이라이트가 "바뀌었나 · 나빠졌나"를 여기서만 정한다.
 * 색: 나빠짐 = 주황(flash-worse), 좋아짐 · 방향 없음 = 회색(flash-better). 처음 값은 빛나지 않는다.
 */
import type { Level } from '@ax/shared';

/** 값이 늘면 나쁜가(대기 · 체류 · 권고 창구), 좋은가(적중률), 방향이 없는가(상관 r 등) */
export type Polarity = 'higherWorse' | 'higherBetter' | 'neutral';
export type Change = 'worse' | 'better' | 'same' | 'none';

const known = (v: number | null): v is number => v != null && Number.isFinite(v);

/**
 * 이전 값 → 새 값의 변화. null · NaN이 끼면 'none'(처음 값 · 값 없음은 빛나지 않음).
 * neutral은 바뀌면 'better'(회색) — 주황은 나빠진 값에만 쓴다.
 */
export function changeOf(prev: number | null, next: number | null, polarity: Polarity): Change {
  if (!known(prev) || !known(next)) return 'none';
  if (prev === next) return 'same';
  if (polarity === 'neutral') return 'better';
  const up = next > prev;
  return up === (polarity === 'higherWorse') ? 'worse' : 'better';
}

const RANK: Record<Level, number> = { ok: 0, warn: 1, jam: 2 };

/** 등급 변화 (원활 < 주의 < 정체). 처음 등급(prev null)은 'none' */
export function levelChange(prev: Level | null, next: Level): Change {
  if (prev == null) return 'none';
  const d = RANK[next] - RANK[prev];
  return d > 0 ? 'worse' : d < 0 ? 'better' : 'same';
}

export type FlashClass = 'flash-worse' | 'flash-better';

/** 변화 → 하이라이트 클래스 (same · none은 없음) */
export const flashClass = (c: Change): FlashClass | null => (c === 'worse' ? 'flash-worse' : c === 'better' ? 'flash-better' : null);

/** 하이라이트 상태: 붙은 클래스와 다시 시작한 차례(gen — CSS 애니메이션을 처음부터 다시 돌리는 데 쓴다) */
export type FlashState = { cls: FlashClass | null; gen: number };

/**
 * 새 변화가 오면 클래스를 하나만 두고 차례만 올린다 (빛나는 중이어도 쌓지 않고 다시 시작).
 * same · none은 상태를 그대로 돌려준다 (진행 중인 빛남을 끊지 않음)
 */
export function nextFlash(s: FlashState, c: Change): FlashState {
  const cls = flashClass(c);
  return cls ? { cls, gen: s.gen + 1 } : s;
}
