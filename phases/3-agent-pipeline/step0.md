# Step 0: pipeline-contract

**파이프라인 정의 읽기 · 검사, 출력 형식 검사기**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/01-collect/GUIDE.md`
- `/agents/02-congestion/GUIDE.md`
- `/agents/03-forecast/GUIDE.md`
- `/agents/04-voc-classify/GUIDE.md`
- `/agents/05-root-cause/GUIDE.md`
- `/agents/06-verify-report/GUIDE.md`
- `/agents/shared/clusters.json`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

에이전트 6개의 순서 · 병렬 · 입출력은 `agents/pipeline.json`에 정의되어 있다. 이 정의를 읽고 검사하는 모듈과, 각 에이전트 출력의 형식을 검사하는 모듈을 만든다. Python 표준 라이브러리만 쓴다 (정답이 정해진 검사이므로 스크립트).

1. `scripts/agents/__init__.py`, `scripts/agents/pipeline.py`:

```python
@dataclass(frozen=True)
class Impl: type: str; path: str            # type: 'script' | 'skill'
@dataclass(frozen=True)
class Agent: id: str; name: str; impl: list[Impl]; reads: list[str]; writes: list[str]
@dataclass(frozen=True)
class Pipeline: stages: list[list[str]]; agents: dict[str, Agent]; shared: list[str]; trigger: dict

def load_pipeline(path: Path) -> Pipeline
def validate_pipeline(p: Pipeline, root: Path) -> list[str]   # 문제 목록. 비어 있으면 정상
def stage_of(p: Pipeline, agent_id: str) -> int
```

`validate_pipeline`이 잡아야 하는 것:
- 모든 에이전트가 `stages`에 정확히 한 번 나온다. 정의되지 않은 id가 `stages`에 없다.
- `reads`의 각 항목 `{에이전트}/{파일}`은 **더 앞 stage** 에이전트의 `writes`에 있어야 한다. 같은 stage(동시 실행)나 뒤 stage의 출력을 읽으면 오류다.
- `agents/README.md`의 접근 표와 맞게: `04-voc-classify`의 `reads`에 `02-congestion/` · `03-forecast/` 항목이 있으면 오류, `01-collect`의 출력 중 `voc.masked.json`은 `04-voc-classify`만 읽을 수 있다.
- `impl`의 `type`은 `script` 또는 `skill`이고, 에이전트 폴더에 `GUIDE.md`가 있다. (`impl.path` 파일은 아직 없을 수 있으므로 경고 목록으로 분리해 돌려주는 `missing_impls(p, root) -> list[str]`를 따로 둔다.)

2. `scripts/agents/check_output.py`: 출력 파일 종류별 형식 검사. `python3 scripts/agents/check_output.py <종류> <파일> [--context <shared/context.json>] [--ref <다른 출력 파일>]`로도 실행된다 (문제가 있으면 종료 코드 1, 문제 목록을 한 줄씩 출력).

```python
def check(kind: str, data: Any, *, cluster_ids: set[str], refs: dict[str, Any] | None = None) -> list[str]
# kind: 'context' | 'bills.summary' | 'voc.masked' | 'congestion' | 'signals' | 'forecast'
#     | 'voc.classified' | 'analysis' | 'facts' | 'verdict' | 'report'
```

형식은 각 `GUIDE.md`의 "출력" 절을 따른다. 형식 외에 꼭 검사할 것:
- `voc.masked`: 항목에 `text` 외에 원문 · 빌번호 필드가 없다. `id`는 `v001` 형식.
- `voc.classified`: `refs['voc.masked']`의 모든 id가 `items`에 정확히 한 번 있다. `type` · `severity`는 지침서의 값만. `clusterId`는 `cluster_ids` 중 하나 또는 `null`. `confidence` 0~1. `byCluster`의 `count` · `high` · `types`가 `items`를 집계한 값과 같다. `unmapped`가 `clusterId: null` 건수와 같다. `samples`는 그 구간의 id이고 최대 3개.
- `analysis`: `headline` 60자 이내. `findings[].clusterId`가 유효하다. `kind`는 `current` · `forecast`. `confidence` 0~1. `evidence[]`에 `source` · `path` · `value`가 있다. `actions[].owner`는 `gate`.
- `verdict`: `pass`가 `false`면 `issues`가 1개 이상.
- `report`: `gate` 3줄 이내, `hq` 5줄 이내, `source`는 `agents`.

3. 테스트 `scripts/agents/tests/test_pipeline.py`, `test_check_output.py` (pytest): 실제 `agents/pipeline.json`이 검사를 통과한다. 위 오류 경우마다 일부러 망가뜨린 정의 · 출력이 잡힌다.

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

- `jsonschema` 등 외부 패키지를 설치하지 마라. 이유: 사내망 서버에서 추가 설치 없이 돌아야 한다. 표준 라이브러리만 쓴다
- `agents/pipeline.json`과 `GUIDE.md`의 내용을 바꾸지 마라. 이유: 사용자와 합의한 흐름과 접근 규칙이다. 구현하다 모순을 발견하면 `blocked`로 끝내고 사유에 적어라
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
