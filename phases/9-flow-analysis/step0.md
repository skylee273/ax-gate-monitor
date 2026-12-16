# Step 0: flow-data

**흐름 자료 — 이력 기록과 분석 API**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/docs/plan.md`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/clusters.ts`
- `/apps/server/src/history.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/store.ts`
- `/apps/server/src/aggregate.ts`
- `/apps/server/src/summary.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/server.test.ts`
- `/packages/shared/src/process.ts`
- `/packages/shared/src/levels.ts`

이전 step에서 만들어진 코드와 `phases/9-flow-analysis/index.json`의 이전 step summary, `phases/8-ux-motion/index.json`의 summary(모션 토큰 · 훅)를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

사용자 요청(2026-12-16): "빅데이터 분석에서 많이 쓰는 방식 + 사용자가 좋아하는 인터랙션"으로 군집 · 히트맵 · 흐름 등 연관된 것끼리의 흐름을 보여 준다. 인터뷰로 정한 것:
- 넣을 시각화 4가지: **흐름도(Sankey)**, **연결망(네트워크)**, **다중 연동(브러싱 · 크로스필터)**, **시간 되감기(타임라인 재생)**.
- 주 사용자: **본사 분석 · 운영**(탐색형). 새 탭 **"흐름 분석"**(`#/flow`)에 모은다. 관제 탭은 현장용으로 지금처럼 단순하게 둔다.
- 배치: **맨 위 타임라인(날짜 · 시간 슬라이더 · 재생 · 범위 브러시) + 아래 연동 카드 3개(흐름도 · 연결망 · 히트맵)**. 카드들은 같은 선택(날짜 · 시각 · 시간 범위 · 구간)을 공유한다.
- 흐름도 드릴다운: **단계적 펼침** — 띠를 누르면 구간별로 쪼개짐 → 판매형태/인도장별 → 시간대별 분포. **고객 단위(빌번호 · 고객번호)는 보여 주지 않는다.**
- 연결망의 선: **구간끼리 함께 막힘** — 하루 이력에서 두 구간의 SLA 대비 값이 함께 오르내리는 정도(상관 + 시차). 앞 구간 정체가 몇 분 뒤 뒤 구간으로 번지는지. **추정** 표시.
- 되감기 범위: **저장된 날 전체**(이력 보관 기간 안, 1주 빨리 감기로 쌓인 날 포함). 날짜를 고르고 그날 하루를 슬라이더/재생(1× ~ 60×, 화면 재생 배속 — 시뮬레이터 배속과 별개).
- 라이브러리: **d3 모듈만** 도입(계산용: `d3-sankey` · `d3-force` · `d3-scale` · `d3-array` 등). 그리기는 React + SVG로 직접 해서 애플 스타일 · 움직임 규칙(phase 8-ux-motion의 토큰 · `useReducedMotion`)을 그대로 쓴다. CLAUDE.md "새 외부 의존성은 `docs/ADR.md`에 결정을 먼저 적는다"를 따른다(step 1).

실행 순서: phase 6(58건) → phase 8(ux-motion) → **이 phase**. phase 8의 `apps/web/src/motion/*`(토큰 · `useReducedMotion` · `<Num>`)과 `.tbl` 표 규칙을 재사용한다. phase 8이 아직 안 끝났으면 summary에 적고 최소한의 자체 규칙으로 진행.

자료 원천(새 Gateway 테이블 없음):
- 하루 구간 상태 시계열: 이력 `kind: 'clusters'`(10분마다 구간별 count · avgDwellMin · ratio · level · voc1h).
- 단계 간 흐름: 지금은 이력에 없다 → step 0에서 **시간별 구간 이동 건수**를 이력에 새로 남긴다(집계 건수만).

전 step 공통 규칙:
- CRITICAL: 응답 · 이력 · 로그에 고객 단위 식별자(빌번호 · 고객번호 · 묶음 키 · VOC 본문)를 넣지 않는다. 흐름 · 연결망은 **건수와 비율만**.
- CRITICAL: 추정값은 추정임을 드러낸다 — 연결망의 상관 · 시차는 "추정 연관(인과 아님)"으로, 표본 수(구간 수)와 함께.
- CRITICAL: 계산(흐름 집계 · 상관 · 시차 · 타임라인 샘플링 · 브러시 필터)은 I/O 없는 **순수 함수**, 시각은 인자로. 손계산 예제로 TDD.
- 분석 기준값(연결선을 그릴 최소 상관, 최대 시차, 최소 표본 등)은 코드에 박지 않는다 — `Settings`에 넣거나(gate가 아닌 새 항목; 범위는 `SETTINGS_RANGE`에 추가가 필요하면 gate라 사람 승인 → 거절되면 API 쿼리 매개변수 기본값 + 응답에 사용값 표시로 대체하고 기록).
- 웹은 서버 코드를 import하지 않는다. 공용 타입은 `packages/shared`(위험 경로 → 검토).
- 1,440배 빨리 감기에서도 버벅이지 않게: 흐름 이력은 시간당 1건으로 묶고, 화면은 재생 중 프레임당 한 번만 다시 그린다.
- 화면 확인은 Playwright(4000/4100/5173 아닌 포트), 스크린샷은 scratchpad. `rm -rf` 금지, 임시 파일은 절대 경로.

고른 샘플 효과(2026-12-16, 효과 카탈로그 E01~E33 중 사용자 선택 — 샘플 코드는 가져오지 않고 동작만 참고):
- **E01 숫자 굴리기**: 값이 바뀌면 숫자가 부드럽게 올라가거나 내려감. 샘플은 새 값마다 처음부터 다시 굴리지만 우리는 **지금 보이는 값에서 새 목표로 이어 간다**(빨리 감기 중 끊김 방지).
- **E02 바뀐 칸 잔잔한 빛남**: 바뀐 칸 배경이 연하게 빛났다 사라짐(나빠짐 주황 · 좋아짐 회색).
- **E11 히트맵 칸 누르면 상세가 열림**: 히트맵 칸을 누르면 그 칸(구간 × 시간)의 근거 — 체류 빌 · SLA 대비 · 평시 대비 · 평균 체류 — 가 칸 아래/옆에 펼쳐짐. 다시 누르거나 Esc로 닫힘.
- **E14 범주 거르기 — 나머지 흐리게**: 하나를 고르거나 올리면 관련된 것만 진하게, 나머지는 흐리게(투명도 약 0.35~0.45).
- **E15 풍부한 툴팁(기준 대비 표시)**: 지도 마커 · 히트맵 칸 · 표 숫자 · 흐름도 띠 툴팁에 값 + 기준(SLA · 평시 · 목표) 대비 % + 등급 점 + 작은 막대(기준선 표시) + "추정" 여부. 공용 컴포넌트 하나로.
- **E22 타임라인 재생 헤드 + 재생**: 시간 축 위 세로 재생 헤드를 끌거나 ▶로 재생, 지나간 부분은 진하게.
- **E28 오른쪽 서랍 + 흐린 배경**: 설정 서랍 · 근거 패널이 오른쪽에서 미끄러져 들어오고 뒤는 연하게 흐려짐(backdrop-filter), 배경 누르거나 Esc로 닫힘.
- **E29 세그먼트 단추 · 탭 밑줄**: 탭 밑줄이 미끄러지듯 이동, 보기 전환(2D|3D, 판매형태|인도장 등)은 세그먼트 단추(선택 칸이 부드럽게 이동).

## 작업

서버에 흐름 분석용 자료와 API를 만든다. 화면은 아직 없다.

- **흐름 이력**(새 kind `'flows'`, `history.ts`): 엔진이 빌의 구간 이동(이전 수집 때 구간 → 이번 구간, 종료 상태 수령/미인도/반품 포함)을 세어 **KST 시(hour)마다 1건**으로 남긴다: `{ kind:'flows', t, hour, links: { from: ClusterId|'start', to: ClusterId|'delivered'|'undelivered'|'returned', count, bySaleType: Record<..., number>, byGate: Record<GateCode, number> }[] }`. 같은 시의 기록은 시가 끝날 때(또는 날이 바뀔 때) 한 번 쓰고, 그 전에는 메모리에 누적. 순수 함수 `countTransitions(prevRows, nextRows)`로 손계산 TDD(빌 3건 예제).
- **API** (`apps/server/src/flow/routes.ts` 등, 모두 GET, 지난 날짜는 이력, 오늘은 이력 + 메모리 누적):
  - `/api/flow/days` — 이력이 있는 날짜 목록.
  - `/api/flow/timeline?date=` — 그날 `clusters` 기록을 10분 간격 시계열로(`t`, 구간별 count · ratio · level · voc1h). 순수 함수 `timelineOf(records)`.
  - `/api/flow/sankey?date=&from=&to=&by=saleType|gate` — 범위 안 `flows`를 합친 노드 · 링크. 드릴다운용으로 `by`가 있으면 링크마다 분해 값과 시간대별(시) 분포도 준다.
  - `/api/flow/network?date=&from=&to=&minR=&maxLagMin=` — 구간 쌍마다 ratio 시계열의 **시차 상관**(시차 0~maxLagMin, 10분 단위, 앞 구간 → 뒤 구간 방향은 `PROCESS` 순서 기준) 중 가장 큰 r과 그 시차, 표본 수 n. `|r| ≥ minR`이고 n ≥ 최소 표본인 쌍만 선으로. 노드는 구간(범위 평균 count · 마지막 level). 응답에 쓴 기준값(minR · maxLagMin · minSamples)과 `estimated: true`, 문구 "함께 막힘 정도(추정 연관, 인과 아님)". 순수 함수 `laggedCorrelation(a, b, maxLag)` 손계산 TDD(완전 상관 · 10분 시차 · 상수열 null).
  - 기준값 기본: minR 0.6, maxLagMin 60, minSamples 12 — 배경의 규칙대로 Settings에 둘지(gate 승인 필요) 쿼리 기본값으로 둘지 결정하고 기록.
- shared 타입: `FlowTimeline`, `FlowSankey`, `FlowNetwork`.
- 테스트: 라우트 응답에 빌번호 · 고객번호 형태가 없음, 날짜 없음 · 잘못된 날짜 400, 1,440배 이틀 이력(가짜 Gateway)에서 날마다 flows가 나뉘어 쌓임.

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run backtest   # 수치 불변 확인
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 체크리스트:
   - 고객 단위 식별자가 응답 · 이력 · 로그에 없는가(테스트로 확인)?
   - 추정 표시(연결망 "추정 연관", 표본 수)가 보이는가?
   - 계산이 순수 함수이고 손계산 테스트가 있는가?
   - 기존 탭 · 예측 · backtest 수치가 그대로인가?
3. 결과에 따라 `phases/9-flow-analysis/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "API · 타입 · 모듈 · 다음 step이 쓸 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 고객 단위 목록 · 빌번호 드릴다운을 만들지 마라. 이유: 개인정보 규칙, 사용자 결정(단계적 펼침은 집계까지).
- 상관 · 시차를 "원인"으로 표현하지 마라. 이유: CLAUDE.md 추정 표시 규칙 — 함께 막힘은 인과가 아니다.
- 결정한 d3 모듈 외의 차트 라이브러리를 넣지 마라. 이유: ADR.
- 기존 테스트를 깨뜨리지 마라.
