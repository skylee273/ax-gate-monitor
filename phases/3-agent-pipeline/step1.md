# Step 1: agent-feed-api

**에이전트용 자료 조회 API (서버)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/01-collect/GUIDE.md`
- `/agents/02-congestion/GUIDE.md`
- `/agents/03-forecast/GUIDE.md`
- `/apps/server/src/main.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/mask.ts`
- `/apps/server/src/signals.ts`
- `/apps/server/src/forecast/index.ts`
- `/packages/shared/src/types.ts`
- `/scripts/agents/check_output.py`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

**선행 조건**: 이 phase는 `0-forecast-engine`(예측)과 `2-reliability`의 `voc-masking`(개인정보 가리기) 뒤에 실행한다. 이 step에 필요한 파일이 없으면 직접 만들지 말고 `blocked`로 끝내라 (사유에 없는 파일 경로를 적는다).

에이전트 파이프라인의 ① ② ③이 쓸 자료를 **같은 시점 기준으로 한 번에** 내려 주는 API를 분석 서버에 추가한다.

1. `apps/server/src/agentFeed.ts` — 순수 함수:

```ts
export interface AgentFeed {
  asOf: string;                 // ISO (KST)
  stale: boolean;
  context: { thresholds: Settings['thresholds']; targetWaitMin: number; clusters: { id: ClusterId; name: string; stage: Stage; sla: number }[] };
  billsSummary: { stages: { stage: Stage; name: string; count: number }[]; clusters: { id: ClusterId; count: number }[] };
  congestion: { clusters: { id; name; stage; count; avgDwellMin; sla; ratio; level; trend; baselineRatio: number | null }[]; stages: StageSummary[]; departureRiskTotal: number };
  signals: Signals;             // apps/server/src/signals.ts
  forecast: Forecast | null;
  voc: { seq: number; receivedAt: string; channel: string; type: string; text: string }[];   // text는 가린 본문
}
export function buildAgentFeed(input: { snapshot: Snapshot; signals: Signals; vocs: { t: number; channel: string; type: string; text: string }[]; now: number; windowMin: number }): AgentFeed;
```

- VOC는 최근 `windowMin`분(기본 120) 것만, 시간순. 본문은 `maskPii`를 거친 것만 넣는다.
- `voc` 항목에 VOC 번호 · 빌번호 · 편명 외 식별 값을 넣지 않는다. `seq`는 응답 안에서의 순번이다.
- 등급 · 비율은 스냅샷 값을 그대로 옮긴다. 다시 계산하지 않는다.

2. `apps/server/src/main.ts`: `GET /api/agents/feed?windowMin=120`. 스냅샷이 아직 없으면 503.

3. 테스트 `apps/server/src/agentFeed.test.ts`: 전화번호 · 이름이 든 VOC 본문이 응답에 원문으로 남지 않는다. 응답을 JSON 문자열로 만들었을 때 입력 빌번호가 어디에도 없다. `windowMin` 밖의 VOC가 빠진다. 구간 등급이 스냅샷과 같다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/agentFeed.test.ts
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/3-agent-pipeline/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- VOC 원문을 내려 주는 경로나 옵션(`?raw=1` 등)을 만들지 마라. 이유: 개인정보는 서버 밖으로 가린 상태로만 나간다 (CLAUDE.md CRITICAL)
- 기존 `/api/snapshot` 응답 형식을 바꾸지 마라. 이유: 대시보드가 쓰고 있다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
