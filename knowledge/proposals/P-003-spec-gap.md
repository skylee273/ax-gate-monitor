---
id: P-003
title: K-001 `spec-gap`가 항목을 만든 뒤에도 반복 — 장치로 강화
status: applied
kind: 강화
key: spec-gap
item: K-001
created: 2026-12-15
decided_by: 사용자 (2026-12-15)
applied: 2026-12-15 scripts/review/check_steps.py를 커밋 검사에 연결, harness 작성 규칙 3번에 추가, K-001 갱신
---

## 근거 (로그에서 2번)
- 2026-12-15T08:42 [deviation] step 3 · 8 문서와 다르게 구현: 도착 예측을 중앙값 합산에서 같은 시각대 처리시간 분포 + 보세운송 차 단위 계산으로, 미판매 물량을 평시 판매 속도 배분으로 바꿈(ADR-004 갱신). 평시 운항 정보가 없으면 미판매 물량을 더하지 않음
- 2026-12-15T08:47 [deviation] 검토에서 발견: spec-gap

## 제안
- 문서 규칙만으로는 막지 못했다. hook · 커밋 검사 · 테스트 중 하나로 올린다 (어디에 둘지는 review/README.md의 '장치별 담당' 표를 따른다).

## 결정
- (사용자 승인 대기)
