# Step 1: gateway-config

**Mock Gateway 설정 읽기 · 저장 · 다시 만들기**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("6단계 · 더미 데이터 설정 화면" 절)
- `/knowledge/INDEX.md`
- `/packages/shared/src/sim.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/main.ts`
- `/apps/mock-gateway/package.json`
- `/docs/api/gateway-spec.md`
- `/.env.example`
- `/.gitignore`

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

1. `apps/mock-gateway/src/main.ts`를 둘로 나눈다: 새 파일 `apps/mock-gateway/src/app.ts`에 `createApp(opts: { config: SimConfig; configFile: string | null; clock: () => number })`(Fastify 앱과 상태를 만든다, `listen`하지 않음), `main.ts`는 환경변수 · 파일을 읽고 `listen`만.
   - `clock`은 실제 시각(epoch ms)을 주는 함수다. 테스트가 시각을 정할 수 있게 주입한다.
2. 상태: `config`, `generation`(1부터, 적용할 때마다 +1), `appliedAt`, 실황 · 평시 `SimResult`, 시뮬레이터 시계 기준점(적용 순간 = `config.start`). 날짜는 `config.date ?? 띄운 날(KST)`.
3. 기동 시 설정: `SIM_CONFIG_FILE`(기본 `apps/mock-gateway/data/sim-config.json`)이 있으면 그 파일(검사 통과 시)을, 없으면 `DEFAULT_SIM_CONFIG`에 환경변수 `SIM_DATE` · `SIM_START` · `SIM_SPEED`를 덮은 값을 쓴다. 파일이 깨졌으면 경고 1줄을 남기고 기본값으로 뜬다. `apps/mock-gateway/data/`는 `.gitignore`에 넣는다.
4. 라우트 (시뮬레이터 전용, 실제 Gateway에는 없음 — `docs/api/gateway-spec.md`의 시뮬레이터 전용 절에 적는다):
   - `GET /_sim/config` → `{ config, defaults: DEFAULT_SIM_CONFIG, generation, appliedAt, day, simNow, totals: { bills, events, voc } }` (시각은 ISO KST).
   - `PUT /_sim/config` (본문 = SimConfig 전체) → `validateSimConfig` 실패면 400 `{ code: 'BAD_REQUEST', message, errors: string[] }`. 통과하면 실황 · 평시를 다시 만들고(step 0의 `simOptionsOf`), 시계를 `config.start`로 되돌리고, `generation`을 올리고, 파일에 저장(쓰기 실패는 경고만, 적용은 유지)한 뒤 GET과 같은 모양으로 200.
   - `/_sim/info`에 `generation` · `appliedAt` · `config`를 더한다.
   - 기존 데이터 라우트(`/v1/...`)의 응답 모양은 바꾸지 않는다. 다만 다시 만든 뒤에는 새 하루의 자료를 준다 (예전 커서로 오면 새 자료 기준으로 이어 줘도 된다 — 서버가 step 2에서 커서를 처음부터 다시 잡는다).
5. 다시 만드는 동안(수백 ms) 들어온 요청은 예전 자료나 새 자료 중 하나를 온전히 받으면 된다 (섞이지 않게 한 번에 바꿔 끼운다).
6. `.env.example`의 시뮬레이터 절에 `SIM_CONFIG_FILE` 설명과 "`.env` 파일은 자동으로 읽히지 않는다 — 명령 앞에 붙이거나 화면(더미 데이터 탭)에서 바꾼다"를 적는다.

테스트 (먼저 쓰고 실패 확인, 새 파일 `apps/mock-gateway/src/app.test.ts`, `app.inject` 사용, 설정 파일은 임시 폴더):
- 파일 없이 띄우면 GET이 기본값 · generation 1.
- PUT 범위 밖 → 400과 오류 목록, 상태 그대로.
- PUT salesScale 2 → 200, generation 2, totals.bills가 늘고, simNow가 config.start로 돌아가고, 파일에 저장, 그 뒤 GET이 같은 값.
- 저장된 파일로 다시 `createApp` → 그 설정으로 뜸. 깨진 파일 → 기본값.
- `clock`을 10분 앞으로 → `/v1/bond/bill-loc-hist`가 더 많은 행을 준다(시계가 흐른다).

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src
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

- 기본값을 바꾸지 마라. 이유: 예측 검증 · 테스트가 기대고 있다.
- `/_sim/config`에 인증을 넣지 마라. 이유: Mock Gateway는 서버만 부르는 내부 시뮬레이터이고, 변경 보호는 서버(step 2)가 관리 토큰으로 한다.
- 새 의존성(zod 등)을 mock-gateway에 추가하지 마라. 이유: CLAUDE.md. 검사는 shared의 `validateSimConfig`.
- 서버 · 웹 코드는 건드리지 마라. 이유: step 2 · 3의 일이다.
- 기존 테스트를 깨뜨리지 마라.
