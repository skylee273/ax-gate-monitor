---
id: K-002
title: 검증이 값이 비어 있어도 통과하면 검증이 아니다
status: active
keys: hollow-pass
audience: step 작성, 작업, 검토
enforced_by: 문서, 검토 에이전트
created: 2026-12-14
---

## 상황
배포 확인 스크립트가 수집이 한 건도 안 된 상태에서도 통과했다.

## 규칙
- 확인 스크립트 · 테스트는 '응답이 왔다'가 아니라 '기대한 값이 들어 있다'(건수 > 0, 필드 존재)를 단언한다.
- AC 명령이 통과했을 때 무엇이 증명되는지 step 문서에 한 줄로 적는다.

## 근거
- 2-reliability: `scripts/smoke.sh`가 빈 통과 → 수집 건수 확인 추가
