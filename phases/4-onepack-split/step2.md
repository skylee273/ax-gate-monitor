# Step 2: split-analysis

**원패킹 vs 분할 비교 · 발생 현황 · 합치기 작업량 추정 (순수 함수)**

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
확인하려는 가설: **한 번에 도착한 고객(원패킹)은 나뉘어 도착한 고객(분할)보다 미인도 비율이 낮고 인도까지 걸리는 시간이 짧다.**

용어 (사용자 결정 2026-12-15):
- 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(`DLV_CUST_NO`)의 빌들.
- 접수일시: 빌이 인도장접수(처리상태 P13, 빌상태/위치 `02/31`)가 된 `CHG_HIST_TM`을 **분 단위로 자른 값** (현장 화면 One Pack분류의 '접수일시'와 같은 단위).
- 회차: 한 고객 묶음에서 서로 다른 접수일시의 개수. **접수일시가 두 가지 이상이면 "분할"**, 하나면 "원패킹". 간격 기준값은 두지 않는다.
- 늦은 빌: 가장 이른 접수일시가 아닌 빌 (인도장이 다시 합쳐야 하는 대상).
- 이번 범위: 계산과 분석 화면(장표)까지. 인도장 화면 패널, 일일 요약 연결, 시뮬레이터의 합치기 작업 모델과 검증 스크립트는 하지 않는다.

## 작업

`apps/server/src/onepack/analysis.ts`와 테스트. 화면이 쓰는 결과 타입은 `packages/shared/src/types.ts`에 두고 서버는 거기서 import한다.

```ts
export interface GroupStat {
  customers: number; bills: number;
  /** 미인도 고객 비율 (0~1). customers가 0이면 null */ undeliveredRate: number | null;
  /** 물건이 다 모인 뒤 인도까지(분) 중앙값 · 90번째 백분위. 인도된 고객이 없으면 null */ handoverMedianMin: number | null; handoverP90Min: number | null;
}
export interface RateDiff { /** 분할 − 원패킹 (비율 차) */ value: number; /** 95% 구간 (정규 근사) */ low: number; high: number }
export type SplitVerdict = 'split-worse' | 'no-difference' | 'onepack-worse' | 'insufficient';
export interface OnePackAnalysis {
  /** YYYYMMDD — 출국일 기준 */ date: string;
  /** 고객번호가 없어 뺀 빌 수 */ noKey: number;
  /** 비교는 빌 2건 이상이고 출국이 지난 고객만 (1건 고객은 분할될 수 없다) */
  onePack: GroupStat; split: GroupStat;
  undeliveredDiff: RateDiff | null; verdict: SplitVerdict;
  /** 빌 수가 같은 고객끼리 비교 */
  byBillCount: { bucket: '2-3' | '4-8' | '9+'; onePack: GroupStat; split: GroupStat; undeliveredDiff: RateDiff | null }[];
  /** 발생 현황 — 물건이 하나라도 접수된 빌 2건 이상 고객 전체 (출국 전 포함) */
  occurrence: {
    customers: number; splitCustomers: number; splitRate: number | null; lateBills: number;
    byGate: { gate: GateCode; customers: number; splitCustomers: number; lateBills: number }[];
    /** 늦은 빌이 접수된 시각 기준, KST 시(0~23)별 늦은 빌 수 */ byHour: { hour: number; lateBills: number }[];
    /** 회차 수 분포 */ byBatches: { batches: '1' | '2' | '3+'; customers: number }[];
  };
  /** 합치기 작업량 추정 = 늦은 빌 수 × 건당 작업시간. 추정값이다 */
  workload: { lateBills: number; minPerBill: number; totalMin: number; /** totalMin ÷ 60 */ personHours: number; byGate: { gate: GateCode; totalMin: number }[] };
}
export function analyzeOnePack(date: string, infos: SplitInfo[], now: number, opts: { minSample: number; mergeMinPerBill: number }, depAtOf: (key: string) => number | null): OnePackAnalysis;
```

- 비율 차의 95% 구간: `d ± 1.96 × sqrt(p1(1−p1)/n1 + p2(1−p2)/n2)`. 구간이 0을 포함하면 'no-difference'. 두 집단 중 하나라도 `minSample` 미만이면 'insufficient'.
- `depAtOf`가 필요 없도록 `SplitInfo`에 출국 시각을 더하는 편이 단순하면 그렇게 하고 앞 step 파일을 고친다 (summary에 적는다).

손계산 예제 (테스트):
1. 원패킹 200명 중 미인도 10명(5%), 분할 100명 중 12명(12%) → value 0.07, 표준오차 sqrt(0.05×0.95/200 + 0.12×0.88/100) = 0.03597, 구간 [−0.0005, 0.1405] → 'no-difference'.
2. 원패킹 400명 중 20명, 분할 200명 중 24명 → value 0.07, 표준오차 0.02543, 구간 [0.0202, 0.1198] → 'split-worse'.
3. 분할 12명, minSample 30 → 'insufficient', undeliveredDiff는 그대로 계산해 준다.
4. 중앙값: [10, 20, 90] → 20, [10, 20, 30, 90] → 25. P90은 정렬 후 `ceil(0.9 × n)`번째 값: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] → 90.
5. 작업량: 늦은 빌 45건, 건당 4분 → totalMin 180, personHours 3.
6. 빌 1건 고객 50명은 onePack · split · occurrence 어디에도 세지 않는다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/onepack/analysis.test.ts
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
- 건당 작업시간을 코드에 숫자로 박지 마라. 이유: 운영 기준값은 Settings에 둔다 (인자로 받는다).
- 기존 테스트를 깨뜨리지 마라.
