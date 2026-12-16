import { useEffect, useRef, useState } from 'react';

/** 요소의 안쪽 너비(px). ResizeObserver로 따라간다 — SVG 좌표를 화면 너비에 맞추는 데 쓴다 */
export function useWidth<T extends HTMLElement>(initial = 960): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setW(Math.max(200, Math.floor(el.clientWidth)));
    set();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
