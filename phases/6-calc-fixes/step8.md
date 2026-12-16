# Step 8: docs-refresh

**설명 문서 갱신**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/explain/decisions-58.md`
- `/docs/explain/onepack-analysis.html`
- `/docs/explain/onepack-analysis.html`
- `/docs/explain/screens.html`
- `/docs/explain/decisions-58.md`
- `/phases/6-calc-fixes/index.json`
- `/docs/plan.md`

이전 step에서 만들어진 코드와 `phases/6-calc-fixes/index.json`의 이전 step summary를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

2026-12-16에 모든 화면의 계산식을 코드에서 뽑아(`docs/explain/onepack-analysis.html` 2부, 근거 `파일:줄` 포함) 점검했고, 찾은 58건 각각에 사용자가 결정을 내렸다. 결정표는 `docs/explain/decisions-58.md`가 기준이다 (번호 #N으로 부른다). 이 phase는 그 결정을 구현한다.
구현하지 않는 것: #1(그대로 둠), #39(Gateway 연결 재개 때), #57(이미 완료).

전 step 공통 규칙:
- CRITICAL: 결정표에 적힌 것만 바꾼다. 결정 문구가 구현을 하나로 정하지 못하면 가장 단순한 쪽을 고르고 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "#N: ..."`로 남긴다.
- CRITICAL: 기준값 · 합격선(`review/config.json`의 gates: `scripts/backtest.ts`의 BACKTEST_LIMIT · overLimit, `packages/shared/src/levels.ts`의 DEFAULT_SETTINGS · SETTINGS_RANGE, `packages/shared/src/clusters.ts`의 defaultSla)은 바꾸지 않는다. 고치면 hook이 사람에게 묻는다. 거절되면 다른 길로 우회하지 말고 기록만 남기고 넘어간다.
- CRITICAL: 추정값은 화면 · API에서 추정임을 드러낸다. 개인정보(고객번호 · 빌번호 · VOC 본문)를 새 응답 · 이력 · 로그에 넣지 않는다. VOC 본문을 화면으로 보낼 때는 `apps/server/src/mask.ts`를 거친다.
- 계산은 I/O 없는 순수 함수, 시각은 인자로 받는다 (`Date.now()` 직접 호출 금지). 시각 표시는 `packages/shared/src/time.ts`만 쓴다.
- TDD: 바꾸는 계산마다 손으로 계산한 예제를 테스트에 먼저 넣고 실패를 본 뒤 구현한다.
- 시뮬레이터 기본값(`apps/mock-gateway/src/sim.ts`, `packages/shared/src/sim.ts`)은 바꾸지 않는다.
- 수동 확인으로 서버를 띄울 때는 4100/4000이 아닌 포트를 쓰고, 임시 파일은 절대 경로로 scratchpad에 둔다(셸 변수가 비어 `/`에 파일이 생긴 적이 있다 — K-012). `rm -rf`를 쓰지 않는다.
- 위험 경로(`review/config.json` riskPaths: `packages/shared/src/**`, `apps/server/src/forecast/**`, `apps/server/src/settings.ts`, `apps/server/src/mask.ts` 등)를 건드리면 커밋 전에 `python3 scripts/review/prepare.py` → step-reviewer 검토를 받는다(CLAUDE.md "검토").

## 작업

이 phase에서 바뀐 계산 · 화면을 설명 문서에 반영한다. 코드는 바꾸지 않는다.

- `docs/explain/onepack-analysis.html` 2부(0 · A~H)의 수식 · 라벨 · 근거 `파일:줄`을 새 코드에 맞춘다. 맨 끝 결정표에 열 "구현"을 더해 각 #의 처리 결과(완료 · 일부 · 보류와 이유)를 적는다. 근거는 `phases/6-calc-fixes/index.json`의 summary와 `review/log/events.jsonl`의 deviation.
- `docs/explain/decisions-58.md`에도 같은 "구현" 열을 더한다.
- `docs/explain/screens.html`: 앱을 별도 포트로 띄워(시뮬레이터, 4100/4000 아닌 포트) 모든 탭 스크린샷을 다시 찍어 JPEG(base64)로 바꿔 넣고, 바뀐 라벨 · 영역 설명을 고친다. 관제 그림의 빨간 번호 위치가 맞는지 확인한다.
- Playwright로 두 HTML을 열어 페이지 오류 0, 깨진 이미지 0을 확인한다.
- `docs/plan.md`에 이 phase 결과(backtest 전후 수치 포함)를 적는다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
python3 scripts/review/check_steps.py
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - shared에만 공용 타입 · 규칙이 있는가 (웹 ↔ 서버 직접 import 없음)?
   - CLAUDE.md CRITICAL 규칙(추정 표시, 개인정보, 순수 함수, gate)을 어기지 않았는가?
   - 이 step이 맡은 결정 번호를 모두 처리했는가? 처리하지 못한 번호는 이유와 함께 summary에 적었는가?
3. 결과에 따라 `phases/6-calc-fixes/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "처리한 #번호 · 바뀐 API/타입 필드 · 다음 step이 알아야 할 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (gate 변경 승인 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 결정표에 없는 화면 · 계산 변경을 하지 마라. 이유: 사용자가 58건을 하나씩 확인해 범위를 정했다.
- 합격선 · 기준값(gate)을 바꾸거나 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라. 결정 때문에 기대값이 바뀌는 테스트는 이유를 주석으로 남기고 새 기대값을 손으로 계산해 넣는다.
