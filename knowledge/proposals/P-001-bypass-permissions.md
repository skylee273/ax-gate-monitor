---
id: P-001
title: 하네스 실행기의 권한 우회 실행을 범위를 좁힌 실행으로 바꾸기
status: applied
kind: 강화
key: bypass-permissions
item: K-008
created: 2026-12-14
decided_by: 사용자 (2026-12-15)
applied: 2026-12-15 scripts/execute.py가 허용 도구 목록으로 실행, 테스트로 고정. 실제 step 실행은 미확인
---

## 근거
- `scripts/execute.py` 239행이 `claude -p --dangerously-skip-permissions`로 step을 실행한다.
- 이 세션에서는 그 실행이 거부돼 36개 step을 모두 서브에이전트로 돌렸다. 즉 실행기가 문서대로 쓰이지 못했다.
- 권한을 건너뛴 실행에서는 `.claude/settings.json`의 묻기(기준값 변경 승인)가 어떻게 동작하는지 확인하지 못했다.

## 제안
- `execute.py`가 `--dangerously-skip-permissions` 대신 허용 도구 · 경로를 명시해 실행하게 바꾼다 (`scripts/agents/run_pipeline.py`의 `ClaudeRunner` 방식).
- 바꾸지 않는다면: 사용자 PC에서만 쓰는 실행기로 두고, README에 "이 실행에서는 묻기 장치가 보장되지 않는다"고 적는다.

## 결정
- (사용자 승인 대기)
