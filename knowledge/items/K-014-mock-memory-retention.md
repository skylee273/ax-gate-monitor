---
id: K-014
title: 시뮬레이터가 만든 날은 어제·오늘·내일만 메모리에 둔다
status: active
keys: mock-memory-retention
audience: step 작성, 작업, 검토
enforced_by: 테스트 (apps/mock-gateway), 문서
created: 2026-12-16
---

## 상황
여러 날 시뮬레이션(최대 14일 · 1,440배)에서 Mock Gateway가 만든 날을 모두 메모리에 두자 하루 약 19MB씩 쌓여, 최대 설정에서 2.4GB까지 늘 수 있었다.

## 규칙
- Mock Gateway는 만든 날 중 어제 · 오늘 · 내일만 보관한다. 더 오래된 날은 버린다.
- 버린 범위를 요청하면 조용히 빈 값을 주지 말고 400(`SIM_RANGE_DISCARDED`)으로 거절한다. 화면은 이 코드를 알아보고 안내한다.
- 시뮬레이터에 보관 기간 · 생성량을 늘리는 step은 하루 메모리 사용량을 실측해 문서에 적고, 보관 한도를 테스트로 확인한다.

## 근거
- 7-sim-week step 1 검토: 14일 보관 설계 → 하루 약 19MB 실측 후 3일 보관으로 바꿈 (9cd2b45)
- 제안 P-010 (사용자 승인 2026-12-16)
