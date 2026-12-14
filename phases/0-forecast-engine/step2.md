# Step 2: forecast-settings

**예측 설정값 추가**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/packages/shared/src/types.ts`
- `/packages/shared/src/levels.ts`
- `/packages/shared/src/clusters.ts`
- `/apps/server/src/settings.ts`
- `/apps/web/src/dev/fixture.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

대기열 계산에 쓰는 운영 기준값을 `Settings`에 추가한다. 화면 입력은 다음 phase에서 만든다. 이 step은 타입 · 기본값 · 검증 · 저장 호환만 다룬다.

1. `packages/shared/src/types.ts`의 `Settings`에 추가:

```ts
/** 인도장별 창구 운영 */
gates: Record<GateCode, { counters: number; perCounterPerHour: number }>;
/** 고객 대기시간 목표(분) */
targetWaitMin: number;
/** 선행시간(출국 몇 분 전에 찾으러 오는가) 기본값. 평시 이력에서 분포를 못 구했을 때만 쓴다 */
pickupLead: { medianMin: number; spreadMin: number };
```

2. `packages/shared/src/levels.ts`의 `DEFAULT_SETTINGS`: `gates`는 T1E 6·40, T1W 4·40, CON 3·40, T2 5·40, `targetWaitMin` 10, `pickupLead` `{ medianMin: 100, spreadMin: 30 }`. 모두 확인 전 임시값이므로 주석으로 밝힌다.

3. `apps/server/src/settings.ts`: zod 스키마에 새 항목 추가 (`counters` 1~50 정수, `perCounterPerHour` 1~300, `targetWaitMin` 1~120, `medianMin` 10~600, `spreadMin` 1~300). **이전 형식의 `settings.json`(새 항목 없음)을 읽어도 실패하지 않고 기본값으로 채워야 한다.**

4. `apps/web/src/dev/fixture.ts` 등 `Settings`를 만드는 곳이 타입 오류 없이 유지되게 한다.

5. 테스트 (`apps/server/src/settings.test.ts` 신규): 새 항목이 없는 파일을 읽으면 기본값이 채워진다. 범위를 벗어난 값은 저장이 거절된다. 저장 후 다시 읽으면 값이 유지된다. 테스트는 임시 디렉터리를 쓴다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/settings.test.ts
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

- `apps/server/data/settings.json`을 테스트에서 직접 쓰지 마라. 이유: 개발자의 실제 설정을 덮어쓴다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
