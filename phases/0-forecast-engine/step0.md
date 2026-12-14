# Step 0: flight-api

**항공편 운항 정보 API**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/docs/api/gateway-spec.md`
- `/packages/shared/src/types.ts`
- `/apps/mock-gateway/src/sim.ts`
- `/apps/mock-gateway/src/main.ts`
- `/apps/server/src/gateway.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

인도장 수령 수요를 예측하려면 편별 출발 시각과 그 변경(지연)을 알아야 한다. Gateway 규격에 운항 정보 조회를 추가하고, Mock Gateway와 서버 클라이언트에 구현한다.

1. `packages/shared/src/types.ts`에 타입 추가 (`⚠ 가정 스키마` 주석 필수):

```ts
export interface FlightRow {
  FLGT_NO: string;
  /** 출발 예정일 YYYYMMDD (KST) */
  DPTR_DT: string;
  /** 계획 출발시각 YYYYMMDDHH24MI */
  SCHD_DPTR_DTTM: string;
  /** 변경 출발시각. 변경이 없으면 null */
  ESTM_DPTR_DTTM: string | null;
  TMNL_CD: 'T1' | 'CON' | 'T2';
  BRDG_GATE_NO: string | null;
  /** SCH 예정 · DLY 지연 · DEP 출발 · CNL 결항 */
  FLGT_STAT_CD: 'SCH' | 'DLY' | 'DEP' | 'CNL';
  DEST_NM: string | null;
}
```

2. `docs/api/gateway-spec.md`에 `GET /v1/flights?date=YYYYMMDD` 절을 추가한다. 응답은 `FlightRow[]` (하루 전체, 페이지 없음). 이 정보가 없을 때의 대체 방법(판매빌 헤더의 `DPTR_DTTM`만 사용, 지연 반영 불가)도 적는다.

3. `apps/mock-gateway/src/sim.ts`: `SimResult`에 `flights: FlightRow[]`를 추가한다.
   - 시뮬레이션 당일 운항편은 **판매빌 헤더와 일치**해야 한다. 같은 `FLGT_NO`의 헤더 `DPTR_DTTM`은 그 편의 `SCHD_DPTR_DTTM`과 같다.
   - 전체 편의 약 10%는 15~60분 지연(`ESTM_DPTR_DTTM` 설정, `DLY`)으로 만든다. 지연 여부는 시드로 결정되어 재현 가능해야 한다.
   - `export function scheduleFor(dayMs: number, seed?: number): FlightRow[]`를 내보낸다. 시뮬레이션 당일이 아닌 날짜에도 같은 규모의 스케줄을 날짜 시드로 만들어 준다 (다음 날 예측용).

4. `apps/mock-gateway/src/main.ts`: `GET /v1/flights` 라우트. `date`가 시뮬레이션 당일이면 `SimResult.flights`, 아니면 `scheduleFor`. 당일 응답에서 `FLGT_STAT_CD`는 시뮬레이터 현재 시각 기준으로 계산한다 (출발시각이 지났으면 `DEP`). `profile=normal`이면 지연 없는 스케줄.

5. `apps/server/src/gateway.ts`: `flights(date: string): Promise<FlightRow[]>` 추가.

6. 테스트 (`apps/mock-gateway/src/sim.test.ts` 신규): 헤더의 모든 `FLGT_NO`가 `flights`에 있고 출발시각이 일치하는지, 같은 시드로 두 번 만들면 결과가 같은지, `scheduleFor`가 다른 날짜에 비어 있지 않은 스케줄을 주는지.

## Acceptance Criteria

```bash
npx vitest run apps/mock-gateway/src/sim.test.ts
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

- 기존 `bill-loc-hist` · `bill-headers` · `voc` 응답 형식을 바꾸지 마라. 이유: 수집기와 기존 테스트가 그 형식에 의존한다
- 시뮬레이터의 기존 빌 · 이벤트 수가 달라지게 난수 호출 순서를 바꾸지 마라. 이유: 평시 기준과 화면 수치가 흔들린다. 운항편 생성에는 별도 RNG 인스턴스를 써라
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
