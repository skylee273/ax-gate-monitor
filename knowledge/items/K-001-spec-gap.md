---
id: K-001
title: step 문서가 가정한 입력이 실제로 없으면 작업이 막힌다
status: active
keys: spec-gap
audience: step 작성, 검토
enforced_by: 커밋 검사 (scripts/review/check_steps.py), 문서
created: 2026-12-14
---

## 상황
step 문서가 '이미 있다'고 가정한 파일 · 필드가 실제로는 없어서 step이 blocked로 끝났다.

## 규칙
- step 문서의 '읽어야 할 파일'에 적은 파일과, 작업이 기대는 필드는 문서를 쓸 때 실제로 있는지 확인한다.
- 다른 phase의 산출물에 기대면 그 phase · step 번호를 적고, 실행 순서를 `phases/index.json` 순서와 맞춘다.
- 없는 것을 발견한 step은 추측으로 만들지 말고 blocked로 끝낸다 (이번에도 그렇게 해서 잘못된 구현을 피했다).

- pending step의 "읽어야 할 파일"은 커밋할 때 `scripts/review/check_steps.py`가 확인한다 (제안 P-003으로 강화).
- 구현이 step 문서와 달라지면 `log.py add --type deviation --key spec-gap`으로 남기고 step의 summary에 이유를 적는다. 이 부분은 장치가 아니라 검토 에이전트가 본다.

## 근거
- 3-agent-pipeline step 11: 피드에 VOC 급증 값이 없어 blocked → step 1에 `context.vocBadgeMin/vocSpikeRatio`, `clusters[].voc.{count1h, baseline}` 추가로 해결
- 3-agent-pipeline step 1: `mask.ts`가 없어 blocked → 2-reliability step 2를 먼저 실행
