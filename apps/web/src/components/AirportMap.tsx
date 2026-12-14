import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ClusterId, ClusterSnapshot, Level, Settings } from '@ax/shared';
import { LV } from '../theme';

const W = 960;
const H = 560;
const ZOOM = 2.4;
/** 이 배율보다 작게 축소되면(모바일) 마커를 읽을 수 있는 크기로 보정하고 라벨은 선택 시에만 */
const MIN_MARKER = 0.7;

type Props = {
  clusters: ClusterSnapshot[];
  settings: Settings;
  selectedId: ClusterId | null;
  onSelect: (id: ClusterId) => void;
  onClear: () => void;
  onHeight: (px: number) => void;
};

export function AirportMap({ clusters, settings, selectedId, onSelect, onClear, onHeight }: Props) {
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
  let tf = 'translate(0px, 0px) scale(1)';
  let z = 1;
  if (sel) {
    z = ZOOM;
    const tx = Math.min(0, Math.max(W - W * z, W * 0.5 - sel.x * z));
    const ty = Math.min(0, Math.max(H - H * z, H * 0.52 - sel.y * z));
    tf = `translate(${tx}px, ${ty}px) scale(${z})`;
  }
  const k = scale < MIN_MARKER ? MIN_MARKER / scale : 1;
  const showLabels = scale >= MIN_MARKER;
  const lv = Object.fromEntries(clusters.map((c) => [c.id, c.level])) as Record<ClusterId, Level>;
  const jam = clusters.filter((c) => c.level === 'jam').length;
  const warn = clusters.filter((c) => c.level === 'warn').length;
  const t = settings.thresholds;

  return (
    <section className="map" ref={ref} aria-label="인천공항 도면">
      <div style={{ height: H * scale }} />
      <div className="stage" style={{ transform: `scale(${scale})` }}>
        <div className="zoom" style={{ transform: tf }}>
          <Schematic lv={lv} />
          {clusters.map((c) => {
            const L = LV[c.level];
            const isSel = c.id === selectedId;
            const showVoc = c.voc.count1h >= settings.vocBadgeMin;
            const spike = c.voc.baseline > 0 && c.voc.count1h / c.voc.baseline > settings.vocSpikeRatio;
            return (
              <div key={c.id} className="marker-wrap" style={{ left: c.x, top: c.y, opacity: sel && !isSel ? 0.35 : 1, zIndex: isSel ? 3 : 1 }}>
                <div className="marker" style={{ transform: `scale(${k / z})` }}>
                  <div className="ring" style={{ borderColor: L.c, animation: c.level === 'jam' ? 'pulse 1.8s ease-out infinite' : 'none' }} />
                  <div
                    className="body"
                    style={{
                      borderColor: L.c,
                      borderRadius: c.diamond ? 6 : '50%',
                      boxShadow: isSel ? '0 0 0 4px oklch(0.6 0.13 245 / 0.35)' : '0 1px 4px oklch(0.3 0.02 250 / 0.15)',
                    }}
                  >
                    <span style={{ color: L.tc }}>{c.count}</span>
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
                          {Math.round(c.avgDwellMin)}분
                        </span>
                      </div>
                    </div>
                  )}
                  <button
                    className="hit"
                    onClick={() => onSelect(c.id)}
                    aria-label={`${c.name} ${L.t} · 체류 ${c.count}건 · 평균 ${Math.round(c.avgDwellMin)}분`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="map-ov">
        {sel ? (
          <button className="back-btn" onClick={onClear}>
            ← 전체 도면으로 <kbd>ESC</kbd>
          </button>
        ) : (
          <div className="seg-card">
            <span className="cap" style={{ fontSize: 11, color: 'var(--text2)' }}>
              실시간 구간 상태 · {clusters.length}개 구간
            </span>
            <div style={{ display: 'flex', gap: 14 }}>
              {(
                [
                  [jam, 'jam'],
                  [warn, 'warn'],
                  [clusters.length - jam - warn, 'ok'],
                ] as [number, Level][]
              ).map(([n, l]) => (
                <div key={l} style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
                  <span className="n" style={{ color: LV[l].tc }}>{n}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: LV[l].tc }}>{LV[l].t}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="legend">
        <span><span className="sw" style={{ borderColor: LV.ok.c }} />원활 <b className="lg-n" style={{ color: LV.ok.tc }}>{clusters.length - jam - warn}</b>≤{Math.round(t.warn * 100)}%</span>
        <span><span className="sw" style={{ borderColor: LV.warn.c }} />주의 <b className="lg-n" style={{ color: LV.warn.tc }}>{warn}</b>≤{Math.round(t.jam * 100)}%</span>
        <span><span className="sw" style={{ borderColor: LV.jam.c }} />정체 <b className="lg-n" style={{ color: LV.jam.tc }}>{jam}</b>&gt;{Math.round(t.jam * 100)}%</span>
        <span className="hint">● 거점 ◆ 보세운송 · 숫자 = 체류 빌 · 클릭 시 확대</span>
      </div>
    </section>
  );
}

export function useEscape(fn: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && fn();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [fn]);
}

/** 인천공항 스키매틱 (축척 아님 — 공식 도면 SVG로 교체 예정) */
function Schematic({ lv }: { lv: Record<ClusterId, Level> }) {
  const rc = (id: ClusterId) => LV[lv[id] ?? 'ok'].c;
  const dash = { animation: 'dash 1.2s linear infinite' };
  const bf = 'oklch(0.965 0.004 250)';
  const bs = 'oklch(0.78 0.008 250)';
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: 'absolute', inset: 0, fontFamily: 'var(--sans)' }} aria-hidden>
      <defs>
        <pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="oklch(0.95 0.003 250)" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill="url(#g)" />
      <rect x="40" y="26" width="880" height="9" rx="2" fill="oklch(0.93 0.004 250)" />
      <rect x="40" y="48" width="880" height="9" rx="2" fill="oklch(0.93 0.004 250)" />
      <text x="46" y="20" fontSize="10" fill="oklch(0.6 0.01 250)" letterSpacing="1">RUNWAY 15L/33R · 16R/34L</text>
      <rect x="170" y="96" width="260" height="24" rx="12" fill={bf} stroke={bs} strokeWidth="1.2" />
      <text x="186" y="112" fontSize="11" fontWeight="600" fill="oklch(0.45 0.012 250)">탑승동</text>
      <path d="M300 200 L300 120" stroke="oklch(0.82 0.008 250)" strokeWidth="1.2" strokeDasharray="3 3" fill="none" />
      <text x="306" y="165" fontSize="9.5" fill="oklch(0.62 0.01 250)">셔틀트레인</text>
      <path d="M64 350 A260 260 0 0 1 536 350 L472 380 A190 190 0 0 0 128 380 Z" fill={bf} stroke={bs} strokeWidth="1.2" />
      <path d="M128 380 A190 190 0 0 1 472 380 L436 397 A150 150 0 0 0 164 397 Z" fill="oklch(0.985 0.002 250)" stroke="oklch(0.84 0.006 250)" strokeWidth="1" />
      <text x="300" y="300" textAnchor="middle" fontSize="10" fill="oklch(0.62 0.01 250)">출국장 · 보안검색</text>
      <text x="300" y="360" textAnchor="middle" fontSize="13" fontWeight="700" fill="oklch(0.4 0.012 250)">제1여객터미널</text>
      <text x="300" y="376" textAnchor="middle" fontSize="10" fill="oklch(0.6 0.01 250)">면세구역 (Airside)</text>
      <path d="M633 385 A170 170 0 0 1 927 385 L884 410 A120 120 0 0 0 676 410 Z" fill={bf} stroke={bs} strokeWidth="1.2" />
      <text x="780" y="440" textAnchor="middle" fontSize="13" fontWeight="700" fill="oklch(0.4 0.012 250)">제2여객터미널</text>
      <rect x="520" y="480" width="130" height="56" rx="4" fill={bf} stroke={bs} strokeWidth="1.2" />
      <text x="585" y="527" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="oklch(0.45 0.012 250)">통합물류센터</text>
      <path d="M40 520 L500 520 M670 520 L920 520" stroke="oklch(0.9 0.004 250)" strokeWidth="6" fill="none" />
      <text x="46" y="545" fontSize="9.5" fill="oklch(0.62 0.01 250)">공항 내부도로 (보세운송)</text>
      {/* 흐름 경로: 선 색 = 해당 구간 상태색 */}
      <path d="M223 249 C 260 420 420 520 520 508" fill="none" stroke={rc('tcenter')} strokeWidth="2" strokeDasharray="4 8" opacity=".55" style={dash} />
      <path d="M300 235 A225 225 0 0 0 223 249" fill="none" stroke={rc('shop')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
      <path d="M223 249 A225 225 0 0 1 472 315" fill="none" stroke={rc('s2g')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
      <path d="M223 249 A225 225 0 0 0 128 315" fill="none" stroke={rc('s2g')} strokeWidth="3" strokeDasharray="8 4" style={dash} />
      <path d="M300 235 L300 120 L380 108" fill="none" stroke={rc('s2g')} strokeWidth="2" strokeDasharray="8 4" opacity=".7" style={dash} />
      <path d="M560 480 C 540 420 500 360 472 315" fill="none" stroke={rc('t2g1')} strokeWidth="3.5" strokeDasharray="8 4" style={dash} />
      <path d="M610 480 C 650 420 720 360 780 325" fill="none" stroke={rc('t2g2')} strokeWidth="3.5" strokeDasharray="8 4" style={dash} />
      <g transform="translate(905 92)">
        <circle r="13" fill="none" stroke="oklch(0.8 0.008 250)" />
        <path d="M0 -9 L4 3 L0 0 L-4 3 Z" fill="oklch(0.45 0.012 250)" />
        <text y="-17" textAnchor="middle" fontSize="9" fontWeight="700" fill="oklch(0.45 0.012 250)">N</text>
      </g>
    </svg>
  );
}
