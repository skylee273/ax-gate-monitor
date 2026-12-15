# Step 2: sim-day

## 배경 (이 step만 읽어도 이해되도록)

운영 제보: 시뮬레이터(Mock Gateway)를 KST 자정~오전 9시 사이에 켜면 **전날 날짜**로 하루치 데이터를 만들었다. 원인은 `packages/shared/src/time.ts`의 `kstDayStart`가 UTC 날짜 경계로 내림하던 것이며, **Step 0에서 이미 고쳤다**. Step 1에서는 분석 서버의 백필 시작 시각에 회귀 테스트를 붙였다.

이 step은 시뮬레이터 쪽 회귀 테스트만 추가한다. 시뮬레이터에서 날짜가 정해지는 경로:

```ts
// apps/mock-gateway/src/main.ts
const realDay = kstDayStart(Date.now());
const day0 = process.env.SIM_DATE ? kstDayStart(Date.parse(`${process.env.SIM_DATE}T12:00:00+09:00`)) : realDay;
const live = simulateDay(day0);

// apps/mock-gateway/src/sim.ts
export function simulateDay(dayMs: number, opts?: { scenarios?: Scenario[]; seed?: number; scale?: number }): SimResult {
  const day0 = kstDayStart(dayMs);   // 시드, BILL_NO·VOC_NO 접두(YYMMDD), 모든 이벤트 시각의 기준
```

`main.ts`는 import 하면 바로 HTTP 서버를 띄우므로 테스트에서 import 할 수 없다. `simulateDay`는 시각을 인자로 받는 순수 함수이므로 이것으로 검증한다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/packages/shared/src/time.ts`, `/packages/shared/src/time.test.ts` (Step 0에서 수정·생성)
- `/apps/server/src/engine.test.ts` (Step 1에서 생성. 테스트 작성 방식 참고)
- `/apps/mock-gateway/src/sim.ts` (검증 대상. `SimResult` 구조, 시드·번호 생성 방식을 꼼꼼히 읽는다)
- `/apps/mock-gateway/src/main.ts` (호출 경로 확인용. 읽기만 한다)

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 작업

### 1. 테스트 추가 — `apps/mock-gateway/src/sim.test.ts` (신규)

`simulateDay(dayMs)`의 계약: **`dayMs`가 속한 KST 날짜의 하루치를 만든다. 같은 KST 날짜 안이면 어느 시각을 넘겨도 결과가 같다.**

넣을 검증 (입력은 `Date.parse('2026-12-15T02:00:00+09:00')`처럼 오프셋 명시):

1. **새벽 기동 = 당일 날짜**: `simulateDay(2026-12-15 02:00 KST)`의 결과에서
   - 모든 `events[].row.BILL_NO`가 `'B261215'`로 시작한다 (결함이 있으면 `'B261214'`).
   - `vocs`가 있으면 모든 `VOC_NO`가 `'V261215'`로 시작한다.
2. **같은 날이면 같은 결과**: 2026-12-15의 00:00, 02:00, 08:59, 09:00, 15:20 (KST)을 각각 넘긴 결과가 서로 같다. 전체 deep-equal이 무거우면 `bills`, `events.length`, 첫·마지막 이벤트의 `CHG_HIST_TM`·`BILL_NO` 비교로 충분하다.
3. **날짜가 바뀌면 다른 날**: `simulateDay(2026-12-14 23:59 KST)`의 `BILL_NO`는 `'B261214'`로 시작한다.
4. **`SIM_DATE` 경로 보존**: `simulateDay(Date.parse('2026-12-14T12:00:00+09:00'))`의 `BILL_NO`가 `'B261214'`로 시작한다 (main.ts가 `SIM_DATE`를 정오로 파싱하는 것과 같은 입력).

테스트가 느리면 `opts.scale`로 물량을 줄인다 (예: `{ scale: 0.05 }`). 단, 비교하는 호출끼리는 같은 `opts`를 쓴다. `sim.ts`를 읽고 실제 필드명·구조에 맞춰 단언을 작성하되, 위 네 가지 의도는 모두 유지한다.

### 2. 회귀 테스트가 실제로 결함을 잡는지 확인

`packages/shared/src/time.ts`의 `kstDayStart`를 잠깐 결함 상태(`Math.floor(ms / 86_400_000) * 86_400_000 - KST`)로 되돌려 `npx vitest run apps/mock-gateway/src/sim.test.ts`가 **실패**하는지 확인한 뒤, 반드시 원래대로 복구한다 (`git checkout -- packages/shared/src/time.ts`).

### 3. 구현 코드는 원칙적으로 수정하지 않는다

Step 0의 수정으로 `sim.ts`·`main.ts`는 이미 올바르게 동작해야 한다. 테스트가 실패하면 먼저 테스트의 가정(필드명, 번호 형식)을 `sim.ts`와 대조한다. 그래도 `sim.ts`에 날짜 경계 결함이 따로 있다고 확인되면 그 부분만 고치고 summary에 적는다.

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src/sim.test.ts     # 새 테스트 통과
npm run test                                         # 전체 테스트 통과
npm run typecheck                                    # 타입 오류 없음
git diff --exit-code -- packages/ apps/server/ apps/web/   # 변경 없음 (종료 코드 0)
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (Gateway 원본 컬럼명 유지, 시각은 인자로)
3. 결과에 따라 `phases/kst-day-boundary/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 테스트에서 `apps/mock-gateway/src/main.ts`를 import 하지 마라. 이유: 모듈 최상위에서 하루치를 생성하고 4100 포트로 서버를 띄운다.
- `packages/shared/src/time.ts`를 변경된 채로 남기지 마라. 이유: 2번의 확인용 되돌림이 커밋되면 결함이 다시 들어간다. AC의 `git diff --exit-code`가 이를 검사한다.
- 테스트에서 `Date.now()`나 가짜 타이머를 쓰지 마라. 이유: 실행 시각에 따라 결과가 달라지면 자정~09시 구간 결함을 재현할 수 없다.
- 시뮬레이터의 시나리오·물량·시드·번호 형식·컬럼명(`BILL_NO`, `CHG_HIST_TM` 등)을 바꾸지 마라. 이유: 생성 데이터가 달라지면 분석 서버의 평시 기준선과 데모 수치가 모두 바뀐다.
- `main.ts`의 `SIM_DATE`·`SIM_START` 처리 방식을 바꾸지 마라. 이유: 이번 결함과 무관하며 정오 파싱은 수정 전후 모두 올바르다.
- 기존 테스트를 깨뜨리지 마라
