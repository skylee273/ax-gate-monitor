---
id: K-015
title: 하위 에이전트가 위험 경로를 건드리면 조정자가 검토를 대신 끝낸다
status: active
keys: review-missing
audience: step 작성, 작업, 검토
enforced_by: 커밋 검사 (review-missing 경고), 문서
created: 2026-12-16
---

## 상황
step을 하위 에이전트로 돌리면 그 에이전트는 step-reviewer를 부를 도구가 없어, 위험 경로(packages/shared 등)를 건드려도 검토 없이 끝난다. 또 검토를 했어도 `log.py review --files`에 위험 파일을 일부만 적어 커밋 때 review-missing 경고가 났다.

## 규칙
- 하위 에이전트는 위험 경로를 건드렸으면 보고에 그 파일 목록을 분명히 적고, 커밋하지 않는다.
- 조정자(호출한 쪽)가 커밋 전에 `python3 scripts/review/prepare.py` → step-reviewer → `log.py review`를 실행한다.
- `log.py review --files`에는 prepare.py가 낸 위험 파일을 빠짐없이 적는다 (일부만 적으면 커밋 검사가 경고한다).
- 병렬 작업 폴더(worktree)의 결과를 합칠 때도 합친 뒤 다시 prepare.py로 대상 파일을 확인한다.

## 근거
- 2026-12-15 b76860f, 2026-12-16 6b51577: --files 누락으로 review-missing 경고 → 보충 기록
- 9-flow-analysis step 0·3·4: 하위 에이전트 '검토 미실시' 기록 → 조정자가 step-reviewer 실행 후 커밋
- 제안 P-012 (사용자 승인 2026-12-16)
