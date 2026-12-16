# Step 2: forecast-model

**예측 모델 — 대기열 시작값 · 자정 · 칸 정렬 · 대체 SLA**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/explain/decisions-58.md`
- `/docs/explain/onepack-analysis.html`
- `/apps/server/src/forecast/index.ts`
- `/apps/server/src/forecast/index.test.ts`
- `/apps/server/src/forecast/pickup.ts`
- `/apps/server/src/forecast/pickup.test.ts`
- `/apps/server/src/forecast/queue.ts`
- `/apps/server/src/forecast/unsold.ts`
- `/apps/server/src/forecast/nextday.ts`
- `/apps/server/src/forecast/nextday.test.ts`
- `/apps/server/src/forecast/arrival.ts`
- `/apps/server/src/forecast/arrival.test.ts`
- `/apps/server/src/forecast/accuracy.ts`
- `/scripts/backtest.ts`
- `/packages/shared/src/types.ts`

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

예측 계산(`apps/server/src/forecast/**`, 위험 경로)을 결정대로 고친다. 작업 전에 `npm run backtest` 출력을 scratchpad에 저장하고(현재 도착 24.1% · 수령 18.7%), 작업 후 다시 돌려 둘 다 summary와 `docs/plan.md` 결과표에 적는다. **수치가 나빠져도 합격선을 바꾸지 않는다** — 결과를 그대로 기록한다.

- **#24 지금 대기 나누기**: `forecastPickups`의 결과에 두 값을 따로 낸다.
  - `counterQueueNow`(창구 앞 줄): 물건이 인도장에 접수(P13)됐고 아직 인도 · 미인도가 아니며, 고객이 왔다고 볼 몫(오는 시각이 지난 몫).
  - `waitingGoodsNow`(물건 기다리는 고객): 아직 물건이 접수되지 않았는데 고객이 왔다고 볼 몫.
  - 대기열(`simulateQueue`)의 시작 잔량은 `counterQueueNow`만 쓴다. 지금의 "물건 도착 뒤 3분 넘으면 고객 안 옴" 규칙은 창구 앞 줄 판정에 맞게 다시 정하고 근거를 주석과 deviation으로 남긴다.
  - shared `GateForecast`에 두 필드를 더하고 `backlogNow`는 둘의 합으로 유지(웹 호환).
  - 손계산 테스트: 접수된 빌 2건(오는 몫 각 0.5) + 미접수 빌 1건(오는 몫 1) → 창구 앞 1, 물건 기다림 1.
- **#33 칸 정렬**: 오늘 예측 칸을 30분 경계에 맞춘다. 첫 칸은 지금 시각이 속한 경계 칸(예: 14:07 → 14:00~14:30, 남은 부분만의 수요), 그 뒤 :00 · :30 칸. 정확도 기록(`accuracy.ts`)의 1시간 · 2시간 뒤 칸 고르기도 경계 기준으로 맞춘다.
- **#32 자정 근처**: 다음 날 예측에서 0시 전으로 떨어지는 몫은 버리지 않고 0시 칸에 넣는다. 오늘 예측의 안 팔린 물량은 예측 범위가 자정을 넘으면 다음 날 운항편(`flightsTomorrow`)의 새벽 편도 포함한다.
- **#35 대체 SLA**: 도착 예측에서 체류 표본이 없을 때 쓰는 대체값을 `CLUSTER_BY_ID[...].defaultSla` 상수 대신 `settings.sla[구간]`으로. 기본 설정이면 값이 같아 backtest가 변하지 않아야 한다(확인).
- 문서: `apps/server/src/forecast/index.ts`의 caveats 문장을 새 계산에 맞게 고친다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run backtest   # 결과를 summary에 적는다 (합격선 초과여도 실패로 보지 않는다 — 현재도 도착 24.1%로 초과)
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

- `scripts/backtest.ts`의 합격선 · 판정 함수를 건드리지 마라. 이유: gate.
- backtest 수치를 맞추려고 상수를 조정하지 마라. 이유: 결정은 계산의 뜻을 바로잡는 것이지 수치를 맞추는 것이 아니다.
- 결정표에 없는 화면 · 계산 변경을 하지 마라. 이유: 사용자가 58건을 하나씩 확인해 범위를 정했다.
- 합격선 · 기준값(gate)을 바꾸거나 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라. 결정 때문에 기대값이 바뀌는 테스트는 이유를 주석으로 남기고 새 기대값을 손으로 계산해 넣는다.
