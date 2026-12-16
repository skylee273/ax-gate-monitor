# Step 2: web-passthrough

`Settings` 타입에 필수 항목(`gates`, `targetWaitMin`)이 늘어 깨진 웹 타입 검사를 복구한다. 설정 화면은 새 항목을 **보여 주지도 고치지도 않고**,
서버에서 받은 값을 저장 요청에 **그대로 실어 보낸다**. 이 step이 끝나면 전 워크스페이스 타입 검사가 통과해야 한다.

## 배경

- step 0: 공용 `Settings`에 아래 항목과 기본값(`DEFAULT_SETTINGS`)이 추가됐다.
  ```ts
  gates: Record<GateCode, { counters: number; perCounterPerHour: number }>;
  targetWaitMin: number;
  ```
- step 1: 서버 `PUT /api/settings`는 **완전한 `Settings` 객체만** 받는다. `gates`나 `targetWaitMin`이 빠지면 400으로 거절한다.
- 현재 `apps/web/src/components/SettingsDrawer.tsx`의 `fromForm`은 폼 값만으로 `Settings` 객체를 새로 만든다. 그래서 타입 오류가 나고,
  타입만 맞추려고 `DEFAULT_SETTINGS.gates`를 넣으면 **관리자가 SLA만 고쳐 저장해도 현장의 창구 설정이 기본값으로 덮인다.**
- 설정 화면에 창구 수·처리 건수·목표 대기시간 입력 칸을 추가하는 일은 이번 범위가 아니다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md` ("화면 표시용 가공은 `apps/web/src/format.ts` 같은 순수 함수에 둔다")
- `/docs/ADR.md`
- `/packages/shared/src/types.ts`, `/packages/shared/src/levels.ts` (step 0 결과)
- `/apps/server/src/settings.ts`, `/apps/server/src/settings.test.ts` (step 1 결과: 저장 검증 규칙)
- `/apps/web/src/components/SettingsDrawer.tsx` (수정 대상: `Form`, `toForm`, `fromForm`, 저장·"기본값으로" 버튼)
- `/apps/web/src/api.ts` (`getSettings`, `putSettings`, `isFixture`)
- `/apps/web/src/App.tsx` (`SettingsDrawer`에 `initial={snap.settings}`를 넘기는 곳. 읽기만 한다)
- `/apps/web/src/dev/fixture.ts` (`DEFAULT_SETTINGS`를 그대로 쓰는 곳. 읽기만 한다)
- `/apps/web/src/format.ts` (웹의 순수 함수 모듈 예)

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 작업

먼저 `npm run typecheck`를 돌려 웹에서 실제로 오류가 나는 위치를 확인한다. 예상 위치는 `SettingsDrawer.tsx`의 `fromForm` 반환값 한 곳이다.
다른 웹 파일에서도 오류가 나면 같은 원칙(서버 값을 그대로 유지, 화면 변화 없음)으로 고치고 summary에 적는다.

### 1. 폼 변환을 순수 모듈로 분리 (`apps/web/src/settingsForm.ts` 신규)

`SettingsDrawer.tsx`에 있는 `Form` 타입, `toForm`, `fromForm`을 React 의존이 없는 모듈로 옮기고, `fromForm`이 기준 설정을 받게 한다.

```ts
/** 폼은 문자열로 들고 저장 시 검증 (입력 중 빈 칸 허용) */
export type SettingsForm = { /* 기존 Form과 같은 필드 */ };

export const toForm: (s: Settings) => SettingsForm;

/**
 * 폼 값을 Settings로 바꾼다. 검증에 걸리면 한국어 오류 문구(string)를 돌려준다.
 * 폼이 다루지 않는 항목(gates, targetWaitMin)은 base의 값을 그대로 유지한다.
 */
export function fromForm(f: SettingsForm, base: Settings): Settings | string;
```

핵심 규칙:

- `fromForm` 결과의 `gates`, `targetWaitMin`은 **`base`의 값**이다. `DEFAULT_SETTINGS`에서 가져오지 않는다.
- 기존 폼 항목의 검증 규칙과 오류 문구, 반올림 등 변환 동작은 그대로 옮긴다. 바꾸지 않는다.
- `base`를 변형하지 않는다 (새 객체를 돌려준다).

### 2. 테스트 먼저 (`apps/web/src/settingsForm.test.ts` 신규)

Vitest 설정(`vitest.config.ts`)이 `apps/*/src/**/*.test.ts`를 이미 포함한다. 최소한:

- `base`의 `gates`를 기본값과 다르게(예: T1E counters 9, perCounterPerHour 55) 하고 `targetWaitMin`을 25로 둔 뒤,
  `fromForm(toForm(base), base)` 결과의 `gates`, `targetWaitMin`이 `base`와 같다.
- "기본값으로" 버튼 상황: `fromForm(toForm(DEFAULT_SETTINGS), base)` → 폼 항목(SLA, 판정 경계 등)은 기본값, `gates`·`targetWaitMin`은 여전히 `base` 값.
- 폼에서 SLA 한 칸을 바꾸면 결과의 해당 SLA만 바뀌고 `gates`·`targetWaitMin`은 `base` 값.
- 기존 검증 유지: 주의 기준 ≥ 정체 기준이면 문자열(오류 문구)을 돌려준다.
- `fromForm` 호출 뒤 `base`가 바뀌지 않았다.

### 3. `apps/web/src/components/SettingsDrawer.tsx` 수정

- `settingsForm.ts`의 `toForm`/`fromForm`을 쓴다.
- 기준 설정(base)을 상태로 든다: 처음에는 `initial`, `api.getSettings()`가 성공하면 **그 응답으로 교체**한다(폼을 그 응답으로 다시 채우는 기존 동작과 함께).
  이유: `initial`은 마지막 스냅샷의 값이라 그 사이 다른 사용자가 바꾼 창구 설정을 덮어쓸 수 있다.
- 저장 시 `fromForm(form, base)`로 만든 객체를 보낸다. 픽스처 모드(`isFixture()`)의 동작은 그대로다.
- "기본값으로" 버튼은 지금처럼 **화면에 보이는 폼 항목만** 기본값으로 되돌린다. base는 건드리지 않는다.
  이유: 화면에 보이지 않는 창구 설정이 버튼 한 번으로 조용히 초기화되면 안 된다.
- 화면 구성(섹션, 입력 칸, 문구, 스타일)은 바꾸지 않는다.

## Acceptance Criteria

```bash
npm run typecheck   # 전 워크스페이스(shared · mock-gateway · server · web) 타입 오류 없음
npm test            # 새 settingsForm.test.ts 포함 전부 통과
npm run build       # 웹 프로덕션 빌드 성공
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - 웹이 서버 코드를 import하지 않는가? (CLAUDE.md CRITICAL — 타입·기본값은 `@ax/shared`에서만)
   - 새 의존성·UI 라이브러리를 추가하지 않았는가?
   - `git diff`에 `apps/web/src/styles.css`나 설정 화면의 입력 칸 변경이 없는가?
   - 웹 코드 어디에도 `gates`/`targetWaitMin`에 `DEFAULT_SETTINGS` 값을 채워 저장 요청을 만드는 곳이 없는가?
3. 결과에 따라 `phases/gate-settings/index.json`의 step 2를 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary"`에 수정/생성 파일과 "설정 화면은 gates·targetWaitMin을 서버 값 그대로 유지해 저장, 입력 칸은 미추가"를 한 줄로 적는다.
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 설정 화면에 창구 수·처리 건수·목표 대기시간 입력 칸이나 표시를 추가하지 마라. 이유: 이번 범위가 아니다.
- 저장 요청의 `gates`·`targetWaitMin`을 `DEFAULT_SETTINGS`로 채우지 마라. 이유: 화면에서 다른 항목만 고쳐 저장해도 현장 창구 설정이 기본값으로 덮인다.
- 타입 오류를 `as Settings`, `as any`, `@ts-ignore`, `Partial<Settings>`로 넘기지 마라. 이유: 항목이 빠진 객체가 서버로 가면 저장이 400으로 거절되어 설정 화면 저장이 전부 막힌다.
- `packages/shared`의 `Settings`를 optional로 되돌리거나 `apps/server`를 수정하지 마라. 이유: step 0·1에서 확정한 계약이다. 서버 쪽 문제가 보이면 고치지 말고 summary나 `blocked_reason`에 적어라.
- 기존 폼 항목의 검증 범위·문구를 서버 규칙에 맞춰 손보지 마라. 이유: 이번 요청과 무관한 동작 변경이다.
- 기존 테스트를 깨뜨리지 마라.
