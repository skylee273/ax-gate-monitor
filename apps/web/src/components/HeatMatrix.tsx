import { useCallback, useRef, useState, type ReactNode } from 'react';
import { STAGE_SHORT, STAGES, type ClusterSnapshot, type Level, type Settings, type Snapshot, type Stage } from '@ax/shared';
import { cx, num } from '../format';
import { linkedClusters, toggleOpen } from '../motion/explore';
import { useEscapeClose, useHoverItem } from '../motion/HoverContext';
import { cellTone, toneClass, type Tone } from '../motion/tone';
import { heatCellDetail } from './heatDetail';
import { useTip } from './RichTooltip';
import { tooltipModel, type TipInput } from './tooltipModel';
import { useChangeFlash } from '../motion/hooks';
import { MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { C, HEAT_PAL, LV, STAGE_C } from '../theme';
import { heatBin, heatCellTitle, heatLegend, isCountRow } from './monitorText';

type HeatOpen = { r: number; c: number; left: number; top: number };
const CARD_W = 248;
const TONE_LEVEL: Record<Tone, Level> = { none: 'ok', warn: 'warn', crit: 'jam' };

export function Heatmap({ heat, thresholds, clusters }: { heat: Snapshot['heatmap']; thresholds: Settings['thresholds']; clusters: ClusterSnapshot[] }) {
  const cols = heat.hours.length;
  const futureFrom = heat.hours.findIndex((h) => h > heat.currentHour);
  const legend = heatLegend(thresholds);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<HeatOpen | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEscapeClose(open != null, close);
  const curCol = Math.max(0, heat.hours.indexOf(heat.currentHour));

  /** E11: 칸을 누르면 그 칸 옆에 근거 카드. 같은 칸을 다시 누르면 닫힘 (한 번에 하나) */
  const toggle = (r: number, c: number, el: HTMLElement) => {
    const key = toggleOpen(open ? `${open.r}-${open.c}` : null, `${r}-${c}`);
    if (!key || !box.current) return setOpen(null);
    const b = box.current.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    let left = e.right - b.left + 6;
    if (left + CARD_W > b.width) left = e.left - b.left - CARD_W - 6;
    setOpen({ r, c, left: Math.max(4, left), top: Math.max(4, e.top - b.top - 10) });
  };
  /** 화살표로 옆 칸 이동 (탭 순서에는 지금 시각 열만 들어간다) */
  const onKey = (e: React.KeyboardEvent, r: number, c: number) => {
    const d = ({ ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] } as Record<string, [number, number]>)[e.key];
    if (!d) return;
    e.preventDefault();
    box.current?.querySelector<HTMLElement>(`[data-hc="${r + d[0]}-${c + d[1]}"]`)?.focus();
  };
  const detail = open && heat.rows[open.r] ? heatCellDetail(heat.rows[open.r], open.c, heat, thresholds, clusters) : null;
  const detailId = 'heat-cell-detail';

  return (
    <div className="card col heat-card" style={{ gap: 6 }} ref={box}>
      <div className="hd" style={{ marginBottom: 4 }}>
        <span className="ttl">처리상태 × 시간대 체류 히트맵</span>
        {/* 색 경계 = 설정의 정체 기준 (결정 #4). 미인도 · 반입 행은 SLA가 아니라 평시 대비 건수 (결정 #5) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px 8px', fontSize: 10, color: C.muted, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span>SLA 대비</span>
          {HEAT_PAL.map((p, i) => (
            <span key={p} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
              <span style={{ width: 14, height: 8, borderRadius: 2, background: p }} />
              {legend[i]}
            </span>
          ))}
          <span>· 미인도 · 반입 행은 평시 대비 건수{futureFrom >= 0 ? ` · ${heat.hours[futureFrom]}시 이후 예측` : ''} · 칸을 누르면 근거</span>
        </div>
      </div>
      <div className="scroll-x">
        <div className="col" style={{ gap: 2, ['--cols' as string]: cols }}>
          <div className="heat-grid">
            <span />
            {heat.hours.map((h) => (
              <span
                key={h}
                className="mono"
                style={{ fontSize: 9.5, textAlign: 'center', color: h === heat.currentHour ? 'oklch(0.2 0.015 250)' : C.text3, fontWeight: h === heat.currentHour ? 700 : 500 }}
              >
                {String(h).padStart(2, '0')}
              </span>
            ))}
          </div>
          {heat.rows.map((r, ri) => (
            <HeatRow key={r.processStateId} r={r} clusters={clusters}>
              {r.cells.map((v, i) => {
                const h = heat.hours[i];
                const isOpen = open?.r === ri && open?.c === i;
                return (
                  <HeatCell
                    key={h}
                    v={v}
                    label={heatCellTitle(r.processStateId, r.processState, h, v, h > heat.currentHour)}
                    tip={{ title: `${r.processState} · ${h}시`, ratio: v, base: { label: isCountRow(r.processStateId) ? '평시' : 'SLA', value: null }, level: v == null ? null : TONE_LEVEL[cellTone(v, thresholds)], estimate: h > heat.currentHour, notes: h > heat.currentHour ? ['예측 칸 · 누르면 근거'] : ['누르면 근거'] }}
                    background={v == null ? 'oklch(0.985 0.002 250)' : HEAT_PAL[heatBin(v, thresholds)]}
                    future={h > heat.currentHour}
                    current={h === heat.currentHour}
                    open={isOpen}
                    controls={detailId}
                    hc={`${ri}-${i}`}
                    tabbable={i === curCol}
                    onToggle={(el) => toggle(ri, i, el)}
                    onKey={(e) => onKey(e, ri, i)}
                  />
                );
              })}
            </HeatRow>
          ))}
        </div>
      </div>
      <StageKeys />
      {detail && open && (
        <div className="heat-pop" id={detailId} role="group" aria-label={`${detail.title} 근거`} style={{ left: open.left, top: open.top, width: CARD_W }}>
          <div className="heat-pop-hd">
            <b>{detail.title}</b>
            {detail.tone !== 'none' && <span className={cx('heat-pop-lv', toneClass(detail.tone))}>{LV[TONE_LEVEL[detail.tone]].t}</span>}
            {detail.when === 'future' && <span className="chip">예측(추정)</span>}
            <button type="button" className="heat-pop-x" onClick={close} aria-label="근거 닫기">✕</button>
          </div>
          <dl>
            {detail.lines.map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>
            ))}
          </dl>
          <span className="heat-pop-ft">다시 누르거나 Esc로 닫기</span>
        </div>
      )}
    </div>
  );
}

/** 히트맵 행: 올리면 이 처리상태와 이어진 구간(도면 마커 · TOP 5)이 함께 강조되고, 마커에 올리면 이어진 행이 강조된다 */
function HeatRow({ r, clusters, children }: { r: Snapshot['heatmap']['rows'][number]; clusters: ClusterSnapshot[]; children: ReactNode }) {
  const linked = linkedClusters(r.processStateId, clusters);
  const [hv, on] = useHoverItem({ state: r.processStateId, clusters: linked });
  return (
    <div className={cx('heat-grid hv', hv)} {...on}>
      <span style={{ fontSize: 11, color: 'oklch(0.35 0.015 250)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ width: 3, height: 11, borderRadius: 1, background: STAGE_C[r.stage] }} />
        {r.processState}
      </span>
      {children}
    </div>
  );
}

type CellProps = {
  v: number | null; label: string; tip: TipInput; background: string; future: boolean; current: boolean;
  open: boolean; controls: string; hc: string; tabbable: boolean; onToggle: (el: HTMLElement) => void; onKey: (e: React.KeyboardEvent) => void;
};

/**
 * 히트맵 칸 한 개: 값이 바뀌면 칸 배경이 잔잔히 빛나고(나빠짐 주황 · 좋아짐 회색) 칸 색(등급)은 --dur-base로 전환된다.
 * 처음 값은 빛나지 않는다. 값 · 색 판정은 그대로 (heatBin). 누르면 근거 카드(E11), 올리면 공용 툴팁(E15)
 */
function HeatCell({ v, label, tip, background, future, current, open, controls, hc, tabbable, onToggle, onKey }: CellProps) {
  const flash = useChangeFlash(v, P.heatCell);
  const tipProps = useTip(tooltipModel(tip));
  return (
    <button
      type="button"
      className={cx('cell', flash, open && 'open')}
      aria-label={label}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      data-hc={hc}
      tabIndex={tabbable ? 0 : -1}
      onClick={(e) => onToggle(e.currentTarget)}
      onKeyDown={onKey}
      {...tipProps}
      style={{ background, opacity: future ? 0.5 : 1, outline: current ? '1.5px solid oklch(0.25 0.015 250)' : undefined }}
    />
  );
}

function StageKeys() {
  return (
    <div style={{ display: 'flex', gap: '4px 12px', marginTop: 6, fontSize: 10, color: C.muted, flexWrap: 'wrap' }}>
      {STAGES.map((n, i) => (
        <span key={n} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 3, height: 10, borderRadius: 1, background: STAGE_C[i as Stage] }} />
          {n}
        </span>
      ))}
    </div>
  );
}

export function Matrix({ mx }: { mx: Snapshot['matrix'] }) {
  const byKey = new Map(mx.cells.map((c) => [`${c.bill}-${c.loc}`, c]));
  const cols = mx.locs.length;
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="hd" style={{ marginBottom: 4 }}>
        <span className="ttl">빌상태 × 상품위치</span>
        <span className="sub">처리 중 + 최근 1시간 인도 빌 건수 · 테두리 = 체류 상태 · 하단 = 구분</span>
      </div>
      <div className="scroll-x">
        <div className="col" style={{ gap: 2, ['--cols' as string]: cols }}>
          <div className="mx-grid mono" style={{ fontSize: 9, lineHeight: 1.25, color: C.muted, fontWeight: 500 }}>
            <span />
            {mx.locs.map(([code, name]) => (
              <span key={code} style={{ textAlign: 'center' }}>
                {code}
                <br />
                <span style={{ fontFamily: 'var(--sans)' }}>{name}</span>
              </span>
            ))}
          </div>
          {mx.bills.map(([code, name]) => (
            <div key={code} className="mx-grid" style={{ alignItems: 'stretch' }}>
              <span style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
                <span className="mono" style={{ fontSize: 9.5, color: C.text3, fontWeight: 500 }}>{code}</span>
                {name}
              </span>
              {mx.locs.map(([lc, lname]) => {
                const a = byKey.get(`${code}-${lc}`);
                if (!a || a.count === 0)
                  return <div key={lc} className="mx-cell" style={{ background: 'oklch(0.985 0.002 250)', border: '1px solid oklch(0.96 0.003 250)' }} />;
                const L = a.level ? LV[a.level] : null;
                return (
                  <div
                    key={lc}
                    className="mx-cell"
                    title={`${code} ${name} × ${lc} ${lname} · ${num(a.count)}건${L ? ` · ${L.t}` : ''}`}
                    style={{ background: L ? L.bg : 'oklch(0.97 0.004 250)', border: L ? `1.5px solid ${L.c}` : '1px solid oklch(0.88 0.005 250)' }}
                  >
                    <span className="mono" style={{ fontWeight: 700, fontSize: 10.5, lineHeight: 1, color: 'oklch(0.22 0.015 250)' }}><Num value={a.count} polarity={P.matrixCount} /></span>
                    <span style={{ fontSize: 8.5, lineHeight: 1, color: STAGE_C[a.stage] }}>{STAGE_SHORT[a.stage]}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--line2)', fontSize: 10.5, color: 'oklch(0.5 0.012 250)' }}>
        {[
          ['주문', '00 매출 + 00 매장/01 점창고/02 통물창고'],
          ['보세운송신고', '02 면장확정 + 21/23 →인도장'],
          ['인도장 대기', '02 면장확정 + 31 인도장'],
          ['수령', '04 고객인도 + 41 고객'],
          ['창고작업', '그 외 전체'],
        ].map(([k, v]) => (
          <span key={k}>
            <b style={{ color: 'oklch(0.3 0.015 250)' }}>{k}</b> {v}
          </span>
        ))}
      </div>
    </div>
  );
}
