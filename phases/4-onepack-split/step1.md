# Step 1: split-metrics

**고객 묶음 · 회차 · 분할 지표 계산 (순수 함수)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/process.ts`
- `/packages/shared/src/time.ts`
- `/apps/server/src/store.ts`
- `/apps/server/src/aggregate.ts`
- `/apps/mock-gateway/src/sim.ts`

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

`apps/server/src/onepack/split.ts`와 `apps/server/src/onepack/split.test.ts`를 새로 만든다. I/O 없는 순수 함수, 시각은 인자로 받는다.

```ts
export interface CustomerBill { billNo: string; /** 인도장접수(P13) 시각(ms) */ receivedAt: number | null; /** 고객인도(P14) 시각 */ deliveredAt: number | null; /** 미인도(P15) 여부 */ undelivered: boolean }
export interface CustomerGroup { key: string; gate: GateCode; custNo: string; depAt: number | null; bills: CustomerBill[] }
export interface SplitInfo {
  key: string; gate: GateCode; billCount: number; receivedCount: number;
  /** 서로 다른 접수일시(분)의 수. 접수된 빌이 없으면 0 */ batches: number; /** batches ≥ 2 */ split: boolean;
  firstAt: number | null; lastAt: number | null; /** 첫 접수 ~ 마지막 접수(분) */ spreadMin: number;
  /** 가장 이른 접수일시가 아닌 빌 수 — 인도장이 다시 합쳐야 하는 대상 */ lateBills: number;
  /** 모든 빌이 접수됐는가 */ complete: boolean;
  /** 한 건이라도 미인도면 true */ undelivered: boolean; /** 모든 빌이 인도됐으면 마지막 인도 시각 */ deliveredAt: number | null;
  /** 마지막 접수 → 인도(분). 인도 전이면 null. 고객이 기다린 시간이 아니라 물건이 다 모인 뒤 나갈 때까지의 시간 */
  handoverMin: number | null;
}
/** 접수 시각(ms) 목록을 접수일시(분)별로 묶는다. 시간순 */
export function batchesOf(times: number[]): number[][];
export function splitInfo(g: CustomerGroup): SplitInfo;
/** 스토어의 빌 이력 + 헤더에서 고객 묶음을 만든다. 고객번호가 없는 빌은 묶지 않고 noKey로 센다 */
export function groupCustomers(bills: Iterable<...스토어의 빌 형태>, headers: ...): { groups: CustomerGroup[]; noKey: number };
```

- 묶음 키: `${DLV_GATE_CD}|${출국일 YYYYMMDD}|${DLV_CUST_NO}`. 출국일은 `DPTR_DTTM`에서, 시각 변환 · 분 단위 자르기는 `packages/shared/src/time.ts`만 쓴다 (KST 기준 분).
- `groupCustomers`의 입력 형태는 `apps/server/src/store.ts`가 실제로 들고 있는 빌 이력 구조에 맞춘다 (시그니처의 `...`은 그 타입으로 채운다). 접수 · 인도 · 미인도 판별은 `packages/shared/src/process.ts`의 처리상태 판별 결과(P13 · P14 · P15)를 쓴다.
- 같은 빌이 P13을 두 번 거치면 첫 시각을 쓴다.

손계산 예제 (테스트에 그대로 넣는다):
1. 접수가 12-14 20:54인 빌 7건(초는 제각각: 20:54:03 ~ 20:54:51) + 12-15 00:23인 빌 6건 → batches 2, split true, lateBills 6, spreadMin 209.
2. 접수 10:00:10, 10:00:55 → batches 1 (같은 분), split false, lateBills 0.
3. 접수 10:00:55, 10:01:05 → batches 2 (10초 차이지만 접수일시가 다르다 — 사용자 결정 그대로), lateBills 1.
4. 빌 3건 중 2건만 접수 → complete false, receivedCount 2, handoverMin null.
5. 전부 접수(마지막 11:00), 전부 인도(마지막 11:40) → handoverMin 40.
6. 고객번호가 null인 빌 2건 → groups에 없고 noKey 2.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/onepack/split.test.ts
npm run typecheck
npm test
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- `Date.now()`를 부르지 마라. 이유: 시뮬레이터 시각으로 재현 · 검증해야 한다.
- 분할 판정에 간격 기준값(몇 분 이내는 같은 회차)을 넣지 마라. 이유: 사용자가 "접수일시가 다르면 분할"로 정했다. 바꾸려면 사용자에게 묻는다.
- `handoverMin`을 "대기시간"이라고 부르지 마라. 이유: 고객이 온 시각을 모르므로 대기시간이 아니다.
- 기존 테스트를 깨뜨리지 마라.
