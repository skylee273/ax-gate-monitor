# ax-gate-monitor · 인천공항 면세 인도 흐름 실시간 정체 분석

면세점 판매빌이 **주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령**으로 이동하는 데이터를 실시간으로 받아
어디서 정체되는지 찾고, **VOC와 연계**해 원인과 해결 방안을 보여주는 관제 시스템입니다.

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
| `apps/server` | 수집기 · 집계 · SSE · SLA 설정 API · AI 인사이트 (Node.js + TypeScript, Fastify) |
| `apps/web` | 디자인 시안을 재현한 반응형 대시보드 (React + TypeScript + Vite), 모바일 지원 |

### 서버 API
| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/snapshot` | 현재 스냅샷 |
| GET | `/api/stream` | SSE, 수집 주기마다 `event: snapshot` |
| GET/PUT | `/api/settings` | 구간별 SLA · 정체 경계 · VOC 배지 기준 · 출국 리스크 기준 (`apps/server/data/settings.json`에 저장) |
| POST | `/api/insight/refresh` | AI 인사이트 즉시 재생성 |
| GET | `/api/signals` | 원인 추정용 파생 신호 (검증용) |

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

| phase | step | 내용 |
|---|---|---|
| `0-forecast-engine` | 9 | 운항 정보 API, 시뮬레이터 수령 행동, 예측 설정, 도착 · 수령 · 대기열 · 다음 날 예측, 스냅샷 연결, 정확도 검증 |
| `1-forecast-ui` | 6 | 화면 전환 틀, 설정 입력, 인도장 예측 화면, 근거 표시, 다음 날 계획, 도면 예고 |
| `2-reliability` | 8 | 이력 저장, 정확도 기록, 개인정보 가리기, 수집 이상 표시, 설정 보호, 일일 요약, 배포 묶음 |
| `3-agent-pipeline` | 13 | 운영 분석 에이전트 6개: 파이프라인 정의 검사, 자료 나누기, 작업 폴더 격리, skill 4개, 수치 대조, 실행기, 실행 시점 ([agents/README.md](agents/README.md)) |

실행기는 `feat-{phase}` 브랜치를 만들어 커밋하고, Claude Code CLI를 권한 확인 없이(`--dangerously-skip-permissions`) 실행합니다. 전체 방향은 [docs/plan.md](docs/plan.md).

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
| [docs/design-handoff](docs/design-handoff/README.md) | 디자인 시안 · 토큰 · 인터랙션 |

## 개발
```bash
npm test
```

```bash
npm run typecheck
```
