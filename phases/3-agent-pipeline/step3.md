# Step 3: workdir-isolation

**에이전트별 작업 폴더와 접근 제한**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/scripts/agents/pipeline.py`
- `/scripts/agents/export_inputs.py`
- `/agents/04-voc-classify/GUIDE.md`
- `/agents/05-root-cause/GUIDE.md`
- `/agents/06-verify-report/GUIDE.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

에이전트끼리 맥락이 섞이지 않게, 각 에이전트는 자기 작업 폴더만 본다. 실행 폴더에서 **허용된 파일만** 각 에이전트의 `in/`에 넣어 주는 모듈을 만든다. 접근 규칙은 `agents/README.md`의 "누가 무엇을 보는가" 표와 `pipeline.json`의 `reads`다.

`scripts/agents/workdir.py`:

```python
def prepare_inputs(run_dir: Path, agent_id: str, p: Pipeline, part: str | None = None) -> Path
# {run_dir}/{agent_id}/in/ 을 비우고 다시 만든 뒤 허용된 파일만 넣는다. {run_dir}/{agent_id}/out/ 도 만든다. in 폴더 경로를 돌려준다.
def audit(run_dir: Path, p: Pipeline) -> list[str]
# 각 에이전트 in/에 허용되지 않은 파일이 있으면 문제 목록으로 돌려준다
```

넣는 것:
- 공통: `shared/` 전체를 `in/shared/`로 복사
- `reads`에 적힌 파일을 `in/`에 복사 (파일 이름만 유지)
- 그대로 복사하지 않고 **줄여서** 넣는 경우 (함수로 분리하고 각각 테스트한다):
  - `05-root-cause`: `voc.classified.json`과 함께 `voc.samples.json`을 만들어 넣는다. 구간별 `samples`의 id에 해당하는 가린 본문만 `01-collect/out/voc.masked.json`에서 뽑은 것 (`[{ id, clusterId, text }]`). `voc.masked.json` 자체는 넣지 않는다.
  - `06-verify-report`의 `part='claim-verify'`: `analysis.json`에서 `findings[].alternatives`와 `findings[].evidence[].path`를 뺀 `analysis.claims.json`과 `facts.json`만. `congestion.json` · `forecast.json`은 넣지 않는다.
  - `06-verify-report`의 `part='report-write'`: `analysis.json`, `facts.json`만.
  - `06-verify-report`의 `part='verify-numbers'`(스크립트): `reads` 전부.

테스트 `scripts/agents/tests/test_workdir.py`:
- `04-voc-classify/in/`에 `congestion.json` · `signals.json` · `forecast.json`이 없다
- `05-root-cause/in/`에 `voc.masked.json`이 없고 `voc.samples.json`에는 대표 id의 본문만 있다
- `claim-verify`의 `analysis.claims.json`에 `alternatives`가 없다
- 다시 호출하면 이전 `in/` 내용이 남지 않는다
- `audit`이 일부러 넣은 금지 파일을 잡는다

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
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

- 심볼릭 링크로 넣지 마라. 이유: 링크를 따라가면 실행 폴더 전체가 보인다. 파일을 복사한다
- 접근 규칙을 `workdir.py` 안에 따로 적어 두지 마라. 이유: `pipeline.json`과 어긋난다. `reads`는 `pipeline.json`에서 읽고, 줄여서 넣는 규칙만 이 모듈에 둔다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
