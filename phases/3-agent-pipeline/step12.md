# Step 12: live-smoke

**실제 에이전트로 한 바퀴 확인**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/scripts/agents/run_pipeline.py`
- `/scripts/agents/watch.py`
- `/scripts/agents/workdir.py`
- `/README.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

시뮬레이터(Mock Gateway)와 분석 서버를 띄우고, 실제 Claude 에이전트로 파이프라인을 한 바퀴 돌려 확인한다.

1. `scripts/agents/smoke_live.sh`:
   - Mock Gateway와 서버를 `SIM_SPEED=10 POLL_INTERVAL_SEC=10`으로 띄우고 `/api/health`가 `snapshot: true`가 되기를 최대 120초 기다린다.
   - `python3 scripts/agents/run_pipeline.py --server http://localhost:4000 --no-publish`를 한 번 실행한다.
   - 확인: 실행 폴더에 `04-voc-classify/out/voc.classified.json`, `05-root-cause/out/analysis.json`, `06-verify-report/out/{facts,verdict,report}.json`이 있고 모두 `check_output`을 통과한다. `pipeline.log`에 6개 에이전트의 시작 · 완료가 있다. 접근 점검(`audit`)에 문제가 없다.
   - 띄운 프로세스를 정리한다. 실패하면 `pipeline.log` 마지막 30줄을 출력하고 종료 코드 1.

2. Claude 인증이 없어 `claude -p`가 실패하면 이 step은 `blocked`로 끝낸다 (사유: 인증 필요).

3. 실행 결과를 바탕으로 `agents/README.md` 끝에 "실행 방법" 절을 추가한다: 한 바퀴 실행, 감시 실행, 로그 위치, 실패했을 때 보는 곳. `README.md`(루트)의 구조 표에 `agents/` · `scripts/agents/` 한 줄씩 추가한다.

4. skill의 지시가 모호해 재실행이 반복되면(로그의 재실행 횟수) 해당 `SKILL.md`를 고친다. 고친 내용은 step summary에 적는다.

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
bash scripts/agents/smoke_live.sh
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

- 확인을 통과시키려고 형식 검사나 수치 대조를 느슨하게 바꾸지 마라. 이유: 검사가 걸러 내는 것이 이 파이프라인의 안전장치다. 통과하지 못하면 skill의 지시를 고친다
- 실행 폴더(`runs/`)를 커밋하지 마라. 이유: 가린 본문이라도 운영 VOC가 저장소에 남으면 안 된다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
