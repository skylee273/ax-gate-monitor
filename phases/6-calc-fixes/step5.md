# Step 5: onepack-server

**원패킹 분석 — 서버**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/explain/decisions-58.md`
- `/docs/explain/onepack-analysis.html`
- `/apps/server/src/onepack/split.ts`
- `/apps/server/src/onepack/split.test.ts`
- `/apps/server/src/onepack/analysis.ts`
- `/apps/server/src/onepack/analysis.test.ts`
- `/apps/server/src/onepack/routes.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/store.ts`
- `/packages/shared/src/types.ts`
- `/docs/plan.md`

이전 step에서 만들어진 코드와 `phases/6-calc-fixes/index.json`의 이전 step summary를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

2026-12-16에 모든 화면의 계산식을 코드에서 뽑아(`docs/explain/onepack-analysis.html` 2부, 근거 `파일:줄` 포함) 점검했고, 찾은 58건 각각에 사용자가 결정을 내렸다. 결정표는 `docs/explain/decisions-58.md`가 기준이다 (번호 #N으로 부른다). 이 phase는 그 결정을 구현한다.
구현하지 않는 것: #1(그대로 둠), #39(Gateway 연결 재개 때), #57(이미 완료).

전 step 공통 규칙:
- CRITICAL: 결정표에 적힌 것만 바꾼다. 결정 문구가 구현을 하나로 정하지 못하면 가장 단순한 쪽을 고르고 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "#N: ..."`로 남긴다.
- CRITICAL: 기준값 · 합격선(`review/config.json`의 gates: `scripts/backtest.ts`의 BACKTEST_LIMIT · overLimit, `packages/shared/src/levels.ts`의 DEFAULT_SETTINGS · SETTINGS_RANGE, `packages/shared/src/clusters.ts`의 defaultSla)은 바꾸지 않는다. 고치면 hook이 사람에게 묻는다. 거절되면 다른 길로 우회하지 말고 기록만 남기고 넘어간다.
- CRITICAL: 추정값은 화면 · API에서 추정임을 드러낸다. 개인정보(고객번호 · 빌번호 · VOC 본문)를 새 응답 · 이력 · 로그에 넣지 않는다. VOC 본문을 화면으로 보낼 때는 `apps/server/src/mask.ts`를 거친다.
- 계산은 I/O 없는 순수 함수, 시각은 인자로 받는다 (`Date.now()` 직접 호출 금지). 시각 표시는 `packages/shared/src/time.ts`만 쓴다.
- TDD: 바꾸는 계산마다 손으로 계산한 예제를 테스트에 먼저 넣고 실패를 본 뒤 구현한다.
- 시뮬레이터 기본값(`apps/mock-gateway/src/sim.ts`, `packages/shared/src/sim.ts`)은 바꾸지 않는다.
- 수동 확인으로 서버를 띄울 때는 4100/4000이 아닌 포트를 쓰고, 임시 파일은 절대 경로로 scratchpad에 둔다(셸 변수가 비어 `/`에 파일이 생긴 적이 있다 — K-012). `rm -rf`를 쓰지 않는다.
- 위험 경로(`review/config.json` riskPaths: `packages/shared/src/**`, `apps/server/src/forecast/**`, `apps/server/src/settings.ts`, `apps/server/src/mask.ts` 등)를 건드리면 커밋 전에 `python3 scripts/review/prepare.py` → step-reviewer 검토를 받는다(CLAUDE.md "검토").

## 작업

원패킹 분석 계산과 응답을 결정대로 고친다. 고객 단위 식별자(고객번호 · 묶음 키 · 빌번호)는 여전히 응답 · 이력 · 로그에 넣지 않는다.

- **#40** `OnePackAnalysis`에 계산에 쓴 `minSample`, `mergeMinPerBill`을 싣는다(지난 날짜는 기록 당시 값).
- **#41** 판매취소로 뺀 빌 수 `canceledBills`를 응답에 싣는다. 일부만 취소된 고객은 지금처럼 남은 빌로 판단하되 그런 고객 수 `partlyCanceledCustomers`도 싣는다.
- **#43** 출국이 지난 고객 가운데 접수된 빌 수 < 빌 수인 고객을 "일부만 도착"(`partial`) 집단으로 분리한다. 원패킹 · 분할 비교에는 모든 빌이 접수된 고객만 넣고, `partial` 집단은 고객 수 · 미인도 비율만 따로 낸다. 한 건도 접수되지 않은 고객 수 `noneReceived`도 낸다.
- **#44** "출국이 지났는가"는 운항 정보의 변경 출발(ESTM → SCHD)을 쓰고, 운항 정보가 없으면 헤더 `DPTR_DTTM`. 고객 묶음 키의 출국일은 지금처럼 헤더 기준(키가 흔들리지 않게).
- **#45** 응답에 계산 시각 `computedAt`(ISO KST)을 싣는다. 지난 날짜는 기록 시각.
- **#46** 시간대별 늦은 빌을 출국일 당일 / 전날 접수로 나눈다(`byHour`는 당일, `byHourPrevDay`는 전날).
- **#47** 두 집단 미인도 비율이 모두 0 또는 모두 1이면 `undeliveredDiff`의 구간을 null로 하고(차이 d는 0) verdict는 `no-difference`.
- **#42**(서버 부분) 타입 주석의 "늦은 빌" 설명을 "첫 회차보다 늦게 접수된 빌(출국 전 · 미인도 포함)"로.
- 손계산 테스트를 각 항목에 넣는다. `docs/plan.md` 원패킹 절의 정의도 맞춘다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - shared에만 공용 타입 · 규칙이 있는가 (웹 ↔ 서버 직접 import 없음)?
   - CLAUDE.md CRITICAL 규칙(추정 표시, 개인정보, 순수 함수, gate)을 어기지 않았는가?
   - 이 step이 맡은 결정 번호를 모두 처리했는가? 처리하지 못한 번호는 이유와 함께 summary에 적었는가?
3. 결과에 따라 `phases/6-calc-fixes/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "처리한 #번호 · 바뀐 API/타입 필드 · 다음 step이 알아야 할 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (gate 변경 승인 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 결정표에 없는 화면 · 계산 변경을 하지 마라. 이유: 사용자가 58건을 하나씩 확인해 범위를 정했다.
- 합격선 · 기준값(gate)을 바꾸거나 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라. 결정 때문에 기대값이 바뀌는 테스트는 이유를 주석으로 남기고 새 기대값을 손으로 계산해 넣는다.
