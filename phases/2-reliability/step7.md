# Step 7: deploy-bundle

**사내망 배포 묶음**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/main.ts`
- `/apps/web/vite.config.ts`
- `/package.json`
- `/.env.example`
- `/README.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

빈 서버에서 명령 한 줄로 띄울 수 있게 한다.

1. 서버가 웹 빌드 결과를 함께 서빙한다: 환경변수 `WEB_DIST`(기본 `apps/web/dist`)가 있으면 그 폴더의 정적 파일을 `/`에서 내려 주고, `/api` 외의 경로는 `index.html`로 돌린다. `node:fs`와 Fastify 기본 기능만 쓴다 (경로 탈출 `..` 차단, 확장자별 Content-Type).
2. 루트 `package.json`에 `"start": "npm run build && tsx apps/server/src/main.ts"` 추가.
3. 웹폰트를 외부 CDN(`cdn.jsdelivr.net`)에서 받지 않게 한다. `apps/web/index.html`의 Pretendard 링크를 지우고 시스템 글꼴 순서로 대체한다. 이유: 사내망에서는 외부 CDN이 막혀 있을 수 있다.
4. `Dockerfile` (node:22-slim, `npm ci` → `npm run build` → `CMD ["npx", "tsx", "apps/server/src/main.ts"]`, 포트 4000, 데이터 폴더 `/app/apps/server/data`는 볼륨)와 `.dockerignore`.
5. `docs/deploy.md`: 환경변수 표(`GATEWAY_MODE`, `GATEWAY_BASE_URL`, `GATEWAY_AUTH_HEADER`, `SETTINGS_ADMIN_TOKEN`, `HISTORY_DIR`, `AI_SEND_VOC_TEXT`, `ANTHROPIC_API_KEY` 등), 기동 · 중지 · 갱신 절차, 데이터 폴더 백업, 상태 확인(`/api/health`).
6. 확인 스크립트 `scripts/smoke.sh`: Mock Gateway와 서버를 띄우고 최대 90초 동안 `/api/health`가 `snapshot: true`가 되기를 기다린 뒤, `/`가 HTML을 돌려주고 `/api/snapshot`의 `forecast`가 null이 아닌지 확인하고 프로세스를 정리한다. 실패하면 종료 코드 1.

## Acceptance Criteria

```bash
npm run build
bash scripts/smoke.sh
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

- 정적 파일 서빙을 위해 `@fastify/static` 등을 추가하지 마라. 이유: 새 의존성은 ADR 없이 추가하지 않는다. 파일 몇 개를 내려 주는 데는 기본 기능으로 충분하다
- `Dockerfile`에 토큰이나 API 키를 넣지 마라. 이유: 이미지에 남는다. 실행 시 환경변수로 준다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
