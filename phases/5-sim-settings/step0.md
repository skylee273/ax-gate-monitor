# Step 0: sim-config

**시뮬레이터 설정 타입 · 기본값 · 범위 검사**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("6단계 · 더미 데이터 설정 화면" 절)
- `/knowledge/INDEX.md`
- `/packages/shared/src/index.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/clusters.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/sim.test.ts`
- `/apps/mock-gateway/src/main.ts`
- `/scripts/backtest.ts`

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

1. 새 파일 `packages/shared/src/sim.ts` (웹 · 서버 · Mock Gateway가 함께 쓴다, `index.ts`에서 내보낸다):
   ```ts
   export type ScenarioId = 'dispatchT1' | 'onePackBatch' | 'customsSlow' | 'gateT1EStaff' | 'shuttleCon';
   export interface SimScenario { id: ScenarioId; label: string; from: string /* HH:MM */; to: string; enabled: boolean }
   export interface SimConfig {
     /** YYYYMMDD. null이면 Mock Gateway를 띄운 날(KST 오늘) */
     date: string | null;
     /** 적용(또는 기동) 순간의 시뮬레이터 시각 HH:MM */
     start: string;
     /** 배속 (1 = 실시간) */
     speed: number;
     /** 실황 난수 시드. null이면 날짜 시드(YYYYMMDD 숫자) */
     seed: number | null;
     scenarios: SimScenario[];
     /** 판매량 배율 (1 = 지금) */
     salesScale: number;
     /** 운항 지연 비율 (0.1 = 10%) */
     flightDelayRate: number;
     /** 시뮬레이터가 흉내 내는 인도장 실제 창구 운영 (예측 가정값 Settings.gates와 별개) */
     gateOps: Record<GateCode, { counters: number; perCounterPerHour: number }>;
     /** 분할 도착 확률: 원패킹 일괄 처리 시간대 · 그 밖 */
     split: { onePackBatch: number; other: number };
     /** 고객 1명의 빌 수를 뽑는 분포(%): 1건 · 2~3건 · 4~8건 · 9~15건. 합 100 */
     bundleSize: { one: number; twoToThree: number; fourToEight: number; ninePlus: number };
   }
   export const DEFAULT_SIM_CONFIG: SimConfig;
   export const SIM_CONFIG_RANGE: { speed; salesScale; flightDelayRate; counters; perCounterPerHour; splitProb; bundlePct }; // {min, max, int}
   export function validateSimConfig(raw: unknown): { ok: true; config: SimConfig } | { ok: false; errors: string[] };
   ```
   - `DEFAULT_SIM_CONFIG`는 **지금 코드의 값과 정확히 같아야 한다**: date null, start '15:20', speed 1, seed null, 시나리오 5개(지금 `DEFAULT_SCENARIOS`의 id · label · 시간대 · 켬), salesScale 1, flightDelayRate 0.1(`DELAY_RATE`), gateOps = `DEFAULT_GATE_OPS`, split = `DEFAULT_SPLIT_PROB`(0.3 · 0.05), bundleSize = 45 · 35 · 17 · 3 (`BUNDLE_SIZE_DIST`).
   - 범위(임시, 시뮬레이터 전용 — 운영 기준값이 아니다): speed 1~60, salesScale 0.2~3, flightDelayRate 0~0.5, counters 1~30 정수, perCounterPerHour 5~200, 분할 확률 0~1, 묶음 비율 각 0~100이고 합이 100(±0.01). date는 실제 있는 YYYYMMDD 또는 null, start · 시나리오 시각은 00:00~23:59의 HH:MM이고 시나리오는 from < to, 시나리오는 5개 id가 하나씩, seed는 null 또는 1~2^31−1 정수.
   - `validateSimConfig`는 모르는 필드를 버리고, 오류는 "필드 경로: 이유" 한국어 문장 목록으로 돌려준다. 순수 함수.
2. `apps/mock-gateway/src/sim.ts`:
   - `DEFAULT_SCENARIOS` · `DEFAULT_GATE_OPS` · `DEFAULT_SPLIT_PROB`는 shared의 `DEFAULT_SIM_CONFIG`에서 만든 값으로 바꾸되 **이름과 값은 그대로** 내보낸다 (기존 import가 깨지지 않게).
   - `simulateDay` opts에 `flightDelayRate?: number`, `bundleSize?: SimConfig['bundleSize']`를 더한다. 주지 않으면 지금 상수와 같다. `scheduleFor(dayMs, seed?, opts?)`도 `flightDelayRate`를 받는다 (다음 날 운항 정보).
   - `simOptionsOf(config: SimConfig): { live: SimulateDayOptions; normal: SimulateDayOptions; seedFor(day0) }`(이름은 재량) — 실황은 설정 전부, 평시 기준선은 **시나리오만 끄고 시드는 7_777_777 고정**, 나머지(판매량 · 운항 지연 · 창구 · 분할 · 묶음)는 실황과 같게.
   - CRITICAL: 난수 소비 순서를 바꾸지 마라. 이유: 바꾸면 기본 설정에서도 하루가 달라져 예측 검증 수치와 기존 테스트의 고정값이 바뀐다.

테스트 (먼저 쓰고 실패 확인):
- `packages/shared/src/sim.test.ts`: 기본값 통과, 범위 밖 · 정수 아님 · 묶음 합 ≠ 100 · from ≥ to · 시나리오 id 누락/중복 · 없는 날짜(20261231은 통과, 20260230은 실패)마다 오류 문장, 모르는 필드는 버림.
- `apps/mock-gateway/src/sim.test.ts`: `simulateDay(day)`와 `simulateDay(day, simOptionsOf(DEFAULT_SIM_CONFIG).live)`가 같은 결과(빌 수 · 이벤트 · VOC를 deep-equal 또는 해시), 평시도 지금 `simulateDay(day, { scenarios: [], seed: 7_777_777 })`와 같음. salesScale 2면 빌이 늘고, 시나리오를 모두 끄면 정체 시나리오 시간대 체류가 줄고, flightDelayRate 0이면 지연 편 0, split 0이면 분할 0, bundleSize one 100이면 고객 = 빌 수.

## Acceptance Criteria

```bash
npx vitest run packages/shared/src/sim.test.ts apps/mock-gateway/src/sim.test.ts
npm run typecheck
npm test
npm run backtest   # 종료 코드 1이 정상(도착 오차가 합격선 초과). 출력의 도착 · 수령 WAPE가 변경 전(24.1% · 18.7%)과 같아야 한다
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. 문서와 다르게 했거나 문서에 없어 정한 것은 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "..."`로 남긴다 (K-013).
5. `phases/5-sim-settings/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 응답 모양 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 기본값(시나리오 · 창구 · 분할 · 묶음 · 지연 비율 · 판매량)을 바꾸지 마라. 이유: 예측 검증 수치와 숨긴 테스트 · 기존 테스트가 이 값에 기대고 있다.
- `scripts/backtest.ts`, `review/config.json`, `packages/shared/src/levels.ts`를 수정하지 마라. 이유: gate.
- Mock Gateway의 HTTP 동작(`main.ts`)은 이 step에서 바꾸지 마라. 이유: step 1의 일이다.
- 기존 테스트를 깨뜨리지 마라.
