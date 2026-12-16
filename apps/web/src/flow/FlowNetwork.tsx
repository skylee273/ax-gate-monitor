/**
 * 흐름 탭 연결망 카드 (9-4): 구간끼리 함께 막힘 · 반대로 움직임 (시차 상관 — 추정 연관, 인과 아님).
 *
 * - 노드 = 구간. 색 = 재생 시각 10분 칸의 등급, 크기 = 그 칸의 건수(제곱근 눈금, 그날 최대 기준). 기록이 없으면 회색 · 최소 크기.
 * - 선 = /api/flow/network의 쌍. 굵기 = |r|, 화살표 = 앞 구간 → 뒤 구간, 라벨 "r 0.82 · 20분 뒤".
 *   양(r > 0)은 실선 "함께 막힘", 음(r < 0)은 점선 "반대로 움직임". 둘 다 원인이 아니다.
 * - 배치는 forceLayout(결정적, flow/layout.ts — d3는 거기서만): 공정 순서(단계 = 열)로 둔 시작 위치에 묶어 둔 채 링크로 당긴다.
 *   자료(범위)나 너비가 바뀔 때만 다시 계산하고, 재생 중에는 색 · 크기만 바뀐다.
 * - 노드 끌기 → 놓은 자리에 고정(점선 고리), 더블클릭 → 풀기. 올리기 → 이웃만 진하게 + 다른 카드에 hoverCluster.
 *   누르기(또는 Enter · Space) → 구간 선택(cluster 토글, 흐름도 · 히트맵이 함께 본다).
 * 툴팁은 공용 RichTooltip(E15).
 */
import { useId, useMemo, useRef, useState } from 'react';
import { CLUSTERS, kstHm, type ClusterId, type FlowNetwork, type FlowNetworkLink, type FlowTimeline } from '@ax/shared';
import { joinHandlers, useTip } from '../components/RichTooltip';
import { tooltipModel } from '../components/tooltipModel';
import { cx } from '../format';
import { LV } from '../theme';
import { forceLayout } from './layout';
import {
  bendControl, clampPoint, countMax, curvedEnds, edgeLabel, edgePath, edgeTip, edgeWidth, isDrag, neighborsOf, networkEmptyText, networkHead,
  nodeBoxes, nodeRadius, nodeStateAt, nodeTip, placeEdgeLabels, seedPositions, timelineIndex,
} from './networkView';
import { snapDown, type FlowAction, type FlowSelection } from './selection';
import { networkRelation, networkSummary, type TimelineItem } from './timelineView';
import { useWidth } from './useWidth';

const H = 330;
const MARGIN = 34;
/** 배치 시드 (같은 자료면 같은 그림) */
const SEED = 9;
/** 화살표 틈(px) — 선 끝에서 노드 둘레까지 */
const ARROW_GAP = 2;
const NO_DATA = 'oklch(0.86 0.005 250)';
/** 선 굽힘 · 라벨 자리를 셀 때 원 크기 — 가장 큰 원(nodeRadius 최대)으로 잡아 재생 중 크기가 바뀌어도 선 모양이 흔들리지 않게 */
const R_BLOCK = nodeRadius(1, 1);
/** 선이 다른 원 둘레에서 떨어질 거리(px) */
const BEND_PAD = 6;

type Pt = { x: number; y: number };
type Props = {
  data: FlowNetwork | null;
  error: string | null;
  /** 범위가 바뀌어 다시 받는 중 */
  stale: boolean;
  timeline: FlowTimeline | null;
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
};

export function FlowNetworkCard({ data, error, stale, timeline, sel, dispatch }: Props) {
  const [wrapRef, width] = useWidth<HTMLDivElement>(640);
  const size = useMemo(() => ({ width, height: H }), [width]);
  const links = useMemo(() => data?.links ?? [], [data]);
  const linkKey = links.map((l) => `${l.source}>${l.target}:${Math.abs(l.r).toFixed(2)}`).join('|');

  // 배치: 자료(선 모양)나 너비가 바뀔 때만
  const base = useMemo(() => {
    const seeds = seedPositions(size, MARGIN);
    const out = forceLayout(
      CLUSTERS.map((c) => ({ id: c.id, ...seeds[c.id] })),
      links.map((l) => ({ source: l.source, target: l.target, weight: Math.abs(l.r) })),
      size, SEED,
      { anchor: 0.6, charge: -120, linkDistance: Math.max(90, width / 4), radius: 34, margin: MARGIN },
    );
    return Object.fromEntries(out.map((p) => [p.id, { x: p.x, y: p.y }])) as Record<ClusterId, Pt>;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey, size]);

  const [pins, setPins] = useState<Partial<Record<ClusterId, Pt>>>({});
  const pos = (id: ClusterId) => clampPoint(pins[id] ?? base[id], size, MARGIN);

  // 재생 시각의 노드 상태 (색 · 크기)
  const idx = useMemo(() => timelineIndex(timeline), [timeline]);
  const max = useMemo(() => countMax(timeline, data?.nodes ?? []), [timeline, data]);
  const state = nodeStateAt(idx, sel.time);
  const radius = (id: ClusterId) => nodeRadius(state.get(id)?.count ?? null, max);

  const focus = sel.hoverCluster ?? sel.cluster;
  const nbrs = neighborsOf(links, focus);
  const degree = (id: ClusterId) => links.filter((l) => l.source === id || l.target === id).length;
  const avg = new Map((data?.nodes ?? []).map((n) => [n.id, n.avgCount]));

  // ───── 끌기 ─────
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: ClusterId; cx: number; cy: number; moved: boolean } | null>(null);
  const toSvg = (e: React.PointerEvent): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (id: ClusterId) => (e: React.PointerEvent<SVGGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id, cx: e.clientX, cy: e.clientY, moved: false };
  };
  const onMove = (e: React.PointerEvent<SVGGElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && !isDrag(e.clientX - d.cx, e.clientY - d.cy)) return;
    d.moved = true;
    const p = clampPoint(toSvg(e), size, MARGIN);
    setPins((cur) => ({ ...cur, [d.id]: p }));
  };
  const onUp = (e: React.PointerEvent<SVGGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d && !d.moved) dispatch({ type: 'cluster', id: d.id });
  };
  const unpin = (id: ClusterId) => setPins((cur) => {
    if (!cur[id]) return cur;
    const next = { ...cur };
    delete next[id];
    return next;
  });
  const pinCount = Object.keys(pins).length;

  // 선 모양: 다른 원 위를 지나면 휘고(bendControl), 라벨은 서로 · 원 · 이름과 겹치지 않는 자리(placeEdgeLabels).
  // 배치 · 고정 · 너비가 바뀔 때만 달라진다 (재생 중 원 크기와 무관)
  const P = Object.fromEntries(CLUSTERS.map((c) => [c.id, pos(c.id)])) as Record<ClusterId, Pt>;
  const posKey = CLUSTERS.map((c) => `${Math.round(P[c.id].x)},${Math.round(P[c.id].y)}`).join(' ');
  const geo = useMemo(() => {
    const shapes = new Map(links.map((l) => {
      const a = P[l.source], b = P[l.target];
      const obstacles = CLUSTERS.filter((c) => c.id !== l.source && c.id !== l.target).map((c) => ({ ...P[c.id], r: R_BLOCK }));
      const ctrl = bendControl(a, b, obstacles, BEND_PAD);
      return [`${l.source}>${l.target}` as string, { ctrl, e: curvedEnds(a, b, R_BLOCK, R_BLOCK, ARROW_GAP, ctrl) }] as const;
    }));
    const blockers = CLUSTERS.flatMap((c) => nodeBoxes({ ...P[c.id], r: R_BLOCK }, c.name));
    const labels = placeEdgeLabels(
      links.flatMap((l) => {
        const g = shapes.get(`${l.source}>${l.target}`);
        return g?.e ? [{ key: `${l.source}>${l.target}`, text: edgeLabel(l), strength: Math.abs(l.r), a: { x: g.e.x1, y: g.e.y1 }, c: g.e.c, b: { x: g.e.x2, y: g.e.y2 } }] : [];
      }),
      blockers, size,
    );
    return { shapes, labels };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posKey, linkKey, size]);

  const mk = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const head = data ? networkHead(data) : null;
  const sum = data ? networkSummary(data) : null;
  const empty = data ? networkEmptyText(data) : null;

  return (
    <div className={cx('card fl-net', stale && 'stale')}>
      <div className="hd">
        <span className="ttl">연결망 <span className="badge fl-est">추정</span></span>
        <span className="sub">{head ? head.label : '추정 연관 · 인과 아님'}</span>
      </div>
      {head && sum && (
        <div className="fl-net-meta sub">
          <span className="fl-net-k together">함께 막힘 <b className="mono">{sum.together}</b>쌍</span>
          <span className="fl-net-k opposite">반대로 움직임 <b className="mono">{sum.opposite}</b>쌍</span>
          <span>{head.samples} · {head.criteria}</span>
        </div>
      )}
      <div ref={wrapRef} className="fl-net-wrap">
        {error ? (
          <div className="empty">불러오지 못했습니다: {error}</div>
        ) : !data ? (
          <div className="empty">불러오는 중…</div>
        ) : (
          <>
            <svg ref={svgRef} width={width} height={H} role="group" aria-label="구간 연결망 — 추정 연관, 인과 아님"
              onPointerLeave={() => !drag.current && sel.hoverCluster && dispatch({ type: 'hoverEnd' })}>
              <defs>
                <marker id={`${mk}-t`} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0,0L10,5L0,10Z" className="fl-net-arrow together" />
                </marker>
                <marker id={`${mk}-o`} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M0,0L10,5L0,10Z" className="fl-net-arrow opposite" />
                </marker>
              </defs>
              <g>
                {links.map((l) => {
                  const on = !focus || l.source === focus || l.target === focus;
                  const k = `${l.source}>${l.target}`;
                  const g = geo.shapes.get(k);
                  return (
                    <Edge key={k} link={l} a={pos(l.source)} b={pos(l.target)} ra={radius(l.source)} rb={radius(l.target)} ctrl={g?.ctrl ?? null}
                      label={geo.labels.get(k) ?? null} minR={data.params.minR} dim={!on} showLabel={on} marker={`url(#${mk}-${l.r < 0 ? 'o' : 't'})`} />
                  );
                })}
              </g>
              <g>
                {CLUSTERS.map((c) => (
                  <Node key={c.id} id={c.id} name={c.name} p={pos(c.id)} r={radius(c.id)} item={state.get(c.id) ?? null} avg={avg.get(c.id) ?? null}
                    t={sel.time} degree={degree(c.id)} pinned={!!pins[c.id]} selected={sel.cluster === c.id}
                    dim={!!nbrs && !nbrs.has(c.id)} on={focus === c.id}
                    onHover={(h) => dispatch(h ? { type: 'hover', cluster: c.id, t: null } : { type: 'hoverEnd' })}
                    onDown={onDown(c.id)} onMove={onMove} onUp={onUp} onUnpin={() => unpin(c.id)}
                    onPick={() => dispatch({ type: 'cluster', id: c.id })} />
                ))}
              </g>
            </svg>
            {empty && <div className="fl-net-empty">{empty}</div>}
          </>
        )}
      </div>
      <div className="fl-net-legend sub">
        <span><i className="fl-net-key together" />함께 막힘(양의 상관)</span>
        <span><i className="fl-net-key opposite" />반대로 움직임(음의 상관)</span>
        <span>굵기 = |r| · 화살표 = 앞 구간 → 뒤 구간</span>
        <span>원 = {kstHm(snapDown(sel.time))} 칸 건수 · 색 = 그 칸 등급</span>
      </div>
      <div className="sub fl-net-foot">
        상관 · 시차는 SLA 대비 값이 함께(또는 반대로) 오르내린 정도일 뿐 원인이 아닙니다. 원을 끌어 옮기면 그 자리에 고정되고, 더블클릭하면 풀립니다. 누르면 구간을 고릅니다.
        {pinCount > 0 && <button type="button" className="fl-x fl-net-unpin" onClick={() => setPins({})}>고정 {pinCount}개 모두 풀기</button>}
      </div>
    </div>
  );
}

type EdgeProps = {
  link: FlowNetworkLink; a: Pt; b: Pt; ra: number; rb: number;
  /** 다른 원을 피해 휠 때의 제어점 (곧은 선이면 null) */
  ctrl: Pt | null;
  /** 라벨 가운데 (placeEdgeLabels) */
  label: Pt | null;
  minR: number; dim: boolean; showLabel: boolean; marker: string;
};

function Edge({ link, a, b, ra, rb, ctrl, label, minR, dim, showLabel, marker }: EdgeProps) {
  const tip = useTip(tooltipModel(edgeTip(link)));
  // 끝은 지금 원 크기로 자른다 (재생 중 원이 커지고 작아져도 화살표가 둘레에 닿게)
  const e = curvedEnds(a, b, ra, rb, ARROW_GAP, ctrl);
  if (!e) return null;
  const rel = networkRelation(link.r);
  const d = edgePath(e, ctrl);
  const lp = label ?? { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 - 8 };
  return (
    <g className={cx('fl-net-edge', rel.kind, dim && 'dim')} {...tip} tabIndex={0} role="img"
      aria-label={`${edgeTip(link).title} ${edgeLabel(link)} — 추정 연관, 인과 아님`}>
      <path className="hit" d={d} />
      <path className="ln" d={d} strokeWidth={edgeWidth(link.r, minR)} markerEnd={marker} />
      {showLabel && <text className="lb" x={lp.x} y={lp.y + 3.5} textAnchor="middle">{edgeLabel(link)}</text>}
    </g>
  );
}

type NodeProps = {
  id: ClusterId; name: string; p: Pt; r: number; item: TimelineItem | null; avg: number | null; t: number; degree: number;
  pinned: boolean; selected: boolean; dim: boolean; on: boolean;
  onHover: (on: boolean) => void;
  onDown: (e: React.PointerEvent<SVGGElement>) => void;
  onMove: (e: React.PointerEvent<SVGGElement>) => void;
  onUp: (e: React.PointerEvent<SVGGElement>) => void;
  onUnpin: () => void;
  onPick: () => void;
};

function Node({ id, name, p, r, item, avg, t, degree, pinned, selected, dim, on, onHover, onDown, onMove, onUp, onUnpin, onPick }: NodeProps) {
  const tip = useTip(tooltipModel(nodeTip(name, item, avg, t, degree)));
  const hover = {
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && onHover(true),
    onPointerLeave: (e: React.PointerEvent) => e.pointerType === 'mouse' && onHover(false),
    onFocus: () => onHover(true),
    onBlur: () => onHover(false),
  };
  const fill = item ? LV[item.level].c : NO_DATA;
  return (
    <g className={cx('fl-net-node', dim && 'dim', on && 'on', selected && 'sel', pinned && 'pinned')} data-id={id}
      transform={`translate(${p.x},${p.y})`} tabIndex={0} role="button" aria-pressed={selected}
      aria-label={`${name}${item ? ` ${LV[item.level].t} ${item.count}건` : ' 기록 없음'}${pinned ? ' · 고정됨' : ''}`}
      {...joinHandlers(hover, tip)}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onDoubleClick={onUnpin}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick();
        }
      }}>
      {pinned && <circle className="pin" r={r + 4} />}
      <circle className="dot" r={r} style={{ fill }} />
      <text className="nm" y={r + 12} textAnchor="middle">{name}</text>
    </g>
  );
}
