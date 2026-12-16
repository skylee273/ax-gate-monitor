/**
 * 고객 수령 예측: 고객이 언제 인도장에 찾으러 올지 추정해 인도장별 · 시간 구간별 건수로 묶는다.
 * 오는 시각 = 출국 시각 − 선행시간. 선행시간은 값 하나가 아니라 분포이므로 빌 하나를 분포대로 나누어 넣는다 (ADR-004).
 * 결과는 모두 추정값(기댓값)이다. I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다.
 * 고객을 식별하는 값(빌번호 등)은 결과에 넣지 않는다. 편명과 건수만 쓴다.
 */
import { GATES, parseDbTime, type FlightRow, type GateCode, type Settings } from '@ax/shared';
import { isTerminalState, type BillState, type BillStore } from '../store.js';

const MIN = 60_000;
/** 선행시간 분포의 구간 너비(분) */
export const BIN_MIN = 10;
/** 이력으로 분포를 만드는 데 필요한 최소 표본 수 */
const MIN_SAMPLES = 30;
/** 기본 삼각 분포의 한쪽 너비 = spreadMin × 이 값 (100 · 30이면 40~160분) */
const SPREAD_TO_HALF_WIDTH = 2;
/**
 * 판매 뒤 인도장까지 오는 데 걸리는 최소 시간(분). ⚠ 가정값 (시뮬레이터와 같은 값, 실측 전).
 * 출국 직전에 산 빌의 오는 시각을 판매 이전이나 현재 시각 이전으로 두지 않기 위한 하한이다.
 */
export const MIN_AFTER_SALE_MIN = 15;
/**
 * 분포의 bins[i] 몫을 선행시간 몇 분으로 볼지. 구간 [i·10, (i+1)·10)의 가운데 (i·10 + 5분).
 * 아래 끝으로 보면 고객이 평균 5분 늦게 오는 것으로 치우친다.
 * pickup · nextday · unsold가 같은 규칙을 쓰도록 한 곳에 둔다.
 */
export const leadMinOfBin = (i: number) => (i + 0.5) * BIN_MIN;
const DELIVERED = 'P14';
const ARRIVED = 'P13';
const TOP_DRIVERS = 5;

/** 선행시간(출국 몇 분 전에 찾으러 오는가) 분포 */
export interface LeadModel {
  /** 10분 간격 구간의 비율. 합 = 1. bins[i] = 선행시간이 [i*10, (i+1)*10)분인 비율 */
  bins: number[];
  medianMin: number;
  /** 'history' 평시 이력에서 계산 · 'default' 설정 기본값 사용 */
  source: 'history' | 'default';
}

export interface PickupDriver { flightNo: string; depTime: number; delayed: boolean; count: number }

export interface PickupForecast {
  /** buckets[gate][i] = i번째 구간에 찾으러 올 것으로 보는 건수 (기댓값, 소수 첫째 자리) */
  buckets: Record<GateCode, number[]>;
  /** 이미 올 시각이 지났는데 아직 인도되지 않은 건수 (지금 줄에 있거나 물건을 기다리는 고객) */
  backlog: Record<GateCode, number>;
  /** 인도장별로 수요가 큰 편 상위 5개. count = 그 편의 backlog + 예측 범위 안 수요 */
  drivers: Record<GateCode, PickupDriver[]>;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const gateCodes = () => Object.keys(GATES) as GateCode[];
const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes().map((g) => [g, make()])) as Record<GateCode, T>;

/** 꼭짓점 mode, 한쪽 너비 half인 좌우 대칭 삼각 분포의 누적값 */
function triangleCdf(x: number, mode: number, half: number): number {
  if (x <= mode - half) return 0;
  if (x >= mode + half) return 1;
  const d = x <= mode ? x - (mode - half) : mode + half - x;
  const tail = (d * d) / (2 * half * half);
  return x <= mode ? tail : 1 - tail;
}

function defaultModel(fallback: Settings['pickupLead']): LeadModel {
  const half = Math.max(fallback.spreadMin * SPREAD_TO_HALF_WIDTH, 1e-9);
  const n = Math.max(1, Math.ceil((fallback.medianMin + half) / BIN_MIN));
  const bins: number[] = [];
  for (let i = 0; i < n; i++) {
    bins.push(triangleCdf((i + 1) * BIN_MIN, fallback.medianMin, half) - triangleCdf(i * BIN_MIN, fallback.medianMin, half));
  }
  // 0분 아래로 내려간 부분은 잘라내고 합을 1로 맞춘다
  const total = bins.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    const only = new Array<number>(Math.floor(Math.max(0, fallback.medianMin) / BIN_MIN) + 1).fill(0);
    only[only.length - 1] = 1;
    return { bins: only, medianMin: fallback.medianMin, source: 'default' };
  }
  return { bins: bins.map((v) => v / total), medianMin: fallback.medianMin, source: 'default' };
}

/** 선행시간 표본 하나. observed = false면 "적어도 min분"이라는 것만 안다 (중도절단) */
interface LeadSample { min: number; observed: boolean }

/** 창구에서 한 건을 처리하는 시간(분). 창구 설정을 모르면 0 */
const serviceMinOf = (gates: Settings['gates'] | undefined, gate: GateCode | null) =>
  gates && gate ? 60 / Math.max(gates[gate].perCounterPerHour, 1e-9) : 0;
/** 물건 도착 뒤 이 시간(창구 처리시간의 배수) 안에 인도됐으면 고객이 먼저 와 있던 것으로 본다. ⚠ 가정값 */
const WAITING_SERVICE_TIMES = 2;

/**
 * 절단 표본을 반영한 분포 (Kaplan–Meier): 작은 값부터 보면서, 관측 표본은 "그때까지 남은 표본 중 1건"만큼 몫을 받는다.
 * 절단 표본은 몫을 받지 않고 남은 표본 수만 줄이므로, 그 몫은 더 큰 선행시간의 관측 표본에 나누어진다.
 * 가장 큰 값이 절단 표본이라 끝까지 남은 몫은 그 값에 둔다.
 */
function censoredDistribution(samples: LeadSample[]): { min: number; share: number }[] {
  const sorted = [...samples].sort((a, b) => a.min - b.min || Number(b.observed) - Number(a.observed));
  const out: { min: number; share: number }[] = [];
  let remaining = sorted.length;
  let alive = 1;
  for (const s of sorted) {
    if (s.observed) {
      out.push({ min: s.min, share: alive / remaining });
      alive -= alive / remaining;
    }
    remaining -= 1;
  }
  if (alive > 1e-12 && sorted.length) out.push({ min: sorted[sorted.length - 1].min, share: alive });
  return out;
}

/**
 * 평시 이력에서 인도된 빌의 선행시간(출국 몇 분 전에 왔는가)을 모아 10분 간격 분포를 만든다.
 *
 * 고객이 온 시각은 데이터에 없고 인도 시각(P14)만 있다. 인도 시각은 고객이 온 뒤 줄을 서고 처리가 끝난 시각이며,
 * 고객이 물건보다 먼저 왔다면 물건 도착(P13) 직후다. 그래서 `gates`(창구 설정)를 주면:
 * - 물건 도착 뒤 `2 × 창구 처리시간` 안에 인도된 빌 → 고객이 먼저 와서 물건을 기다렸다고 본다.
 *   선행시간은 "(출국 − 물건 도착) 이상"이라는 것만 아는 절단 표본이다.
 * - 그 밖의 빌 → 선행시간 = 출국 − 인도 시각 + 창구 처리시간 (인도 시각을 처리가 끝난 시각으로 본다. ⚠ 가정)
 * `gates`를 주지 않으면 모든 빌을 `출국 − 인도 시각` 그대로 센다 (물건을 기다린 시간이 섞여 실제보다 짧게 나온다).
 *
 * 전제: baseline은 **평시(정체 없는 날) 이력만** 담고 있어야 한다. 줄 선 시간은 빼지 못하므로
 * 정체가 있던 날의 이력을 쓰면 선행시간이 실제보다 짧게 나온다.
 *
 * 출국 시각은 판매빌 헤더의 DPTR_DTTM(계획 출발)이다. 지연된 편의 고객은 변경된 출발시각에 맞춰 오므로
 * 그만큼 선행시간이 짧게 잡힌다. 출국 뒤로 나오는 표본(선행시간 < 0)은 뺀다.
 * 관측 표본이 30건 미만이면 fallback의 중앙값을 꼭짓점, 퍼짐의 2배를 한쪽 너비로 하는 삼각 분포를 쓴다.
 */
export function buildLeadModel(baseline: BillStore | null, fallback: Settings['pickupLead'], gates?: Settings['gates']): LeadModel {
  const samples: LeadSample[] = [];
  if (baseline) {
    for (const b of baseline.bills.values()) {
      if (b.dep === null) continue;
      const done = b.segments.find((s) => s.stateId === DELIVERED);
      if (!done) continue;
      const serviceMin = serviceMinOf(gates, b.gate);
      const arrived = gates ? b.segments.find((s) => s.stateId === ARRIVED) : undefined;
      const sample: LeadSample = arrived && (done.start - arrived.start) / MIN <= WAITING_SERVICE_TIMES * serviceMin
        ? { min: (b.dep - arrived.start) / MIN, observed: false }
        : { min: (b.dep - done.start) / MIN + serviceMin, observed: true };
      if (sample.min >= 0) samples.push(sample);
    }
  }
  if (samples.reduce((n, s) => n + (s.observed ? 1 : 0), 0) < MIN_SAMPLES) return defaultModel(fallback);
  const dist = censoredDistribution(samples);
  const bins = new Array<number>(Math.floor(dist[dist.length - 1].min / BIN_MIN) + 1).fill(0);
  for (const d of dist) bins[Math.floor(d.min / BIN_MIN)] += d.share;
  // 중앙값: 누적 몫이 정확히 절반에서 끊기면 그 값과 다음 값의 평균 (몫이 같을 때 표본 중앙값과 같다)
  let medianMin = dist[dist.length - 1].min;
  let cum = 0;
  for (let i = 0; i < dist.length; i++) {
    cum += dist[i].share;
    if (Math.abs(cum - 0.5) < 1e-9 && i + 1 < dist.length) { medianMin = (dist[i].min + dist[i + 1].min) / 2; break; }
    if (cum > 0.5) { medianMin = dist[i].min; break; }
  }
  return { bins, medianMin, source: 'history' };
}

interface Departure { at: number; delayed: boolean }

const depOf = (f: FlightRow) => parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM);

/**
 * 빌의 출국 시각: 그 편의 ESTM_DPTR_DTTM → SCHD_DPTR_DTTM → 헤더 DPTR_DTTM 순. 결항 편이면 'cancelled'.
 * 편명은 하루 안에서만 유일하므로, 같은 편명이 여러 날 있으면 헤더의 출국 시각과 계획 출발이 가장 가까운 것을 고른다.
 */
function departureOf(bill: BillState, byNo: Map<string, FlightRow[]>): Departure | 'cancelled' | null {
  const cands = bill.flightNo ? byNo.get(bill.flightNo) : undefined;
  let f: FlightRow | null = null;
  if (cands?.length) {
    const dep = bill.dep;
    if (dep === null) f = cands.length === 1 ? cands[0] : null;
    else {
      const dist = (c: FlightRow) => Math.abs(parseDbTime(c.SCHD_DPTR_DTTM) - dep);
      f = cands.reduce((a, c) => (dist(c) < dist(a) ? c : a));
    }
  }
  if (f) {
    if (f.FLGT_STAT_CD === 'CNL') return 'cancelled';
    const at = depOf(f);
    return { at, delayed: f.FLGT_STAT_CD === 'DLY' || at > parseDbTime(f.SCHD_DPTR_DTTM) };
  }
  return bill.dep === null ? null : { at: bill.dep, delayed: false };
}

/**
 * 인도장별 · bucketMin 구간별 수령 수요(기댓값). 구간 규칙은 forecastArrivals와 같다:
 * 구간 수 = ceil(horizonMin / bucketMin), 구간 i = [now + i·bucketMin, now + (i+1)·bucketMin),
 * 오는 시각이 now + horizonMin과 같으면 마지막 구간, 넘으면 버린다.
 *
 * - 대상: now까지의 이력으로 보아 인도 · 미인도 · 취소로 끝나지 않았고, 인도장과 출국 시각을 알며, 아직 출국 전인 빌.
 * - 분포의 bins[i] 몫은 선행시간 i·10 + 5분(구간의 가운데)으로 보고 `출국 − (i·10 + 5)분`에 넣는다.
 *   단 판매 + 15분보다 이르면 판매 + 15분으로 올린다.
 * - 오는 시각이 now보다 이전인 몫은 backlog에 더한다.
 * - `opts.gates`(창구 설정)를 주면: 물건이 인도장에 도착한 지 `2 × 창구 처리시간`이 넘었는데 인도되지 않은 빌은
 *   고객이 아직 오지 않은 것으로 보고, 이미 지난 몫을 버린 뒤 남은 몫을 1로 맞춘다 (남은 몫이 없으면 세지 않는다).
 *   줄이 길어 그보다 오래 기다리는 고객은 "아직 안 온 것"으로 잘못 볼 수 있다 (backlog가 작게 나온다).
 */
export function forecastPickups(
  store: BillStore, flights: FlightRow[], lead: LeadModel, now: number,
  opts: { horizonMin: number; bucketMin: number; gates?: Settings['gates'] },
): PickupForecast {
  const n = Math.max(0, Math.ceil(opts.horizonMin / opts.bucketMin));
  const buckets = perGate(() => new Array<number>(n).fill(0));
  const backlog = perGate(() => 0);
  const demand = perGate(() => new Map<string, PickupDriver>());

  const byNo = new Map<string, FlightRow[]>();
  for (const f of flights) {
    const a = byNo.get(f.FLGT_NO);
    if (a) a.push(f);
    else byNo.set(f.FLGT_NO, [f]);
  }

  for (const bill of store.bills.values()) {
    if (!bill.gate) continue;
    // now 이후의 이력은 보지 않는다 (지난 시각으로 다시 계산할 때 그 시각의 상태를 쓴다)
    const passed = bill.segments.filter((s) => s.start <= now);
    if (!passed.length) continue; // 아직 팔리지 않음
    if (passed[passed.length - 1].bill === '08' || passed.some((s) => isTerminalState(s.stateId))) continue;
    const dep = departureOf(bill, byNo);
    if (!dep || dep === 'cancelled' || dep.at <= now) continue;

    const earliest = (bill.saleAt ?? passed[0].start) + MIN_AFTER_SALE_MIN * MIN;
    const aheadOf = (i: number) => (Math.max(dep.at - leadMinOfBin(i) * MIN, earliest) - now) / MIN;
    // 물건이 와 있는데 인도되지 않았으면 고객이 아직 안 온 것: 지난 몫을 버리고 남은 몫을 1로 맞춘다
    let scale = 1;
    const arrived = opts.gates ? passed.find((s) => s.stateId === ARRIVED) : undefined;
    if (arrived && (now - arrived.start) / MIN > WAITING_SERVICE_TIMES * serviceMinOf(opts.gates, bill.gate)) {
      let future = 0;
      for (let i = 0; i < lead.bins.length; i++) if (lead.bins[i] && aheadOf(i) >= 0) future += lead.bins[i];
      if (future <= 0) continue; // 올 수 있는 시각이 모두 지남 (미방문 가능성)
      scale = 1 / future;
    }
    let counted = 0;
    for (let i = 0; i < lead.bins.length; i++) {
      if (!lead.bins[i]) continue;
      const aheadMin = aheadOf(i);
      if (aheadMin < 0 && scale !== 1) continue;
      const share = lead.bins[i] * scale;
      if (aheadMin < 0) backlog[bill.gate] += share;
      else if (n === 0 || aheadMin > opts.horizonMin) continue;
      else buckets[bill.gate][Math.min(n - 1, Math.floor(aheadMin / opts.bucketMin))] += share;
      counted += share;
    }
    if (bill.flightNo && counted > 0) {
      const key = `${bill.flightNo}|${dep.at}`;
      const d = demand[bill.gate].get(key);
      if (d) d.count += counted;
      else demand[bill.gate].set(key, { flightNo: bill.flightNo, depTime: dep.at, delayed: dep.delayed, count: counted });
    }
  }

  const drivers = perGate<PickupDriver[]>(() => []);
  for (const g of gateCodes()) {
    buckets[g] = buckets[g].map(round1);
    backlog[g] = round1(backlog[g]);
    drivers[g] = [...demand[g].values()]
      .map((d) => ({ ...d, count: round1(d.count) }))
      .filter((d) => d.count > 0)
      .sort((a, b) => b.count - a.count || a.depTime - b.depTime || a.flightNo.localeCompare(b.flightNo))
      .slice(0, TOP_DRIVERS);
  }
  return { buckets, backlog, drivers };
}
