# Step 0: shared-settings

공용 `Settings` 타입과 `DEFAULT_SETTINGS`에 인도장 창구 운영값을 추가한다. 이 phase는 3개 step이다:
step 0(공용 타입·기본값, 지금) → step 1(서버 `SettingsStore` 검증·이전 파일 읽기) → step 2(웹 타입 검사 복구).

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md` ("예측 계산"의 `queue` 항목이 이 설정값을 쓰게 된다)
- `/docs/ADR.md`
- `/packages/shared/src/types.ts` (`Settings` 인터페이스)
- `/packages/shared/src/levels.ts` (`DEFAULT_SETTINGS`)
- `/packages/shared/src/clusters.ts` (`GATES`, `GateCode` — 인도장 코드는 `T1E`, `T1W`, `CON`, `T2`)
- `/packages/shared/src/process.test.ts` (이 저장소의 테스트 작성 방식)

## 작업

### 1. 테스트 먼저 (`packages/shared/src/levels.test.ts` 신규)

아래를 확인하는 Vitest 테스트를 먼저 쓴다:

- `DEFAULT_SETTINGS.gates`의 키가 `GATES`의 키와 정확히 같다 (`T1E`, `T1W`, `CON`, `T2`).
- 창구 수(`counters`): T1E 6, T1W 4, CON 3, T2 5.
- 창구당 시간당 처리 건수(`perCounterPerHour`): 네 인도장 모두 40.
- `DEFAULT_SETTINGS.targetWaitMin`이 10.
- 기존 값(`thresholds`가 `{ warn: 1.1, jam: 1.4 }`, `vocBadgeMin` 5, `vocSpikeRatio` 2.5, `riskWindowMin` 120)이 그대로다.

### 2. `packages/shared/src/types.ts` — `Settings`에 두 항목 추가

기존 항목은 그대로 두고 아래 두 항목을 추가한다 (이름·모양을 바꾸지 마라):

```ts
/** 인도장별 창구 운영 */
gates: Record<GateCode, { counters: number; perCounterPerHour: number }>;
/** 고객 대기시간 목표(분) */
targetWaitMin: number;
```

`GateCode`는 이미 `types.ts`에서 `./clusters.js`로부터 import하고 있다.

### 3. `packages/shared/src/levels.ts` — `DEFAULT_SETTINGS`에 기본값 추가

| 인도장 | counters | perCounterPerHour |
|---|---|---|
| T1E | 6 | 40 |
| T1W | 4 | 40 |
| CON | 3 | 40 |
| T2 | 5 | 40 |

`targetWaitMin: 10`.

핵심 규칙:

- 두 항목은 **필수(optional 아님)** 로 선언한다. 이유: 이후 대기열 계산이 값이 항상 있다고 믿고 쓴다. 이전 형식 파일의 빈 항목은 step 1에서 서버가 읽을 때 채운다.
- 인도장별 객체는 서로 다른 객체로 만든다 (하나의 `{ counters, perCounterPerHour }` 객체를 네 키가 공유하게 하지 마라). 이유: 한 인도장 값을 바꾸면 다른 인도장까지 바뀌는 버그가 된다.

## Acceptance Criteria

```bash
npx tsc -p packages/shared --noEmit        # 공용 패키지 타입 오류 없음
npx tsc -p apps/mock-gateway --noEmit      # mock-gateway 타입 오류 없음
npm test                                   # 새 테스트 포함 전부 통과
```

**이 step이 끝난 시점에 `npm run typecheck`(전체)는 실패하는 것이 정상이다.** `Settings`에 필수 항목이 늘어서
`apps/server/src/settings.ts`와 `apps/web/src/components/SettingsDrawer.tsx`에서 타입 오류가 난다. 각각 step 1, step 2에서 고친다.
참고용으로 `npm run typecheck`를 돌려 보고, 오류가 그 두 파일 밖에서 나면 그것은 이 step에서 원인을 확인해야 한다
(다른 파일에서 `Settings` 객체를 직접 만드는 곳이 있다는 뜻이므로 summary에 파일 경로를 적어 다음 step에 알린다. 고치지는 마라).

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - 타입·기본값이 `packages/shared`에만 있는가? (CLAUDE.md CRITICAL)
   - 새 의존성을 추가하지 않았는가?
3. 결과에 따라 `phases/gate-settings/index.json`의 step 0을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary"`에 추가한 항목·기본값·수정/생성 파일, 그리고 "전체 typecheck는 server settings.ts · web SettingsDrawer.tsx에서 실패 중(step 1·2에서 해결)"을 한 줄로 적는다. 그 두 파일 밖의 오류가 있었다면 경로도 적는다.
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/server`, `apps/web`, `apps/mock-gateway`의 파일을 수정하지 마라. 이유: 이 step의 범위는 `packages/shared`뿐이고, 서버·웹은 step 1·2가 맡는다.
- 전체 typecheck를 통과시키려고 새 항목을 optional(`gates?:`)로 바꾸거나 `as any`·`@ts-ignore`를 넣지 마라. 이유: 요구된 타입 모양이 정해져 있고, 값이 없을 수 있는 타입이 되면 이후 계산이 전부 방어 코드를 갖게 된다.
- `Settings`의 기존 항목과 기존 기본값을 바꾸지 마라. 이유: 현장 판정 기준이 달라진다.
- 검증 범위(1~50 등)를 shared에 넣지 마라. 이유: 저장 검증은 서버 `SettingsStore`(zod)의 일이고 step 1에서 한다.
- 기존 테스트를 깨뜨리지 마라.
