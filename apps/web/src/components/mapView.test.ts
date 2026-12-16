import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DUR_VIEW_MS, MAP_VIEW_KEY, maxCount, PILLAR_MAX, PILLAR_MIN, pillarHeight, pillarState, readMapView, screenToFloor, SPIN_DEG, TILT_DEG, writeMapView } from './mapView';

/** 메모리 저장소 (localStorage 대역) */
function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const broken = {
  getItem: () => {
    throw new Error('막힘');
  },
  setItem: () => {
    throw new Error('막힘');
  },
  removeItem: () => {
    throw new Error('막힘');
  },
};

describe('pillarHeight — 3D 기둥 높이 (체류 빌 비례, 최소 · 상한)', () => {
  it('상한 90px · 최소 6px', () => {
    expect([PILLAR_MIN, PILLAR_MAX]).toEqual([6, 90]);
  });
  it('가장 많은 구간이 상한 높이, 나머지는 비례: 100건 중 50건 → 90 × 50/100 = 45px', () => {
    expect(pillarHeight(100, 100)).toBe(90);
    expect(pillarHeight(50, 100)).toBe(45);
    // 90 × 37/120 = 27.75 → 반올림 28
    expect(pillarHeight(37, 120)).toBe(28);
  });
  it('아주 적어도 1건 이상이면 최소 6px로 보인다: 90 × 1/100 = 0.9 → 6', () => {
    expect(pillarHeight(1, 100)).toBe(6);
    // 90 × 6/100 = 5.4 → 5 < 6 → 6 · 90 × 7/100 = 6.3 → 6
    expect(pillarHeight(6, 100)).toBe(6);
    expect(pillarHeight(7, 100)).toBe(6);
    // 90 × 8/100 = 7.2 → 7
    expect(pillarHeight(8, 100)).toBe(7);
  });
  it('0건 · 값 없음은 기둥 없음(0px — 바닥 원만)', () => {
    expect(pillarHeight(0, 100)).toBe(0);
    expect(pillarHeight(-3, 100)).toBe(0);
    expect(pillarHeight(Number.NaN, 100)).toBe(0);
  });
  it('최대값보다 크거나 최대값이 0 · 잘못된 값이면 상한을 넘지 않는다', () => {
    expect(pillarHeight(150, 100)).toBe(90);
    expect(pillarHeight(10, 0)).toBe(90);
    expect(pillarHeight(10, Number.NaN)).toBe(90);
  });
  it('굴리는 중간 값(소수)도 같은 규칙: 90 × 12.5/50 = 22.5 → 23', () => {
    expect(pillarHeight(12.5, 50)).toBe(23);
  });
});

describe('maxCount — 기둥 기준이 되는 가장 많은 체류 빌', () => {
  it('구간 중 가장 큰 값, 비었거나 전부 0이면 0', () => {
    expect(maxCount([{ count: 12 }, { count: 87 }, { count: 40 }])).toBe(87);
    expect(maxCount([])).toBe(0);
    expect(maxCount([{ count: 0 }])).toBe(0);
  });
});

describe('지도 보기 저장 (localStorage ax.mapView)', () => {
  it('키는 ax.mapView', () => expect(MAP_VIEW_KEY).toBe('ax.mapView'));
  it("'3d'만 3D, 처음 · 다른 값 · 저장소 없음 · 막힘은 2D", () => {
    expect(readMapView(mem({ 'ax.mapView': '3d' }))).toBe('3d');
    expect(readMapView(mem({ 'ax.mapView': '2d' }))).toBe('2d');
    expect(readMapView(mem())).toBe('2d');
    expect(readMapView(mem({ 'ax.mapView': '3D' }))).toBe('2d');
    expect(readMapView(null)).toBe('2d');
    expect(readMapView(broken)).toBe('2d');
  });
  it('쓰기: 값 그대로 저장, 막혀 있어도 오류를 던지지 않는다', () => {
    const s = mem();
    writeMapView('3d', s);
    expect(s.m.get('ax.mapView')).toBe('3d');
    writeMapView('2d', s);
    expect(s.m.get('ax.mapView')).toBe('2d');
    expect(() => writeMapView('3d', broken)).not.toThrow();
    expect(() => writeMapView('3d', null)).not.toThrow();
  });
});

describe('screenToFloor — 3D에서 끌기: 화면 이동량을 바닥(도면) 이동량으로', () => {
  const r = (p: { dx: number; dy: number }) => ({ dx: Math.round(p.dx * 1000) / 1000, dy: Math.round(p.dy * 1000) / 1000 });
  it('2D(눕힘 0 · 돌림 0)는 그대로', () => {
    expect(r(screenToFloor(12, -5, 0, 0))).toEqual({ dx: 12, dy: -5 });
  });
  it('60° 눕히면 세로가 cos60 = 0.5로 줄어 보이므로 바닥에서는 2배: (10, 10) → (10, 20)', () => {
    expect(r(screenToFloor(10, 10, 60, 0))).toEqual({ dx: 10, dy: 20 });
  });
  it('90° 돌림이면 화면 아래(0, 1)는 바닥의 오른쪽(1, 0)', () => {
    expect(r(screenToFloor(0, 1, 0, 90))).toEqual({ dx: 1, dy: 0 });
  });
  it('52° 눕힘 · −20° 돌림: (0, 10) → w = 10/cos52 = 16.243, x = 16.243 × sin(−20°) = −5.555, y = 16.243 × cos(−20°) = 15.263', () => {
    expect(r(screenToFloor(0, 10, 52, -20))).toEqual({ dx: -5.555, dy: 15.263 });
  });
});

describe('3D 기울임 값 — styles.css 8-5 블록과 같은 값', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('/* === 8-5 지도 3D === */'));
  it('눕힘 52° · 돌림 −20° · 전환 0.6초', () => {
    expect([TILT_DEG, SPIN_DEG, DUR_VIEW_MS]).toEqual([52, -20, 600]);
    expect(block).toMatch(/--map-tilt:\s*52deg;/);
    expect(block).toMatch(/--map-spin:\s*-20deg;/);
    expect(block).toMatch(/--dur-view:\s*0\.6s;/);
  });
});

describe('3D 기둥 강조 — 마커와 같은 호버 · 선택 연동 (step 8-7)', () => {
  it('아무것도 없으면 흐림 · 강조 없음', () => {
    expect(pillarState('gT1E', null, null)).toEqual({ dim: false, on: false });
  });
  it('히트맵 행처럼 여러 구간을 올리면: 그 구간들 on, 나머지 dim', () => {
    const hover = { clusters: ['gT1E', 'gT2'] as const };
    expect(pillarState('gT2', null, hover)).toEqual({ dim: false, on: true });
    expect(pillarState('shop', null, hover)).toEqual({ dim: true, on: false });
  });
  it('마커 하나를 올리면 그 기둥만 진하게', () => {
    expect(pillarState('gT1W', null, { cluster: 'gT1W' })).toEqual({ dim: false, on: true });
    expect(pillarState('gT1E', null, { cluster: 'gT1W' })).toEqual({ dim: true, on: false });
  });
  it('선택된 구간이 있으면 나머지는 호버와 상관없이 흐림, 선택된 것은 흐리지 않음', () => {
    expect(pillarState('gT1E', 'gT1W', null)).toEqual({ dim: true, on: false });
    expect(pillarState('gT1W', 'gT1W', null)).toEqual({ dim: false, on: false });
  });
  it('구간 차원이 없는 호버(인도장 예측 시각 등)는 관계 없음 — 흐리지 않음', () => {
    expect(pillarState('gT1E', null, { hour: 14 })).toEqual({ dim: false, on: false });
  });
});
