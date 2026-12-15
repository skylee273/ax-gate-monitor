# Step 6: split-summary-view

**일일 요약(장표)에 원패킹 vs 분할 비교 추가, 시뮬레이터로 검증**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/docs/UI_GUIDE.md`
- `/packages/shared/src/types.ts`
- `/apps/web/src/views/SummaryView.tsx`
- `/apps/web/src/views/summaryText.ts`
- `/apps/web/src/views/summaryText.test.ts`
- `/apps/server/src/onepack/compare.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/scripts/backtest.ts`
- `/docs/plan.md`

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

1. `apps/web/src/views/SummaryView.tsx`에 "원패킹과 분할 도착 비교" 절을 추가한다 (`summary.onePack`):
   - 표: 행 = 원패킹 / 분할, 열 = 고객 수 · 미인도 비율 · 완비 후 인도까지(중앙값, 분) · 완비 후 출국까지(중앙값, 분).
   - 표 아래 한 줄 판정 (문구 함수는 `apps/web/src/views/summaryText.ts`, 테스트 포함):
     - 'split-worse': "분할 도착 고객의 미인도 비율이 원패킹보다 X%p 높습니다 (95% 구간 A~B%p). 상관관계이며 원인으로 단정할 수 없습니다."
     - 'no-difference': "두 집단의 미인도 비율 차이는 오차 범위 안입니다 (X%p, 구간 A~B%p)."
     - 'onepack-worse': 같은 형식으로 반대 방향.
     - 'insufficient': "비교할 고객 수가 모자랍니다 (원패킹 N명, 분할 M명 · 집단별 최소 K명)."
   - 빌 수별 표(`byBillCount`의 '2-3', '4+')를 접힌 상태로 둔다. "전체 고객 중 분할 X% · 인도장이 다시 합친 물건 N건"을 절 머리에 적는다.
   - "빌 2건 이상 고객만 비교" · "완비 후 인도까지는 고객 대기시간이 아님"을 각주로 적는다.
2. 검증 스크립트 `scripts/onepack-check.ts` (`package.json`에 `"onepack-check": "tsx scripts/onepack-check.ts"` — 실행 방식은 `scripts/backtest.ts`와 같게): 시뮬레이터 하루치를 만들고
   - (a) 서버 계산(`groupCustomers` → `splitInfo`)의 회차 수 · 분할 여부가 시뮬레이터 정답(`truth.customers`)과 고객별로 일치하는 비율,
   - (b) 정답의 실제 대기시간(`waitMin`)과 미인도 비율을 원패킹 / 분할로 나눈 값과 `compareSplit` 결과를 나란히 출력,
   - (c) 합치기 시간을 0으로 둔 시뮬레이션에서는 `verdict`가 'split-worse'로 나오지 않는지(심지 않은 효과를 지어내지 않는지)를 출력한다. 시드 5개.
   (a)가 95% 미만이면 종료 코드 1.
3. `docs/plan.md`의 "5단계" 절에 검증 결과 표(시드별 일치율, 두 집단의 미인도 비율 · 대기시간, 합치기 시간 0일 때의 판정)를 적는다. 시뮬레이터 결과는 **넣어 둔 가정이 되돌아온 것**이며 현장의 사실이 아니라고 밝힌다.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/summaryText.test.ts
npm run typecheck
npm test
npm run build
npm run onepack-check
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 시뮬레이터 결과를 "분할 도착이 미인도를 늘린다"는 현장 결론처럼 문서 · 화면에 쓰지 마라. 이유: 시뮬레이터에는 우리가 넣은 가정만 있다. 결론은 실데이터로만 낸다.
- (a)의 기준(95%)에 못 미치면 기준을 낮추지 말고 결과를 그대로 기록하라. 이유: 합격선에 못 미치면 낮추지 않는다 (K-005).
- 기존 테스트를 깨뜨리지 마라.
