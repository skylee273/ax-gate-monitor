# Step 0: stale-fn

## 배경

Gateway 수집이 멈췄는데 화면에는 예전 수치가 그대로 떠 있어서 현재 값으로 오해한 일이 있었다. 수집이 오래 멈췄는지 판정하는 기준을 한곳(`apps/server/src/health.ts`)에 둔다.

이 step의 범위는 **판정 함수와 그 테스트뿐**이다. 화면·엔진 연결은 하지 않는다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — CRITICAL 규칙(순수 함수, 시각은 인자로, TDD)
- `/docs/ARCHITECTURE.md` — "수집 → 스토어 → 순수 계산 → 스냅샷" 패턴
- `/docs/ADR.md`
- `/apps/server/src/aggregate.ts` — 서버의 순수 함수 작성 방식 참고
- `/apps/server/src/server.test.ts` — 서버 테스트 작성 방식(Vitest, `.js` 확장자 import, 한국어 테스트 이름) 참고
- `/apps/server/src/engine.ts` — `pollMs`, `lastPollAt`이 지금 어떻게 쓰이는지 **읽기만** 한다 (수정 금지)
- `/vitest.config.ts` — 테스트 파일 위치 규칙

## 작업

새 파일 두 개만 만든다.

- `apps/server/src/health.test.ts` (먼저 작성)
- `apps/server/src/health.ts`

### 인터페이스

`apps/server/src/health.ts`는 아래를 그대로 export한다. 이름·인자 순서·반환 형태를 바꾸지 마라.

```ts
export interface StaleState {
  stale: boolean;
  /** 마지막 성공 수집 이후 지난 시간(분, 내림). 한 번도 성공하지 못했으면 null */
  staleMin: number | null;
}
export function isStale(lastOkAt: number | null, now: number, pollMs: number): StaleState;
```

- `lastOkAt`: 마지막 성공 수집 시각 (epoch ms). 한 번도 성공하지 못했으면 `null`.
- `now`: 현재 시각 (epoch ms).
- `pollMs`: 수집 주기 (ms).

### 판정 규칙 (벗어나면 안 된다)

1. 지난 시간(`now - lastOkAt`)이 수집 주기의 3배를 **넘으면** 지연이다. **정확히 3배면 지연이 아니다** (`>` 비교, `>=` 아님).
2. `lastOkAt`이 `null`이면 `{ stale: true, staleMin: null }`.
3. 시계 차이로 `lastOkAt`이 `now`보다 미래이면 `{ stale: false, staleMin: 0 }`. 음수 분을 돌려주지 마라.
4. `staleMin`은 지난 시간을 분으로 바꿔 **내림**한 값이다 (예: 59,999ms → 0, 60,000ms → 1, 185,000ms → 3). 지연 여부와 관계없이 `lastOkAt`이 `null`이 아니면 항상 숫자다.
5. 지연 판정(규칙 1)은 내림한 분이 아니라 **ms 단위 지난 시간**으로 한다. 이유: 주기가 60초일 때 180,001ms는 내림하면 3분이지만 3배를 넘었으므로 지연이어야 한다.
6. 현재 시각은 인자 `now`로만 받는다. 함수 안에서 `Date.now()`, `new Date()`를 부르지 마라. I/O, 전역 상태도 없다 (순수 함수).

3배라는 배수는 파일 안에 이름 붙은 상수 하나로 두고 한국어 주석으로 뜻을 적는다. 숫자 `3`을 식 안에 그대로 흩어 놓지 마라.

### 테스트 (TDD — 테스트를 먼저 쓰고, 실패를 확인한 뒤 구현한다)

`apps/server/src/health.test.ts`에 손으로 계산한 예제를 넣는다. 최소한 아래 경우를 모두 포함한다 (`pollMs = 60_000` 기준, `T0`는 임의의 고정 epoch ms).

| lastOkAt | now | 기대 |
|---|---|---|
| `T0` | `T0` | `{ stale: false, staleMin: 0 }` |
| `T0` | `T0 + 59_999` | `{ stale: false, staleMin: 0 }` |
| `T0` | `T0 + 60_000` | `{ stale: false, staleMin: 1 }` |
| `T0` | `T0 + 180_000` (정확히 3배) | `{ stale: false, staleMin: 3 }` |
| `T0` | `T0 + 180_001` | `{ stale: true, staleMin: 3 }` |
| `T0` | `T0 + 600_000` | `{ stale: true, staleMin: 10 }` |
| `null` | `T0` | `{ stale: true, staleMin: null }` |
| `T0 + 5_000` (미래) | `T0` | `{ stale: false, staleMin: 0 }` |
| `T0 + 600_000` (먼 미래) | `T0` | `{ stale: false, staleMin: 0 }` |

주기가 다른 경우도 하나 이상 넣어 기준이 `pollMs`에 따라 움직이는지 확인한다:

| pollMs | lastOkAt | now | 기대 |
|---|---|---|---|
| `10_000` | `T0` | `T0 + 30_000` | `{ stale: false, staleMin: 0 }` |
| `10_000` | `T0` | `T0 + 30_001` | `{ stale: true, staleMin: 0 }` |

테스트 이름과 주석은 한국어로 쓴다. 상대 경로 import는 기존 테스트처럼 `.js` 확장자를 붙인다 (`./health.js`).

## Acceptance Criteria

```bash
npx vitest run apps/server/src/health.test.ts   # 새 테스트 통과
npm run test                                     # 기존 테스트 포함 전체 통과
npm run typecheck                                # 타입 에러 없음
git status --short                               # 변경은 health.ts, health.test.ts, phases/stale-check/index.json 뿐
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가? (`apps/server/src/` 아래 두 파일)
   - ADR 기술 스택을 벗어나지 않았는가? (새 의존성 없음)
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (순수 함수, `Date.now()` 미사용, 테스트 먼저)
3. 결과에 따라 `phases/stale-check/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/server/src/engine.ts`, `apps/server/src/main.ts`, `packages/shared/`, `apps/web/`를 수정하지 마라. 이유: 이번 범위는 판정 함수와 테스트뿐이고, 엔진·스냅샷·화면 연결은 하지 않기로 했다. `Snapshot.collector` 타입이나 `Header.tsx`의 `STALE_SEC`도 그대로 둔다.
- `isStale` 안에서 `Date.now()`나 `new Date()`를 부르지 마라. 이유: 시뮬레이터 시각으로 재현·검증해야 한다 (CLAUDE.md CRITICAL).
- 시그니처에 인자를 더하거나 `StaleState`에 필드를 더하지 마라. 이유: 요청에서 정한 인터페이스다.
- 요구에 없는 입력 처리(`NaN`, 0 이하 `pollMs` 등에 대한 별도 분기나 예외)를 임의로 만들지 마라. 이유: 정해지지 않은 동작을 지어내면 나중에 연결할 때 근거 없는 규칙이 된다.
- `staleMin`에 반올림(`Math.round`)이나 올림을 쓰지 마라. 이유: "분, 내림"으로 정해져 있다.
- 새 외부 의존성을 추가하지 마라.
- 기존 테스트를 깨뜨리지 마라.
