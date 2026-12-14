# Step 3: forecast-evidence

**예측 근거 표시**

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
- `/apps/web/src/views/GateForecastView.tsx`
- `/apps/web/src/views/forecastText.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

관리자가 "왜 이 숫자인가"를 확인할 수 있게 한다. `GateForecastView.tsx`에 근거 영역을 추가한다 (별도 컴포넌트 `apps/web/src/views/ForecastEvidence.tsx`).

- **수요가 큰 편**: `GateForecast.drivers`를 표로 (편명 · 출발 시각 · 건수). 지연 편은 "지연" 표시를 붙인다.
- **계산 기준**: "창구 4개 × 시간당 40건 = 30분에 80건 처리", "목표 대기 10분" 한 줄씩. 값은 스냅샷에서 가져온다.
- **추정 표시**: 표 제목 옆에 "추정"을 붙이고, 선행시간 출처(`leadSource`)를 "평시 이력 기준" / "기본값 기준"으로 표시한다.
- 타임라인 표의 예상 대기 칸에 마우스를 올리면(`title` 속성) "대기 건수 ÷ 분당 처리량"의 실제 숫자를 보여 준다.

테스트: `forecastText.ts`에 `capacityText(g: GateForecast, bucketMin: number): string`을 추가하고 손계산 값으로 검증한다.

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

- 빌번호나 고객 정보를 표시하지 마라. 이유: 예측 근거는 편명과 건수까지만 다룬다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
