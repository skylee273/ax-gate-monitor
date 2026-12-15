# Step 1: sim-split

**시뮬레이터에 분할 도착과 인도장 합치기 작업을 넣는다**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/plan.md` ("5단계 · 원패킹 분할 도착 분석" 절)
- `/knowledge/INDEX.md`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/sim.test.ts`
- `/apps/mock-gateway/src/main.ts`
- `/packages/shared/src/types.ts`
- `/docs/domain-rules.md`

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

지금 시뮬레이터는 빌마다 따로 인도장에 도착하고, 창구는 빌 단위로 처리한다. 분석을 검증하려면 **정답을 아는** 분할 도착이 필요하다.

1. 원패킹(P10) 이후를 고객 묶음 단위로 움직인다: 같은 고객의 빌은 원패킹이 끝나는 시각 중 가장 늦은 시각에 함께 다음 단계로 넘어간다(= 한 번에 도착).
2. 분할 원인을 넣는다. 고객 묶음마다 별도 난수 흐름으로 정한다 (값은 상수 + "임시값" 주석):
   - 판매가 늦은 빌: 묶음의 다른 빌보다 판매가 90분 이상 늦은 빌은 기다리지 않고 다음 배차로 따로 간다.
   - 원패킹 일괄 처리 시나리오(`onePackBatch`)가 켜진 시간대에 걸린 묶음은 30% 확률로 일부 빌이 다음 배차로 밀린다.
   - 그 밖에 5% 확률로 무작위 분할.
3. 인도장 합치기 작업: 늦은 빌(2회차 이후 접수)은 접수 뒤 **합치기 시간**(빌 1건당 평균 4분, 임시값)이 지나야 인도 가능해진다. 고객 묶음은 **모든 빌이 인도 가능**해져야 창구 줄에 설 수 있다 (`queuedAt = max(고객이 온 시각, 마지막 빌이 인도 가능해진 시각)`). 출국 전에 줄에 서지 못한 묶음은 지금 규칙대로 미인도가 된다.
4. 정답 자료: `SimResult['truth']`에 추가
   ```ts
   customers: { key: string; gate: GateCode; custNo: string; billNos: string[]; batches: number; split: boolean;
                customerAt: number; readyAt: number | null; deliveredAt: number | null; undelivered: boolean;
                /** 고객이 온 뒤 인도까지 기다린 시간(분). 미인도면 null */ waitMin: number | null }[];
   ```
   Mock Gateway의 검증용 경로(`apps/mock-gateway/src/main.ts`에서 truth를 내주는 기존 경로)에 함께 내보낸다.
5. `docs/domain-rules.md`에 "분할 도착과 합치기(시뮬레이터 가정)" 절을 추가해 위 규칙과 임시값을 적는다. 실제 현장 규칙이 아니라 검증용 가정임을 밝힌다.

테스트: 분할 원인을 모두 끈 설정에서는 모든 고객이 1회차 · 늦은 빌이 있는 고객의 `readyAt`은 마지막 접수 + 합치기 시간 이상 · 같은 시드 재현 · truth의 분할 고객 비율이 5~40% 사이(임시값이 비현실적으로 치우치지 않았는지).

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src/sim.test.ts
npm run typecheck
npm test
npm run backtest || true   # 바뀐 수치를 summary와 실행 로그에 적는다
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. CLAUDE.md의 CRITICAL 규칙(순수 함수, 원본 컬럼명, 추정 표기, 개인정보, 기준값은 Settings)을 어기지 않았는지 확인한다.
3. 위험 경로(`review/config.json`의 riskPaths)를 건드렸으면 CLAUDE.md "검토" 절의 순서대로 검토를 받는다.
4. `phases/4-onepack-split/index.json`의 이 step을 업데이트한다: 성공 → `"completed"` + `"summary"`(다음 step이 쓸 파일 · 함수 이름 · 결정), 3회 시도 후 실패 → `"error"` + `"error_message"`, 사람이 필요한 일 → `"blocked"` + `"blocked_reason"` 후 즉시 중단.

## 금지사항

- 기존 난수 흐름(`rnd`)의 호출 순서를 바꾸지 마라. 이유: 분할과 무관한 빌 · VOC까지 달라져 이전 검증과 비교할 수 없게 된다.
- 예측 검증의 기준값 · 판정을 바꾸지 마라. 수치가 나빠지면 그대로 기록하라. 이유: 합격선은 사람 승인 없이 바꾸지 않는다.
- 분할 고객이 반드시 더 나쁜 결과가 나오도록 결과값을 직접 조작하지 마라. 합치기 시간이라는 원인만 넣고 결과는 대기열이 정하게 둔다. 이유: 분석이 원인을 되찾는지 보려는 것이다.
- 기존 테스트를 깨뜨리지 마라.
