# Step 3: onepack-api

**설정 · 이력 · 분석 API 연결**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/apps/server/src/onepack/split.ts`
- `/apps/server/src/onepack/analysis.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/levels.ts`
- `/apps/server/src/settings.ts`
- `/apps/server/src/settings.test.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/engine.test.ts`
- `/apps/server/src/history.ts`
- `/apps/server/src/summary.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/server.test.ts`
- `/review/README.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

물류창고의 DAS는 고객(여권)별로 물건을 모아(원패킹) 인도장으로 보낸다. 그런데 한 고객의 물건이 인도장에 **여러 번에 나뉘어 접수**되는 경우가 있다
(예: 고객번호 A0024의 빌 13건 중 7건은 12-14 20:54, 6건은 12-15 00:23 접수). 인도장은 나뉘어 온 물건을 고객번호별로 다시 합치는 작업을 해야 하고, 현장은 이 일에 시간과 인력이 많이 든다고 말한다.
확인하려는 가설: **한 번에 도착한 고객(원패킹)은 나뉘어 도착한 고객(분할)보다 미인도 비율이 낮고 인도까지 걸리는 시간이 짧다.**

용어 (사용자 결정 2026-12-15):
- 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(`DLV_CUST_NO`)의 빌들.
- 접수일시: 빌이 인도장접수(처리상태 P13, 빌상태/위치 `02/31`)가 된 `CHG_HIST_TM`을 **분 단위로 자른 값** (현장 화면 One Pack분류의 '접수일시'와 같은 단위).
- 회차: 한 고객 묶음에서 서로 다른 접수일시의 개수. **접수일시가 두 가지 이상이면 "분할"**, 하나면 "원패킹". 간격 기준값은 두지 않는다.
- 늦은 빌: 가장 이른 접수일시가 아닌 빌 (인도장이 다시 합쳐야 하는 대상).
- 이번 범위: 계산과 분석 화면(장표)까지. 인도장 화면 패널, 일일 요약 연결, 시뮬레이터의 합치기 작업 모델과 검증 스크립트는 하지 않는다.

## 작업

1. `Settings`에 추가 (`packages/shared/src/types.ts`, 기본값은 `packages/shared/src/levels.ts`):
   ```ts
   /** 원패킹 분할 분석 기준 — 임시값 */
   onePack: { /** 비교에 필요한 집단별 최소 고객 수 */ minSample: number; /** 늦은 빌 1건을 다시 합치는 데 드는 시간(분) — 현장 확인 전 임시값 */ mergeMinPerBill: number };
   ```
   기본값 `{ minSample: 30, mergeMinPerBill: 4 }`. 저장된 예전 설정 파일에 없으면 기본값으로 채운다 (`apps/server/src/settings.ts`의 기존 보정 방식). 범위: minSample 5~1000, mergeMinPerBill 0.5~60.
   - CRITICAL: `DEFAULT_SETTINGS`와 설정 범위는 gate(`review/config.json`의 default-settings · settings-range)다. 사람 승인 없이는 수정이 거절된다. **수정이 거절되면 다른 방법으로 넣지 말고 `blocked`로 끝내고, blocked_reason에 "사용자가 `python3 scripts/review/log.py approve-gate default-settings` 와 `approve-gate settings-range` 를 실행해야 함"이라고 적어라.**
2. 엔진: `engine.onePack(date?: string): OnePackAnalysis | null` — 스토어에서 `groupCustomers` → `splitInfo` → `analyzeOnePack`. 고객번호가 있는 빌이 하나도 없으면 null. `date`가 없으면 오늘(Gateway 시각의 KST 날짜), 출국일이 그 날짜인 고객만.
3. 이력: `clusters` 기록과 같은 10분 주기로 `{ kind: 'onepack', t, analysis: OnePackAnalysis }`를 쓴다 (`apps/server/src/history.ts`의 기록 종류에 추가). 고객 단위 자료는 쓰지 않는다.
4. 라우트 (`apps/server/src/main.ts`, 일일 요약 라우트와 같은 방식):
   - `GET /api/onepack?date=YYYYMMDD` — 오늘이면 엔진의 현재 계산, 지난 날짜면 그날의 마지막 `onepack` 기록. 자료가 없으면 404, 날짜 형식이 틀리면 400.
   - `GET /api/onepack/days` — `onepack` 기록이 있는 날짜 목록.
   - `GET /api/onepack/range?from=YYYYMMDD&to=YYYYMMDD` — 날짜별 `{ date, splitRate, lateBills, onePackUndeliveredRate, splitUndeliveredRate }` 목록 (추이 표용). 최대 31일.

테스트: 설정 보정 · 범위 밖 값 거절 · 손으로 만든 스토어(고객 3명: 원패킹 인도 / 분할 인도 / 분할 미인도)로 `engine.onePack()` 값 · 고객번호가 전부 없으면 null · 라우트 200/400/404 · range가 날짜별 마지막 기록을 고른다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/settings.test.ts apps/server/src/engine.test.ts apps/server/src/server.test.ts
npm run typecheck
npm test
npm run build
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- gate 수정이 거절됐을 때 기본값을 다른 파일에 숨겨 넣지 마라. 이유: 묻기가 거절되면 다른 길로 바꾸지 않는다 (CLAUDE.md 검토 절).
- 고객번호(`DLV_CUST_NO`)나 고객 단위 행을 API · 이력 · 로그로 내보내지 마라. 집계 수치만 내보낸다. 이유: 화면에 필요 없는 식별자는 밖으로 내지 않는다.
- 스냅샷(`/api/snapshot`)과 일일 요약에 이 분석을 넣지 마라. 이유: 이번 범위는 별도 분석 화면뿐이다 (사용자 결정).
- 기존 테스트를 깨뜨리지 마라.
