# Step 8: backtest

**예측 정확도 검증 스크립트**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/server/src/forecast/index.ts`
- `/apps/server/src/store.ts`
- `/apps/server/src/engine.ts`
- `/package.json`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

시뮬레이터의 정답(`SimResult.truth`)과 예측을 비교해 오차를 보고하는 스크립트를 만든다.

1. `scripts/backtest.ts` (tsx로 실행). 루트 `package.json`에 `"backtest": "tsx scripts/backtest.ts"` 추가.
   - 시뮬레이터로 정체 시나리오가 있는 하루와 평시 하루를 만든다 (서버 · HTTP 없이 함수를 직접 부른다).
   - 기준 시각 11:00, 13:00, 15:20, 17:00 각각에 대해: 그 시각까지의 이벤트만 `BillStore`에 넣고 `buildForecast`를 실행한다 (헤더는 그 시각까지 등장한 빌 것만).
   - 이후 3시간의 30분 구간별로 예측과 실제를 비교한다. 실제 값은 `truth.goodsArrivals`(도착), `truth.customerArrivals`(수령 수요).
   - 오차 지표는 인도장 4곳 · 구간 6개를 합친 **WAPE = Σ|예측 − 실제| ÷ Σ실제**. 도착과 수령을 따로 낸다.
   - 표로 출력한다 (기준 시각 × 도착 WAPE · 수령 WAPE · 실제 합 · 예측 합). 마지막 줄에 전체 WAPE.
   - 전체 WAPE가 도착 20% 또는 수령 20%를 넘으면 종료 코드 1.
   - `--json` 옵션이면 같은 내용을 JSON으로 출력한다.

2. 기준을 넘으면 예측 쪽의 **모델 결함**을 고친다 (예: 경로 선택 오류, 구간 경계 처리, 지연 편 반영 누락). 고친 내용은 step summary에 적는다.

3. `docs/plan.md`의 "예측 방식" 아래에 측정 결과 표(기준 시각별 WAPE)를 붙인다.

## Acceptance Criteria

```bash
npm run backtest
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

- 기준을 맞추려고 `truth` 값을 예측 입력으로 쓰지 마라. 이유: 정답을 보고 푸는 것이 되어 검증의 의미가 없다. 예측 함수는 그 시각까지 Gateway로 받을 수 있는 정보만 써야 한다
- 20% 기준이나 비교 구간을 느슨하게 바꾸지 마라. 이유: 인터뷰에서 정한 완료 기준이다. 3회 시도 후에도 못 맞추면 측정값과 원인 분석을 `error_message`에 적고 `error`로 끝내라
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
