/**
 * 호버 연동 (step 8-3): App이 지금 올려 둔 대상 하나를 들고, 같은 구간 · 인도장 · 시간을 가진 항목이 함께 강조된다.
 * 판단은 explore.ts hoverMatch (순수). 터치(호버 없음)는 누를 때 같은 강조를 세운다.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { closeOnKey, hoverClass, hoverMatch, sameHover, type Hover, type HoverKey } from './explore';

type Ctx = { hover: Hover; setHover: (h: Hover) => void };
const HoverCtx = createContext<Ctx>({ hover: null, setHover: () => undefined });

export function HoverProvider({ children }: { children: ReactNode }) {
  const [hover, set] = useState<Hover>(null);
  const setHover = useCallback((h: Hover) => set((cur) => (sameHover(cur, h) ? cur : h)), []);
  const value = useMemo(() => ({ hover, setHover }), [hover, setHover]);
  return <HoverCtx.Provider value={value}>{children}</HoverCtx.Provider>;
}

export const useHover = () => useContext(HoverCtx);

export type HoverHandlers = {
  onPointerEnter: (e: React.PointerEvent) => void;
  onPointerLeave: (e: React.PointerEvent) => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
};

/** 대상에 붙일 이벤트: 마우스는 올리면 세우고 떠나면 지운다, 터치 · 펜은 누를 때 세운다, 키보드 포커스도 같다 */
export function hoverHandlers(setHover: (h: Hover) => void, target: HoverKey): HoverHandlers {
  return {
    onPointerEnter: (e) => e.pointerType === 'mouse' && setHover(target),
    onPointerLeave: (e) => e.pointerType === 'mouse' && setHover(null),
    onPointerDown: (e) => e.pointerType !== 'mouse' && setHover(target),
    onFocus: () => setHover(target),
    onBlur: () => setHover(null),
  };
}

/**
 * 항목 하나: [강조 클래스(hv-on · hv-dim · ''), 이벤트]. item = 이 항목이 가진 차원, target = 올렸을 때 세울 대상 (기본 item)
 */
export function useHoverItem(item: HoverKey, target: HoverKey | null = item): [string, Partial<HoverHandlers>] {
  const { hover, setHover } = useHover();
  const cls = hoverClass(hoverMatch(hover, item)) ?? '';
  return [cls, target ? hoverHandlers(setHover, target) : {}];
}

/** 열린 것이 있을 때만 Esc로 닫는다 (펼침 행 · 히트맵 칸 카드) */
export function useEscapeClose(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (closeOnKey('x', e.key) === null) close();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, close]);
}

/** 탭을 바꾸면 올려 둔 대상을 지운다 (다른 탭 항목이 흐린 채 남지 않게) */
export function HoverReset({ view }: { view: string }) {
  const { setHover } = useHover();
  useEffect(() => setHover(null), [view, setHover]);
  return null;
}
