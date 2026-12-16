# Step 0: sim-config-week

**시뮬레이터 설정 — 여러 날 · 요일 배율 · 배속 상한**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/plan.md`
- `/packages/shared/src/sim.ts`
- `/packages/shared/src/sim.test.ts`
- `/packages/shared/src/time.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/web/src/views/simForm.ts`

이전 step에서 만들어진 코드와 `phases/7-sim-week/index.json`의 이전 step summary를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

사용자 요청(2026-12-16): "시뮬레이션을 빠르게 돌려 월~일이 쭉 진행되는 것을 화면에서 보고 싶다."
사용자 결정:
- 보는 방식: **화면에서 빨리 감기**(별도 결과표 아님). 자정에 다음 날로 넘어가며 여러 날이 이어서 진행된다.
- 최고 배속: **1,440배**(하루 1분, 1주 약 7분). 지금 상한은 60배.
- 요일 차이: **요일별 물량 배율**을 더미 데이터 탭에서 정한다. 기본은 모두 1.0.
- 이 phase를 phase 6(`phases/6-calc-fixes`, 58건 반영)보다 먼저 한다. phase 6은 step 0까지 끝난 상태로 멈춰 있다 — 그 step이 바꾼 파일(`apps/server/src/aggregate.ts` 등)을 되돌리지 않는다.

지금 구조(고칠 곳):
- Mock Gateway(`apps/mock-gateway/src/app.ts`)는 상태 하나에 **하루(day0)** 자료만 만든다. 시뮬레이터 시각 `simAnchor + (실제 경과) × speed`는 자정을 넘어도 계속 가지만 다음 날 자료가 없다.
- 서버 엔진(`apps/server/src/engine.ts`)은 `POLL_INTERVAL_SEC`(기본 60초)마다 수집한다. 60배속이면 한 번에 시뮬레이터 1시간을 건너뛴다. 또 수집 사이 시각을 `asOfMs + (Date.now() − asOfAt)`로 **1배속으로** 늘린다.
- 웹 `useServerClock`(`apps/web/src/api.ts`)도 스냅샷 시각 사이를 1배속으로 늘린다.

전 step 공통 규칙:
- CRITICAL: 기본 설정(`DEFAULT_SIM_CONFIG`)으로 띄우면 지금과 **똑같은 자료**가 나와야 한다(하루만, 같은 빌 · 이벤트). 새 필드의 기본값은 지금 동작을 그대로 내는 값으로 둔다. 확인: `npm run backtest` 결과(도착 24.1% · 수령 18.7%)가 변하지 않는다.
- CRITICAL: 기준값 · 합격선(`review/config.json`의 gates)은 바꾸지 않는다. 시뮬레이터 범위(`SIM_CONFIG_RANGE`)는 gate가 아니다.
- CRITICAL: 실제 Gateway 모드(`GATEWAY_MODE`가 mock이 아닐 때)의 동작은 바꾸지 않는다. 배속 관련 처리는 mock 모드에서만.
- 계산은 순수 함수, 시각은 인자로 받는다. 시각 표시는 `packages/shared/src/time.ts`만.
- TDD: 손으로 계산한 예제를 테스트에 먼저 넣고 실패를 본 뒤 구현한다.
- 개인정보(고객번호 · 빌번호 · VOC 본문)를 새 응답 · 로그에 넣지 않는다.
- 수동 확인으로 서버를 띄울 때는 4100/4000이 아닌 포트, 임시 파일은 절대 경로로 scratchpad에. `rm -rf` 금지. 자기가 띄운 프로세스만 끈다.
- 위험 경로(`packages/shared/src/**` 등)를 건드리면 커밋 전에 `python3 scripts/review/prepare.py` → step-reviewer 검토.

## 작업

`packages/shared/src/sim.ts`(위험 경로)의 `SimConfig`를 넓힌다.

- `days: number` — 이어서 진행할 날 수. 범위 1~14 정수. **기본 1**(지금처럼 그날 하루).
- `weekdayScale: Record<Weekday, number>` — 요일별 판매량 배율(`'mon'|'tue'|...|'sun'`, KST 요일). 범위 0.2~3. **기본 모두 1**. 실제 하루 배율 = `salesScale × weekdayScale[그날 요일]`.
- `SIM_CONFIG_RANGE.speed.max` 60 → **1440**. `days`, `weekdayScale` 범위를 `SIM_CONFIG_RANGE`에 더한다.
- `validateSimConfig`: 새 필드 검사. **옛 저장 파일 호환**: `days` · `weekdayScale`가 없으면 기본값으로 채운다(다른 필드는 지금처럼 모두 있어야 함). 테스트로 확인.
- `isDefaultSimConfig`, `describeSimChanges`(예: "기간 1일 → 7일", "요일 배율 토 1 → 1.5")에 새 필드 반영.
- 순수 함수 `weekdayOf(dayMs): Weekday`(KST)와 `simDayOf(config, simNow, day0)` 류의 도움 함수 — "시작일부터 몇째 날인가(0부터), 기간이 끝났는가"를 돌려준다. 시그니처는 재량, 손계산 테스트 필수(예: 2026-12-14는 월요일; 시작 day0 + 25시간 → 1일째(0부터), days=1이면 끝남).
- `apps/mock-gateway/src/sim.ts`의 `simOptionsOf`가 새 필드 때문에 타입 오류가 나면 최소한만 맞춘다(동작은 step 1).

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run backtest   # 기본 설정 수치 불변 확인 (도착 24.1% · 수령 18.7%)
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - shared에만 공용 타입 · 규칙이 있는가 (웹 ↔ 서버 ↔ Mock Gateway 직접 import 없음)?
   - 기본 설정으로 지금과 같은 자료가 나오는가 (backtest 수치 불변)?
   - 실제 Gateway 모드 동작이 그대로인가?
3. 결과에 따라 `phases/7-sim-week/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "바뀐 타입 · API 필드 · 다음 step이 알아야 할 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 시뮬레이터 기본값의 기존 필드 값을 바꾸지 마라. 이유: backtest · 테스트 고정값이 달라진다.
- 기존 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라.
