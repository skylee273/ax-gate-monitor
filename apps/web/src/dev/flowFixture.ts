/**
 * 데모 모드(?fixture · 목업 빌드)의 흐름 분석 자료 — GET /api/flow/days · timeline · sankey · network 대신.
 * 결정적인 수식으로 만든 집계(건수 · 비율)뿐이다. 실제 집계가 아니고, 빌번호 · 고객번호 같은 식별자는 없다.
 * 연결망은 계산하지 않고 고정한 예시 선(추정 연관)을 기준값으로 거른다 — 음의 상관(반대로 움직임) 예시를 하나 넣었다.
 */
import {
  CLUSTERS, DEFAULT_SETTINGS, FLOW_NETWORK_LABEL, FLOW_STEP_MIN, flowNodeIndex, flowNodeName, levelOf, parseDbTime,
  type ClusterId, type FlowBy, type FlowNetwork, type FlowNodeId, type FlowSankey, type FlowSankeyLink, type FlowSource,
  type FlowTarget, type FlowTimeline, type Level,
} from '@ax/shared';
import { FIXTURE_AS_OF_MS } from './fixture';

const MIN = 60_000;
const STEP_MS = FLOW_STEP_MIN * MIN;
const TODAY = '20261214';
/** 날마다 붐비는 정도 */
const DAY_FACTOR: Record<string, number> = { '20261212': 0.93, '20261213': 1.08, '20261214': 1 };

export const fixtureFlowDays = (): string[] => Object.keys(DAY_FACTOR).sort();

const bump = (h: number, c: number, w: number) => Math.exp(-(((h - c) / w) ** 2));
/** 0~1 결정적 잡음 */
const noise = (a: number, b: number) => {
  const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

/** 구간별 기준 건수 · 크기 · 늦음(앞 단계 정체가 뒤로 번지는 시차, 시) */
const SHAPE: Record<ClusterId, { base: number; amp: number; lag: number }> = {
  shop: { base: 18, amp: 0.85, lag: 0 },
  shopwh: { base: 26, amp: 0.95, lag: 0.2 },
  tcenter: { base: 48, amp: 1.2, lag: 0.1 },
  s2g: { base: 14, amp: 0.9, lag: 0.5 },
  t2g1: { base: 12, amp: 1.0, lag: 0.3 },
  t2g2: { base: 15, amp: 0.95, lag: 0.45 },
  gT1E: { base: 70, amp: 1.12, lag: 0.8 },
  gT1W: { base: 32, amp: 0.8, lag: 0.7 },
  gCon: { base: 24, amp: 0.85, lag: 0.9 },
  gT2: { base: 55, amp: 0.9, lag: 0.9 },
};

/** 마지막 기록 칸: 오늘은 데모 기준 시각이 든 칸, 지난 날은 23:50 */
const lastSlot = (date: string) => (date === TODAY ? Math.floor(FIXTURE_AS_OF_MS / STEP_MS) * STEP_MS : parseDbTime(date) + 24 * 60 * MIN - STEP_MS);

function itemAt(date: string, id: ClusterId, t: number) {
  const k = DAY_FACTOR[date];
  const s = SHAPE[id];
  const h = (t - parseDbTime(date)) / 3_600_000;
  const n = noise(t / STEP_MS, flowNodeIndex(id));
  // 오전 · 저녁 두 번 붐빈다. T2 인도장은 T1 인도장이 붐빌 때 조금 덜하다 (반대로 움직임 예시)
  let ratio = 0.5 + s.amp * k * (0.78 * bump(h, 11 + s.lag, 1.4) + 0.62 * bump(h, 18 + s.lag, 1.7)) + 0.12 * (n - 0.5);
  if (id === 'gT2') ratio -= 0.25 * bump(h, 11.8, 1.2);
  ratio = Math.max(0.15, Math.round(ratio * 100) / 100);
  const level: Level = levelOf(ratio, DEFAULT_SETTINGS.thresholds);
  const count = Math.round(s.base * (0.35 + 0.65 * ratio) * (h < 6 ? 0.3 : 1));
  const voc1h = id.startsWith('g') ? Math.max(0, Math.round((ratio - 0.9) * 8 + n * 2)) : 0;
  return { id, count, ratio, level, voc1h };
}

export function fixtureFlowTimeline(date: string): FlowTimeline {
  if (!(date in DAY_FACTOR)) return { date, stepMin: FLOW_STEP_MIN, points: [] };
  const d0 = parseDbTime(date);
  const points: FlowTimeline['points'] = [];
  for (let t = d0; t <= lastSlot(date); t += STEP_MS) points.push({ t, items: CLUSTERS.map((c) => itemAt(date, c.id, t)) });
  return { date, stepMin: FLOW_STEP_MIN, points };
}

/* ───── 흐름도 ───── */

/** 시간당 이동 비율 (시간당 전체 물량 대비) */
const LINK_SHARE: [FlowSource, FlowTarget, number][] = [
  ['start', 'shop', 0.62], ['start', 'tcenter', 0.38],
  ['shop', 'shopwh', 0.6], ['shop', 'returned', 0.02],
  ['shopwh', 's2g', 0.42], ['shopwh', 'gT1W', 0.1], ['shopwh', 'tcenter', 0.08],
  ['tcenter', 't2g1', 0.22], ['tcenter', 't2g2', 0.24],
  ['s2g', 'gT1E', 0.25], ['s2g', 'gCon', 0.17],
  ['t2g1', 'gT1E', 0.21], ['t2g2', 'gT2', 0.23],
  ['gT1E', 'delivered', 0.43], ['gT1W', 'delivered', 0.09], ['gCon', 'delivered', 0.16], ['gT2', 'delivered', 0.22],
  ['gT1E', 'undelivered', 0.02], ['gT2', 'undelivered', 0.012], ['gCon', 'returned', 0.006],
  // 자료 정정으로 뒤로 간 이동 (backward)
  ['gT1E', 's2g', 0.008],
];
const SALE_SPLIT: [string, number][] = [['대면', 0.55], ['전시점', 0.25], ['전시통물', 0.2]];
const GATE_SPLIT: [string, number][] = [['T1E', 0.38], ['T1W', 0.14], ['CON', 0.18], ['T2', 0.26], ['unknown', 0.04]];

/** 정수 n을 비율대로 나눈다 (큰 나머지 순으로 1씩 더해 합 = n) */
function split(n: number, parts: [string, number][]): Record<string, number> {
  const total = parts.reduce((s, [, w]) => s + w, 0);
  const raw = parts.map(([k, w]) => ({ k, v: (n * w) / total }));
  const out = Object.fromEntries(raw.map(({ k, v }) => [k, Math.floor(v)]));
  let left = n - Object.values(out).reduce((s, v) => s + v, 0);
  for (const { k } of [...raw].sort((a, b) => (b.v % 1) - (a.v % 1))) {
    if (left-- <= 0) break;
    out[k] += 1;
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v > 0));
}

const parseHm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** 시간당 전체 물량 (오늘 진행 중인 시는 지난 분만큼) */
function hourVolume(date: string, hour: number): number {
  const v = 140 * DAY_FACTOR[date] * (0.12 + bump(hour, 11, 2.6) + 0.8 * bump(hour, 18, 2.6));
  if (date !== TODAY) return v;
  const asOfMin = (FIXTURE_AS_OF_MS - parseDbTime(date)) / MIN;
  if (hour * 60 >= asOfMin) return 0;
  return v * Math.min(1, (asOfMin - hour * 60) / 60);
}

export function fixtureFlowSankey(date: string, from: string, to: string, by: FlowBy | null): FlowSankey {
  const fromMin = parseHm(from), toMin = parseHm(to);
  const asOfHour = date === TODAY ? Math.floor((FIXTURE_AS_OF_MS - parseDbTime(date)) / 3_600_000) : 24;
  const hours: number[] = [];
  if (date in DAY_FACTOR) for (let h = 0; h < 24; h++) if (h * 60 < toMin && (h + 1) * 60 > fromMin && h <= asOfHour && hourVolume(date, h) > 0) hours.push(h);
  const links: FlowSankeyLink[] = [];
  for (const [source, target, share] of LINK_SHARE) {
    const byHour = hours.map((hour) => ({ hour, count: Math.round(hourVolume(date, hour) * share) })).filter((x) => x.count > 0);
    const count = byHour.reduce((s, x) => s + x.count, 0);
    if (count <= 0) continue;
    const link: FlowSankeyLink = { source, target, count, backward: flowNodeIndex(target) <= flowNodeIndex(source) };
    if (by) {
      // 시마다 비율대로 나누고(시간대마다 조금씩 다르게), 링크 분해는 시별 분해의 합
      const parts = by === 'saleType' ? SALE_SPLIT : GATE_SPLIT;
      link.byHour = byHour.map((x) => ({ ...x, breakdown: split(x.count, parts.map(([k, w], i): [string, number] => [k, w * (0.8 + 0.4 * noise(x.hour, i + flowNodeIndex(target)))])) }));
      const total: Record<string, number> = {};
      for (const h of link.byHour) for (const [k, v] of Object.entries(h.breakdown!)) total[k] = (total[k] ?? 0) + v;
      link.breakdown = total;
    }
    links.push(link);
  }
  links.sort((x, y) => flowNodeIndex(x.source) - flowNodeIndex(y.source) || flowNodeIndex(x.target) - flowNodeIndex(y.target));
  const used = new Set<FlowNodeId>(links.flatMap((l) => [l.source, l.target]));
  const nodes = [...used].sort((p, q) => flowNodeIndex(p) - flowNodeIndex(q)).map((id) => ({ id, name: flowNodeName(id) }));
  return { date, from, to, hours, by, includesLive: date === TODAY && hours.includes(asOfHour), nodes, links };
}

/* ───── 연결망 (추정 연관) ───── */

/** 예시 선: [앞 구간, 뒤 구간, r, 시차(분)]. 날마다 조금씩 다르다 */
const NET_LINKS: [ClusterId, ClusterId, number, number][] = [
  ['shop', 'shopwh', 0.86, 10], ['shopwh', 's2g', 0.78, 20], ['tcenter', 't2g1', 0.81, 10], ['tcenter', 't2g2', 0.66, 20],
  ['s2g', 'gT1E', 0.74, 20], ['t2g1', 'gT1E', 0.69, 30], ['shopwh', 'gT1W', 0.62, 40], ['gT1E', 'gT2', -0.63, 0],
];

export function fixtureFlowNetwork(
  date: string, from: string, to: string, p: { minR: number; maxLagMin: number; minSamples: number },
): FlowNetwork {
  const d0 = parseDbTime(date);
  const lo = d0 + parseHm(from) * MIN, hi = d0 + parseHm(to) * MIN;
  const pts = fixtureFlowTimeline(date).points.filter((x) => x.t >= lo && x.t < hi);
  const samples = pts.length;
  const k = DAY_FACTOR[date] ?? 1;
  const links = NET_LINKS
    .map(([source, target, r, lagMin]) => ({ source, target, r: Math.round(Math.sign(r) * Math.min(0.97, Math.abs(r) * (0.96 + 0.05 * k)) * 100) / 100, lagMin, n: samples - lagMin / FLOW_STEP_MIN }))
    .filter((l) => Math.abs(l.r) >= p.minR && l.lagMin <= p.maxLagMin && l.n >= p.minSamples && l.n >= 2);
  const nodes = CLUSTERS.map((c) => {
    const items = pts.map((x) => x.items.find((i) => i.id === c.id)!);
    return {
      id: c.id, name: c.name,
      avgCount: items.length ? items.reduce((s, i) => s + i.count, 0) / items.length : null,
      level: items.at(-1)?.level ?? null,
    };
  });
  return {
    date, from, to, estimated: true, label: FLOW_NETWORK_LABEL,
    params: { minR: p.minR, maxLagMin: p.maxLagMin, minSamples: p.minSamples, stepMin: FLOW_STEP_MIN },
    samples, nodes, links,
  };
}

