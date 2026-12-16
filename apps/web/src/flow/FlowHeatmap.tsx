/**
 * 흐름 탭 히트맵 카드: 구간 × 10분 칸 (이력 timeline). 칸 색은 설정 경계 4단계(결정 #4 — 관제 히트맵과 같은 heatBin · HEAT_PAL).
 * 브러시 범위 밖 칸은 흐리게, 지금 시각(재생 헤드)은 세로선. 칸에 올리면 구간 · 시각을 다른 카드와 공유(hoverCluster · hoverTime)하고
 * 공용 툴팁(E15, RichTooltip — SLA 대비 % · 등급 점 · 기준선 막대)을 보인다.
 * 누르면 그 구간을 고르고(나머지 흐리게, E14) 재생 헤드를 그 칸으로 옮기며, 칸 옆에 근거(E11: 체류 빌 · SLA 대비 · 평균 체류(환산, 추정) ·
 * 그날 평균 대비 · 10분 전보다 · VOC)가 펼쳐진다. 같은 칸을 다시 누르거나 Esc · ✕로 닫는다.
 * 칸 1,080개는 선택이 바뀔 때만 다시 그리고, 재생 중에는 세로선만 움직인다.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClusterId, FlowTimeline, Settings } from '@ax/shared';
import { useTipAt } from '../components/RichTooltip';
import { tooltipModel } from '../components/tooltipModel';
import { heatBin, heatLegend } from '../components/monitorText';
import { cx } from '../format';
import { HEAT_PAL, LV } from '../theme';
import { dayWindow, type FlowAction, type FlowSelection } from './selection';
import { flowCellDetail, heatCellTip, heatRows, inSpan, xOf, type HeatRow } from './timelineView';
import { useWidth } from './useWidth';

const LABEL_W = 118;
const HEAD_H = 16;
const ROW_H = 16;
const GAP = 1;
const EMPTY = 'oklch(0.975 0.002 250)';
/** 근거 카드 너비(px) */
const POP_W = 290;
/** 근거 카드 높이 어림(px) — 아래가 모자라면 이만큼 위로 */
const POP_H = 200;

type Props = {
  timeline: FlowTimeline | null;
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
  thresholds: Settings['thresholds'];
  /** 구간별 SLA(분) — 근거의 평균 체류 환산용 (지금 설정) */
  sla: Settings['sla'];
  loading: boolean;
  error: string | null;
};

export function FlowHeatmap({ timeline, sel, dispatch, thresholds, sla, loading, error }: Props) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const heat = useMemo(() => (timeline ? heatRows(timeline) : null), [timeline]);
  const tip = useTipAt();
  const tipKey = useRef<string | null>(null);
  /** 펼친 칸 (E11) */
  const [open, setOpen] = useState<{ row: ClusterId; t: number } | null>(null);
  const legend = heatLegend(thresholds);
  const w = dayWindow(sel.date);
  const gridW = Math.max(1, width - LABEL_W);
  const cw = heat ? gridW / heat.slots.length : 1;
  const height = HEAD_H + (heat?.rows.length ?? 0) * ROW_H;

  const onLabel = useCallback((id: ClusterId) => dispatch({ type: 'cluster', id }), [dispatch]);
  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!heat) return null;
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const lx = e.clientX - r.left - LABEL_W, ly = e.clientY - r.top - HEAD_H;
    const col = Math.floor(lx / cw), row = Math.floor(ly / ROW_H);
    if (col < 0 || col >= heat.slots.length || row < 0 || row >= heat.rows.length) return null;
    return { row: heat.rows[row], col, t: heat.slots[col], cell: heat.rows[row].cells[col], r, rowIndex: row };
  };
  const hideTip = () => {
    tipKey.current = null;
    tip.hide();
  };

  // 날짜가 바뀌면 닫는다. Esc는 범위 · 구간 해제보다 먼저 근거를 닫는다 — 잡기 단계(capture)로 FlowView의 Esc보다 먼저 받고,
  // FlowView는 defaultPrevented면 건너뛴다
  useEffect(() => setOpen(null), [sel.date]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const openRow = heat && open ? heat.rows.findIndex((r) => r.id === open.row) : -1;
  const openCol = heat && open ? heat.slots.indexOf(open.t) : -1;
  const detail = heat && openRow >= 0 && openCol >= 0 ? flowCellDetail(heat.rows[openRow], openCol, heat.slots, sla[heat.rows[openRow].id] ?? null) : null;
  // 근거 카드 자리: 칸 오른쪽, 넘치면 왼쪽. 세로는 칸 위에서 시작 (카드 높이 약 170px — 아래가 모자라면 위로)
  const popAt = detail ? (() => {
    const cx0 = LABEL_W + openCol * cw;
    const left = cx0 + cw + 8 + POP_W > width ? Math.max(0, cx0 - POP_W - 8) : cx0 + cw + 8;
    const top = Math.max(0, Math.min(HEAD_H + openRow * ROW_H - 8, height - POP_H));
    return { left, top };
  })() : null;

  return (
    <div className="card fl-heat">
      <div className="hd" style={{ marginBottom: 8 }}>
        <span className="ttl">구간 × 시간 히트맵</span>
        <div className="fl-legend">
          <span>SLA 대비</span>
          {HEAT_PAL.map((p, i) => (
            <span key={p}><i style={{ background: p }} />{legend[i]}</span>
          ))}
          <span><i style={{ background: EMPTY, border: '1px solid var(--line)' }} />기록 없음</span>
          <span>· 10분 칸 · 범위 밖은 흐리게</span>
        </div>
      </div>
      <div ref={wrapRef} className="fl-heat-wrap">
        {error ? (
          <div className="empty">타임라인을 불러오지 못했습니다: {error}</div>
        ) : !heat ? (
          <div className="empty">{loading ? '불러오는 중…' : '자료 없음'}</div>
        ) : (
          <>
            <svg width={width} height={height} role="img" aria-label="구간별 10분 칸 SLA 대비 히트맵"
              onPointerMove={(e) => {
                const p = pick(e);
                if (!p) {
                  hideTip();
                  dispatch({ type: 'hoverEnd' });
                  return;
                }
                const k = `${p.row.id}@${p.t}`;
                if (tipKey.current !== k) {
                  tipKey.current = k;
                  const top = p.r.top + HEAD_H + p.rowIndex * ROW_H;
                  tip.show(tooltipModel(heatCellTip(p.row.name, p.t, p.cell)), { left: p.r.left + LABEL_W + p.col * cw, top, bottom: top + ROW_H, width: cw });
                }
                if (sel.hoverCluster !== p.row.id || sel.hoverTime !== p.t) dispatch({ type: 'hover', cluster: p.row.id, t: p.t });
              }}
              onPointerLeave={() => {
                hideTip();
                dispatch({ type: 'hoverEnd' });
              }}
              onClick={(e) => {
                const p = pick(e);
                if (!p) return;
                hideTip();
                const same = open?.row === p.row.id && open.t === p.t;
                if (same) {
                  // 같은 칸을 다시 누르면 근거를 닫고 구간 선택도 푼다
                  setOpen(null);
                  if (sel.cluster === p.row.id) dispatch({ type: 'cluster', id: p.row.id });
                  return;
                }
                setOpen({ row: p.row.id, t: p.t });
                if (sel.cluster !== p.row.id) dispatch({ type: 'cluster', id: p.row.id });
                dispatch({ type: 'seek', t: p.t });
              }}>
              <HourHead slots={heat.slots} cw={cw} />
              <Cells rows={heat.rows} slots={heat.slots} cw={cw} thresholds={thresholds} range={sel.range}
                cluster={sel.cluster} hoverCluster={sel.hoverCluster} onLabel={onLabel} />
              {sel.hoverTime != null && sel.hoverTime >= w.from && sel.hoverTime < w.to && (
                <rect className="fl-heat-hovercol" x={LABEL_W + xOf(sel.hoverTime, w, gridW)} y={HEAD_H} width={Math.max(1, cw)} height={height - HEAD_H} />
              )}
              <line className="fl-heat-now" x1={LABEL_W + xOf(sel.time, w, gridW)} x2={LABEL_W + xOf(sel.time, w, gridW)} y1={HEAD_H - 4} y2={height} />
              {detail && (
                <rect className="fl-heat-open" x={LABEL_W + openCol * cw - 0.5} y={HEAD_H + openRow * ROW_H - 0.5} width={Math.max(2, cw)} height={ROW_H} rx={2} />
              )}
            </svg>
            {detail && popAt && (
              <div className="heat-pop fl-pop" role="group" aria-label={`${detail.title} 근거`} style={{ left: popAt.left, top: popAt.top, width: POP_W }}>
                <div className="heat-pop-hd">
                  <b>{detail.title}</b>
                  {detail.level && detail.level !== 'ok' && (
                    <span className={cx('heat-pop-lv', detail.level === 'jam' ? 'tone-crit' : 'tone-warn')}>{LV[detail.level].t}</span>
                  )}
                  {detail.estimate && <span className="chip">추정 포함</span>}
                  <button type="button" className="heat-pop-x" onClick={() => setOpen(null)} aria-label="근거 닫기">✕</button>
                </div>
                <dl>
                  {detail.lines.map(([k, v]) => (
                    <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>
                  ))}
                </dl>
                <span className="heat-pop-ft">{detail.level ? '이력 기록(10분 칸) 그대로 · 그날 평균 = 이 구간 그날 기록 칸 평균(평시 아님) · ' : ''}{detail.estimate ? '평균 체류는 지금 SLA 설정 × 비율 환산(추정) · ' : ''}다시 누르거나 Esc로 닫기</span>
              </div>
            )}
          </>
        )}
      </div>
      <div className="sub" style={{ marginTop: 6 }}>
        칸 = 그 10분 칸의 이력 기록(SLA 대비 체류 비율). 칸에 올리면 다른 카드와 구간 · 시각을 함께 보고, 누르면 그 구간을 고르고 칸 근거가 펼쳐집니다(다시 누르거나 Esc로 닫기). 구간 이름을 눌러도 고를 수 있습니다.
      </div>
    </div>
  );
}

const HourHead = memo(function HourHead({ slots, cw }: { slots: number[]; cw: number }) {
  return (
    <g className="fl-heat-head">
      {slots.map((t, i) => (i % 12 === 0 ? (
        <text key={t} x={LABEL_W + i * cw} y={11}>{String(6 + i / 6).padStart(2, '0')}</text>
      ) : null))}
    </g>
  );
});

type CellsProps = {
  rows: HeatRow[];
  slots: number[];
  cw: number;
  thresholds: Settings['thresholds'];
  range: [number, number] | null;
  cluster: ClusterId | null;
  hoverCluster: ClusterId | null;
  onLabel: (id: ClusterId) => void;
};

/** 칸 묶음 — 시각(재생 헤드)이 바뀌어도 다시 그리지 않는다 */
const Cells = memo(function Cells({ rows, slots, cw, thresholds, range, cluster, hoverCluster, onLabel }: CellsProps) {
  return (
    <g>
      {rows.map((r, ri) => {
        const y = HEAD_H + ri * ROW_H;
        const dimRow = cluster !== null && cluster !== r.id;
        return (
          <g key={r.id} className={dimRow ? 'fl-row dim' : hoverCluster === r.id || cluster === r.id ? 'fl-row on' : 'fl-row'}>
            <text x={0} y={y + ROW_H - 4} className="fl-row-t" onClick={(e) => { e.stopPropagation(); onLabel(r.id); }}>{r.name}</text>
            {r.cells.map((c, i) => (
              <rect key={slots[i]} x={LABEL_W + i * cw} y={y} width={Math.max(0.5, cw - GAP)} height={ROW_H - GAP} rx={1.5}
                className={inSpan(slots[i], range) ? 'fl-cell' : 'fl-cell out'}
                style={{ fill: c ? HEAT_PAL[heatBin(c.ratio, thresholds)] : EMPTY }} />
            ))}
          </g>
        );
      })}
    </g>
  );
});
