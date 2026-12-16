# Step 0: monitor-server

**관제 · 머리 — 서버 집계**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/explain/decisions-58.md`
- `/docs/explain/onepack-analysis.html`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/levels.ts`
- `/packages/shared/src/process.ts`
- `/packages/shared/src/codes.ts`
- `/apps/server/src/aggregate.ts`
- `/apps/server/src/store.ts`
- `/apps/server/src/store.test.ts`
- `/apps/server/src/voc.ts`
- `/apps/server/src/insight.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/engine.test.ts`
- `/apps/server/src/mask.ts`
- `/apps/server/src/agentResult.ts`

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

관제 탭과 머리가 쓰는 서버 집계(`aggregate()`, `BillStore`, VOC 매핑, 규칙 인사이트)를 결정대로 고친다. 웹은 다음 step(1)에서 고친다 — 이 step에서는 웹이 타입 오류 없이 빌드되는 정도만 맞춘다(새 필드는 선택 필드로 두거나 웹의 최소 수정).

- **#6 처리 중 · 체류 빌**: `kpi.inProcess`와 구간 `count`(지도 마커 "체류 빌")에서 미인도(빌상태 05) · 반입등록(06) · 최근 1시간 반입확정(P17) 빌을 뺀다. 미인도 현황 패널(`undelivered`)은 그대로 센다. `BillStore.prune`은 출국일(헤더 `DPTR_DTTM`의 KST 날짜)이 now의 KST 날짜보다 앞선 05 · 06 빌도 지운다(헤더가 없으면 지우지 않는다).
- **#7 평시 없음**: 평시 기준선이 없을 때(gateway 모드, `baseline.source === 'none'`) `voc.vsBaselinePct`, `stageCompare[].baselineMin`, 구간 `voc.baseline`을 0 대신 `null`로 보낸다(shared 타입을 `number | null`로). spike 판정은 baseline이 null이면 false.
- **#17 평시 VOC 창**: 평시 VOC 기준선을 "평시 하루의 같은 직전 60분 창"(`(now−1h, now]`을 평시 날짜로 옮긴 창)으로 센다. 지금의 "정시 1시간"(`vocByHour[현재 시]`)은 쓰지 않는다. 손계산 예: 14:05면 평시 13:05~14:05.
- **#19 VOC 표 0건**: `voc.byCluster`에서 최근 1시간 0건이고 평시도 0(또는 null)인 구간은 뺀다.
- **#21 상관 r**: `voc.correlationR`은 `matchedBy`가 `bill` 또는 `flight`(편명 투표)로 연결된 VOC만으로 구간별 건수를 세어 계산한다. 키워드 · 본문 추정 연결은 뺀다(필요하면 `mapVoc` 결과에 연결 방식을 구분하는 값을 더한다).
- **#22 출국 임박 리스크**: 출국 시각은 운항 정보가 있으면 변경 출발(ESTM → SCHD), 없으면 헤더 `DPTR_DTTM`. 결항(FLGT_STAT_CD 결항 코드)인 편은 뺀다. 운항 정보는 엔진이 이미 받는 당일 운항편(`flightsToday`)을 `aggregate` 입력으로 넘긴다.
- **#23 VOC 피드 가리기**: 스냅샷 `voc.feed[].text`는 `maskPii()`를 거친 문장으로 보낸다. 테스트: 전화번호 · 여권번호 형태가 피드에 남지 않는다.
- **#3 규칙 문구**: `ruleNote`에서 ratio ≤ 1.0이면 "SLA M분 이내입니다", 1.0 < ratio ≤ 주의 경계면 "SLA를 조금 넘었지만 원활 범위입니다 (N%)". 체류 행이 전부 종료 상태(평균 체류 계산 불가)면 "평균 체류를 낼 빌이 없습니다"류로.
- **#11 기여 요인**: 규칙 분석의 원인(`insight.causes`)에서 `sharePct`를 없애고 `rank`(1부터)와 `evidence`(예: "배차 간격 평시의 1.8배", "처리시간 평시의 1.4배 · 완료 12건", "'대기 줄' VOC 평시의 3.0배")를 넣는다. 정렬은 지금 weight 순 그대로. LLM · 에이전트 원인도 같은 타입을 쓰므로 `sharePct`를 선택 필드로 남길지 제거할지 정하고 기록한다.
- **#15 규칙 카드**: 규칙 카드에 추정 표시 필드(예: `estimated: true`)를 둔다. ③ "상태 표시 미갱신이 문의를 키움"은 비율이 0이면 만들지 않고, 제목을 사실 서술 "'운송 중 표시' · '배송 상태 조회' 문의 N%"로 바꾼다. ② 제목도 "최근 VOC 20건 중 N%가 인도장 도착 전 구간에 연결됨"으로 근거 범위를 드러낸다.
- **#56 서버의 오늘**: 스냅샷에 서버가 판단한 KST 날짜 `today`(YYYYMMDD, `formatDbTime(now, 8)`)를 싣는다. 웹은 step 1 · 7에서 쓴다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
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

- 웹 화면 표시를 이 step에서 바꾸지 마라(타입 맞춤 제외). 이유: step 1이 맡는다.
- 결정표에 없는 화면 · 계산 변경을 하지 마라. 이유: 사용자가 58건을 하나씩 확인해 범위를 정했다.
- 합격선 · 기준값(gate)을 바꾸거나 테스트 기대값을 느슨하게 하지 마라. 이유: CLAUDE.md "검토" CRITICAL.
- 기존 테스트를 깨뜨리지 마라. 결정 때문에 기대값이 바뀌는 테스트는 이유를 주석으로 남기고 새 기대값을 손으로 계산해 넣는다.
