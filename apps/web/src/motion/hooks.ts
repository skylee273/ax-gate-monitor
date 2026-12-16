/**
 * 모션 훅. 판단은 순수 함수(change.ts · tween.ts · reduceMotion.ts)에 있고, 여기는 시각 · 타이머 · 구독만 맡는다.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { changeOf, levelChange, nextFlash, type FlashState, type Polarity } from './change';
import type { Level } from '@ax/shared';
import { nextRing, ringClass, type RingState } from './ring';
import { isReduced, readReduceToggle, writeReduceToggle } from './reduceMotion';
import { DUR_BASE_MS, DUR_FLASH_MS, DUR_RING_MS } from './tokens';
import { retarget, tweenAt, tweenDone, type Tween } from './tween';

// ───── 움직임 줄이기 (OS 미디어쿼리 OR 서랍 토글) ─────

const listeners = new Set<() => void>();
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
let toggle = readReduceToggle();

const osReduced = () => mq?.matches ?? false;
const reduced = () => isReduced(osReduced(), toggle);

/** 문서 루트 data-reduce-motion: CSS가 @media (prefers-reduced-motion)와 같은 규칙으로 움직임을 끈다 */
function syncRoot() {
  if (typeof document === 'undefined') return;
  if (reduced()) document.documentElement.setAttribute('data-reduce-motion', '');
  else document.documentElement.removeAttribute('data-reduce-motion');
}
function emit() {
  syncRoot();
  listeners.forEach((f) => f());
}
mq?.addEventListener('change', emit);
// 다른 탭에서 토글을 바꾸면 따라간다
if (typeof window !== 'undefined')
  window.addEventListener('storage', () => {
    toggle = readReduceToggle();
    emit();
  });
syncRoot();

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** 움직임을 줄여야 하는가 (OS 동작 줄이기 또는 서랍 토글) */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, reduced, () => false);
}

/** 서랍 토글: [토글 값, OS가 이미 줄이는 중인가, 바꾸기]. 이 브라우저(localStorage)에만 저장 */
export function useReduceMotionToggle(): [boolean, boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, () => toggle, () => false);
  const os = useSyncExternalStore(subscribe, osReduced, () => false);
  return [on, os, setReduceMotionToggle];
}

export function setReduceMotionToggle(on: boolean) {
  toggle = on;
  writeReduceToggle(on);
  emit();
}

// ───── 바뀐 칸 하이라이트 ─────

/**
 * 값이 바뀐 순간 'flash-worse' 또는 'flash-better' 클래스를 붙였다 --dur-flash 뒤 뗀다.
 * 처음 값은 빛나지 않는다. 빛나는 중 새 변화가 오면 쌓지 않고 다시 시작한다
 * (flash-a · flash-b를 번갈아 붙여 CSS 애니메이션을 처음부터 다시 돌림).
 * 한 번의 스냅샷에서 바뀐 칸들은 같은 렌더에서 함께 붙으므로 같은 시간에 빛난다.
 */
export function useChangeFlash(value: number | null, polarity: Polarity): string {
  const prev = useRef<number | null>(null);
  const [st, setSt] = useState<FlashState>({ cls: null, gen: 0 });

  useEffect(() => {
    const c = changeOf(prev.current, value, polarity);
    prev.current = value;
    setSt((s) => nextFlash(s, c));
  }, [value, polarity]);

  useEffect(() => {
    if (!st.cls) return;
    const t = setTimeout(() => setSt({ cls: null, gen: st.gen }), DUR_FLASH_MS);
    return () => clearTimeout(t);
  }, [st.cls, st.gen]);

  return st.cls ? `${st.cls} ${st.gen % 2 ? 'flash-a' : 'flash-b'}` : '';
}

// ───── 지도 마커 고리 ─────

/**
 * 등급이 나빠진 순간 'ring-worse ring-a|ring-b'를 붙였다 --dur-ring 뒤 뗀다 (한 번만).
 * 좋아짐 · 같음 · 처음 등급 · 움직임 줄이기 중에는 붙이지 않는다 (색 전환만).
 */
export function useLevelRing(level: Level): string {
  const reduce = useReducedMotion();
  const prev = useRef<Level | null>(null);
  const [st, setSt] = useState<RingState>({ on: false, gen: 0 });

  useEffect(() => {
    const c = levelChange(prev.current, level);
    prev.current = level;
    setSt((s) => nextRing(s, c, reduce));
    // reduce가 바뀐 것만으로는 다시 판단하지 않는다 (등급 변화가 없으면 고리 없음)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level]);

  useEffect(() => {
    if (!st.on) return;
    const t = setTimeout(() => setSt({ on: false, gen: st.gen }), DUR_RING_MS);
    return () => clearTimeout(t);
  }, [st.on, st.gen]);

  return ringClass(st);
}

// ───── 숫자 굴리기 ─────

/**
 * 표시할 중간 값 (requestAnimationFrame). 새 값이 오면 지금 보이는 값에서 이어 간다.
 * 처음 값 · 값 없음(null) · 움직임 줄이기는 바로 새 값.
 */
/** 목업 빌드에서만 첫 화면 숫자를 0에서 올린다 (발표용 등장 효과) */
const INTRO_COUNT_UP = import.meta.env.MODE === 'mockup';
const INTRO_WINDOW_MS = 4000;
const INTRO_DUR_MS = 1200;

export function useTweenNumber(value: number | null, { durationMs = DUR_BASE_MS }: { durationMs?: number } = {}): number | null {
  const reduce = useReducedMotion();
  // 목업(발표용) 첫 화면에서만: 페이지를 연 직후 처음 그려지는 숫자는 0에서 올라온다 (실제 운영 빌드에는 없음)
  const intro = useRef(INTRO_COUNT_UP && !reduce && value != null && Number.isFinite(value) && performance.now() < INTRO_WINDOW_MS);
  const [shown, setShown] = useState<number | null>(intro.current ? 0 : value);
  const tw = useRef<Tween | null>(intro.current ? { from: 0, to: value as number, start: performance.now(), dur: INTRO_DUR_MS } : null);

  useEffect(() => {
    if (intro.current && tw.current && tw.current.to === value) {
      intro.current = false;
      const cur = tw.current;
      let raf = 0;
      const step = (t: number) => {
        setShown(tweenAt(cur, t));
        if (!tweenDone(cur, t)) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
      return () => cancelAnimationFrame(raf);
    }
    intro.current = false;
    if (value == null || !Number.isFinite(value)) {
      tw.current = null;
      setShown(value);
      return;
    }
    const now = performance.now();
    const cur = retarget(tw.current, value, now, reduce ? 0 : durationMs);
    tw.current = cur;
    if (tweenDone(cur, now)) {
      setShown(value);
      return;
    }
    let raf = 0;
    const step = (t: number) => {
      setShown(tweenAt(cur, t));
      if (!tweenDone(cur, t)) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce, durationMs]);

  return shown;
}
