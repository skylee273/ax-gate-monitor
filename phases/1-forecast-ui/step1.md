# Step 1: forecast-settings-ui

**설정 화면에 창구 · 목표 대기시간 입력**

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
- `/apps/web/src/components/SettingsDrawer.tsx`
- `/packages/shared/src/levels.ts`
- `/apps/server/src/settings.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

`apps/web/src/components/SettingsDrawer.tsx`에 예측 설정 입력을 추가한다. 이 파일과 스타일만 수정한다.

- "인도장 창구" 묶음: 인도장 4곳(`GATES`의 이름으로 표시)마다 `창구 수`(정수) · `창구당 시간당 처리 건수` 입력
- "고객 대기시간 목표(분)" 입력
- "선행시간 기본값" 묶음: `중앙값(분)` · `퍼짐(분)`. 설명 한 줄: "출국 몇 분 전에 찾으러 오는지. 평시 이력에서 구하지 못했을 때만 사용"
- 임시값임을 알리는 안내 한 줄: "창구 수와 처리 건수는 현장 확인 전 임시값입니다"
- 범위는 서버 검증(`apps/server/src/settings.ts`의 zod 스키마)과 같게 `min` · `max`를 건다. 서버가 거절하면 기존 오류 표시 방식을 그대로 쓴다.
- 저장하면 기존과 같이 `PUT /api/settings` 후 `onSaved` 호출.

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

- 기존 설정 항목(SLA, 경계, VOC, 출국 리스크)의 배치와 동작을 바꾸지 마라. 이유: 범위 밖이다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
