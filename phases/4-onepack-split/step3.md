# Step 3: split-compare

**원패킹 vs 분할 비교 통계 (순수 함수)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/apps/server/src/onepack/split.ts`
- `/apps/server/src/onepack/split.test.ts`
- `/packages/shared/src/types.ts`
- `/apps/server/src/forecast/accuracy.ts`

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

`apps/server/src/onepack/compare.ts`와 테스트. 출국이 지난(결과가 정해진) 고객 묶음만 비교한다.

```ts
export interface GroupStat {
  customers: number; bills: number;
  /** 미인도 고객 비율 (0~1). customers가 0이면 null */ undeliveredRate: number | null;
  /** 마지막 접수 → 인도(분) 중앙값. 인도된 고객이 없으면 null */ handoverMedianMin: number | null;
  /** 마지막 접수 → 출국(분) 중앙값 */ marginMedianMin: number | null;
}
export interface RateDiff { /** 분할 − 원패킹 (비율 차) */ value: number; /** 95% 구간 (정규 근사) */ low: number; high: number }
export interface SplitCompare {
  onePack: GroupStat; split: GroupStat;
  /** 전체 고객 중 분할 비율 */ splitRate: number | null;
  /** 분할 고객의 늦은 빌 합계 = 인도장이 다시 합친 빌 수 */ lateBills: number;
  undeliveredDiff: RateDiff | null;
  /** 빌 수가 같은 고객끼리 비교 (빌이 많을수록 분할도 미인도도 늘 수 있어서) */
  byBillCount: { bucket: '1' | '2-3' | '4+'; onePack: GroupStat; split: GroupStat; undeliveredDiff: RateDiff | null }[];
  /** 두 집단 모두 minSample 이상인가. false면 화면은 차이를 결론처럼 말하지 않는다 */
  enough: boolean;
  /** 'split-worse' | 'no-difference' | 'onepack-worse' | 'insufficient' — 구간이 0을 포함하면 no-difference */
  verdict: 'split-worse' | 'no-difference' | 'onepack-worse' | 'insufficient';
}
export function compareSplit(infos: SplitInfo[], minSample: number): SplitCompare;
```

- 비율 차의 95% 구간: `d ± 1.96 × sqrt(p1(1−p1)/n1 + p2(1−p2)/n2)`.
- 빌 1건 고객은 분할될 수 없으므로 `byBillCount`의 '1' 칸은 split.customers가 0이다. **전체 비교(`undeliveredDiff`, `verdict`)는 빌 2건 이상 고객만으로 계산한다** — 1건 고객을 원패킹 쪽에 넣으면 비교가 한쪽으로 기운다. `onePack`/`split`/`splitRate`도 2건 이상 기준이고, 이 사실을 타입 주석에 적는다.

손계산 예제 (테스트):
1. 원패킹 200명 중 미인도 10명(5%), 분할 100명 중 미인도 12명(12%) → value 0.07, 표준오차 sqrt(0.05×0.95/200 + 0.12×0.88/100) = 0.03597, 구간 [−0.0005, 0.1405] → 0을 포함하므로 verdict 'no-difference'.
2. 원패킹 400명 중 20명, 분할 200명 중 24명 → value 0.07, 표준오차 0.02543, 구간 [0.0202, 0.1198] → 'split-worse'.
3. 분할 12명, minSample 30 → enough false, verdict 'insufficient'.
4. 중앙값: handoverMin [10, 20, 90] → 20, 짝수 개 [10, 20, 30, 90] → 25.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/onepack/compare.test.ts
npm run typecheck
npm test
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 표본이 모자란데 verdict를 'split-worse'로 내지 마라. 이유: 추정값을 실제처럼 보이게 하지 않는다.
- "분할 때문에 미인도가 늘었다" 같은 인과 문장을 코드 · 주석 · 타입 설명에 쓰지 마라. 이 비교는 상관관계다. 이유: 빌 수 · 판매 시점 같은 다른 원인이 섞여 있다.
- 기존 테스트를 깨뜨리지 마라.
