import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { kstHm, type ClusterId, type ClusterSnapshot, type Forecast, type GateCode, type Level, type Settings } from '@ax/shared';
import { useLevelRing, useReducedMotion } from '../motion/hooks';
import { levelCountPolarity, MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { cx } from '../format';
import { LV } from '../theme';
import { MapViewToggle, PillarLayer, useMapView } from './MapView3D';
import { screenToFloor, SPIN_DEG, TILT_DEG } from './mapView';
import { hoverMatch } from '../motion/explore';
import { hoverHandlers, useHover } from '../motion/HoverContext';
import { useTip } from './RichTooltip';
import { tooltipModel } from './tooltipModel';

const W = 960;
const H = 560;
const ZOOM = 2.4;
const MAX_ZOOM = 3.2;
/** 마커 안 체류 빌: 쉼표 없이 정수 (굴리는 중간 값도 정수로) */
const markerCount = (n: number) => String(Math.round(n));
/** 라벨 평균 체류: 반올림 분 */
const minText = (n: number) => `${Math.round(n)}분`;
type View = { z: number; tx: number; ty: number };
const HOME: View = { z: 1, tx: 0, ty: 0 };
const clampView = (v: View): View => ({ z: v.z, tx: Math.min(0, Math.max(W - W * v.z, v.tx)), ty: Math.min(0, Math.max(H - H * v.z, v.ty)) });
/** 이 배율보다 작게 축소되면(모바일) 마커를 읽을 수 있는 크기로 보정하고 라벨은 선택 시에만 */
const MIN_MARKER = 0.7;

/**
 * 도면 예고 칩 한 개. text는 '16:30 기준 대기 24분' (추정값). 대기는 구간 끝 값이라 칸 끝 시각을 쓴다 (결정 #13).
 * stale: 수집 지연 중 오래된 자료로 낸 예측 (결정 #12 — 칩을 흐리게)
 */
export type GateNotice = { gate: GateCode; level: Level; text: string; stale: boolean };

/** 예측이 오래됐을 때 칩 툴팁 */
export const STALE_NOTICE_TIP = '수집 지연 — 예측이 오래됨';

/**
 * 인도장 구간별 정체 예고: 예측 범위 안에서 대기가 가장 긴 구간(`peak`)이 주의 이상인 인도장만 고른다.
 * 값은 스냅샷의 peak를 그대로 옮기고 다시 계산하지 않는다. 현재 이미 정체인 구간은 뺀다 (현재 상태 표시가 우선).
 */
export function gateNotices(clusters: Pick<ClusterSnapshot, 'id' | 'level'>[], forecast: Forecast | null | undefined): Partial<Record<ClusterId, GateNotice>> {
  const out: Partial<Record<ClusterId, GateNotice>> = {};
  for (const g of forecast?.gates ?? []) {
    const p = g.peak;
    if (!p || p.level === 'ok') continue;
    const c = clusters.find((x) => x.id === g.clusterId);
    if (!c || c.level === 'jam') continue;
    const end = Date.parse(p.start) + forecast!.bucketMin * 60_000;
    out[g.clusterId] = { gate: g.gate, level: p.level, text: `${kstHm(end)} 기준 대기 ${Math.round(p.waitMin)}분`, stale: !!g.stale };
  }
  return out;
}

type Props = {
  clusters: ClusterSnapshot[];
  settings: Settings;
  /** 인도장 예측. 없으면 예고 표시 없이 그린다 */
  forecast?: Forecast | null;
  selectedId: ClusterId | null;
  onSelect: (id: ClusterId) => void;
  onClear: () => void;
  onHeight: (px: number) => void;
};

export function AirportMap({ clusters, settings, forecast, selectedId, onSelect, onClear, onHeight }: Props) {
  const ref = useRef<HTMLElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const s = el.clientWidth / W;
      setScale(s);
      onHeight(H * s);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight]);

  const sel = clusters.find((c) => c.id === selectedId) ?? null;
  /** 2D | 3D 보기 (8-5): 3D는 .map.v3d에서 CSS가 바닥을 눕히고 기둥을 세운다 */
  const is3d = useMapView() === '3d';
  const [view, setView] = useState<View>(HOME);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; v: View; moved: boolean } | null>(null);

  // 구간 선택 시 그 구간으로 확대, 해제 시 전체 도면
  useEffect(() => {
    setView(sel ? clampView({ z: ZOOM, tx: W * 0.5 - sel.x * ZOOM, ty: H * 0.52 - sel.y * ZOOM }) : HOME);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  /** 화면 중심을 유지한 채 배율 변경 */
  const zoomBy = (f: number) =>
    setView((v) => {
      const z = Math.min(MAX_ZOOM, Math.max(1, v.z * f));
      const cx = (W / 2 - v.tx) / v.z;
      const cy = (H / 2 - v.ty) / v.z;
      return clampView({ z, tx: W / 2 - cx * z, ty: H / 2 - cy * z });
    });
  const home = () => {
    setView(HOME);
    onClear();
  };
  const onDown = (e: React.PointerEvent) => {
    if (view.z <= 1) return;
    drag.current = { x: e.clientX, y: e.clientY, v: view, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const sx = (e.clientX - d.x) / scale;
    const sy = (e.clientY - d.y) / scale;
    if (!d.moved && Math.hypot(sx, sy) < 4) return;
    d.moved = true;
    setDragging(true);
    // 3D에서는 눕힌 바닥을 따라 끌리도록 화면 이동량을 도면 이동량으로 바꾼다
    const { dx, dy } = is3d ? screenToFloor(sx, sy, TILT_DEG, SPIN_DEG) : { dx: sx, dy: sy };
    setView(clampView({ z: d.v.z, tx: d.v.tx + dx, ty: d.v.ty + dy }));
  };
  const onUp = () => {
    drag.current = null;
    setDragging(false);
  };

  /** 범례 한 줄. 넓은 화면에서는 오른쪽 위 요약 아래, 좁은 화면에서는 도면 밑 범례에 들어간다 (왼쪽 위 범례가 두 줄이 되면 T2 제목을 가린다) */
  const fcLegend = forecast ? (
    <>
      <span className="sw-fc" />점선 칩 = {horizonLabel(forecast.horizonMin)} 예고 (추정)
    </>
  ) : null;

  const z = view.z;
  const tf = `translate(${view.tx}px, ${view.ty}px) scale(${z})`;
  const k = scale < MIN_MARKER ? MIN_MARKER / scale : 1;
  const showLabels = scale >= MIN_MARKER;
  const lv = Object.fromEntries(clusters.map((c) => [c.id, c.level])) as Record<ClusterId, Level>;
  const jam = clusters.filter((c) => c.level === 'jam').length;
  const warn = clusters.filter((c) => c.level === 'warn').length;
  const t = settings.thresholds;
  const notices = gateNotices(clusters, forecast);
  const noticeCount = Object.keys(notices).length;
  const horizon = forecast ? horizonLabel(forecast.horizonMin) : '';
  // 호버 연동 (step 8-3): 마커 · 히트맵 행 · 옆 패널 행 중 하나에 올리면 같은 구간만 진하게, 나머지는 0.4
  const { hover, setHover } = useHover();

  return (
    <section className={cx('map', is3d && 'v3d')} ref={ref} aria-label="인천공항 도면">
      <div style={{ height: H * scale }} />
      <div
        className="stage"
        style={{ transform: `scale(${scale})`, cursor: z > 1 ? (dragging ? 'grabbing' : 'grab') : 'default' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={onUp}
      >
        <div className="tilt">
        <div className="zoom" style={{ transform: tf, transition: dragging ? 'none' : undefined }}>
          <Schematic lv={lv} />
          {clusters.map((c) => {
            const L = LV[c.level];
            const isSel = c.id === selectedId;
            const showVoc = c.voc.count1h >= settings.vocBadgeMin;
            const notice = notices[c.id];
            const spike = c.voc.baseline != null && c.voc.baseline > 0 && c.voc.count1h / c.voc.baseline > settings.vocSpikeRatio;
            const hv = hoverMatch(hover, { cluster: c.id });
            // E14: 선택 · 호버 때 나머지는 투명도 0.4로 통일 (--dim-opacity)
            const dim = (sel && !isSel) || hv === 'dim';
            return (
              <div key={c.id} className={cx('marker-wrap', dim && 'hv-dim', hv === 'on' && 'hv-on')} style={{ left: c.x, top: c.y, zIndex: isSel || hv === 'on' ? 3 : 1 }}>
                <div className="marker" style={{ transform: `scale(${k / z})` }}>
                  <Ring level={c.level} />
                  <div
                    className="body"
                    style={{
                      borderColor: L.c,
                      borderRadius: c.diamond ? 6 : '50%',
                      boxShadow: isSel ? '0 0 0 4px oklch(0.6 0.13 245 / 0.35)' : '0 1px 4px oklch(0.3 0.02 250 / 0.15)',
                    }}
                  >
                    <span style={{ color: L.tc }}><Num value={c.count} polarity={P.dwellCount} format={markerCount} /></span>
                  </div>
                  {showVoc && (
                    <div className="vocb" style={{ background: spike ? LV.jam.c : 'oklch(0.45 0.015 250)' }}>
                      VOC {c.voc.count1h}
                    </div>
                  )}
                  {(showLabels || isSel) && (
                    <div className="lbl" style={{ top: c.labelOffset }}>
                      <div>
                        <span style={{ fontSize: 11, fontWeight: 600 }}>{c.name}</span>
                        <span className="mono" style={{ fontWeight: 600, fontSize: 10.5, color: L.tc }}>
                          <Num value={c.avgDwellMin} polarity={P.avgDwellMin} format={minText} />
                        </span>
                      </div>
                    </div>
                  )}
                  {notice && (showLabels || isSel) && (
                    // 마커 오른쪽 아래. 라벨이 아래에 있는 구간은 라벨 밑으로 내려 옆 구간 마커 · 라벨과 겹치지 않게 한다
                    <div className={notice.stale ? 'fcb stale' : 'fcb'} title={notice.stale ? STALE_NOTICE_TIP : undefined}
                      style={{ color: LV[notice.level].tc, ...(c.labelOffset > 0 ? { left: -30, top: c.labelOffset + 21 } : null) }}>{notice.text}</div>
                  )}
                  <MarkerHit c={c} notice={notice} horizon={horizon} selected={isSel} onSelect={onSelect} hoverOn={hoverHandlers(setHover, { cluster: c.id })}
                    label={`${c.name} ${L.t} · 체류 ${c.count}건 · 평균 ${Math.round(c.avgDwellMin)}분${notice ? ` · ${horizon} 예고(추정) ${notice.text}${notice.stale ? ` · ${STALE_NOTICE_TIP}` : ''}` : ''}`} />
                </div>
              </div>
            );
          })}
          <PillarLayer clusters={clusters} selectedId={selectedId} markerScale={k / z} onSelect={onSelect} />
        </div>
        </div>
      </div>

      <div className="map-ov">
        <MapViewToggle />
        {sel ? (
          <button className="back-btn" onClick={onClear}>
            ← 전체 도면으로 <kbd>ESC</kbd>
          </button>
        ) : (
          <div className="seg-card">
            <span className="cap" style={{ fontSize: 11, color: 'var(--text2)' }}>
              실시간 구간 상태 · {clusters.length}개 구간
            </span>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
              {(
                [
                  [jam, 'jam'],
                  [warn, 'warn'],
                  [clusters.length - jam - warn, 'ok'],
                ] as [number, Level][]
              ).map(([n, l]) => (
                <div key={l} style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
                  <span className="n" style={{ color: LV[l].tc }}><Num value={n} polarity={levelCountPolarity(l)} /></span>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: LV[l].tc }}>{LV[l].t}</span>
                </div>
              ))}
              {noticeCount > 0 && (
                <span className="fc-n" title={`${horizon} 정체 예고가 있는 인도장 수 (추정)`}>
                  예고 <b>{noticeCount}</b>
                </span>
              )}
            </div>
          </div>
        )}
        {forecast && <div className="legend-fc">{fcLegend}</div>}
      </div>

      <div className="map-ctl" role="group" aria-label="도면 확대·축소">
        <button onClick={() => zoomBy(1.5)} disabled={z >= MAX_ZOOM} aria-label="확대">+</button>
        <button onClick={() => zoomBy(1 / 1.5)} disabled={z <= 1} aria-label="축소">−</button>
        <button onClick={home} disabled={z <= 1 && !sel} aria-label="전체 도면" title="전체 도면">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9" /></svg>
        </button>
      </div>

      <div className="legend">
        <span><span className="sw" style={{ borderColor: LV.ok.c }} />원활 <b className="lg-n" style={{ color: LV.ok.tc }}><Num value={clusters.length - jam - warn} polarity={levelCountPolarity('ok')} /></b>≤{Math.round(t.warn * 100)}%</span>
        <span><span className="sw" style={{ borderColor: LV.warn.c }} />주의 <b className="lg-n" style={{ color: LV.warn.tc }}><Num value={warn} polarity={levelCountPolarity('warn')} /></b>≤{Math.round(t.jam * 100)}%</span>
        <span><span className="sw" style={{ borderColor: LV.jam.c }} />정체 <b className="lg-n" style={{ color: LV.jam.tc }}><Num value={jam} polarity={levelCountPolarity('jam')} /></b>&gt;{Math.round(t.jam * 100)}%</span>
        {forecast && <span className="lg-fc">{fcLegend}</span>}
        <span className="hint">● 거점 ◆ 보세운송 · 숫자 = 체류 빌 · 클릭 시 확대</span>
      </div>
    </section>
  );
}

/**
 * 마커 둘레 고리: 등급이 나빠진 순간에만 새 등급 색으로 한 번 퍼지고 사라진다 (좋아짐은 색 전환만, 정체가 이어져도 맥박 없음).
 * 판단은 motion/ring.ts (순수)
 */
function Ring({ level }: { level: Level }) {
  const ring = useLevelRing(level);
  return <div className={cx('ring', ring)} style={{ borderColor: LV[level].c }} />;
}

/**
 * 마커 누름 영역: 누르면 구간 선택(옆 패널이 오른쪽에서 들어옴), 올리면 같은 구간 연동 강조 + 공용 툴팁(평균 체류 · SLA 대비 · 등급 · 예고).
 * 기존 title 툴팁을 대신한다. 예고는 추정이라 문구에 (추정)을 그대로 둔다
 */
function MarkerHit({ c, notice, horizon, selected, onSelect, hoverOn, label }: {
  c: ClusterSnapshot; notice: GateNotice | undefined; horizon: string; selected: boolean; onSelect: (id: ClusterId) => void;
  hoverOn: ReturnType<typeof hoverHandlers>; label: string;
}) {
  const notes = [`체류 빌 ${c.count.toLocaleString('ko-KR')}건 · ${selected ? '선택됨' : '누르면 구간 상세'}`];
  if (notice) notes.push(`${horizon} 예고 (추정): ${notice.text}${notice.stale ? ` · ${STALE_NOTICE_TIP}` : ''}`);
  const tip = useTip(tooltipModel({ title: `${c.name} 평균 체류`, value: c.avgDwellMin, unit: '분', base: { label: 'SLA', value: c.sla }, ratio: c.ratio, level: c.level, notes }));
  return (
    <button className="hit" onClick={() => onSelect(c.id)} aria-label={label} aria-expanded={selected}
      {...hoverOn}
      onPointerEnter={(e) => { hoverOn.onPointerEnter(e); tip.onPointerEnter?.(e); }}
      onPointerLeave={(e) => { hoverOn.onPointerLeave(e); tip.onPointerLeave?.(); }}
      onFocus={(e) => { hoverOn.onFocus(); tip.onFocus?.(e); }}
      onBlur={() => { hoverOn.onBlur(); tip.onBlur?.(); }}
      aria-describedby={tip['aria-describedby']} />
  );
}

/** 180 → '3시간 내', 90 → '90분 내' */
const horizonLabel = (min: number) => (min % 60 === 0 ? `${min / 60}시간 내` : `${min}분 내`);

export function useEscape(fn: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && fn();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [fn]);
}

const rad = (d: number) => (d * Math.PI) / 180;
const pt = (cx: number, cy: number, r: number, deg: number) => `${(cx + r * Math.cos(rad(deg))).toFixed(1)} ${(cy + r * Math.sin(rad(deg))).toFixed(1)}`;
/** 부채꼴 띠(터미널 본관) 경로. 각도는 화면 기준 시계 방향 */
const band = (cx: number, cy: number, ro: number, ri: number, a0: number, a1: number) =>
  `M${pt(cx, cy, ro, a0)} A${ro} ${ro} 0 0 1 ${pt(cx, cy, ro, a1)} L${pt(cx, cy, ri, a1)} A${ri} ${ri} 0 0 0 ${pt(cx, cy, ri, a0)} Z`;

/** 도면 위 물리 경로. 도로 바탕과 흐름선이 같은 경로를 씀 */
const ROUTE = {
  shop: 'M330 353 L258 396',
  whToGateW: 'M258 396 A176 176 0 0 0 172 459',
  whToS2g: 'M258 396 A170 170 0 0 1 402 396',
  s2gToGateE: 'M402 396 A176 176 0 0 1 488 459',
  s2gToCon: 'M402 396 C402 320 420 320 420 264',
  whToCenter: 'M258 396 C250 470 280 522 380 526 S640 525 700 465',
  centerToT1: 'M700 450 C630 490 540 490 488 459',
  centerToT2: 'M780 395 C780 250 700 130 418 108',
};

/** 인천공항 지도형 스키매틱 (북쪽이 위, 배치만 실제와 같고 축척은 아님 — 공식 도면 SVG로 교체 예정) */
/** 흐르는 점: [경로, 상태색 구간, 점 개수] */
const FLOW_DOTS: [keyof typeof ROUTE, ClusterId, number][] = [
  ['shop', 'shop', 2], ['whToS2g', 's2g', 2], ['whToGateW', 's2g', 2], ['s2gToGateE', 's2g', 2],
  ['centerToT1', 't2g1', 3], ['centerToT2', 't2g2', 3], ['whToCenter', 'tcenter', 2],
];

function Schematic({ lv }: { lv: Record<ClusterId, Level> }) {
  const rc = (id: ClusterId) => LV[lv[id] ?? 'ok'].c;
  const dash = { animation: 'dash 1.2s linear infinite' };
  const reduce = useReducedMotion();
  const M = {
    land: 'oklch(0.955 0.012 135)', grass: 'oklch(0.925 0.035 140)', apron: 'oklch(0.925 0.006 250)',
    runway: 'oklch(0.66 0.012 250)', bld: 'oklch(0.995 0.002 250)', bldLine: 'oklch(0.8 0.012 250)',
    duty: 'oklch(0.94 0.035 300)', land2: 'oklch(0.975 0.004 250)', logi: 'oklch(0.965 0.03 75)', logiLine: 'oklch(0.82 0.05 75)',
    road: 'oklch(1 0 0)', roadCase: 'oklch(0.84 0.008 250)', t1: 'oklch(0.36 0.015 250)', t2: 'oklch(0.56 0.012 250)',
  };
  const runway = (x: number, label: string) => (
    <g>
      <rect x={x} y="28" width="15" height="504" rx="2" fill={M.runway} />
      <path d={`M${x + 7.5} 48 V512`} stroke="#fff" strokeWidth="1.2" strokeDasharray="10 10" opacity=".85" />
      <text transform={`translate(${x + 11} 280) rotate(-90)`} textAnchor="middle" fontSize="8" fontWeight="700" fill="#fff" letterSpacing="1">{label}</text>
    </g>
  );
  const stands = (x0: number, x1: number, y: number, dir: 1 | -1) =>
    Array.from({ length: Math.floor((x1 - x0) / 24) + 1 }, (_, i) => (
      <path key={`${y}-${dir}-${i}`} d={`M${x0 + i * 24} ${y} v${dir * 9}`} stroke={M.bldLine} strokeWidth="3" strokeLinecap="round" />
    ));
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: 'absolute', inset: 0, fontFamily: 'var(--sans)' }} aria-hidden>
      <defs>
        <filter id="bsh" x="-10%" y="-10%" width="120%" height="130%">
          <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="oklch(0.4 0.02 250)" floodOpacity=".18" />
        </filter>
      </defs>
      <rect width={W} height={H} fill={M.land} />
      {/* 활주로 사이 녹지, 계류장 */}
      <rect x="22" y="18" width="92" height="524" rx="10" fill={M.grass} />
      <rect x="872" y="18" width="76" height="524" rx="10" fill={M.grass} />
      <rect x="128" y="34" width="404" height="446" rx="26" fill={M.apron} />
      {runway(34, '15R · 33L')}
      {runway(84, '15L · 33R')}
      {runway(884, '16R · 34L')}
      {runway(920, '16L · 34R')}
      {/* 랜드사이드: T1 교통센터, 진입도로 */}
      <path d={band(330, 550, 150, 60, 205, 335)} fill={M.land2} />
      {/* 도로 바탕 */}
      {[ROUTE.whToCenter, ROUTE.centerToT1, ROUTE.centerToT2].map((d) => (
        <g key={d} fill="none" strokeLinecap="round">
          <path d={d} stroke={M.roadCase} strokeWidth="10" />
          <path d={d} stroke={M.road} strokeWidth="7.5" />
        </g>
      ))}
      {/* 셔틀트레인 */}
      <path d="M330 335 V264 M330 236 V170" stroke="oklch(0.7 0.012 250)" strokeWidth="1.4" strokeDasharray="4 4" fill="none" />
      <text x="322" y="304" textAnchor="end" fontSize="9" fill={M.t2}>셔틀트레인</text>
      {/* 제2여객터미널 */}
      <g filter="url(#bsh)">
        <path d={`M${pt(330, 20, 150, 62)} L${pt(330, 20, 186, 60)} M${pt(330, 20, 150, 118)} L${pt(330, 20, 186, 120)}`} stroke={M.bld} strokeWidth="15" strokeLinecap="round" />
        <path d={band(330, 20, 150, 100, 25, 155)} fill={M.bld} stroke={M.bldLine} strokeWidth="1.2" />
      </g>
      <path d={band(330, 20, 150, 128, 27, 153)} fill={M.duty} />
      <text x="330" y="64" textAnchor="middle" fontSize="13" fontWeight="700" fill={M.t1}>제2여객터미널</text>
      <text x="330" y="80" textAnchor="middle" fontSize="9.5" fill={M.t2}>T2 · 면세구역</text>
      {/* 탑승동 */}
      {stands(170, 490, 236, -1)}
      {stands(170, 490, 264, 1)}
      <rect x="150" y="236" width="360" height="28" rx="14" fill={M.bld} stroke={M.bldLine} strokeWidth="1.2" filter="url(#bsh)" />
      <rect x="153" y="239" width="354" height="10" rx="5" fill={M.duty} />
      <text x="170" y="259" fontSize="11" fontWeight="700" fill={M.t1}>탑승동</text>
      {/* 제1여객터미널 */}
      <g filter="url(#bsh)">
        <path d={`M${pt(330, 550, 215, 238)} L${pt(330, 550, 256, 236)} M${pt(330, 550, 215, 302)} L${pt(330, 550, 256, 304)}`} stroke={M.bld} strokeWidth="16" strokeLinecap="round" />
        <path d={band(330, 550, 215, 150, 205, 335)} fill={M.bld} stroke={M.bldLine} strokeWidth="1.2" />
      </g>
      <path d={band(330, 550, 212, 186, 207, 333)} fill={M.duty} />
      <path d={`M${pt(330, 550, 186, 207)} A186 186 0 0 1 ${pt(330, 550, 186, 333)}`} fill="none" stroke="oklch(0.86 0.02 300)" strokeDasharray="2 3" />
      <text x="330" y="478" textAnchor="middle" fontSize="13" fontWeight="700" fill={M.t1}>제1여객터미널</text>
      <text x="330" y="494" textAnchor="middle" fontSize="9.5" fill={M.t2}>T1 · 출국장 · 면세구역</text>
      {/* 통합물류센터 */}
      <rect x="676" y="376" width="208" height="118" rx="12" fill="oklch(0.945 0.02 80)" />
      <rect x="700" y="395" width="160" height="80" rx="5" fill={M.logi} stroke={M.logiLine} strokeWidth="1.2" filter="url(#bsh)" />
      <path d="M713 395 v80 M726 395 v80 M834 395 v80 M847 395 v80" stroke={M.logiLine} strokeWidth=".8" opacity=".6" />
      <text x="780" y="467" textAnchor="middle" fontSize="10" fontWeight="600" fill="oklch(0.45 0.05 70)">공항물류단지</text>
      <text x="560" y="545" textAnchor="middle" fontSize="9" fill={M.t2}>공항 내부도로 (보세운송)</text>
      <text x="800" y="262" fontSize="9" fill={M.t2}>T2 연결도로</text>
      {/* 흐름 경로: 선 색 = 해당 구간 상태색 */}
      <g fill="none" strokeLinecap="round">
        <path d={ROUTE.whToCenter} stroke={rc('tcenter')} strokeWidth="2" strokeDasharray="4 8" opacity=".6" style={dash} />
        <path d={ROUTE.shop} stroke={rc('shop')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
        <path d={ROUTE.whToS2g} stroke={rc('s2g')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
        <path d={ROUTE.whToGateW} stroke={rc('s2g')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
        <path d={ROUTE.s2gToGateE} stroke={rc('s2g')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
        <path d={ROUTE.s2gToCon} stroke={rc('s2g')} strokeWidth="2" strokeDasharray="8 4" opacity=".75" style={dash} />
        <path d={ROUTE.centerToT1} stroke={rc('t2g1')} strokeWidth="3.5" strokeDasharray="8 4" style={dash} />
        <path d={ROUTE.centerToT2} stroke={rc('t2g2')} strokeWidth="3.5" strokeDasharray="8 4" style={dash} />
      </g>
      {/* 물건이 흘러가는 점: 경로를 따라 이동 (정체 구간은 느리게). 움직임 줄이기에서는 그리지 않는다 */}
      {!reduce && (
        <g className="flow-dots">
          {FLOW_DOTS.map(([key, seg, n], i) => {
            const slow = lv[seg] === 'jam' ? 2.2 : lv[seg] === 'warn' ? 1.5 : 1;
            const dur = (key === 'centerToT1' || key === 'centerToT2' || key === 'whToCenter' ? 7 : 4.5) * slow;
            return Array.from({ length: n }, (_, k) => (
              <circle key={`${i}-${k}`} r="3.6" fill="#fff" stroke={rc(seg)} strokeWidth="2.2">
                <animateMotion dur={`${dur}s`} begin={`${(-dur * k) / n}s`} repeatCount="indefinite" path={ROUTE[key]} />
              </circle>
            ));
          })}
        </g>
      )}
      {/* 축척·방위 */}
      <g transform="translate(596 60)">
        <circle r="15" fill="oklch(1 0 0 / .9)" stroke={M.bldLine} />
        <path d="M0 -10 L4.5 4 L0 1 L-4.5 4 Z" fill="oklch(0.55 0.19 25)" />
        <text y="12" textAnchor="middle" fontSize="7.5" fontWeight="700" fill={M.t1}>N</text>
      </g>
      <text x="136" y="532" fontSize="8.5" fill={M.t2}>※ 배치도 (축척 아님)</text>
    </svg>
  );
}
