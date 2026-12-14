# Step 2: gate-forecast-view

**인도장 예측 화면**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/UI_GUIDE.md`
- `/docs/PRD.md`
- `/packages/shared/src/types.ts`
- `/apps/web/src/App.tsx`
- `/apps/web/src/styles.css`
- `/apps/web/src/theme.ts`
- `/apps/web/src/dev/fixture.ts`
- `/apps/web/src/views/route.ts`
- `/apps/web/src/views/GateForecastView.tsx`
- `/apps/web/src/format.ts`
- `/packages/shared/src/clusters.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

인도장 관리자가 가장 자주 볼 화면이다. `apps/web/src/views/GateForecastView.tsx`와 표시용 순수 함수, 스타일만 수정한다. 입력은 `Snapshot`(그 안의 `forecast`)뿐이며 화면에서 예측을 다시 계산하지 않는다.

배치 (1920×1080, 1366×768에서 스크롤 없이 ①②가 보여야 한다):

① **인도장 선택 줄**: 인도장 4곳을 가로로 나열한 카드. 카드마다 이름, 지금 기다리는 건수(추정), 앞으로 3시간 중 가장 긴 예상 대기(분)와 그 시각, 상태색. 누르면 선택되고 해시 `#/gate?g=T1E`가 바뀐다. 해시가 없으면 `peak.waitMin`이 가장 큰 인도장을 고른다.

② **권고 한 줄** (선택한 인도장): 큰 글씨로 한 문장.
   - 정체 예상: "15:30부터 대기 24분 예상 · 창구 **6개** 필요 (현재 4개, 2개 부족)"
   - 문제 없음: "앞으로 3시간 대기 10분 이내 예상 · 현재 창구 4개로 충분"
   문장은 `apps/web/src/views/forecastText.ts`의 순수 함수로 만든다.

```ts
export function recommendation(g: GateForecast, targetWaitMin: number): { tone: Level; text: string; shortBy: number };
```

③ **30분 단위 타임라인 표**: 열 = 6개 구간(시작 시각), 행 = 물건 도착 · 고객 수령 · 대기 건수 · 예상 대기(분) · 필요 창구 수. 예상 대기 칸은 상태색 바탕. 필요 창구 수가 현재 창구 수보다 크면 굵게 + "+2" 식으로 차이를 붙인다.

④ **막대 그림**: 구간별 고객 수령(막대)과 처리 가능량(가로 점선 = 창구 수 × 처리량 × 0.5시간)을 SVG로 그린다. 예측이므로 막대는 옅은 채움 + 점선 테두리.

⑤ **안내 문구**: `forecast.leadSource === 'default'`면 "선행시간은 기본값 기준(추정)", `flightsMissing`이면 "운항 변경 정보 없음 — 판매 시 출국 시각 기준". `forecast`가 `null`이면 화면 전체에 "예측을 계산하지 못했습니다" 안내.

테스트 (`apps/web/src/views/forecastText.test.ts`): 부족 · 충분 · 전부 ok · `peak` 없음 경우의 문장과 `shortBy`.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/forecastText.test.ts
npm run build       # 웹 빌드 통과
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/1-forecast-ui/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 화면에서 대기시간이나 필요 창구 수를 다시 계산하지 마라. 이유: 서버와 화면의 수치가 어긋난다 (ADR-003). 스냅샷 값을 그대로 표시한다
- 차트 라이브러리를 추가하지 마라. 이유: 막대 6개는 SVG로 충분하다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
