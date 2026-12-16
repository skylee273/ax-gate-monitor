/**
 * 흐름도 카드 (phase 9 step 3): 노드 = 구간(공정 순서, 왼쪽 → 오른쪽) + 끝 상태, 띠 굵기 = 선택 범위의 이동 건수.
 * 재생 중이면 재생 헤드 시각까지 시작한 시만 더한다(흐름 이력은 시 단위). 띠 색 = 도착 구간의 범위 안 최악 등급(주의 · 정체만 색).
 *
 * - 호버: 띠 · 노드에 올리면 연결된 띠만 진하게, 나머지 흐리게. 구간 노드는 다른 카드와 hoverCluster를 공유하고,
 *   히트맵 등에서 올린 구간도 여기서 같은 규칙으로 강조한다. 툴팁은 공용 리치 툴팁(E15).
 * - 단계적 펼침: 띠 클릭 → 판매형태별(또는 인도장별) 조각 → 조각 클릭 → 시간대별 막대. 빵 부스러기로 되돌아간다.
 *   집계까지만 보여 준다 (빌번호 · 고객번호 없음).
 * - 첫 등장 때 띠가 왼쪽에서 오른쪽으로 한 번 자라난다. 펼침은 띠가 갈라지듯 0.4초. 움직임 줄이기면 둘 다 즉시.
 * 배치 계산은 layout.ts(d3-sankey)만 쓴다. 이 파일은 React + SVG로 그리기만 한다.
 */
import { memo, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import { CLUSTER_BY_ID, kstHm, LEVEL_LABEL, type ClusterId, type FlowBy, type FlowSankey as FlowSankeyData, type FlowTimeline, type Level } from '@ax/shared';
import { useTip } from '../components/RichTooltip';
import { tooltipModel } from '../components/tooltipModel';
import { cx } from '../format';
import { useReducedMotion, useTweenNumber } from '../motion/hooks';
import { LV } from '../theme';
import { flowApi } from './flowApi';
import { sankeyLayout, type SankeyBand, type SankeyBox } from './layout';
import {
  placeNodeLabels, type LabelSpot,
  bandTone, crumbs, cumulativeSankey, cutHourCount, drillReduce, hourBars, INITIAL_DRILL, linkKey, pieces, resolveDrill,
  sankeyHighlight, splitLayout, worstLevel, type Piece, type SankeyFocus,
} from './sankeyView';
import { playBounds, rangeQuery, snapDown, STEP_MS, type FlowAction, type FlowSelection } from './selection';
import { useWidth } from './useWidth';

/** 범위를 바꾼 뒤 다시 받기 전 기다림 (브러시를 끄는 동안 요청이 쌓이지 않게) */
const DEBOUNCE_MS = 300;
const HEIGHT = 300;
const NODE_W = 10;
const LABEL_PAD = 5;
const SPLIT_GAP = 8;
const BAR_H = 92;
/** 첫 등장 자라남 시간 — styles.css 9-3 블록 fl-sk-grow와 같다 */
const GROW_MS = 900;

const num = (n: number) => n.toLocaleString('ko-KR');
const isCluster = (id: string): id is ClusterId => id in CLUSTER_BY_ID;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Props = {
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
  playing: boolean;
  timeline: FlowTimeline | null;
};

type Loaded = { key: string; data: FlowSankeyData | null; error: string | null };

export function FlowSankey({ sel, dispatch, playing, timeline }: Props) {
  const [drill, drillDispatch] = useReducer(drillReduce, INITIAL_DRILL);
  const q = rangeQuery(sel);
  const qKey = `${sel.date}|${q.from}|${q.to}|${drill.by}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let closed = false;
    const id = setTimeout(() => {
      flowApi.sankey(sel.date, q.from, q.to, drill.by)
        .then((data) => !closed && setLoaded({ key: qKey, data, error: null }))
        .catch((e: unknown) => !closed && setLoaded({ key: qKey, data: null, error: errText(e) }));
    }, DEBOUNCE_MS);
    return () => {
      closed = true;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey]);
  const stale = loaded?.key !== qKey;
  const raw = loaded?.data ?? null;

  // 재생 중: 재생 헤드까지 시작한 시만 (시가 바뀔 때만 다시 계산)
  const cut = playing ? cutHourCount(sel.date, sel.time) : null;
  const data = useMemo(() => (raw ? cumulativeSankey(raw, cut) : null), [raw, cut]);

  // 띠 색 범위: 선택 범위(없으면 하루), 재생 중이면 재생 헤드가 든 10분 칸까지
  const span = playBounds(sel);
  const colorTo = playing ? Math.min(span.to, snapDown(sel.time) + STEP_MS) : span.to;
  const shownTo = playing ? kstHm(Math.min(span.to, sel.time)) : q.to;
  const rangeText = `${q.from}~${shownTo}${playing ? ' 재생 누적' : ''}`;
  const levels = useMemo(() => {
    const m = new Map<string, Level | null>();
    for (const n of data?.nodes ?? []) m.set(n.id, worstLevel(timeline, n.id, span.from, colorTo));
    return m;
  }, [data, timeline, span.from, colorTo]);

  const resolved = useMemo(() => resolveDrill(drill, data), [drill, data]);
  const trail = crumbs(resolved, data);
  const depth = resolved.part ? 2 : resolved.link ? 1 : 0;
  const backward = data?.links.filter((l) => l.backward).reduce((a, l) => a + l.count, 0) ?? 0;
  const total = data?.links.filter((l) => !l.backward).reduce((a, l) => a + l.count, 0) ?? 0;

  return (
    <div className={cx('card fl-sk', stale && 'stale')}>
      <div className="hd">
        <span className="ttl">흐름도</span>
        <span className="sub">구간 사이 이동 건수 · {rangeText}</span>
      </div>
      <div className="fl-sk-bar">
        <nav className="fl-sk-crumbs" aria-label="흐름도 펼침 경로">
          {trail.map((t, i) => (
            <span key={i}>
              {i > 0 && <span className="fl-sk-sep" aria-hidden>›</span>}
              {i < trail.length - 1 ? (
                <button type="button" className="fl-sk-crumb" onClick={() => drillDispatch({ type: 'back', depth: i as 0 | 1 })}>{t}</button>
              ) : (
                <b className="fl-sk-crumb on" aria-current="location">{t}</b>
              )}
            </span>
          ))}
        </nav>
        <div className="fl-seg fl-sk-seg" role="radiogroup" aria-label="띠를 쪼갤 기준"
          style={{ ['--seg-i' as string]: drill.by === 'saleType' ? 0 : 1, ['--seg-n' as string]: 2 }}>
          <span className="fl-seg-thumb" aria-hidden />
          {([['saleType', '판매형태'], ['gate', '인도장']] as [FlowBy, string][]).map(([b, label]) => (
            <button key={b} type="button" role="radio" aria-checked={drill.by === b} className={cx(drill.by === b && 'on')}
              onClick={() => drillDispatch({ type: 'by', by: b })}>{label}</button>
          ))}
        </div>
      </div>
      {loaded?.error && !stale ? (
        <div className="empty">불러오지 못했습니다: {loaded.error}</div>
      ) : !data ? (
        <div className="empty">불러오는 중…</div>
      ) : total === 0 ? (
        <div className="empty">{playing ? '재생 헤드까지 기록된 이동이 없습니다.' : '이 범위에 기록된 이동이 없습니다.'}</div>
      ) : depth === 0 ? (
        <MainDiagram data={data} levels={levels} sel={sel} dispatch={dispatch} rangeText={rangeText}
          onOpen={(source, target) => drillDispatch({ type: 'open', source, target })} />
      ) : (
        <Drilled data={data} link={resolved.link!} part={resolved.part} by={drill.by} levels={levels} rangeText={rangeText}
          playingHour={playing ? cut! - 1 : null} onPart={(key) => drillDispatch({ type: 'part', key })} />
      )}
      <div className="sub fl-sk-foot">
        {data && <>합 <b className="mono">{num(total)}</b>건 · 합친 시 {data.hours.length ? `${data.hours[0]}~${data.hours.at(-1)}시` : '없음'}</>}
        {backward > 0 && <> · 뒤로 간 이동 {num(backward)}건(자료 정정 등)은 그림에서 뺌</>}
        {data?.includesLive && <> · 진행 중인 시가 들어 있어 늘어날 수 있음</>}
        <span className="fl-sk-key">
          <i className="jam" />정체 <i className="warn" />주의 <i />그 밖 — 띠 색은 도착 구간의 범위 안 최악 등급
        </span>
      </div>
    </div>
  );
}

/* ───────── 0단계: 전체 흐름도 ───────── */

type MainProps = {
  data: FlowSankeyData;
  levels: Map<string, Level | null>;
  sel: FlowSelection;
  dispatch: (a: FlowAction) => void;
  rangeText: string;
  onOpen: (source: string, target: string) => void;
};

function MainDiagram({ data, levels, sel, dispatch, rangeText, onOpen }: MainProps) {
  const [wrapRef, width] = useWidth<HTMLDivElement>(640);
  const layout = useMemo(() => sankeyLayout(data, { width, height: HEIGHT }, { nodeWidth: NODE_W, nodePadding: 14 }), [data, width]);
  const names = useMemo(() => new Map<string, string>(data.nodes.map((n) => [n.id, n.name])), [data]);
  // 노드 이름 자리: 이웃 열 이름 · 다른 노드 막대와 겹치지 않게 (배치가 바뀔 때만)
  const spots = useMemo(() => placeNodeLabels(
    layout.nodes.map((n) => ({ id: n.id, x0: n.x0, x1: n.x1, y0: n.y0, y1: n.y1, text: `${names.get(n.id) ?? n.id} ${num(n.value)}` })),
    { width, height: HEIGHT }, LABEL_PAD,
  ), [layout, names, width]);
  const [local, setLocal] = useState<SankeyFocus>(null);
  // 내 호버가 먼저, 없으면 다른 카드에서 올린 구간, 그것도 없으면 고른 구간
  const shared = sel.hoverCluster ?? sel.cluster;
  const focus: SankeyFocus = local ?? (shared ? { node: shared } : null);
  const hl = useMemo(() => sankeyHighlight(layout.links, focus), [layout.links, focus]);

  // 첫 등장: 띠가 왼쪽에서 오른쪽으로 한 번 자라난다 (움직임 줄이기면 없음)
  const reduce = useReducedMotion();
  const grown = useRef(false);
  const [growing, setGrowing] = useState(false);
  useEffect(() => {
    if (grown.current || !layout.links.length) return;
    grown.current = true;
    if (reduce) return;
    setGrowing(true);
  }, [layout.links.length, reduce]);
  // animationend가 오지 않아도(탭이 가려짐 등) 클립을 걷는다
  useEffect(() => {
    if (!growing) return;
    const id = setTimeout(() => setGrowing(false), GROW_MS + 200);
    return () => clearTimeout(id);
  }, [growing]);
  const clipId = `fl-sk-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const hoverNode = (id: string | null) => {
    setLocal(id ? { node: id } : null);
    if (id && isCluster(id)) dispatch({ type: 'hover', cluster: id, t: null });
    else dispatch({ type: 'hoverEnd' });
  };
  const hoverBand = (b: SankeyBand | null) => {
    setLocal(b ? { link: [b.source, b.target] } : null);
    // 다른 카드에는 도착 구간(종료 상태면 출발 구간)을 알린다
    const c = b ? (isCluster(b.target) ? b.target : isCluster(b.source) ? b.source : null) : null;
    if (c) dispatch({ type: 'hover', cluster: c, t: null });
    else dispatch({ type: 'hoverEnd' });
  };

  return (
    <div ref={wrapRef} className="fl-sk-wrap">
      <svg width={width} height={HEIGHT} role="img" aria-label={`구간 사이 이동 흐름도 (${rangeText})`} className="fl-sk-svg">
        {growing && (
          <defs>
            <clipPath id={clipId}>
              <rect className="fl-sk-grow" x={0} y={0} width={width} height={HEIGHT} onAnimationEnd={() => setGrowing(false)} />
            </clipPath>
          </defs>
        )}
        <g clipPath={growing ? `url(#${clipId})` : undefined}>
          {layout.links.map((b) => (
            <Band key={linkKey(b.source, b.target)} b={b} names={names} level={levels.get(b.target) ?? null} rangeText={rangeText}
              dim={!!hl && !hl.links.has(linkKey(b.source, b.target))} on={!!hl?.links.has(linkKey(b.source, b.target))}
              onHover={hoverBand} onOpen={onOpen} />
          ))}
        </g>
        {layout.nodes.map((n) => (
          <Node key={n.id} n={n} name={names.get(n.id) ?? n.id} level={levels.get(n.id) ?? null} spot={spots.get(n.id) ?? null} rangeText={rangeText}
            dim={!!hl && !hl.nodes.has(n.id)} selected={sel.cluster === n.id}
            onHover={hoverNode} onPick={(id) => isCluster(id) && dispatch({ type: 'cluster', id })} />
        ))}
      </svg>
      {!growing && <span className="fl-sk-hint">띠를 누르면 판매형태 · 인도장별로 펼칩니다</span>}
    </div>
  );
}

const TONE_CLASS = (lv: Level | null) => bandTone(lv) ?? 'gray';

type BandProps = {
  b: SankeyBand;
  names: Map<string, string>;
  level: Level | null;
  rangeText: string;
  dim: boolean;
  on: boolean;
  onHover: (b: SankeyBand | null) => void;
  onOpen: (source: string, target: string) => void;
};

const Band = memo(function Band({ b, names, level, rangeText, dim, on, onHover, onOpen }: BandProps) {
  const title = `${names.get(b.source) ?? b.source} → ${names.get(b.target) ?? b.target}`;
  const tip = useTip(tooltipModel({
    title, value: b.value, unit: '건', level: bandTone(level),
    notes: [`범위 ${rangeText}`, level ? `도착 구간 범위 안 최악 ${LEVEL_LABEL[level]}` : '도착이 끝 상태 · 등급 없음', '누르면 판매형태 · 인도장별로 펼침'],
    format: num,
  }));
  return (
    <path d={b.path} className={cx('fl-sk-band', TONE_CLASS(level), dim && 'dim', on && 'on')} strokeWidth={Math.max(1, b.width)}
      tabIndex={0} role="button" aria-label={`${title} ${num(b.value)}건, 눌러서 펼치기`}
      {...tip}
      onPointerEnter={(e) => { onHover(b); tip.onPointerEnter?.(e); }}
      onPointerLeave={() => { onHover(null); tip.onPointerLeave?.(); }}
      onFocus={(e) => { onHover(b); tip.onFocus?.(e); }}
      onBlur={() => { onHover(null); tip.onBlur?.(); }}
      onClick={() => onOpen(b.source, b.target)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(b.source, b.target); } }} />
  );
});

type NodeProps = {
  n: SankeyBox;
  name: string;
  level: Level | null;
  /** 이름 자리 (placeNodeLabels). 없으면 노드 오른쪽 가운데 */
  spot: LabelSpot | null;
  rangeText: string;
  dim: boolean;
  selected: boolean;
  onHover: (id: string | null) => void;
  onPick: (id: string) => void;
};

const Node = memo(function Node({ n, name, level, spot, rangeText, dim, selected, onHover, onPick }: NodeProps) {
  const tip = useTip(tooltipModel({
    title: name, value: n.value, unit: '건', level: bandTone(level),
    notes: [`범위 ${rangeText} · 들어오고 나간 이동 중 큰 쪽`, ...(level ? [`범위 안 최악 ${LEVEL_LABEL[level]}`] : []), ...(isCluster(n.id) ? ['누르면 이 구간을 고릅니다'] : [])],
    format: num,
  }));
  const at = spot ?? { x: n.x1 + LABEL_PAD, y: (n.y0 + n.y1) / 2, anchor: 'start' as const };
  return (
    <g className={cx('fl-sk-node', dim && 'dim', selected && 'sel')}
      {...tip}
      onPointerEnter={(e) => { onHover(n.id); tip.onPointerEnter?.(e); }}
      onPointerLeave={() => { onHover(null); tip.onPointerLeave?.(); }}
      onClick={() => onPick(n.id)}>
      <rect x={n.x0} y={n.y0} width={n.x1 - n.x0} height={Math.max(1, n.y1 - n.y0)} rx={2}
        style={level === 'jam' || level === 'warn' ? { fill: LV[level].c } : undefined} />
      <text x={at.x} y={at.y} dy="0.35em" textAnchor={at.anchor}>
        {name} <tspan className="v">{num(n.value)}</tspan>
      </text>
    </g>
  );
});

/* ───────── 1 · 2단계: 띠 펼침 ───────── */

type DrillProps = {
  data: FlowSankeyData;
  link: NonNullable<ReturnType<typeof resolveDrill>['link']>;
  part: Piece | null;
  by: FlowBy;
  levels: Map<string, Level | null>;
  rangeText: string;
  /** 재생 중이면 재생 헤드가 든 시 */
  playingHour: number | null;
  onPart: (key: string) => void;
};

function Drilled({ data, link, part, by, levels, rangeText, playingHour, onPart }: DrillProps) {
  const [wrapRef, width] = useWidth<HTMLDivElement>(640);
  const ps = useMemo(() => pieces(link, by), [link, by]);
  const name = (id: string) => data.nodes.find((n) => n.id === id)?.name ?? id;
  const level = levels.get(link.target) ?? null;
  const tone = TONE_CLASS(level);

  // 갈라짐 진행(0 → 1, 0.4초). 띠 · 기준을 바꾸면 다시 붙었다 갈라진다. 움직임 줄이기면 즉시 1 (useTweenNumber가 처리)
  const [target, setTarget] = useState(0);
  const splitKey = `${link.source}>${link.target}|${by}`;
  useEffect(() => {
    setTarget(0);
    const id = requestAnimationFrame(() => setTarget(1));
    return () => cancelAnimationFrame(id);
  }, [splitKey]);
  const p = useTweenNumber(target) ?? 1;

  const H = 180;
  const top = 34;
  const x0 = 120, x1 = Math.max(x0 + 120, width - 190);
  // 도착 쪽 끝을 붙은 자리(joined)에서 갈라진 자리(split)로 p만큼 옮긴다
  const lay = splitLayout(ps.map((x) => x.count), top, H, SPLIT_GAP);
  const height = top + H + SPLIT_GAP * Math.max(0, ps.length - 1) / 2 + 20;

  return (
    <div className="fl-sk-drill">
      <div ref={wrapRef} className="fl-sk-wrap">
        <svg width={width} height={height} role="img" aria-label={`${name(link.source)} → ${name(link.target)} ${by === 'saleType' ? '판매형태별' : '인도장별'} 조각`}>
          <rect className="fl-sk-end" x={x0 - NODE_W} y={top} width={NODE_W} height={H} rx={2} />
          <text className="fl-sk-endt" x={x0 - NODE_W - LABEL_PAD} y={top + H / 2} dy="0.35em" textAnchor="end">
            {name(link.source)}
          </text>
          <text className="fl-sk-endt" x={x0 - NODE_W - LABEL_PAD} y={top + H / 2 + 15} dy="0.35em" textAnchor="end">
            <tspan className="v">{num(link.count)}건</tspan>
          </text>
          <text className="fl-sk-tot" x={x1} y={14} textAnchor="end">→ {name(link.target)}</text>
          {ps.map((pc, i) => {
            const r = lay[i];
            const yEnd = r.joined + (r.split - r.joined) * p;
            return (
              <PieceBand key={pc.key} pc={pc} x0={x0} x1={x1} y0={r.joined} y1={yEnd} w={r.w} tone={tone} rangeText={rangeText}
                title={`${name(link.source)} → ${name(link.target)} · ${pc.label}`} on={part?.key === pc.key} dim={!!part && part.key !== pc.key}
                labelOpacity={p} onPick={onPart} />
            );
          })}
        </svg>
      </div>
      {part ? (
        <HourBars link={link} part={part} hours={data.hours} playingHour={playingHour} tone={tone}
          title={`${name(link.source)} → ${name(link.target)} · ${part.label}`} rangeText={rangeText} />
      ) : (
        <div className="fl-sk-hint static">조각을 누르면 시간대별 막대를 봅니다 · 집계까지만 보여 줍니다 (빌 목록 없음)</div>
      )}
    </div>
  );
}

type PieceProps = {
  pc: Piece;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  w: number;
  tone: string;
  rangeText: string;
  title: string;
  on: boolean;
  dim: boolean;
  labelOpacity: number;
  onPick: (key: string) => void;
};

function PieceBand({ pc, x0, x1, y0, y1, w, tone, rangeText, title, on, dim, labelOpacity, onPick }: PieceProps) {
  const tip = useTip(tooltipModel({
    title, value: pc.count, unit: '건', notes: [`띠의 ${Math.round(pc.share * 100)}%`, `범위 ${rangeText}`, '누르면 시간대별 막대'], format: num,
  }));
  const xm = (x0 + x1) / 2;
  return (
    <g className={cx('fl-sk-piece', dim && 'dim', on && 'on')}>
      <path d={`M${x0},${y0}C${xm},${y0},${xm},${y1},${x1},${y1}`} className={cx('fl-sk-band', tone)} strokeWidth={Math.max(1, w)}
        tabIndex={0} role="button" aria-pressed={on} aria-label={`${pc.label} ${num(pc.count)}건, 눌러서 시간대별 보기`}
        {...tip} onClick={() => onPick(pc.key)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(pc.key); } }} />
      <text x={x1 + LABEL_PAD} y={y1} dy="0.35em" style={{ opacity: labelOpacity }} className="fl-sk-plabel">
        {pc.label} <tspan className="v">{num(pc.count)}건 · {Math.round(pc.share * 100)}%</tspan>
      </text>
    </g>
  );
}

type BarsProps = {
  link: DrillProps['link'];
  part: Piece;
  hours: number[];
  playingHour: number | null;
  tone: string;
  title: string;
  rangeText: string;
};

function HourBars({ link, part, hours, playingHour, tone, title, rangeText }: BarsProps) {
  const [wrapRef, width] = useWidth<HTMLDivElement>(640);
  const bars = useMemo(() => hourBars(link, part.key, hours), [link, part.key, hours]);
  const max = Math.max(1, ...bars.map((b) => b.count));
  const left = 36;
  const bw = bars.length ? (width - left) / bars.length : 0;
  return (
    <div className="fl-sk-bars">
      <div className="fl-sk-bars-hd">{title} · 시간대별 (시 단위 이력)</div>
      <div ref={wrapRef} className="fl-sk-wrap">
        <svg width={width} height={BAR_H + 16} role="img" aria-label={`${title} 시간대별 건수`}>
          <text className="fl-sk-axis" x={left - 6} y={8} textAnchor="end">{num(max)}</text>
          <line className="fl-sk-base" x1={left} x2={width} y1={BAR_H} y2={BAR_H} />
          {bars.map((b, i) => (
            <HourBar key={b.hour} x={left + i * bw} w={bw} h={(b.count / max) * (BAR_H - 6)} hour={b.hour} count={b.count}
              tone={tone} now={playingHour === b.hour} title={title} rangeText={rangeText} />
          ))}
        </svg>
      </div>
    </div>
  );
}

function HourBar({ x, w, h, hour, count, tone, now, title, rangeText }: { x: number; w: number; h: number; hour: number; count: number; tone: string; now: boolean; title: string; rangeText: string }) {
  const tip = useTip(tooltipModel({ title: `${title} · ${hour}시`, value: count, unit: '건', notes: [`${String(hour).padStart(2, '0')}:00~${String(hour + 1).padStart(2, '0')}:00`, `범위 ${rangeText}`], format: num }));
  return (
    <g className={cx('fl-sk-hbar', now && 'now')} {...tip} tabIndex={0} aria-label={`${hour}시 ${num(count)}건`}>
      <rect className="hit" x={x} y={0} width={w} height={BAR_H} />
      <rect className={cx('fill', tone)} x={x + 1} y={BAR_H - h} width={Math.max(1, w - 2)} height={h} rx={2} />
      <text className="fl-sk-axis" x={x + w / 2} y={BAR_H + 12} textAnchor="middle">{hour}</text>
    </g>
  );
}
