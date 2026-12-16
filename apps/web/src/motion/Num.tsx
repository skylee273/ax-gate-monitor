import { cx, num } from '../format';
import type { Polarity } from './change';
import { useChangeFlash, useTweenNumber } from './hooks';

type Props = {
  value: number | null;
  /** 늘면 나쁜가(higherWorse) · 좋은가(higherBetter) · 방향 없음(neutral) — 나빠진 쪽만 주황으로 빛난다 */
  polarity: Polarity;
  /** 표시 형식 (굴리는 중간 값에도 쓴다). 기본: 정수 + 천 단위 쉼표 */
  format?: (n: number) => string;
  /** 값이 없을 때 */
  empty?: string;
  durationMs?: number;
  className?: string;
  title?: string;
};

/**
 * 숫자 칸 공용: 굴리기(E01) + 바뀐 칸 하이라이트(E02) + tabular-nums.
 * 값 · 계산은 바꾸지 않는다 — 굴리는 동안의 중간 값만 잠깐 보이고 끝나면 받은 값 그대로다.
 */
export function Num({ value, polarity, format = num, empty = '—', durationMs, className, title }: Props) {
  const shown = useTweenNumber(value, { durationMs });
  const flash = useChangeFlash(value, polarity);
  return (
    <span className={cx('num', flash, className)} title={title}>
      {shown == null || !Number.isFinite(shown) ? empty : format(shown)}
    </span>
  );
}
