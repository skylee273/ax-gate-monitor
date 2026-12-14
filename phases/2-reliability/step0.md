# Step 0: history-store

**이력 파일 저장**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/engine.ts`
- `/apps/server/src/settings.ts`
- `/apps/server/src/aggregate.ts`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/time.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

지금은 서버 메모리에만 있어 재시작하면 추이와 기록이 사라진다. 날짜별 JSONL 파일에 쌓는 저장소를 만든다 (ADR-005). `apps/server/src/history.ts`와 테스트, `engine.ts`의 연결만 다룬다.

```ts
export type HistoryRecord =
  | { kind: 'clusters'; t: number; items: { id: ClusterId; count: number; avgDwellMin: number; ratio: number; level: Level; voc1h: number }[] }
  | { kind: 'forecast'; t: number; gate: GateCode; bucketStart: number; arrivals: number; pickups: number; waitMin: number; requiredCounters: number; counters: number }
  | { kind: 'actual'; t: number; gate: GateCode; bucketStart: number; arrivals: number; delivered: number; avgWaitMin: number | null }
  | { kind: 'insight'; t: number; headline: string; source: string };

export class HistoryStore {
  constructor(dir: string);
  /** 한 줄 추가. 파일은 기록의 t가 속한 KST 날짜 (YYYYMMDD.jsonl) */
  append(rec: HistoryRecord): Promise<void>;
  /** 날짜 범위의 기록을 시간순으로 읽는다. 깨진 줄은 건너뛴다 */
  read(fromDay: string, toDay: string, kind?: HistoryRecord['kind']): Promise<HistoryRecord[]>;
  /** keepDays보다 오래된 파일 삭제 */
  prune(now: number, keepDays: number): Promise<number>;
}
```

`engine.ts` 연결:
- 저장 위치는 환경변수 `HISTORY_DIR` (기본 `apps/server/data/history`). `.env.example`에 추가한다.
- `clusters` 기록은 **시뮬레이터/Gateway 시각 기준 10분마다** 1건 (수집 주기마다 쓰지 않는다).
- 인사이트가 새로 만들어질 때 `insight` 1건.
- 하루 한 번 `prune` (보관 기본 35일, `HISTORY_KEEP_DAYS`).
- 쓰기 실패는 경고 로그만 남기고 수집을 멈추지 않는다.

테스트 (`apps/server/src/history.test.ts`, 임시 디렉터리 사용): 자정을 넘는 기록이 날짜별 파일로 나뉘는지, 깨진 줄이 섞여도 나머지를 읽는지, `kind` 필터, `prune`이 오래된 파일만 지우는지.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/history.test.ts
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

- DB 라이브러리(sqlite 등)를 추가하지 마라. 이유: ADR-005에서 파일 저장으로 정했다
- 스냅샷 전체를 저장하지 마라. 이유: 1건이 수십 KB라 하루에 수십 MB가 쌓인다. 위에 정의한 요약 기록만 쓴다
- 빌번호 · VOC 본문을 이력에 쓰지 마라. 이유: 이력 파일은 장기 보관된다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
