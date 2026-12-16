---
id: P-009
title: K-005 `threshold-lowered`가 항목을 만든 뒤에도 반복 — 장치로 강화
status: rejected
kind: 강화
key: threshold-lowered
item: K-005
created: 2026-12-16
decided_by: 사용자 (2026-12-16) 장치 그대로. step 0의 1건 고객 비율 기준 재정의와 시뮬레이터 묶음 크기 유지를 승인
---

## 근거 (로그에서 2번)
- 2026-12-15T08:42 [error] backtest 2차 실행: 도착 WAPE 기본 시드 22.0% · 20개 시드 평균 23.3%로 합격선 20% 초과(수령 14.3% · 15.1%는 통과). 합격선 · 판정 함수는 바꾸지 않고 결과를 그대로 기록, step 8은 error 유지
- 2026-12-16T07:34 [deviation] 검토에서 발견: threshold-lowered

## 제안
- 문서 규칙만으로는 막지 못했다. hook · 커밋 검사 · 테스트 중 하나로 올린다 (어디에 둘지는 review/README.md의 '장치별 담당' 표를 따른다).

## 결정
- (사용자 승인 대기)
