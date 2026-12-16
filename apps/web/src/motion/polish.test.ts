import { describe, expect, it } from 'vitest';
import { drawerCloseMs, nextFocusIndex, segIndex, tabIndicator } from './polish';
import { DUR_BASE_MS } from './tokens';

describe('탭 밑줄 위치 (E29) — 탭 칸 기준, 가로 스크롤 반영', () => {
  it('탭 왼쪽 250 · 폭 72, 탭 줄 왼쪽 14, 스크롤 0 → x 236 · 폭 72', () => {
    expect(tabIndicator({ left: 250, width: 72 }, { left: 14 }, 0)).toEqual({ x: 236, w: 72 });
  });
  it('탭 줄을 30px 가로로 밀어 둔 상태: 화면 왼쪽 220 → 줄 안 위치 220 − 14 + 30 = 236 (밑줄이 탭을 따라 스크롤)', () => {
    expect(tabIndicator({ left: 220, width: 72 }, { left: 14 }, 30)).toEqual({ x: 236, w: 72 });
  });
  it('소수점 위치는 0.5px 단위로 반올림: 100.26 − 0 → 100.5, 폭 63.7 → 63.5', () => {
    expect(tabIndicator({ left: 100.26, width: 63.7 }, { left: 0 }, 0)).toEqual({ x: 100.5, w: 63.5 });
  });
  it('선택 탭이 없거나 폭 0(숨김)이면 null — 밑줄을 그리지 않는다', () => {
    expect(tabIndicator(null, { left: 0 }, 0)).toBeNull();
    expect(tabIndicator({ left: 10, width: 0 }, { left: 0 }, 0)).toBeNull();
  });
});

describe('서랍 포커스 가두기 — Tab · Shift+Tab이 서랍 안에서 돈다', () => {
  it('5개 중 마지막(4)에서 Tab → 처음(0), 처음(0)에서 Shift+Tab → 마지막(4)', () => {
    expect(nextFocusIndex(5, 4, false)).toBe(0);
    expect(nextFocusIndex(5, 0, true)).toBe(4);
  });
  it('가운데에서는 null — 브라우저 기본 이동에 맡긴다', () => {
    expect(nextFocusIndex(5, 2, false)).toBeNull();
    expect(nextFocusIndex(5, 2, true)).toBeNull();
    expect(nextFocusIndex(5, 0, false)).toBeNull();
    expect(nextFocusIndex(5, 4, true)).toBeNull();
  });
  it('포커스가 서랍 밖(−1)이면 Tab → 처음, Shift+Tab → 마지막', () => {
    expect(nextFocusIndex(5, -1, false)).toBe(0);
    expect(nextFocusIndex(5, -1, true)).toBe(4);
  });
  it('포커스할 곳이 없으면 null', () => {
    expect(nextFocusIndex(0, -1, false)).toBeNull();
  });
  it('하나뿐이면 Tab · Shift+Tab 모두 그 하나(0)에 머문다', () => {
    expect(nextFocusIndex(1, 0, false)).toBe(0);
    expect(nextFocusIndex(1, 0, true)).toBe(0);
  });
});

describe('서랍 닫힘 지연 — 미끄러져 나간 뒤 화면에서 뗀다', () => {
  it('보통: --dur-base(400ms) 뒤', () => {
    expect(drawerCloseMs(false)).toBe(DUR_BASE_MS);
    expect(DUR_BASE_MS).toBe(400);
  });
  it('움직임 줄이기: 바로(0ms)', () => {
    expect(drawerCloseMs(true)).toBe(0);
  });
});

describe('세그먼트 단추 선택 칸 (E29)', () => {
  const opts = [{ value: '2d' }, { value: '3d' }];
  it('값이 몇 번째 칸인가: 2d → 0, 3d → 1', () => {
    expect(segIndex(opts, '2d')).toBe(0);
    expect(segIndex(opts, '3d')).toBe(1);
  });
  it('목록에 없는 값(배속 직접 입력 등)이면 −1 — 선택 칸을 숨긴다', () => {
    expect(segIndex([{ value: '1' }, { value: '60' }, { value: '1440' }], '120')).toBe(-1);
  });
});
