# Step 4: settings-guard

**설정 변경 보호**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/main.ts`
- `/apps/server/src/settings.ts`
- `/apps/web/src/components/SettingsDrawer.tsx`
- `/apps/web/src/api.ts`
- `/.env.example`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

로그인이 없으므로 설정 변경만 관리 토큰으로 막는다 (ADR-007).

서버 (`apps/server/src/main.ts`):
- 환경변수 `SETTINGS_ADMIN_TOKEN`이 설정되어 있으면 `PUT /api/settings`와 `POST /api/insight/refresh`는 요청 헤더 `x-admin-token`이 같을 때만 허용하고, 아니면 401 `{ error: 'admin_token_required' }`.
- 비교는 `crypto.timingSafeEqual`로 한다 (길이가 다르면 바로 거절).
- 토큰이 설정되지 않았으면 지금처럼 누구나 변경할 수 있되, 서버 시작 시 경고 로그 1줄을 남긴다.
- `GET /api/settings`에 `{ ...settings, _protected: boolean }`를 덧붙이지 말고, 별도 `GET /api/meta` → `{ settingsProtected: boolean }`를 만든다.
- `.env.example`에 항목과 설명을 추가한다.

웹:
- 설정 창에서 저장할 때 서버가 401이면 "관리 비밀번호" 입력 칸을 보여 주고, 입력값을 `x-admin-token`으로 다시 보낸다. 입력값은 `sessionStorage`에만 둔다 (탭을 닫으면 사라짐).
- 틀리면 "관리 비밀번호가 맞지 않습니다" 표시.

테스트 (`apps/server/src/server.test.ts`에 추가 또는 `guard.test.ts`): 토큰 설정 시 헤더 없음 → 401, 틀림 → 401, 맞음 → 200. 토큰 미설정 시 → 200. 조회(`GET`)는 항상 200.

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
3. 결과에 따라 `phases/2-reliability/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 토큰을 로그에 출력하거나 응답에 담지 마라. 이유: 사내망이라도 로그는 여러 사람이 본다
- 토큰을 `localStorage`에 저장하지 마라. 이유: 현장 PC는 여러 사람이 함께 쓴다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
