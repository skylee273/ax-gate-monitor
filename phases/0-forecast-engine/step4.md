# Step 4: pickup-forecast

**고객 수령 예측**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/forecast/arrival.ts`
- `/apps/server/src/store.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/time.ts`
- `/apps/mock-gateway/src/sim.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

고객이 언제 인도장에 찾으러 올지 추정한다. `apps/server/src/forecast/pickup.ts`와 테스트만 만든다. 순수 함수.

```ts
import type { FlightRow, GateCode, Settings } from '@ax/shared';

/** 선행시간(출국 몇 분 전에 찾으러 오는가) 분포 */
export interface LeadModel {
  /** 10분 간격 구간의 비율. 합 = 1. bins[i] = 선행시간이 [i*10, (i+1)*10)분인 비율 */
  bins: number[];
  medianMin: number;
  /** 'history' 평시 이력에서 계산 · 'default' 설정 기본값 사용 */
  source: 'history' | 'default';
}
export function buildLeadModel(baseline: BillStore | null, fallback: Settings['pickupLead']): LeadModel;

export interface PickupDriver { flightNo: string; depTime: number; delayed: boolean; count: number }
export interface PickupForecast {
  buckets: Record<GateCode, number[]>;
  /** 이미 올 시각이 지났는데 아직 인도되지 않은 건수 (지금 줄에 있거나 물건을 기다리는 고객) */
  backlog: Record<GateCode, number>;
  /** 인도장별로 수요가 큰 편 상위 5개 */
  drivers: Record<GateCode, PickupDriver[]>;
}
export function forecastPickups(
  store: BillStore, flights: FlightRow[], lead: LeadModel, now: number,
  opts: { horizonMin: number; bucketMin: number },
): PickupForecast;
```

규칙:
- 대상은 인도(P14) · 미인도 · 취소로 끝나지 않은 빌 중 인도장과 출국 시각을 아는 빌.
- 빌의 출국 시각: 그 편의 `ESTM_DPTR_DTTM` → `SCHD_DPTR_DTTM` → 헤더 `DPTR_DTTM` 순으로 쓴다. `CNL`(결항) 편의 빌은 제외한다.
- 빌 하나를 한 구간에 통째로 넣지 않고, 선행시간 분포대로 **나누어** 넣는다 (기댓값). 구간 값은 소수가 되어도 된다. 반환 직전에 소수 첫째 자리로 반올림한다.
- 분포상 이미 지난 시각에 해당하는 몫은 `backlog`에 더한다. `now + horizonMin` 이후 몫은 버린다.
- `buildLeadModel`: 평시 이력에서 인도된 빌의 `출국 시각 − 인도 시각`을 모아 10분 간격 분포를 만든다. 인도 시각에는 줄 선 시간이 섞여 있으므로 **평시(정체 없는 날) 이력만** 쓴다는 전제를 주석에 적는다. 표본이 30건 미만이면 `fallback`의 중앙값 · 퍼짐으로 삼각 분포를 만들고 `source: 'default'`.

테스트 (`apps/server/src/forecast/pickup.test.ts`):
- 선행시간이 전부 60분인 분포에서, 지금부터 90분 뒤 출발하는 편의 빌 10건 → 30분 뒤 구간에 10
- 지연 편(`ESTM`이 30분 뒤로 밀림)은 수요도 30분 밀리는지
- 결항 편 빌 제외, 이미 인도된 빌 제외
- 올 시각이 지난 미인도 빌이 `backlog`에 들어가는지
- 표본이 부족하면 `source`가 `'default'`인지

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/pickup.test.ts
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

- `Date.now()`를 부르지 마라. 이유: 시뮬레이터 시각으로 재현해야 한다
- 고객 개인을 식별하는 값을 결과에 넣지 마라. 이유: 예측 결과는 화면과 이력 파일로 나간다. 편명과 건수만 쓴다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
