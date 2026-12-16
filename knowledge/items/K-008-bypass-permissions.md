---
id: K-008
title: 권한 우회 실행은 하지 않는다
status: active
keys: bypass-permissions
audience: 작업, 장치 설계
enforced_by: 테스트 (scripts/test_execute.py), 문서
created: 2026-12-14
---

## 상황
하네스 실행기(`scripts/execute.py`)는 예전에 권한 검사를 모두 건너뛰는 옵션으로 step을 돌렸고, 이 세션에서는 그 실행이 거부됐다. 지금은 허용 도구 목록(`STEP_ALLOWED_TOOLS`)과 `--permission-prompts none`으로 돌린다 (제안 P-001). 새 방식은 기능 테스트(`harness-tests/results/20261215-full`)에서 실제 step 14개로 확인했다 — 허용 목록 밖 명령(파이프로 묶은 명령, heredoc 쓰기)은 거절되고 step은 끝까지 갔다.

## 규칙
- 거부된 권한 우회를 다른 길로 다시 시도하지 않는다.
- 실행기의 허용 도구 목록을 넓히는 것은 사람이 정한다. 목록에 없어 거절된 일은 step을 blocked로 끝낸다.
- 실행기를 쓸 수 없으면 step은 서브에이전트로 실행하고, 실제 Claude 실행이 필요하면 읽기 · 쓰기 범위를 작업 폴더로 좁힌 실행기(`ClaudeRunner`)를 쓴다.

## 근거
- 이번 세션: 36개 step을 서브에이전트로 실행
- 제안 P-001 승인 (2026-12-15): `scripts/execute.py`가 권한 우회 대신 허용 도구 목록으로 실행한다. 이 방식의 실제 step 실행은 아직 확인하지 못했다
