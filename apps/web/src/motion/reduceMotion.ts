/**
 * 움직임 줄이기 = OS "동작 줄이기"(prefers-reduced-motion) OR 설정 서랍 토글.
 * 토글은 서버 설정이 아니라 이 브라우저의 localStorage(`ax.reduceMotion`)에만 둔다.
 */
export const REDUCE_MOTION_KEY = 'ax.reduceMotion';

type ToggleStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const localStore = (): ToggleStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export const isReduced = (os: boolean, toggle: boolean): boolean => os || toggle;

/** 토글 읽기: '1'만 켜짐. 저장소가 없거나 막혀 있으면 꺼짐 */
export function readReduceToggle(storage: ToggleStorage | null = localStore()): boolean {
  try {
    return storage?.getItem(REDUCE_MOTION_KEY) === '1';
  } catch {
    return false;
  }
}

/** 토글 쓰기: 켜면 '1', 끄면 지움. 저장하지 못해도 화면은 이번 창에서만 따른다 */
export function writeReduceToggle(on: boolean, storage: ToggleStorage | null = localStore()): void {
  try {
    if (on) storage?.setItem(REDUCE_MOTION_KEY, '1');
    else storage?.removeItem(REDUCE_MOTION_KEY);
  } catch {
    /* noop */
  }
}
