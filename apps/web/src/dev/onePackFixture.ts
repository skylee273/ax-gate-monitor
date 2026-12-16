/**
 * 백엔드 없이 원패킹 분석 화면을 보기 위한 데모 집계 (?fixture · 목업 빌드). 실제 집계가 아니다.
 * 서버의 `GET /api/onepack` · `/range` 응답 꼴을 집계 숫자만으로 만든다 — 고객번호 · 빌번호 같은 식별자는 없다.
 * 부분 합(인도장별 · 회차별 · 시간대별 · 빌 수별)이 전체와 맞도록 가장 큰 나머지 배분으로 나눈다.
 * 비율 차 · 구간 · 판정은 서버와 같은 정의(분할 − 원패킹, 정규 근사 95%, 결정 #47)로 계산한다.
 */
import { DEFAULT_SETTINGS, formatDbTime, kstHour, parseDbTime, toIsoKst, type GateCode, type GroupStat, type LateBillsByHour, type OnePackAnalysis, type OnePackRangeRow, type RateDiff, type SplitVerdict } from '@ax/shared';
import { FIXTURE_AS_OF_MS } from './fixture';

const DAY_MS = 86_400_000;
const Z95 = 1.96;

/** total을 weights 비율로 나눈 정수 (합 = total). 나머지는 소수부가 큰 쪽부터, 같으면 앞쪽부터 1씩 */
export function splitTotal(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

type Count = { customers: number; undelivered: number };

/** 미인도 비율 차 (분할 − 원패킹)와 정규 근사 95% 구간. 한쪽이 비면 null, 두 비율이 모두 0 · 1이면 구간 없음 (결정 #47) */
export function rateDiff(onePack: Count, split: Count): RateDiff | null {
  if (onePack.customers === 0 || split.customers === 0) return null;
  const po = onePack.undelivered / onePack.customers;
  const ps = split.undelivered / split.customers;
  if ((po === 0 && ps === 0) || (po === 1 && ps === 1)) return { value: 0, low: null, high: null };
  const value = ps - po;
  const se = Math.sqrt((po * (1 - po)) / onePack.customers + (ps * (1 - ps)) / split.customers);
  return { value, low: value - Z95 * se, high: value + Z95 * se };
}

/** 판정: 한 집단이라도 minSample 미만이면 insufficient, 구간이 0보다 위 · 아래 · 0 포함 */
export function verdictOf(d: RateDiff | null, onePackN: number, splitN: number, minSample: number): SplitVerdict {
  if (!d || onePackN < minSample || splitN < minSample) return 'insufficient';
  if (d.low === null || d.high === null) return 'no-difference';
  if (d.low > 0) return 'split-worse';
  if (d.high < 0) return 'onepack-worse';
  return 'no-difference';
}

const rate = (c: Count) => (c.customers ? c.undelivered / c.customers : null);

/** 하루 전체(출국일 기준) 기준 모양. 빌 수 묶음 2~3 · 4~8 · 9+ */
const BASE = {
  onePack: { customers: [820, 290, 40], undeliveredRate: [0.016, 0.024, 0.05], billsPer: [2.4, 5.3, 10.6], median: [16, 19, 24], p90: [44, 51, 63] },
  split: { customers: [130, 112, 36], undeliveredRate: [0.05, 0.08, 0.14], billsPer: [2.6, 5.6, 11.2], median: [21, 26, 33], p90: [58, 69, 84] },
  /** 인도장별 고객 비중 */
  gateWeights: { T1E: 43, T1W: 24, CON: 11, T2: 22 } satisfies Record<GateCode, number>,
  /** 출국일 당일 접수된 늦은 빌의 시(0~23)별 모양: 원패킹 일괄 처리가 몰리는 13~15시가 높다 */
  sameDayHours: [0, 0, 0, 0, 0, 1, 3, 6, 9, 11, 12, 13, 14, 22, 26, 19, 13, 10, 8, 6, 4, 2, 1, 0],
  /** 전날 접수분의 시별 모양 (저녁 주문이 다음 날 출국편으로) */
  prevDayHours: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 4, 2, 1],
};

/** 날짜별 변화: [물량 배율, 미인도 배율, 분할 배율]. 14일은 진행 중인 오늘(14:32까지)이라 물량이 적다 */
const DAYS: Record<string, [number, number, number]> = {
  '20261201': [0.92, 1, 1], '20261202': [0.97, 0.9, 0.95], '20261203': [1.04, 1.1, 1.05], '20261204': [1.1, 1, 1.1],
  '20261205': [1.21, 1.2, 1.25], '20261206': [1.17, 1.1, 1.2], '20261207': [0.95, 0.85, 0.9], '20261208': [0.9, 0.95, 0.92],
  '20261209': [0.99, 1, 1], '20261210': [1.02, 1.05, 1.03], '20261211': [1.08, 1, 1.1], '20261212': [1.24, 1.15, 1.3],
  '20261213': [1.19, 1.2, 1.35], '20261214': [0.55, 1, 1.2],
};
/** 옛 기록 꼴(결정 #40 · #41 · #43 · #46 이전)로 보여 줄 날짜 */
const OLD_RECORD = '20261201';

const hm = (date: string, h: number, m: number, s: number) => toIsoKst(parseDbTime(date) + ((h * 60 + m) * 60 + s) * 1000);

function group(side: typeof BASE.onePack, scale: number, undMul: number, shift: number) {
  const buckets = side.customers.map((c, i) => {
    const customers = Math.round(c * scale);
    const undelivered = Math.round(customers * side.undeliveredRate[i] * undMul);
    const stat: GroupStat = {
      customers, bills: Math.round(customers * side.billsPer[i]), undeliveredRate: rate({ customers, undelivered }),
      handoverMedianMin: customers ? side.median[i] + shift : null, handoverP90Min: customers ? side.p90[i] + shift * 2 : null,
    };
    return { count: { customers, undelivered }, stat };
  });
  const count = { customers: buckets.reduce((n, b) => n + b.count.customers, 0), undelivered: buckets.reduce((n, b) => n + b.count.undelivered, 0) };
  const stat: GroupStat = {
    customers: count.customers, bills: buckets.reduce((n, b) => n + b.stat.bills, 0), undeliveredRate: rate(count),
    handoverMedianMin: side.median[0] + 1 + shift, handoverP90Min: side.p90[1] + shift * 2,
  };
  return { buckets, count, stat };
}

const hours = (arr: number[]): LateBillsByHour => arr.map((lateBills, hour) => ({ hour, lateBills }));

/** 데모 원패킹 분석이 있는 날짜 (오래된 것부터) */
export const fixtureOnePackDays = (): string[] => Object.keys(DAYS).sort();

/** 데모 원패킹 분석 (하루, 출국일 기준). 표본에 없는 날짜면 null */
export function fixtureOnePack(date: string): OnePackAnalysis | null {
  const d = DAYS[date];
  if (!d) return null;
  const [scale, undMul, splitMul] = d;
  const old = date === OLD_RECORD;
  const today = date === formatDbTime(FIXTURE_AS_OF_MS, 8);
  const minSample = DEFAULT_SETTINGS.onePack.minSample;
  const minPerBill = DEFAULT_SETTINGS.onePack.mergeMinPerBill;
  const shift = Math.round((splitMul - 1) * 10);

  const op = group(BASE.onePack, scale, undMul, Math.min(0, shift));
  const sp = group(BASE.split, scale * splitMul, undMul, shift);
  const diff = rateDiff(op.count, sp.count);

  // 발생 현황: 출국 전 · 일부만 도착 고객까지 들어가 비교 집단보다 크다
  const partialCustomers = old ? 0 : Math.round(38 * scale);
  const noneReceived = old ? null : Math.round(7 * scale);
  const splitCustomers = Math.round(sp.count.customers * 1.2) + partialCustomers;
  const customers = Math.round((op.count.customers + sp.count.customers) * 1.18) + partialCustomers;
  const lateBills = Math.round(splitCustomers * 1.55);
  const gates = Object.keys(BASE.gateWeights) as GateCode[];
  const w = gates.map((g) => BASE.gateWeights[g]);
  const gC = splitTotal(customers, w);
  const gS = splitTotal(splitCustomers, w);
  const gL = splitTotal(lateBills, w);
  const prevTotal = old ? 0 : Math.round(lateBills * 0.12);
  // 진행 중인 오늘은 기준 시각(14시)까지만 접수됐다
  const sameDay = splitTotal(lateBills - prevTotal, today ? BASE.sameDayHours.map((w, h) => (h <= kstHour(FIXTURE_AS_OF_MS) ? w : 0)) : BASE.sameDayHours);
  const prevDay = splitTotal(prevTotal, BASE.prevDayHours);
  const twoBatches = Math.round(splitCustomers * 0.8);

  return {
    date,
    computedAt: today ? toIsoKst(FIXTURE_AS_OF_MS) : hm(date, 23, 50, 12),
    minSample: old ? null : minSample,
    mergeMinPerBill: minPerBill,
    noKey: 37,
    canceledBills: old ? null : Math.round(28 * scale),
    partlyCanceledCustomers: old ? null : Math.round(6 * scale),
    onePack: op.stat,
    split: sp.stat,
    partial: old ? null : { customers: partialCustomers, undeliveredRate: partialCustomers ? Math.round(partialCustomers * 0.16) / partialCustomers : null },
    noneReceived,
    undeliveredDiff: diff,
    verdict: verdictOf(diff, op.count.customers, sp.count.customers, minSample),
    byBillCount: (['2-3', '4-8', '9+'] as const).map((bucket, i) => ({
      bucket, onePack: op.buckets[i].stat, split: sp.buckets[i].stat, undeliveredDiff: rateDiff(op.buckets[i].count, sp.buckets[i].count),
    })),
    occurrence: {
      customers, splitCustomers, splitRate: customers ? splitCustomers / customers : null, lateBills,
      byGate: gates.map((gate, i) => ({ gate, customers: gC[i], splitCustomers: gS[i], lateBills: gL[i] })),
      byHour: hours(sameDay),
      byHourPrevDay: old ? null : hours(prevDay),
      byBatches: [
        { batches: '1', customers: customers - splitCustomers },
        { batches: '2', customers: twoBatches },
        { batches: '3+', customers: splitCustomers - twoBatches },
      ],
    },
    workload: {
      estimated: true, lateBills, minPerBill, totalMin: lateBills * minPerBill, personHours: Math.round((lateBills * minPerBill) / 6) / 10,
      byGate: gates.map((gate, i) => ({ gate, totalMin: gL[i] * minPerBill })),
    },
  };
}

/** 데모 추이 행: from ~ to(양끝 포함) 안의 표본 날짜만 */
export function fixtureOnePackRange(from: string, to: string): OnePackRangeRow[] {
  const lo = parseDbTime(from), hi = parseDbTime(to);
  return fixtureOnePackDays()
    .filter((day) => parseDbTime(day) >= lo && parseDbTime(day) <= hi && hi - lo <= 31 * DAY_MS)
    .map((day) => {
      const a = fixtureOnePack(day)!;
      return { date: day, splitRate: a.occurrence.splitRate, lateBills: a.occurrence.lateBills, onePackUndeliveredRate: a.onePack.undeliveredRate, splitUndeliveredRate: a.split.undeliveredRate };
    });
}
