/**
 * 흐름 탭 연결망 카드(9-4)의 표시 계산 (순수 함수). 상관 · 시차는 서버 응답(FlowNetwork) 그대로 쓰고 다시 계산하지 않는다.
 * 선은 추정 연관이다 — 양(r > 0)은 "함께 막힘", 음(r < 0)은 "반대로 움직임". 어느 쪽도 원인이 아니다.
 * 고객 단위 식별자는 다루지 않는다 (건수 · 비율 · 등급만).
 */
import { CLUSTER_BY_ID, CLUSTERS, kstHm, type ClusterId, type FlowNetwork, type FlowNetworkLink, type FlowTimeline, type Level } from '@ax/shared';
import type { TipInput } from '../components/tooltipModel';
import type { Size } from './layout';
import { snapDown } from './selection';
import { networkRelation, type TimelineItem } from './timelineView';

type Pt = { x: number; y: number };
const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 공정 순서 시작 위치: 처리 단계(stage 0~3)를 왼쪽 → 오른쪽 열로, 한 열 안에서는 공항 지도의 북쪽(y 작은 것)부터 위 → 아래.
 * 열 안 칸 가운데에 둔다. 같은 y면 CLUSTERS 순서.
 */
export function seedPositions(size: Size, margin: number): Record<ClusterId, Pt> {
  const stages = [...new Set(CLUSTERS.map((c) => c.stage))].sort((a, b) => a - b);
  const iw = Math.max(0, size.width - 2 * margin), ih = Math.max(0, size.height - 2 * margin);
  const out = {} as Record<ClusterId, Pt>;
  stages.forEach((st, si) => {
    const col = CLUSTERS.filter((c) => c.stage === st).sort((a, b) => a.y - b.y);
    const x = margin + (stages.length > 1 ? (si * iw) / (stages.length - 1) : iw / 2);
    col.forEach((c, k) => {
      out[c.id] = { x, y: margin + ((k + 0.5) * ih) / col.length };
    });
  });
  return out;
}

/** 노드 반지름: 최소 rMin ~ 최대 rMax, 건수의 제곱근 눈금(넓이가 건수에 비례). 값이 없으면 최소 */
export function nodeRadius(v: number | null, max: number, rMin = 8, rMax = 22): number {
  if (v == null || !Number.isFinite(v) || !(max > 0)) return rMin;
  return rMin + (rMax - rMin) * Math.sqrt(Math.min(1, Math.max(0, v / max)));
}

/** 선 굵기: 기준 |r| = minR에서 wMin, |r| = 1에서 wMax (소수 첫째 자리) */
export function edgeWidth(r: number, minR: number, wMin = 1.5, wMax = 6): number {
  const t = minR >= 1 ? 1 : Math.min(1, Math.max(0, (Math.abs(r) - minR) / (1 - minR)));
  return r1(wMin + (wMax - wMin) * t);
}

/** 선 끝: 앞 노드 둘레에서 시작해 뒤 노드 둘레 − 화살표 틈에서 끝난다. 그릴 길이가 없으면 null */
export function edgeEnds(a: Pt, b: Pt, ra: number, rb: number, gap: number): { x1: number; y1: number; x2: number; y2: number } | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d <= ra + rb + gap) return null;
  const ux = dx / d, uy = dy / d;
  return { x1: a.x + ux * ra, y1: a.y + uy * ra, x2: b.x - ux * (rb + gap), y2: b.y - uy * (rb + gap) };
}

const lagText = (lagMin: number) => (lagMin ? `${lagMin}분 뒤` : '같은 때');

/** 선 라벨: "r 0.82 · 20분 뒤" */
export const edgeLabel = (l: Pick<FlowNetworkLink, 'r' | 'lagMin'>) => `r ${l.r.toFixed(2)} · ${lagText(l.lagMin)}`;

/** 초점(호버 · 선택) 구간과 선으로 이어진 구간 + 자기 자신. 초점이 없으면 null(전부 진하게) */
export function neighborsOf(links: readonly Pick<FlowNetworkLink, 'source' | 'target'>[], focus: ClusterId | null): Set<ClusterId> | null {
  if (!focus) return null;
  const out = new Set<ClusterId>([focus]);
  for (const l of links) {
    if (l.source === focus) out.add(l.target);
    if (l.target === focus) out.add(l.source);
  }
  return out;
}

/** 타임라인 칸 찾기 표 (칸 시작 시각 → 구간별 기록) */
export function timelineIndex(tl: FlowTimeline | null): Map<number, Map<ClusterId, TimelineItem>> | null {
  if (!tl) return null;
  return new Map(tl.points.map((p) => [p.t, new Map(p.items.map((i) => [i.id, i]))]));
}

/** 재생 시각이 든 10분 칸의 구간별 기록. 기록이 없으면 null */
export function nodeStateAt(idx: Map<number, Map<ClusterId, TimelineItem>> | null, t: number): Map<ClusterId, TimelineItem | null> {
  const slot = idx?.get(snapDown(t));
  return new Map(CLUSTERS.map((c) => [c.id, slot?.get(c.id) ?? null]));
}

/** 크기 눈금의 최대 건수: 그날 타임라인 전체의 최대(재생 · 범위로 눈금이 흔들리지 않게), 없으면 범위 평균의 최대 */
export function countMax(tl: FlowTimeline | null, nodes: readonly { avgCount: number | null }[]): number {
  let m = 0;
  if (tl) for (const p of tl.points) for (const i of p.items) if (Number.isFinite(i.count)) m = Math.max(m, i.count);
  if (m > 0) return m;
  for (const n of nodes) if (n.avgCount != null && Number.isFinite(n.avgCount)) m = Math.max(m, n.avgCount);
  return m;
}

/** 카드 머리: API 문구(추정 연관 · 인과 아님) · 표본 칸 수 · 기준 */
export function networkHead(n: Pick<FlowNetwork, 'label' | 'samples' | 'params'>): { label: string; samples: string; criteria: string } {
  const p = n.params;
  return {
    label: n.label,
    samples: `표본 ${n.samples.toLocaleString('ko-KR')}칸(${p.stepMin}분)`,
    criteria: `기준 |r| ≥ ${p.minR} · 시차 ≤ ${p.maxLagMin}분 · 표본 ≥ ${p.minSamples}칸`,
  };
}

/** 선이 없을 때 문구 (있으면 null) */
export function networkEmptyText(n: Pick<FlowNetwork, 'links' | 'samples' | 'params'>): string | null {
  if (n.links.length) return null;
  const short = n.samples < n.params.minSamples ? ` (표본 ${n.samples}칸 < ${n.params.minSamples}칸 — 범위를 넓혀 보세요)` : '';
  return `기준을 넘는 연관 없음${short}`;
}

/** 선 툴팁 (공용 E15): 관계 · r · 시차 · 표본 · 추정 칩 · 인과 아님 */
export function edgeTip(l: FlowNetworkLink): TipInput {
  const rel = networkRelation(l.r);
  return {
    title: `${CLUSTER_BY_ID[l.source].name} → ${CLUSTER_BY_ID[l.target].name} · ${rel.label}`,
    value: l.r,
    format: (v) => `r ${v.toFixed(2)}`,
    estimate: true,
    notes: [
      `${lagText(l.lagMin)} · 표본 ${l.n}칸(10분)`,
      `추정 연관 — 인과 아님 (${rel.kind === 'opposite' ? '한쪽이 오를 때 다른 쪽이 내림' : '함께 오르내림'})`,
    ],
  };
}

/** 노드 툴팁 (공용 E15): 그 시각 칸의 건수 · 범위 평균 대비 · 등급 · SLA 대비 */
export function nodeTip(
  name: string, item: { count: number; ratio: number; level: Level } | null, avgCount: number | null, t: number, degree: number,
): TipInput {
  return {
    title: name,
    value: item ? item.count : null,
    unit: '건',
    base: { label: '범위 평균', value: avgCount },
    level: item?.level ?? null,
    notes: [
      `${kstHm(snapDown(t))} 칸 · ${item ? `SLA 대비 ${Math.round(item.ratio * 100)}%` : '기록 없음'}`,
      degree ? `연결선 ${degree}개` : '연결선 없음',
    ],
  };
}

/** 끌어 놓은 자리를 여백 안으로 */
export function clampPoint(p: Pt, size: Size, margin: number): Pt {
  const c = (v: number, hi: number) => Math.min(Math.max(v, margin), Math.max(margin, hi - margin));
  return { x: c(p.x, size.width), y: c(p.y, size.height) };
}

/** 누른 뒤 이만큼(px) 움직이면 끌기 */
export const DRAG_PX = 4;
export const isDrag = (dx: number, dy: number) => Math.hypot(dx, dy) >= DRAG_PX;

/* ───────── 선 굽힘 · 라벨 자리 (9-5: 선이 다른 원 위를 지나거나 라벨끼리 겹치지 않게) ───────── */

export type Circle = Pt & { r: number };
export type Box = { x: number; y: number; w: number; h: number };

/** 점 p에서 선분 ab까지의 거리 d와 가장 가까운 점의 매개변수 t(0~1) */
export function segDistance(p: Pt, a: Pt, b: Pt): { d: number; t: number } {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return { d: Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)), t };
}

/**
 * 곧은 선 ab가 다른 원(obstacles, 양 끝 원 제외) 둘레 + pad 안으로 지나면, 원 반대쪽으로 휘는 2차 곡선의 제어점. 안 지나면 null.
 * 2차 곡선은 매개변수 t에서 제어점 쪽으로 2t(1−t)·k만큼 밀리므로, 가장 깊이 파고든 원(파고든 깊이 need = r + pad − d)에서
 * 밀어야 할 거리 need를 맞추는 k = need ÷ (2t(1−t))를 쓴다 (k는 maxK까지). 선 양 끝 10% 안은 끝 원과 붙어 있으니 보지 않는다.
 */
export function bendControl(a: Pt, b: Pt, obstacles: readonly Circle[], pad = 6, maxK = 140): Pt | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!len) return null;
  const nx = -dy / len, ny = dx / len; // 왼쪽 법선
  let best: { k: number; side: number } | null = null;
  for (const o of obstacles) {
    const { d, t } = segDistance(o, a, b);
    if (t <= 0.1 || t >= 0.9) continue;
    const need = o.r + pad - d;
    if (need <= 0) continue;
    const k = Math.min(maxK, need / (2 * t * (1 - t)));
    // 원이 법선 쪽(+)이면 반대(−)로 민다. 선 위에 딱 걸치면 + 쪽으로
    const side = (o.x - a.x) * nx + (o.y - a.y) * ny > 0 ? -1 : 1;
    if (!best || k > best.k) best = { k, side };
  }
  if (!best) return null;
  return { x: r1((a.x + b.x) / 2 + best.side * best.k * nx), y: r1((a.y + b.y) / 2 + best.side * best.k * ny) };
}

/** 2차 곡선 위의 점 (t = 0 → a, 1 → b) */
export function quadAt(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

/**
 * 휜 선의 끝: 앞 원 둘레(제어점 쪽)에서 시작해 뒤 원 둘레 − 화살표 틈에서 끝난다. 두 원이 겹치면 null.
 * 제어점이 없으면 곧은 선(edgeEnds와 같은 끝)이고 c는 두 끝의 가운데.
 */
export function curvedEnds(a: Pt, b: Pt, ra: number, rb: number, gap: number, ctrl: Pt | null): { x1: number; y1: number; x2: number; y2: number; c: Pt } | null {
  const e = edgeEnds(a, b, ra, rb, gap);
  if (!e) return null;
  if (!ctrl) return { ...e, c: { x: (e.x1 + e.x2) / 2, y: (e.y1 + e.y2) / 2 } };
  const u = (p: Pt, q: Pt) => {
    const d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    return { x: (q.x - p.x) / d, y: (q.y - p.y) / d };
  };
  const ua = u(a, ctrl), ub = u(b, ctrl);
  return { x1: a.x + ua.x * ra, y1: a.y + ua.y * ra, x2: b.x + ub.x * (rb + gap), y2: b.y + ub.y * (rb + gap), c: ctrl };
}

/** 선 경로 (곧은 선 또는 2차 곡선) */
export const edgePath = (e: { x1: number; y1: number; x2: number; y2: number }, ctrl: Pt | null) =>
  ctrl ? `M${r1(e.x1)},${r1(e.y1)}Q${ctrl.x},${ctrl.y} ${r1(e.x2)},${r1(e.y2)}` : `M${r1(e.x1)},${r1(e.y1)}L${r1(e.x2)},${r1(e.y2)}`;

/** 라벨 글자 상자 크기 어림 (9.5px 고정폭: 영숫자 · 기호 5.8px, 한글은 고정폭 글꼴에 없어 대체 글꼴로 9.5px) */
export const labelBox = (text: string) => ({
  w: Math.ceil([...text].reduce((w, ch) => w + (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/.test(ch) ? 9.5 : 5.8), 0)) + 4,
  h: 12,
});

const overlap = (p: Box, q: Box) => {
  const ox = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
  const oy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
};
const circleBox = (c: Circle): Box => ({ x: c.x - c.r, y: c.y - c.r, w: 2 * c.r, h: 2 * c.r });

/** 라벨 후보 자리: 선 위 t(가운데부터 바깥으로) × 선 위(−) · 아래(+) */
const LABEL_TS = [0.5, 0.38, 0.62, 0.28, 0.72];
const LABEL_DY = [-8, 9];
/** 그림 밖 후보를 안으로 민 거리 1px당 벌점 (겹침 넓이 px²와 견줌) */
const CLAMP_COST = 5;
const clampTo = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * 선 라벨 자리 고르기 (욕심쟁이): 강한 선(|r| 큰 것)부터, 후보 자리 중 이미 놓은 라벨 · 원 · 원 이름 상자와 겹치지 않고
 * 그림 안(size)에 드는 첫 자리. 없으면 겹치는 넓이가 가장 작은 자리. 결과는 라벨 가운데 (key → 점).
 */
export function placeEdgeLabels(
  edges: readonly { key: string; text: string; strength: number; a: Pt; c: Pt; b: Pt }[],
  blockers: readonly Box[],
  size: Size,
): Map<string, Pt> {
  const placed: Box[] = [];
  const out = new Map<string, Pt>();
  const order = [...edges].sort((p, q) => q.strength - p.strength || (p.key < q.key ? -1 : 1));
  for (const e of order) {
    const { w, h } = labelBox(e.text);
    let best: { p: Pt; cost: number } | null = null;
    for (const t of LABEL_TS) {
      const m = quadAt(e.a, e.c, e.b, t);
      for (const dy of LABEL_DY) {
        // 그림 밖으로 나가면 안으로 밀어 넣고, 민 거리만큼 벌점(px당 CLAMP_COST) — 밀지 않아도 되는 빈 자리가 있으면 그쪽이 이긴다
        const want = { x: m.x, y: m.y + dy };
        const p = { x: r1(clampTo(want.x, w / 2, size.width - w / 2)), y: r1(clampTo(want.y, h / 2, size.height - h / 2)) };
        const box = { x: p.x - w / 2, y: p.y - h / 2, w, h };
        const pushed = Math.abs(p.x - want.x) + Math.abs(p.y - want.y);
        const cost = (pushed > 0.05 ? pushed * CLAMP_COST : 0) + [...placed, ...blockers].reduce((s, q) => s + overlap(box, q), 0);
        if (!best || cost < best.cost) best = { p, cost };
        if (cost === 0) break;
      }
      if (best?.cost === 0) break;
    }
    out.set(e.key, best!.p);
    placed.push({ x: best!.p.x - w / 2, y: best!.p.y - h / 2, w, h });
  }
  return out;
}

/**
 * 원과 원 이름(원 아래 10.5px 글자, 글자당 10.5px)이 차지하는 상자 — 라벨이 피할 곳.
 * 원 크기는 재생 중 rMin ~ c.r 사이에서 바뀌므로 이름 상자는 가장 작을 때의 자리(원 아래 rMin + 2)부터 가장 클 때의 글자 끝까지 덮는다.
 */
export function nodeBoxes(c: Circle, name: string, rMin = 8): Box[] {
  const w = name.length * 10.5;
  return [circleBox(c), { x: c.x - w / 2, y: c.y + rMin + 2, w, h: c.r - rMin + 13 }];
}
