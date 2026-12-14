# Step 5: root-cause-skill

**⑤ 원인 분석 skill**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/05-root-cause/GUIDE.md`
- `/agents/shared/glossary.md`
- `/scripts/agents/check_output.py`
- `/scripts/agents/lint_skill.py`
- `/scripts/agents/workdir.py`
- `/.claude/skills/voc-classify/SKILL.md`
- `/apps/server/src/insight.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

⑤ 원인 분석을 skill로 만든다. 기존 `apps/server/src/insight.ts`의 프롬프트(`SYSTEM`)와 규칙 기반 분석(`ruleInsight`)을 읽고, 거기 담긴 판단 기준(배차 간격 확대, 처리시간 배수, VOC 연계)을 빠뜨리지 않는다.

1. `.claude/skills/root-cause/SKILL.md`:
   - 머리말: `name: root-cause`, `description:`.
   - 절차: ① `in/shared/*`를 읽는다. `context.json`이 `stale: true`면 판단을 보류하는 출력만 쓰고 끝낸다 ② `in/congestion.json` · `signals.json` · `forecast.json` · `voc.classified.json` · `voc.samples.json`을 읽는다 ③ 지침서의 "하는 일" 1~5를 순서대로 한다 ④ `out/analysis.json`을 쓴다 ⑤ 스스로 점검한다.
   - **원인 판별 기준표**를 넣는다. 최소한 다음을 가른다:
     | 관찰 | 가리키는 원인 |
     |---|---|
     | 보세운송 구간 체류↑ + 배차 간격이 평시보다 벌어짐 | 배차 지연 |
     | 보세운송 구간 건수↑ + 직전 창고 단계 처리시간 배수↑ 뒤 한꺼번에 유입 | 앞 단계 일괄 처리 |
     | 인도장 체류↑ + 도착 물량은 평시 수준 + 예측의 필요 창구 수 > 현재 창구 수 | 인도장 창구 부족 |
     | 인도장 체류↑ + 직전 보세운송에서 한꺼번에 도착 | 도착 몰림 (인도장 자체 문제 아님) |
     | 여러 구간이 동시에 느려짐 + 면장 관련 처리시간 배수↑ | 세관 처리 지연 |
   - 확신 정도 기준: 신호 2개 이상이 같은 방향이면 0.7 이상, 1개면 0.4~0.6, 신호가 어긋나면 0.4 미만으로 하고 `alternatives`에 다른 설명을 적는다.
   - `evidence`는 입력 파일의 값을 **경로와 함께 그대로** 옮긴다는 규칙과 예시.
   - 조치는 인도장 관리자의 권한(창구 · 인력)만 `actions`에, 나머지는 `requests`에.
   - 되돌려 받은 경우: `in/feedback.json`(⑥이 돌려준 문제 목록)이 있으면 그 문제를 고쳐 다시 쓴다.
   - "하지 말 것" 절.

2. 테스트 `scripts/agents/tests/test_root_cause.py`: `lint_skill` 통과. 올바른 형식의 표본 `analysis.json`이 `check_output`을 통과하고, `headline` 61자 · 없는 구간 id · `confidence` 범위 밖 · `evidence`에 `path` 없음이 잡힌다.

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
python3 scripts/agents/lint_skill.py .claude/skills/root-cause --agent 05-root-cause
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

- skill이 비율이나 차이를 직접 계산하게 하지 마라. 이유: 계산 실수가 수치 대조에서 걸려 매번 되돌아온다. 필요한 값은 ② · ③ 출력에 이미 있다
- `apps/server/src/insight.ts`를 지우거나 바꾸지 마라. 이유: 에이전트 결과가 없을 때의 대체 수단으로 남긴다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
