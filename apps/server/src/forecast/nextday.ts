/**
 * 다음 날 예측: 인도장별 · 시간대별(0~23시, KST) 수령 물량과 권고 창구 수 (근무 편성용).
 * 다음 날 운항편 × 편당 평시 물량에, 이미 팔려 있는 빌을 반영한다.
 * 결과는 모두 추정값(기댓값)이다. `knownShare`가 낮을수록 평시 평균에 기댄 값이므로 화면 · API에서 추정임을 드러내야 한다.
 * I/O 없는 순수 함수이고 현재 시각을 쓰지 않는다 (스토어에 들어 있는 상태 그대로 본다).
 * 요일 · 계절 보정은 없다 (평시 기준이 하루치뿐이다).
 */
import { GATES, formatDbTime, parseDbTime, type FlightRow, type GateCode, type Settings } from '@ax/shared';
import { isTerminalState, type BillState, type BillStore } from '../store.js';
import { leadMinOfBin, MIN_AFTER_SALE_MIN, type LeadModel } from './pickup.js';
import { simulateQueue } from './queue.js';

const MIN = 60_000;
const HOUR_MIN = 60;
const HOURS = 24;
const TERMINALS = ['T1', 'CON', 'T2'] as const;
type Terminal = (typeof TERMINALS)[number];

/** 편 하나가 인도장에 가져오는 평시 물량 */
export interface FlightLoadModel {
  /** 터미널별 편당 평균 빌 수 */
  billsPerFlight: Record<Terminal, number>;
  /** 터미널의 빌이 어느 인도장으로 가는지 비율 (합 1). 표본이 없는 터미널은 빈 객체 */
  gateShare: Record<Terminal, Partial<Record<GateCode, number>>>;
  /** 평균을 내는 데 쓴 평시 운항편 수 (결항 제외) */
  flightsSampled: number;
}

export interface NextDayHour {
  /** 0~23 (KST) */
  hour: number;
  /** 이 시간대에 찾으러 올 것으로 보는 건수 (기댓값, 소수 첫째 자리) */
  pickups: number;
  /** 목표 대기시간을 지키는 데 필요한 창구 수 (1 이상) */
  requiredCounters: number;
  /** 설정의 창구 수로 운영했을 때 시간대 끝의 예상 대기시간(분) */
  waitMin: number;
}

export interface NextDayForecast {
  /** YYYYMMDD */
  date: string;
  gates: Record<GateCode, NextDayHour[]>; // 0~23시
  /** 이미 팔려 있어 확정된 물량의 비율 (0~1, 소수 둘째 자리). 대상일 시간대에 들어간 물량 기준 */
  knownShare: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const gateCodes = () => Object.keys(GATES) as GateCode[];
const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes().map((g) => [g, make()])) as Record<GateCode, T>;
const perTerminal = <T>(make: () => T) => Object.fromEntries(TERMINALS.map((t) => [t, make()])) as Record<Terminal, T>;

/** 운항 행의 키 (FlightRow 가정 스키마: 하루 안에서 편명은 유일) */
export const flightKey = (dptrDt: string, flgtNo: string) => `${dptrDt}|${flgtNo}`;
/** 빌이 타는 편의 키. 편명이나 출국 시각을 모르면 null */
export const flightKeyOf = (b: BillState) => (b.flightNo && b.dep !== null ? flightKey(formatDbTime(b.dep, 8), b.flightNo) : null);
const isSaleCanceled = (b: BillState) => b.segments.length > 0 && b.segments[b.segments.length - 1].bill === '08';

function indexFlights(flights: FlightRow[]): Map<string, FlightRow> {
  const m = new Map<string, FlightRow>();
  for (const f of flights) m.set(flightKey(f.DPTR_DT, f.FLGT_NO), f);
  return m;
}

/**
 * 평시 이력에서 터미널별 편당 평균 빌 수와 인도장 비율을 구한다.
 * - 편 수: 결항이 아닌 평시 운항편 (빌이 한 건도 없는 편 포함).
 * - 빌: 판매취소가 아니고, 헤더의 출국일 + 편명이 평시 운항편과 맞는 것 (미인도로 끝난 빌도 물량에 넣는다).
 * - 인도장 비율은 인도장을 아는 빌만으로 낸다.
 * `baselineFlights`가 비어 있으면 편당 건수는 0이다.
 */
export function buildFlightLoadModel(baseline: BillStore, baselineFlights: FlightRow[]): FlightLoadModel {
  const flights = perTerminal(() => 0);
  const bills = perTerminal(() => 0);
  const byGate = perTerminal(() => new Map<GateCode, number>());

  const byKey = indexFlights(baselineFlights.filter((f) => f.FLGT_STAT_CD !== 'CNL'));
  for (const f of byKey.values()) flights[f.TMNL_CD] += 1;

  for (const b of baseline.bills.values()) {
    if (isSaleCanceled(b)) continue;
    const key = flightKeyOf(b);
    const f = key ? byKey.get(key) : undefined;
    if (!f) continue;
    bills[f.TMNL_CD] += 1;
    if (b.gate) byGate[f.TMNL_CD].set(b.gate, (byGate[f.TMNL_CD].get(b.gate) ?? 0) + 1);
  }

  const billsPerFlight = perTerminal(() => 0);
  const gateShare = perTerminal<Partial<Record<GateCode, number>>>(() => ({}));
  for (const t of TERMINALS) {
    billsPerFlight[t] = flights[t] > 0 ? bills[t] / flights[t] : 0;
    let known = 0;
    for (const n of byGate[t].values()) known += n;
    for (const g of gateCodes()) {
      const n = byGate[t].get(g);
      if (n) gateShare[t][g] = n / known;
    }
  }
  return { billsPerFlight, gateShare, flightsSampled: byKey.size };
}

/**
 * 다음 날(`date`) 인도장별 · 시간대별 수령 물량과 권고 창구 수.
 *
 * - 운항편: `DPTR_DT`가 `date`이고 결항이 아닌 편만 본다. 출국 시각 = 변경 출발시각 → 계획 출발시각.
 * - 이미 팔린 빌: 판매취소 · 종료(인도 · 미인도 등) 상태가 아니고 헤더의 출국일이 `date`인 빌.
 *   출국일 + 편명으로 운항편에 붙인다. 운항 정보에 없는 편이면 헤더의 출국 시각을 쓴다. 결항 편의 빌은 뺀다.
 * - 편별 예상 물량 = max(이미 팔린 빌 수, billsPerFlight[터미널]).
 *   이미 팔린 빌은 그 빌의 인도장에 넣고(인도장을 모르면 gateShare대로), 아직 안 팔린 나머지는 gateShare대로 나눈다.
 * - 시각: 선행시간 분포 bins[i] 몫을 `출국 − (i·10 + 5)분`(구간의 가운데)에 넣는다 (pickup.ts와 같은 규칙).
 *   팔린 빌은 판매 + 15분보다 이르지 않게 한다. 대상일 0시 전으로 떨어지는 몫은 0시 칸에 넣고(결정 #32),
 *   24시 뒤로 나간 몫(변경 출발이 그다음 날로 밀린 편)은 버린다.
 * - 대기시간 · 필요 창구 수: 인도장별로 simulateQueue(구간 60분, 시작 잔량 0)에 반올림한 시간대 물량을 넣는다.
 */
export function forecastNextDay(input: {
  date: string;
  /** 다음 날 운항편 */
  flights: FlightRow[];
  load: FlightLoadModel;
  lead: LeadModel;
  /** 이미 팔린 빌 중 출국일이 다음 날인 것을 찾는다 */
  store: BillStore;
  settings: Pick<Settings, 'gates' | 'targetWaitMin'>;
}): NextDayForecast {
  const { date, load, lead, settings } = input;
  const dayStart = parseDbTime(date);
  const hourly = perGate(() => new Array<number>(HOURS).fill(0));
  let known = 0;
  let total = 0;

  /** 물량 amount를 선행시간 분포대로 펼쳐 시간대에 더한다. 대상일 안에 들어간 양을 돌려준다 */
  const spread = (gate: GateCode, amount: number, dep: number, earliest: number): number => {
    let placed = 0;
    for (let i = 0; i < lead.bins.length; i++) {
      const share = lead.bins[i];
      if (!share) continue;
      // 대상일 0시 전에 오는 몫은 버리지 않고 0시 칸에 넣는다 (결정 #32: 자정 근처 수요 누락 방지)
      const hour = Math.max(0, Math.floor((Math.max(dep - leadMinOfBin(i) * MIN, earliest) - dayStart) / (HOUR_MIN * MIN)));
      if (hour >= HOURS) continue;
      hourly[gate][hour] += amount * share;
      placed += amount * share;
    }
    return placed;
  };
  /** 인도장을 모르는 물량을 터미널의 인도장 비율대로 나누어 펼친다 */
  const spreadByShare = (terminal: Terminal, amount: number, dep: number, earliest: number): number => {
    let placed = 0;
    for (const g of gateCodes()) {
      const share = load.gateShare[terminal][g];
      if (share) placed += spread(g, amount * share, dep, earliest);
    }
    return placed;
  };

  const byKey = indexFlights(input.flights.filter((f) => f.DPTR_DT === date));
  const soldByFlight = new Map<string, number>();

  for (const b of input.store.bills.values()) {
    if (b.dep === null || formatDbTime(b.dep, 8) !== date) continue;
    if (isSaleCanceled(b) || b.segments.some((s) => isTerminalState(s.stateId))) continue;
    const key = flightKeyOf(b);
    const f = key ? byKey.get(key) : undefined;
    if (f?.FLGT_STAT_CD === 'CNL') continue;
    if (f && key) soldByFlight.set(key, (soldByFlight.get(key) ?? 0) + 1);
    const dep = f ? parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM) : b.dep;
    const earliest = (b.saleAt ?? b.segments[0]?.start ?? -Infinity) + MIN_AFTER_SALE_MIN * MIN;
    // 인도장도 터미널도 모르면 넣을 곳이 없어 버린다
    const placed = b.gate ? spread(b.gate, 1, dep, earliest) : f ? spreadByShare(f.TMNL_CD, 1, dep, earliest) : 0;
    known += placed;
    total += placed;
  }

  for (const [key, f] of byKey) {
    if (f.FLGT_STAT_CD === 'CNL') continue;
    const rest = load.billsPerFlight[f.TMNL_CD] - (soldByFlight.get(key) ?? 0);
    if (rest <= 0) continue;
    total += spreadByShare(f.TMNL_CD, rest, parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM), -Infinity);
  }

  const gates = perGate<NextDayHour[]>(() => []);
  for (const g of gateCodes()) {
    const demand = hourly[g].map(round1);
    const queue = simulateQueue({
      backlog: 0, demand, counters: settings.gates[g].counters, perCounterPerHour: settings.gates[g].perCounterPerHour,
      bucketMin: HOUR_MIN, targetWaitMin: settings.targetWaitMin,
    });
    gates[g] = queue.map((q, hour) => ({ hour, pickups: demand[hour], requiredCounters: q.requiredCounters, waitMin: q.waitMin }));
  }
  return { date, gates, knownShare: total > 0 ? round2(known / total) : 0 };
}
