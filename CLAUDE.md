# 프로젝트: ax-gate-monitor

인천공항 면세 인도 흐름(주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령)의 정체를 실시간으로 분석하고,
인도장 관리자에게 **몇 시간 뒤 정체와 필요한 창구 수**를 미리 알려 주는 관제 시스템.

## 기술 스택
- Node.js 22, TypeScript strict, npm workspaces (`packages/*`, `apps/*`), ESM
- 서버: Fastify 5, zod 4, `@anthropic-ai/sdk` (인사이트 문구)
- 웹: React 19, Vite 7, 순수 CSS (`apps/web/src/styles.css`), UI 라이브러리 없음
- 테스트: Vitest (`packages/*/src/**/*.test.ts`, `apps/*/src/**/*.test.ts`)

## 아키텍처 규칙
- CRITICAL: 서버와 웹이 함께 쓰는 타입·코드표·도메인 규칙은 `packages/shared`에만 둔다. 웹은 서버 코드를, 서버는 웹 코드를 import하지 않는다.
- CRITICAL: 예측·집계 계산은 I/O가 없는 순수 함수로 작성한다 (입력: 스토어·설정·현재 시각, 출력: 값). 시각은 `Date.now()`를 직접 부르지 말고 인자로 받는다. 이유: 시뮬레이터 시각으로 재현·검증해야 한다.
- CRITICAL: Gateway에서 받은 원본 컬럼명(`BILL_NO`, `CHG_HIST_TM` 등)은 바꾸지 않는다. 받지 못한 테이블을 가정한 스키마에는 `⚠ 가정 스키마` 주석을 남기고 `docs/api/gateway-spec.md`에 적는다.
- CRITICAL: 추정값은 화면과 API에서 추정임을 드러낸다 (신뢰도, 범위, "추정" 표기). 실제 값처럼 보이게 하지 않는다.
- CRITICAL: VOC 본문 등 개인정보가 섞일 수 있는 텍스트는 가리기(`apps/server/src/mask.ts`)를 거치지 않고 외부 API로 보내지 않는다. 로그에도 원문을 남기지 않는다.
- CRITICAL: 에이전트 파이프라인의 순서 · 병렬 · 접근 규칙은 `agents/pipeline.json`과 `agents/README.md`가 기준이다. 에이전트가 허용되지 않은 자료를 읽게 만들지 않는다 (VOC 분류는 정체 판정 · 예측을, 원인 분석은 VOC 본문 전체를, 문구 검증은 추론 과정을 보지 않는다).
- 에이전트 기능 중 정답이 정해진 것(파일 나누기, 형식 검사, 수치 대조, 발행, 실행 시점 판단)은 `scripts/agents/`의 Python 스크립트(표준 라이브러리만), 판단이 필요한 것은 `.claude/skills/`의 skill로 만든다.
- 시각은 내부에서 epoch ms, 표시와 DB 형식 변환은 `packages/shared/src/time.ts`(KST)만 사용한다.
- 운영 기준값(SLA, 창구 수, 목표 대기시간 등)은 코드에 박지 않고 `Settings`에 둔다.
- 새 외부 의존성은 추가하지 않는다. 꼭 필요하면 `docs/ADR.md`에 결정을 먼저 적는다.

## 개발 프로세스
- CRITICAL: 새 기능은 테스트를 먼저 작성하고, 테스트가 통과하는 구현을 작성한다 (TDD). 계산 로직은 손으로 계산한 예제를 테스트에 넣는다.
- 커밋 메시지는 conventional commits 형식 (feat:, fix:, docs:, refactor:, chore:), 설명은 한국어.
- 화면 문구·주석·문서는 한국어.

## 검토
설계와 장치별 담당은 `review/README.md`가 기준이다. 요약:
- CRITICAL: 기준값 · 합격선(`review/config.json`의 gates)은 사람 승인 없이 바꾸지 않는다. 합격선에 못 미치면 낮추지 말고 결과를 그대로 기록한다. 묻기가 거절되면 다른 길로 바꾸지 않는다.
- CRITICAL: 검토 장치(hook, 커밋 검사, gate)를 우회하지 않는다. 장치가 틀렸으면 장치를 고치고 그 변경도 검토를 받는다.
- 작업을 시작할 때 `knowledge/INDEX.md`를 읽고, 자기 역할(step 작성 · 작업 · 검토 · 장치 설계)이 대상인 항목을 따른다.
- 위험 경로(`review/config.json`의 riskPaths)를 건드린 step은 커밋 전에 `python3 scripts/review/prepare.py` → `step-reviewer` 에이전트 → "고쳐야 함" 1회 수정 → `python3 scripts/review/log.py review ...` 순서로 검토한다. 다시 검토하지 않고 남은 것은 기록한 뒤 계속한다.
- step 문서와 다르게 구현했거나, 막혔거나, 검증하지 못한 것이 있으면 `python3 scripts/review/log.py add --type deviation|error|note --key <키> --summary "..."`로 남긴다. 키는 `knowledge/INDEX.md`에 있는 것을 먼저 쓴다.
- phase가 끝나면 `python3 scripts/review/knowledge.py propose`를 실행한다. 제안(`knowledge/proposals/`)은 사용자가 승인한 것만 CLAUDE.md · hook · 테스트 · step 작성 규칙에 반영한다.
- 전체 검사(타입 검사 · 테스트 · 빌드)는 커밋할 때 자동으로 돈다. Stop hook에 검사를 넣지 않는다.

## 명령어
npm run dev         # Mock Gateway(4100) + 분석 서버(4000) + 웹(5173)
npm run typecheck   # 전 워크스페이스 타입 검사
npm run test        # Vitest
npm run build       # 웹 프로덕션 빌드
npm start           # 웹 빌드 후 분석 서버 기동 (4000에서 화면 + API, 배포용 — docs/deploy.md)
bash scripts/smoke.sh   # 배포 묶음 확인: Mock Gateway(4199) + 서버(4099)를 띄워 화면 · 예측 · 수집 확인 (먼저 npm run build)
python3 -m pytest scripts/test_execute.py   # 하네스 실행기 테스트
python3 -m pytest scripts/agents -q          # 에이전트 스크립트 테스트
python3 -m pytest scripts/review -q          # 검토 장치 테스트
python3 scripts/review/log.py summary        # 실행 로그 집계
python3 scripts/harness_test.py run          # 하네스 기능 테스트 (실제 Claude 호출, 비용 발생 — harness-tests/README.md)

## 하네스
- 작업 단위는 `phases/{phase}/step{N}.md`, 현황은 `phases/index.json`. 작성 규칙은 `/harness` 명령(`.claude/commands/harness.md`).
- 실행: `python3 scripts/execute.py {phase}` — step마다 독립 세션에서 실행하고 `feat-{phase}` 브랜치에 커밋한다.
- 변경 검토: `/review`
