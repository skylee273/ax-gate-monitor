# Step 0: customer-key

**고객번호를 Gateway 규격 · 타입 · 시뮬레이터 헤더에 추가**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/docs/api/gateway-spec.md`
- `/docs/data-requests.md`
- `/packages/shared/src/types.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/sim.test.ts`
- `/apps/server/src/store.ts`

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

빌을 고객 단위로 묶을 키가 지금은 없다. 판매빌 헤더에 인도장 고객번호를 추가한다.

1. `packages/shared/src/types.ts`의 `SaleBillHeader`에 필드 추가:
   ```ts
   /** 인도장 고객번호 (여권 · 출국시간 · 시간대로 채번한 번호, 예: 'A0024') — ⚠ 가정 스키마: 실제 컬럼명 미확인. 없으면 null */
   DLV_CUST_NO: string | null;
   ```
2. `docs/api/gateway-spec.md` 2절(판매빌 헤더) 응답에 `DLV_CUST_NO`를 추가하고, "⚠ 가정: 화면 One Pack분류[BOPD030_T01_A]의 '고객번호'에 해당하는 값. 여권번호 · 고객명은 받지 않는다. 이 값이 없으면 원패킹 분할 분석은 비활성화된다"를 적는다.
3. `docs/data-requests.md` 표에 ★★ 행 추가: "인도장 고객번호(빌 ↔ 고객 묶음 키)와 그 채번 규칙 · 고객번호가 붙는 시점" — 이유: 원패킹 분할 도착 분석. ★ 행 추가: "고객이 인도장에 온 시각(번호표 · 호출 기록)" — 이유: 실데이터에서 대기시간을 직접 재려면 필요(지금은 인도 시각만 있음).
4. `apps/mock-gateway/src/sim.ts`: 빌을 만든 **뒤에** 고객 묶음을 정해 헤더에 `DLV_CUST_NO`를 채운다.
   - 같은 편(`flight.no`) · 같은 인도장의 빌을 고객 1명당 1~N건으로 묶는다. 묶음 크기 분포: 1건 45%, 2~3건 35%, 4~8건 17%, 9~15건 3% (임시값, 상수로 두고 주석에 임시값이라고 적는다).
   - 같은 고객의 빌은 `customerAt`(고객이 인도장에 오는 시각)이 같아야 한다 — 묶음의 첫 빌 값으로 맞춘다.
   - 고객번호 형식: 인도장별 · 출국일별로 `'A' + 4자리 순번`.
   - CRITICAL: 고객 묶음에는 **별도의 난수 흐름**(기존 `rnd`와 다른 시드)을 쓴다. 기존 난수 흐름의 호출 순서가 바뀌면 빌 · 이력이 통째로 달라져 예측 검증 수치(`npm run backtest`)가 바뀐다.
   - `customerAt`을 맞추는 것 때문에 이력이 달라지는 것은 피할 수 없다. 바뀐 뒤 `npm run backtest` 결과(도착 · 수령 오차)를 이 step의 summary와 `python3 scripts/review/log.py add --type note --key spec-gap`로 남긴다. 합격선은 건드리지 않는다.
5. 서버 쪽은 이 step에서 타입만 맞춘다 (헤더를 저장하는 곳이 새 필드를 버리지 않는지 `apps/server/src/store.ts`에서 확인).

테스트(`apps/mock-gateway/src/sim.test.ts`에 추가): 모든 헤더에 고객번호가 있다 · 같은 고객번호(같은 인도장 · 출국일)의 빌은 편명과 `customerAt`이 같다 · 묶음 크기 1건 비율이 30~60% 사이 · 같은 시드로 두 번 만들면 고객번호가 같다.

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src/sim.test.ts
npm run typecheck
npm test
npm run backtest || true   # 수치를 summary에 적는다. 기준 초과(종료 코드 1)는 이 step 전부터 그랬다
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 여권번호 · 고객명을 규격 · 타입 · 시뮬레이터에 넣지 마라. 이유: 분석에는 묶음 키만 필요하고, 개인정보는 받지 않는 것이 원칙이다.
- `scripts/backtest.ts`의 기준값 · 판정 함수를 바꾸지 마라. 이유: 합격선은 사람 승인 없이 바꾸지 않는다 (gate).
- 기존 테스트를 깨뜨리지 마라.
