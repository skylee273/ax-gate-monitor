---
id: K-013
title: 문서와 다르게 했거나 문서에 없어 정한 것은 spec-deviation으로 남긴다
status: active
keys: spec-deviation
audience: step 작성, 작업, 검토
enforced_by: 문서, 검토 에이전트
created: 2026-12-16
---

## 상황
작업 에이전트가 지시대로 남긴 "문서와 다르게 함 · 문서에 없어 정함" 기록이 K-001(`spec-gap`, 가정한 입력이 없어 막힘)과 같은 키로 쌓였다. 그래서 정상적인 기록 21건이 실패가 반복된 것처럼 집계돼 장치 강화 제안(P-008)이 나왔다.

## 규칙
- 작업자는 step 문서와 다르게 구현했거나, 문서가 정하지 않아 직접 정한 것을 `log.py add --type deviation --key spec-deviation`으로 남기고 step summary에도 적는다.
- `spec-gap`은 step 문서가 가정한 파일 · 필드 · 입력이 실제로 없을 때만 쓴다 (K-001).
- 막힘 · 실패 · 검증하지 못한 것은 `spec-deviation`으로 남기지 않는다 (`spec-gap`, `--type error`, `--type note`를 쓴다). 이 키로 실제 문제를 남기면 반복 집계가 흐려진다.
- `spec-deviation`도 다른 키처럼 제안 집계에서 센다. 작업자 자기 기록을 집계에서 뺄지는 사용자 결정 대기다 (빼면 장치가 약해지는 쪽이라 승인 없이 바꾸지 않는다).
- step 작성자는 경계 처리(빈 값 · 0건, 날짜 · 자정 경계, 표본 부족, 일부만 들어온 자료)를 문서에 미리 정한다 (`.claude/commands/harness.md` 작성 규칙 8). 작업자가 정해야 하는 것이 줄면 이 기록도 준다.

## 근거
- 4-onepack-split: step 0~4에서 작업자가 남긴 문서와 다른 점 · 직접 정한 것 21건 (경계 처리가 대부분: 일부 접수 고객, 출국 전 고객, 자정 넘김, 빈 집단)
- 제안 P-008 (사용자 승인)
