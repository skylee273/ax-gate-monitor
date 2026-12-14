# Step 3: stale-data

**수집 이상 표시**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/engine.ts`
- `/apps/server/src/aggregate.ts`
- `/packages/shared/src/types.ts`
- `/apps/web/src/components/Header.tsx`
- `/apps/web/src/App.tsx`
- `/apps/web/src/views/GateForecastView.tsx`
- `/apps/web/src/api.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

Gateway가 늦거나 멈췄을 때 오래된 수치를 지금 값처럼 보이지 않게 한다.

서버:
- `Snapshot.collector`에 `stale: boolean`과 `staleMin: number`(마지막 성공 수집 이후 분) 추가. 마지막 성공 수집이 수집 주기의 3배보다 오래됐으면 `stale: true`.
- 수집에 실패해도 스냅샷은 계속 내보내되(`asOf`는 마지막 성공 시각 기준으로 흘러감), `stale`이면 `forecast`의 각 인도장에 `stale: true`를 표시한다 (`GateForecast.stale?: boolean`).
- 판정은 순수 함수 `isStale(lastOkAt: number | null, now: number, pollMs: number): { stale: boolean; staleMin: number }`로 빼서 `apps/server/src/health.ts`에 둔다.

웹:
- `stale`이면 모든 화면 상단에 띠를 표시한다: "데이터 수집이 7분째 멈춰 있습니다. 아래 수치는 15:42 기준입니다." (기존 `.banner` 스타일, 정체색 계열)
- 인도장 예측 화면의 권고 한 줄은 `stale`일 때 흐리게 하고 "수집 지연으로 예측이 정확하지 않을 수 있습니다"를 붙인다.
- SSE 연결 자체가 끊긴 경우(기존 `conn === 'error'`)도 같은 띠로 "서버와 연결이 끊겼습니다"를 보여 준다.

테스트 (`apps/server/src/health.test.ts`): 한 번도 성공 못함, 주기의 2배(정상), 3배 초과(이상) 경우.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/health.test.ts
npm run build
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/2-reliability/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 수집이 실패했다고 스냅샷 발행을 멈추지 마라. 이유: 화면이 멈춘 채 아무 표시가 없는 것이 가장 위험하다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
