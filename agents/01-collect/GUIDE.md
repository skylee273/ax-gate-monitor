# ① 수집·정제 — 지침서

**구현: 스크립트** (판단 없음). 수집과 처리상태 판별은 분석 서버(TypeScript)가 한다. 이 단계의 `.py`는 서버에서 결과를 받아 에이전트별 입력 파일로 나누는 일만 한다.

## 하는 일
1. 분석 서버의 `GET /api/agents/feed`를 한 번 호출해 **같은 시점의** 자료를 받는다. 여러 번 나누어 호출하지 않는다 (시점이 어긋난다).
2. 이번 실행의 `shared/context.json`을 만든다: 실행 id, 기준 시각, 구간 목록 · SLA · 등급 경계, 목표 대기시간.
3. 빌 요약과 가린 VOC를 `01-collect/out/`에 쓴다.

## 입력
- 분석 서버 `GET /api/agents/feed`

## 출력
- `shared/context.json`
- `01-collect/out/bills.summary.json` — 단계 · 구간별 건수 (빌번호 없음)
- `01-collect/out/voc.masked.json` — `[{ id, receivedAt, channel, type, text }]`. `text`는 가린 본문

## 반드시 지킬 것
- VOC 원문, 빌번호, 고객 식별 값을 어떤 출력 파일에도 쓰지 않는다. 가리기는 서버(`apps/server/src/mask.ts`)가 한 결과만 쓴다.
- VOC의 `id`는 원래 VOC 번호가 아니라 이번 실행 안에서만 쓰는 순번(`v001` …)으로 바꾼다.
- 서버가 수집 지연(`stale`) 상태면 `context.json`에 `stale: true`를 적는다. 이후 에이전트가 이를 보고 판단한다.
- 서버에 연결하지 못하면 이번 바퀴를 실패로 끝낸다. 예전 파일로 대신하지 않는다.
