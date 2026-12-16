import type { ReactNode, TdHTMLAttributes } from 'react';
import { cx, num } from '../format';
import type { Polarity } from './change';
import { useChangeFlash, useTweenNumber } from './hooks';
import { toneClass, type Tone } from './tone';

type Props = {
  value: number | null;
  /** 늘면 나쁜가(higherWorse) · 좋은가(higherBetter) · 방향 없음(neutral) — 나빠진 쪽만 주황으로 빛난다 */
  polarity: Polarity;
  /** 표시 형식 (굴리는 중간 값에도 쓴다). 기본: 정수 + 천 단위 쉼표 */
  format?: (n: number) => string;
  /** 값이 없을 때 (회색 보조 글자) */
  empty?: string;
  /** 주의 · 정체 칸 강조 (motion/tone.ts cellTone 등으로 고른 값) */
  tone?: Tone;
  className?: string;
  title?: string;
  /** 숫자 뒤에 붙는 단위 · 보조 글자(<small>) */
  children?: ReactNode;
} & Omit<TdHTMLAttributes<HTMLTableCellElement>, 'children' | 'className' | 'title'>;

/**
 * 표의 숫자 칸(<td>) 공용: <Num>과 같은 굴리기(E01) + 바뀐 칸 하이라이트(E02)를 칸 전체에 건다.
 * 하이라이트를 글자(span)가 아니라 칸에 걸어 칸 배경이 빛난다. 값 · 계산은 바꾸지 않는다.
 */
export function NumCell({ value, polarity, format = num, empty = '—', tone = 'none', className, title, children, ...rest }: Props) {
  const shown = useTweenNumber(value);
  const flash = useChangeFlash(value, polarity);
  const none = shown == null || !Number.isFinite(shown);
  return (
    // rest: 호버 연동 · 툴팁 · 펼침 이벤트와 aria (step 8-3)
    <td {...rest} className={cx('num', flash, toneClass(tone), className)} title={title}>
      {none ? <span className="aux">{empty}</span> : format(shown)}
      {children}
    </td>
  );
}
