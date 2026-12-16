/**
 * 탭 전환 · 서랍 · 세그먼트 단추 판단 (순수 함수, step 8-7). 화면(Header · SettingsDrawer · Segmented)은 여기서 고른 값만 그린다.
 */
import { DUR_BASE_MS } from './tokens';

/** 0.5px 단위 반올림 (밑줄이 흐리게 번지지 않게) */
const half = (n: number) => Math.round(n * 2) / 2;

/**
 * 선택 탭 밑줄 위치: 탭 줄(nav) 안 좌표. tab · nav는 화면 좌표(getBoundingClientRect), scrollLeft = 탭 줄 가로 스크롤.
 * 선택 탭이 없거나 숨겨져(폭 0) 있으면 null.
 */
export function tabIndicator(tab: { left: number; width: number } | null, nav: { left: number }, scrollLeft: number): { x: number; w: number } | null {
  if (!tab || !(tab.width > 0)) return null;
  return { x: half(tab.left - nav.left + scrollLeft), w: half(tab.width) };
}

/**
 * 포커스 가두기: 포커스할 수 있는 것 count개 중 지금 current번째(서랍 밖이면 −1)에서 Tab(shift=false) · Shift+Tab을 눌렀을 때
 * 직접 옮길 칸. 끝에서 넘어가면 반대쪽 끝으로 돌리고, 가운데면 null(브라우저 기본 이동).
 */
export function nextFocusIndex(count: number, current: number, shift: boolean): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  if (current < 0) return shift ? last : 0;
  if (shift && current === 0) return last;
  if (!shift && current === last) return 0;
  return null;
}

/** 서랍을 닫을 때 미끄러져 나가는 시간 뒤에 화면에서 뗀다. 움직임 줄이기면 바로 */
export const drawerCloseMs = (reduced: boolean): number => (reduced ? 0 : DUR_BASE_MS);

/** 세그먼트 단추: 값이 몇 번째 칸인가 (없으면 −1 — 선택 칸을 숨김) */
export const segIndex = (options: readonly { value: string }[], value: string): number => options.findIndex((o) => o.value === value);
