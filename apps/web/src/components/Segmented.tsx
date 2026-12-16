/**
 * 세그먼트 단추 (E29, step 8-7): 앱의 보기 전환 · 빠른 선택 단추를 같은 모양으로. 선택 칸(.seg-thumb)이 부드럽게 미끄러진다
 * (--dur-base, 움직임 줄이기면 즉시). 선택 판단은 motion/polish.ts segIndex (순수) — 목록에 없는 값이면 선택 칸을 숨긴다.
 * 키보드: Tab으로 단추마다, Enter/Space로 고름. 선택된 단추는 aria-pressed=true.
 */
import { cx } from '../format';
import { segIndex } from '../motion/polish';

export type SegOption<T extends string> = { value: T; label: string; title?: string };

export function Segmented<T extends string>({ options, value, onChange, label, className }: {
  options: readonly SegOption<T>[];
  value: string;
  onChange: (v: T) => void;
  /** 묶음 이름 (화면 읽기) */
  label: string;
  className?: string;
}) {
  const i = segIndex(options, value);
  return (
    <div className={cx('seg', className)} role="group" aria-label={label} style={{ '--seg-n': options.length, '--seg-i': Math.max(i, 0) } as React.CSSProperties}>
      {i >= 0 && <span className="seg-thumb" aria-hidden />}
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
