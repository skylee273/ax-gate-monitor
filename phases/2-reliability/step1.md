# Step 1: forecast-accuracy

**예측 정확도 기록**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/history.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/forecast/index.ts`
- `/apps/server/src/store.ts`
- `/packages/shared/src/types.ts`
- `/scripts/backtest.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

예측을 저장해 두었다가 시간이 지나면 실제와 비교한다. `apps/server/src/forecast/accuracy.ts`, 테스트, `engine.ts` 연결, 타입 추가.

1. 기록 규칙 (`engine.ts`):
   - 매 30분 경계(시뮬레이터/Gateway 시각)에 그때의 예측을 인도장 · 구간별로 `forecast` 기록으로 남긴다. **60분 뒤에 시작하는 구간**과 **120분 뒤에 시작하는 구간** 두 개만 남긴다 (1시간 전 예측, 2시간 전 예측).
   - 구간이 끝나면 그 구간의 실제 값을 `actual` 기록으로 남긴다: 물건 도착 건수(P13 진입), 인도 건수(P14 진입), 인도된 빌의 P13→P14 평균 시간(물건이 먼저 와 있던 빌만. 없으면 null).

2. `apps/server/src/forecast/accuracy.ts` (순수 함수):

```ts
export interface AccuracySummary {
  /** 비교한 구간 수 */
  n: number;
  /** 1시간 전 · 2시간 전 예측의 도착 건수 WAPE (0~1). 표본 없으면 null */
  arrivalsWape: { h1: number | null; h2: number | null };
  /** 정체(level jam) 예고의 적중: 예고한 구간 중 실제 평균 대기가 목표를 넘은 비율 */
  jamPrecision: number | null;
  /** 실제로 목표를 넘은 구간 중 미리 예고했던 비율 */
  jamRecall: number | null;
  from: string; to: string; // ISO
}
export function summarizeAccuracy(records: HistoryRecord[], targetWaitMin: number, from: number, to: number): AccuracySummary;
```

3. `Forecast`에 `accuracy: AccuracySummary | null` 추가. 최근 24시간 기준으로 10분마다 다시 계산한다. 비교한 구간이 6개 미만이면 `null`.

4. 인도장 예측 화면 ⑤ 안내 영역에 한 줄 추가 (`apps/web/src/views/GateForecastView.tsx`): "최근 24시간 1시간 전 예측 오차 12% · 정체 예고 7건 중 6건 적중". `null`이면 "정확도 집계 중".

테스트 (`apps/server/src/forecast/accuracy.test.ts`): 손으로 만든 기록으로 WAPE(예: 예측 [10, 20] · 실제 [12, 16] → 6/28), 적중률 · 재현율, 표본 없음.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/forecast/accuracy.test.ts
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
3. 결과에 따라 `phases/2-reliability/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 수령 수요의 실제 값을 지어내지 마라. 이유: 실운영에서는 고객이 온 시각을 관측할 수 없다 (인도 시각만 안다). 그래서 정확도는 도착 건수와 대기시간 초과 여부로만 잰다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
