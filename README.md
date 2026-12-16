# ax-gate-monitor · 인천공항 면세 인도 흐름 실시간 정체 분석

면세점 판매빌이 **주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령**으로 이동하는 데이터를 실시간으로 받아
어디서 정체되는지 찾고, **VOC와 연계**해 원인과 해결 방안을 보여주는 관제 시스템입니다.
인도장 관리자에게는 **1~2시간 뒤와 다음 날의 예상 대기시간 · 필요한 창구 수**를 추정값으로 미리 알려 줍니다.

![대시보드](docs/design-handoff/reference/design-screenshot.png)

## 빠른 실행 (더미 데이터 시뮬레이터)

```bash
npm install
```

```bash
npm run dev
```

- 대시보드 http://localhost:5173 · 분석 서버 http://localhost:4000 · Mock Gateway http://localhost:4100
- 시뮬레이터는 **15:20(KST)** 시점에서 실시간(1배속)으로 흘러갑니다. 통물→T1 정체가 쌓이고 VOC가 뒤따르는 과정을 볼 수 있습니다.
- 데모용으로 빨리 보고 싶으면: `SIM_SPEED=10 POLL_INTERVAL_SEC=10 npm run dev`
- AI 인사이트를 쓰려면 Claude API 인증이 필요합니다: `ant auth login` 또는 `ANTHROPIC_API_KEY` 설정. 없으면 같은 형식의 **규칙 기반 분석**으로 자동 대체되고 화면에 그 사실이 표시됩니다.

## 배포 (사내망)

분석 서버 하나가 화면과 API를 같은 포트(4000)로 내려 줍니다. 화면은 외부 CDN을 부르지 않습니다(글꼴은 PC에 설치된 것을 씀).

```bash
npm ci
```

```bash
npm start
```

- `npm start` = 웹 빌드 + 서버 기동. http://localhost:4000 에서 화면과 `/api`가 함께 나옵니다. 환경변수 · 중지 · 갱신 · 백업 · 상태 확인은 [docs/deploy.md](docs/deploy.md).
- 배포 묶음 확인: `npm run build` 뒤 `bash scripts/smoke.sh` (Mock Gateway와 서버를 임시 포트에 띄워 화면 · 예측 · 수집을 확인하고 정리).
- `Dockerfile`과 `.dockerignore`가 있습니다. **이미지 빌드와 컨테이너 실행은 아직 확인하지 못했습니다** (작성 환경에 Docker 데몬이 없었음). 처음 쓸 때 검증이 필요합니다.

## 구조

```
 API Gateway ──(60초 증분 · 키셋 페이지)──▶ 분석 서버 ──(SSE)──▶ 웹 대시보드
 (실제 or Mock)                              │
   · B00101H 빌 위치변경 이력                 ├ BillStore   빌별 구간 타임라인 (체류 = now − 진입)
   · 판매빌 헤더 (가정)                       ├ VOC 매핑    빌번호 → 확정 / 편명·본문 → 추정 + 신뢰도
   · VOC (가정)                              ├ 집계        구간·단계·히트맵·매트릭스·VOC 상관·출국 리스크
                                             ├ 파생 신호    배차 간격·적재량 추정, 처리시간 vs 평시
                                             └ 인사이트     Claude 구조화 출력 (실패 시 규칙 기반)
```

| 경로 | 내용 |
|---|---|
| `packages/shared` | 코드표, 처리상태 17종 규칙, 단계 분류, 도면 구간, API·스냅샷 타입 |
| `apps/mock-gateway` | Gateway 규격대로 응답하는 시뮬레이터. 정체 **원인**(배차 지연, 원패킹 일괄 처리, 세관 지연, 인도장 인력 부족)을 넣으면 체류·VOC는 결과로 생김 |
| `apps/server` | 수집기 · 집계 · 예측 · SSE · 설정 API · 이력 · 일일 요약 · AI 인사이트 · 웹 빌드 결과 서빙 (Node.js + TypeScript, Fastify) |
| `apps/web` | 디자인 시안을 재현한 반응형 대시보드 (React + TypeScript + Vite), 모바일 지원. 관제 · 인도장 예측 · 다음 날 계획 · 일일 요약 화면 |
| `agents`, `.claude/skills` | 운영 분석 에이전트 파이프라인의 정의(`pipeline.json`) · 에이전트별 지침서 · 판단이 필요한 일의 skill 4개 ([agents/README.md](agents/README.md)) |
| `scripts/agents` | 파이프라인 스크립트(표준 라이브러리만): 자료 나누기, 작업 폴더 격리, 형식 검사, 수치 대조, 발행, 실행기(`run_pipeline.py`), 감시(`watch.py`), 실기 점검(`smoke_live.sh`) |

### 서버 API
| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/health` | 서버 상태 `{ ok, snapshot, asOf }`. `snapshot: true`는 스냅샷을 만들었다는 뜻이고, 수집 성공 여부는 스냅샷의 `collector`로 봄 |
| GET | `/api/snapshot` | 현재 스냅샷 (집계 + 예측 + 수집 상태). 초기 수집 전에는 503 |
| GET | `/api/stream` | SSE, 수집 주기마다 `event: snapshot` |
| GET | `/api/forecast` | 현재 예측만. 모든 값은 추정값 (`estimated`, `leadSource`, `caveats`, 정확도 `accuracy`) |
| GET/PUT | `/api/settings` | SLA · 정체 경계 · VOC 배지 기준 · 출국 리스크 기준 · 창구 수 · 목표 대기시간 등 (`apps/server/data/settings.json`에 저장). PUT은 `SETTINGS_ADMIN_TOKEN`이 있으면 `x-admin-token` 필요 |
| GET | `/api/meta` | `{ settingsProtected }` — 설정 변경이 관리 토큰으로 보호되는지 |
| POST | `/api/insight/refresh` | AI 인사이트 즉시 재생성 (토큰이 있으면 `x-admin-token` 필요) |
| GET | `/api/summary?date=YYYYMMDD` | 일일 요약 (이력에서 집계). 날짜가 없으면 오늘 |
| GET | `/api/summary/days` | 이력이 있는 날짜 목록 |
| GET | `/api/onepack?date=YYYYMMDD` | 원패킹 분석 (원패킹 vs 분할 비교 · 분할 발생 현황 · 합치기 작업량 추정). 날짜가 없으면 오늘. 오늘은 현재 계산, 지난 날짜는 이력의 그날 마지막 기록. 집계만 나가고 고객번호는 없음. 자료가 없으면 404 |
| GET | `/api/onepack/days` | 원패킹 분석 기록이 있는 날짜 목록 |
| GET | `/api/onepack/range?from=YYYYMMDD&to=YYYYMMDD` | 날짜별 분할 비율 · 늦은 빌 수 · 미인도 비율 (추이 표용, 최대 31일) |
| GET | `/api/signals` | 원인 추정용 파생 신호 (검증용) |
| GET | `/api/agents/feed?windowMin=` | 에이전트 파이프라인용 자료. VOC 본문은 개인정보를 가린 것만 |
| POST | `/api/agents/result` | 에이전트 파이프라인 결과 받기 (토큰이 있으면 `x-admin-token` 필요) |
| GET | `/api/sim/config` | 더미 데이터(시뮬레이터) 설정 상태 — Mock Gateway `GET /_sim/config` 응답 그대로 `{ config, defaults, generation, appliedAt, day, simNow, totals }`. 실제 Gateway 모드면 404, Mock Gateway에 닿지 않으면 502 |
| PUT | `/api/sim/config` | 더미 데이터 설정 적용 (본문 = `SimConfig` 전체, `packages/shared/src/sim.ts`). 토큰이 있으면 `x-admin-token` 필요(401). 잘못된 값 400 `{ message, errors }`. 성공하면 이력 `sim-change`를 남기고 받은 자료를 모두 비운 뒤 시뮬레이터 날짜 06:00부터 다시 받고 200(GET과 같은 모양). 실제 Gateway 모드 404, Gateway 꺼짐 502 |
| GET | `/` 등 `/api` 외 | 웹 빌드 결과(`WEB_DIST`, 기본 `apps/web/dist`). 빌드 결과가 없으면 404 |

### 실제 Gateway로 전환
```bash
GATEWAY_MODE=gateway GATEWAY_BASE_URL=https://<gateway> GATEWAY_AUTH_HEADER="Authorization: Bearer <token>" npm run dev:server
```
규격: [docs/api/gateway-spec.md](docs/api/gateway-spec.md). 환경변수 전체: [.env.example](.env.example)

## 작업 방식 (하네스)

[harness_framework](https://github.com/jha0313/harness_framework)를 설치해 두었습니다. 작업은 `phases/`의 step 파일 단위로 나뉘고, step마다 독립된 Claude 세션이 실행합니다.

| 경로 | 내용 |
|---|---|
| `CLAUDE.md`, `docs/PRD.md` · `ARCHITECTURE.md` · `ADR.md` · `UI_GUIDE.md` | 모든 step에 주입되는 규칙 (가드레일) |
| `phases/index.json` | phase 현황 |
| `phases/{phase}/index.json`, `step{N}.md` | step 목록과 지시서 (작업 · 완료 확인 명령 · 금지사항) |
| `.claude/commands/harness.md`, `review.md` | `/harness` 계획 작성 규칙, `/review` 변경 검토 |
| `scripts/execute.py` | step 순차 실행기 (실패 시 3회 재시도, step마다 커밋) |

```bash
python3 scripts/execute.py 0-forecast-engine
```

| phase | step | 상태 (2026-12-15) | 내용 |
|---|---|---|---|
| `0-forecast-engine` | 9 | 8개 완료, **step 8(정확도 검증)은 `error`** | 운항 정보 API, 시뮬레이터 수령 행동, 예측 설정, 도착 · 수령 · 대기열 · 다음 날 예측, 스냅샷 연결, 정확도 검증 |
| `1-forecast-ui` | 6 | 6개 완료 | 화면 전환 틀, 설정 입력, 인도장 예측 화면, 근거 표시, 다음 날 계획, 도면 예고 |
| `2-reliability` | 8 | 8개 완료 (배포 묶음의 Docker 이미지는 미확인) | 이력 저장, 정확도 기록, 개인정보 가리기, 수집 이상 표시, 설정 보호, 일일 요약, 배포 묶음 |
| `3-agent-pipeline` | 13 | 13개 완료. step 12 실기 점검: 실제 Claude 에이전트로 3번 돌려 첫 번은 실패(쓰기 허용 규칙 표기 오류, 고침), 뒤 2번 통과 · 그중 1번 발행 확인. 감시 실행 · 되돌림 · 정체 시점은 실제 에이전트로 미확인 | 운영 분석 에이전트 6개: 파이프라인 정의 검사, 자료 나누기, 작업 폴더 격리, skill 4개, 수치 대조, 실행기, 실행 시점 ([agents/README.md](agents/README.md)) |

step별 상태와 요약은 `phases/{phase}/index.json`이 기준입니다.

**예측 정확도 검증은 기준을 통과하지 못했습니다.** `npm run backtest`(시뮬레이터 정답과 비교, 완료 기준 전체 WAPE 20% 이내)의 측정값은 **수령 오차 14.3% · 도착 오차 22.1%로, 도착이 기준 20%를 넘습니다** (예측 모델을 고친 뒤의 값. 고치기 전 18.3% · 27.6%). 같은 시나리오 · 다른 시드 20개의 평균은 수령 15.1% ± 1.6 · 도착 23.3% ± 1.6입니다 (`npm run backtest -- --seeds 20`). 스크립트는 종료 코드 1로 끝나고 `0-forecast-engine` step 8은 `error` 상태입니다. 기준과 비교 방식은 바꾸지 않았습니다. 표 · 성분별 오차 · 한계 · 다른 단위에서의 참고값은 [docs/plan.md](docs/plan.md).

실행기는 `feat-{phase}` 브랜치를 만들어 커밋하고, Claude Code CLI를 미리 허용한 도구만으로(`--allowedTools`, 권한 검사는 끄지 않음) 실행합니다. 허용 목록에 없는 일은 거절되고 step이 `blocked`로 끝날 수 있습니다 (기능 테스트에서 실제 step 14개로 확인 — [보고서](harness-tests/results/20261215-full/report.html)). 전체 방향은 [docs/plan.md](docs/plan.md).

## 정체·원인 판정 방식
- **체류**: 빌이 현재 처리상태에 들어온 뒤 지난 시간. 구간 평균 체류 ÷ SLA로 원활(≤1.1) · 주의(≤1.4) · 정체(>1.4) — 경계와 SLA는 설정 화면에서 변경
- **평시 비교**: 같은 시간대의 평시 프로필(10분 간격 표본)과 비교. 시뮬레이터에서는 정체 원인이 없는 하루로 대신함 (실운영: 4주 이력 배치로 교체 예정)
- **원인 신호**: 인도장 도착 시각이 몰리는 묶음의 간격 = 보세운송 배차 간격, 묶음 크기 = 적재량. 처리상태별 최근 1시간 처리시간 ÷ 평시
- **VOC 연계**: 빌번호가 있으면 접수 시각 당시 빌의 위치, 없으면 편명·본문(인도장 단서 + 상태 단서)으로 추정. 구간별 체류비 ↔ VOC 배수 상관계수, 10분 단위 시간 지연 차트

## 문서
| 문서 | 내용 |
|---|---|
| [docs/interview.md](docs/interview.md) | 인터뷰 결정사항 · 확인 대기 항목 |
| [docs/data-requests.md](docs/data-requests.md) | 추가로 필요한 테이블 · 정보 |
| [docs/domain-rules.md](docs/domain-rules.md) | 처리상태 × 판매형태 → 빌상태 · 상품위치 규칙 |
| [docs/tables](docs/tables) | 받은 테이블 정의 (B00101H, IFWM01L) |
| [docs/api/gateway-spec.md](docs/api/gateway-spec.md) | API Gateway 요청 규격 |
| [docs/design-handoff](docs/design-handoff/README.md) | 디자인 시안 · 토큰 · 인터랙션 (시안의 웹폰트 CDN은 쓰지 않음 — ADR-010) |
| [docs/deploy.md](docs/deploy.md) | 사내망 배포: 환경변수, 기동 · 중지 · 갱신, 백업, 상태 확인 |
| [docs/plan.md](docs/plan.md) | 작업 계획, 예측 정확도 측정 결과 |
| [docs/PRD.md](docs/PRD.md) · [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [ADR.md](docs/ADR.md) · [UI_GUIDE.md](docs/UI_GUIDE.md) | 요구사항 · 구조 · 결정 기록 · 화면 규칙 |

## 개발

| 명령 | 내용 |
|---|---|
| `npm run dev` | Mock Gateway(4100) + 분석 서버(4000) + 웹 개발 서버(5173) |
| `npm run typecheck` | 전 워크스페이스 타입 검사 |
| `npm test` | Vitest |
| `npm run build` | 웹 프로덕션 빌드 (`apps/web/dist`) |
| `npm start` | 웹 빌드 후 분석 서버 기동 (4000에서 화면 + API) |
| `bash scripts/smoke.sh` | 배포 묶음 확인 (먼저 `npm run build`) |
| `npm run backtest` | 예측 정확도 검증 — 현재 기준 초과(도착 22.1%)로 종료 코드 1. `-- --seeds 20`은 여러 시드 평균 · 성분별 오차 · 다른 단위 참고값 |
| `python3 -m pytest scripts/agents -q` | 에이전트 스크립트 테스트 |
| `bash scripts/agents/smoke_live.sh` | 에이전트 파이프라인 실기 점검 — 실제 `claude`를 부른다 (인증 필요, 비용 발생, 약 3분) |
| `python3 -m pytest scripts/test_execute.py -q` | 하네스 실행기 테스트 |
