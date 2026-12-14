# Step 8: report-write-skill

**⑥-3 보고 문장 skill**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/06-verify-report/GUIDE.md`
- `/docs/PRD.md`
- `/docs/UI_GUIDE.md`
- `/scripts/agents/lint_skill.py`
- `/scripts/agents/check_output.py`
- `/.claude/skills/claim-verify/SKILL.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

검증을 통과한 분석을 읽는 사람에 맞는 문장으로 옮기는 skill을 만든다.

1. `.claude/skills/report-write/SKILL.md`:
   - 머리말: `name: report-write`, `description:`.
   - 볼 수 있는 것: `in/shared/*`, `in/analysis.json`(검증 통과분), `in/facts.json`.
   - **인도장 관리자용** `gate` (3줄 이내): 첫 줄은 "언제 · 어디 · 대기 몇 분 · 창구 몇 개". 조치가 없으면 "앞으로 3시간 특이사항 없음" 한 줄. 인도장이 여러 곳이면 급한 순.
   - **본사 운영용** `hq` (5줄 이내): 원인과 근거 수치, 요청 사항, 주의할 점(추정 · 수집 지연 등).
   - 문장 규칙: 한 줄 60자 이내, 수치는 `facts.json`에 있는 것만 그대로, 추정에는 "추정" 표기, 확신이 0.5 미만인 원인은 "가능성"으로 쓴다, 꾸밈말 · 이모지 금지.
   - 좋은 예 / 나쁜 예를 각 3쌍.
   - 출력 `out/report.json` (`source: "agents"`, `runId`는 `context.json`에서).
   - "하지 말 것" 절: 분석에 없는 원인 · 조치를 덧붙이지 않는다. 숫자를 반올림하거나 바꿔 쓰지 않는다.

2. 테스트 `scripts/agents/tests/test_report_write.py`: `lint_skill` 통과. `report` 형식 검사 (4줄짜리 `gate`, `source` 누락이 잡힌다).

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
python3 scripts/agents/lint_skill.py .claude/skills/report-write --agent 06-verify-report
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

- 보고 문장에 새 숫자가 들어가도 된다고 적지 마라. 이유: 발행 직전에 수치 대조를 다시 하며, 새 숫자가 있으면 발행이 막힌다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
