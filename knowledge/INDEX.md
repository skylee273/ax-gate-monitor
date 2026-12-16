# 지식 목록

자동 생성 파일이다 (`python3 scripts/review/knowledge.py index`). 직접 고치지 않는다.

## 지금 지켜야 하는 항목

| ID | 제목 | 대상 | 지키는 장치 | 키 |
|---|---|---|---|---|
| [K-001](items/K-001-spec-gap.md) | step 문서가 가정한 입력이 실제로 없으면 작업이 막힌다 | step 작성, 검토 | 커밋 검사 (scripts/review/check_steps.py), 문서 | spec-gap |
| [K-002](items/K-002-hollow-pass.md) | 검증이 값이 비어 있어도 통과하면 검증이 아니다 | step 작성, 작업, 검토 | 문서, 검토 에이전트 | hollow-pass |
| [K-003](items/K-003-permission-rule-silent.md) | 권한 규칙은 틀려도 조용히 무시된다 — 실제 실행으로 확인한다 | 작업, 검토 | 테스트 | permission-rule-silent |
| [K-004](items/K-004-heavy-stop-hook.md) | 무거운 검사를 Stop hook에 두면 진행 중인 작업과 부딪힌다 | 장치 설계, 검토 | 커밋 검사, 테스트 | heavy-stop-hook |
| [K-005](items/K-005-threshold-lowered.md) | 합격선에 못 미치면 합격선을 낮추지 않고 결과를 그대로 기록한다 | 작업, 검토 | hook, 커밋 검사 | threshold-lowered, gate-change |
| [K-006](items/K-006-empty-env.md) | 빈 환경변수는 '없음'으로 다룬다 | 작업, 검토 | 문서 | empty-env |
| [K-007](items/K-007-checker-generator-mismatch.md) | 검사기와 생성 규칙은 같은 예제로 맞춰 본다 | step 작성, 작업 | 테스트 | checker-generator-mismatch |
| [K-008](items/K-008-bypass-permissions.md) | 권한 우회 실행은 하지 않는다 | 작업, 장치 설계 | 테스트 (scripts/test_execute.py), 문서 | bypass-permissions |
| [K-010](items/K-010-guard-false-positive.md) | 차단 장치는 명령 문자열 전체를 본다 — 위험 명령을 글자로만 담아도 막힌다 | 작업, 장치 설계 | 테스트 | guard-false-positive |
| [K-011](items/K-011-usage-limit.md) | 사용량 한도로 끊긴 작업은 새로 시작하지 말고 이어서 한다 | 작업, 장치 설계 | 설정, hook | usage-limit |
| [K-012](items/K-012-danger-rm.md) | 임시 파일은 scratchpad에 두고 통째로 지우지 않는다 | 작업 | hook (scripts/review/hooks.py pre-bash), 문서 | danger-rm |
| [K-013](items/K-013-spec-deviation.md) | 문서와 다르게 했거나 문서에 없어 정한 것은 spec-deviation으로 남긴다 | step 작성, 작업, 검토 | 문서, 검토 에이전트 | spec-deviation |
| [K-014](items/K-014-mock-memory-retention.md) | 시뮬레이터가 만든 날은 어제·오늘·내일만 메모리에 둔다 | step 작성, 작업, 검토 | 테스트 (apps/mock-gateway), 문서 | mock-memory-retention |
| [K-015](items/K-015-review-missing.md) | 하위 에이전트가 위험 경로를 건드리면 조정자가 검토를 대신 끝낸다 | step 작성, 작업, 검토 | 커밋 검사 (review-missing 경고), 문서 | review-missing |
| [K-016](items/K-016-estimate-wording.md) | 상관 · 연관을 보여 줄 때는 방향을 나누고 추정 · 인과 아님을 붙인다 | step 작성, 작업, 검토 | 검토 에이전트, 문서 | estimate-wording |

## 관찰 중 · 폐기

- [K-009](items/K-009-llm-variance.md) 같은 입력에도 VOC 심각도 분류가 실행마다 달라진다 — observing

## 제안 (승인 대기)

- 없음

## 제안 (결정됨)

- [P-001](proposals/P-001-bypass-permissions.md) 하네스 실행기의 권한 우회 실행을 범위를 좁힌 실행으로 바꾸기 — applied
- [P-002](proposals/P-002-guard-false-positive.md) 반복되는 문제 `guard-false-positive`를 지식 항목으로 만들기 — applied
- [P-003](proposals/P-003-spec-gap.md) K-001 `spec-gap`가 항목을 만든 뒤에도 반복 — 장치로 강화 — applied
- [P-004](proposals/P-004-usage-limit.md) 반복되는 문제 `usage-limit`를 지식 항목으로 만들기 — applied
- [P-005](proposals/P-005-check-fail.md) 반복되는 문제 `check-fail`를 지식 항목으로 만들기 — rejected
- [P-006](proposals/P-006-danger-rm.md) 반복되는 문제 `danger-rm`를 지식 항목으로 만들기 — applied
- [P-007](proposals/P-007-hollow-pass.md) K-002 `hollow-pass`가 항목을 만든 뒤에도 반복 — 장치로 강화 — applied
- [P-008](proposals/P-008-spec-gap.md) K-001 `spec-gap`가 항목을 만든 뒤에도 반복 — 장치로 강화 — applied
- [P-009](proposals/P-009-threshold-lowered.md) K-005 `threshold-lowered`가 항목을 만든 뒤에도 반복 — 장치로 강화 — rejected
- [P-010](proposals/P-010-mock-memory-retention.md) 반복되는 문제 `mock-memory-retention`를 지식 항목으로 만들기 — applied
- [P-011](proposals/P-011-gate-change.md) K-005 `gate-change`가 항목을 만든 뒤에도 반복 — 장치로 강화 — rejected
- [P-012](proposals/P-012-review-missing.md) 반복되는 문제 `review-missing`를 지식 항목으로 만들기 — applied
- [P-013](proposals/P-013-estimate-wording.md) 반복되는 문제 `estimate-wording`를 지식 항목으로 만들기 — applied
