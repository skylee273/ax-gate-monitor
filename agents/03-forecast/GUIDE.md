# ③ 예측 — 지침서

**구현: 스크립트** (판단 없음). 예측 계산은 분석 서버의 `forecast` 모듈이 한다. ④ VOC 분류와 **동시에** 실행한다 (서로의 결과를 쓰지 않는다).

## 하는 일
- 인도장별 앞으로 3시간(30분 단위) 예측과 다음 날 예측을 파일로 쓴다.

## 출력
- `03-forecast/out/forecast.json`
  - 인도장별: 현재 창구 수 · 처리량, 구간별 `arrivals, pickups, backlog, waitMin, requiredCounters, level`
  - 가장 대기가 긴 구간(`peak`), 수요가 큰 편(`drivers`: 편명 · 출발 시각 · 건수 · 지연 여부)
  - `leadSource`(선행시간 출처), `flightsMissing`, 최근 정확도(`accuracy`)

## 반드시 지킬 것
- 서버가 예측을 만들지 못했으면 `{ "available": false, "reason": "..." }`만 쓴다. 이 경우 ⑤는 예측 없이 진행한다.
- 예측은 추정이다. `leadSource`와 `accuracy`를 빼지 않는다 (⑤와 ⑥이 확신 정도를 정할 때 쓴다).
