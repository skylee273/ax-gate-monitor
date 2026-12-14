# Step 4: nextday-view

**다음 날 계획 화면**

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
- `/apps/web/src/views/NextDayView.tsx`
- `/apps/web/src/views/forecastText.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

전날에 다음 날 근무를 짜는 데 쓰는 화면이다. `apps/web/src/views/NextDayView.tsx`와 스타일만 수정한다.

- 제목: "다음 날 계획 · 2026-12-15 (화)" 형식. 옆에 "확정 물량 62%"(`forecast.tomorrow.knownShare`)와 "추정" 표시.
- **표 하나**: 행 = 시간대(물량이 있는 시간만, 보통 05~23시), 열 = 인도장 4곳. 칸마다 `수령 예상 건수`와 `권고 창구 수`. 권고 창구 수가 현재 설정 창구 수보다 크면 주의색 바탕.
- 표 아래 인도장별 요약 줄: 하루 합계 건수, 가장 바쁜 시간대, 그때의 권고 창구 수.
- **인쇄**: "인쇄" 버튼(`window.print()`). `@media print`에서 헤더 탭 · 버튼 · 배경색을 빼고 A4 가로 한 장에 들어가게 한다 (글자 10px, 칸 여백 축소).
- `forecast` 또는 `forecast.tomorrow`가 없으면 "다음 날 운항 정보를 받지 못했습니다" 안내.
- 표시용 가공은 `forecastText.ts`의 순수 함수로:

```ts
export function nextDayRows(gates: GateForecast[]): { hour: number; cells: Record<GateCode, { pickups: number; required: number; over: boolean }> }[];
export function nextDaySummary(g: GateForecast): { total: number; peakHour: number | null; peakRequired: number };
```

테스트: 물량이 0인 시간대가 빠지는지, 요약의 합계 · 가장 바쁜 시간이 맞는지.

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

- PDF 생성 라이브러리를 추가하지 마라. 이유: 브라우저 인쇄로 충분하다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
