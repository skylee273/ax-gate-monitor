# Step 3: sim-view

**더미 데이터 화면**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("6단계 · 더미 데이터 설정 화면" 절)
- `/knowledge/INDEX.md`
- `/docs/UI_GUIDE.md`
- `/packages/shared/src/sim.ts`
- `/packages/shared/src/types.ts`
- `/apps/server/src/simRoutes.ts`
- `/apps/web/src/App.tsx`
- `/apps/web/src/api.ts`
- `/apps/web/src/views/route.ts`
- `/apps/web/src/views/route.test.ts`
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/components/SettingsDrawer.tsx`
- `/apps/web/src/views/dataCatalog.ts`
- `/apps/web/src/views/OnePackView.tsx`
- `/apps/web/src/styles.css`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

더미 데이터는 Mock Gateway(`apps/mock-gateway`, 포트 4100)가 기동할 때 `simulateDay()`(`apps/mock-gateway/src/sim.ts`)로 하루치를 메모리에 만들어 두고, "시뮬레이터 현재 시각 − 30초"까지만 `docs/api/gateway-spec.md` 규격으로 응답하는 방식이다. 분석 서버(`apps/server`, 포트 4000)는 60초마다 새 행만 받아 간다.
지금 바꿀 수 있는 것은 환경변수 `SIM_DATE` · `SIM_START`(기본 15:20) · `SIM_SPEED`뿐이고, 정체 시나리오 · 판매량 · 분할 확률 · 창구는 코드 상수다. 사용자가 화면에서 바꾸고 "적용"을 누르면 바로 반영되게 만든다.

결정 (사용자, 2026-12-16):
- 설정 항목: 시간(날짜 · 시작 시각 · 배속 · 시드), 정체 시나리오(5개 켜기/끄기 · 시간대), 물량 · 운항 · 창구(판매량 배율 · 운항 지연 비율 · 시뮬레이터의 인도장 창구 수 · 처리 속도), 원패킹 분할(분할 확률 · 고객 묶음 크기 분포).
- 적용: 적용 버튼으로 즉시. 시뮬레이터가 하루를 다시 만들고, 서버는 받은 자료를 비운 뒤 처음부터 다시 받는다.
- 화면: 별도 탭 "더미 데이터"(`#/sim`). 시뮬레이터로 돌 때만 보이고 실제 Gateway 연결이면 숨긴다.

전 step 공통 규칙:
- CRITICAL: **코드의 기본값은 바꾸지 않는다.** 같은 `simulateDay`를 예측 검증(`npm run backtest`, 합격선 20% — gate)과 테스트가 쓴다. 기본 설정으로 만든 하루는 지금과 똑같아야 한다.
- 시뮬레이터의 창구 수는 "현장이 실제로 이렇게 운영된다"를 흉내 내는 값이고, 예측이 가정하는 창구 수(`Settings.gates`, 설정 서랍)와 별개다. 둘을 하나로 합치지 않는다.
- 새 외부 의존성을 추가하지 않는다 (mock-gateway에는 zod가 없다 — 검사는 손으로 쓴 순수 함수로).
- 시각은 내부에서 epoch ms, 표시 · 형식 변환은 `packages/shared/src/time.ts`만 쓴다.

## 작업

1. 탭: `route.ts`의 `ViewId`에 `'sim'`, 탭 이름 "더미 데이터". **스냅샷의 `collector.mode`가 `'mock'`일 때만 탭에 보인다** (gateway면 숨기고, 주소로 직접 와도 "실제 Gateway 연결에서는 쓸 수 없습니다" 안내).
2. 새 파일 `apps/web/src/views/SimView.tsx` + 순수 함수 `apps/web/src/views/simForm.ts`(+ `simForm.test.ts`):
   - `toForm(config)` / `fromForm(form)` (비율은 화면에서 %로: 지연 10%, 분할 30% · 5%), `changesOf(before, after): string[]`(예: "판매량 배율 1 → 1.5", "정체 시나리오 '세관 면장확정 지연' 끔"), 검사는 shared `validateSimConfig` 재사용.
3. 화면 구성 (UI 라이브러리 없이 순수 CSS, 기존 화면 톤):
   - **지금 상태**: 시뮬레이터 날짜 · 현재 시각 · 배속 · 적용 세대 · 마지막 적용 시각 · 빌 / 이벤트 / VOC 수, 기본 데이터인지 사용자 설정인지.
   - **시간**: 날짜(비우면 오늘), 시작 시각, 배속, 시드(비우면 날짜 시드).
   - **정체 시나리오**: 5행 — 켬/끔, 시작, 끝, 설명(label).
   - **물량 · 운항 · 창구**: 판매량 배율, 운항 지연 비율, 인도장 4곳의 창구 수 · 창구당 시간당 처리 건수. 안내 문구: "시뮬레이터가 흉내 내는 현장 실제 운영입니다. 예측이 가정하는 창구 수는 설정(톱니바퀴)에서 바꿉니다."
   - **원패킹 분할**: 분할 확률 2개(%), 고객 묶음 크기 4칸(%, 합계 표시 · 100이 아니면 오류).
   - 버튼: "기본값으로"(폼만 되돌림), "적용". 적용 전 확인 창에 바뀌는 항목(`changesOf`)과 "오늘 하루를 다시 만들고 서버가 받은 자료를 비웁니다. 예측 정확도 · 원패킹 이력에 바꾸기 전 자료가 섞일 수 있습니다."를 보여 준다. 관리 토큰은 설정 서랍과 같은 방식으로 묻는다. 400이면 오류 목록을 각 칸 옆이나 위에 보여 준다.
4. 머리(Header): `collector.sim.isDefault`가 false면 "시뮬레이터" 배지 옆에 "사용자 설정"을 붙인다.
5. `dataCatalog.ts`의 `SERVER_APIS`에 두 라우트 추가.

테스트 (먼저 쓰고 실패 확인): `simForm.test.ts`(손으로 만든 예: 지연 0.1 ↔ 10%, 묶음 합 99 → 오류, changesOf 예 3개), `route.test.ts`(mock일 때만 탭 노출).

실제 확인: `npm run dev`를 띄우고 Playwright로 `#/sim`을 열어 판매량 배율을 2로 바꿔 적용 → 1~2분 안에 관제 화면의 처리 중 빌 수가 늘어나는지, 머리에 "사용자 설정"이 뜨는지, 기본값으로 다시 적용하면 원래대로 돌아오는지 확인하고 스크린샷을 남긴다. 띄운 프로세스는 PID로 종료한다.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views
npm run typecheck
npm test
npm run build
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. 문서와 다르게 했거나 문서에 없어 정한 것은 `python3 scripts/review/log.py add --type deviation --key spec-deviation --summary "..."`로 남긴다 (K-013).
5. `phases/5-sim-settings/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 응답 모양 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 예측 가정 창구 수(설정 서랍)와 시뮬레이터 창구 수를 한 입력란으로 합치지 마라. 이유: 의미가 다르다(가정 vs 흉내 낸 실제).
- 관리 토큰 없이 적용되게 만들지 마라 (토큰이 설정된 경우). 이유: 수집 자료를 비우는 변경이다.
- 서버 코드는 건드리지 마라 (타입 import 말고). 이유: step 2에서 끝났다.
- 기존 테스트를 깨뜨리지 마라.
