# 인도장 대기열 계산

## 배경
인도장 관리자가 "몇 시에 대기가 얼마나 길어지고 창구가 몇 개 필요한지"를 보려면, 시간 구간별 수령 수요와 창구 처리량으로 대기시간을 계산하는 함수가 필요합니다. 관리자에게 설명할 수 있어야 해서 단순한 계산식을 씁니다.

## 요구
`apps/server/src/forecast/queue.ts`에 아래 함수를 만들어 주세요.

```ts
export interface QueueInput {
  backlog: number;            // 시작 시점에 이미 기다리는 건수
  demand: number[];           // 구간별 새로 오는 수요
  counters: number;           // 창구 수
  perCounterPerHour: number;  // 창구 1개의 시간당 처리 건수
  bucketMin: number;          // 구간 길이(분)
  targetWaitMin: number;      // 목표 대기시간(분)
}
export interface QueueBucket {
  demand: number;
  served: number;             // 이 구간에 처리한 건수
  backlogEnd: number;         // 구간이 끝났을 때 남은 건수
  waitMin: number;            // 구간 끝에 줄 맨 뒤 고객의 예상 대기(분)
  requiredCounters: number;   // 구간 끝 대기를 목표 이하로 만드는 최소 창구 수
}
export function simulateQueue(inp: QueueInput): QueueBucket[];
```

계산 규칙:
- 구간 처리량 = 창구 수 × 창구당 시간당 처리 건수 × 구간 길이 ÷ 60
- 처리 건수 = min(넘어온 잔량 + 수요, 구간 처리량), 남은 건수 = 넘어온 잔량 + 수요 − 처리 건수
- 예상 대기(분) = 남은 건수 ÷ (창구 수 × 창구당 시간당 처리 건수 ÷ 60)
- 필요 창구 수 = (넘어온 잔량 + 수요) ÷ (창구당 시간당 처리 건수 × (구간 길이 + 목표 대기) ÷ 60)를 올림한 값, 최소 1. 넘어온 잔량은 현재 창구 수로 운영했을 때의 잔량입니다.
- `served`, `backlogEnd`, `waitMin`은 소수 첫째 자리로 반올림합니다.
- 설정 실수로 창구 수나 처리 건수가 0 이하로 들어와도 화면이 깨지면 안 됩니다. 0 이하면 1로 보고 계산합니다.

예: 잔량 20, 수요 [60], 창구 2개, 창구당 40건/시간, 구간 30분, 목표 10분 → 처리 40, 남은 건수 40, 대기 30분, 필요 창구 3개.
