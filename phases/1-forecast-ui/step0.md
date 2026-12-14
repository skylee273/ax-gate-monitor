# Step 0: view-shell

**화면 전환 틀**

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
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/api.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

지금은 관제 화면 하나뿐이다. 예측 화면들을 넣을 수 있게 화면 전환 틀을 만든다.

1. `apps/web/src/views/route.ts`: URL 해시 기반 화면 전환 (라우터 라이브러리 없이).

```ts
export type ViewId = 'monitor' | 'gate' | 'nextday' | 'summary';
export const VIEWS: { id: ViewId; label: string }[]; // 관제 · 인도장 예측 · 다음 날 계획 · 일일 요약
/** '#/gate?g=T1E' → { view: 'gate', params: { g: 'T1E' } }. 모르는 값이면 monitor */
export function parseHash(hash: string): { view: ViewId; params: Record<string, string> };
export function toHash(view: ViewId, params?: Record<string, string>): string;
export function useRoute(): { view: ViewId; params: Record<string, string>; go: (view: ViewId, params?: Record<string, string>) => void };
```

2. `Header.tsx`에 화면 탭을 추가한다 (제목 아래 또는 옆, `.tabs` 스타일을 `styles.css`에 추가). 현재 화면은 굵게 + 밑줄.

3. `App.tsx`: `view`에 따라 내용을 바꾼다. `monitor`는 지금 화면 그대로. 나머지 세 화면은 `apps/web/src/views/GateForecastView.tsx`, `NextDayView.tsx`, `SummaryView.tsx`에 **제목과 "준비 중" 한 줄만 있는 자리 표시 컴포넌트**로 만든다. 스냅샷 구독(`useSnapshot`)은 `App`에서 한 번만 하고 내려 준다.

4. 테스트 (`apps/web/src/views/route.test.ts`): `parseHash` · `toHash` 왕복, 모르는 해시는 `monitor`.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/route.test.ts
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

- react-router 등 라이브러리를 추가하지 마라. 이유: 화면 4개에 해시 전환이면 충분하고, 새 의존성은 ADR 없이 추가하지 않는다
- 관제 화면의 배치와 동작을 바꾸지 마라. 이유: 이미 확인을 마친 화면이다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
