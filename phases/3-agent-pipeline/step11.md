# Step 11: trigger

**실행 시점: 30분마다 + 상태가 바뀌면 바로**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/scripts/agents/run_pipeline.py`
- `/scripts/agents/pipeline.py`
- `/apps/server/src/agentFeed.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

파이프라인을 언제 돌릴지 정하는 감시 스크립트를 만든다. 기준은 `pipeline.json`의 `trigger`(`everyMin` 30, `onChange`, `minGapMin` 5)다.

`scripts/agents/watch.py`:

```python
def signature(feed: dict) -> dict            # { 'levels': {구간 id: 등급}, 'vocSpike': [급증 구간 id] }
def should_run(prev_sig: dict | None, cur_sig: dict, last_run_at: float | None, now: float, trigger: dict) -> tuple[bool, str]
# 돌릴지 여부와 사유: 'first' | 'interval' | 'cluster_level_changed: gT1E ok→warn' | 'voc_spike: gT1E' | 'skip: min_gap' | 'skip: no_change'
def watch(server: str, runs_dir: Path, runner, *, poll_sec: int = 60, once: bool = False) -> None
```

규칙:
- 60초마다 `GET /api/agents/feed`를 받아 `signature`를 만든다.
- 처음이면 실행. 직전 실행 뒤 `everyMin`이 지났으면 실행. 구간 등급이 하나라도 바뀌었거나 VOC 급증 구간이 새로 생겼으면 실행.
- 단, 직전 실행 뒤 `minGapMin`이 안 지났으면 건너뛴다 (등급이 경계에서 오르내릴 때 연속 실행 방지). 건너뛴 변화는 버리지 않고 `minGapMin`이 지나면 실행한다.
- VOC 급증 판단: 구간의 최근 1시간 VOC 건수가 평시의 `vocSpikeRatio`배를 넘고 `vocBadgeMin`건 이상 (값은 응답의 설정에서. 응답에 없으면 `agentFeed`에 추가해야 하므로 `blocked`로 끝낸다).
- 한 바퀴가 도는 중에는 새로 시작하지 않는다. 실패해도 감시는 계속한다.
- 서버가 `stale: true`면 실행하지 않고 사유를 로그에 남긴다.
- 감시 로그는 `runs/watch.log`에 한 줄씩 (시각, 판단, 사유).
- 현재 시각은 인자로 받는다 (`should_run`은 순수 함수).

테스트 `scripts/agents/tests/test_watch.py`: 처음, 29분(건너뜀), 30분(실행), 등급 변화(즉시 실행), 변화 후 3분 뒤 또 변화(건너뛰고 5분 뒤 실행), VOC 급증, `stale`.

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

- cron이나 서버 내부 타이머로 대신하지 마라. 이유: 상태 변화에 바로 반응해야 하고, 실행 여부 판단을 테스트할 수 있어야 한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
