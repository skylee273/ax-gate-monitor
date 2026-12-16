/**
 * 흐름 탭 히트맵 카드: 구간 × 10분 칸 (이력 timeline). 칸 색은 설정 경계 4단계(결정 #4 — 관제 히트맵과 같은 heatBin · HEAT_PAL).
 * 브러시 범위 밖 칸은 흐리게, 지금 시각(재생 헤드)은 세로선. 칸에 올리면 구간 · 시각을 다른 카드와 공유(hoverCluster · hoverTime),
 * 누르면 그 구간을 고르고(나머지 흐리게, E14) 재생 헤드를 그 칸으로 옮긴다.
 * 칸 1,080개는 선택이 바뀔 때만 다시 그리고, 재생 중에는 세로선만 움직인다.
 */
import { memo, useCallback, useMemo, useState } from 'react';
import type { ClusterId, FlowTimeline, Settings } from '@ax/shared';
import { heatBin, heatLegend } from '../components/monitorText';
import { HEAT_PAL } from '../theme';
import { dayWindow, type FlowAction, type FlowSelection } from './selection';
import { heatCellText, heatRows, inSpan, xOf, type HeatRow } from './timelineView';
import { useWidth } from './useWidth';

const LABEL_W = 118;
const HEAD_H = 16;
const ROW_H = 16;
const GAP = 1;
const EMPTY = 'oklch(0.975 0.002 250)';

type Props = {
  timeline: FlowTimeline | null;
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
  thresholds: Settings['thresholds'];
  loading: boolean;
  error: string | null;
};

export function FlowHeatmap({ timeline, sel, dispatch, thresholds, loading, error }: Props) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const heat = useMemo(() => (timeline ? heatRows(timeline) : null), [timeline]);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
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
    return { row: heat.rows[row], t: heat.slots[col], cell: heat.rows[row].cells[col], x: e.clientX - r.left, y: e.clientY - r.top };
  };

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
                  setTip(null);
                  dispatch({ type: 'hoverEnd' });
                  return;
                }
                setTip({ x: p.x, y: p.y, text: heatCellText(p.row.name, p.t, p.cell) });
                dispatch({ type: 'hover', cluster: p.row.id, t: p.t });
              }}
              onPointerLeave={() => {
                setTip(null);
                dispatch({ type: 'hoverEnd' });
              }}
              onClick={(e) => {
                const p = pick(e);
                if (!p) return;
                dispatch({ type: 'cluster', id: p.row.id });
                dispatch({ type: 'seek', t: p.t });
              }}>
              <HourHead slots={heat.slots} cw={cw} />
              <Cells rows={heat.rows} slots={heat.slots} cw={cw} thresholds={thresholds} range={sel.range}
                cluster={sel.cluster} hoverCluster={sel.hoverCluster} onLabel={onLabel} />
              {sel.hoverTime != null && sel.hoverTime >= w.from && sel.hoverTime < w.to && (
                <rect className="fl-heat-hovercol" x={LABEL_W + xOf(sel.hoverTime, w, gridW)} y={HEAD_H} width={Math.max(1, cw)} height={height - HEAD_H} />
              )}
              <line className="fl-heat-now" x1={LABEL_W + xOf(sel.time, w, gridW)} x2={LABEL_W + xOf(sel.time, w, gridW)} y1={HEAD_H - 4} y2={height} />
            </svg>
            {tip && (
              <div className="fl-tip" role="tooltip" style={tip.x > width - 300 ? { right: width - tip.x + 12, top: tip.y + 14 } : { left: tip.x + 12, top: tip.y + 14 }}>
                {tip.text}
              </div>
            )}
          </>
        )}
      </div>
      <div className="sub" style={{ marginTop: 6 }}>
        칸 = 그 10분 칸의 이력 기록(SLA 대비 체류 비율). 칸에 올리면 다른 카드와 구간 · 시각을 함께 보고, 누르면 그 구간을 고릅니다. 구간 이름을 눌러도 고를 수 있습니다.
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
