---
id: K-004
title: 무거운 검사를 Stop hook에 두면 진행 중인 작업과 부딪힌다
status: active
keys: heavy-stop-hook
audience: 장치 설계, 검토
enforced_by: 커밋 검사, 테스트
created: 2026-12-14
---

## 상황
Stop hook이 매번 타입 검사 · 빌드 · 테스트를 돌려서, 병렬 작업자가 테스트를 먼저 쓰고 구현하는 중(빨간 상태)일 때마다 실패를 보고했다.

## 규칙
- 전체 검사는 산출물이 만들어지는 시점(커밋)에만 돌린다 — `scripts/review/precommit.py`.
- Stop hook에는 검사를 두지 않는다. `test_settings_hooks_point_to_existing_scripts`가 이를 지킨다.

## 근거
- 이번 세션: 병렬 작업 중 Stop hook 실패가 반복됨 → 커밋 검사로 이동
