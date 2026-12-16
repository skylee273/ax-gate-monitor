# Step 3: web-sim-week

**화면 — 빨리 감기 설정 · 진행 표시**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/plan.md`
- `/apps/web/src/views/SimView.tsx`
- `/apps/web/src/views/simForm.ts`
- `/apps/web/src/views/simForm.test.ts`
- `/apps/web/src/api.ts`
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/App.tsx`
- `/apps/web/src/styles.css`
- `/apps/web/src/views/dataCatalog.ts`
- `/packages/shared/src/sim.ts`
- `/packages/shared/src/types.ts`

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

더미 데이터 탭과 머리를 빨리 감기에 맞춘다.

- **더미 데이터 탭**:
  - "기간(일)" 입력(1~14), "요일별 물량 배율" 7칸(월~일), 배속 입력 상한 1,440과 빠른 선택(1 · 60 · 360 · 1,440).
  - **"1주 빨리 감기" 버튼**: 폼을 시작일 = 이번 주 월요일(KST, 서버의 오늘 기준), 시작 시각 06:00, 기간 7일, 배속 1,440으로 채운다(적용은 사용자가 "적용"을 눌러서). 다른 값은 그대로.
  - 상태 영역에 "진행: N/M일째 (요일) · 시뮬레이터 HH:MM · ×배속", 기간이 끝나면 "기간 끝 — 시각이 멈췄습니다".
  - 상태 갱신 주기(지금 10초)를 배속이 높으면 짧게(예: 1초).
- **머리**: mock 모드에서 배속 > 1이면 "×1440 · 3/7일째(수)" 배지. 기간 끝이면 "기간 끝".
- **시계**: `useServerClock`이 스냅샷 `collector.sim.speed`를 받아 시각 사이를 배속으로 늘린다(끝났으면 멈춤). 다른 탭(인도장 예측 · 다음 날 · 요약 · 원패킹)의 자동 새로고침 주기가 실제 시간 고정이면, mock 빨리 감기 중에는 짧게(재량, 최소 2초) — 목록을 summary에.
- 폼 변환 · 문구는 `simForm.ts`(순수)에서 테스트.
- 받는 자료 탭(`dataCatalog.ts`)의 `/api/sim/config` 설명에 새 필드.
- **Playwright 확인**(별도 포트): "1주 빨리 감기" → 적용 → 약 90초 지켜보며 날이 바뀌고(1→2일째) 관제 숫자 · 인도장 예측이 갱신되는지, 페이지 오류 0. 스크린샷을 scratchpad에.
- `docs/plan.md`에 이 phase 결과를 적는다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run backtest   # 기본 설정 수치 불변 확인 (도착 24.1% · 수령 18.7%)
npm run build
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
