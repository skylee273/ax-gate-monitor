---
id: K-008
title: 권한 우회 실행은 하지 않는다
status: active
keys: bypass-permissions
audience: 작업, 장치 설계
enforced_by: 문서
created: 2026-12-14
---

## 상황
하네스 실행기(`scripts/execute.py`)는 `claude -p --dangerously-skip-permissions`로 step을 돌린다. 이 세션에서는 그 실행이 거부됐다.

## 규칙
- 거부된 권한 우회를 다른 길로 다시 시도하지 않는다.
- step은 서브에이전트로 실행하고, 실제 Claude 실행이 필요하면 읽기 · 쓰기 범위를 작업 폴더로 좁힌 실행기(`ClaudeRunner`)를 쓴다.

## 근거
- 이번 세션: 36개 step을 서브에이전트로 실행
- 실행기를 바꿀지는 제안 P-001에 있다
