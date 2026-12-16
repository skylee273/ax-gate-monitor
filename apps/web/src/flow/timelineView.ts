/**
 * 흐름 탭 타임라인 · 히트맵 카드의 표시 계산 (순수 함수). 값은 서버 응답(FlowTimeline · FlowNetwork) 그대로 쓰고 다시 계산하지 않는다.
 * 고객 단위 식별자는 다루지 않는다 (응답에도 없다).
 */
import {
  CLUSTERS, kstHm, LEVEL_LABEL, type ClusterId, type FlowNetwork, type FlowTimeline, type FlowTimelinePoint,
} from '@ax/shared';
import { dayWindow, STEP_MS, type Span } from './selection';

export type TimelineItem = FlowTimelinePoint['items'][number];

/** 축(06:00 ~ 24:00)의 10분 칸 시작 시각들 */
export function axisSlots(date: string): number[] {
  const w = dayWindow(date);
  const out: number[] = [];
  for (let t = w.from; t < w.to; t += STEP_MS) out.push(t);
  return out;
}

export interface HeatRow { id: ClusterId; name: string; cells: (TimelineItem | null)[] }

/** 히트맵: 구간(CLUSTERS 순서 = 처리 단계 순서) × 10분 칸. 기록 없는 칸은 null, 축 밖 기록은 뺀다 */
export function heatRows(tl: FlowTimeline): { slots: number[]; rows: HeatRow[] } {
  const slots = axisSlots(tl.date);
  const idx = new Map(slots.map((t, i) => [t, i]));
  const rows: HeatRow[] = CLUSTERS.map((c) => ({ id: c.id, name: c.name, cells: slots.map(() => null) }));
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  for (const p of tl.points) {
    const i = idx.get(p.t);
    if (i === undefined) continue;
    for (const it of p.items) {
      const r = rowOf.get(it.id);
      if (r) r.cells[i] = it;
    }
  }
  return { slots, rows };
}

/** 스파크: 칸마다 정체 · 주의 구간 수 (축 안 기록만) */
export function sparkOf(tl: FlowTimeline): { t: number; jam: number; warn: number }[] {
  const w = dayWindow(tl.date);
  return tl.points
    .filter((p) => p.t >= w.from && p.t < w.to)
    .map((p) => ({ t: p.t, jam: p.items.filter((i) => i.level === 'jam').length, warn: p.items.filter((i) => i.level === 'warn').length }));
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 시각 → x (축 너비 width) */
export const xOf = (t: number, w: Span, width: number) => ((t - w.from) / (w.to - w.from)) * width;
/** x → 시각 (축 밖은 양끝으로) */
export function tOf(x: number, w: Span, width: number): number {
  const k = Math.min(1, Math.max(0, x / width));
  return w.from + k * (w.to - w.from);
}

/**
 * 구간 수 영역 경로 (계단식, 칸 끝까지). 높이 height, 값 max가 맨 위.
 * 기록이 없는 칸은 바닥으로 내린다 (0으로 보이지만 선이 끊기므로 구분된다 — 없는 칸은 히트맵에서 빈칸)
 */
export function sparkPath(pts: { t: number; v: number }[], w: Span, width: number, height: number, max: number): string {
  if (!pts.length) return '';
  const y = (v: number) => r1(height - (max > 0 ? (v / max) * height : 0));
  let prevEnd = r1(xOf(pts[0].t, w, width));
  let d = `M${prevEnd},${height}`;
  for (const p of pts) {
    const x = r1(xOf(p.t, w, width));
    const x2 = r1(xOf(Math.min(p.t + STEP_MS, w.to), w, width));
    if (x > prevEnd) d += `L${prevEnd},${height}L${x},${height}`;
    d += `L${x},${y(p.v)}L${x2},${y(p.v)}`;
    prevEnd = x2;
  }
  return `${d}L${prevEnd},${height}Z`;
}

/** 시각이 범위 [시작, 끝) 안인가. 범위가 없으면 언제나 안 */
export const inSpan = (t: number, range: [number, number] | null) => !range || (t >= range[0] && t < range[1]);

/** 히트맵 칸 툴팁 */
export function heatCellText(name: string, t: number, it: TimelineItem | null): string {
  if (!it) return `${name} ${kstHm(t)} · 기록 없음`;
  return `${name} ${kstHm(t)} · SLA 대비 ${Math.round(it.ratio * 100)}% · ${LEVEL_LABEL[it.level]} · ${it.count.toLocaleString('ko-KR')}건`;
}

/**
 * 연결망 선의 관계. 상관이 양이면 "함께 막힘", 음이면 "반대로 움직임" — 둘 다 추정 연관이고 인과가 아니다.
 * (API는 |r| ≥ minR인 쌍을 음의 상관까지 준다. 음의 상관을 "함께 막힘"으로 부르지 않는다)
 */
export function networkRelation(r: number): { kind: 'together' | 'opposite'; label: string } {
  return r < 0 ? { kind: 'opposite', label: '반대로 움직임' } : { kind: 'together', label: '함께 막힘' };
}

/** 연결망 요약: 관계별 선 수와 표본(10분 칸) 수 */
export function networkSummary(net: Pick<FlowNetwork, 'samples' | 'links'>): { together: number; opposite: number; samples: number } {
  const opposite = net.links.filter((l) => l.r < 0).length;
  return { together: net.links.length - opposite, opposite, samples: net.samples };
}
