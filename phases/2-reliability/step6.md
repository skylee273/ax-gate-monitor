# Step 6: daily-summary-view

**일일 요약 화면**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/UI_GUIDE.md`
- `/apps/web/src/views/SummaryView.tsx`
- `/apps/web/src/views/route.ts`
- `/apps/web/src/api.ts`
- `/apps/web/src/styles.css`
- `/apps/web/src/theme.ts`
- `/apps/server/src/summary.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

`apps/web/src/views/SummaryView.tsx`를 실제 화면으로 만든다. 데이터는 `GET /api/summary`에서 받는다 (`apps/web/src/api.ts`에 `summary(date?)`, `summaryDays()` 추가). `DailySummary` 타입은 서버와 함께 쓰도록 `packages/shared/src/types.ts`로 옮기고 서버가 그것을 import하게 한다.

배치:
- **날짜 선택**: `summaryDays()`의 날짜를 고르는 선택 상자. 기본은 가장 최근 날짜. 해시 `#/summary?d=YYYYMMDD`.
- **요약 줄**: 정체가 있었던 구간 수, 총 정체 시간, VOC 합계, 예측 적중 한 줄.
- **구간 표**: 구간 · 주의 시간 · 정체 시간 · 가장 나빴던 시각(체류/SLA) · VOC. 정체 시간이 긴 순.
- **시간 띠**: 구간마다 06~24시 가로 띠에 정체 구간(`jamSpans`)을 정체색으로 칠한 SVG.
- **그날의 헤드라인**: 시각 + 문장 목록.
- `gapMin`이 있으면 "이 날은 기록이 42분 비어 있습니다" 안내.
- **인쇄** 버튼과 `@media print` 스타일 (A4 세로 한 장).
- 데모 모드(`isFixture()`)에서는 `apps/web/src/dev/fixture.ts`에 넣은 표본 요약을 보여 준다.

## Acceptance Criteria

```bash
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

- 요약 수치를 화면에서 다시 집계하지 마라. 이유: 서버 값과 어긋난다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
