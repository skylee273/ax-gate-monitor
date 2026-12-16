# Step 2: server-sim-proxy

**서버 설정 전달 · 수집 초기화**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("6단계 · 더미 데이터 설정 화면" 절)
- `/knowledge/INDEX.md`
- `/packages/shared/src/sim.ts`
- `/packages/shared/src/types.ts`
- `/apps/mock-gateway/src/app.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/gateway.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/engine.test.ts`
- `/apps/server/src/guard.ts`
- `/apps/server/src/guard.test.ts`
- `/apps/server/src/history.ts`
- `/apps/server/src/server.test.ts`
- `/review/README.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

더미 데이터는 Mock Gateway(`apps/mock-gateway`, 포트 4100)가 기동할 때 `simulateDay()`(`apps/mock-gateway/src/sim.ts`)로 하루치를 메모리에 만들어 두고, "시뮬레이터 현재 시각 − 30초"까지만 `docs/api/gateway-spec.md` 규격으로 응답하는 방식이다. 분석 서버(`apps/server`, 포트 4000)는 60초마다 새 행만 받아 간다.
지금 바꿀 수 있는 것은 환경변수 `SIM_DATE` · `SIM_START`(기본 15:20) · `SIM_SPEED`뿐이고, 정체 시나리오 · 판매량 · 분할 확률 · 창구는 코드 상수다. 사용자가 화면에서 바꾸고 "적용"을 누르면 바로 반영되게 만든다.

결정 (사용자, 2026-12-16):
- 설정 항목: 시간(날짜 · 시작 시각 · 배속 · 시드), 정체 시나리오(5개 켜기/끄기 · 시간대), 물량 · 운항 · 창구(판매량 배율 · 운항 지연 비율 · 시뮬레이터의 인도장 창구 수 · 처리 속도), 원패킹 분할(분할 확률 · 고객 묶음 크기 분포).
- 적용: 적용 버튼으로 즉시. 시뮬레이터가 하루를 다시 만들고, 서버는 받은 자료를 비운 뒤 처음부터 다시 받는다.
- 화면: 별도 탭 "더미 데이터"(`#/sim`). 시뮬레이터로 돌 때만 보이고 실제 Gateway 연결이면 숨긴다.

전 step 공통 규칙:
- CRITICAL: **코드의 기본값은 바꾸지 않는다.** 같은 `simulateDay`를 예측 검증(`npm run backtest`, 합격선 20% — gate)과 테스트가 쓴다. 기본 설정으로 만든 하루는 지금과 똑같아야 한다.
- 시뮬레이터의 창구 수는 "현장이 실제로 이렇게 운영된다"를 흉내 내는 값이고, 예측이 가정하는 창구 수(`Settings.gates`, 설정 서랍)와 별개다. 둘을 하나로 합치지 않는다.
- 새 외부 의존성을 추가하지 않는다 (mock-gateway에는 zod가 없다 — 검사는 손으로 쓴 순수 함수로).
- 시각은 내부에서 epoch ms, 표시 · 형식 변환은 `packages/shared/src/time.ts`만 쓴다.

## 작업

1. `apps/server/src/gateway.ts`: `simConfig(): Promise<SimConfigState>`, `putSimConfig(config: unknown): Promise<SimConfigState>` (`/_sim/config`). 400이면 Gateway의 `errors`를 담은 오류를 던진다. 응답 타입 `SimConfigState`(step 1의 GET 모양)는 `packages/shared/src/sim.ts`에 둔다.
2. `apps/server/src/engine.ts`:
   - `resetForSim(): Promise<void>` — 수집 타이머를 멈추고 스토어 · VOC · 이벤트 · 평시 기준선 · 커서 · 운항 정보 캐시 · 예측 모델 · 정확도 · 정체 단계 · 인사이트 · 에이전트 결과 · 이력 칸 기록 상태를 비운 뒤 `start()`를 다시 한다. 진행 중인 수집과 겹치지 않게 한다(수집 중이면 끝난 뒤 초기화).
   - 첫 수집 시작 시각 고치기: 지금은 `backfillFrom`이 없으면 **실제 오늘** 06:00이다. mock 모드면 Gateway의 `/_sim/info`(`day`)로 **시뮬레이터 날짜** 06:00을 쓴다. 실제 Gateway 모드는 지금 그대로.
   - 스냅샷의 `collector`에 `sim: { generation: number; appliedAt: string; isDefault: boolean } | null`을 더한다 (mock이 아니면 null, 타입은 `packages/shared/src/types.ts`). `isDefault`는 설정이 `DEFAULT_SIM_CONFIG`와 같은지(date · start · speed는 빼고 비교 — 시간만 바꾼 것은 "기본 데이터"로 본다).
3. 이력: 적용할 때 `{ kind: 'sim-change', t, generation, changes: string[] }`를 남긴다 (`changes`는 "판매량 배율 1 → 1.5" 같은 한국어 문장, 개인정보 없음). 화면 · 원패킹 · 정확도 기록 읽기는 이 종류를 무시해도 된다 (예측 정확도 계산은 바꾸지 않는다 — 섞일 수 있다는 한계만 summary에 적는다).
4. 라우트 (새 파일 `apps/server/src/simRoutes.ts`, `main.ts`에서 등록):
   - `GET /api/sim/config` → Gateway 응답 그대로. 실제 Gateway 모드면 404 `{ message: '실제 Gateway 연결에서는 더미 데이터 설정을 쓸 수 없습니다' }`. Gateway에 닿지 않으면 502 `{ message }`.
   - `PUT /api/sim/config` — **관리 토큰 보호**(설정 저장과 같은 guard, `guard.ts`의 방식을 재사용). Gateway 400이면 400 `{ message, errors }`. 성공하면 이력 기록 → `engine.resetForSim()` → Gateway 응답 200.
5. README 서버 API 표와 `docs/ARCHITECTURE.md`에 두 라우트를 적는다.

테스트 (먼저 쓰고 실패 확인): 가짜 Gateway로
- `resetForSim` 뒤 스토어가 비고 커서가 시뮬레이터 날짜 06:00부터 다시 시작한다.
- mock 모드의 첫 수집 시작 시각이 `/_sim/info`의 날짜를 따른다(실제 오늘과 다른 날짜로 확인).
- `PUT /api/sim/config`: 토큰 없으면 401(토큰이 설정된 경우), Gateway 400 → 400과 errors, 성공 → 200 · `resetForSim` 1회 · 이력 `sim-change` 1건, gateway 모드 → 404, Gateway 꺼짐 → 502.
- 스냅샷 `collector.sim`이 mock이면 값, gateway면 null.

## Acceptance Criteria

```bash
npx vitest run apps/server/src
npm run typecheck
npm test
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. 문서와 다르게 했거나 문서에 없어 정한 것은 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "..."`로 남긴다 (K-013).
5. `phases/5-sim-settings/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 응답 모양 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 실제 Gateway 모드에서 이 라우트가 Gateway로 무엇이든 보내게 하지 마라. 이유: 실제 Gateway에는 `/_sim/*`가 없고, 사용자가 실제 Gateway 연결은 보류했다.
- 관리 토큰 검사를 빼거나 약하게 하지 마라. 이유: 적용은 수집 자료를 비우는 변경 요청이다.
- 예측 계산(`apps/server/src/forecast/**`)과 합격선을 바꾸지 마라. 이유: 이번 범위가 아니고 gate다.
- 웹 코드는 건드리지 마라. 이유: step 3의 일이다.
- 기존 테스트를 깨뜨리지 마라.
