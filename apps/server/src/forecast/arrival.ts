/**
 * 물건 도착 예측: 진행 중인 빌(과 앞으로 팔릴 빌)이 언제 인도장에 도착(P13)할지 추정해 인도장별 · 시간 구간별 건수로 묶는다 (ADR-004).
 * - 구간별 건수(`forecastArrivals`): 남은 시간을 한 점이 아니라 평시 같은 시각대 · 같은 단계의 체류시간 분포로 나누어 넣고,
 *   통물 → 인도장 보세운송은 도착 묶음에서 추정한 배차(간격 · 마감 · 적재 한도) 단위로 계산한다.
 * - 빌 하나의 대표 시각(`expectedArrival`): now + max(0, 현재 상태 중앙값 − 이미 지난 시간) + Σ(남은 상태들의 중앙값).
 * 배차 시각표나 적재량은 Gateway에 없으므로 수집된 이력(P12 → P13 전이 시각의 묶음)에서만 추정한다.
 * 결과는 모두 추정값이다. I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다.
 */
import {
  CLUSTER_BY_ID, clusterOf, GATES, kstDayStart, SALE_TYPES, STANDARD_PATHS,
  type ClusterId, type GateCode, type Route, type SaleType,
} from '@ax/shared';
import { isTerminalState, type BillState, type BillStore, type Segment } from '../store.js';

const MIN = 60_000;
/** 중앙값을 내는 데 필요한 최소 표본 수 */
const MIN_SAMPLES = 5;
const ARRIVED = 'P13';
/** 인도장으로 가는 마지막 운송 상태 (통물 → 인도장 보세운송) */
const TRANSIT = 'P12';
/** 직행 / 통물 경유가 갈리는 상태 */
const FORK = 'P07';
/** 같은 차로 보는 도착 간격(분): 묶음의 첫 도착에서 이 시간 안 (signals.ts와 같은 값) */
const BURST_GAP_MIN = 6;
/** 당일 최근 배차 간격이 평시의 이 배수 이상(또는 이 배수분의 1 이하)이면 간격이 바뀐 것으로 본다. 빈 차로 간격이 배가 된 경우를 가르는 데도 쓴다 */
const REGIME_FACTOR = 1.5;

/** 같은 시각대로 보는 범위: 진입 시각(하루 중 시각)이 앞뒤 이 시간 안인 평시 표본을 쓴다 (분) */
const NEAR_MIN = 3;
/** 같은 시각대 표본이 이보다 적으면 하루 전체 표본을 쓴다 */
const MIN_NEAR = 5;
/** 하루 전체 표본은 이 개수의 분위수로 줄여 쓴다 (계산량 제한) */
const POOL_QUANTILES = 40;

/** 통물 → 인도장 보세운송 구간 */
export type TransitCluster = 't2g1' | 't2g2';
export const TRANSIT_CLUSTERS: readonly TransitCluster[] = ['t2g1', 't2g2'];

/** 인도장 도착 묶음 하나 = 차 한 대 (도착 시각이 수 분 안에 몰린 빌들) */
export interface Burst {
  /** 묶음의 첫 도착 시각 */
  at: number;
  /** 실려 온 빌 수 */
  n: number;
  /** 실려 온 빌 중 운송 대기에 가장 늦게 들어온 시각 */
  lastEntry: number;
  /** 실려 온 빌 중 운송 대기에 가장 먼저 들어온 시각 */
  firstEntry: number;
}

/** 평시 배차: 도착 묶음에서 추정한 간격 · 적재량 · 마감에서 도착까지 걸리는 시간 */
export interface DispatchModel {
  /** 묶음 간격의 중앙값(분) */
  intervalMin: number;
  /** 평시 간격이 중앙값에서 벗어난 가장 큰 폭(분, 빈 차로 배가 된 간격 제외). 이보다 크게 다르면 평시와 다른 간격으로 본다 */
  intervalTolMin: number;
  /** 한 묶음의 최대 빌 수 (관측된 적재량의 하한) */
  maxLoad: number;
  /** 묶음별 (첫 도착 − 마지막으로 실린 빌의 운송 대기 진입) 표본(분), 오름차순. 적재 마감에서 도착까지 걸리는 시간 */
  lagMin: number[];
  /** 묶음 안에서 첫 도착 뒤 평균 몇 분 뒤에 도착하는가 */
  offsetMin: number;
  /** 묶음 안에서 첫 도착 뒤 가장 늦게 도착한 빌까지의 시간(분). 마지막 묶음이 이보다 최근이면 아직 내리는 중으로 본다 */
  spreadMin: number;
  /** 평시 묶음의 첫 도착 시각 (하루 중 분). 당일 도착이 아직 없을 때 시각표로 쓴다 */
  burstTodMin: number[];
}

/** 평시 처리시간 모델 */
export interface RemainingModel {
  /** 그 처리상태에 머무는 시간의 중앙값(분). 표본이 5건 미만이면 null */
  medianMin(stateId: string, saleType: SaleType | null): number | null;
  /**
   * 그 단계(키 `처리상태:빌상태/상품위치`)에 entryAt에 들어온 빌의 체류시간(분) 표본.
   * 평시 같은 시각대(앞뒤 3분)에 들어온 빌들의 값이고, 5건이 안 되면 하루 전체 표본(분위수 40개). 표본이 5건 미만이면 null
   */
  stay(stepKey: string, entryAt: number): number[] | null;
  /** 평시에 그 판매형태 · 인도장 빌이 통물을 경유한 비율 (0~1). 표본이 없으면 null */
  viaCenterShare(saleType: SaleType, gate: GateCode): number | null;
  /** 운송 구간의 평시 배차. 묶음이 3개 미만이면 null */
  dispatch(cluster: TransitCluster): DispatchModel | null;
}

export interface ArrivalForecast {
  /** buckets[gate][i] = i번째 구간에 도착할 것으로 보는 빌 수 (기댓값, 소수 첫째 자리) */
  buckets: Record<GateCode, number[]>;
  /** 인도장을 몰라 제외한 빌 수 */
  unknownGate: number;
  /** 평시 처리시간이 없어 기본값을 쓴 빌 수 */
  fallbackUsed: number;
  /** 직전 차가 가득 차 운송 대기 빌이 남은 것으로 본 인도장 (적재량 한도를 걸어 계산) */
  throttled: GateCode[];
  /** 운송 구간별로 계산에 쓴 배차 (근거 표시용). 배차 모델을 쓰지 못한 구간은 없다 */
  dispatch: Partial<Record<TransitCluster, DispatchBasis>>;
  /** buckets를 지금 상태별로 나눈 값 (반올림 전): transit = 지금 운송 대기 · 운송 중(P12), upstream = 그 앞 단계, inflow = 아직 팔리지 않은 물량 */
  parts: Record<'transit' | 'upstream' | 'inflow', Record<GateCode, number[]>>;
}

/** 배차 추정 근거 */
export interface DispatchBasis {
  /** 앞으로의 배차 간격(분) */
  intervalMin: number;
  /** 'baseline' 평시 간격 · 'today' 당일 최근 간격(평시와 다름) */
  intervalSource: 'baseline' | 'today';
  /** 차 한 대 적재 한도 (가득 찼던 직전 차의 적재량). 가득 찼다는 근거가 없으면 null (한도 없이 계산) */
  capacity: number | null;
  /** 직전 차가 가득 차 남겨진 빌이 있었다 */
  full: boolean;
  /** 지금 운송 대기 · 운송 중인 빌 수 */
  waiting: number;
}

function median(values: number[]): number | null {
  if (values.length < MIN_SAMPLES) return null;
  return medianOf(values);
}
function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
/** 오름차순 배열의 분위수 (가장 가까운 순위) */
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
const todMin = (t: number) => (t - kstDayStart(t)) / MIN;
const transitClusterOf = (gate: GateCode): TransitCluster => (clusterOf(TRANSIT, null, '23', gate) === 't2g2' ? 't2g2' : 't2g1');

/**
 * 운송(P12)을 거쳐 인도장에 도착(P13)한 빌을 도착 시각이 몰린 묶음으로 나눈다 (upTo까지의 이력만).
 * 같은 차의 빌은 하차 · 스캔 편차로 수 분 안에 도착하므로, 묶음의 첫 도착에서 6분 안이면 같은 차로 본다 (signals.ts와 같은 규칙).
 */
export function transitBursts(store: BillStore, cluster: TransitCluster, upTo: number): Burst[] {
  const arrivals: { at: number; entry: number }[] = [];
  for (const b of store.bills.values()) {
    if (!b.gate || transitClusterOf(b.gate) !== cluster) continue;
    const i = b.segments.findIndex((s) => s.stateId === ARRIVED);
    if (i > 0 && b.segments[i - 1].stateId === TRANSIT && b.segments[i].start <= upTo) arrivals.push({ at: b.segments[i].start, entry: b.segments[i - 1].start });
  }
  arrivals.sort((a, b) => a.at - b.at);
  const out: Burst[] = [];
  for (const a of arrivals) {
    const g = out[out.length - 1];
    if (g && a.at - g.at < BURST_GAP_MIN * MIN) {
      g.n++;
      g.lastEntry = Math.max(g.lastEntry, a.entry);
      g.firstEntry = Math.min(g.firstEntry, a.entry);
    } else out.push({ at: a.at, n: 1, lastEntry: a.entry, firstEntry: a.entry });
  }
  return out;
}

function buildDispatchModel(store: BillStore, cluster: TransitCluster, upTo: number): DispatchModel | null {
  const bursts = transitBursts(store, cluster, upTo);
  if (bursts.length < 3) return null;
  const intervals = bursts.slice(1).map((b, i) => (b.at - bursts[i].at) / MIN);
  const intervalMin = medianOf(intervals);
  // 빈 차가 지나가 간격이 배로 보이는 경우(중앙값의 1.5배 이상)를 뺀 편차 가운데 가장 큰 값
  const dev = intervals.filter((v) => v < intervalMin * REGIME_FACTOR).map((v) => Math.abs(v - intervalMin));
  const maxLoad = Math.max(...bursts.map((b) => b.n));
  // 가득 찬 차는 마지막으로 실린 빌이 마감보다 훨씬 전에 들어온 빌일 수 있으므로 '마감 → 도착' 표본에서 뺀다
  // 빌이 드문 차는 마지막 빌이 마감보다 한참 전에 들어왔을 수 있으므로 적재량이 중앙값 이상인 차만 쓴다
  const medLoad = medianOf(bursts.map((b) => b.n));
  const dense = bursts.filter((b) => b.n < maxLoad && b.n >= medLoad);
  const lagFrom = dense.length >= 3 ? dense : bursts;
  let offsetMax = 0;
  let offsetSum = 0, offsetN = 0;
  for (const b of store.bills.values()) {
    if (!b.gate || transitClusterOf(b.gate) !== cluster) continue;
    const i = b.segments.findIndex((s) => s.stateId === ARRIVED);
    if (i <= 0 || b.segments[i - 1].stateId !== TRANSIT || b.segments[i].start > upTo) continue;
    const at = b.segments[i].start;
    // 이 빌이 속한 묶음 (첫 도착이 at 이하인 마지막 묶음)
    let lo = 0, hi = bursts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bursts[mid].at <= at) lo = mid; else hi = mid - 1; }
    offsetSum += (at - bursts[lo].at) / MIN;
    offsetMax = Math.max(offsetMax, (at - bursts[lo].at) / MIN);
    offsetN++;
  }
  return {
    intervalMin,
    intervalTolMin: dev.length ? Math.max(...dev) : 0,
    maxLoad,
    lagMin: lagFrom.map((b) => (b.at - b.lastEntry) / MIN).sort((a, b) => a - b),
    offsetMin: offsetN ? offsetSum / offsetN : 0,
    spreadMin: offsetMax,
    burstTodMin: bursts.map((b) => todMin(b.at)),
  };
}

/**
 * 평시 이력에서 from~to 사이에 끝난 구간으로 처리시간 모델을 만든다.
 * 인도 · 미인도 · 반입 같은 종료 상태는 처리시간이 아니므로 세지 않는다.
 * medianMin에 saleType을 null로 물으면 전체 판매형태(판매형태를 모르는 빌 포함)의 중앙값이다.
 */
export function buildRemainingModel(baseline: BillStore, from: number, to: number): RemainingModel {
  const samples = new Map<string, number[]>();
  const push = (key: string, mins: number) => {
    const a = samples.get(key);
    if (a) a.push(mins);
    else samples.set(key, [mins]);
  };
  /** 단계 키별 (진입한 하루 중 시각, 체류시간) 표본 */
  const steps = new Map<string, { tod: number; min: number }[]>();
  const routes = new Map<string, { via: number; all: number }>();
  for (const b of baseline.bills.values()) {
    for (const s of b.segments) {
      if (!s.stateId || s.end === null || s.end < from || s.end > to || isTerminalState(s.stateId)) continue;
      const mins = (s.end - s.start) / MIN;
      push(s.stateId, mins);
      if (b.saleType) push(`${s.stateId}/${b.saleType}`, mins);
      if (s.stateId === ARRIVED) continue;
      const key = `${s.stateId}:${s.bill}/${s.loc}`;
      const a = steps.get(key);
      if (a) a.push({ tod: todMin(s.start), min: mins });
      else steps.set(key, [{ tod: todMin(s.start), min: mins }]);
    }
    // 갈림길(P07)을 지난 빌: 상품위치 22면 통물 경유
    const fork = b.segments.find((s) => s.stateId === FORK && s.start <= to);
    if (fork && b.saleType && b.gate) {
      const k = `${b.saleType}/${b.gate}`;
      const r = routes.get(k) ?? { via: 0, all: 0 };
      r.all++;
      if (fork.loc === '22') r.via++;
      routes.set(k, r);
    }
  }
  const medians = new Map<string, number | null>();
  for (const [k, v] of samples) medians.set(k, median(v));

  const pooled = new Map<string, number[]>();
  for (const [k, v] of steps) {
    v.sort((a, b) => a.tod - b.tod);
    if (v.length < MIN_SAMPLES) continue;
    const sorted = v.map((x) => x.min).sort((a, b) => a - b);
    pooled.set(k, sorted.length <= POOL_QUANTILES ? sorted : Array.from({ length: POOL_QUANTILES }, (_, i) => quantile(sorted, (i + 0.5) / POOL_QUANTILES)));
  }
  const cache = new Map<string, number[] | null>();
  const stay = (stepKey: string, entryAt: number): number[] | null => {
    const pool = pooled.get(stepKey);
    if (!pool) return null;
    // 분 단위로 내림한 시각으로 창을 잡는다 — 캐시 키와 창의 기준이 같아야 호출 순서와 무관하게 같은 값이 나온다
    const tod = Math.floor(todMin(entryAt));
    const ck = `${stepKey}@${tod}`;
    const hit = cache.get(ck);
    if (hit !== undefined) return hit;
    const v = steps.get(stepKey)!;
    // 진입 시각이 [tod − 3, tod + 3]인 표본
    let lo = 0, hi = v.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (v[mid].tod < tod - NEAR_MIN) lo = mid + 1; else hi = mid; }
    const near: number[] = [];
    for (let i = lo; i < v.length && v[i].tod <= tod + NEAR_MIN; i++) near.push(v[i].min);
    const out = near.length >= MIN_NEAR ? near.sort((a, b) => a - b) : pool;
    cache.set(ck, out);
    return out;
  };

  const dispatch = new Map<TransitCluster, DispatchModel | null>();
  for (const c of TRANSIT_CLUSTERS) dispatch.set(c, buildDispatchModel(baseline, c, to));
  return {
    medianMin: (stateId, saleType) => medians.get(saleType ? `${stateId}/${saleType}` : stateId) ?? null,
    stay,
    viaCenterShare: (saleType, gate) => {
      const r = routes.get(`${saleType}/${gate}`);
      return r && r.all > 0 ? r.via / r.all : null;
    },
    dispatch: (cluster) => dispatch.get(cluster) ?? null,
  };
}

type Path = { saleType: SaleType; route: Route; steps: { stateId: string; loc: string; key: string }[] };

const PATHS: Path[] = SALE_TYPES.flatMap((saleType) =>
  (Object.entries(STANDARD_PATHS[saleType]) as [Route, [string, string][]][]).map(([route, steps]) => ({
    saleType, route,
    steps: steps.map(([stateId, combo]) => ({ stateId, loc: combo.split('/')[1], key: `${stateId}:${combo}` })),
  })),
);

/**
 * 빌이 따라갈 표준 경로. 판매형태를 알면 그 판매형태의 경로 중에서, 모르면 전체에서
 * 현재 상태를 지나는 경로 가운데 지금까지 지나온 (처리상태, 빌상태/상품위치)와 가장 많이 맞는 것을 고른다.
 * 갈림길(P07) 전이라 점수가 같으면: T2 인도장은 통물에서만 가므로(FLOW_LINKS) 통물 경유, 그 외는 직행.
 */
function choosePath(bill: BillState, passed: Segment[], currentStateId: string): Path | null {
  const seen = new Set(passed.map((s) => `${s.stateId}:${s.bill}/${s.loc}`));
  const preferred: Route = bill.gate === 'T2' ? 'viaCenter' : 'direct';
  let best: Path | null = null;
  let bestScore = -1;
  for (const p of PATHS) {
    if (bill.saleType && p.saleType !== bill.saleType) continue;
    if (!p.steps.some((s) => s.stateId === currentStateId)) continue;
    const score = p.steps.reduce((n, s) => n + (seen.has(s.key) ? 1 : 0), 0) + (p.route === preferred ? 0.5 : 0);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

/** 운송 구간은 인도장을 알아야 정해진다. 모르면 통물→T1 SLA를 쓴다 (운송 구간 SLA 기본값은 모두 같다) */
const FALLBACK_TRANSIT: ClusterId = 't2g1';

/** 구간 SLA 설정(`Settings.sla`). 평시 표본이 없는 단계의 대체값으로 쓴다 (결정 #35) */
export type SlaTable = Record<ClusterId, number>;

/** 대체 체류시간: 설정 SLA. 설정을 받지 못한 호출(단위 테스트 등)은 구간 기본 SLA 상수 */
const slaOf = (sla: SlaTable | undefined, cluster: ClusterId) => sla?.[cluster] ?? CLUSTER_BY_ID[cluster].defaultSla;

function stayMin(model: RemainingModel, stateId: string, loc: string, bill: BillState, sla?: SlaTable): { min: number; fallback: boolean } {
  const m = (bill.saleType ? model.medianMin(stateId, bill.saleType) : null) ?? model.medianMin(stateId, null);
  if (m !== null) return { min: m, fallback: false };
  const cluster = clusterOf(stateId, bill.saleType, loc, bill.gate) ?? FALLBACK_TRANSIT;
  return { min: slaOf(sla, cluster), fallback: true };
}

interface Estimate { at: number; fallback: boolean }

function estimate(bill: BillState, model: RemainingModel, now: number, sla?: SlaTable): Estimate | null {
  // now 이후의 이력은 보지 않는다 (지난 시각으로 다시 계산할 때 그 시각의 상태를 쓴다)
  const passed = bill.segments.filter((s) => s.start <= now);
  const cur = passed[passed.length - 1];
  if (!cur?.stateId) return null; // 이력 없음, 판매취소, 처리상태 판정 불가
  if (passed.some((s) => s.stateId === ARRIVED || isTerminalState(s.stateId))) return null;
  const path = choosePath(bill, passed, cur.stateId);
  if (!path) return null;
  const idx = path.steps.findIndex((s) => s.stateId === cur.stateId);
  const here = stayMin(model, cur.stateId, cur.loc, bill, sla);
  const elapsed = (now - cur.start) / MIN;
  let mins = Math.max(0, here.min - elapsed);
  let fallback = here.fallback;
  for (const step of path.steps.slice(idx + 1)) {
    if (step.stateId === ARRIVED) break;
    const s = stayMin(model, step.stateId, step.loc, bill, sla);
    mins += s.min;
    fallback ||= s.fallback;
  }
  return { at: now + mins * MIN, fallback };
}

/** 빌 하나의 예상 도착 시각(epoch ms, 처리상태 중앙값을 더한 대표값). 이미 도착했거나 종료된 빌은 null. 대체값은 `sla`(설정) */
export function expectedArrival(bill: BillState, model: RemainingModel, now: number, sla?: SlaTable): number | null {
  return estimate(bill, model, now, sla)?.at ?? null;
}


/** 아직 팔리지 않은 물량 등 앞으로 흐름에 새로 들어올 빌 (기댓값) */
export interface Inflow {
  /** 판매 시각 (epoch ms, now 이후) */
  at: number;
  saleType: SaleType;
  route: Route;
  gate: GateCode;
  /** 건수 (기댓값) */
  amount: number;
}

type Origin = 'transit' | 'upstream' | 'inflow';

/** 한 단계의 체류시간 표본. 평시 표본이 없으면 중앙값 → 설정 SLA 한 점 */
function stepStay(
  model: RemainingModel, step: Path['steps'][number], saleType: SaleType | null, gate: GateCode | null, entryAt: number, sla?: SlaTable,
): { samples: number[]; fallback: boolean } {
  const near = model.stay(step.key, entryAt);
  if (near?.length) return { samples: near, fallback: false };
  const m = (saleType ? model.medianMin(step.stateId, saleType) : null) ?? model.medianMin(step.stateId, null);
  if (m !== null) return { samples: [m], fallback: false };
  const cluster = clusterOf(step.stateId, saleType, step.loc, gate) ?? FALLBACK_TRANSIT;
  return { samples: [slaOf(sla, cluster)], fallback: true };
}

/**
 * 빌이 따라갈 수 있는 표준 경로와 그 비율. 지나온 이력과 가장 많이 맞는 경로를 고르고,
 * 갈림길(P07) 전이라 직행 / 통물 경유가 똑같이 맞으면 평시 통물 경유 비율로 나눈다
 * (평시 비율이 없으면 choosePath와 같이 T2는 통물 경유, 그 외는 직행).
 */
function candidatePaths(bill: BillState, passed: Segment[], currentStateId: string, model: RemainingModel): { path: Path; weight: number }[] {
  const single = () => {
    const p = choosePath(bill, passed, currentStateId);
    return p ? [{ path: p, weight: 1 }] : [];
  };
  if (!bill.saleType || !bill.gate) return single();
  const seen = new Set(passed.map((s) => `${s.stateId}:${s.bill}/${s.loc}`));
  let best: Path[] = [];
  let bestScore = -1;
  for (const p of PATHS) {
    if (p.saleType !== bill.saleType || !p.steps.some((s) => s.stateId === currentStateId)) continue;
    const score = p.steps.reduce((n, s) => n + (seen.has(s.key) ? 1 : 0), 0);
    if (score > bestScore) { best = [p]; bestScore = score; }
    else if (score === bestScore) best.push(p);
  }
  if (best.length !== 2) return single();
  const via = model.viaCenterShare(bill.saleType, bill.gate);
  if (via === null) return single();
  return best.map((path) => ({ path, weight: path.route === 'viaCenter' ? via : 1 - via })).filter((c) => c.weight > 0);
}

/**
 * 도착 예측: 인도장별 · bucketMin 구간별 기댓값. 구간 i = [startAt + i·bucketMin, startAt + (i+1)·bucketMin).
 * `startAt`(첫 구간 시작, now 이하)을 주지 않으면 now다. 30분 경계에 맞출 때는 now가 속한 경계를 준다 (결정 #33):
 * 첫 구간에는 now 뒤 남은 부분의 도착만 들어간다 (지금 바로 도착한다고 본 몫도 첫 구간).
 * 구간 수는 ceil(horizonMin / bucketMin)이고, startAt + horizonMin을 넘는 몫은 버린다 (정확히 같으면 마지막 구간).
 *
 * 1. 남은 시간은 한 점이 아니라 분포다. 진행 중인 빌마다
 *    - 현재 단계: 평시 같은 시각대에 그 단계에 들어온 빌들의 체류시간 중 이미 지난 시간보다 긴 것 → 남은 시간 표본
 *      (그런 표본이 없으면 곧 끝난다고 본다)
 *    - 다음 단계들: 그 단계에 들어갈 시각의 평시 체류시간 표본을 차례로 더한다 (1분 단위로 몫을 나누어 넘긴다)
 *    평시 표본이 없는 단계는 처리상태 중앙값 → 구간 SLA 설정값(`opts.sla`, 결정 #35) 한 점으로 본다 (그 빌은 fallbackUsed).
 *    `opts.sla`를 주지 않으면 구간 기본 SLA 상수를 쓴다.
 *    갈림길 전인 대면 · 전시점 빌은 평시 통물 경유 비율로 두 경로에 나눈다.
 * 2. 통물 → 인도장 보세운송(P12)은 차 한 대가 여러 빌을 싣고 간다. 평시 배차(`model.dispatch`)가 있으면 체류시간 대신
 *    - 적재 마감 = (당일 마지막 도착 묶음의 첫 도착 − 평시 '마감 → 도착' 중앙값)부터 배차 간격마다.
 *      간격은 평시 중앙값이고, 당일 최근 간격이 평시 편차 범위를 벗어나면 당일 최근 간격을 쓴다.
 *      당일 도착 묶음이 아직 없으면 평시 같은 시각의 묶음을 시각표로 쓴다.
 *    - 마감 전에 운송 대기에 들어온 빌이 들어온 순서대로 실린다. 직전 차가 떠난 뒤에도 그 마감 전에 들어온 빌이 남아 있으면
 *      차가 가득 찼던 것이므로 그 적재량을 한도로 건다 (남은 빌은 다음 차로 넘어간다).
 *    - 도착 = 마감 + 평시 '마감 → 도착' 표본 + 묶음 안 평균 지연.
 *    한계: 간격과 적재 한도가 앞으로 그대로라고 본다 — 배차가 곧 바뀌는 것은 알 수 없다.
 * 3. `opts.inflow`(아직 팔리지 않은 물량)는 판매 시각에 첫 단계로 들어와 같은 흐름을 탄다.
 */
export function forecastArrivals(
  store: BillStore, model: RemainingModel, now: number,
  opts: { horizonMin: number; bucketMin: number; inflow?: Inflow[]; sla?: SlaTable; startAt?: number },
): ArrivalForecast {
  const n = Math.max(0, Math.ceil(opts.horizonMin / opts.bucketMin));
  const { sla } = opts;
  /** now가 첫 구간 시작에서 몇 분 뒤인가 (0 이상) */
  const offsetMin = Math.max(0, (now - (opts.startAt ?? now)) / MIN);
  const H = Math.max(0, Math.ceil(opts.horizonMin));
  const gateCodes = Object.keys(GATES) as GateCode[];
  const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes.map((g) => [g, make()])) as Record<GateCode, T>;
  const zeros = () => perGate(() => new Array<number>(n).fill(0));
  const out: ArrivalForecast = {
    buckets: zeros(), unknownGate: 0, fallbackUsed: 0, throttled: [], dispatch: {},
    parts: { transit: zeros(), upstream: zeros(), inflow: zeros() },
  };
  const arrive = (gate: GateCode, origin: Origin, aheadMin: number, mass: number) => {
    const fromStart = Math.max(0, aheadMin) + offsetMin;
    if (n === 0 || fromStart > opts.horizonMin) return;
    out.parts[origin][gate][Math.min(n - 1, Math.floor(fromStart / opts.bucketMin))] += mass;
  };

  /** 단계에 들어오는 몫: 1분 칸마다 건수와 (건수 × 시각)의 합. 칸의 대표 시각 = 가중 평균 */
  interface Flow { mass: Float64Array; time: Float64Array }
  interface Group { path: Path; gate: GateCode; origin: Origin; flows: (Flow | null)[] }
  const groups = new Map<string, Group>();
  const groupOf = (path: Path, gate: GateCode, origin: Origin) => {
    const key = `${PATHS.indexOf(path)}|${gate}|${origin}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { path, gate, origin, flows: path.steps.map(() => null) }));
    return g;
  };
  /** 단계 idx에 aheadMin(분 뒤)에 들어오는 몫을 더한다. 마지막 단계(도착)면 바로 구간에 넣는다 */
  const enter = (g: Group, idx: number, aheadMin: number, mass: number) => {
    if (aheadMin > opts.horizonMin) return;
    if (g.path.steps[idx].stateId === ARRIVED) { arrive(g.gate, g.origin, aheadMin, mass); return; }
    if (H === 0) return;
    const m = Math.min(H - 1, Math.floor(Math.max(0, aheadMin)));
    const f = (g.flows[idx] ??= { mass: new Float64Array(H), time: new Float64Array(H) });
    f.mass[m] += mass;
    f.time[m] += mass * Math.max(0, aheadMin);
  };

  /** 운송 대기열: 운송 대기에 들어온(들어올) 시각 순 */
  interface QueueItem { entry: number; gate: GateCode; origin: Origin; mass: number }
  const queues: Record<TransitCluster, QueueItem[]> = { t2g1: [], t2g2: [] };
  const dispatchOf = (gate: GateCode) => model.dispatch(transitClusterOf(gate));

  for (const bill of store.bills.values()) {
    // now 이후의 이력은 보지 않는다 (지난 시각으로 다시 계산할 때 그 시각의 상태를 쓴다)
    const passed = bill.segments.filter((s) => s.start <= now);
    const cur = passed[passed.length - 1];
    if (!cur?.stateId) continue; // 이력 없음, 판매취소, 처리상태 판정 불가
    if (passed.some((s) => s.stateId === ARRIVED || isTerminalState(s.stateId))) continue;
    const cands = candidatePaths(bill, passed, cur.stateId, model);
    if (!cands.length) continue;
    if (!bill.gate) { out.unknownGate++; continue; }
    const origin: Origin = cur.stateId === TRANSIT ? 'transit' : 'upstream';
    const elapsed = (now - cur.start) / MIN;
    let usedFallback = false;
    for (const { path, weight } of cands) {
      const idx = path.steps.findIndex((s) => s.stateId === cur.stateId);
      const g = groupOf(path, bill.gate, origin);
      // 뒤 단계에 기본값을 쓰는지 (현재 시각 기준으로 확인)
      for (const step of path.steps.slice(idx + 1)) {
        if (step.stateId === ARRIVED) break;
        if (step.stateId === TRANSIT && dispatchOf(bill.gate)) continue;
        usedFallback ||= stepStay(model, step, bill.saleType, bill.gate, now, sla).fallback;
      }
      if (cur.stateId === TRANSIT && dispatchOf(bill.gate)) {
        queues[transitClusterOf(bill.gate)].push({ entry: cur.start, gate: bill.gate, origin, mass: weight });
        continue;
      }
      const here = stepStay(model, path.steps[idx], bill.saleType, bill.gate, cur.start, sla);
      usedFallback ||= here.fallback;
      // 이미 지난 시간보다 긴 표본만 남긴다. 없으면 곧 끝난다고 본다
      const left = here.samples.filter((d) => d > elapsed).map((d) => d - elapsed);
      const remaining = left.length ? left : [0];
      for (const r of remaining) enter(g, idx + 1, r, weight / remaining.length);
    }
    if (usedFallback) out.fallbackUsed++;
  }

  for (const s of opts.inflow ?? []) {
    const path = PATHS.find((p) => p.saleType === s.saleType && p.route === s.route);
    if (!path || !(s.amount > 0) || s.at < now) continue;
    enter(groupOf(path, s.gate, 'inflow'), 0, (s.at - now) / MIN, s.amount);
  }

  // 단계 순서대로 몫을 넘긴다 (경로는 한 줄이므로 앞 단계부터 한 번씩)
  for (const g of groups.values()) {
    for (let idx = 0; idx < g.path.steps.length; idx++) {
      const f = g.flows[idx];
      if (!f) continue;
      const step = g.path.steps[idx];
      const viaTruck = step.stateId === TRANSIT && !!dispatchOf(g.gate);
      for (let m = 0; m < H; m++) {
        const mass = f.mass[m];
        if (!(mass > 0)) continue;
        const at = f.time[m] / mass;
        if (viaTruck) {
          queues[transitClusterOf(g.gate)].push({ entry: now + at * MIN, gate: g.gate, origin: g.origin, mass });
          continue;
        }
        const { samples } = stepStay(model, step, g.path.saleType, g.gate, now + at * MIN, sla);
        for (const d of samples) enter(g, idx + 1, at + d, mass / samples.length);
      }
    }
  }

  // 보세운송: 차 단위 도착
  for (const cluster of TRANSIT_CLUSTERS) {
    const dm = model.dispatch(cluster);
    if (!dm) continue;
    const queue = queues[cluster].sort((a, b) => a.entry - b.entry);
    const today = transitBursts(store, cluster, now);
    const lags = dm.lagMin;
    const lagMed = medianOf(lags);
    const lagMax = lags[lags.length - 1];
    // 간격
    let intervalMin = dm.intervalMin;
    let intervalSource: DispatchBasis['intervalSource'] = 'baseline';
    if (today.length >= 2) {
      const gaps = today.slice(1).map((b, i) => (b.at - today[i].at) / MIN);
      const latest = gaps[gaps.length - 1];
      // 가장 최근 간격과 편차 범위 안에서 같은 직전 간격들(최대 3개)의 평균
      const run = [latest];
      for (let i = gaps.length - 2; i >= 0 && run.length < 3 && Math.abs(gaps[i] - latest) <= dm.intervalTolMin; i--) run.push(gaps[i]);
      const recent = run.reduce((a, b) => a + b, 0) / run.length;
      const changed = recent >= dm.intervalMin * REGIME_FACTOR || recent <= dm.intervalMin / REGIME_FACTOR;
      if (changed && !skippedEmpty(today, recent, dm, lagMed)) {
        intervalMin = recent;
        intervalSource = 'today';
      }
    }
    // 마지막 묶음 (당일 도착이 없으면 평시 같은 시각의 묶음)
    let lastAt: number;
    const last = today[today.length - 1];
    if (last) lastAt = last.at;
    else {
      const day0 = kstDayStart(now);
      const tod = (now - day0) / MIN;
      const before = dm.burstTodMin.filter((t) => t <= tod);
      lastAt = before.length ? day0 + before[before.length - 1] * MIN : day0 + (Math.min(...dm.burstTodMin) - intervalMin) * MIN;
    }
    // 적재 한도: 직전 차의 마감(가장 긴 '마감 → 도착'으로 잡아도) 전에 들어온 빌이 아직 남아 있으면 가득 찼던 것
    // 마지막 묶음이 아직 내리는 중이면(같은 차의 빌이 더 도착할 수 있음) 그 앞 묶음으로 판단한다
    const waiting = queue.filter((q) => q.entry <= now);
    const unloading = !!last && (now - last.at) / MIN <= dm.spreadMin;
    const ref = unloading ? today[today.length - 2] : last;
    const full = !!ref && waiting.some((q) => q.entry <= ref.at - lagMax * MIN);
    const capacity = full ? ref!.n : null;
    out.dispatch[cluster] = { intervalMin: Math.round(intervalMin * 10) / 10, intervalSource, capacity, full, waiting: waiting.length };
    if (full) for (const g of gateCodes) if (transitClusterOf(g) === cluster && waiting.some((q) => q.gate === g)) out.throttled.push(g);

    let head = 0;
    const load = (cutoff: number, room: number, times: number[]) => {
      while (head < queue.length && queue[head].entry <= cutoff && room > 1e-9) {
        const q = queue[head];
        const take = Math.min(q.mass, room);
        for (const t of times) arrive(q.gate, q.origin, t, take / times.length);
        q.mass -= take;
        room -= take;
        if (q.mass <= 1e-9) head++;
      }
    };
    // 내리는 중인 차: 그 마감 전에 들어온 나머지 빌은 지금 도착한다고 본다
    if (unloading) load(last!.at - lagMed * MIN, capacity === null ? Infinity : Math.max(0, capacity - last!.n), [0]);
    let cutoff = lastAt - lagMed * MIN + intervalMin * MIN;
    // 올 때가 지났는데 오지 않았으면 곧 온다고 본다
    if (cutoff + lagMax * MIN < now) cutoff = now - lagMed * MIN;
    const lagPoints = lags.length <= 9 ? lags : Array.from({ length: 9 }, (_, i) => quantile(lags, (i + 0.5) / 9));
    for (; cutoff <= now + opts.horizonMin * MIN && head < queue.length; cutoff += intervalMin * MIN) {
      const base = (cutoff - now) / MIN + dm.offsetMin;
      const ahead = lagPoints.map((l) => base + l).filter((t) => t >= 0);
      load(cutoff, capacity ?? Infinity, ahead.length ? ahead : [0]);
    }
  }

  for (const g of gateCodes) {
    for (let i = 0; i < n; i++) {
      out.buckets[g][i] = Math.round((out.parts.transit[g][i] + out.parts.upstream[g][i] + out.parts.inflow[g][i]) * 10) / 10;
    }
  }
  return out;
}

/**
 * 최근 간격이 평시의 정수배이고 그 사이 마감 때 기다리던 빌이 없었다면, 빈 차가 지나간 것(도착 묶음이 생기지 않음)으로 본다.
 * 그때는 간격이 바뀐 것이 아니다.
 */
function skippedEmpty(today: Burst[], recentMin: number, dm: DispatchModel, lagMed: number): boolean {
  const k = Math.round(recentMin / dm.intervalMin);
  if (k < 2 || Math.abs(recentMin - k * dm.intervalMin) > dm.intervalTolMin) return false;
  const last = today[today.length - 1], prev = today[today.length - 2];
  // 직전 묶음의 마감 뒤 (k − 1)번째 마감까지 들어온 빌이 마지막 묶음에 없었으면 빈 차
  const lastSkippedCutoff = prev.at - lagMed * MIN + (k - 1) * dm.intervalMin * MIN;
  return last.firstEntry > lastSkippedCutoff;
}
