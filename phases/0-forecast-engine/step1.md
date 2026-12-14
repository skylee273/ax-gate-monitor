# Step 1: sim-pickup

**시뮬레이터에 고객 수령 행동과 창구 변수 추가**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/sim.test.ts`
- `/docs/domain-rules.md`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

지금 시뮬레이터는 인도장 대기를 난수(`gateQueue`)로 만든다. 예측을 검증하려면 대기가 **원인**(고객이 오는 시각, 창구 수, 창구당 처리량)에서 나와야 한다. `apps/mock-gateway/src/sim.ts`만 수정한다.

1. 인도장 설정을 시뮬레이터 옵션으로 받는다:

```ts
export interface GateOps { counters: number; perCounterPerHour: number }
export const DEFAULT_GATE_OPS: Record<GateCode, GateOps>; // T1E 6·40, T1W 4·40, CON 3·40, T2 5·40 (임시값)
// simulateDay(dayMs, { scenarios, seed, scale, gateOps? })
```

2. 고객이 인도장에 오는 시각 = 그 편의 실제 출발시각(지연 반영) − 선행시간. 선행시간은 중앙값 약 100분, 대부분 60~150분에 들어오는 분포에서 뽑는다 (기존 `pickupAt` 계산이 있으면 그 분포를 유지하고 이름만 정리한다).

3. 인도(P14) 시각은 인도장별 **창구 대기열**로 정한다. 고객은 온 순서대로 줄을 서고, 창구 `counters`개가 각각 1건당 `60 / perCounterPerHour`분에 처리한다. 물건이 아직 도착하지 않았으면(P13 이전) 도착할 때까지 기다린 뒤 줄에 선다. 기존의 포기 · 미인도(P15) 규칙은 유지한다.

4. 시나리오 `gateT1EStaff`는 난수 대기 대신 **그 시간대에 T1E 창구 수를 절반(올림)으로 줄이는 것**으로 바꾼다.

5. 검증용 정답을 `SimResult.truth`로 내보낸다:

```ts
truth: {
  /** 고객이 인도장에 온 시각 */
  customerArrivals: { t: number; gate: GateCode; billNo: string; flightNo: string }[];
  /** 물건이 인도장에 도착한 시각 (P13) */
  goodsArrivals: { t: number; gate: GateCode; billNo: string }[];
  gateOps: Record<GateCode, GateOps>;
}
```

6. 테스트 (`sim.test.ts`에 추가): 같은 시드에서 모든 인도장의 `counters`를 절반으로 줄이면 P13→P14 평균 시간이 늘어난다. 창구를 충분히 늘리면(예: 50개) 물건이 먼저 도착한 빌의 P13→P14가 "고객이 올 때까지의 시간 + 처리 1건 시간"과 거의 같다.

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src/sim.test.ts apps/server/src/server.test.ts
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/0-forecast-engine/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 빌 생성 · 창고 · 보세운송 단계의 로직을 건드리지 마라. 이유: 이 step의 범위는 인도장 도착 이후뿐이다
- `truth`를 HTTP 응답으로 내보내지 마라. 이유: 실제 Gateway에는 없는 정답 데이터이고, 검증 스크립트가 시뮬레이터를 직접 불러서 쓴다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
