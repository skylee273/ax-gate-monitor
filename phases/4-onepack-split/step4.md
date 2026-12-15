# Step 4: split-api

**설정 · 스냅샷 · 이력 · 일일 요약에 연결**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/apps/server/src/onepack/split.ts`
- `/apps/server/src/onepack/compare.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/levels.ts`
- `/apps/server/src/settings.ts`
- `/apps/server/src/settings.test.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/aggregate.ts`
- `/apps/server/src/history.ts`
- `/apps/server/src/summary.ts`
- `/apps/server/src/main.ts`
- `/review/README.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

물류창고의 DAS는 고객(여권)별로 물건을 모아(원패킹) 인도장으로 보낸다. 그런데 한 고객의 물건이 인도장에 **여러 번에 나뉘어 접수**되는 경우가 있다
(예: 고객번호 A0024의 빌 13건 중 7건은 12-14 20:54, 6건은 12-15 00:23 접수). 인도장은 나뉘어 온 물건을 고객번호별로 다시 합치는 작업을 해야 하고, 현장은 이 일에 시간과 인력이 많이 든다고 말한다.
확인하려는 가설: **한 번에 도착한 고객(원패킹)은 나뉘어 도착한 고객(분할)보다 미인도 비율과 인도 대기가 낮다.**

용어:
- 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(`DLV_CUST_NO`)의 빌들.
- 접수 시각: 빌이 인도장접수(처리상태 P13, 빌상태/위치 `02/31`)가 된 `CHG_HIST_TM`.
- 회차: 한 고객 묶음의 접수 시각을 시간순으로 놓고, 앞 빌과의 간격이 `Settings.onePack.splitGapMin`(분)을 넘으면 새 회차로 센다. 회차가 2 이상이면 "분할".
- 늦은 빌: 2회차 이후에 접수된 빌 (인도장이 다시 합쳐야 하는 대상).

## 작업

1. `Settings`에 추가 (`packages/shared/src/types.ts`, 기본값은 `packages/shared/src/levels.ts`):
   ```ts
   /** 원패킹 분할 분석 기준 — 임시값 */
   onePack: { /** 접수 간격이 이 값(분)을 넘으면 다른 회차 */ splitGapMin: number; /** 비교에 필요한 집단별 최소 고객 수 */ minSample: number };
   ```
   기본값 `{ splitGapMin: 30, minSample: 30 }`. 저장된 예전 설정 파일에 이 값이 없으면 기본값으로 채운다 (`apps/server/src/settings.ts`의 기존 보정 방식). 범위: splitGapMin 5~240, minSample 5~1000.
   - CRITICAL: `DEFAULT_SETTINGS`와 설정 범위는 gate(`review/config.json`의 default-settings · settings-range)다. 사람 승인 없이는 수정이 거절된다. **수정이 거절되면 다른 방법으로 넣지 말고 `blocked`로 끝내고, blocked_reason에 "사용자가 `python3 scripts/review/log.py approve-gate default-settings` 와 `approve-gate settings-range` 를 실행해야 함"이라고 적어라.**
2. `Snapshot`에 추가:
   ```ts
   /** 원패킹 분할 현황. 고객번호가 없어 계산하지 못하면 null */
   onePack: {
     /** 고객번호가 없는 빌 수 */ noKey: number;
     byGate: { gate: GateCode; /** 인도 전 고객 중 */ waiting: number; partial: number; ready: number;
               /** partial 고객 중 이미 온 물건이 2회차 이상인 고객 */ splitOpen: number; /** 지금 합쳐야 하는 늦은 빌 수 */ lateBillsOpen: number;
               /** 출국까지 riskWindowMin 이내인 partial 고객 */ partialAtRisk: number }[];
     /** 오늘 출국이 지난 고객 기준 비교 */ today: SplitCompare;
   } | null;
   ```
   `SplitCompare` 등 화면이 쓰는 타입은 `packages/shared/src/types.ts`로 옮기고 서버 파일은 거기서 import한다 (웹은 서버 코드를 import하지 않는다).
3. 엔진이 스냅샷을 만들 때 `groupCustomers` → `splitInfo` → `compareSplit`을 불러 채운다 (`apps/server/src/aggregate.ts` 또는 엔진의 스냅샷 조립 위치).
4. 이력: 하루가 끝날 때가 아니라 10분 간격 기록(`clusters` 기록과 같은 주기)에 `onepack` 종류 기록을 추가한다 — `{ kind: 'onepack', t, today: SplitCompare }`. `apps/server/src/history.ts`의 기록 종류에 추가.
5. 일일 요약: `DailySummary`에 `onePack: SplitCompare | null` 추가 — 그날의 마지막 `onepack` 기록. `apps/server/src/summary.ts`.

테스트: 설정 보정(예전 파일에 onePack이 없을 때 기본값) · 범위 밖 값 거절 · 손으로 만든 스토어로 스냅샷의 byGate 값(예: 고객 3명 — 접수 0건 / 일부 접수 2회차 / 전부 접수 → waiting 1, partial 1, ready 1, splitOpen 1) · 요약이 마지막 onepack 기록을 고른다 · 고객번호가 전부 없으면 `onePack`이 null.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/settings.test.ts apps/server/src/summary.test.ts apps/server/src/engine.test.ts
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
- 고객번호(`DLV_CUST_NO`)를 스냅샷 · 이력 · 로그에 고객 단위로 내보내지 마라. 집계 수치만 내보낸다. 이유: 화면에 필요 없는 식별자는 밖으로 내지 않는다.
- 기존 테스트를 깨뜨리지 마라.
