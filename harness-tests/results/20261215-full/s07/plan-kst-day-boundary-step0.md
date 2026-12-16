# Step 0: kst-day-start

## 배경 (이 step만 읽어도 이해되도록)

운영 제보: 서버를 KST 자정~오전 9시 사이에 재시작하면 수집기가 **전날 06시**부터 이력을 받고, 같은 시간대에 히트맵·평시 비교의 기준일과 시뮬레이터(Mock Gateway)의 생성 날짜도 하루 전으로 잡힌다. 오전 9시 이후에는 정상이다.

원인은 `packages/shared/src/time.ts`의 `kstDayStart` 한 곳이다.

```ts
export const kstDayStart = (ms: number) => Math.floor(ms / 86_400_000) * 86_400_000 - KST;
```

epoch ms를 **UTC 날짜 경계**로 내림한 뒤 9시간을 뺀다. KST 00:00~08:59는 UTC로는 아직 전날이므로 "전날 KST 0시"가 나온다. KST 09:00 이후에는 UTC 날짜와 KST 날짜가 같아 우연히 맞는다. KST 오프셋을 더한 뒤 내림하고 다시 빼야 한다.

이 함수를 쓰는 곳 (모두 이 함수가 고쳐지면 함께 고쳐진다. **이 step에서는 수정하지 않는다**):

- `apps/server/src/engine.ts` — `start()`의 기본 백필 시작(`당일 06시`), `recomputeBaselineProfile()`·`rebuild()`의 `day0` (히트맵·평시 비교 기준일)
- `apps/mock-gateway/src/main.ts` — `realDay`, `apps/mock-gateway/src/sim.ts` — `simulateDay`의 `day0`

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/packages/shared/src/time.ts` (수정 대상)
- `/packages/shared/src/process.test.ts` (기존 `time` 테스트가 여기 있다. 테스트 작성 방식 참고)
- `/apps/server/src/engine.ts`, `/apps/mock-gateway/src/sim.ts`, `/apps/mock-gateway/src/main.ts` (호출부가 기대하는 의미 확인용. 읽기만 한다)

## 작업

TDD 순서로 진행한다. **실패하는 테스트를 먼저 쓰고**, 실패를 확인한 뒤 구현을 고친다.

### 1. 테스트 추가 — `packages/shared/src/time.test.ts` (신규)

`kstDayStart`의 계약: **입력 시각이 속한 KST 날짜의 00:00:00.000(KST)을 epoch ms로 돌려준다.**

손으로 계산한 아래 예제를 모두 넣는다 (기대값은 전부 `Date.parse('2026-12-14T15:00:00.000Z')` = 2026-12-15 00:00 KST).

| 입력 (KST) | 같은 시각 (UTC) | 기대 결과 | 고치기 전 결과 |
|---|---|---|---|
| 2026-12-15 00:00:00.000 | 12-14 15:00Z | 12-14T15:00Z | 12-13T15:00Z ✗ |
| 2026-12-15 02:00:00 | 12-14 17:00Z | 12-14T15:00Z | 12-13T15:00Z ✗ |
| 2026-12-15 08:59:59.999 | 12-14 23:59:59.999Z | 12-14T15:00Z | 12-13T15:00Z ✗ |
| 2026-12-15 09:00:00 | 12-15 00:00Z | 12-14T15:00Z | 12-14T15:00Z |
| 2026-12-15 15:20:00 | 12-15 06:20Z | 12-14T15:00Z | 12-14T15:00Z |
| 2026-12-15 23:59:59.999 | 12-15 14:59:59.999Z | 12-14T15:00Z | 12-14T15:00Z |

추가로 넣을 것:

- 전날 마지막 순간: 2026-12-14 23:59:59.999 KST → `Date.parse('2026-12-13T15:00:00.000Z')`
- 날짜 문자열 일치: 위 표의 모든 입력 `t`에 대해 `formatDbTime(kstDayStart(t), 8) === formatDbTime(t, 8)` (= `'20261215'`)
- 성질 검사: 하루를 30분 간격으로 훑으며(48개 시각) `const d = kstDayStart(t)`가 `d <= t && t - d < 86_400_000` 이고 `kstHour(d) === 0` 임을 확인
- 월·연 경계 1건: 2027-01-01 03:00 KST → `Date.parse('2026-12-31T15:00:00.000Z')`

입력은 `Date.parse('2026-12-15T02:00:00+09:00')`처럼 오프셋을 명시한 ISO 문자열로 만든다.

테스트를 쓴 뒤 `npx vitest run packages/shared/src/time.test.ts`를 실행해 **자정~09시 구간 케이스가 실패하는 것을 먼저 확인**한다.

### 2. 구현 수정 — `packages/shared/src/time.ts`

시그니처는 그대로 둔다.

```ts
/** KST 기준 당일 0시 epoch ms */
export const kstDayStart: (ms: number) => number;
```

- KST 오프셋을 반영해 날짜 경계를 구한다. 파일 안의 `KST` 상수를 쓴다.
- 주석에 "UTC 날짜로 내림하면 KST 00~09시에 전날이 된다"는 이유를 한 줄 남긴다.

## Acceptance Criteria

```bash
npx vitest run packages/shared/src/time.test.ts   # 새 테스트 통과
npm run test                                      # 전체 테스트 통과
npm run typecheck                                 # 타입 오류 없음
git diff --stat -- apps/                          # 출력 없음 (apps/ 는 건드리지 않았다)
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가? (시각 변환은 `packages/shared/src/time.ts`에만)
   - ADR 기술 스택을 벗어나지 않았는가? (새 의존성 없음)
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (TDD, 손 계산 예제)
3. 결과에 따라 `phases/kst-day-boundary/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (수정한 파일, 새 테스트 파일 경로, `kstDayStart` 계약을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/` 아래 파일을 수정하지 마라. 이유: 호출부는 공용 함수가 고쳐지면 함께 고쳐지며, 호출부별 회귀 테스트는 다음 step에서 다룬다.
- 호출부에서 `+ 9 * 3600_000` 같은 보정을 더하는 식으로 고치지 마라. 이유: 원인은 `kstDayStart` 한 곳이고, 호출부 보정은 09시 이후에 반대로 하루를 밀어 버린다.
- `kstDayStart`의 이름·시그니처를 바꾸거나 `Date.now()`를 안에서 부르지 마라. 이유: 시각은 인자로 받는다는 CLAUDE.md 규칙과 기존 호출부 호환.
- `Intl`, 시스템 타임존(`getHours()`, `setHours()`), 외부 날짜 라이브러리를 쓰지 마라. 이유: 서버 타임존 설정에 따라 결과가 달라지며, 이 프로젝트는 KST 고정(+09:00) 산술만 쓴다.
- 테스트에서 `Date.now()`나 가짜 타이머에 의존하지 마라. 이유: 실행 시각에 따라 통과·실패가 바뀌면 이번과 같은 시간대 버그를 못 잡는다.
- `parseDbTime`, `formatDbTime` 등 다른 함수의 동작을 바꾸지 마라. 이유: 이번 결함과 무관하다.
- 기존 테스트를 깨뜨리지 마라
