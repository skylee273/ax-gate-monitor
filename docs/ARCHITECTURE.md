# 아키텍처

## 디렉토리 구조
```
packages/shared/src/      # 서버·웹 공용: 타입(types.ts), 코드표(codes.ts), 처리상태 규칙(process.ts),
                          # 도면 구간(clusters.ts), 등급·기본 설정(levels.ts), 시각(time.ts)
apps/mock-gateway/src/    # Gateway 규격대로 응답하는 시뮬레이터 (sim.ts 생성, main.ts HTTP)
apps/server/src/          # 분석 서버
├── gateway.ts            #   Gateway 클라이언트 (증분 · 키셋 페이지, 시뮬레이터 전용 /_sim/info · /_sim/config)
├── store.ts              #   BillStore: 빌별 구간 타임라인
├── engine.ts             #   수집 주기 · 스냅샷 재계산 · SSE 발행
├── aggregate.ts          #   스냅샷 집계 (순수 함수)
├── profile.ts signals.ts #   평시 프로필, 원인 신호
├── voc.ts insight.ts     #   VOC 매핑, AI/규칙 인사이트
├── settings.ts           #   설정 저장 (apps/server/data/settings.json)
├── guard.ts              #   설정 변경 보호: 관리 토큰 확인, 설정 · 인사이트 새로 만들기 · /api/meta 라우트
├── forecast/             #   예측: arrival.ts pickup.ts unsold.ts queue.ts nextday.ts index.ts, 정확도 accuracy.ts (순수 함수)
├── history.ts mask.ts    #   이력 저장, 개인정보 가리기
├── health.ts             #   수집 이상 판정 (순수 함수, 기준: 수집 주기의 3배)
├── agentFeed.ts          #   에이전트 파이프라인용 자료 (순수 함수), GET /api/agents/feed
├── agentResult.ts        #   에이전트 결과 받기: 형식 검사 · 화면용 변환 · 신선도 (순수 함수), POST /api/agents/result 라우트
├── summary.ts            #   일일 요약: 이력 → 하루 집계 (순수 함수), /api/summary 라우트
├── onepack/              #   원패킹 분할 분석: split.ts(고객 묶음 · 회차) analysis.ts(비교 · 발생 현황 · 작업량 추정) — 순수 함수, routes.ts(/api/onepack 라우트)
├── simRoutes.ts          #   더미 데이터 설정 전달: GET · PUT /api/sim/config (mock 모드만, PUT은 관리 토큰 · 이력 sim-change · 수집 초기화)
├── static.ts             #   웹 빌드 결과 서빙 (배포용): 경로 탈출 차단 · Content-Type, `/api` 외에는 index.html
└── main.ts               #   Fastify 라우트
apps/web/src/             # 대시보드
├── App.tsx api.ts        #   화면 전환, 스냅샷 구독(SSE)
├── components/           #   화면 조각
├── views/                #   관제 외 화면 (인도장 예측, 다음 날 계획, 일일 요약)
├── theme.ts styles.css   #   디자인 토큰, 스타일
└── dev/fixture.ts        #   서버 없이 보는 데모 데이터
agents/                   # 운영 분석 에이전트 파이프라인 정의
├── pipeline.json         #   순서 · 병렬 · 입출력 (기준 문서)
├── README.md             #   흐름, 누가 무엇을 보는가
├── shared/               #   모든 에이전트가 읽는 자료 (용어, 구간)
└── 0N-*/GUIDE.md         #   에이전트별 지침서
.claude/skills/           # 판단이 필요한 에이전트 기능 (voc-classify, root-cause, claim-verify, report-write)
phases/                   # 하네스 작업 단위
scripts/                  # 하네스 실행기, 검증 스크립트 (backtest.ts 예측 검증, smoke.sh 배포 묶음 확인)
└── agents/               #   정답이 정해진 에이전트 기능과 실행기 (Python 표준 라이브러리)
runs/                     # 에이전트 실행 폴더 (커밋하지 않음)
docs/                     # 기획 · 규칙 · API 규격 · 배포(deploy.md)
Dockerfile .dockerignore  # 사내망 배포 이미지 (서버 + 웹 빌드 결과)
```

## 패턴
- **수집 → 스토어 → 순수 계산 → 스냅샷**. 계산 함수는 스토어와 설정, 현재 시각을 받아 값을 돌려준다. HTTP · 파일 · 타이머는 `engine.ts`와 `main.ts`에만 있다.
- **스냅샷 하나로 화면 전체를 그린다.** 웹은 `/api/stream`(SSE)의 `Snapshot`을 받아 그대로 표시하고 계산하지 않는다. 화면 표시용 가공은 `apps/web/src/format.ts` 같은 순수 함수에 둔다.
- **가정은 교체 가능하게.** 실제 테이블을 받기 전의 추정(처리상태 판별, 판매형태, 평시 기준, 선행시간 분포)은 한 모듈 안에 가두고 인터페이스로 분리한다.

## 데이터 흐름
```
Gateway(실제 or Mock) ──60초 증분──▶ engine.poll ──▶ BillStore · VOC · 운항정보
                                                        │
                        평시 기준(baseline) ────────────┤
                                                        ▼
                              aggregate(현재) + forecast(예측) ──▶ Snapshot ──SSE──▶ 웹
                                                        │
                                                        └──▶ history(파일) ──▶ 정확도 · 일일 요약
```

## 예측 계산
1. `arrival`: 진행 중인 빌의 남은 단계마다 평시 같은 시각대 처리시간 분포를 더해 인도장 도착을 구간별 기댓값으로 추정. 통물 → 인도장 보세운송은 차 단위(도착 묶음에서 추정한 배차 간격 · 마감 · 적재 한도)
2. `pickup`: 출국 시각 − 선행시간 분포로 고객이 찾으러 오는 시각 추정 (운항 변경 반영)
3. `queue`: 시간대별 수요 ÷ (창구 수 × 창구당 처리량) → 예상 대기시간, 목표 대기시간을 지키는 필요 창구 수
4. `nextday`: 다음 날 운항편 × 편당 평시 물량 + 이미 팔린 빌
5. `unsold`: 당일 예측 범위 안에 새로 팔릴 빌 (평시 같은 시각대 판매 속도를 당일 운항편에 평시 판매 시점 비율로 나눔). 도착은 1의 흐름 계산에 넣고(`inflow`), 수령은 2와 같은 규칙으로 더함

- 보세운송 배차: 간격은 평시 중앙값, 당일 최근 간격이 평시의 1.5배 이상(또는 그 역수 이하)이면 당일 간격. 직전 차의 마감 전에 들어온 빌이 남아 있으면 그 차의 적재량을 한도로 건다. 근거는 `ArrivalForecast.dispatch`와 `Forecast.caveats`에 남는다.
- 선행시간 분포의 구간 몫은 구간 가운데 값으로 본다 (`leadMinOfBin`).
- 선행시간 분포는 인도 시각에서 구하되, 물건을 기다린 고객은 "적어도 이만큼 일찍 왔다"로만 센다 (절단 표본).
- 정확도 검증: `npm run backtest` (`scripts/backtest.ts`, 시뮬레이터 정답과 비교). `--seeds N`으로 여러 시드 평균 · 성분별 오차 · 다른 단위 참고값. 결과는 `docs/plan.md`.

## 상태 관리
- 서버: 메모리(BillStore, 최근 26시간) + 파일(설정, 이력). 재시작하면 Gateway에서 당일분을 다시 받는다.
- 첫 수집 시작점: `BACKFILL_FROM`, 없으면 mock 모드는 시뮬레이터 날짜(`/_sim/info`의 `day`) 06:00, 실제 Gateway 모드는 실제 오늘 06:00.
- 더미 데이터 설정 적용(`PUT /api/sim/config`): Mock Gateway가 하루를 다시 만들면 서버는 이력에 `sim-change`를 남기고 `engine.resetForSim()`으로
  수집 타이머를 멈춘 뒤(진행 중인 수집은 끝난 뒤) 받은 자료 · 커서 · 기준선 · 운항 정보 · 예측 모델 · 정확도 · 정체 단계 · 인사이트 · 에이전트 결과 · 이력 칸 상태를 비우고 처음부터 다시 받는다.
  mock 모드는 수집 주기마다 `/_sim/info`의 세대(`generation` · `appliedAt`)를 보고, 서버를 거치지 않은 적용이나 Mock Gateway 재기동도 같은 방식으로 비운다. 상태는 스냅샷 `collector.sim`.
- 빨리 감기(mock 모드만, `apps/server/src/simClock.ts`): 실제 수집 간격 = `max(250ms, min(pollMs, 5분 ÷ speed))` (시작 기준, tick이 더 오래 걸리면 끝나자마자 · 겹치지 않게). 수집 사이 시각은 `asOf + 경과 × speed`(기간 끝에서 멈춤), 수집 지연(stale)은 실제 수집 간격(또는 직전 tick 시간) 기준, 운항 정보 재수신 주기는 시뮬레이터 시각 기준.
  날이 바뀌어도(같은 세대) 받은 자료는 이어 가고 평시 기준선만 새 날 06:00부터 다시 받는다. Mock Gateway가 버린 날 범위라고 400 `code: SIM_RANGE_DISCARDED`를 주면(서버가 하루 넘게 멈췄다 — 문장이 아니라 코드로 판단) 비우고 진행 중인 날 06:00부터 다시 받는다(`BACKFILL_FROM`은 쓰지 않는다).
  실제 Gateway 모드는 간격 = `POLL_INTERVAL_SEC`(끝난 뒤), 시계 1배 그대로.
- 웹: 서버 스냅샷은 `useSnapshot` 하나로 구독. 화면 상태(선택 구간, 열린 화면)는 `useState`와 URL 해시.

## 에이전트 파이프라인
```
① 수집·정제 ─▶ ② 정체 판정 ─┬─▶ ③ 예측 ──────┬─▶ ⑤ 원인 분석 ─▶ ⑥ 검증·보고 ─▶ 서버(POST /api/agents/result) ─▶ 화면
                            └─▶ ④ VOC 분류 ──┘
```
- ①②③은 계산이 정해진 단계다. 계산은 분석 서버가 하고, Python 스크립트는 `GET /api/agents/feed` 결과를 에이전트별 파일로 나눈다.
- ④⑤와 ⑥의 문구 검증 · 보고 문장은 판단이 필요해 Claude 에이전트가 skill로 실행한다. ⑥의 수치 대조와 발행은 스크립트다.
- 각 에이전트는 자기 작업 폴더(`runs/{run-id}/{에이전트}/in`)에 복사된 파일만 본다. 접근 규칙은 `agents/README.md`와 `pipeline.json`의 `reads`.
- 30분마다, 그리고 구간 등급이 바뀌거나 VOC가 급증하면 바로 한 바퀴 돈다.
- 서버는 받은 결과를 스냅샷의 `insight`(출처 `agents`)로 내보낸다. 문장은 고치지 않는다. 받은 지 45분이 넘었거나 기준 시각이 45분보다 오래되면 버리고 기존 방식(직접 AI 호출 또는 규칙 기반)으로 돌아간다. 화면은 "에이전트 분석 · 15:32"처럼 기준 시각을 함께 밝힌다.
