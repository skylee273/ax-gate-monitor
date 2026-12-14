# Step 9: agent-result-api

**에이전트 결과 받기 API (서버)**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/06-verify-report/GUIDE.md`
- `/apps/server/src/main.ts`
- `/apps/server/src/engine.ts`
- `/apps/server/src/insight.ts`
- `/packages/shared/src/types.ts`
- `/apps/web/src/components/BottomPanels.tsx`
- `/apps/web/src/dev/fixture.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

에이전트 파이프라인의 결과를 분석 서버가 받아 화면에 내보낸다.

1. `packages/shared/src/types.ts`: `Insight`의 출처 값에 `'agents'`를 추가하고, 선택 항목 `agentRun?: { runId: string; gate: string[]; hq: string[]; receivedAt: string }`을 추가한다. 기존 화면이 쓰는 항목(헤드라인 · 근거 카드 · 권고)은 유지한다.

2. `apps/server/src/agentResult.ts` (순수 함수):

```ts
export const AgentResultSchema: z.ZodType<AgentResult>;   // { runId, asOf, report: { gate: string[]; hq: string[] }, analysis: {...} }
/** 에이전트 분석을 화면용 Insight로 바꾼다 */
export function toInsight(r: AgentResult, receivedAt: number): Insight;
/** 에이전트 결과가 아직 쓸 만한가. 받은 지 maxAgeMin(기본 45분)이 넘었으면 false */
export function isFresh(receivedAt: number, now: number, maxAgeMin?: number): boolean;
```

3. `apps/server/src/main.ts`: `POST /api/agents/result`. 형식이 틀리면 400. `SETTINGS_ADMIN_TOKEN`이 설정되어 있으면 `x-admin-token`이 맞아야 한다 (설정 변경과 같은 보호. 해당 확인 함수가 이미 있으면 그것을 쓴다).

4. `apps/server/src/engine.ts`: 스냅샷의 `insight`는 **신선한 에이전트 결과가 있으면 그것을**, 없거나 오래됐으면 기존 방식(직접 AI 호출 또는 규칙 기반)을 쓴다. 에이전트 결과를 받으면 바로 스냅샷을 다시 만들어 내보낸다.

5. 웹: 원인 카드(`BottomPanels.tsx`의 `DelayCause`)의 출처 표기에 "에이전트 분석 · 15:32" 형식을 추가한다. 다른 배치는 바꾸지 않는다.

6. 테스트 `apps/server/src/agentResult.test.ts`: 형식 검증(줄 수 초과 · 항목 누락 거절), `toInsight` 변환, `isFresh` 경계.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/agentResult.test.ts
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
3. 결과에 따라 `phases/3-agent-pipeline/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 에이전트 결과를 받았다고 기존 인사이트 생성 경로를 지우지 마라. 이유: 파이프라인이 멈추면 화면이 비게 된다
- 받은 문장을 서버에서 고쳐 쓰지 마라. 이유: 검증을 통과한 문구 그대로 나가야 한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
