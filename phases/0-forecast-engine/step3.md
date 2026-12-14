# Step 3: arrival-forecast

**물건 도착 예측**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/packages/shared/src/process.ts`
- `/packages/shared/src/clusters.ts`
- `/apps/server/src/store.ts`
- `/apps/server/src/profile.ts`
- `/apps/server/src/signals.ts`
- `/docs/domain-rules.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

진행 중인 빌이 언제 인도장에 도착(P13)할지 추정해 인도장별 · 시간 구간별 건수로 묶는다. `apps/server/src/forecast/arrival.ts`와 테스트만 만든다. I/O 없는 순수 함수여야 한다.

```ts
import type { GateCode, SaleType } from '@ax/shared';
import type { BillStore } from '../store.js';

/** 처리상태별 평시 처리시간 */
export interface RemainingModel {
  /** 그 처리상태에 머무는 시간의 중앙값(분). 표본이 5건 미만이면 null */
  medianMin(stateId: string, saleType: SaleType | null): number | null;
}
export function buildRemainingModel(baseline: BillStore, from: number, to: number): RemainingModel;

export interface ArrivalForecast {
  /** buckets[gate][i] = i번째 구간에 도착할 것으로 보는 빌 수 */
  buckets: Record<GateCode, number[]>;
  /** 인도장을 몰라 제외한 빌 수 */
  unknownGate: number;
  /** 평시 처리시간이 없어 기본값을 쓴 빌 수 */
  fallbackUsed: number;
}
export function forecastArrivals(
  store: BillStore, model: RemainingModel, now: number,
  opts: { horizonMin: number; bucketMin: number },
): ArrivalForecast;
/** 빌 하나의 예상 도착 시각(epoch ms). 이미 도착했거나 종료된 빌은 null */
export function expectedArrival(bill: BillState, model: RemainingModel, now: number): number | null;
```

규칙:
- 대상은 **아직 P13에 이르지 않았고 종료되지 않은** 빌. 인도장(`gate`)을 모르는 빌은 `unknownGate`로 세고 제외한다.
- 예상 도착 = `now + max(0, 현재 상태 중앙값 − 현재 상태에서 이미 지난 시간) + Σ(남은 상태들의 중앙값)`.
- 남은 상태의 순서는 `packages/shared/src/process.ts`의 `STANDARD_PATHS`(판매형태 · 경로별 표준 경로)에서 구한다. 경로를 정할 수 없으면 그 빌이 지금까지 지나온 상태와 가장 잘 맞는 경로를 고른다.
- 판매형태별 중앙값이 없으면 전체 판매형태 중앙값, 그것도 없으면 그 구간(cluster)의 SLA 기본값(`CLUSTER_BY_ID[...].defaultSla`)을 쓰고 `fallbackUsed`를 올린다.
- 예상 도착이 `now + horizonMin`을 넘으면 버린다. 현재 상태에서 중앙값을 이미 넘긴 빌은 "곧 도착"으로 보고 첫 구간에 넣는다.

테스트 (`apps/server/src/forecast/arrival.test.ts`): `BillStore`에 손으로 만든 이력을 넣어
- 중앙값 계산이 손계산과 같은지 (예: 10 · 20 · 30분 → 20분)
- 상태 2개가 남은 빌의 예상 도착이 손계산과 같은지
- 인도장 미상 빌이 `unknownGate`로 세어지는지
- 이미 도착한 빌은 대상에서 빠지는지

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/arrival.test.ts
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/0-forecast-engine/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `Date.now()`를 부르지 마라. 이유: 시뮬레이터 시각으로 재현해야 한다. 현재 시각은 `now` 인자로만 받는다
- `engine.ts` · `aggregate.ts`에 연결하지 마라. 이유: 연결은 snapshot-integration step에서 한 번에 한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
