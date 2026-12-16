import { useCallback, useMemo, useSyncExternalStore } from 'react';

/** 화면 전환: URL 해시(`#/gate?g=T1E`)만 쓴다. 라우터 라이브러리 없음 */
export type ViewId = 'monitor' | 'gate' | 'nextday' | 'summary' | 'onepack' | 'data';

export const VIEWS: { id: ViewId; label: string }[] = [
  { id: 'monitor', label: '관제' },
  { id: 'gate', label: '인도장 예측' },
  { id: 'nextday', label: '다음 날 계획' },
  { id: 'summary', label: '일일 요약' },
  { id: 'onepack', label: '원패킹 분석' },
];

/** 탭에는 없고 다른 화면에서 들어가는 화면 (받는 자료: 설정에서 들어간다) */
export const EXTRA_VIEWS: { id: ViewId; label: string }[] = [{ id: 'data', label: '받는 자료 · API' }];

const isView = (s: string): s is ViewId => VIEWS.some((v) => v.id === s) || EXTRA_VIEWS.some((v) => v.id === s);

/** '#/gate?g=T1E' → { view: 'gate', params: { g: 'T1E' } }. 모르는 값이면 monitor (매개변수는 버린다) */
export function parseHash(hash: string): { view: ViewId; params: Record<string, string> } {
  const body = hash.replace(/^#/, '');
  const q = body.indexOf('?');
  const name = (q < 0 ? body : body.slice(0, q)).replace(/^\/+|\/+$/g, '');
  if (!isView(name)) return { view: 'monitor', params: {} };
  const params: Record<string, string> = {};
  if (q >= 0) for (const [k, v] of new URLSearchParams(body.slice(q + 1))) params[k] = v;
  return { view: name, params };
}

export function toHash(view: ViewId, params?: Record<string, string>): string {
  const qs = params ? new URLSearchParams(params).toString() : '';
  return `#/${view}${qs ? `?${qs}` : ''}`;
}

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};
const currentHash = () => window.location.hash;

/** 현재 해시의 화면. 브라우저 뒤로 · 앞으로 가기와 주소 직접 입력도 따라간다 */
export function useRoute(): { view: ViewId; params: Record<string, string>; go: (view: ViewId, params?: Record<string, string>) => void } {
  const hash = useSyncExternalStore(subscribe, currentHash);
  const { view, params } = useMemo(() => parseHash(hash), [hash]);
  const go = useCallback((v: ViewId, p?: Record<string, string>) => {
    window.location.hash = toHash(v, p);
  }, []);
  return { view, params, go };
}
