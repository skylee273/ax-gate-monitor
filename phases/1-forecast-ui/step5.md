# Step 5: map-forecast

**도면에 정체 예고 표시**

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
- `/apps/web/src/components/AirportMap.tsx`
- `/apps/web/src/components/SidePanel.tsx`
- `/apps/web/src/views/route.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

관제 화면의 도면에서 "지금은 괜찮지만 곧 막힐 인도장"이 보이게 한다. `AirportMap.tsx`, `SidePanel.tsx`와 스타일만 수정한다.

- 인도장 구간(`gT1E` 등) 마커에 **예고 표시**를 붙인다: 그 인도장의 `forecast.gates[].peak`가 있고 `level`이 `warn` 이상이면, 마커 오른쪽 아래에 작은 칩 "16:00 대기 24분".
  - 현재 상태(마커 테두리색)와 구분되게 칩은 **점선 테두리 + 예고 수준의 글자색**으로 한다. 현재가 이미 정체면 칩을 붙이지 않는다.
- 범례에 "점선 칩 = 3시간 내 예고" 한 줄 추가.
- 인도장 구간을 선택했을 때 `SidePanel` 상세에 "예측 보기" 링크를 넣어 `#/gate?g=...`로 이동한다.
- 예고가 있는 인도장 수를 구간 상태 카드에 "예고 2" 식으로 덧붙인다 (없으면 표시하지 않는다).
- `AirportMap`은 `forecast`를 선택 속성(`forecast?: Forecast | null`)으로 받는다. 없으면 지금과 똑같이 그린다.

## Acceptance Criteria

```bash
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

- 도면 좌표와 배경 그림(`Schematic`)을 바꾸지 마라. 이유: 배치는 확정된 상태다
- 예고 칩에 `pulse` 애니메이션을 쓰지 마라. 이유: 깜박임은 현재 정체에만 쓴다 (UI_GUIDE)
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
