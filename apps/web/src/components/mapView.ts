/**
 * 관제 지도 2D/3D 보기 (순수). 3D는 새 라이브러리 없이 CSS 3D 기울임(perspective · rotateX · rotateZ)으로 그린다.
 * 기둥 높이 = 체류 빌(가장 많은 구간이 상한). 선택은 서버 설정이 아니라 이 브라우저의 localStorage(`ax.mapView`)에만 둔다.
 * 각도 · 전환 시간은 styles.css '8-5 지도 3D' 블록의 CSS 변수와 같아야 한다 (mapView.test.ts가 맞춰 본다).
 */
import type { ClusterId } from '@ax/shared';
import { hoverMatch, type Hover } from '../motion/explore';
import { localStore } from '../motion/reduceMotion';

export type MapView = '2d' | '3d';
export const MAP_VIEW_KEY = 'ax.mapView';

/** 지도 바탕을 눕히는 각도(rotateX) · 돌리는 각도(rotateZ) · 2D ↔ 3D 전환 시간 */
export const TILT_DEG = 52;
export const SPIN_DEG = -20;
export const DUR_VIEW_MS = 600;

/** 기둥 높이 상한 · 최소 (px, 도면 좌표 — 마커와 같은 배율) */
export const PILLAR_MAX = 90;
export const PILLAR_MIN = 6;

/**
 * 기둥 높이(px). 체류 빌에 비례하고 가장 많은 구간(maxCount)이 상한 PILLAR_MAX.
 * 1건 이상이면 최소 PILLAR_MIN으로 보이게, 0건 · 값 없음은 0(바닥 원만). 최대값보다 크거나 최대값이 잘못되면 상한.
 */
export function pillarHeight(count: number, maxCount: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const ref = Number.isFinite(maxCount) && maxCount > count ? maxCount : count;
  return Math.max(PILLAR_MIN, Math.round((PILLAR_MAX * count) / ref));
}

/** 기둥 기준: 구간 중 가장 많은 체류 빌 (없으면 0) */
export const maxCount = (clusters: { count: number }[]): number => clusters.reduce((m, c) => (c.count > m ? c.count : m), 0);

/**
 * 3D에서 끌기: 화면 이동량(dx, dy)을 바닥(도면) 좌표 이동량으로 (원근은 무시한 근사).
 * 바닥 = rotateX(tilt) · rotateZ(spin)이므로 세로를 cos(tilt)로 나눠 펴고 −spin만큼 되돌린다. 2D는 (0, 0)을 넘겨 그대로.
 */
export function screenToFloor(dx: number, dy: number, tiltDeg: number, spinDeg: number): { dx: number; dy: number } {
  const t = (tiltDeg * Math.PI) / 180;
  const s = (spinDeg * Math.PI) / 180;
  const w = dy / Math.cos(t);
  return { dx: dx * Math.cos(s) + w * Math.sin(s), dy: -dx * Math.sin(s) + w * Math.cos(s) };
}

type ViewStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** 읽기: '3d'만 3D. 처음 · 다른 값 · 저장소 없음 · 막힘은 2D */
export function readMapView(storage: ViewStorage | null = localStore()): MapView {
  try {
    return storage?.getItem(MAP_VIEW_KEY) === '3d' ? '3d' : '2d';
  } catch {
    return '2d';
  }
}

/** 쓰기. 저장하지 못해도 화면은 이번 창에서만 따른다 */
export function writeMapView(v: MapView, storage: ViewStorage | null = localStore()): void {
  try {
    storage?.setItem(MAP_VIEW_KEY, v);
  } catch {
    /* noop */
  }
}

/**
 * 3D 기둥 강조 (E14, step 8-7): 지도 마커와 같은 규칙. 다른 구간을 골랐거나 호버가 이 구간과 다르면 흐림(dim),
 * 호버가 이 구간이면 on. 흐림은 기둥 요소(.pl-col · .pl-top)의 투명도로만 준다 — 3D 묶음 조상에 opacity를 주면 납작해진다.
 */
export function pillarState(id: ClusterId, selectedId: ClusterId | null, hover: Hover): { dim: boolean; on: boolean } {
  const m = hoverMatch(hover, { cluster: id });
  return { dim: (selectedId != null && id !== selectedId) || m === 'dim', on: m === 'on' };
}
