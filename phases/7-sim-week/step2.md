# Step 2: server-fast-clock

**서버 — 배속을 따르는 수집 주기 · 시계**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/plan.md`
- `/apps/server/src/engine.ts`
- `/apps/server/src/engine.test.ts`
- `/apps/server/src/engine.sim.test.ts`
- `/apps/server/src/gateway.ts`
- `/apps/server/src/health.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/history.ts`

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

분석 서버가 빠른 시뮬레이터를 따라가게 한다. **mock 모드에서만**.

- **수집 주기**: `/_sim/info`의 `speed`로 실제 수집 간격을 정한다 — 시뮬레이터 시간으로 한 번에 최대 `SIM_STEP_MAX_MIN`(5분) 이상 건너뛰지 않게 `실제 간격 = min(pollMs, 5분 ÷ speed)`, 단 최소 `SIM_POLL_MIN_MS`(250ms). tick이 간격보다 오래 걸리면 끝나자마자 다음 tick(겹쳐 돌지 않게). 상수는 엔진 설정(`EngineConfig`)으로 받아 테스트에서 바꿀 수 있게. 1,440배에서 tick 한 번 시간을 재어 summary에 적는다(느리면 병목을 적고, 계산을 바꾸지는 않는다).
- **시계**: 수집 사이 시각 늘리기를 `asOfMs + (Date.now() − asOfAt) × speed`로(mock, 기간 끝이면 멈춤). 수집 지연(stale) 판정은 실제 수집 간격 기준.
- **날 넘어감**: 시뮬레이터 날이 바뀌어도 받은 자료를 비우지 않는다(세대가 같으므로). 이력 일 파일, 일일 요약, 다음 날 예측, 원패킹 분석이 새 날로 넘어가는지 엔진 테스트(가짜 Gateway로 23:55 → 00:10)로 확인. 예외가 나는 곳은 고친다.
- 스냅샷 `collector.sim`에 `speed`, `dayIndex`, `days`, `ended`를 더한다(shared 타입).
- 에이전트 결과 신선도(`isFresh`) 등 "실제 시각"과 "시뮬레이터 시각"을 섞어 비교하는 곳이 있으면 목록을 summary에 적고, 빨리 감기에서 틀리는 것만 고친다.
- 실제 Gateway 모드는 지금 그대로(테스트로 확인: 간격 = pollMs, 시계 1배).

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
