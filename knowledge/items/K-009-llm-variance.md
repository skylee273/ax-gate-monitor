---
id: K-009
title: 같은 입력에도 VOC 심각도 분류가 실행마다 달라진다
status: observing
keys: llm-variance
audience: 작업, 검토
enforced_by: 없음
created: 2026-12-14
---

## 상황
실제 Claude로 파이프라인을 세 번 돌렸을 때 VOC 심각도 분류가 실행마다 크게 달랐다.

## 규칙
아직 규칙으로 정하지 않았다 (관찰 중). 한 번의 실행 결과를 정답처럼 테스트에 고정하지 않는다는 것만 지킨다.

## 근거
- 3-agent-pipeline step 12 실제 실행 2 · 3회차 비교. 표본이 3회뿐이라 변동 폭은 측정하지 못했다.
