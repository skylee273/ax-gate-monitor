# Step 1: settings-store

서버 설정 저장소(`SettingsStore`)가 새 항목(`gates`, `targetWaitMin`)을 검증하고, 현장에 이미 저장된 **이전 형식 설정 파일**을
기존 값을 잃지 않고 읽도록 한다.

## 배경

- step 0에서 공용 `Settings` 타입에 아래 두 항목(필수)과 기본값이 추가됐다.
  ```ts
  gates: Record<GateCode, { counters: number; perCounterPerHour: number }>;  // GateCode = 'T1E' | 'T1W' | 'CON' | 'T2'
  targetWaitMin: number;
  ```
  기본값: counters T1E 6 · T1W 4 · CON 3 · T2 5, perCounterPerHour 모두 40, targetWaitMin 10.
- 현장 서버에는 `apps/server/data/settings.json`(git에 없음, `.gitignore`)이 **새 항목이 없는 이전 형식**으로 저장돼 있다.
  관리자가 조정한 SLA·판정 경계 등이 들어 있고, 배포 후에도 그 값이 유지돼야 한다.
- 현재 `load()`는 읽기·파싱·검증 중 **무엇이든 실패하면 조용히 전체를 기본값으로 되돌린다**(`catch`). 따라서 새 항목을 합치는 코드에
  실수가 있으면(예: `raw.gates`가 없는데 `raw.gates.T1E` 접근) 오류 없이 현장 값이 전부 기본값으로 바뀐다. 타입 검사로는 잡히지 않으므로
  반드시 실제 파일을 읽는 테스트로 확인한다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/settings.ts` (수정 대상: `SettingsSchema`, `SettingsStore`)
- `/packages/shared/src/types.ts`, `/packages/shared/src/levels.ts`, `/packages/shared/src/clusters.ts` (step 0 결과: `Settings`, `DEFAULT_SETTINGS`, `GATES`)
- `/packages/shared/src/levels.test.ts` (step 0에서 만든 테스트)
- `/apps/server/src/main.ts` (`SettingsStore` 사용처: `load()`, `GET/PUT /api/settings`. 읽기만 한다)
- `/apps/server/src/server.test.ts` (서버 테스트 작성 방식)

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 작업

### 1. 테스트 먼저 (`apps/server/src/settings.test.ts` 신규)

파일은 `node:os`의 임시 디렉토리(`mkdtemp`) 아래에 만들어 `new SettingsStore(경로)`로 읽고 쓴다. 최소한 아래 경우를 넣는다.

읽기(`load`):

1. **이전 형식 파일**: `gates`, `targetWaitMin` 키가 없고 나머지 값은 기본값과 다르게 바꾼 JSON
   (예: SLA 한 구간 값 변경, `thresholds: { warn: 1.2, jam: 1.6 }`, `vocBadgeMin: 7`, `vocSpikeRatio: 3`, `riskWindowMin: 90`)을 파일로 쓴 뒤 `load()`
   → 바꿔 둔 기존 값이 **전부 그대로**이고, `gates`는 `DEFAULT_SETTINGS.gates`와 같고, `targetWaitMin`은 10.
2. **일부 인도장만 있는 파일**: 위 이전 형식에 `gates: { T1E: { counters: 8, perCounterPerHour: 55 } }`, `targetWaitMin: 15`를 더한 파일
   → T1E는 8 / 55, 나머지 세 인도장은 기본값, `targetWaitMin`은 15, 기존 값 유지.
3. **인도장 값의 일부 필드만 있는 파일**: `gates: { T2: { counters: 9 } }` → T2는 counters 9 · perCounterPerHour 40(기본값), 나머지 인도장은 기본값, 기존 값 유지.
4. `gates: null`인 파일 → 예외 없이 `gates` 전체 기본값, 기존 값 유지.
5. `load()`는 파일 내용을 바꾸지 않는다 (load 전후 파일 문자열이 같다).
6. 파일이 없으면 `DEFAULT_SETTINGS`와 같은 값 (기존 동작).
7. `load()`·`get()` 결과를 고쳐도 `DEFAULT_SETTINGS`가 바뀌지 않는다 (기본값 객체를 공유하지 않는다).

저장(`save`) — 유효한 전체 설정(`structuredClone(DEFAULT_SETTINGS)`)에서 한 값만 바꿔 가며:

8. 유효한 값은 저장되고, 새 `SettingsStore`로 같은 파일을 `load()`하면 같은 값이 나온다 (`gates`, `targetWaitMin` 포함).
9. 경계값 통과: counters 1, 50 / perCounterPerHour 1, 300 / targetWaitMin 1, 120.
10. 거절(예외): counters 0, 51, 2.5(정수 아님) / perCounterPerHour 0, 301 / targetWaitMin 0, 121 / 인도장 하나가 빠진 `gates` / `gates`나 `targetWaitMin` 자체가 없는 입력.
11. 거절된 저장은 `get()` 값과 파일을 바꾸지 않는다.
12. 기존 규칙 유지: `thresholds.warn >= thresholds.jam`이면 거절.

### 2. `apps/server/src/settings.ts` 수정

공개 인터페이스는 그대로다:

```ts
export class SettingsStore {
  constructor(file: string);
  async load(): Promise<Settings>;
  get(): Settings;
  /** 검증 실패 시 ZodError를 던진다 */
  async save(next: unknown): Promise<Settings>;
}
```

`SettingsSchema`에 추가할 검증:

| 항목 | 규칙 |
|---|---|
| `gates[인도장].counters` | 1~50의 **정수** |
| `gates[인도장].perCounterPerHour` | 1~300 (정수 제한 없음) |
| `targetWaitMin` | 1~120 (정수 제한 없음) |

핵심 규칙:

- `gates` 스키마의 인도장 목록은 `@ax/shared`의 `GATES` 키에서 만든다 (기존 `sla`가 `CLUSTERS`에서 만드는 것과 같은 방식). 네 인도장 모두 필수다.
- `save()`는 지금처럼 **완전한 설정 객체만** 받는다. 범위를 벗어나거나 항목이 빠지면 `ZodError`를 던지고, 그 경우 메모리 값과 파일을 바꾸지 않는다. 빠진 항목을 `save()`에서 기본값이나 현재 값으로 채우지 마라. 이유: 요구는 "벗어나면 지금처럼 예외"이고, `main.ts`의 `PUT /api/settings`가 `ZodError`를 400으로 바꿔 준다.
- `load()`는 파일 값을 기본값 위에 합친 뒤 검증한다. 합치기는 **인도장 단위, 그 안에서 필드 단위**로 한다:
  - 파일에 `gates`가 없거나 객체가 아니면 → 전체 기본값
  - 파일에 없는 인도장 → 그 인도장 기본값
  - 인도장 값에 한 필드만 있으면 → 없는 필드만 기본값
  - `targetWaitMin`이 없으면 → 기본값
  - 기존 항목(`sla`, `thresholds`, `vocBadgeMin`, `vocSpikeRatio`, `riskWindowMin`)의 합치기 동작은 지금과 같아야 한다
- `load()`는 파일에 쓰지 않는다. 채운 기본값은 다음 `save()` 때 파일에 들어간다. 이유: 읽기 실패로 기본값이 된 상태를 파일에 써 버리면 현장 값이 영구히 사라진다.
- 합친 결과가 `DEFAULT_SETTINGS`의 중첩 객체를 그대로 참조하지 않게 한다. 이유: 이후 값 변경이 공용 기본값을 오염시킨다.
- 파일의 값 자체가 범위를 벗어난 경우(예: 파일에 `counters: 0`)의 동작은 지금과 같게 둔다(전체 기본값으로 대체). 이번 범위에서 바꾸지 않는다.

## Acceptance Criteria

```bash
npx tsc -p packages/shared --noEmit   # 오류 없음
npx tsc -p apps/server --noEmit       # 서버 타입 오류 없음 (step 0 직후에는 settings.ts에서 실패하던 것)
npm test                              # 새 settings.test.ts 포함 전부 통과
```

이 step이 끝난 시점에도 `npm run typecheck`(전체)는 `apps/web/src/components/SettingsDrawer.tsx`에서 실패하는 것이 정상이다. step 2에서 고친다.

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - 파일 I/O가 `SettingsStore` 밖으로 새지 않았는가?
   - 기준값(1~50 등 검증 범위 제외)을 서버 코드에 새로 박지 않고 `DEFAULT_SETTINGS`에서 가져오는가?
   - 새 의존성을 추가하지 않았는가? (zod 4는 이미 있다)
3. 결과에 따라 `phases/gate-settings/index.json`의 step 1을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary"`에 수정/생성 파일, 검증 범위, "load는 인도장·필드 단위로 기본값을 채우고 파일에 쓰지 않음, save는 완전한 객체만 받음(누락 시 ZodError → PUT 400)"을 한 줄로 적는다.
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/server/data/settings.json`을 만들거나 읽거나 고치지 마라. 테스트는 임시 디렉토리만 쓴다. 이유: 그 경로는 실제 운영 설정 파일 자리다.
- `load()`의 합치기를 `{ ...DEFAULT_SETTINGS, ...raw }` 한 줄에만 맡기지 마라. 이유: 얕은 합치기라 파일에 일부 인도장만 있으면 `gates` 전체가 그 일부로 덮여 검증에 실패하고, `catch`가 SLA 등 기존 값까지 전부 기본값으로 되돌린다.
- `load()`의 `catch`를 테스트 없이 믿지 마라. 이전 형식 파일 테스트(위 1번)는 "기본값과 다른 기존 값이 유지되는지"를 반드시 단언해야 한다. 이유: 합치기 코드가 예외를 던져도 `catch`가 삼켜 기본값을 돌려주므로, `gates`가 기본값인지만 보면 실패한 구현도 통과한다.
- `perCounterPerHour`, `targetWaitMin`에 정수 제한을 넣지 마라. 이유: 요구된 정수 제한은 창구 수뿐이다.
- `apps/web`, `packages/shared`, `apps/server/src/main.ts`·`engine.ts`·`aggregate.ts`를 수정하지 마라. 이유: 이 step은 `SettingsStore`만 다룬다. 새 설정값을 쓰는 대기열 계산은 이번 phase 범위가 아니다.
- 기존 테스트를 깨뜨리지 마라.
