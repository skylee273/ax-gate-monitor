/**
 * 흐름도 카드의 표시 계산 (순수 함수). 값은 서버 응답(FlowSankey · FlowTimeline)의 집계 건수만 쓴다 — 고객 단위 식별자는 다루지 않는다.
 *
 * - 재생 누적: 흐름 이력은 시 단위라, 재생 헤드 시각까지 "시작한 시"의 건수를 더한다 (진행 중인 시는 통째로).
 * - 띠 색: 도착 구간의 범위 안 최악 등급 — 주의 · 정체만 색, 나머지는 회색.
 * - 하이라이트: 노드면 들어오고 나가는 띠, 띠면 그 띠 하나 (양끝 노드 포함). 나머지는 흐리게.
 * - 단계적 펼침: 0 전체 → 1 띠를 판매형태별(또는 인도장별)로 쪼갠 조각 → 2 고른 조각의 시간대별 막대. 집계까지만 (빌번호 목록 없음).
 */
import { GATES, parseDbTime, type FlowBy, type FlowSankey, type FlowSankeyLink, type FlowTimeline, type Level } from '@ax/shared';

const HOUR_MS = 3_600_000;
export const linkKey = (source: string, target: string) => `${source}>${target}`;

/* ───── 재생 누적 ───── */

/** 그날 0시부터 시각 t 전에 시작한 시의 수 (t가 정각이면 그 시는 아직 시작 전으로 본다) */
export function cutHourCount(date: string, t: number): number {
  return Math.max(0, Math.ceil((t - parseDbTime(date)) / HOUR_MS));
}

/**
 * 재생 중 누적: 시(hour) < cut인 시별 건수만 더한다 (cut = cutHourCount). null이면 그대로 돌려준다.
 * 시별 분포(byHour)가 없는 링크는 나눌 수 없으므로 그대로 둔다. 0건이 된 링크 · 노드는 뺀다.
 */
export function cumulativeSankey(s: FlowSankey, cut: number | null): FlowSankey {
  if (cut == null) return s;
  const links: FlowSankeyLink[] = [];
  for (const l of s.links) {
    if (!l.byHour) {
      links.push(l);
      continue;
    }
    const byHour = l.byHour.filter((h) => h.hour < cut);
    const count = byHour.reduce((a, h) => a + h.count, 0);
    if (count <= 0) continue;
    const next: FlowSankeyLink = { ...l, count, byHour };
    if (l.breakdown) {
      const b: Record<string, number> = {};
      for (const h of byHour) for (const [k, v] of Object.entries(h.breakdown ?? {})) b[k] = (b[k] ?? 0) + v;
      next.breakdown = b;
    }
    links.push(next);
  }
  const used = new Set(links.flatMap((l) => [l.source, l.target]));
  return { ...s, hours: s.hours.filter((h) => h < cut), nodes: s.nodes.filter((n) => used.has(n.id)), links };
}

/* ───── 띠 색 ───── */

const RANK: Record<Level, number> = { ok: 0, warn: 1, jam: 2 };

/** 구간의 [from, to) 안 10분 칸 등급 중 가장 나쁜 것. 기록이 없거나 구간이 아니면(종료 상태) null */
export function worstLevel(tl: FlowTimeline | null, id: string, from: number, to: number): Level | null {
  if (!tl) return null;
  let worst: Level | null = null;
  for (const p of tl.points) {
    if (p.t < from || p.t >= to) continue;
    const it = p.items.find((i) => i.id === id);
    if (it && (worst === null || RANK[it.level] > RANK[worst])) worst = it.level;
  }
  return worst;
}

/** 띠 색조: 주의 · 정체만, 나머지는 회색(null) */
export const bandTone = (lv: Level | null): 'warn' | 'jam' | null => (lv === 'warn' || lv === 'jam' ? lv : null);

/* ───── 하이라이트 ───── */

export type SankeyFocus = { node: string } | { link: [string, string] } | null;

/** 진하게 할 띠(linkKey) · 노드. 초점이 없거나 그림에 맞는 띠가 없으면 null (아무것도 흐리지 않음) */
export function sankeyHighlight(
  links: readonly { source: string; target: string }[],
  focus: SankeyFocus,
): { links: Set<string>; nodes: Set<string> } | null {
  if (!focus) return null;
  const hit = 'node' in focus
    ? links.filter((l) => l.source === focus.node || l.target === focus.node)
    : links.filter((l) => l.source === focus.link[0] && l.target === focus.link[1]);
  if (!hit.length) return null;
  return { links: new Set(hit.map((l) => linkKey(l.source, l.target))), nodes: new Set(hit.flatMap((l) => [l.source, l.target])) };
}

/* ───── 단계적 펼침 ───── */

export interface Drill {
  /** 쪼개는 기준 (판매형태 · 인도장 토글) */
  by: FlowBy;
  /** 1단계: 펼친 띠 [출발, 도착] */
  link: [string, string] | null;
  /** 2단계: 고른 조각 키 */
  part: string | null;
}
export const INITIAL_DRILL: Drill = { by: 'saleType', link: null, part: null };

export type DrillAction =
  | { type: 'open'; source: string; target: string }
  | { type: 'part'; key: string }
  | { type: 'by'; by: FlowBy }
  | { type: 'back'; depth: 0 | 1 };

export function drillReduce(d: Drill, a: DrillAction): Drill {
  switch (a.type) {
    case 'open':
      if (d.link && d.link[0] === a.source && d.link[1] === a.target && d.part === null) return d;
      return { ...d, link: [a.source, a.target], part: null };
    case 'part':
      if (!d.link) return d;
      return { ...d, part: d.part === a.key ? null : a.key };
    case 'by':
      return d.by === a.by ? d : { ...d, by: a.by, part: null };
    case 'back':
      if (a.depth === 0) return d.link || d.part ? { ...d, link: null, part: null } : d;
      return d.part ? { ...d, part: null } : d;
  }
}

export interface Piece { key: string; label: string; count: number; share: number }

/** 조각 이름: 판매형태는 그대로, 인도장은 이름 (모름은 '… 모름') */
export function pieceLabel(by: FlowBy, key: string): string {
  if (key === 'unknown') return by === 'gate' ? '인도장 모름' : '판매형태 모름';
  if (by === 'gate') return (GATES as Record<string, string>)[key] ?? key;
  return key;
}

/** 띠의 판매형태 · 인도장별 조각 (많은 순, 같으면 키 순). share = 조각 ÷ 조각 합 */
export function pieces(link: Pick<FlowSankeyLink, 'breakdown' | 'count'>, by: FlowBy): Piece[] {
  const entries = Object.entries(link.breakdown ?? {}).filter(([, v]) => v > 0);
  const total = entries.reduce((a, [, v]) => a + v, 0);
  return entries
    .sort(([ka, a], [kb, b]) => b - a || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([key, count]) => ({ key, label: pieceLabel(by, key), count, share: total ? count / total : 0 }));
}

/** 펼침 상태를 지금 자료에 맞춘다: 띠가 없어지면 전체로, 조각이 없어지면 띠까지 */
export function resolveDrill(d: Pick<Drill, 'link' | 'part'> & { by: FlowBy }, s: FlowSankey | null): { link: FlowSankeyLink | null; part: Piece | null } {
  const link = d.link && s ? s.links.find((l) => !l.backward && l.source === d.link![0] && l.target === d.link![1]) ?? null : null;
  if (!link) return { link: null, part: null };
  const part = d.part ? pieces(link, d.by).find((p) => p.key === d.part) ?? null : null;
  return { link, part };
}

/** 빵 부스러기 글자: 전체 › 출발 → 도착 › 조각 */
export function crumbs(r: { link: FlowSankeyLink | null; part: Piece | null }, s: FlowSankey | null): string[] {
  if (!r.link) return ['전체'];
  const name = (id: string) => s?.nodes.find((n) => n.id === id)?.name ?? id;
  const out = ['전체', `${name(r.link.source)} → ${name(r.link.target)}`];
  if (r.part) out.push(r.part.label);
  return out;
}

/**
 * 띠가 갈라지는 자리. counts 비율대로 높이 height를 나눈 굵기 w,
 * 붙어 있을 때 가운데 joined(top부터 차례로), 갈라졌을 때 가운데 split(조각 사이 gap, 전체 가운데 맞춤).
 */
export function splitLayout(counts: readonly number[], top: number, height: number, gap: number): { w: number; joined: number; split: number }[] {
  const total = counts.reduce((a, c) => a + c, 0);
  if (!(total > 0)) return [];
  const n = counts.length;
  let y = top;
  return counts.map((c, i) => {
    const w = (c / total) * height;
    const joined = y + w / 2;
    y += w;
    return { w, joined, split: joined + i * gap - ((n - 1) * gap) / 2 };
  });
}

/** 고른 조각(없으면 띠 전체)의 시별 건수. 범위의 시마다 하나 (없으면 0) */
export function hourBars(link: Pick<FlowSankeyLink, 'byHour'>, part: string | null, hours: readonly number[]): { hour: number; count: number }[] {
  const by = new Map((link.byHour ?? []).map((h) => [h.hour, h]));
  return hours.map((hour) => {
    const h = by.get(hour);
    return { hour, count: !h ? 0 : part === null ? h.count : h.breakdown?.[part] ?? 0 };
  });
}

/* ───── 노드 이름 자리 (9-5: 이웃 열의 이름끼리 겹치지 않게) ───── */

/** 글자 폭 어림 (11px 글꼴): 한글 10.5px, 그 밖 6.2px */
export const textWidth = (text: string) => [...text].reduce((w, ch) => w + (/[ᄀ-ᇿ㄰-㆏가-힣]/.test(ch) ? 10.5 : 6.2), 0);

export type LabelSpot = { x: number; y: number; anchor: 'start' | 'end' };
type NodeRect = { id: string; x0: number; x1: number; y0: number; y1: number; text: string };

const LABEL_H = 13;
/** 후보: [쪽, 세로 밀기] — 오른쪽 가운데 → 왼쪽 가운데 → 오른쪽 위/아래 → 왼쪽 위/아래 → 두 칸 */
const NODE_LABEL_CANDIDATES: [1 | -1, number][] = [[1, 0], [-1, 0], [1, -14], [1, 14], [-1, -14], [-1, 14], [1, -28], [1, 28], [-1, -28], [-1, 28]];

/**
 * 노드 이름 자리 고르기 (욕심쟁이): 왼쪽 열부터, 후보 중 그림 안에 들고 이미 놓은 이름 · 다른 노드 막대와 겹치지 않는 첫 자리.
 * 없으면 겹치는 넓이가 가장 작은 자리. y는 글자 가운데. pad = 노드와 글자 사이.
 */
export function placeNodeLabels(nodes: readonly NodeRect[], size: { width: number; height: number }, pad: number): Map<string, LabelSpot> {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const rects = nodes.map((n) => ({ x: n.x0, y: n.y0, w: n.x1 - n.x0, h: Math.max(1, n.y1 - n.y0) }));
  const area = (p: { x: number; y: number; w: number; h: number }, q: { x: number; y: number; w: number; h: number }) => {
    const ox = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x), oy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    return ox > 0 && oy > 0 ? ox * oy : 0;
  };
  const out = new Map<string, LabelSpot>();
  const order = [...nodes].sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
  for (const n of order) {
    const w = textWidth(n.text);
    const cy = (n.y0 + n.y1) / 2;
    let best: { s: LabelSpot; box: typeof placed[number]; cost: number } | null = null;
    for (const [side, dy] of NODE_LABEL_CANDIDATES) {
      const y = cy + dy;
      const box = { x: side > 0 ? n.x1 + pad : n.x0 - pad - w, y: y - LABEL_H / 2, w, h: LABEL_H };
      const outside = box.x < 0 || box.x + w > size.width || box.y < 0 || box.y + LABEL_H > size.height;
      const cost = (outside ? 1e6 : 0) + placed.reduce((s, q) => s + area(box, q), 0) + rects.reduce((s, q) => s + area(box, q), 0) + Math.abs(dy) * 0.01;
      if (!best || cost < best.cost) best = { s: { x: side > 0 ? n.x1 + pad : n.x0 - pad, y, anchor: side > 0 ? 'start' : 'end' }, box, cost };
      if (cost < 1) break;
    }
    out.set(n.id, best!.s);
    placed.push(best!.box);
  }
  return out;
}
