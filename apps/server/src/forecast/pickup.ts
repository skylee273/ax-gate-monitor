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
const DELIVERED = 'P14';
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

/**
 * 평시 이력에서 인도된 빌의 (출국 시각 − 인도 시각)을 모아 10분 간격 분포를 만든다.
 *
 * 전제: baseline은 **평시(정체 없는 날) 이력만** 담고 있어야 한다. 인도 시각은 고객이 온 시각이 아니라
 * 줄을 서고 물건을 받은 시각이므로 줄 선 시간이 섞여 있다. 정체가 있던 날의 이력을 쓰면 선행시간이 실제보다 짧게 나온다.
 *
 * 출국 시각은 판매빌 헤더의 DPTR_DTTM(계획 출발)이다. 지연된 편의 고객은 변경된 출발시각에 맞춰 오므로
 * 그만큼 선행시간이 짧게 잡힌다. 출국 뒤에 인도된 것으로 나오는 빌(선행시간 < 0)은 표본에서 뺀다.
 * 표본이 30건 미만이면 fallback의 중앙값을 꼭짓점, 퍼짐의 2배를 한쪽 너비로 하는 삼각 분포를 쓴다.
 */
export function buildLeadModel(baseline: BillStore | null, fallback: Settings['pickupLead']): LeadModel {
  const leads: number[] = [];
  if (baseline) {
    for (const b of baseline.bills.values()) {
      if (b.dep === null) continue;
      const done = b.segments.find((s) => s.stateId === DELIVERED);
      if (!done) continue;
      const lead = (b.dep - done.start) / MIN;
      if (lead >= 0) leads.push(lead);
    }
  }
  if (leads.length < MIN_SAMPLES) return defaultModel(fallback);
  leads.sort((a, b) => a - b);
  const bins = new Array<number>(Math.floor(leads[leads.length - 1] / BIN_MIN) + 1).fill(0);
  for (const l of leads) bins[Math.floor(l / BIN_MIN)] += 1 / leads.length;
  const mid = leads.length >> 1;
  const medianMin = leads.length % 2 ? leads[mid] : (leads[mid - 1] + leads[mid]) / 2;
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
 * - 분포의 bins[i] 몫은 선행시간 i·10분(구간의 아래 끝)으로 보고 `출국 − i·10분`에 넣는다.
 *   단 판매 + 15분보다 이르면 판매 + 15분으로 올린다.
 * - 오는 시각이 now보다 이전인 몫은 backlog에 더한다.
 */
export function forecastPickups(
  store: BillStore, flights: FlightRow[], lead: LeadModel, now: number,
  opts: { horizonMin: number; bucketMin: number },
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
    let counted = 0;
    for (let i = 0; i < lead.bins.length; i++) {
      const share = lead.bins[i];
      if (!share) continue;
      const aheadMin = (Math.max(dep.at - i * BIN_MIN * MIN, earliest) - now) / MIN;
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
