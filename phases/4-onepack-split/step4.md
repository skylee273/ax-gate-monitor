# Step 4: onepack-view

**원패킹 분석 화면 (별도 화면, 인쇄 가능한 장표)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/docs/UI_GUIDE.md`
- `/packages/shared/src/types.ts`
- `/apps/web/src/App.tsx`
- `/apps/web/src/api.ts`
- `/apps/web/src/views/route.ts`
- `/apps/web/src/views/route.test.ts`
- `/apps/web/src/views/SummaryView.tsx`
- `/apps/web/src/views/summaryText.ts`
- `/apps/web/src/styles.css`
- `/apps/server/src/main.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

물류창고의 DAS는 고객(여권)별로 물건을 모아(원패킹) 인도장으로 보낸다. 그런데 한 고객의 물건이 인도장에 **여러 번에 나뉘어 접수**되는 경우가 있다
(예: 고객번호 A0024의 빌 13건 중 7건은 12-14 20:54, 6건은 12-15 00:23 접수). 인도장은 나뉘어 온 물건을 고객번호별로 다시 합치는 작업을 해야 하고, 현장은 이 일에 시간과 인력이 많이 든다고 말한다.
확인하려는 가설: **한 번에 도착한 고객(원패킹)은 나뉘어 도착한 고객(분할)보다 미인도 비율이 낮고 인도까지 걸리는 시간이 짧다.**

용어 (사용자 결정 2026-12-15):
- 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(`DLV_CUST_NO`)의 빌들.
- 접수일시: 빌이 인도장접수(처리상태 P13, 빌상태/위치 `02/31`)가 된 `CHG_HIST_TM`을 **분 단위로 자른 값** (현장 화면 One Pack분류의 '접수일시'와 같은 단위).
- 회차: 한 고객 묶음에서 서로 다른 접수일시의 개수. **접수일시가 두 가지 이상이면 "분할"**, 하나면 "원패킹". 간격 기준값은 두지 않는다.
- 늦은 빌: 가장 이른 접수일시가 아닌 빌 (인도장이 다시 합쳐야 하는 대상).
- 이번 범위: 계산과 분석 화면(장표)까지. 인도장 화면 패널, 일일 요약 연결, 시뮬레이터의 합치기 작업 모델과 검증 스크립트는 하지 않는다.

## 작업

새 화면 "원패킹 분석" (`#/onepack?date=YYYYMMDD`). `apps/web/src/views/OnePackView.tsx`, 문구 함수 `apps/web/src/views/onePackText.ts` + 테스트, `apps/web/src/views/route.ts`의 `ViewId` · `VIEWS`에 `{ id: 'onepack', label: '원패킹 분석' }` 추가, `apps/web/src/App.tsx`에 연결, `apps/web/src/api.ts`에 `/api/onepack` · `/api/onepack/days` · `/api/onepack/range` 호출 추가.

화면 구성 (위에서 아래로, A4 세로 한 장에 인쇄되게 — 일일 요약 화면의 인쇄 방식을 따른다):
1. 머리: 날짜 고르기(자료가 있는 날짜), "출국일 기준 · 빌 2건 이상 고객 · 접수일시가 다르면 분할" 한 줄 설명, 고객번호 없는 빌 N건 제외 표기.
2. **발생 현황**: 분할 고객 비율(큰 숫자) · 분할 고객 수 / 대상 고객 수 · 다시 합친 물건 수. 인도장별 표(대상 고객 · 분할 고객 · 비율 · 늦은 빌). 시간대별 늦은 빌 수는 CSS 막대(가로 막대 24칸, 라이브러리 없음). 회차 수 분포(1회 / 2회 / 3회 이상).
3. **원패킹 vs 분할**: 표 — 행 = 원패킹 / 분할, 열 = 고객 수 · 미인도 비율 · 다 모인 뒤 인도까지 중앙값(분) · 90% 값(분). 표 아래 판정 한 줄:
   - 'split-worse': "분할 고객의 미인도 비율이 원패킹보다 X%p 높습니다 (95% 구간 A~B%p). 상관관계이며 원인으로 단정할 수 없습니다."
   - 'no-difference': "두 집단의 미인도 비율 차이는 오차 범위 안입니다 (X%p, 구간 A~B%p)."
   - 'onepack-worse': 같은 형식으로 반대 방향.
   - 'insufficient': "비교할 고객 수가 모자랍니다 (원패킹 N명, 분할 M명 · 집단별 최소 K명)."
   빌 수별 표(2~3건 / 4~8건 / 9건 이상)를 그 아래에 둔다.
4. **합치기 작업량 (추정)**: "늦은 물건 N건 × 건당 M분 = 약 H시간" · 인도장별 분. "추정" 표기와 "건당 M분은 설정의 임시값"을 반드시 적는다.
5. **최근 추이**: 최근 14일 표(날짜 · 분할 비율 · 늦은 빌 · 원패킹 미인도 비율 · 분할 미인도 비율). 자료가 하루뿐이면 표 대신 "자료가 쌓이면 표시됩니다".
6. 각주: "다 모인 뒤 인도까지 시간은 고객 대기시간이 아닙니다 (고객이 온 시각 자료 없음)" · "시뮬레이터 자료일 때: 분할 발생은 가정값으로 만든 것이며 실제 현장 수치가 아닙니다".

문구 함수 (순수 함수, 테스트 포함):
```ts
export function verdictLine(a: Pick<OnePackAnalysis, 'verdict' | 'undeliveredDiff' | 'onePack' | 'split'>, minSample: number): string;
export function workloadLine(w: OnePackAnalysis['workload']): string;   // 예: { lateBills: 45, minPerBill: 4, totalMin: 180, personHours: 3 } → "늦은 물건 45건 × 건당 4분 = 약 3시간 (추정)"
export function pct(v: number | null): string;                           // 0.123 → "12.3%", null → "–"
```
예: verdict 'split-worse', value 0.07, low 0.0202, high 0.1198 → "분할 고객의 미인도 비율이 원패킹보다 7.0%p 높습니다 (95% 구간 2.0~12.0%p). 상관관계이며 원인으로 단정할 수 없습니다."

확인: `npm run dev`로 띄워 화면이 보이는지, 날짜를 바꾸면 값이 바뀌는지, 인쇄 미리보기가 한 장인지 본다. 직접 보지 못했으면 summary에 "눈으로 확인하지 못함"이라고 적는다.
마지막으로 `docs/plan.md` "5단계" 절의 표에 각 작업의 완료 여부와, 시뮬레이터 하루치에서 나온 분할 비율 · 판정을 "시뮬레이터 가정값의 결과"라고 밝혀 적는다.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/onePackText.test.ts apps/web/src/views/route.test.ts
npm run typecheck
npm test
npm run build
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- UI 라이브러리 · 차트 라이브러리를 추가하지 마라. 이유: 순수 CSS만 쓴다 (CLAUDE.md).
- 화면에서 비율 · 구간 · 작업량을 다시 계산하지 마라. 서버가 준 값을 그대로 보여 준다. 이유: 계산은 서버의 순수 함수 한 곳에만 둔다.
- 작업량과 판정을 "추정" · "상관관계" 표기 없이 보여 주지 마라. 이유: 추정값을 실제 값처럼 보이게 하지 않는다.
- 인도장 화면 · 일일 요약 화면을 고치지 마라. 이유: 이번 범위는 별도 분석 화면뿐이다 (사용자 결정).
- 기존 테스트를 깨뜨리지 마라.
