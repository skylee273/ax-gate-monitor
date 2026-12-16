# Step 2: flow-tab-timeline

**흐름 분석 탭 — 타임라인 · 되감기 · 공유 선택**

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
- `/apps/web/src/App.tsx`
- `/apps/web/src/api.ts`
- `/apps/web/src/views/route.ts`
- `/apps/web/src/views/route.test.ts`
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/styles.css`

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

## 작업

- 새 탭 "흐름 분석"(`#/flow`, gateway · mock 모드 모두). 데모 자료(`?fixture`)에도 흐름 예제 자료를 더한다.
- **공유 선택 상태** `FlowSelection { date; time; range: [from,to] | null; cluster: ClusterId | null; hoverCluster }` — 순수 리듀서 `flowSelect(state, action)`로 테스트(브러시 지정 · 해제, 시각이 범위 밖이면 범위 해제 안 함 등 규칙 명시).
- **맨 위 타임라인**: 날짜 고르기(`/api/flow/days`), 하루 06:00~24:00 축, 위에 전체 정체 구간 수 작은 영역 그래프(스파크), 시각 손잡이 끌기, ▶ 재생(1× · 10× · 60× 화면 재생 배속, `requestAnimationFrame`), 드래그로 **범위 브러시**(아래 카드가 그 범위로 걸러짐), Esc로 해제. 키보드: ←/→ 10분 이동, Space 재생/정지.
- 아래에 카드 3개 자리(흐름도 · 연결망 · 히트맵) — 이 step에서는 히트맵 카드만 구현: 구간 × 시간 칸(이력 timeline), 칸 색은 설정 경계(phase 6 결정 #4와 같은 4단계), 브러시 범위 밖은 흐리게, 지금 시각 세로선, 칸 호버 → `hoverCluster` · 시각 공유.
- 움직임은 phase 8 규칙(잔잔함, 움직임 줄이기 존중).

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run build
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
