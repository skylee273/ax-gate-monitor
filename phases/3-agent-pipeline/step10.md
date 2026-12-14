# Step 10: orchestrator

**실행기: 순서 · 병렬 · 재시도 · 로그**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/06-verify-report/GUIDE.md`
- `/scripts/agents/pipeline.py`
- `/scripts/agents/export_inputs.py`
- `/scripts/agents/workdir.py`
- `/scripts/agents/check_output.py`
- `/scripts/agents/verify_numbers.py`
- `/scripts/execute.py`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

에이전트 6개를 `pipeline.json`의 순서대로 한 바퀴 돌리는 실행기를 만든다. 표준 라이브러리만 쓴다.

`scripts/agents/run_pipeline.py`:

```python
class AgentRunner(Protocol):
    def run_skill(self, skill_path: Path, guide_path: Path, workdir: Path, timeout: int) -> RunResult: ...
@dataclass
class RunResult: ok: bool; seconds: float; detail: str

class ClaudeRunner:   # 실제 실행: claude -p
class StubRunner:     # 테스트용: 미리 정해 둔 출력 파일을 workdir/out에 써 준다 (호출 순서 · 시각을 기록)

def run_once(root: Path, runs_dir: Path, server: str, runner: AgentRunner, *, publish: bool = True) -> RunSummary
```

실행 규칙:
- stage는 앞에서부터 순서대로. **한 stage 안의 에이전트는 동시에** 실행한다 (`ThreadPoolExecutor`). stage의 모든 에이전트가 끝나야 다음으로 넘어간다.
- ① ② ③은 `export_inputs`로 한 번에 처리한다 (서버 호출 1회). 로그에는 에이전트별로 따로 남긴다.
- skill 에이전트 실행 전 `workdir.prepare_inputs`, 실행 후 `check_output`. 형식 검사에 실패하면 문제 목록을 `in/feedback.json`에 넣고 같은 에이전트를 다시 실행한다 (최대 2번 재실행).
- ⑥은 `verify-numbers`(스크립트) → `claim-verify`(skill) → `report-write`(skill) → `verify-numbers --report` → 발행 순. 수치 대조나 문구 검증에서 걸리면 문제 목록을 ⑤의 `in/feedback.json`에 넣고 **⑤부터 다시** 돈다 (합쳐서 최대 2번). 그래도 통과하지 못하면 발행하지 않고 실패로 끝낸다.
- 모든 stage가 끝나면 `workdir.audit`을 돌려 결과를 로그에 남긴다. 문제가 있으면 발행하지 않는다.
- `ClaudeRunner`: `claude -p`를 **그 에이전트의 작업 폴더를 현재 폴더로** 실행한다. 프롬프트는 "지침서(`GUIDE.md`) + skill 본문 + '입력은 in/, 출력은 out/에만 쓴다'". 허용 도구는 파일 읽기 · 쓰기뿐으로 제한한다 (정확한 옵션 이름은 `claude --help`로 확인해 쓴다. 제한할 방법이 없으면 `blocked`로 끝내고 사유를 적는다). 제한 시간 기본 300초.
- 발행: `POST {server}/api/agents/result`. `publish=False`면 건너뛴다.

로그 `runs/{run-id}/pipeline.log` (한 줄에 사건 하나, 사람이 읽을 수 있는 형식. 같은 내용을 `pipeline.jsonl`에도):
```
15:20:03 [01-collect]      시작 (스크립트)
15:20:03 [01-collect]      완료 0.4초 · VOC 37건 · 빌 요약 10구간
15:20:04 [03-forecast]     시작 (스크립트)          ← 병렬
15:20:04 [04-voc-classify] 시작 (skill voc-classify) ← 병렬
15:20:41 [04-voc-classify] 형식 검사 실패: byCluster gT1E count 9 ≠ items 8 → 재실행 1/2
15:21:20 [06-verify-report] 수치 대조 실패: headline '50분' 출처 없음 → ⑤로 되돌림 1/2
15:22:48 [pipeline]        완료 165초 · 발행함 · 접근 점검 이상 없음
```

명령줄: `python3 scripts/agents/run_pipeline.py --server http://localhost:4000 [--no-publish] [--stub <폴더>]`

테스트 `scripts/agents/tests/test_run_pipeline.py` (`StubRunner`와 가짜 서버 응답 사용, `claude`를 부르지 않는다):
- 호출 순서가 stage 순서와 같다
- ③과 ④의 실행 구간이 겹친다 (병렬). ⑤는 둘 다 끝난 뒤 시작한다
- 형식 검사 실패 → 재실행, 2번 넘으면 실패
- 수치 대조 실패 → ⑤부터 다시, `feedback.json`이 전달된다
- 통과하지 못하면 발행 함수가 불리지 않는다
- 로그에 단계별 시작 · 완료 줄이 있다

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

- 에이전트를 `--dangerously-skip-permissions`로 실행하지 마라. 이유: 운영 데이터가 있는 서버에서 도는 에이전트다. 파일 읽기 · 쓰기만 허용한다
- 에이전트의 현재 폴더를 저장소 루트로 두지 마라. 이유: 다른 에이전트의 입력과 코드 전체가 보인다. 반드시 그 에이전트의 작업 폴더에서 실행한다
- 테스트에서 실제 `claude`를 호출하지 마라. 이유: 비용이 들고 결과가 매번 달라 테스트가 흔들린다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
