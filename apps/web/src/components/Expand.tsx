/**
 * 표 행 누르면 펼침 (step 8-3): 행을 누르거나 행 머리 단추에서 Enter/Space → 바로 아래 근거 행이 높이 애니메이션으로 열린다.
 * 한 번에 한 행만 (explore.ts toggleOpen). 근거는 화면에 이미 있는 값 · 설명만 다시 보여 준다 (새 계산 없음).
 * 닫힌 근거 행도 그려 두어 닫힐 때도 부드럽게 접힌다 (inert · aria-hidden).
 */
import type { ReactNode } from 'react';
import { cx } from '../format';

/** 행 머리의 펼침 단추 (aria-expanded · aria-controls). 누르면 행의 onClick까지 올라가 한 번만 바뀐다 */
export function ExpandButton({ open, controls, children }: { open: boolean; controls: string; children: ReactNode }) {
  return (
    <button type="button" className={cx('xp-btn', open && 'open')} aria-expanded={open} aria-controls={controls}>
      <svg className="xp-chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M3 2l3.5 3L3 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      {children}
    </button>
  );
}

/** 근거 행: colSpan 칸 하나에 펼침 내용 */
export function ExpandRow({ id, open, colSpan, children }: { id: string; open: boolean; colSpan: number; children: ReactNode }) {
  return (
    <tr className={cx('xp-detail', open && 'open')} aria-hidden={!open}>
      <td colSpan={colSpan}>
        <div className="xp-wrap" id={id} inert={!open}>
          <div className="xp-in">{children}</div>
        </div>
      </td>
    </tr>
  );
}

/** 안정적인 id 조각 (공백 · 기호 제거) */
export const xpId = (...parts: (string | number)[]) => `xp-${parts.join('-').replace(/[^a-zA-Z0-9_-]/g, '')}`;
