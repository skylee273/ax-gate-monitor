/**
 * 흐름 탭 맨 위 타임라인: 날짜 고르기 · 정체 구간 수 스파크 · 재생 헤드(끌기) · ▶ 재생(1× · 10× · 60×) · 범위 브러시(끌기).
 * 상태는 FlowView의 flowSelect 리듀서에 있고, 여기는 그리기와 포인터 입력만 맡는다.
 */
import { memo, useMemo, useRef } from 'react';
import { CLUSTER_BY_ID, kstHm, type FlowTimeline as Timeline } from '@ax/shared';
import { useTipAt } from '../components/RichTooltip';
import { tooltipModel } from '../components/tooltipModel';
import { cx } from '../format';
import { dayWindow, PLAY_SPEEDS, snapDown, type FlowAction, type FlowSelection, type PlaySpeed, type Span } from './selection';
import { sparkOf, sparkPath, sparkTip, tOf, xOf } from './timelineView';
import { useWidth } from './useWidth';

const PAD = 10;
const SPARK_H = 34;
const AXIS_H = 18;
const H = SPARK_H + AXIS_H + 6;
/** 이만큼(px) 움직여야 브러시로 본다 — 그보다 짧으면 누르기(시각 옮기기) */
const DRAG_PX = 4;

const dateText = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

type Props = {
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
  timeline: Timeline | null;
  days: string[];
  today: string;
  onDate: (d: string) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: PlaySpeed;
  onSpeed: (s: PlaySpeed) => void;
};

export function FlowTimeline({ sel, dispatch, timeline, days, today, onDate, playing, onTogglePlay, speed, onSpeed }: Props) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const w = dayWindow(sel.date);
  const iw = Math.max(1, width - PAD * 2);
  const x = (t: number) => PAD + xOf(t, w, iw);
  const drag = useRef<{ mode: 'pending' | 'brush' | 'time'; x0: number; t0: number } | null>(null);
  const tip = useTipAt();
  const bySlot = useMemo(() => new Map((timeline?.points ?? []).map((p) => [p.t, p])), [timeline]);
  /** 칸 툴팁 (E15): 포인터가 든 10분 칸의 정체 · 주의 · 원활 구간 수. 칸이 바뀔 때만 다시 연다 */
  const tipSlot = useRef<number | null>(null);
  const showSlotTip = (svg: SVGSVGElement, t: number) => {
    if (tipSlot.current === t) return;
    tipSlot.current = t;
    const r = svg.getBoundingClientRect();
    const left = r.left + x(t);
    tip.show(tooltipModel(sparkTip(t, bySlot.get(t) ?? null)), { left, top: r.top, bottom: r.top + SPARK_H, width: Math.max(1, x(t + 600_000) - x(t)) });
  };
  const hideTip = () => {
    tipSlot.current = null;
    tip.hide();
  };

  const localX = (e: React.PointerEvent) => e.clientX - (e.currentTarget as SVGSVGElement).getBoundingClientRect().left - PAD;

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const lx = localX(e);
    (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
    hideTip();
    const onKnob = Math.abs(lx + PAD - x(sel.time)) <= 8;
    drag.current = { mode: onKnob ? 'time' : 'pending', x0: lx, t0: tOf(lx, w, iw) };
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    const lx = localX(e);
    if (!d) {
      const t = snapDown(tOf(lx, w, iw));
      dispatch({ type: 'hover', cluster: sel.hoverCluster, t });
      if (t < w.to) showSlotTip(e.currentTarget, t);
      return;
    }
    if (d.mode === 'time') dispatch({ type: 'seek', t: tOf(lx, w, iw) });
    else if (d.mode === 'brush' || Math.abs(lx - d.x0) >= DRAG_PX) {
      d.mode = 'brush';
      dispatch({ type: 'brush', from: d.t0, to: tOf(lx, w, iw) });
    }
  };
  const onUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.mode === 'pending') dispatch({ type: 'seek', t: tOf(localX(e), w, iw) });
  };

  const hours = [6, 8, 10, 12, 14, 16, 18, 20, 22, 24];
  const range = sel.range;
  const picked = sel.cluster ? CLUSTER_BY_ID[sel.cluster]?.name : null;

  return (
    <div className="card fl-tl" aria-label="타임라인">
      <div className="fl-tl-bar">
        <label className="fl-field">
          <span>날짜</span>
          <select value={sel.date} onChange={(e) => onDate(e.target.value)} aria-label="날짜 고르기">
            {(days.includes(sel.date) ? days : [...days, sel.date].sort()).map((d) => (
              <option key={d} value={d}>{dateText(d)}{d === today ? ' (오늘)' : ''}</option>
            ))}
          </select>
        </label>
        <button type="button" className={cx('btn', 'fl-play', playing && 'on')} onClick={onTogglePlay} aria-pressed={playing}
          title={playing ? '정지 (Space)' : '재생 (Space) — 범위가 있으면 범위 안에서'}>
          {playing ? '❚❚ 정지' : '▶ 재생'}
        </button>
        <div className="fl-seg" role="radiogroup" aria-label="화면 재생 배속" style={{ ['--seg-i' as string]: PLAY_SPEEDS.indexOf(speed), ['--seg-n' as string]: PLAY_SPEEDS.length }}>
          <span className="fl-seg-thumb" aria-hidden />
          {PLAY_SPEEDS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={s === speed} className={cx(s === speed && 'on')} onClick={() => onSpeed(s)}
              title={`화면 1초에 ${s === 60 ? '1시간' : `${s}분`} (시뮬레이터 배속과 별개)`}>
              {s}×
            </button>
          ))}
        </div>
        <span className="fl-now mono" aria-live="off">{kstHm(sel.time)}</span>
        {range ? (
          <span className="chip fl-chip">
            범위 <b className="mono">{kstHm(range[0])}~{range[1] >= w.to ? '24:00' : kstHm(range[1])}</b>
            <button type="button" className="fl-x" onClick={() => dispatch({ type: 'clearBrush' })} aria-label="범위 해제" title="범위 해제 (Esc)">✕</button>
          </span>
        ) : (
          <span className="sub">끌어서 범위 고르기</span>
        )}
        {picked && (
          <span className="chip fl-chip">
            구간 <b>{picked}</b>
            <button type="button" className="fl-x" onClick={() => dispatch({ type: 'cluster', id: sel.cluster! })} aria-label="구간 선택 해제">✕</button>
          </span>
        )}
        <span className="sub fl-keys">←/→ 10분 · Space 재생 · Esc 해제</span>
      </div>
      <div ref={wrapRef} className="fl-track">
        <svg width={width} height={H} role="slider" aria-label="재생 헤드 시각" aria-valuemin={w.from} aria-valuemax={w.to} aria-valuenow={sel.time}
          aria-valuetext={kstHm(sel.time)} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
          onPointerLeave={() => {
            hideTip();
            if (!drag.current) dispatch({ type: 'hover', cluster: sel.hoverCluster, t: null });
          }}
          onPointerCancel={() => (drag.current = null)}>
          <defs>
            <clipPath id="fl-past-clip"><rect x={0} y={0} width={Math.max(0, x(sel.time))} height={H} /></clipPath>
          </defs>
          <rect className="fl-past" x={PAD} y={0} width={Math.max(0, x(sel.time) - PAD)} height={SPARK_H} />
          <Spark timeline={timeline} from={w.from} to={w.to} iw={iw} />
          {/* 지나간 부분은 진하게 (E22) */}
          <g clipPath="url(#fl-past-clip)"><Spark timeline={timeline} from={w.from} to={w.to} iw={iw} past /></g>
          {range && <rect className="fl-brush" x={x(range[0])} y={0} width={x(range[1]) - x(range[0])} height={SPARK_H + AXIS_H - 2} />}
          <line x1={PAD} x2={PAD + iw} y1={SPARK_H + 0.5} y2={SPARK_H + 0.5} className="fl-base" />
          {hours.map((h) => {
            const hx = x(w.from + (h - 6) * 3_600_000);
            return (
              <g key={h}>
                <line x1={hx} x2={hx} y1={SPARK_H} y2={SPARK_H + 4} className="fl-tick" />
                <text x={hx} y={SPARK_H + 15} textAnchor={h === 6 ? 'start' : h === 24 ? 'end' : 'middle'} className="fl-tick-t">{String(h).padStart(2, '0')}</text>
              </g>
            );
          })}
          {sel.hoverTime != null && <line className="fl-hover" x1={x(sel.hoverTime)} x2={x(sel.hoverTime)} y1={0} y2={SPARK_H} />}
          <g className="fl-head" transform={`translate(${x(sel.time)},0)`}>
            <line x1={0} x2={0} y1={0} y2={SPARK_H + 4} />
            <circle cx={0} cy={SPARK_H} r={5.5} />
          </g>
        </svg>
      </div>
      <div className="fl-tl-foot sub">
        <span><i className="fl-key-area jam" /> 정체 구간 수 <i className="fl-key-area warn" /> 주의 구간 수 (쌓음 · 10분 칸, 이력 기록 기준)</span>
        {timeline && !timeline.points.length && <span>이 날짜에는 구간 기록이 없습니다.</span>}
        {sel.date === today && <span>오늘은 지금까지 기록된 칸만 있습니다.</span>}
      </div>
    </div>
  );
}

/** 스파크 영역 (재생 중 다시 그리지 않도록 따로 memo) */
const Spark = memo(function Spark({ timeline, from, to, iw, past }: { timeline: Timeline | null; from: number; to: number; iw: number; past?: boolean }) {
  if (!timeline) return null;
  const pts = sparkOf(timeline);
  const max = Math.max(2, ...pts.map((p) => p.jam + p.warn));
  const w: Span = { from, to };
  const h = SPARK_H - 2;
  return (
    <g transform={`translate(${PAD},2)`} className={past ? 'fl-spark past' : 'fl-spark'}>
      <path className="warn" d={sparkPath(pts.map((p) => ({ t: p.t, v: p.jam + p.warn })), w, iw, h, max)} />
      <path className="jam" d={sparkPath(pts.map((p) => ({ t: p.t, v: p.jam })), w, iw, h, max)} />
    </g>
  );
});
