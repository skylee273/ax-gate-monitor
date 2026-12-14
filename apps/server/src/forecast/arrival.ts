/**
 * 물건 도착 예측: 진행 중인 빌이 언제 인도장에 도착(P13)할지 추정해 인도장별 · 시간 구간별 건수로 묶는다.
 * 예상 도착 = now + max(0, 현재 상태 중앙값 − 이미 지난 시간) + Σ(남은 상태들의 중앙값)   (ADR-004)
 * 결과는 모두 추정값이다. I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다.
 */
import {
  CLUSTER_BY_ID, clusterOf, GATES, SALE_TYPES, STANDARD_PATHS,
  type ClusterId, type GateCode, type Route, type SaleType,
} from '@ax/shared';
import { isTerminalState, type BillState, type BillStore, type Segment } from '../store.js';

const MIN = 60_000;
/** 중앙값을 내는 데 필요한 최소 표본 수 */
const MIN_SAMPLES = 5;
const ARRIVED = 'P13';
/** 인도장으로 가는 마지막 운송 상태 (통물 → 인도장 보세운송) */
const TRANSIT = 'P12';
/** 최근 도착 속도를 재는 창(분). 배차 한 주기보다 길어야 한다. ⚠ 가정값 */
const RATE_WINDOW_MIN = 60;

/** 처리상태별 평시 처리시간 */
export interface RemainingModel {
  /** 그 처리상태에 머무는 시간의 중앙값(분). 표본이 5건 미만이면 null */
  medianMin(stateId: string, saleType: SaleType | null): number | null;
}

export interface ArrivalForecast {
  /** buckets[gate][i] = i번째 구간에 도착할 것으로 보는 빌 수 */
  buckets: Record<GateCode, number[]>;
  /** 인도장을 몰라 제외한 빌 수 */
  unknownGate: number;
  /** 평시 처리시간이 없어 기본값을 쓴 빌 수 */
  fallbackUsed: number;
  /** 운송이 밀린 것으로 보아 최근 도착 속도로 제한한 인도장 */
  throttled: GateCode[];
}

function median(values: number[]): number | null {
  if (values.length < MIN_SAMPLES) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * 평시 이력에서 from~to 사이에 끝난 구간의 소요시간으로 처리상태별 중앙값을 만든다.
 * 인도 · 미인도 · 반입 같은 종료 상태는 처리시간이 아니므로 세지 않는다.
 * saleType을 null로 물으면 전체 판매형태(판매형태를 모르는 빌 포함)의 중앙값이다.
 */
export function buildRemainingModel(baseline: BillStore, from: number, to: number): RemainingModel {
  const samples = new Map<string, number[]>();
  const push = (key: string, mins: number) => {
    const a = samples.get(key);
    if (a) a.push(mins);
    else samples.set(key, [mins]);
  };
  for (const b of baseline.bills.values()) {
    for (const s of b.segments) {
      if (!s.stateId || s.end === null || s.end < from || s.end > to || isTerminalState(s.stateId)) continue;
      const mins = (s.end - s.start) / MIN;
      push(s.stateId, mins);
      if (b.saleType) push(`${s.stateId}/${b.saleType}`, mins);
    }
  }
  const medians = new Map<string, number | null>();
  for (const [k, v] of samples) medians.set(k, median(v));
  return { medianMin: (stateId, saleType) => medians.get(saleType ? `${stateId}/${saleType}` : stateId) ?? null };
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

/** 운송 구간은 인도장을 알아야 정해진다. 모르면 통물→T1 기본값을 쓴다 (운송 구간 SLA 기본값은 모두 같다) */
const FALLBACK_TRANSIT: ClusterId = 't2g1';

function stayMin(model: RemainingModel, stateId: string, loc: string, bill: BillState): { min: number; fallback: boolean } {
  const m = (bill.saleType ? model.medianMin(stateId, bill.saleType) : null) ?? model.medianMin(stateId, null);
  if (m !== null) return { min: m, fallback: false };
  const cluster = clusterOf(stateId, bill.saleType, loc, bill.gate) ?? FALLBACK_TRANSIT;
  return { min: CLUSTER_BY_ID[cluster].defaultSla, fallback: true };
}

interface Estimate { at: number; fallback: boolean; /** 통물 → 인도장 운송(P12)을 거친다 */ viaTransit: boolean; /** 운송 대기 중이고 평시 중앙값을 넘겼다 */ overdue: boolean }

function estimate(bill: BillState, model: RemainingModel, now: number): Estimate | null {
  // now 이후의 이력은 보지 않는다 (지난 시각으로 다시 계산할 때 그 시각의 상태를 쓴다)
  const passed = bill.segments.filter((s) => s.start <= now);
  const cur = passed[passed.length - 1];
  if (!cur?.stateId) return null; // 이력 없음, 판매취소, 처리상태 판정 불가
  if (passed.some((s) => s.stateId === ARRIVED || isTerminalState(s.stateId))) return null;
  const path = choosePath(bill, passed, cur.stateId);
  if (!path) return null;
  const idx = path.steps.findIndex((s) => s.stateId === cur.stateId);
  const here = stayMin(model, cur.stateId, cur.loc, bill);
  const elapsed = (now - cur.start) / MIN;
  let mins = Math.max(0, here.min - elapsed);
  let fallback = here.fallback;
  let viaTransit = cur.stateId === TRANSIT;
  for (const step of path.steps.slice(idx + 1)) {
    if (step.stateId === ARRIVED) break;
    const s = stayMin(model, step.stateId, step.loc, bill);
    mins += s.min;
    fallback ||= s.fallback;
    viaTransit ||= step.stateId === TRANSIT;
  }
  return { at: now + mins * MIN, fallback, viaTransit, overdue: cur.stateId === TRANSIT && elapsed > here.min };
}

/** 빌 하나의 예상 도착 시각(epoch ms). 이미 도착했거나 종료된 빌은 null */
export function expectedArrival(bill: BillState, model: RemainingModel, now: number): number | null {
  return estimate(bill, model, now)?.at ?? null;
}

/**
 * 예상 도착을 인도장별 · bucketMin 구간별로 센다. 구간 i = [now + i·bucketMin, now + (i+1)·bucketMin).
 * 구간 수는 ceil(horizonMin / bucketMin)이고, 예상 도착이 now + horizonMin을 넘는 빌은 버린다.
 * 현재 상태에서 중앙값을 넘긴 빌은 그 상태의 남은 시간을 0으로 보므로, 마지막 상태(운송)라면 첫 구간에 들어간다.
 *
 * 운송 정체: 배차가 밀리면 운송 대기(P12) 빌이 중앙값을 넘긴 채 쌓이는데, 위 규칙대로면 전부 첫 구간에 몰린다.
 * 그래서 인도장별로
 *   최근 속도 = 최근 60분 동안 운송(P12)을 거쳐 도착한 건수 × bucketMin ÷ 60  (한 구간에 도착하는 건수)
 *   밀린 건수 = 운송 대기 중이고 평시 중앙값을 넘긴 빌 수
 * 를 보고, 밀린 건수가 최근 속도(한 구간 처리량)보다 많으면 운송을 거치는 빌은 예상 도착 순서대로
 * 구간마다 최근 속도만큼만 도착하고 나머지는 다음 구간으로 넘어간다고 본다 (건수가 소수가 될 수 있다. 소수 첫째 자리).
 * 최근 60분에 도착이 없으면 속도를 알 수 없어 제한하지 않는다. 점에서 직행하는 빌은 제한하지 않는다.
 * 한계: 속도가 앞으로 그대로라고 본다 — 배차가 곧 정상화되거나 더 나빠지는 것은 알 수 없다.
 */
export function forecastArrivals(
  store: BillStore, model: RemainingModel, now: number,
  opts: { horizonMin: number; bucketMin: number },
): ArrivalForecast {
  const n = Math.max(0, Math.ceil(opts.horizonMin / opts.bucketMin));
  const gateCodes = Object.keys(GATES) as GateCode[];
  const perGate = <T>(make: () => T) => Object.fromEntries(gateCodes.map((g) => [g, make()])) as Record<GateCode, T>;
  const direct = perGate(() => new Array<number>(n).fill(0));
  const transit = perGate(() => new Array<number>(n).fill(0));
  const overdue = perGate(() => 0);
  const recent = perGate(() => 0);
  const out: ArrivalForecast = { buckets: perGate(() => new Array<number>(n).fill(0)), unknownGate: 0, fallbackUsed: 0, throttled: [] };
  for (const bill of store.bills.values()) {
    if (bill.gate) {
      // 최근에 운송을 거쳐 도착한 빌 (now까지의 이력만)
      const i = bill.segments.findIndex((s) => s.stateId === ARRIVED);
      if (i > 0 && bill.segments[i - 1].stateId === TRANSIT) {
        const at = bill.segments[i].start;
        if (at <= now && at > now - RATE_WINDOW_MIN * MIN) recent[bill.gate]++;
      }
    }
    const e = estimate(bill, model, now);
    if (!e) continue;
    if (!bill.gate) { out.unknownGate++; continue; }
    if (e.overdue) overdue[bill.gate]++;
    const aheadMin = (e.at - now) / MIN;
    if (n === 0 || aheadMin > opts.horizonMin) continue;
    (e.viaTransit ? transit : direct)[bill.gate][Math.min(n - 1, Math.floor(aheadMin / opts.bucketMin))]++;
    if (e.fallback) out.fallbackUsed++;
  }
  for (const g of gateCodes) {
    const rate = (recent[g] * opts.bucketMin) / RATE_WINDOW_MIN;
    const throttle = rate > 0 && overdue[g] > rate;
    if (throttle) out.throttled.push(g);
    let carry = 0;
    for (let i = 0; i < n; i++) {
      const waiting = transit[g][i] + carry;
      const arrive = throttle ? Math.min(waiting, rate) : waiting;
      carry = waiting - arrive;
      out.buckets[g][i] = Math.round((direct[g][i] + arrive) * 10) / 10;
    }
  }
  return out;
}
