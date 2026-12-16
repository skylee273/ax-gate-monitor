---
id: K-003
title: 권한 규칙은 틀려도 조용히 무시된다 — 실제 실행으로 확인한다
status: active
keys: permission-rule-silent
audience: 작업, 검토
enforced_by: 테스트
created: 2026-12-14
---

## 상황
에이전트 실행기에 준 쓰기 권한 규칙 `Write(경로)`가 먹지 않아 첫 실제 실행이 실패했다. 형식 오류는 나지 않았다.

## 규칙
- 파일 쓰기 권한 규칙은 `Edit(경로)`로 쓴다 (`Write(경로)`는 경로 검사에 쓰이지 않는다).
- 권한 · hook · gate 규칙을 고치면 그 규칙이 실제로 걸리는 입력을 넣어 확인한다. `scripts/review/test_review.py`의 '실제 설정의 gate가 구역을 잡는다' 테스트가 이 규칙의 예다.

## 근거
- 3-agent-pipeline step 12: 실제 실행 1회차 실패 → `Edit(<작업 폴더>/out/**)`로 수정 후 2 · 3회차 통과
