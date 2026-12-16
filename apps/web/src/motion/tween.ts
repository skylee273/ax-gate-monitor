/**
 * 숫자 굴리기 계산 (순수 함수). 시각은 인자로 받는다 (rAF 시각 또는 테스트 시각, ms).
 * 새 값이 오면 지금 보이는 값에서 새 목표로 이어 간다 — 빨리 감기 중 수집이 잦아도 끊기지 않게.
 */
export type Tween = { from: number; to: number; start: number; dur: number };

/** 감속 곡선 1 − (1 − t)³. t는 0~1로 자른다 */
export const easeOut = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** 3;
};

export const tweenDone = (tw: Tween, now: number): boolean => tw.dur <= 0 || now - tw.start >= tw.dur;

/** now 시각에 보일 값 */
export function tweenAt(tw: Tween, now: number): number {
  if (tweenDone(tw, now)) return tw.to;
  if (now <= tw.start) return tw.from;
  return tw.from + (tw.to - tw.from) * easeOut((now - tw.start) / tw.dur);
}

/** 새 목표. 진행 중인 굴리기가 없으면(처음 값) 굴리지 않고 바로 보인다. dur 0이면 바로 새 값 */
export function retarget(tw: Tween | null, to: number, now: number, dur: number): Tween {
  const from = tw ? tweenAt(tw, now) : to;
  return { from, to, start: now, dur };
}
