# Step 5: split-gate-panel

**인도장 화면에 분할 도착 현황 표시**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/docs/UI_GUIDE.md`
- `/packages/shared/src/types.ts`
- `/apps/web/src/views/GateForecastView.tsx`
- `/apps/web/src/views/forecastText.ts`
- `/apps/web/src/views/forecastText.test.ts`
- `/apps/web/src/styles.css`
- `/apps/web/src/api.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

물류창고의 DAS는 고객(여권)별로 물건을 모아(원패킹) 인도장으로 보낸다. 그런데 한 고객의 물건이 인도장에 **여러 번에 나뉘어 접수**되는 경우가 있다
(예: 고객번호 A0024의 빌 13건 중 7건은 12-14 20:54, 6건은 12-15 00:23 접수). 인도장은 나뉘어 온 물건을 고객번호별로 다시 합치는 작업을 해야 하고, 현장은 이 일에 시간과 인력이 많이 든다고 말한다.
확인하려는 가설: **한 번에 도착한 고객(원패킹)은 나뉘어 도착한 고객(분할)보다 미인도 비율과 인도 대기가 낮다.**

용어:
- 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(`DLV_CUST_NO`)의 빌들.
- 접수 시각: 빌이 인도장접수(처리상태 P13, 빌상태/위치 `02/31`)가 된 `CHG_HIST_TM`.
- 회차: 한 고객 묶음의 접수 시각을 시간순으로 놓고, 앞 빌과의 간격이 `Settings.onePack.splitGapMin`(분)을 넘으면 새 회차로 센다. 회차가 2 이상이면 "분할".
- 늦은 빌: 2회차 이후에 접수된 빌 (인도장이 다시 합쳐야 하는 대상).

## 작업

인도장 관리자가 "지금 합쳐야 할 물건이 얼마나 되고, 물건이 덜 온 고객이 몇 명인지"를 본다. `apps/web/src/views/GateForecastView.tsx`에 패널 하나를 추가한다.

- 제목 "나뉘어 도착한 물건". 고른 인도장의 `snapshot.onePack.byGate` 값으로:
  - "물건이 일부만 온 고객 N명" (partial) — 그중 "출국 M분 이내 K명" (partialAtRisk, M은 `settings.riskWindowMin`)은 강조.
  - "다시 합쳐야 하는 물건 N건" (lateBillsOpen) · "나뉘어 온 고객 N명" (splitOpen).
  - "물건이 다 온 고객 N명" (ready).
- `snapshot.onePack`이 null이면 패널 자리에 "고객번호 자료가 없어 계산하지 않음"을 표시한다. `noKey`가 0보다 크면 "고객번호 없는 빌 N건 제외"를 작게 적는다.
- 문구를 만드는 함수는 `apps/web/src/views/forecastText.ts`에 순수 함수로 두고 테스트한다:
  ```ts
  export function splitPanelLines(g: Snapshot['onePack']['byGate'][number] | undefined, riskWindowMin: number): { text: string; emphasis: boolean }[];
  ```
  예: `{ partial: 12, partialAtRisk: 3, lateBillsOpen: 20, splitOpen: 5, ready: 40, waiting: 8 }`, 120 → 첫 줄 "물건이 일부만 온 고객 12명 (출국 120분 이내 3명)" emphasis true.
- 스타일은 `apps/web/src/styles.css`의 기존 패널 클래스를 쓴다.

확인: `npm run dev`로 띄워 인도장 화면에서 패널이 보이고 인도장을 바꾸면 숫자가 바뀌는지 본다. 화면을 직접 보지 못했으면 summary에 "눈으로 확인하지 못함"이라고 적는다.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/forecastText.test.ts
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

- UI 라이브러리나 새 의존성을 추가하지 마라. 이유: 순수 CSS만 쓴다 (CLAUDE.md).
- 화면에서 수치를 다시 계산하지 마라. 서버가 준 값을 그대로 보여 준다. 이유: 계산은 서버의 순수 함수 한 곳에만 둔다.
- 기존 테스트를 깨뜨리지 마라.
