# Step 5: daily-summary-api

**일일 요약 API**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/history.ts`
- `/apps/server/src/forecast/accuracy.ts`
- `/apps/server/src/main.ts`
- `/apps/server/src/engine.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/time.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

본사 운영 · CS가 하루를 돌아보는 요약을 이력에서 만든다. `apps/server/src/summary.ts`, 테스트, 라우트.

```ts
export interface DailySummary {
  /** YYYYMMDD */
  date: string;
  clusters: {
    id: ClusterId; name: string;
    /** 주의 · 정체였던 시간(분). 10분 간격 기록 수 × 10 */
    warnMin: number; jamMin: number;
    /** 가장 나빴던 시각과 그때의 평균 체류 · 비율 */
    worst: { at: string; avgDwellMin: number; ratio: number } | null;
    /** 정체 구간 [시작, 끝] 목록 (ISO) */
    jamSpans: [string, string][];
    vocTotal: number;
  }[];
  /** 그날의 인사이트 헤드라인 (시간순, 연속 중복 제거) */
  headlines: { at: string; text: string }[];
  accuracy: AccuracySummary | null;
  /** 이력이 비어 있는 시간(분). 서버가 꺼져 있던 구간 */
  gapMin: number;
}
export function buildDailySummary(date: string, records: HistoryRecord[], names: Record<ClusterId, string>, targetWaitMin: number): DailySummary;
```

- 라우트: `GET /api/summary?date=YYYYMMDD` (없으면 오늘, 시뮬레이터/Gateway 시각 기준). 그날 기록이 하나도 없으면 404.
- `GET /api/summary/days` → 이력이 있는 날짜 목록.
- `vocTotal`은 `clusters` 기록의 `voc1h`를 1시간 간격으로 뽑아 합한다 (10분마다 겹쳐 세지 않게).

테스트 (`apps/server/src/summary.test.ts`): 손으로 만든 기록으로 정체 시간(분), 정체 구간 병합(10분 간격이 이어지면 한 구간), 가장 나빴던 시각, 기록 공백 계산.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/summary.test.ts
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

- 요약 문장을 AI로 새로 생성하지 마라. 이유: 요약은 기록된 수치와 그날 이미 만들어진 헤드라인만 쓴다. 재현 가능해야 한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
