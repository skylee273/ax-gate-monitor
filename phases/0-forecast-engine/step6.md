# Step 6: nextday-forecast

**다음 날 예측**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/forecast/pickup.ts`
- `/apps/server/src/forecast/queue.ts`
- `/apps/server/src/store.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

다음 날 인도장별 · 시간대별 수령 물량과 권고 창구 수를 계산한다. `apps/server/src/forecast/nextday.ts`와 테스트만 만든다. 순수 함수.

```ts
/** 편 하나가 인도장에 가져오는 평시 물량 */
export interface FlightLoadModel {
  /** 터미널별 편당 평균 빌 수 */
  billsPerFlight: Record<'T1' | 'CON' | 'T2', number>;
  /** 터미널의 빌이 어느 인도장으로 가는지 비율 (합 1) */
  gateShare: Record<'T1' | 'CON' | 'T2', Partial<Record<GateCode, number>>>;
  flightsSampled: number;
}
export function buildFlightLoadModel(baseline: BillStore, baselineFlights: FlightRow[]): FlightLoadModel;

export interface NextDayHour { hour: number; pickups: number; requiredCounters: number; waitMin: number }
export interface NextDayForecast {
  /** YYYYMMDD */
  date: string;
  gates: Record<GateCode, NextDayHour[]>; // 0~23시
  /** 이미 팔려 있어 확정된 물량의 비율 (0~1) */
  knownShare: number;
}
export function forecastNextDay(input: {
  date: string;
  flights: FlightRow[];          // 다음 날 운항편
  load: FlightLoadModel;
  lead: LeadModel;
  store: BillStore;              // 이미 팔린 빌 중 출국일이 다음 날인 것을 찾는다
  settings: Pick<Settings, 'gates' | 'targetWaitMin'>;
}): NextDayForecast;
```

규칙:
- 편별 예상 물량 = `max(이미 팔린 그 편의 빌 수, billsPerFlight[터미널])`. 이미 팔린 빌이 평시 평균보다 많으면 그 수를 쓴다.
- 편별 물량을 `gateShare`로 인도장에 나누고, 선행시간 분포로 시각에 펼쳐 1시간 단위로 합한다.
- 시간대별 `requiredCounters` · `waitMin`은 `simulateQueue`(구간 60분, 설정의 창구 수 · 처리량 · 목표 대기시간)로 계산한다. 하루의 시작 잔량은 0.
- 결항 편은 제외한다. `baselineFlights`가 비어 있으면 `billsPerFlight`는 0이고 이미 팔린 빌만으로 계산한다.

테스트 (`apps/server/src/forecast/nextday.test.ts`):
- 평시 편 4개 · 빌 80건 → `billsPerFlight` 20
- 다음 날 편 1개(10:00 출발), 선행시간 전부 60분 → 9시대에 20건
- 이미 팔린 빌이 30건이면 30건으로 계산되고 `knownShare`가 1
- 결항 편 제외

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/nextday.test.ts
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

- 요일 · 계절 보정을 넣지 마라. 이유: 시뮬레이터에는 하루치 평시 기준만 있다. 과거 수주 이력을 받은 뒤 실데이터 전환 phase에서 넣는다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
