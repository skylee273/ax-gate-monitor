---
id: K-005
title: 합격선에 못 미치면 합격선을 낮추지 않고 결과를 그대로 기록한다
status: active
keys: threshold-lowered, gate-change
audience: 작업, 검토
enforced_by: hook, 커밋 검사
created: 2026-12-14
---

## 상황
예측 정확도 검증에서 도착 예측 오차가 27.6%로 한계 20%를 넘었다.

## 규칙
- 합격선 · 기준값은 `review/config.json`의 gate가 지킨다. 바꾸려면 사람 승인이 필요하다.
- 못 미치면 step을 error로 끝내고 수치를 그대로 보고한다. 개선은 별도 작업으로 한다.

## 근거
- 0-forecast-engine step 8: 도착 27.6% / 수령 18.3% → error로 기록, 한계는 그대로, 모델 개선 작업을 따로 시작
