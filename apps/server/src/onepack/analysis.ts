/**
 * 원패킹 vs 분할 비교 · 분할 발생 현황 · 합치기 작업량 추정 (순수 함수 — I/O 없음, 현재 시각은 인자로 받는다).
 *
 * 읽을 때 알아야 할 점 (docs/plan.md 5단계 "한계"):
 * - 이 비교는 상관관계다. 두 집단의 미인도 비율이 다른지만 보고, 왜 다른지는 말하지 않는다
 *   (빌 수 · 판매 시점 같은 다른 요인이 섞여 있다). 그래서 빌 수 구간별로도 나눠 보여 준다.
 * - 비율 차의 95% 구간은 정규 근사다. 표본이 적으면 맞지 않으므로 minSample 미만이면 판정하지 않는다.
 * - "인도까지 시간"은 물건이 다 모인 뒤 인도까지의 시간이다. 고객이 기다린 시간이 아니다.
 * - 합치기 작업량은 추정이다: 늦은 빌 수 × 건당 작업시간(설정값).
 */
import { GATES, kstHour, type GateCode, type GroupStat, type OnePackAnalysis, type RateDiff, type SplitVerdict } from '@ax/shared';
import type { SplitInfo } from './split.js';

export type { GroupStat, OnePackAnalysis, RateDiff, SplitVerdict };

/** 95% 구간의 정규분포 배수 (통계 상수 — 운영 기준값이 아니다) */
const Z95 = 1.96;
const GATE_CODES = Object.keys(GATES) as GateCode[];
const round1 = (v: number) => Math.round(v * 10) / 10;

const BUCKETS: { bucket: '2-3' | '4-8' | '9+'; min: number; max: number }[] = [
  { bucket: '2-3', min: 2, max: 3 },
  { bucket: '4-8', min: 4, max: 8 },
  { bucket: '9+', min: 9, max: Infinity },
];

/** 중앙값. 짝수 개면 가운데 두 값의 평균. 비어 있으면 null */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 90번째 백분위: 정렬 후 ceil(0.9 × n)번째 값. 비어 있으면 null */
export function percentile90(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  // 0.9 × n의 부동소수 오차(예: 0.9 × 10 = 9.000…02)를 피하려고 정수로 계산한다
  return s[Math.ceil((9 * s.length) / 10) - 1];
}

/** 고객 집단 하나의 집계 */
export function groupStat(infos: SplitInfo[]): GroupStat {
  let bills = 0, bad = 0;
  const handover: number[] = [];
  for (const i of infos) {
    bills += i.billCount;
    if (i.undelivered) bad++;
    if (i.handoverMin !== null) handover.push(i.handoverMin);
  }
  const med = median(handover), p90 = percentile90(handover);
  return {
    customers: infos.length,
    bills,
    undeliveredRate: infos.length ? bad / infos.length : null,
    handoverMedianMin: med === null ? null : round1(med),
    handoverP90Min: p90 === null ? null : round1(p90),
  };
}

/**
 * 비율 차(분할 − 원패킹)와 95% 구간: d ± 1.96 × sqrt(p1(1−p1)/n1 + p2(1−p2)/n2).
 * 한쪽이라도 0명이면 null.
 */
export function rateDiff(onePack: { n: number; bad: number }, split: { n: number; bad: number }): RateDiff | null {
  if (onePack.n <= 0 || split.n <= 0) return null;
  const p1 = onePack.bad / onePack.n, p2 = split.bad / split.n;
  const value = p2 - p1;
  const se = Math.sqrt((p1 * (1 - p1)) / onePack.n + (p2 * (1 - p2)) / split.n);
  return { value, low: value - Z95 * se, high: value + Z95 * se };
}

/**
 * 판정. 두 집단 중 하나라도 minSample 미만이면 구간이 어떻든 'insufficient'.
 * 구간이 0을 포함하면 'no-difference', 전부 0보다 위면 'split-worse', 전부 아래면 'onepack-worse'.
 */
export function verdictOf(onePackN: number, splitN: number, diff: RateDiff | null, minSample: number): SplitVerdict {
  if (diff === null || onePackN < minSample || splitN < minSample) return 'insufficient';
  if (diff.low > 0) return 'split-worse';
  if (diff.high < 0) return 'onepack-worse';
  return 'no-difference';
}

const badOf = (infos: SplitInfo[]) => ({ n: infos.length, bad: infos.filter((i) => i.undelivered).length });

/** 원패킹 · 분할 두 집단의 집계와 미인도 비율 차 */
function compare(infos: SplitInfo[]) {
  const one = infos.filter((i) => !i.split), spl = infos.filter((i) => i.split);
  return { onePack: groupStat(one), split: groupStat(spl), undeliveredDiff: rateDiff(badOf(one), badOf(spl)) };
}

/**
 * 하루치(출국일 `date`) 원패킹 분석.
 * - `infos`: splitInfo 결과. 키(`인도장|출국일|고객번호`)의 출국일이 `date`인 것만 쓴다.
 * - 대상은 빌 2건 이상이고 물건이 한 건이라도 접수된 고객이다 (1건 고객은 분할될 수 없고, 접수가 없으면 원패킹도 분할도 아니다).
 * - 비교(onePack · split · byBillCount)는 그중 출국이 지난(depAt ≤ now) 고객만. 발생 현황 · 작업량은 출국 전 고객도 포함한다.
 * - `opts.minSample`: 판정에 필요한 집단별 최소 고객 수. `opts.mergeMinPerBill`: 합치기 건당 작업시간(분). 둘 다 설정값이다.
 * - `noKey`: 묶음을 만들지 못한 빌 수 (groupCustomers가 센 값을 그대로 싣는다). 고객번호가 없는 빌과
 *   인도장 · 출국 시각을 모르는 빌을 합친 값이고, `date` 하루치가 아니라 스토어 전체 기준이다.
 */
export function analyzeOnePack(
  date: string,
  infos: SplitInfo[],
  now: number,
  opts: { minSample: number; mergeMinPerBill: number },
  noKey: number,
): OnePackAnalysis {
  const target = infos.filter((i) => i.key.split('|')[1] === date && i.billCount >= 2 && i.receivedCount >= 1);
  const departed = target.filter((i) => i.depAt !== null && i.depAt <= now);

  const all = compare(departed);
  const verdict = verdictOf(all.onePack.customers, all.split.customers, all.undeliveredDiff, opts.minSample);
  const byBillCount = BUCKETS.map((b) => ({
    bucket: b.bucket,
    ...compare(departed.filter((i) => i.billCount >= b.min && i.billCount <= b.max)),
  }));

  const sum = (xs: SplitInfo[], f: (i: SplitInfo) => number) => xs.reduce((a, i) => a + f(i), 0);
  const lateBills = sum(target, (i) => i.lateBills);
  const splitCustomers = target.filter((i) => i.split).length;
  const gateRows = GATE_CODES.map((gate) => {
    const g = target.filter((i) => i.gate === gate);
    return { gate, customers: g.length, splitCustomers: g.filter((i) => i.split).length, lateBills: sum(g, (i) => i.lateBills) };
  });
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, lateBills: 0 }));
  for (const i of target) for (const t of i.lateAt) hours[kstHour(t)].lateBills++;

  const totalMin = round1(lateBills * opts.mergeMinPerBill);
  return {
    date,
    noKey,
    onePack: all.onePack,
    split: all.split,
    undeliveredDiff: all.undeliveredDiff,
    verdict,
    byBillCount,
    occurrence: {
      customers: target.length,
      splitCustomers,
      splitRate: target.length ? splitCustomers / target.length : null,
      lateBills,
      byGate: gateRows,
      byHour: hours,
      byBatches: [
        { batches: '1', customers: target.filter((i) => i.batches === 1).length },
        { batches: '2', customers: target.filter((i) => i.batches === 2).length },
        { batches: '3+', customers: target.filter((i) => i.batches >= 3).length },
      ],
    },
    workload: {
      estimated: true,
      lateBills,
      minPerBill: opts.mergeMinPerBill,
      totalMin,
      personHours: round1(totalMin / 60),
      byGate: gateRows.map((g) => ({ gate: g.gate, totalMin: round1(g.lateBills * opts.mergeMinPerBill) })),
    },
  };
}
