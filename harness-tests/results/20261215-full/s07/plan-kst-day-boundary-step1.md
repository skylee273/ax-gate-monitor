# Step 1: backfill-from

## 배경 (이 step만 읽어도 이해되도록)

운영 제보: 분석 서버를 KST 자정~오전 9시 사이에 재시작하면 수집기가 **전날 06시**부터 이력을 받아 왔다. 원인은 `packages/shared/src/time.ts`의 `kstDayStart`가 UTC 날짜 경계로 내림하던 것이며, **Step 0에서 이미 고쳤다** (`packages/shared/src/time.test.ts`에 단위 테스트 있음).

이 step은 분석 서버 쪽에서 같은 증상이 다시 생기면 잡히도록 **수집기의 기본 백필 시작 시각**에 회귀 테스트를 붙인다. 지금은 계산이 `Engine.start()` 안에서 `Date.now()`와 한 줄로 묶여 있어 테스트할 수 없다.

```ts
// apps/server/src/engine.ts — start()
const from = this.cfg.backfillFrom ?? `${formatDbTime(kstDayStart(Date.now()), 8)}06000000`;
```

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/api/gateway-spec.md` (`from` 파라미터 형식)
- `/packages/shared/src/time.ts`, `/packages/shared/src/time.test.ts` (Step 0에서 수정·생성)
- `/apps/server/src/engine.ts` (수정 대상)
- `/apps/server/src/main.ts` (`BACKFILL_FROM` 환경변수 → `backfillFrom` 전달 경로)
- `/apps/server/src/server.test.ts` (기존 서버 테스트 작성 방식)

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 작업

TDD 순서로 진행한다. 테스트를 먼저 쓴다 (함수가 아직 없으므로 처음에는 실패한다).

### 1. 테스트 추가 — `apps/server/src/engine.test.ts` (신규)

대상 함수 (아래 2에서 추출):

```ts
/** 기본 백필 시작: nowMs가 속한 KST 날짜의 06:00. 형식 YYYYMMDDHH24MISSFF (16자리) */
export function defaultBackfillFrom(nowMs: number): string;
```

손으로 계산한 예제를 넣는다. 입력은 `Date.parse('2026-12-15T02:00:00+09:00')`처럼 오프셋을 명시한다.

| 입력 (KST) | 기대 결과 | 비고 |
|---|---|---|
| 2026-12-15 00:00:00 | `'2026121506000000'` | 자정 직후 |
| 2026-12-15 02:00:00 | `'2026121506000000'` | 제보된 증상 구간. 결함이 있으면 `'2026121406000000'` |
| 2026-12-15 08:59:59 | `'2026121506000000'` | 경계 직전 |
| 2026-12-15 09:00:00 | `'2026121506000000'` | 경계 |
| 2026-12-15 15:20:00 | `'2026121506000000'` | 평소 |
| 2026-12-14 23:59:59 | `'2026121406000000'` | 전날 |

- 결과 길이가 16자리인지도 확인한다.
- 06시 이전(예: 02:00)에 켜면 결과가 "미래 시각"이 되는 것은 의도된 동작이다 (당일분은 06시부터 시작). 이 동작을 바꾸지 않는다.

### 2. 순수 함수 추출 — `apps/server/src/engine.ts`

- 위 시그니처의 `defaultBackfillFrom`을 모듈 수준에서 export 한다. 날짜 계산은 `@ax/shared`의 `kstDayStart`·`formatDbTime`만 쓴다.
- `start()`는 `this.cfg.backfillFrom ?? defaultBackfillFrom(Date.now())`를 쓰도록 바꾼다. 그 외 `start()`의 동작(`billCursor`, `vocCursor`의 `from.slice(0, 14)`, `baselineFrom`)은 그대로 둔다.
- `cfg.backfillFrom`이 주어지면 그 값이 우선한다는 기존 규칙을 유지한다.

### 3. 회귀 테스트가 실제로 결함을 잡는지 확인

`packages/shared/src/time.ts`의 `kstDayStart`를 잠깐 결함 상태(`Math.floor(ms / 86_400_000) * 86_400_000 - KST`)로 되돌려 `npx vitest run apps/server/src/engine.test.ts`가 **실패**하는지 확인한 뒤, 반드시 원래대로 복구한다 (`git checkout -- packages/shared/src/time.ts`).

## Acceptance Criteria

```bash
npx vitest run apps/server/src/engine.test.ts        # 새 테스트 통과
npm run test                                         # 전체 테스트 통과
npm run typecheck                                    # 타입 오류 없음
git diff --exit-code -- packages/ apps/mock-gateway/ apps/web/   # 변경 없음 (종료 코드 0)
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (계산은 시각을 인자로 받는 순수 함수, `Date.now()`는 `start()`에만)
3. 결과에 따라 `phases/kst-day-boundary/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (추출한 함수명과 테스트 파일 경로를 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `packages/shared/src/time.ts`를 변경된 채로 남기지 마라. 이유: 3번의 확인용 되돌림이 커밋되면 결함이 다시 들어간다. AC의 `git diff --exit-code`가 이를 검사한다.
- `defaultBackfillFrom` 안에서 `Date.now()`를 부르지 마라. 이유: 시각을 인자로 받아야 자정~09시 구간을 테스트로 재현할 수 있다 (CLAUDE.md CRITICAL).
- 테스트에서 가짜 타이머(`vi.useFakeTimers`)로 `Engine` 전체를 띄우지 마라. 이유: `start()`는 Gateway 호출과 `setTimeout` 루프를 시작하므로 테스트가 느리고 불안정해진다. 순수 함수만 검증한다.
- `rebuild()`, `recomputeBaselineProfile()`, `poll()` 등 `start()` 밖의 로직과 `apps/server/src/aggregate.ts`를 수정하지 마라. 이유: 히트맵·평시 비교의 기준일은 `kstDayStart` 수정으로 이미 바로잡혔고(Step 0 테스트가 보호), 이 step의 범위는 백필 시작 시각이다.
- 백필 시작 시각(06시)을 설정값으로 빼거나 "06시 이전이면 전날 06시" 같은 새 규칙을 넣지 마라. 이유: 요청 범위는 결함 수정이며 동작 변경은 별도 논의가 필요하다.
- 기존 테스트를 깨뜨리지 마라
