/**
 * 흐름 분석 계산 (phase 9 step 0): 타임라인 · 흐름도(Sankey) 합치기 · 연결망(시차 상관).
 * 모두 I/O 없는 순수 함수다. 입력은 이력 기록과 조건, 출력은 응답 값. 시각은 기록의 t만 쓴다.
 *
 * 흐름 · 연결망은 건수와 비율만 다룬다 (빌번호 · 고객번호 없음).
 * 연결망의 상관 · 시차는 추정 연관이다 — 인과가 아니다 (FLOW_NETWORK_LABEL).
 */
import {
  CLUSTERS, FLOW_NETWORK_LABEL, FLOW_STEP_MIN, flowNodeIndex, flowNodeName, kstDayStart, parseDbTime,
  type ClusterId, type FlowBy, type FlowNetwork, type FlowNetworkLink, type FlowNodeId, type FlowSankey, type FlowSankeyLink,
  type FlowTimeline, type FlowTimelinePoint, type Level,
} from '@ax/shared';
import type { HistoryRecord } from '../history.js';

type ClustersRecord = Extract<HistoryRecord, { kind: 'clusters' }>;
type FlowsRecord = Extract<HistoryRecord, { kind: 'flows' }>;

const MIN_MS = 60_000;
const STEP_MS = FLOW_STEP_MIN * MIN_MS;
const DAY_MIN = 24 * 60;

/** 'HH:MM'(00:00 ~ 24:00) → 하루 안 분. 형식이 틀리면 null */
export function parseHm(s: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (mi > 59 || h > 24 || (h === 24 && mi !== 0)) return null;
  return h * 60 + mi;
}
/** 하루 안 분 → 'HH:MM' */
export const formatHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/* ───────── 타임라인 ───────── */

/**
 * 그날(date, YYYYMMDD)의 clusters 기록 → 10분 칸 시계열.
 * 칸 시작 시각(t)으로 맞추고, 같은 칸에 여러 건이면 나중에 쓴 것. 다른 날 · 다른 종류의 기록은 뺀다.
 * 기록이 없는 칸(수집 이상)은 채우지 않는다.
 */
export function timelineOf(date: string, records: readonly HistoryRecord[]): FlowTimeline {
  const day0 = parseDbTime(date);
  const bySlot = new Map<number, ClustersRecord>();
  for (const r of [...records].sort((a, b) => a.t - b.t)) {
    if (r.kind !== 'clusters' || kstDayStart(r.t) !== day0 || !Array.isArray(r.items)) continue;
    bySlot.set(Math.floor(r.t / STEP_MS) * STEP_MS, r);
  }
  const points: FlowTimelinePoint[] = [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, r]) => ({ t, items: r.items.map(({ id, count, ratio, level, voc1h }) => ({ id, count, ratio, level, voc1h })) }));
  return { date, stepMin: FLOW_STEP_MIN, points };
}

/* ───────── 시차 상관 ───────── */

/** 두 수열의 피어슨 상관. 짝이 2개 미만이거나 한쪽 분산이 0이면 null */
function pearson(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/**
 * 시차 상관: 시차 k = 0 ~ maxLag(칸)마다 (a[i], b[i + k]) 짝의 피어슨 상관을 구해 크기(|r|)가 가장 큰 것을 준다.
 * b가 a보다 k칸 늦게 따라오면 k에서 크다. 빈 칸(null)이 낀 짝은 뺀다. 같은 크기면 짧은 시차.
 * 어느 시차에서도 정할 수 없으면(짝 2개 미만 · 상수열) null.
 */
export function laggedCorrelation(
  a: readonly (number | null)[], b: readonly (number | null)[], maxLag: number,
): { r: number; lag: number; n: number } | null {
  let best: { r: number; lag: number; n: number } | null = null;
  for (let k = 0; k <= maxLag; k++) {
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i + k < b.length && i < a.length; i++) {
      const x = a[i], y = b[i + k];
      if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      xs.push(x);
      ys.push(y);
    }
    const r = pearson(xs, ys);
    if (r === null) continue;
    if (!best || Math.abs(r) > Math.abs(best.r) + 1e-12) best = { r, lag: k, n: xs.length };
  }
  return best;
}

/* ───────── 흐름도 ───────── */

export interface SankeyOptions {
  fromMin: number;
  toMin: number;
  by: FlowBy | null;
  /** 오늘 아직 끝나지 않은 시의 누적 (엔진 메모리). 지난 날이면 없음 */
  live?: FlowsRecord | null;
}

/**
 * 범위 안 flows 기록을 합친 흐름도 자료. 범위 [fromMin, toMin)과 겹치는 시는 통째로 들어간다 (흐름 이력은 시 단위).
 * 노드는 링크에 나온 것만 노드 순서(시작 → 구간 → 종료)로. 노드 순서상 뒤로 가는 링크는 backward.
 * by가 있으면 링크마다 판매형태별 · 인도장별 건수와 시별 분포(시마다 같은 분해 포함)를 함께 준다.
 */
export function sankeyOf(date: string, records: readonly HistoryRecord[], o: SankeyOptions): FlowSankey {
  const day0 = parseDbTime(date);
  const inRange = (r: HistoryRecord): r is FlowsRecord =>
    r.kind === 'flows' && Array.isArray(r.links) && kstDayStart(r.t) === day0
    && r.hour * 60 < o.toMin && (r.hour + 1) * 60 > o.fromMin;
  const picked = records.filter(inRange);
  const includesLive = !!o.live && inRange(o.live);
  if (includesLive) picked.push(o.live!);

  interface Acc { link: FlowSankeyLink; breakdown: Record<string, number>; byHour: Map<number, { count: number; parts: Record<string, number> }> }
  const acc = new Map<string, Acc>();
  const hours = new Set<number>();
  for (const r of picked) {
    hours.add(r.hour);
    for (const l of r.links) {
      if (!(l.count > 0)) continue;
      const k = `${l.from}>${l.to}`;
      let a = acc.get(k);
      if (!a) {
        a = { link: { source: l.from, target: l.to, count: 0, backward: flowNodeIndex(l.to) <= flowNodeIndex(l.from) }, breakdown: {}, byHour: new Map() };
        acc.set(k, a);
      }
      a.link.count += l.count;
      let h = a.byHour.get(r.hour);
      if (!h) a.byHour.set(r.hour, (h = { count: 0, parts: {} }));
      h.count += l.count;
      const parts = o.by === 'saleType' ? l.bySaleType : o.by === 'gate' ? l.byGate : null;
      if (parts)
        for (const [pk, v] of Object.entries(parts)) {
          a.breakdown[pk] = (a.breakdown[pk] ?? 0) + (v ?? 0);
          h.parts[pk] = (h.parts[pk] ?? 0) + (v ?? 0);
        }
    }
  }
  const links = [...acc.values()]
    .sort((x, y) => flowNodeIndex(x.link.source) - flowNodeIndex(y.link.source) || flowNodeIndex(x.link.target) - flowNodeIndex(y.link.target))
    .map((a): FlowSankeyLink => (o.by
      ? { ...a.link, breakdown: a.breakdown, byHour: [...a.byHour.entries()].sort(([p], [q]) => p - q).map(([hour, h]) => ({ hour, count: h.count, breakdown: h.parts })) }
      : a.link));
  const used = new Set<FlowNodeId>(links.flatMap((l) => [l.source, l.target]));
  const nodes = [...used].sort((p, q) => flowNodeIndex(p) - flowNodeIndex(q)).map((id) => ({ id, name: flowNodeName(id) }));
  return {
    date, from: formatHm(o.fromMin), to: formatHm(o.toMin), hours: [...hours].sort((p, q) => p - q), by: o.by, includesLive, nodes, links,
  };
}

/* ───────── 연결망 ───────── */

export interface NetworkOptions {
  fromMin: number;
  toMin: number;
  minR: number;
  maxLagMin: number;
  minSamples: number;
}

/**
 * 구간끼리 함께 막힘 (추정 연관).
 * 범위 [fromMin, toMin) 안의 10분 칸마다 구간별 ratio(SLA 대비) 수열을 만들고(기록 없는 칸은 null),
 * 구간 쌍마다(앞 구간 → 뒤 구간, 노드 순서 기준) 시차 0 ~ maxLagMin(10분 단위)의 시차 상관 중 가장 큰 것을 구한다.
 * |r| ≥ minR이고 표본 n ≥ minSamples인 쌍만 선으로 준다. 노드는 모든 구간(범위 평균 건수 · 마지막 등급).
 */
export function networkOf(date: string, records: readonly HistoryRecord[], o: NetworkOptions): FlowNetwork {
  const day0 = parseDbTime(date);
  const lo = Math.ceil(o.fromMin / FLOW_STEP_MIN);
  const hi = Math.min(Math.ceil(o.toMin / FLOW_STEP_MIN), DAY_MIN / FLOW_STEP_MIN);
  const len = Math.max(0, hi - lo);
  const ratio = new Map<ClusterId, (number | null)[]>(CLUSTERS.map((c) => [c.id, Array<number | null>(len).fill(null)]));
  const counts = new Map<ClusterId, number[]>(CLUSTERS.map((c) => [c.id, []]));
  const last = new Map<ClusterId, Level>();
  let samples = 0;
  for (const p of timelineOf(date, records).points) {
    const idx = Math.round((p.t - day0) / STEP_MS) - lo;
    if (idx < 0 || idx >= len) continue;
    samples++;
    for (const it of p.items) {
      const series = ratio.get(it.id);
      if (!series) continue;
      if (Number.isFinite(it.ratio)) series[idx] = it.ratio;
      if (Number.isFinite(it.count)) counts.get(it.id)!.push(it.count);
      last.set(it.id, it.level);
    }
  }
  const maxLag = Math.floor(o.maxLagMin / FLOW_STEP_MIN);
  const links: FlowNetworkLink[] = [];
  for (let i = 0; i < CLUSTERS.length; i++) {
    for (let j = i + 1; j < CLUSTERS.length; j++) {
      const a = CLUSTERS[i].id, b = CLUSTERS[j].id;
      const c = laggedCorrelation(ratio.get(a)!, ratio.get(b)!, maxLag);
      if (!c || Math.abs(c.r) < o.minR || c.n < o.minSamples) continue;
      links.push({ source: a, target: b, r: c.r, lagMin: c.lag * FLOW_STEP_MIN, n: c.n });
    }
  }
  const nodes = CLUSTERS.map((c) => {
    const cs = counts.get(c.id)!;
    return { id: c.id, name: c.name, avgCount: cs.length ? cs.reduce((s, v) => s + v, 0) / cs.length : null, level: last.get(c.id) ?? null };
  });
  return {
    date, from: formatHm(o.fromMin), to: formatHm(o.toMin), estimated: true, label: FLOW_NETWORK_LABEL,
    params: { minR: o.minR, maxLagMin: o.maxLagMin, minSamples: o.minSamples, stepMin: FLOW_STEP_MIN },
    samples, nodes, links,
  };
}
