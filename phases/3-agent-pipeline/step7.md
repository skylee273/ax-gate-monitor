# Step 7: claim-verify-skill

**⑥-2 문구 검증 skill**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/06-verify-report/GUIDE.md`
- `/scripts/agents/lint_skill.py`
- `/scripts/agents/check_output.py`
- `/scripts/agents/workdir.py`
- `/scripts/agents/verify_numbers.py`
- `/.claude/skills/root-cause/SKILL.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

수치가 맞아도 문구가 과장되거나 근거보다 앞서 나갈 수 있다. 이를 판단하는 skill을 만든다.

1. `.claude/skills/claim-verify/SKILL.md`:
   - 머리말: `name: claim-verify`, `description:`.
   - 볼 수 있는 것: `in/shared/*`, `in/analysis.claims.json`(추론 과정이 빠진 최종 문구), `in/facts.json`. **원인 분석의 `alternatives`나 원본 수치 파일은 주어지지 않으며 찾지 않는다**고 적는다.
   - 확인 항목은 지침서 6-2의 1~5. 항목마다 "통과 예 / 지적 예"를 1쌍씩 넣는다.
   - 판정 기준: 하나라도 **현장 판단을 그르칠 수 있는** 문제면 `pass: false`. 표현을 다듬으면 좋은 정도는 지적하지 않는다 (불필요하게 되돌리지 않는다).
   - `issues[]`는 `where`(어느 문구), `problem`(무엇이 문제), `fix`(어떻게 고칠지)를 구체적으로. 수치를 직접 고쳐 주지 않는다.
   - 출력 `out/verdict.json`.
   - "하지 말 것" 절: 문구를 직접 고쳐 쓰지 않는다. 사실표에 없는 내용으로 반박하지 않는다.

2. 테스트 `scripts/agents/tests/test_claim_verify.py`: `lint_skill` 통과(`--agent 06-verify-report`). `verdict` 형식 검사 (`pass: false`인데 `issues`가 비면 오류).

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
python3 scripts/agents/lint_skill.py .claude/skills/claim-verify --agent 06-verify-report
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/3-agent-pipeline/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 검증 skill에 원인 분석 skill의 판별 기준표를 복사해 넣지 마라. 이유: 같은 기준으로 다시 추론하면 같은 결론을 따라간다. 검증은 '문구가 근거를 넘어섰는가'만 본다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
