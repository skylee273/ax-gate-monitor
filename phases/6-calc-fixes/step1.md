# Step 1: monitor-web

**관제 · 머리 — 화면**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/explain/decisions-58.md`
- `/docs/explain/onepack-analysis.html`
- `/apps/web/src/App.tsx`
- `/apps/web/src/api.ts`
- `/apps/web/src/theme.ts`
- `/apps/web/src/format.ts`
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/components/AirportMap.tsx`
- `/apps/web/src/components/AirportMap.test.ts`
- `/apps/web/src/components/HeatMatrix.tsx`
- `/apps/web/src/components/SidePanel.tsx`
- `/apps/web/src/components/BottomPanels.tsx`
- `/apps/web/src/components/VocInsight.tsx`
- `/apps/web/src/components/insightSource.ts`
- `/apps/web/src/dev/fixture.ts`
- `/apps/server/src/aggregate.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드와 `phases/6-calc-fixes/index.json`의 이전 step summary를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

2026-12-16에 모든 화면의 계산식을 코드에서 뽑아(`docs/explain/onepack-analysis.html` 2부, 근거 `파일:줄` 포함) 점검했고, 찾은 58건 각각에 사용자가 결정을 내렸다. 결정표는 `docs/explain/decisions-58.md`가 기준이다 (번호 #N으로 부른다). 이 phase는 그 결정을 구현한다.
구현하지 않는 것: #1(그대로 둠), #39(Gateway 연결 재개 때), #57(이미 완료).

전 step 공통 규칙:
- CRITICAL: 결정표에 적힌 것만 바꾼다. 결정 문구가 구현을 하나로 정하지 못하면 가장 단순한 쪽을 고르고 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "#N: ..."`로 남긴다.
- CRITICAL: 기준값 · 합격선(`review/config.json`의 gates: `scripts/backtest.ts`의 BACKTEST_LIMIT · overLimit, `packages/shared/src/levels.ts`의 DEFAULT_SETTINGS · SETTINGS_RANGE, `packages/shared/src/clusters.ts`의 defaultSla)은 바꾸지 않는다. 고치면 hook이 사람에게 묻는다. 거절되면 다른 길로 우회하지 말고 기록만 남기고 넘어간다.
- CRITICAL: 추정값은 화면 · API에서 추정임을 드러낸다. 개인정보(고객번호 · 빌번호 · VOC 본문)를 새 응답 · 이력 · 로그에 넣지 않는다. VOC 본문을 화면으로 보낼 때는 `apps/server/src/mask.ts`를 거친다.
- 계산은 I/O 없는 순수 함수, 시각은 인자로 받는다 (`Date.now()` 직접 호출 금지). 시각 표시는 `packages/shared/src/time.ts`만 쓴다.
- TDD: 바꾸는 계산마다 손으로 계산한 예제를 테스트에 먼저 넣고 실패를 본 뒤 구현한다.
- 시뮬레이터 기본값(`apps/mock-gateway/src/sim.ts`, `packages/shared/src/sim.ts`)은 바꾸지 않는다.
- 수동 확인으로 서버를 띄울 때는 4100/4000이 아닌 포트를 쓰고, 임시 파일은 절대 경로로 scratchpad에 둔다(셸 변수가 비어 `/`에 파일이 생긴 적이 있다 — K-012). `rm -rf`를 쓰지 않는다.
- 위험 경로(`review/config.json` riskPaths: `packages/shared/src/**`, `apps/server/src/forecast/**`, `apps/server/src/settings.ts`, `apps/server/src/mask.ts` 등)를 건드리면 커밋 전에 `python3 scripts/review/prepare.py` → step-reviewer 검토를 받는다(CLAUDE.md "검토").

## 작업

관제 탭 · 머리 화면을 결정대로 고친다. 판정 · 문구 계산은 컴포넌트에서 떼어 순수 함수(예: `apps/web/src/components/monitorText.ts`)로 만들고 테스트한다. step 0의 서버 변경(null 평시, 원인 rank/evidence, 카드 추정 표시, 스냅샷 today)을 반영한다.

- **#2** 머리 툴팁의 마지막 수집 시각을 KST `HH:MM:SS`로(`time.ts`).
- **#4** 히트맵 색: 100% 미만 / 100%~주의 경계 / 주의~정체 경계 / 정체 경계 초과로 설정(`snap.settings.thresholds`)에 맞춘다. 범례도 같은 경계 숫자로.
- **#5** 히트맵 P15 · P16 · P17 행: 툴팁 "평시 대비 N%", 범례에 "미인도 · 반입 행은 평시 대비 건수"를 적는다.
- **#7** 평시 값이 null이면 "— (평시 없음)"으로 표시. VOC 평시 대비 · 현재 vs 평시 막대.
- **#8** 현재 vs 평시 색 = `levelOf(현재 ÷ 평시, thresholds)` (1.05 제거). "3분 넘으면 강조" 제거.
- **#9** 판매형태 비교: 등급 색을 빼고 숫자만, 리드타임 0건이면 "—".
- **#10** 라벨: 머리 "주문→인도 리드타임", 판매형태 표 "주문→인도장 도착". 머리 값이 0건이면 "—".
- **#11** 원인 목록: % 칸 대신 순위와 근거 문장.
- **#12** 지도 예고 칩: `forecast.gates[].stale`이면 흐리게 + 툴팁 "수집 지연 — 예측이 오래됨".
- **#13** 예고 칩 문구에 칸 끝 시각을 쓴다: "HH:MM 기준 대기 N분"(HH:MM = peak.start + 30분).
- **#14** 인사이트 고르기: 스냅샷 인사이트가 에이전트 출처면 그것을 우선한다. 수동 새로고침 결과와 비교할 때는 받은 시각(에이전트는 receivedAt) 기준.
- **#15** 규칙 카드에 "추정" 칩.
- **#16** VOC 머리 라벨 "주의 · 정체 구간 연관 (현재 등급 기준)".
- **#18** 매트릭스 제목 "처리 중 + 최근 1시간 인도 빌 건수".
- **#20** 이벤트 로그 · VOC 피드의 "수신 중" 점은 연결 상태(`conn`)가 open이고 수집 지연이 아닐 때만.
- 데모 자료(`apps/web/src/dev/fixture.ts`)도 새 필드 모양에 맞춘다.
- Playwright로 관제 화면을 띄워 페이지 오류 0, 바뀐 라벨이 보이는지 확인하고 스크린샷을 scratchpad에 남긴다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run build
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - shared에만 공용 타입 · 규칙이 있는가 (웹 ↔ 서버 직접 import 없음)?
   - CLAUDE.md CRITICAL 규칙(추정 표시, 개인정보, 순수 함수, gate)을 어기지 않았는가?
   - 이 step이 맡은 결정 번호를 모두 처리했는가? 처리하지 못한 번호는 이유와 함께 summary에 적었는가?
3. 결과에 따라 `phases/6-calc-fixes/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "처리한 #번호 · 바뀐 API/타입 필드 · 다음 step이 알아야 할 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (gate 변경 승인 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 결정표에 없는 화면 · 계산 변경을 하지 마라. 이유: 사용자가 58건을 하나씩 확인해 범위를 정했다.
- 합격선 · 기준값(gate)을 바꾸거나 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라. 결정 때문에 기대값이 바뀌는 테스트는 이유를 주석으로 남기고 새 기대값을 손으로 계산해 넣는다.
