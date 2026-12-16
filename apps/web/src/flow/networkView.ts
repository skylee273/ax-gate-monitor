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
