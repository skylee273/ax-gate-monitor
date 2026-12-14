# Step 7: snapshot-integration

**예측을 스냅샷과 API에 연결**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/engine.ts`
- `/apps/server/src/aggregate.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/gateway.ts`
- `/apps/server/src/forecast/arrival.ts`
- `/apps/server/src/forecast/pickup.ts`
- `/apps/server/src/forecast/queue.ts`
- `/apps/server/src/forecast/nextday.ts`
- `/packages/shared/src/types.ts`
- `/apps/web/src/dev/fixture.ts`
- `/apps/server/src/server.test.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

앞 step에서 만든 예측 함수들을 묶어 `Snapshot.forecast`로 내보낸다.

1. `packages/shared/src/types.ts`에 타입 추가, `Snapshot`에 `forecast: Forecast | null` 추가:

```ts
export interface ForecastBucket {
  /** 구간 시작 (ISO, KST) */
  start: string;
  arrivals: number;      // 물건 도착 예상
  pickups: number;       // 고객 수령 수요 예상
  backlog: number;       // 구간 끝 대기 건수
  waitMin: number;
  requiredCounters: number;
  /** waitMin ≤ 목표: ok · ≤ 목표×2: warn · 그 이상: jam */
  level: Level;
}
export interface GateForecast {
  gate: GateCode;
  clusterId: ClusterId;
  counters: number;
  perCounterPerHour: number;
  /** 지금 기다리는 건수 (추정) */
  backlogNow: number;
  today: ForecastBucket[];                  // 30분 × 6
  /** today 중 waitMin이 가장 큰 구간. 전부 ok면 null */
  peak: { start: string; waitMin: number; requiredCounters: number; level: Level } | null;
  drivers: { flightNo: string; depTime: string; delayed: boolean; count: number }[];
  tomorrow: { hour: number; pickups: number; requiredCounters: number; waitMin: number }[];
}
export interface Forecast {
  generatedAt: string;
  bucketMin: number;      // 30
  horizonMin: number;     // 180
  targetWaitMin: number;
  /** 선행시간 분포 출처 */
  leadSource: 'history' | 'default';
  /** 다음 날 날짜 YYYYMMDD와 확정 물량 비율 */
  tomorrow: { date: string; knownShare: number } | null;
  /** 운항 정보를 받지 못해 헤더의 출국 시각만 썼으면 true */
  flightsMissing: boolean;
  gates: GateForecast[];
}
```

2. `apps/server/src/forecast/index.ts`: 위 함수들을 호출해 `Forecast`를 만드는 순수 함수 `buildForecast(input)`를 둔다. 입력은 스토어 · 평시 스토어 · 당일/다음 날 운항편 · 설정 · 현재 시각.

3. `apps/server/src/engine.ts`:
   - 운항 정보는 당일분을 5분마다, 다음 날분을 30분마다 받는다 (수집 주기마다 받지 않는다). 실패하면 직전 값을 쓰고, 한 번도 못 받았으면 `flightsMissing: true`로 계산한다.
   - 평시 모델(`RemainingModel`, `LeadModel`, `FlightLoadModel`)은 평시 기준선을 받았을 때 한 번 만들고 재사용한다. 평시 기준선이 없으면 모델을 현재 스토어에서 만들되 `leadSource`는 `'default'`.
   - `rebuild()`에서 `buildForecast` 결과를 스냅샷에 넣는다. 설정이 바뀌면(`onSettingsChanged`) 다시 계산한다.
   - 예측 계산에서 예외가 나도 스냅샷 전체가 실패하면 안 된다. 그때는 `forecast: null`로 내보내고 경고 로그를 남긴다.

4. `apps/server/src/main.ts`: `GET /api/forecast` (현재 예측만 반환, 없으면 503).

5. `apps/web/src/dev/fixture.ts`: 타입이 맞도록 데모 예측 데이터를 넣는다 (T1E에 주의 · 정체 구간이 하나씩 있는 그럴듯한 값).

6. 테스트: `apps/server/src/server.test.ts` 또는 `apps/server/src/forecast/index.test.ts`에서, 시뮬레이터 하루치를 스토어에 넣고 15:20 시점에 `buildForecast`를 불러 인도장 4곳 · 구간 6개가 나오고 값이 음수 · NaN이 아닌지, 창구 수 설정을 늘리면 `waitMin` 합이 줄어드는지 확인한다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src
npm run build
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

- 웹 화면 컴포넌트를 만들지 마라. 이유: 화면은 `1-forecast-ui` phase에서 만든다. 이 step에서 웹은 타입을 맞추는 수정만 한다
- 예측 계산을 `aggregate.ts` 안에 섞어 넣지 마라. 이유: 현재 집계와 예측은 입력과 갱신 주기가 다르다. `forecast/index.ts`에 둔다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
