/**
 * 예측 정확도: 저장해 둔 예측 기록(`forecast`)을 구간이 끝난 뒤의 실제 기록(`actual`)과 비교한다.
 * 모두 I/O 없는 순수 함수다. 이력 읽기 · 쓰기와 실행 시점은 engine.ts가 맡고, 현재 시각은 인자로만 받는다.
 *
 * 무엇으로 재는가:
 * - 도착 건수(P13 진입) WAPE = Σ|예측 − 실제| ÷ Σ실제. 1시간 전 예측과 2시간 전 예측을 따로 낸다.
 * - 정체 예고: 예측 대기시간이 정체 수준(목표의 2배 초과)이었던 구간 가운데 실제 값도 같은 기준(목표의 2배 초과)을
 *   넘은 비율(적중), 실제로 넘은 구간 가운데 미리 예고했던 비율(재현) (결정 #25: 예고와 적중의 기준을 같게).
 *   목표는 예측을 기록한 때의 값이다(결정 #50). 그 값이 없는 옛 기록은 지금 설정으로 보고 `targetFromSettings`로 알린다.
 * - 수령 수요는 재지 않는다: 고객이 온 시각은 관측할 수 없고 인도 시각만 알기 때문이다.
 *
 * 읽을 때 알아야 할 점:
 * - "실제 값"(`actualProxy: 'goods-dwell'`)은 그 구간에 인도된 빌의 도착(P13)→인도(P14) 평균 시간이다. 고객이 줄 선 시간이 아니라
 *   물건이 인도장에 머문 시간이라, 일찍 도착한 물건이 많으면 줄이 없어도 길게 나온다 (관측할 수 있는 값 가운데 가장 가까운 대용값).
 * - 예측 구간은 30분 경계에 맞춰 있으므로(결정 #33) 예측 기록의 구간(경계 + 60 · 120분에 시작하는 30분)과
 *   실제 기록의 구간(30분 경계에 맞춘 30분)이 같은 칸이다. 기록 시각 `t`만 경계보다 수집 주기(보통 1분)만큼 늦다.
 */
import { GATES, toIsoKst, type AccuracySummary, type ForecastAccuracy, type ForecastBucket, type GateCode } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import type { BillStore } from '../store.js';

export type { AccuracySummary, ForecastAccuracy };

const MIN = 60_000;
const ARRIVED = 'P13';
const DELIVERED = 'P14';
const round1 = (v: number) => Math.round(v * 10) / 10;

/** 기록으로 남기는 예측: 몇 분 뒤에 시작하는 구간인가 (1시간 전 예측 · 2시간 전 예측) */
export const ACCURACY_LEADS_MIN = [60, 120] as const;
/** 정확도 비율을 내는 최소 비교 구간 수 (스냅샷 · 일일 요약 공통, 결정 #58). 이보다 적으면 스냅샷은 "집계 중", 요약은 비율 null */
export const ACCURACY_MIN_BUCKETS = 6;
/** 정확도를 보는 범위(시간) · 다시 계산하는 간격(분) */
export const ACCURACY_WINDOW_HOURS = 24;
export const ACCURACY_REFRESH_MIN = 10;
/** 기록 구간의 길이(분): 예측 · 실제 기록 모두 30분 경계에 맞춘 30분 구간이다 */
const ACCURACY_BUCKET_MIN = 30;

type ForecastRec = Extract<HistoryRecord, { kind: 'forecast' }>;
type ActualRec = Extract<HistoryRecord, { kind: 'actual' }>;

/** 시각 t가 속한 구간의 시작 (bucketMin 경계) */
export const bucketFloor = (t: number, bucketMin: number) => Math.floor(t / (bucketMin * MIN)) * bucketMin * MIN;

/**
 * 시각 `now`에 낸 예측에서 이력에 남길 기록을 고른다: 인도장마다 now가 속한 경계 + 60분 · + 120분에 시작하는 구간 둘
 * (결정 #33: 예측 구간의 시작(`start`)으로 고른다. 그 시각에 시작하는 구간이 없으면 남기지 않는다).
 * 엔진은 경계가 바뀐 첫 수집 주기에 부른다. 기록의 `bucketStart`는 경계 + 60 · 120분이고 `t`는 실제 예측 시각이다.
 * 예측에 쓴 목표 대기(`targetWaitMin`)도 함께 남긴다 — 나중에 설정이 바뀌어도 그때 기준으로 판정한다 (결정 #50).
 */
export function forecastHistoryRecords(
  f: { bucketMin: number; targetWaitMin: number; gates: { gate: GateCode; counters: number; today: Pick<ForecastBucket, 'start' | 'arrivals' | 'pickups' | 'waitMin' | 'requiredCounters'>[] }[] },
  now: number,
): HistoryRecord[] {
  const boundary = bucketFloor(now, f.bucketMin);
  const out: HistoryRecord[] = [];
  for (const g of f.gates) {
    for (const lead of ACCURACY_LEADS_MIN) {
      const b = g.today.find((x) => Date.parse(x.start) === boundary + lead * MIN);
      if (!b) continue;
      out.push({
        kind: 'forecast', t: now, gate: g.gate, bucketStart: boundary + lead * MIN,
        arrivals: b.arrivals, pickups: b.pickups, waitMin: b.waitMin, requiredCounters: b.requiredCounters, counters: g.counters,
        targetWaitMin: f.targetWaitMin,
      });
    }
  }
  return out;
}

export interface BucketActual {
  /** 물건 도착 건수 (P13 진입) */
  arrivals: number;
  /** 인도 건수 (P14 진입) */
  delivered: number;
  /**
   * 인도된 빌의 도착(P13)→인도(P14) 평균 시간(분, 소수 첫째 자리). 도착 기록이 있는 빌만. 없으면 null.
   * 고객 대기가 아니라 물건이 인도장에 머문 시간(대용값, `actualProxy: 'goods-dwell'`)이다
   */
  avgWaitMin: number | null;
}

/**
 * 구간 [bucketStart, bucketStart + bucketMin)의 실제 값을 인도장별로 센다.
 * 인도장을 모르는 빌은 세지 않는다. 같은 처리상태가 이어진 구간(정정 행)은 한 번만 센다.
 */
export function bucketActuals(store: BillStore, bucketStart: number, bucketMin: number): Record<GateCode, BucketActual> {
  const end = bucketStart + bucketMin * MIN;
  const inBucket = (t: number) => t >= bucketStart && t < end;
  const acc = {} as Record<GateCode, { arrivals: number; delivered: number; waitSum: number; waitN: number }>;
  for (const g of Object.keys(GATES) as GateCode[]) acc[g] = { arrivals: 0, delivered: 0, waitSum: 0, waitN: 0 };
  for (const b of store.bills.values()) {
    if (!b.gate) continue;
    const a = acc[b.gate];
    let arrivedAt: number | null = null;
    let prevId: string | null = null;
    for (const s of b.segments) {
      if (s.stateId !== prevId) {
        if (s.stateId === ARRIVED) {
          arrivedAt = s.start;
          if (inBucket(s.start)) a.arrivals += 1;
        } else if (s.stateId === DELIVERED && inBucket(s.start)) {
          a.delivered += 1;
          if (arrivedAt !== null) {
            a.waitSum += (s.start - arrivedAt) / MIN;
            a.waitN += 1;
          }
        }
      }
      prevId = s.stateId;
    }
  }
  const out = {} as Record<GateCode, BucketActual>;
  for (const g of Object.keys(GATES) as GateCode[]) {
    const a = acc[g];
    out[g] = { arrivals: a.arrivals, delivered: a.delivered, avgWaitMin: a.waitN > 0 ? round1(a.waitSum / a.waitN) : null };
  }
  return out;
}

/** 끝난 구간의 실제 값을 이력 기록으로 만든다 (인도장마다 1건). `t`는 기록하는 시각 */
export function actualHistoryRecords(store: BillStore, bucketStart: number, bucketMin: number, t: number): HistoryRecord[] {
  const actual = bucketActuals(store, bucketStart, bucketMin);
  return (Object.keys(GATES) as GateCode[]).map((gate) => ({ kind: 'actual' as const, t, gate, bucketStart, ...actual[gate] }));
}

/** 한 구간(인도장 × 구간 시작)의 예측과 실제 */
interface Pair { h1: ForecastRec | null; h2: ForecastRec | null; actual: ActualRec | null }

/** 범위 안 구간의 예측 · 실제를 짝짓는다. 같은 자리의 기록이 여러 번 있으면 뒤에 온 것을 쓴다 */
function pairUp(records: HistoryRecord[], from: number, to: number): Pair[] {
  const pairs = new Map<string, Pair>();
  for (const r of records) {
    if (r.kind !== 'forecast' && r.kind !== 'actual') continue;
    if (!(r.bucketStart >= from && r.bucketStart <= to)) continue;
    const key = `${r.gate}|${r.bucketStart}`;
    const p = pairs.get(key) ?? { h1: null, h2: null, actual: null };
    pairs.set(key, p);
    if (r.kind === 'actual') {
      p.actual = r;
      continue;
    }
    // 기록이 경계보다 조금 늦게 쓰이므로 30분 단위로 반올림해 읽는다. 60 · 120분이 아닌 간격은 버린다
    const lead = Math.round((r.bucketStart - r.t) / (ACCURACY_BUCKET_MIN * MIN)) * ACCURACY_BUCKET_MIN;
    if (lead === ACCURACY_LEADS_MIN[0]) p.h1 = r;
    else if (lead === ACCURACY_LEADS_MIN[1]) p.h2 = r;
  }
  return [...pairs.values()].filter((p) => p.actual && (p.h1 || p.h2));
}

function wape(pairs: Pair[], pick: (p: Pair) => ForecastRec | null): number | null {
  let err = 0, total = 0;
  for (const p of pairs) {
    const f = pick(p);
    if (!f) continue;
    err += Math.abs(f.arrivals - p.actual!.arrivals);
    total += p.actual!.arrivals;
  }
  return total > 0 ? err / total : null;
}

/**
 * 구간의 판정 목표 대기: 예측 기록에 남은 값 (1시간 전 기록 → 2시간 전 기록 순서, 더 최근 것 하나).
 * 둘 다 없으면(옛 기록) 지금 설정 `fallback`을 쓰고 fromSettings = true
 */
function pairTarget(p: Pair, fallback: number): { target: number; fromSettings: boolean } {
  const recorded = p.h1?.targetWaitMin ?? p.h2?.targetWaitMin;
  return recorded === undefined ? { target: fallback, fromSettings: true } : { target: recorded, fromSettings: false };
}

/**
 * 정체 예고와 실제 초과를 구간 단위로 센다. 실제 값을 알 수 없는 구간(인도 없음)은 판정에서 뺀다.
 * 예고 · 실제 초과 모두 정체 수준 = 목표의 2배 초과 (forecast/index.ts의 waitLevel과 같은 기준, 결정 #25)
 */
function jamCounts(pairs: Pair[], fallbackTarget: number) {
  let forecast = 0, over = 0, hit = 0;
  for (const p of pairs) {
    const actualWait = p.actual!.avgWaitMin;
    if (actualWait === null) continue;
    const { target } = pairTarget(p, fallbackTarget);
    const called = [p.h1, p.h2].some((f) => f !== null && f.waitMin > target * 2);
    const wasOver = actualWait > target * 2;
    if (called) forecast += 1;
    if (wasOver) over += 1;
    if (called && wasOver) hit += 1;
  }
  return { forecast, over, hit };
}

function summarize(records: HistoryRecord[], targetWaitMin: number, from: number, to: number): ForecastAccuracy {
  const pairs = pairUp(records, from, to);
  const jam = jamCounts(pairs, targetWaitMin);
  const starts = pairs.map((p) => p.actual!.bucketStart);
  const first = starts.length > 0 ? Math.min(...starts) : null;
  const last = starts.length > 0 ? Math.max(...starts) : null;
  return {
    n: pairs.length,
    nH1: pairs.filter((p) => p.h1).length,
    nH2: pairs.filter((p) => p.h2).length,
    minBuckets: ACCURACY_MIN_BUCKETS,
    arrivalsWape: { h1: wape(pairs, (p) => p.h1), h2: wape(pairs, (p) => p.h2) },
    jamPrecision: jam.forecast > 0 ? jam.hit / jam.forecast : null,
    jamRecall: jam.over > 0 ? jam.hit / jam.over : null,
    actualProxy: 'goods-dwell',
    targetFromSettings: pairs.some((p) => pairTarget(p, targetWaitMin).fromSettings),
    from: toIsoKst(from),
    to: toIsoKst(to),
    spanFrom: first === null ? null : toIsoKst(first),
    spanTo: last === null ? null : toIsoKst(last + ACCURACY_BUCKET_MIN * MIN),
    jamForecast: jam.forecast,
    jamHit: jam.hit,
  };
}

/**
 * 구간 시작이 [from, to] 안인 기록으로 정확도를 요약한다 (from · to는 epoch ms).
 * 비교하는 구간 = 실제 기록이 있고 1시간 전 · 2시간 전 예측 중 하나 이상이 있는 (인도장 × 구간).
 * 표본이 없는 지표는 0이 아니라 null이다. `targetWaitMin`은 기록에 목표 대기가 없는 옛 예측에만 쓰는 지금 설정값이다.
 * 최소 표본(`ACCURACY_MIN_BUCKETS`)은 여기서 적용하지 않는다 — 스냅샷은 `forecastAccuracy`, 일일 요약은 `withMinBuckets`.
 */
export function summarizeAccuracy(records: HistoryRecord[], targetWaitMin: number, from: number, to: number): AccuracySummary {
  const { jamForecast: _f, jamHit: _h, ...summary } = summarize(records, targetWaitMin, from, to);
  return summary;
}

/**
 * 비교 구간이 `ACCURACY_MIN_BUCKETS`개 미만이면 비율(도착 오차 · 적중 · 재현)을 null로 바꾼다. 표본 수 · 기간은 그대로 (결정 #58, 일일 요약용)
 */
export function withMinBuckets(a: AccuracySummary): AccuracySummary {
  if (a.n >= ACCURACY_MIN_BUCKETS) return a;
  return { ...a, arrivalsWape: { h1: null, h2: null }, jamPrecision: null, jamRecall: null };
}

/** 스냅샷에 싣는 정확도. 비교한 구간이 `ACCURACY_MIN_BUCKETS`개 미만이면 null (집계 중) */
export function forecastAccuracy(records: HistoryRecord[], targetWaitMin: number, from: number, to: number): ForecastAccuracy | null {
  const a = summarize(records, targetWaitMin, from, to);
  return a.n >= ACCURACY_MIN_BUCKETS ? a : null;
}
