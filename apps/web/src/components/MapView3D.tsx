/**
 * 관제 지도 2D/3D 보기 — 화면 조각. 판단(기둥 높이 · 저장 · 끌기 환산)은 mapView.ts (순수).
 * 3D는 CSS만: .map.v3d에서 .tilt가 바닥을 눕히고(rotateX · rotateZ), 기둥은 바닥에서 일어서고(역회전),
 * 기둥 위 숫자는 화면을 향한다. 전환 · 자람은 styles.css '8-5 지도 3D' 블록 (움직임 줄이기면 즉시).
 */
import { useSyncExternalStore } from 'react';
import type { ClusterId, Level } from '@ax/shared';
import { hoverHandlers, useHover } from '../motion/HoverContext';
import { MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { cx } from '../format';
import { LV } from '../theme';
import { MAP_VIEW_KEY, maxCount, pillarHeight, pillarState, readMapView, writeMapView, type MapView } from './mapView';
import { Segmented } from './Segmented';

// ───── 선택 (이 브라우저 localStorage, 다른 탭에서 바꿔도 따라감) ─────

const listeners = new Set<() => void>();
let current: MapView = readMapView();
const emit = () => listeners.forEach((f) => f());
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key !== MAP_VIEW_KEY && e.key !== null) return;
    current = readMapView();
    emit();
  });
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

export function setMapView(v: MapView) {
  current = v;
  writeMapView(v);
  emit();
}

/** 지금 지도 보기 ('2d' | '3d') */
export function useMapView(): MapView {
  return useSyncExternalStore(subscribe, () => current, () => '2d');
}

// ───── 2D | 3D 분할 단추 ─────

const OPTIONS: { value: MapView; label: string; title: string }[] = [
  { value: '2d', label: '2D', title: '위에서 본 도면' },
  { value: '3d', label: '3D', title: '비스듬히 눕힌 도면 · 기둥 높이 = 체류 빌' },
];

/** 앱 공용 세그먼트 단추(E29, step 8-7)로 그린다. 키보드: Tab으로 단추마다, Enter/Space로 고름 */
export function MapViewToggle() {
  const view = useMapView();
  return <Segmented options={OPTIONS} value={view} onChange={setMapView} label="지도 보기" className="mv-seg" />;
}

// ───── 3D 기둥 ─────

/** 마커 안 체류 빌: 쉼표 없이 정수 (마커 본체와 같은 표기) */
const pillarCount = (n: number) => String(Math.round(n));

type PillarCluster = { id: ClusterId; x: number; y: number; count: number; level: Level };

/**
 * 기둥 층: 마커와 같은 자리(도면 좌표)에 구간마다 서 있는 기둥(높이 = 체류 빌, 색 = 등급)과 꼭대기 숫자.
 * 마커 묶음(.marker-wrap)과 따로 두는 이유: 흐리게(opacity < 1) 한 요소 안의 3D는 브라우저가 납작하게 눌러 버린다.
 * 2D에서는 CSS가 숨긴다(바닥에 납작 · 투명 · 누름 없음). 기둥을 눌러도 구간이 선택된다
 * (키보드 · 화면 읽기는 마커의 .hit 단추가 맡으므로 여기는 aria-hidden).
 * markerScale: 마커와 같은 보정 배율(확대해도 화면에서 같은 크기).
 */
export function PillarLayer({ clusters, selectedId, markerScale, onSelect }: { clusters: PillarCluster[]; selectedId: ClusterId | null; markerScale: number; onSelect: (id: ClusterId) => void }) {
  const max = maxCount(clusters);
  // 호버 연동(E14): 마커 · 히트맵 행 · TOP5 행에 올리면 기둥도 같은 규칙으로 흐려진다 (step 8-7)
  const { hover, setHover } = useHover();
  return (
    <div className="pillars" aria-hidden>
      {clusters.map((c) => {
        const L = LV[c.level];
        const isSel = c.id === selectedId;
        const { dim, on } = pillarState(c.id, selectedId, hover);
        // 흐림은 .dim 클래스 → CSS가 기둥 요소(.pl-col · .pl-top)에만 투명도를 준다 (.hv-dim을 3D 묶음에 붙이면 납작해짐)
        const { onPointerEnter, onPointerLeave } = hoverHandlers(setHover, { cluster: c.id });
        const ev = { onClick: () => onSelect(c.id), onPointerEnter, onPointerLeave };
        return (
          <div key={c.id} className={cx('pillar-wrap', dim && 'dim', on && 'on', isSel && 'sel')} style={{ left: c.x, top: c.y }}>
            <div className="pillar" style={{ '--h': `${pillarHeight(c.count, max)}px`, '--pc': L.c, '--pt': L.tc, '--ms': markerScale } as React.CSSProperties}>
              <div className="pl-col" {...ev} />
              <div className="pl-top" {...ev}>
                <Num value={c.count} polarity={P.dwellCount} format={pillarCount} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
