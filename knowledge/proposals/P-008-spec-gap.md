---
id: P-008
title: K-001 `spec-gap`가 항목을 만든 뒤에도 반복 — 장치로 강화
status: applied
kind: 강화
key: spec-gap
item: K-001
created: 2026-12-16
decided_by: 사용자 (2026-12-16) 키 분리(작업자 기록은 spec-deviation) + step 작성 규칙에 경계 처리 추가
applied: 2026-12-16 K-013 신설(spec-deviation, 막힘 · 실패는 이 키로 남기지 않음), K-001 · review/README.md 갱신, harness.md 작성 규칙 8. 작업자 자기 기록을 집계에서 빼는 것은 승인 범위 밖이라 반영하지 않음 — 사용자가 "모두 세기"로 결정 (2026-12-16)
---

## 근거 (로그에서 21번)
- 2026-12-16T09:11 [deviation] 인도장별 표에서 '비율' 열을 뺐다: 서버 응답(occurrence.byGate)에 인도장별 비율이 없고, step 문서가 화면에서 비율을 다시 계산하지 말라고 한다. 서버는 이번 step에서 고칠 수 없다 — byGate에 splitRate를 더할지 사용자 확인 필요
- 2026-12-16T09:11 [deviation] dataCatalog.test.ts의 '분석 서버 API 경로가 서버 코드에 있다' 검사가 apps/server/src 바로 아래 파일만 읽어 onepack/routes.ts의 경로를 찾지 못했다. 하위 폴더까지 읽게 테스트를 고쳤다(검사 내용은 그대로)
- 2026-12-16T09:11 [deviation] OnePackRangeRow 타입을 서버 routes.ts에서 packages/shared/src/types.ts로 옮겼다(서버는 shared에서 import 후 다시 내보내기). step 문서에 없던 일 — 이전 검토에서 넘어온 것. 위험 경로라 step-reviewer 검토 필요
- 2026-12-16T09:11 [deviation] 문서에 없어 정한 것: 날짜 기본값은 스냅샷 시각의 오늘(days 목록은 기록 기준이라 첫 기록 전엔 오늘이 없음), 추이는 고른 날짜까지 14일, onepack-worse 문장은 방향을 뒤집어 양수로, 판정이 있어도 차이가 null이면 표본 부족 문장, 빌 수별 차이는 한 집단이라도 minSample 미만이면 '표본 부족', noKey는 0이면 숨기고 '서버가 가진 빌 전체 기준'을 적음, 시뮬레이터 각주는 snapshot.collector.mode가 mock일 때, 데모 모드(?fixture)에는 표본 없음(404 문구), 오늘 값은 화면을 연 시점 계산(자동 갱신 없음), 추가 함수 minText · bucketDiffText · bucketLabel · trendRange · pickDate · barPct, route.test.ts의 탭 목록 기대값 갱신
- 2026-12-16T09:11 [deviation] 지난 날짜의 '표본 부족' 문장 · 빌 수별 숨김은 현재 설정의 minSample을 쓴다. 지난 날짜의 verdict는 그날 기록할 때의 설정값으로 계산된 것이라, 설정을 바꾼 뒤에는 문장의 '집단별 최소 K명'이 그날 판정에 쓰인 값과 다를 수 있다(응답에 그날의 minSample이 없다)

## 제안
- 문서 규칙만으로는 막지 못했다. hook · 커밋 검사 · 테스트 중 하나로 올린다 (어디에 둘지는 review/README.md의 '장치별 담당' 표를 따른다).

## 결정
- (사용자 승인 대기)
