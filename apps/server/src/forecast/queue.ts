/**
 * 대기열 계산: 시간 구간별 수요와 창구 처리량으로 예상 대기시간과 필요 창구 수를 구한다 (ADR-004, 유체 근사).
 * 대기행렬 이론 공식이 아니라 관리자에게 건수 · 처리량으로 설명할 수 있는 단순한 계산이다.
 * 결과는 모두 추정값이다. I/O 없는 순수 함수이고 시각은 쓰지 않는다 (구간은 호출하는 쪽이 정한다).
 *
 * 구간마다 (backlogStart = 앞 구간에서 넘어온 잔량, 첫 구간은 입력 backlog):
 * - 구간 처리량 cap = counters × perCounterPerHour × bucketMin / 60
 * - served = min(backlogStart + demand, cap), backlogEnd = backlogStart + demand − served
 * - waitMin = backlogEnd ÷ (counters × perCounterPerHour / 60)
 * - requiredCounters = max(1, ceil((backlogStart + demand) ÷ (perCounterPerHour × (bucketMin + targetWaitMin) / 60)))
 *   여기서 backlogStart는 현재 창구 수로 운영했을 때 넘어온 잔량이다
 *   (앞 구간부터 창구를 늘렸다면 넘어왔을 잔량이 아니다).
 * - waitMin · served · backlogEnd는 소수 첫째 자리로 반올림한다. 다음 구간으로 넘기는 잔량은 반올림하지 않은 값이다.
 * - `firstBucketMin`을 주면 첫 구간만 그 길이(분)로 본다: cap과 requiredCounters의 bucketMin 자리에 그 값을 쓴다.
 *   30분 경계에 맞춘 예측에서 지금 시각이 속한 첫 칸은 남은 부분만 처리할 수 있기 때문이다 (결정 #33).
 *
 * 설정 오류 방어: counters · perCounterPerHour · bucketMin이 0 이하(또는 수가 아님)이면 1로 올려 계산한다.
 * 음수 잔량 · 수요 · 목표 대기시간은 0으로 본다.
 */

export interface QueueInput {
  /** 시작 시점에 이미 기다리는 건수 */
  backlog: number;
  /** 구간별 새로 오는 수요 */
  demand: number[];
  counters: number;
  perCounterPerHour: number;
  bucketMin: number;
  targetWaitMin: number;
  /** 첫 구간의 길이(분). 없으면 bucketMin. 30분 경계에 맞춘 첫 칸의 남은 부분 (결정 #33) */
  firstBucketMin?: number;
}

export interface QueueBucket {
  demand: number;
  /** 이 구간에 처리하는 건수 */
  served: number;
  /** 구간이 끝났을 때 남은 건수 */
  backlogEnd: number;
  /** 구간 끝에 줄 맨 뒤에 선 고객의 예상 대기시간(분) */
  waitMin: number;
  /** 구간 끝 대기시간을 목표 이하로 만드는 최소 창구 수 (1 이상) */
  requiredCounters: number;
}

/** 부동소수 오차로 정수가 살짝 넘어 올림이 한 칸 더 되는 것을 막는 여유 */
const EPS = 1e-9;

const round1 = (v: number) => Math.round(v * 10) / 10;
/** 나눗셈에 쓰는 값: 0 이하이거나 수가 아니면 1 */
const atLeastOne = (v: number) => (Number.isFinite(v) && v > 0 ? v : 1);
/** 건수 · 시간: 음수이거나 수가 아니면 0 */
const nonNegative = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

export function simulateQueue(inp: QueueInput): QueueBucket[] {
  const counters = atLeastOne(inp.counters);
  const perCounterPerHour = atLeastOne(inp.perCounterPerHour);
  const bucketMin = atLeastOne(inp.bucketMin);
  const targetWaitMin = nonNegative(inp.targetWaitMin);

  /** 첫 구간 길이: 0 이하 · 수가 아니면 bucketMin. bucketMin보다 길지 않다 */
  const firstMin = inp.firstBucketMin === undefined ? bucketMin : Math.min(bucketMin, atLeastOne(inp.firstBucketMin));

  /** 분당 처리 건수 (현재 창구 수) */
  const ratePerMin = (counters * perCounterPerHour) / 60;

  const out: QueueBucket[] = [];
  let backlogStart = nonNegative(inp.backlog);
  for (const [i, raw] of inp.demand.entries()) {
    const minutes = i === 0 ? firstMin : bucketMin;
    const cap = ratePerMin * minutes;
    /** 창구 하나가 '구간 + 목표 대기시간' 동안 처리하는 건수 */
    const perCounterWithinTarget = (perCounterPerHour * (minutes + targetWaitMin)) / 60;
    const demand = nonNegative(raw);
    const load = backlogStart + demand;
    const served = Math.min(load, cap);
    const backlogEnd = load - served;
    out.push({
      demand,
      served: round1(served),
      backlogEnd: round1(backlogEnd),
      waitMin: round1(backlogEnd / ratePerMin),
      requiredCounters: Math.max(1, Math.ceil(load / perCounterWithinTarget - EPS)),
    });
    backlogStart = backlogEnd;
  }
  return out;
}
