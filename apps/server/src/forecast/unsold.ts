/**
 * 아직 팔리지 않은 물량: 예측 범위(3시간) 안에 새로 팔려서 인도장에 도착하고 고객이 찾으러 올 빌의 기댓값.
 * 진행 중인 빌만 세면 뒤쪽 구간일수록 도착 · 수령이 실제보다 적게 나온다 (그 구간에 올 빌이 아직 팔리지 않았다).
 *
 * 계산 (ADR-004의 설명 가능한 규칙):
 *   편별 앞으로 팔릴 건수 = 편당 평시 물량 × 평시에 그 시점(출국 몇 분 전)에 팔린 비율
 *   도착 시각 = 판매 시각 + 평시 "판매 → 인도장 도착" 소요 분포
 *   수령 시각 = 출국 시각(변경 반영) − 선행시간 분포, 단 판매 + 15분보다 이르지 않게
 *
 * 결과는 모두 추정값(평시 패턴의 기댓값)이다. I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다.
 */
import { GATES, parseDbTime, type FlightRow, type GateCode } from '@ax/shared';
import type { BillStore } from '../store.js';
import { flightKey, flightKeyOf, type FlightLoadModel } from './nextday.js';
import { BIN_MIN, MIN_AFTER_SALE_MIN, leadMinOfBin, type LeadModel } from './pickup.js';

const MIN = 60_000;
const ARRIVED = 'P13';
/** 판매 시점을 나누는 간격(분) */
const SLOT_MIN = BIN_MIN;

/** 평시 판매 시점과 판매 뒤 인도장 도착까지 걸린 시간 */
export interface SalesModel {
  /** gapBins[i] = 출국(판매빌의 계획 출국 시각) [i·10, (i+1)·10)분 전에 팔린 빌의 비율. 합 1. 표본이 없으면 빈 배열 */
  gapBins: number[];
  /**
   * toGateBins[인도장][i] = 판매 뒤 [i·10, (i+1)·10)분에 인도장에 도착(P13)한 빌의 비율.
   * 합 = 그 인도장 빌 중 도착한 비율 (취소 · 미도착만큼 1보다 작다). 표본이 없으면 빈 배열
   */
  toGateBins: Record<GateCode, number[]>;
  /** 판매 시점 표본 빌 수 */
  sampled: number;
}

export interface UnsoldForecast {
  /** arrivals[gate][i] = 아직 팔리지 않은 빌 중 i번째 구간에 인도장에 도착할 건수 (기댓값, 반올림 전) */
  arrivals: Record<GateCode, number[]>;
  /** pickups[gate][i] = 아직 팔리지 않은 빌 중 i번째 구간에 찾으러 올 건수 (기댓값, 반올림 전) */
  pickups: Record<GateCode, number[]>;
  /** 예측 범위 안에 더 팔릴 것으로 본 빌 수 (기댓값) */
  expectedSales: number;
}

const gateCodes = () => Object.keys(GATES) as GateCode[];
const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes().map((g) => [g, make()])) as Record<GateCode, T>;
const isSaleCanceled = (bills: { bill: string }[]) => bills.length > 0 && bills[bills.length - 1].bill === '08';

/**
 * 평시 이력에서 판매 시점 분포와 판매 → 인도장 도착 소요 분포를 만든다.
 * 표본: 판매취소가 아니고 판매 시각 · 출국 시각을 알며 출국 전에 팔린 빌. 도착 소요는 그중 인도장을 아는 빌.
 */
export function buildSalesModel(baseline: BillStore): SalesModel {
  const gap: number[] = [];
  const toGate = perGate<number[]>(() => []);
  const gateBills = perGate(() => 0);
  let sampled = 0;
  const add = (bins: number[], i: number) => {
    while (bins.length <= i) bins.push(0);
    bins[i] += 1;
  };
  for (const b of baseline.bills.values()) {
    if (b.saleAt === null || b.dep === null || b.dep < b.saleAt || isSaleCanceled(b.segments)) continue;
    add(gap, Math.floor((b.dep - b.saleAt) / MIN / BIN_MIN));
    sampled += 1;
    if (!b.gate) continue;
    gateBills[b.gate] += 1;
    const arrived = b.segments.find((s) => s.stateId === ARRIVED);
    if (arrived && arrived.start >= b.saleAt) add(toGate[b.gate], Math.floor((arrived.start - b.saleAt) / MIN / BIN_MIN));
  }
  return {
    gapBins: gap.map((v) => v / sampled),
    toGateBins: Object.fromEntries(gateCodes().map((g) => [g, toGate[g].map((v) => v / gateBills[g])])) as Record<GateCode, number[]>,
    sampled,
  };
}

/**
 * 아직 팔리지 않은 빌의 도착 · 수령을 인도장별 · bucketMin 구간별 기댓값으로 낸다. 구간 규칙은 forecastArrivals · forecastPickups와 같다.
 *
 * - 운항편: 결항이 아니고 아직 출발하지 않은 편. 판매 시점은 계획 출발시각, 수령 시각은 변경 출발시각 기준.
 * - 판매 시점: now부터 10분 슬롯으로 나누고 슬롯 가운데 시각에 팔린다고 본다.
 *   슬롯의 건수 = billsPerFlight[터미널] × gapBins[(계획 출발 − 슬롯 가운데)가 속한 구간].
 * - 인도장: 그 편의 빌이 now까지 팔린 것이 있으면 그 빌들의 인도장 비율, 없으면 터미널의 평시 인도장 비율.
 * - 도착: 슬롯 가운데 + toGateBins 구간의 가운데 값. 수령: 변경 출발 − 선행시간(pickup.ts와 같은 규칙), 슬롯 가운데 + 15분 이상.
 * - 예측 범위를 넘는 몫은 버린다.
 */
export function forecastUnsold(input: {
  /** 이미 팔린 빌의 인도장을 본다 (now까지의 이력만) */
  store: BillStore;
  /** 당일 운항편 */
  flights: FlightRow[];
  load: FlightLoadModel;
  sales: SalesModel;
  lead: LeadModel;
  now: number;
  horizonMin: number;
  bucketMin: number;
}): UnsoldForecast {
  const { load, sales, lead, now, horizonMin, bucketMin } = input;
  const n = Math.max(0, Math.ceil(horizonMin / bucketMin));
  const out: UnsoldForecast = { arrivals: perGate(() => new Array<number>(n).fill(0)), pickups: perGate(() => new Array<number>(n).fill(0)), expectedSales: 0 };
  if (n === 0 || !sales.gapBins.length) return out;

  // 편별로 이미 팔린 빌의 인도장 건수
  const soldGates = new Map<string, Map<GateCode, number>>();
  for (const b of input.store.bills.values()) {
    if (!b.gate) continue;
    const passed = b.segments.filter((s) => s.start <= now);
    if (!passed.length || isSaleCanceled(passed)) continue;
    const key = flightKeyOf(b);
    if (!key) continue;
    let m = soldGates.get(key);
    if (!m) soldGates.set(key, (m = new Map()));
    m.set(b.gate, (m.get(b.gate) ?? 0) + 1);
  }

  const put = (buckets: number[], at: number, amount: number) => {
    const aheadMin = (at - now) / MIN;
    if (aheadMin < 0 || aheadMin > horizonMin) return;
    buckets[Math.min(n - 1, Math.floor(aheadMin / bucketMin))] += amount;
  };

  const slots = Math.ceil(horizonMin / SLOT_MIN);
  for (const f of input.flights) {
    if (f.FLGT_STAT_CD === 'CNL') continue;
    const perFlight = load.billsPerFlight[f.TMNL_CD];
    if (!(perFlight > 0)) continue;
    const schd = parseDbTime(f.SCHD_DPTR_DTTM);
    const dep = parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM);
    if (dep <= now) continue;

    const sold = soldGates.get(flightKey(f.DPTR_DT, f.FLGT_NO));
    let shares: [GateCode, number][];
    if (sold) {
      let total = 0;
      for (const c of sold.values()) total += c;
      shares = [...sold].map(([g, c]) => [g, c / total]);
    } else {
      shares = gateCodes().flatMap((g): [GateCode, number][] => {
        const share = load.gateShare[f.TMNL_CD][g];
        return share ? [[g, share]] : [];
      });
    }
    if (!shares.length) continue;

    for (let k = 0; k < slots; k++) {
      const saleAt = now + (k + 0.5) * SLOT_MIN * MIN;
      const gi = Math.floor((schd - saleAt) / MIN / BIN_MIN);
      const count = gi >= 0 ? perFlight * (sales.gapBins[gi] ?? 0) : 0;
      if (!count) continue;
      out.expectedSales += count;
      const earliest = saleAt + MIN_AFTER_SALE_MIN * MIN;
      for (const [gate, share] of shares) {
        const amount = count * share;
        const toGate = sales.toGateBins[gate];
        for (let j = 0; j < toGate.length; j++) {
          if (toGate[j]) put(out.arrivals[gate], saleAt + (j + 0.5) * BIN_MIN * MIN, amount * toGate[j]);
        }
        for (let i = 0; i < lead.bins.length; i++) {
          if (lead.bins[i]) put(out.pickups[gate], Math.max(dep - leadMinOfBin(i) * MIN, earliest), amount * lead.bins[i]);
        }
      }
    }
  }
  return out;
}
