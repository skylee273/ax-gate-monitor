---
id: P-004
title: 반복되는 문제 `usage-limit`를 지식 항목으로 만들기
status: applied
kind: 새 항목
key: usage-limit
item: 
created: 2026-12-15
decided_by: 사용자 (2026-12-15)
applied: 2026-12-15 지식 항목 K-011
---

## 근거 (로그에서 4번)
- 2026-12-15T07:18 [error] 사용량 한도로 서브에이전트 2개가 도중에 끊김 → 한도 초기화 뒤 이어서 실행
- 2026-12-15T07:29 [error] 턴이 끊김: rate_limit
- 2026-12-15T07:29 [error] 턴이 끊김: rate_limit
- 2026-12-15T08:31 [error] 예측 모델 개선 에이전트가 사용량 한도로 도중에 끊김 (unsold 재작성 중). 초기화 시각에 재개 예약

## 제안
- 상황 · 규칙 · 근거를 적은 지식 항목을 만들고, 읽어야 할 대상(audience)을 정한다.

## 결정
- (사용자 승인 대기)
