/**
 * 흐름 분석 배치 어댑터 (ADR-011). d3 호출은 이 파일에만 둔다.
 *
 * - sankeyLayout: d3-sankey로 흐름도의 노드 상자 · 띠 위치를 계산해 일반 객체로 돌려준다.
 * - forceLayout: d3-force로 연결망 노드 좌표를 계산한다. 시드를 고정한 난수 · 고정 반복 횟수로 돌려
 *   같은 입력이면 같은 좌표가 나온다 (시뮬레이션 타이머를 쓰지 않는다).
 *
 * 둘 다 입력을 바꾸지 않는 순수 함수다 (d3가 고치는 객체는 안에서 복사해 만든다). 그리기는 React + SVG가 한다.
 */
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { sankey, type SankeyLink, type SankeyNode } from 'd3-sankey';

export interface Size { width: number; height: number }

/* ───────── 흐름도 ───────── */

/** 흐름도 입력. `FlowSankey`(@ax/shared)를 그대로 넣을 수 있다. nodes는 흐름 순서(시작 → 구간 → 종료)여야 한다 */
export interface SankeyInput {
  nodes: readonly { id: string }[];
  links: readonly { source: string; target: string; count: number; backward?: boolean }[];
}
/** 노드 상자 (px) */
export interface SankeyBox { id: string; x0: number; x1: number; y0: number; y1: number; value: number; depth: number }
/** 띠: y0는 출발 쪽 가운데, y1은 도착 쪽 가운데, width는 굵기 */
export interface SankeyBand { source: string; target: string; value: number; width: number; y0: number; y1: number; path: string }
export interface SankeyResult {
  nodes: SankeyBox[];
  links: SankeyBand[];
  /** 배치에서 뺀 링크: 뒤로 가는 이동(순환이면 d3-sankey가 멈춘다) · 모르는 노드 · 자기 자신 (0건은 조용히 뺀다) */
  dropped: { source: string; target: string; value: number }[];
}
export interface SankeyOptions {
  /** 노드 상자 폭(px). 기본 12 */
  nodeWidth?: number;
  /** 같은 열 노드 사이 간격(px). 기본 12 */
  nodePadding?: number;
}

/** 띠 경로: 출발 (x0, y0) → 도착 (x1, y1), 조절점은 가운데 x (가로 흐름의 부드러운 S자) */
export function bandPath(x0: number, y0: number, x1: number, y1: number): string {
  const xm = (x0 + x1) / 2;
  return `M${x0},${y0}C${xm},${y0},${xm},${y1},${x1},${y1}`;
}

type SNode = { id: string };
type SLink = { value: number };

export function sankeyLayout(data: SankeyInput, size: Size, opts: SankeyOptions = {}): SankeyResult {
  const order = new Map(data.nodes.map((n, i) => [n.id, i]));
  const kept: { source: string; target: string; value: number }[] = [];
  const dropped: SankeyResult['dropped'] = [];
  for (const l of data.links) {
    if (!(l.count > 0)) continue;
    const s = order.get(l.source), t = order.get(l.target);
    const link = { source: l.source, target: l.target, value: l.count };
    if (s === undefined || t === undefined || l.backward || t <= s) dropped.push(link);
    else kept.push(link);
  }
  if (kept.length === 0) return { nodes: [], links: [], dropped };

  // 링크에 나온 노드만, 입력 순서대로 (외톨이 노드는 높이 0이라 그리지 않는다)
  const used = new Set(kept.flatMap((l) => [l.source, l.target]));
  const nodes: SankeyNode<SNode, SLink>[] = data.nodes.filter((n) => used.has(n.id)).map((n) => ({ id: n.id }));
  const links: SankeyLink<SNode, SLink>[] = kept.map((l) => ({ ...l }));
  const graph = sankey<SNode, SLink>()
    .nodeId((n) => n.id)
    .nodeWidth(opts.nodeWidth ?? 12)
    .nodePadding(opts.nodePadding ?? 12)
    .extent([[0, 0], [size.width, size.height]])({ nodes, links });

  const idOf = (n: SankeyNode<SNode, SLink> | string | number) => (typeof n === 'object' ? n.id : String(n));
  return {
    nodes: graph.nodes.map((n) => ({ id: n.id, x0: n.x0!, x1: n.x1!, y0: n.y0!, y1: n.y1!, value: n.value!, depth: n.depth! })),
    links: graph.links.map((l) => {
      const s = l.source as SankeyNode<SNode, SLink>, t = l.target as SankeyNode<SNode, SLink>;
      return { source: idOf(s), target: idOf(t), value: l.value, width: l.width!, y0: l.y0!, y1: l.y1!, path: bandPath(s.x1!, l.y0!, t.x0!, l.y1!) };
    }),
    dropped,
  };
}

/* ───────── 연결망 ───────── */

/** 시드 고정 난수 (mulberry32). 0 이상 1 미만 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ForceOptions {
  /** 반복 횟수. 기본 300 */
  iterations?: number;
  /** 노드끼리 밀어내는 힘(음수가 밀어냄). 기본 -240 */
  charge?: number;
  /** 링크 길이(px). 기본 90 */
  linkDistance?: number;
  /** 노드 반지름(겹치지 않게, px). 기본 18 */
  radius?: number;
  /** 가장자리 여백(px). 좌표는 [margin, 크기 − margin]으로 자른다. 기본 24 */
  margin?: number;
  /**
   * 시작 위치로 되돌리는 힘(0~1). 기본 0(없음). 0보다 크면 노드마다 자기 시작 위치(x · y)로 당기고, 가운데로 모으는 힘은 쓰지 않는다
   * — 공정 순서로 둔 시작 위치의 대략적인 모양을 유지하면서 링크로 조금씩 당긴다 (9-4 연결망).
   */
  anchor?: number;
}

type FNode = SimulationNodeDatum & { id: string };

/**
 * 힘 기반 배치. 링크의 weight(0~1, 예: |r|)가 클수록 세게 당긴다.
 * 시작 위치는 노드에 x · y가 있으면 그것, 없으면 시드 난수로 영역 안에 흩는다 (난수는 언제나 노드마다 두 번 뽑아
 * 시작 위치를 준 노드가 있어도 다른 노드의 난수가 밀리지 않는다). 타이머 없이 iterations번 계산한다 → 같은 입력 · 시드면 같은 좌표.
 * 결과는 입력 노드 순서대로.
 */
export function forceLayout(
  nodes: readonly { id: string; x?: number; y?: number }[],
  links: readonly { source: string; target: string; weight?: number }[],
  size: Size,
  seed: number,
  opts: ForceOptions = {},
): { id: string; x: number; y: number }[] {
  const margin = opts.margin ?? 24;
  const rand = seededRandom(seed);
  const sim: FNode[] = nodes.map((n) => {
    const rx = margin + rand() * Math.max(0, size.width - 2 * margin);
    const ry = margin + rand() * Math.max(0, size.height - 2 * margin);
    return { id: n.id, x: Number.isFinite(n.x) ? n.x! : rx, y: Number.isFinite(n.y) ? n.y! : ry };
  });
  const start = new Map(sim.map((p) => [p.id, { x: p.x!, y: p.y! }]));
  const anchor = Math.min(1, Math.max(0, opts.anchor ?? 0));
  const ids = new Set(sim.map((n) => n.id));
  const simLinks: (SimulationLinkDatum<FNode> & { weight: number })[] = links
    .filter((l) => ids.has(l.source) && ids.has(l.target) && l.source !== l.target)
    .map((l) => ({ source: l.source, target: l.target, weight: Math.min(1, Math.max(0, l.weight ?? 1)) }));

  const simulation = forceSimulation<FNode>(sim)
    .randomSource(rand)
    .force('link', forceLink<FNode, SimulationLinkDatum<FNode> & { weight: number }>(simLinks)
      .id((n) => n.id).distance(opts.linkDistance ?? 90).strength((l) => l.weight))
    .force('charge', forceManyBody<FNode>().strength(opts.charge ?? -240))
    .force('collide', forceCollide<FNode>(opts.radius ?? 18))
    .stop();
  if (anchor > 0) {
    simulation
      .force('x', forceX<FNode>((p) => start.get(p.id)!.x).strength(anchor))
      .force('y', forceY<FNode>((p) => start.get(p.id)!.y).strength(anchor));
  } else {
    simulation.force('center', forceCenter<FNode>(size.width / 2, size.height / 2));
  }
  const n = opts.iterations ?? 300;
  for (let i = 0; i < n; i++) simulation.tick();

  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  return sim.map((p) => ({
    id: p.id,
    x: clamp(p.x ?? 0, margin, size.width - margin),
    y: clamp(p.y ?? 0, margin, size.height - margin),
  }));
}
