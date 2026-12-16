/**
 * 아직 팔리지 않은 물량: 예측 범위(3시간) 안에 새로 팔려서 인도장에 도착하고 고객이 찾으러 올 빌의 기댓값.
 * 진행 중인 빌만 세면 뒤쪽 구간일수록 도착 · 수령이 실제보다 적게 나온다 (그 구간에 올 빌이 아직 팔리지 않았다).
 *
 * 계산 (ADR-004의 설명 가능한 규칙):
 *   앞으로 팔릴 건수 = 평시 같은 시각대의 판매 속도 × 판매형태 · 경로 비율
 *   어느 편의 빌인가 = 당일 운항편에 "평시 그 터미널 편 하나가 출국 몇 분 전에 그 종류로 판 건수"의 비율대로 나눈다
 *   도착 시각 = 판매 시각부터 진행 중인 빌과 같은 흐름 계산 (arrival.ts의 `inflow`)
 *   수령 시각 = 출국 시각(변경 반영) − 선행시간 분포, 단 판매 + 15분보다 이르지 않게
 *
 * 결과는 모두 추정값(평시 패턴의 기댓값)이다. I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다.
 */
import { GATES, kstDayStart, parseDbTime, SALE_TYPES, STANDARD_PATHS, type FlightRow, type GateCode, type Route, type SaleType } from '@ax/shared';
import type { BillState, BillStore } from '../store.js';
import type { Inflow } from './arrival.js';
import { flightKey, flightKeyOf, type FlightLoadModel } from './nextday.js';
import { BIN_MIN, MIN_AFTER_SALE_MIN, leadMinOfBin, type LeadModel } from './pickup.js';

const MIN = 60_000;
const DAY_MIN = 24 * 60;
/** 판매 시점을 나누는 간격(분) */
const SLOT_MIN = BIN_MIN;
/** 판매 속도를 고르게 하는 창: 앞뒤 이 칸 수(10분 칸)까지 평균 → 앞뒤 30분, 모두 70분. 평시 기준이 하루치뿐이라 한 칸만 보면 우연 변동이 크다 */
const RATE_SMOOTH_BINS = 3;
/** 직행 / 통물 경유가 갈리는 상태 */
const FORK = 'P07';
type Terminal = FlightRow['TMNL_CD'];
const TERMINALS: readonly Terminal[] = ['T1', 'CON', 'T2'];

/** 판매형태 · 경로 한 종류와 평시 비율 */
export interface SaleKind { saleType: SaleType; route: Route; /** 평시 판매 중 이 종류의 비율 (합 1) */ share: number }

/** 평시 판매 패턴 */
export interface SalesModel {
  /**
   * rateBins[i] = 평시 하루 중 [i·10, (i+1)·10)분에 팔린 건수 (앞뒤 30분 칸과 평균한 값, 144칸).
   * 표본이 없으면 빈 배열
   */
  rateBins: number[];
  /** 판매형태 · 경로 종류 (표준 경로 순서) */
  kinds: SaleKind[];
  /**
   * gapBins[터미널][kinds 순번][i] = 평시 그 터미널 편 하나가 출국(계획) [i·10, (i+1)·10)분 전에 그 종류로 판 건수.
   * 당일 편들 사이에 판매를 나누는 비율로만 쓴다
   */
  gapBins: Record<Terminal, number[][]>;
  /** 표본 빌 수 (판매 시각 · 출국 시각 · 경로 · 운항편을 모두 아는 판매취소 아닌 빌) */
  sampled: number;
}

export interface UnsoldForecast {
  /** 앞으로 팔릴 빌 (판매 슬롯 · 판매형태 · 경로 · 인도장별 기댓값). `forecastArrivals`의 `inflow`로 넘겨 도착을 계산한다 */
  inflow: Inflow[];
  /** pickups[gate][i] = 아직 팔리지 않은 빌 중 i번째 구간에 찾으러 올 건수 (기댓값, 반올림 전) */
  pickups: Record<GateCode, number[]>;
  /** 예측 범위 안에 더 팔릴 것으로 본 빌 수 (기댓값) */
  expectedSales: number;
}

const gateCodes = () => Object.keys(GATES) as GateCode[];
const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes().map((g) => [g, make()])) as Record<GateCode, T>;
const perTerminal = <T>(make: () => T) => Object.fromEntries(TERMINALS.map((t) => [t, make()])) as Record<Terminal, T>;
const isSaleCanceled = (bills: { bill: string }[]) => bills.length > 0 && bills[bills.length - 1].bill === '08';
const KIND_LIST: { saleType: SaleType; route: Route }[] = SALE_TYPES.flatMap((saleType) =>
  (Object.keys(STANDARD_PATHS[saleType]) as Route[]).map((route) => ({ saleType, route })));

/** 빌이 간 경로. 전시통물은 통물 경유뿐이고, 대면 · 전시점은 갈림길(P07)의 상품위치로 안다. 갈림길 전이면 null */
function routeOf(b: BillState): Route | null {
  if (!b.saleType) return null;
  const routes = Object.keys(STANDARD_PATHS[b.saleType]) as Route[];
  if (routes.length === 1) return routes[0];
  const fork = b.segments.find((s) => s.stateId === FORK);
  return fork ? (fork.loc === '22' ? 'viaCenter' : 'direct') : null;
}

const emptyModel = (): SalesModel => ({ rateBins: [], kinds: [], gapBins: perTerminal(() => []), sampled: 0 });

/**
 * 평시 이력과 평시 운항편에서 판매 패턴을 만든다.
 * 표본: 판매취소가 아니고 판매 시각 · 출국 시각을 알며 출국 전에 팔렸고, 경로가 정해졌고, 평시 운항편(결항 제외)과 맞는 빌.
 * 평시 운항편이 없으면 편 단위로 나눌 수 없어 빈 모델이다.
 */
export function buildSalesModel(baseline: BillStore, baselineFlights: FlightRow[]): SalesModel {
  const flights = new Map<string, FlightRow>();
  const flightCount = perTerminal(() => 0);
  for (const f of baselineFlights) {
    if (f.FLGT_STAT_CD === 'CNL') continue;
    flights.set(flightKey(f.DPTR_DT, f.FLGT_NO), f);
    flightCount[f.TMNL_CD] += 1;
  }
  const raw = new Array<number>(DAY_MIN / SLOT_MIN).fill(0);
  const kindCount = KIND_LIST.map(() => 0);
  const gap = perTerminal(() => KIND_LIST.map(() => [] as number[]));
  let sampled = 0;
  for (const b of baseline.bills.values()) {
    if (b.saleAt === null || b.dep === null || b.dep < b.saleAt || isSaleCanceled(b.segments)) continue;
    const route = routeOf(b);
    const key = flightKeyOf(b);
    const f = key ? flights.get(key) : undefined;
    if (!route || !f) continue;
    const k = KIND_LIST.findIndex((x) => x.saleType === b.saleType && x.route === route);
    const bins = gap[f.TMNL_CD][k];
    const gi = Math.floor((b.dep - b.saleAt) / MIN / BIN_MIN);
    while (bins.length <= gi) bins.push(0);
    bins[gi] += 1 / flightCount[f.TMNL_CD];
    raw[Math.floor((b.saleAt - kstDayStart(b.saleAt)) / MIN / SLOT_MIN)] += 1;
    kindCount[k] += 1;
    sampled += 1;
  }
  if (!sampled) return emptyModel();
  const rateBins = raw.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = i - RATE_SMOOTH_BINS; j <= i + RATE_SMOOTH_BINS; j++) if (j >= 0 && j < raw.length) { sum += raw[j]; n++; }
    return sum / n;
  });
  return { rateBins, kinds: KIND_LIST.map((k, i) => ({ ...k, share: kindCount[i] / sampled })), gapBins: gap, sampled };
}

/**
 * 아직 팔리지 않은 빌의 판매(→ 도착 계산용 inflow)와 수령을 낸다. 수령의 구간 규칙은 forecastPickups와 같다.
 *
 * - 판매 시점: now부터 10분 슬롯으로 나누고 슬롯 가운데 시각에 팔린다고 본다.
 *   슬롯의 건수 = rateBins[슬롯 가운데의 하루 중 시각] × 종류 비율.
 * - 편: 결항이 아니고 아직 출발하지 않은 편에, gapBins[터미널][종류][(계획 출발 − 슬롯 가운데)가 속한 구간]의 비율대로 나눈다.
 *   그 종류를 팔 수 있는 편이 하나도 없으면(비율 합 0) 그 슬롯의 그 종류는 팔리지 않는다고 본다.
 * - 인도장: 그 편의 빌이 now까지 팔린 것이 있으면 그 빌들의 인도장 비율, 없으면 터미널의 평시 인도장 비율.
 * - 수령: 변경 출발 − 선행시간(pickup.ts와 같은 규칙), 슬롯 가운데 + 15분 이상. 예측 범위를 넘는 몫은 버린다.
 *   구간은 `startAt`(없으면 now)부터 자르고 startAt + horizonMin을 넘는 몫은 버린다 (결정 #33).
 * - 운항편은 호출하는 쪽이 고른다: 예측 범위가 자정을 넘으면 다음 날 운항편도 함께 넘긴다 (결정 #32, index.ts).
 */
export function forecastUnsold(input: {
  /** 이미 팔린 빌의 인도장을 본다 (now까지의 이력만) */
  store: BillStore;
  /** 당일 운항편 */
  flights: FlightRow[];
  /** 터미널의 평시 인도장 비율(gateShare)만 쓴다 */
  load: Pick<FlightLoadModel, 'gateShare'>;
  sales: SalesModel;
  lead: LeadModel;
  now: number;
  horizonMin: number;
  bucketMin: number;
  /** 첫 구간 시작 (epoch ms, now 이하). 없으면 now. 30분 경계에 맞출 때 now가 속한 경계 (결정 #33) */
  startAt?: number;
}): UnsoldForecast {
  const { load, sales, lead, now, horizonMin, bucketMin } = input;
  const startAt = Math.min(input.startAt ?? now, now);
  const n = Math.max(0, Math.ceil(horizonMin / bucketMin));
  const out: UnsoldForecast = { inflow: [], pickups: perGate(() => new Array<number>(n).fill(0)), expectedSales: 0 };
  if (n === 0 || !sales.sampled) return out;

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

  const flights: { tmnl: Terminal; schd: number; dep: number; shares: [GateCode, number][] }[] = [];
  for (const f of input.flights) {
    if (f.FLGT_STAT_CD === 'CNL') continue;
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
    if (shares.length) flights.push({ tmnl: f.TMNL_CD, schd: parseDbTime(f.SCHD_DPTR_DTTM), dep, shares });
  }

  const put = (buckets: number[], at: number, amount: number) => {
    if (at < now) return;
    const fromStart = (at - startAt) / MIN;
    if (fromStart > horizonMin) return;
    buckets[Math.min(n - 1, Math.floor(fromStart / bucketMin))] += amount;
  };

  const slots = Math.ceil(horizonMin / SLOT_MIN);
  for (let s = 0; s < slots; s++) {
    const saleAt = now + (s + 0.5) * SLOT_MIN * MIN;
    const rate = sales.rateBins[Math.floor((saleAt - kstDayStart(saleAt)) / MIN / SLOT_MIN)] ?? 0;
    if (!(rate > 0)) continue;
    const earliest = saleAt + MIN_AFTER_SALE_MIN * MIN;
    sales.kinds.forEach((kind, k) => {
      const weights = flights.map((f) => {
        const gi = Math.floor((f.schd - saleAt) / MIN / BIN_MIN);
        return gi >= 0 ? sales.gapBins[f.tmnl][k]?.[gi] ?? 0 : 0;
      });
      const total = weights.reduce((a, b) => a + b, 0);
      if (!(total > 0) || !(kind.share > 0)) return;
      flights.forEach((f, i) => {
        if (!weights[i]) return;
        const count = (rate * kind.share * weights[i]) / total;
        out.expectedSales += count;
        for (const [gate, share] of f.shares) {
          const amount = count * share;
          out.inflow.push({ at: saleAt, saleType: kind.saleType, route: kind.route, gate, amount });
          for (let j = 0; j < lead.bins.length; j++) {
            if (lead.bins[j]) put(out.pickups[gate], Math.max(f.dep - leadMinOfBin(j) * MIN, earliest), amount * lead.bins[j]);
          }
        }
      });
    });
  }
  return out;
}
