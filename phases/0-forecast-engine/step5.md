# Step 5: queue-model

**대기열 계산 (대기시간 · 필요 창구 수)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/forecast/pickup.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

시간 구간별 수요와 창구 처리량으로 예상 대기시간과 필요 창구 수를 계산한다. `apps/server/src/forecast/queue.ts`와 테스트만 만든다. 순수 함수.

```ts
export interface QueueInput {
  /** 시작 시점에 이미 기다리는 건수 */
  backlog: number;
  /** 구간별 새로 오는 수요 */
  demand: number[];
  counters: number;
  perCounterPerHour: number;
  bucketMin: number;
  targetWaitMin: number;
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
export function simulateQueue(inp: QueueInput): QueueBucket[];
```

계산식 (유체 근사. 이 식을 그대로 구현하고 파일 머리 주석에 적는다):
- 구간 처리량 `cap = counters × perCounterPerHour × bucketMin / 60`
- `served = min(backlogStart + demand, cap)`, `backlogEnd = backlogStart + demand − served`
- `waitMin = backlogEnd ÷ (counters × perCounterPerHour / 60)`
- `requiredCounters = max(1, ceil((backlogStart + demand) ÷ (perCounterPerHour × (bucketMin + targetWaitMin) / 60)))`
  여기서 `backlogStart`는 **현재 창구 수로 운영했을 때** 넘어온 잔량이다.
- `waitMin`은 소수 첫째 자리, `served` · `backlogEnd`는 소수 첫째 자리로 반올림한다.

손계산 예제 (테스트에 그대로 넣는다): 잔량 20, 수요 [60], 창구 2개, 창구당 40건/시간, 구간 30분, 목표 10분
→ `cap` 40, `served` 40, `backlogEnd` 40, `waitMin` 30, `requiredCounters` 3.
(창구 3개면 `cap` 60 → 잔량 20 → 대기 10분으로 목표를 지킨다)

테스트 (`apps/server/src/forecast/queue.test.ts`):
- 위 손계산 예제
- 수요가 처리량보다 작으면 잔량 0, 대기 0, 필요 창구 수 ≥ 1
- 같은 입력에서 창구 수를 1씩 늘리면 모든 구간의 `waitMin`이 늘지 않는다 (단조성)
- `requiredCounters`만큼 창구를 두고 다시 계산하면 그 구간의 `waitMin ≤ targetWaitMin`
- 잔량이 다음 구간으로 넘어가는지 (수요 [100, 0, 0])

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/queue.test.ts
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/0-forecast-engine/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 대기행렬 이론(Erlang 등) 공식으로 바꾸지 마라. 이유: ADR-004에 따라 관리자에게 설명할 수 있는 단순한 계산을 쓴다
- 0으로 나누는 경우(창구 0, 처리량 0)를 방치하지 마라. 이유: 설정 오류로 화면 전체가 깨진다. 입력이 0 이하이면 1로 올려 계산한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
