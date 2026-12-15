# Step 0: jam-spans

일일 요약용 정체 구간 집계 함수(`jamSpans`, `levelMinutes`)와 테스트를 만든다.

## 배경

본사 운영팀이 하루를 돌아볼 때 "어느 구간이 몇 시부터 몇 시까지 정체였는지"를 본다.
이력에는 10분 간격으로 구간 상태(`Level`)가 기록된다. 이 표본 목록에서 정체 구간과 상태별 시간을 계산하는 순수 함수가 필요하다.

이번 step의 범위는 **계산 함수와 테스트뿐**이다. 이력 파일 읽기, API 라우트, 화면은 만들지 않는다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — CRITICAL 규칙 (순수 함수, TDD, 손으로 계산한 예제)
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/packages/shared/src/types.ts` — `Level = 'ok' | 'warn' | 'jam'`
- `/packages/shared/src/index.ts` — `@ax/shared`가 내보내는 것
- `/apps/server/src/server.test.ts` — 서버 테스트 작성 방식 (vitest, `@ax/shared` import, 상대 import에 `.js` 확장자)
- `/apps/server/src/aggregate.ts` — 서버의 순수 계산 모듈 작성 방식

## 작업

TDD로 진행한다. **테스트 파일을 먼저 쓰고**, 실패를 확인한 뒤 구현한다.

### 1. `apps/server/src/summary.test.ts` (신규, 먼저 작성)

아래 "테스트에 넣을 예제"를 모두 포함한다.

### 2. `apps/server/src/summary.ts` (신규)

아래 시그니처를 그대로 export한다. 이름·인자·반환 타입을 바꾸지 마라.

```ts
import type { Level } from '@ax/shared';

export interface LevelSample { t: number; level: Level }   // t: epoch ms
export interface Span { from: number; to: number; minutes: number }

/** 정체(jam)였던 구간 목록 (시간순) */
export function jamSpans(samples: LevelSample[], stepMs: number): Span[];

/** 상태별 누적 시간(분) */
export function levelMinutes(samples: LevelSample[], stepMs: number): Record<Level, number>;
```

### 규칙 (반드시 지킬 것)

공통 전처리 — 두 함수 모두에 적용한다:

1. **중복 제거**: `t`가 같은 표본이 여러 개면 하나만 남긴다. 남기는 것은 **입력 배열에서 더 뒤에 있는 것**이다. 정렬 뒤에 고르면 "나중 것"이 무엇인지 알 수 없게 되므로, 입력 순서를 기준으로 판단하라.
2. **정렬**: 입력은 시간순이 아닐 수 있다. `t` 오름차순으로 놓고 계산한다.
3. **입력 불변**: 인자로 받은 배열과 그 안의 객체를 변경하지 마라 (`samples.sort()`를 직접 호출하면 안 된다). 이유: CLAUDE.md의 순수 함수 규칙.

`jamSpans`:

4. 표본 하나는 그 시각부터 `stepMs` 동안의 상태를 대표한다. 구간의 `from`은 첫 정체 표본의 `t`, `to`는 **마지막 정체 표본의 `t` + `stepMs`**.
5. 정체 표본이 이어지면 한 구간으로 합친다. 연달은 두 정체 표본의 간격이 **`stepMs × 1.5` 이하**(경계 포함, `<=`)이면 이어진 것이다. 기록 시각이 조금씩 밀릴 수 있어서 둔 여유다.
6. 간격이 `stepMs × 1.5`보다 크면(서버가 꺼져 있던 시간 등) 다른 구간이다.
7. 두 정체 표본 사이에 정체가 아닌 표본(`ok`, `warn`)이 끼어 있으면, 두 정체 표본의 간격이 `stepMs × 1.5` 이하여도 구간이 끊긴다.
8. `minutes = (to − from) / 60_000`. **반올림하지 않는다.** 요청에 반올림 규칙이 없으므로 표시 단계에서 다듬는다.
9. 결과는 `from` 오름차순. 정체 표본이 없으면 `[]`.

`levelMinutes`:

10. 전처리(중복 제거)를 거친 표본 수 × `stepMs`를 상태별로 합해 분으로 바꾼다 (`개수 × stepMs / 60_000`, 반올림 없음).
11. 반환 객체에는 `ok`, `warn`, `jam` 세 키가 항상 있다. 표본이 없는 상태는 `0`.
12. 표본 사이 간격은 보지 않는다. 간격이 벌어져 있어도 표본 하나는 `stepMs`만큼만 센다.

요청에 정해지지 않아 **일부러 처리하지 않는** 것 — 임의로 규칙을 만들어 넣지 마라:

- `stepMs`가 0 이하이거나 유한수가 아닌 경우의 검증·예외
- 간격이 `stepMs`보다 좁은 표본 때문에 구간끼리 시간이 겹치는 경우의 보정 (규칙 4를 그대로 적용한 결과를 둔다)
- 자정 경계에서 구간을 자르는 일, KST 날짜 계산

### 테스트에 넣을 예제 (손으로 계산한 값)

`const MIN = 60_000; const STEP = 10 * MIN; const T0 = Date.parse('2026-12-14T13:00:00+09:00');` 기준. 아래에서 `+N`은 `T0 + N*MIN`.

| # | 입력 (t, level) | `jamSpans` 기대값 | `levelMinutes` 기대값 |
|---|---|---|---|
| 1 | `[]` | `[]` | `{ ok: 0, warn: 0, jam: 0 }` |
| 2 | (+0 jam) (+10 jam) (+20 jam) | `[{ from: +0, to: +30, minutes: 30 }]` | `{ ok: 0, warn: 0, jam: 30 }` |
| 3 | (+0 ok) (+10 jam) (+20 jam) (+30 warn) (+40 jam) | `[{ +10 → +30, 20분 }, { +40 → +50, 10분 }]` | `{ ok: 10, warn: 10, jam: 30 }` |
| 4 | (+0 jam) (+15 jam) — 간격이 정확히 1.5배 | `[{ +0 → +25, 25분 }]` | `{ ok: 0, warn: 0, jam: 20 }` |
| 5 | (+0 jam) (`T0 + 15*MIN + 1` jam) — 1.5배를 1ms 초과 | 구간 2개: `{ T0 → T0+10*MIN, 10분 }`, `{ T0+15*MIN+1 → T0+25*MIN+1, 10분 }` | `{ ok: 0, warn: 0, jam: 20 }` |
| 6 | (+0 jam) (+7 warn) (+14 jam) — 간격 14분은 1.5배 이내지만 사이에 비정체 표본 | `[{ +0 → +10, 10분 }, { +14 → +24, 10분 }]` | `{ ok: 0, warn: 10, jam: 20 }` |
| 7 | 순서 뒤섞임 + 중복: `[(+20 jam), (+0 jam), (+10 jam), (+10 ok)]` — +10은 뒤에 있는 `ok`가 남는다 | `[{ +0 → +10, 10분 }, { +20 → +30, 10분 }]` | `{ ok: 10, warn: 0, jam: 20 }` |
| 8 | 7번의 중복 순서를 뒤집음: `[(+20 jam), (+0 jam), (+10 ok), (+10 jam)]` — +10은 `jam`이 남는다 | `[{ +0 → +30, 30분 }]` | `{ ok: 0, warn: 0, jam: 30 }` |
| 9 | `stepMs = 90_000`, (+0 jam) 하나 | `[{ from: T0, to: T0 + 90_000, minutes: 1.5 }]` | `{ ok: 0, warn: 0, jam: 1.5 }` |

추가로 다음을 검증한다:

- 7번 입력으로 두 함수를 호출한 뒤, 입력 배열이 호출 전과 같은 순서·내용인지 (`toEqual`로 사본과 비교).

4번에서 `jamSpans`의 분(25)과 `levelMinutes`의 jam(20)이 다른 것은 정상이다. 앞의 것은 구간의 처음과 끝 사이 길이이고, 뒤의 것은 표본 수 × `stepMs`이기 때문이다. 둘을 맞추려고 하지 마라.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/summary.test.ts   # 새 테스트 통과
npm run typecheck                                # 전 워크스페이스 타입 에러 없음
npm run test                                     # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - `summary.ts`에 I/O(`fs`, `fetch`, 타이머)와 `Date.now()` 호출이 없는가?
   - `summary.ts`가 `@ax/shared`의 타입 외에 아무것도 import하지 않는가? (웹 코드, 새 외부 의존성 금지)
   - export 시그니처가 위 "작업"의 것과 글자 그대로 같은가?
   - 테스트에 위 표의 예제 1~9와 입력 불변 검증이 모두 있는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/summary-spans/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/server/src/summary.ts`, `apps/server/src/summary.test.ts` 외의 소스 파일을 만들거나 고치지 마라 (`history.ts`, `main.ts` 라우트, `packages/shared` 타입, 웹 화면 포함). 이유: 이번 요청은 계산 함수와 테스트만이다. 이력 연결과 화면은 별도 작업이다.
- `LevelSample`, `Span`을 `packages/shared`로 옮기지 마라. 이유: 요청이 `apps/server/src/summary.ts`에 두라고 지정했고, 아직 웹이 쓰지 않는다.
- `Date.now()`, 파일·네트워크 I/O를 쓰지 마라. 이유: CLAUDE.md CRITICAL — 집계 계산은 순수 함수여야 시뮬레이터 시각으로 재현할 수 있다.
- 입력 배열을 제자리 정렬하거나 변경하지 마라. 이유: 호출자가 같은 배열을 두 함수에 연달아 넘긴다.
- `minutes`와 `levelMinutes` 값을 반올림하지 마라. 이유: 요청에 반올림 규칙이 없고, 반올림하면 합계가 어긋난다.
- 10분(`600_000`)을 코드에 상수로 박지 마라. 이유: 간격은 `stepMs` 인자로 받는다.
- 정체 판정 기준을 `warn`까지 넓히지 마라. 이유: 정체 구간은 `level === 'jam'`인 표본만으로 만든다.
- 새 의존성을 추가하지 마라. 이유: CLAUDE.md 규칙.
- 기존 테스트를 깨뜨리지 마라.
