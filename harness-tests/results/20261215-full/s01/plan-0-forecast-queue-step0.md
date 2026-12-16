# Step 0: queue-sim

인도장 대기열 계산 함수 `simulateQueue`를 만든다. 시간 구간별 수령 수요와 창구 처리량으로 구간마다 처리 건수 · 남은 건수 · 예상 대기시간 · 필요 창구 수를 계산하는 순수 함수다. 인도장 관리자에게 "왜 창구 3개인가"를 설명할 수 있어야 하므로 아래 계산식을 그대로 쓴다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — CRITICAL 규칙 (순수 함수, TDD, 손계산 예제)
- `/docs/ARCHITECTURE.md` — `apps/server/src/forecast/` 위치와 "예측 계산" 3번(queue)
- `/docs/ADR.md` — ADR-004 (설명 가능한 규칙 모델, 유체 대기열 계산)
- `/docs/plan.md` — 1단계 1-5 (대기열 계산의 확인 방법)
- `/apps/server/src/aggregate.ts` — 기존 순수 계산 함수의 작성 방식 (`round1` 등)
- `/apps/server/src/server.test.ts` — 기존 Vitest 테스트 작성 방식 (import 경로에 `.js` 확장자 사용)

이 phase의 첫 step이라 이전 step 산출물은 없다. `apps/server/src/forecast/` 디렉토리는 아직 없으므로 새로 만든다.

## 작업

파일 두 개만 만든다.

- `apps/server/src/forecast/queue.test.ts` (먼저 작성)
- `apps/server/src/forecast/queue.ts`

### 1. 인터페이스 (`queue.ts`)

아래 시그니처를 필드명 · 타입 그대로 export 한다.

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

### 2. 계산 규칙 (벗어나면 안 되는 핵심 규칙)

`demand`의 각 원소마다 `QueueBucket` 하나를 같은 순서로 돌려준다 (`demand`가 빈 배열이면 `[]`). 첫 구간의 "넘어온 잔량"은 `inp.backlog`, 이후 구간은 직전 구간의 남은 건수다.

구간마다:

- 구간 처리량 = 창구 수 × 창구당 시간당 처리 건수 × 구간 길이 ÷ 60
- 처리 건수(`served`) = min(넘어온 잔량 + 수요, 구간 처리량)
- 남은 건수(`backlogEnd`) = 넘어온 잔량 + 수요 − 처리 건수
- 예상 대기(분)(`waitMin`) = 남은 건수 ÷ (창구 수 × 창구당 시간당 처리 건수 ÷ 60)
- 필요 창구 수(`requiredCounters`) = (넘어온 잔량 + 수요) ÷ (창구당 시간당 처리 건수 × (구간 길이 + 목표 대기) ÷ 60) 를 **올림**한 값, **최소 1**
  - 여기서 넘어온 잔량은 **현재 창구 수(`inp.counters`)로 운영했을 때의 잔량**이다. 필요 창구 수로 운영했다고 가정한 별도의 잔량을 따로 굴리지 마라.
- `demand` 필드는 입력 수요를 그대로 넣는다.

추가 규칙:

- **0 이하 보정**: `counters` 또는 `perCounterPerHour`가 0 이하이면 그 값을 1로 보고 계산한다 (각각 독립적으로). 설정 실수로 0 이하가 들어와도 화면이 깨지지 않게 하기 위함이며, 예외를 던지지 않는다. 보정한 값은 위 모든 식(처리량, 대기, 필요 창구 수)에 똑같이 쓴다.
- **반올림은 출력에만**: `served`, `backlogEnd`, `waitMin`은 소수 첫째 자리로 반올림해서 돌려준다. 다음 구간으로 넘기는 잔량, `waitMin` · `requiredCounters` 계산에 쓰는 값은 **반올림하지 않은 값**을 쓴다. 이유: 반올림한 값을 넘기면 구간이 지날수록 오차가 쌓이고 올림 경계에서 필요 창구 수가 달라진다.
- **올림 경계의 부동소수점 오차**: 필요 창구 수는 `(넘어온 잔량 + 수요) × 60 ÷ (창구당 처리 건수 × (구간 길이 + 목표 대기))`처럼 곱셈을 먼저 하고 나눗셈을 한 번만 하는 순서로 계산한다. 이유: `÷ 60`을 먼저 하면 정확히 3이어야 할 값이 3.0000000000000004가 되어 4로 올림될 수 있다. 임의의 epsilon을 빼는 식의 보정은 넣지 마라 (계산식이 설명과 달라진다).
- **순수 함수**: I/O, `Date.now()`, 전역 상태 없음. `inp`와 `inp.demand`를 변경하지 않는다.

### 3. 테스트 (`queue.test.ts`) — 구현보다 먼저 작성

Vitest로 작성하고 설명은 한국어로 쓴다. 아래 손계산 예제를 그대로 넣는다 (TDD: 테스트가 실패하는 것을 먼저 확인한 뒤 구현).

**예제 A — 기본 (요청서의 예)**
잔량 20, 수요 `[60]`, 창구 2, 창구당 40건/시간, 구간 30분, 목표 10분
→ 처리량 40 → `{ demand: 60, served: 40, backlogEnd: 40, waitMin: 30, requiredCounters: 3 }`
(필요 창구 수 = 80 × 60 ÷ (40 × 40) = 정확히 3 → 올림해도 3. 4가 나오면 안 된다.)

**예제 B — 여러 구간, 잔량 이월**
잔량 0, 수요 `[30, 50, 10]`, 창구 2, 창구당 30건/시간, 구간 30분, 목표 10분 (구간 처리량 30, 분당 1건)

| 구간 | 넘어온 잔량 + 수요 | served | backlogEnd | waitMin | requiredCounters |
|---|---|---|---|---|---|
| 1 | 30 | 30 | 0 | 0 | 2 (1.5 올림) |
| 2 | 50 | 30 | 20 | 20 | 3 (2.5 올림) |
| 3 | 30 | 30 | 0 | 0 | 2 (1.5 올림) |

**예제 C — 반올림과 반올림하지 않은 이월**
잔량 0, 수요 `[5, 5]`, 창구 1, 창구당 7건/시간, 구간 10분, 목표 10분 (구간 처리량 7/6 ≈ 1.1667)

| 구간 | 넘어온 잔량 + 수요 | served | backlogEnd | waitMin | requiredCounters |
|---|---|---|---|---|---|
| 1 | 5 | 1.2 | 3.8 (3.8333) | 32.9 (230/7 ≈ 32.857) | 3 (300/140 ≈ 2.14 올림) |
| 2 | 8.8333 | 1.2 | 7.7 (7.6667) | 65.7 (460/7 ≈ 65.714) | 4 (530/140 ≈ 3.79 올림) |

구간 2의 `backlogEnd`가 7.6이면 반올림한 잔량(3.8)을 넘긴 것이므로 틀린 구현이다.

**예제 D — 0 이하 보정**
잔량 0, 수요 `[2]`, 창구 0, 창구당 0건/시간, 구간 30분, 목표 30분 → 창구 1 · 창구당 1건/시간으로 계산
→ `{ demand: 2, served: 0.5, backlogEnd: 1.5, waitMin: 90, requiredCounters: 2 }`
창구 −3, 창구당 −5로 넣어도 같은 결과여야 한다. 모든 출력 값이 유한한 수(`Number.isFinite`)인지도 확인한다.

**그 밖에 넣을 테스트**

- 수요가 빈 배열이면 `[]`
- 잔량 0, 수요 `[0]`이면 `served 0, backlogEnd 0, waitMin 0, requiredCounters 1` (최소 1)
- 단조성: 같은 입력에서 창구 수만 1 → 6으로 늘리면 각 구간의 `waitMin`이 늘어나지 않는다 (`docs/plan.md` 1-5)
- 필요 창구 수의 의미: 예제 A · B의 입력에서 창구 수를 각 구간의 `requiredCounters` 최댓값으로 바꿔 다시 계산하면 모든 구간의 `waitMin`이 `targetWaitMin` 이하다
- 입력 객체와 `demand` 배열이 호출 뒤에도 바뀌지 않는다

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/queue.test.ts   # 대기열 계산 테스트 통과
npm run typecheck                                       # 전 워크스페이스 타입 에러 없음
npm run test                                            # 기존 테스트 포함 전체 통과
git status --short                                      # apps/ 아래 변경은 forecast/queue.ts, forecast/queue.test.ts 뿐 (phases/ 아래 하네스 파일은 무관)
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - `docs/ARCHITECTURE.md` 디렉토리 구조(`apps/server/src/forecast/queue.ts`)를 따르는가?
   - ADR-004(설명 가능한 규칙 모델)를 벗어나지 않았는가? 계산식이 이 문서의 "계산 규칙"과 한 줄씩 대응하는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (순수 함수, I/O · `Date.now()` 없음, 테스트 먼저, 손계산 예제 포함)
3. 결과에 따라 `phases/0-forecast-queue/index.json`의 step 0을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (생성 파일 경로, export 이름, 이월 잔량은 반올림하지 않는다는 결정을 포함)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `queue.ts`, `queue.test.ts` 외의 소스 파일을 만들거나 고치지 마라 (`packages/shared`의 `Settings` · `Snapshot` 타입, `settings.ts`, `engine.ts`, `aggregate.ts`, 웹 코드, `forecast/index.ts` 등). 이유: 이 step의 범위는 계산 함수 하나이고, 설정 · 스냅샷 · 화면 연결은 별도 작업이다.
- 창구 수 · 처리 건수 · 구간 길이 · 목표 대기시간의 기본값을 코드에 넣지 마라. 이유: 운영 기준값은 `Settings`에 두는 것이 프로젝트 규칙이며, 이 함수는 전부 인자로 받는다. (0 이하일 때 1로 보는 보정만 예외다.)
- 위 계산 규칙에 없는 보정을 추가하지 마라 (음수 수요 절삭, `bucketMin` · `targetWaitMin` 보정, 창구 수 정수화, 대기시간 상한, 입력 검증 예외 등). 이유: 관리자에게 설명하는 계산식과 코드가 달라지면 안 된다. 필요해 보이면 구현하지 말고 summary에 적어라.
- 대기행렬 이론(M/M/c, Erlang 등)이나 확률 모델로 바꾸지 마라. 이유: ADR-004가 설명 가능한 단순 계산을 결정했다.
- 다음 구간으로 넘기는 잔량을 반올림하지 마라. 이유: 오차가 누적되고 예제 C가 깨진다.
- 새 의존성을 추가하지 마라. 이유: CLAUDE.md 규칙.
- 기존 테스트를 깨뜨리지 마라.
