/**
 * 공용 풍부한 툴팁 (E15): 값 · 기준 대비 % · 등급 점 · 기준선이 그려진 작은 막대 · "추정" 칩.
 * 내용은 tooltipModel(순수). 한 화면에 툴팁 층 하나(TooltipLayer, position: fixed)만 두어 표 · 히트맵의 가로 스크롤에 잘리지 않는다.
 * 마우스를 올리거나 키보드 포커스가 가면 보이고, 값이 바뀌면 열린 툴팁도 새 값으로 바뀐다. 기존 title 속성 툴팁을 대신한다.
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LV } from '../theme';
import { cx } from '../format';
import type { TipModel } from './tooltipModel';

/** 툴팁을 붙일 자리 (화면 좌표) */
export type TipAnchor = { left: number; top: number; bottom: number; width: number };
type Anchor = TipAnchor;
type Open = { id: string; model: TipModel; anchor: Anchor };
type Ctx = { openId: string | null; show: (id: string, model: TipModel, el: Element | Anchor) => void; update: (id: string, model: TipModel) => void; hide: (id: string) => void };
const TipCtx = createContext<Ctx>({ openId: null, show: () => undefined, update: () => undefined, hide: () => undefined });

export function TooltipLayer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const show = useCallback((id: string, model: TipModel, el: Element | Anchor) => {
    const r = el instanceof Element ? el.getBoundingClientRect() : el;
    setOpen((o) => {
      const anchor = { left: r.left, top: r.top, bottom: r.bottom, width: r.width };
      // 같은 대상 · 같은 자리 · 같은 내용이면 그대로 (포인터가 한 칸 안에서 움직일 때 다시 그리지 않게)
      if (o && o.id === id && o.model === model && o.anchor.left === anchor.left && o.anchor.top === anchor.top) return o;
      return { id, model, anchor };
    });
  }, []);
  const update = useCallback((id: string, model: TipModel) => setOpen((o) => (o && o.id === id ? { ...o, model } : o)), []);
  const hide = useCallback((id: string) => setOpen((o) => (o && o.id === id ? null : o)), []);
  // 스크롤하면 닫는다 (자리가 어긋나지 않게)
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    window.addEventListener('scroll', close, true);
    return () => window.removeEventListener('scroll', close, true);
  }, [open]);
  const value = useMemo(() => ({ openId: open?.id ?? null, show, update, hide }), [open?.id, show, update, hide]);
  return (
    <TipCtx.Provider value={value}>
      {children}
      {open && <TipBox id={open.id} model={open.model} anchor={open.anchor} />}
    </TipCtx.Provider>
  );
}

/** 툴팁 상자: 기본은 대상 위 가운데, 위가 모자라면 아래. 화면 양끝을 넘지 않게 민다 */
function TipBox({ id, model, anchor }: { id: string; model: TipModel; anchor: Anchor }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = anchor.top - h - 8 < 4;
    const left = Math.min(window.innerWidth - w - 6, Math.max(6, anchor.left + anchor.width / 2 - w / 2));
    setPos({ left, top: below ? anchor.bottom + 8 : anchor.top - h - 8, below });
  }, [anchor, model]);
  const L = model.level ? LV[model.level] : null;
  return (
    <div ref={ref} id={id} role="tooltip" className={cx('rtip', pos?.below && 'below')}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
      <div className="rtip-hd">
        {L && <i className="rtip-dot" style={{ background: L.c }} aria-hidden />}
        <span className="rtip-ttl">{model.title}</span>
        {L && <span className="rtip-lv" style={{ color: L.tc }}>{L.t}</span>}
        {model.estimate && <span className="chip">추정</span>}
      </div>
      <div className="rtip-v num">{model.value}</div>
      {model.vs && <div className="rtip-vs num">{model.vs}</div>}
      {model.bar && (
        <div className="rtip-bar" aria-hidden>
          <i className="fill" style={{ width: `${model.bar.fill}%`, background: L ? L.c : 'var(--text2)' }} />
          <i className="base" style={{ left: `${model.bar.base}%` }} />
        </div>
      )}
      {model.notes.map((n) => <div key={n} className="rtip-note">{n}</div>)}
    </div>
  );
}

export type TipProps = {
  'aria-describedby'?: string;
  onPointerEnter: (e: React.PointerEvent) => void;
  onPointerLeave: () => void;
  onFocus: (e: React.FocusEvent) => void;
  onBlur: () => void;
};

/** 대상에 붙일 이벤트 · aria. model이 null이면 툴팁 없음 */
export function useTip(model: TipModel | null): TipProps | Record<string, never> {
  const id = `rtip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { openId, show, update, hide } = useContext(TipCtx);
  const on = openId === id;
  const key = model ? JSON.stringify(model) : '';
  const latest = useRef(model);
  latest.current = model;
  // 열려 있는 동안 값이 바뀌면 같은 자리에서 내용만 바꾼다
  useEffect(() => {
    if (on && latest.current) update(id, latest.current);
  }, [on, key, id, update]);
  // 대상이 사라지면 닫는다
  useEffect(() => () => hide(id), [id, hide]);
  if (!model) return {};
  return {
    'aria-describedby': on ? id : undefined,
    onPointerEnter: (e) => latest.current && show(id, latest.current, e.currentTarget as Element),
    onPointerLeave: () => hide(id),
    onFocus: (e) => latest.current && show(id, latest.current, e.currentTarget as Element),
    onBlur: () => hide(id),
  };
}

/**
 * 요소 하나에 붙일 수 없는 대상(한 SVG 안의 히트맵 칸 · 타임라인 칸처럼 포인터 위치로 고르는 것)에 쓰는 툴팁.
 * show(model, 자리)로 열고 hide()로 닫는다. 자리는 화면 좌표(getBoundingClientRect 기준) 상자.
 */
export function useTipAt(): { id: string; show: (model: TipModel, at: TipAnchor) => void; hide: () => void } {
  const id = `rtip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { show, hide } = useContext(TipCtx);
  useEffect(() => () => hide(id), [id, hide]);
  return useMemo(() => ({ id, show: (model: TipModel, at: TipAnchor) => show(id, model, at), hide: () => hide(id) }), [id, show, hide]);
}

type Handler = ((e: never) => void) | undefined;
/** 같은 이름의 이벤트를 차례로 부른다 (호버 연동 + 툴팁) */
export function joinHandlers<A extends Record<string, unknown>, B extends Record<string, unknown>>(a: A, b: B): A & B {
  const out: Record<string, unknown> = { ...a, ...b };
  for (const k of Object.keys(a)) {
    const fa = a[k] as Handler;
    const fb = b[k] as Handler;
    if (typeof fa === 'function' && typeof fb === 'function') out[k] = (e: never) => { fa(e); fb(e); };
  }
  return out as A & B;
}
