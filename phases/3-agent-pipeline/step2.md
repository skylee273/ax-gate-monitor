# Step 2: export-inputs

**① ② ③: 서버 자료를 에이전트별 파일로 나누기**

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
- `/scripts/agents/pipeline.py`
- `/scripts/agents/check_output.py`
- `/apps/server/src/agentFeed.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

① 수집·정제, ② 정체 판정, ③ 예측은 판단이 없는 단계다. 계산은 분석 서버가 이미 했으므로, 스크립트는 `GET /api/agents/feed` 응답을 받아 에이전트별 출력 파일로 나누기만 한다. 표준 라이브러리만 쓴다.

`scripts/agents/export_inputs.py`:

```python
def fetch_feed(base_url: str, window_min: int = 120, timeout: float = 10.0) -> dict      # urllib 사용
def new_run_id(as_of: str) -> str                                                          # 예: '20261214-152000' (기준 시각의 KST)
def split_feed(feed: dict, run_dir: Path, run_id: str) -> dict[str, list[Path]]            # 에이전트 id → 쓴 파일들
```

`split_feed`가 쓰는 파일 (형식은 각 `GUIDE.md`의 "출력" 절):
- `shared/context.json` (`runId`, `asOf`, `stale`, `thresholds`, `targetWaitMin`, `clusters`), 그리고 `agents/shared/glossary.md` · `clusters.json`을 `shared/`에 복사
- `01-collect/out/bills.summary.json`, `01-collect/out/voc.masked.json` (`seq` → `id: 'v001'` 형식으로 바꾼다)
- `02-congestion/out/congestion.json`, `02-congestion/out/signals.json` (추정 신호에 `estimated: true`)
- `03-forecast/out/forecast.json` (`feed.forecast`가 null이면 `{ "available": false, "reason": "..." }`)

규칙:
- 한 바퀴에 `fetch_feed`는 한 번만 부른다.
- 쓴 뒤 `check_output.check`로 모든 파일을 검사하고, 문제가 있으면 예외를 던진다.
- 서버에 연결하지 못하거나 503이면 예외를 던진다. 예전 실행의 파일을 대신 쓰지 않는다.
- 명령줄: `python3 scripts/agents/export_inputs.py --server http://localhost:4000 --runs runs` → 실행 폴더 경로를 출력.
- `runs/`를 `.gitignore`에 추가한다.

테스트 `scripts/agents/tests/test_export_inputs.py`: 표본 응답 `scripts/agents/tests/fixtures/feed.json`(구간 10개, VOC 12건, 예측 포함. 직접 만들어 넣는다)으로 `split_feed`를 돌려 파일 목록 · 형식 · VOC id 변환을 확인한다. `forecast: null` 경우. 출력 파일 전체를 문자열로 읽어 표본에 넣어 둔 금지 문자열(가짜 빌번호 등)이 없는지 확인한다.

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

- 등급이나 비율을 스크립트에서 다시 계산하지 마라. 이유: 서버 · 화면과 수치가 어긋난다
- 테스트에서 실제 서버에 접속하지 마라. 이유: 서버 없이도 통과해야 한다. `fetch_feed`는 가짜 응답으로 대체한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
