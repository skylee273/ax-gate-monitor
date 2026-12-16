# Step 0: history-store

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — CRITICAL 규칙, 특히 TDD · 시각 처리 · 외부 의존성 규칙
- `/docs/ARCHITECTURE.md` — `apps/server/src/history.ts`의 위치와 역할("이력 저장")
- `/docs/ADR.md` — ADR-005(이력은 날짜별 JSONL 파일에 저장)
- `/packages/shared/src/time.ts` — KST 변환 함수. `formatDbTime(ms, 8)`이 epoch ms를 KST 기준 `YYYYMMDD`로 바꾼다
- `/apps/server/src/settings.ts` — 이 서버에서 파일을 다루는 기존 방식(`node:fs/promises`, `mkdir(..., { recursive: true })`)
- `/apps/server/src/server.test.ts` — 테스트 작성 방식(Vitest, `@ax/shared` import, 상대 import는 `.js` 확장자)

## 배경

서버를 재시작하면 추이 기록이 모두 사라진다. DB를 두지 않고 날짜별 파일에 한 줄씩 쌓는 저장소를 만든다(ADR-005).
이번 step은 **저장소 클래스와 테스트만** 만든다. 엔진 · 라우트에 연결하지 않는다.

## 작업

만들 파일은 두 개뿐이다.

- `apps/server/src/history.test.ts` (먼저 작성 — TDD)
- `apps/server/src/history.ts`

### 인터페이스 (그대로 지킬 것)

```ts
export interface HistoryRecord {
  kind: string;
  /** epoch ms */
  t: number;
  [key: string]: unknown;
}
export class HistoryStore {
  constructor(dir: string);
  append(rec: HistoryRecord): Promise<void>;
  /** fromDay ~ toDay (YYYYMMDD, 양끝 포함)의 기록을 시간순으로. kind를 주면 그 종류만 */
  read(fromDay: string, toDay: string, kind?: string): Promise<HistoryRecord[]>;
  /** 보관 기간보다 오래된 파일을 지우고, 지운 파일 수를 돌려준다 */
  prune(now: number, keepDays: number): Promise<number>;
}
```

export 이름 · 인자 순서 · 반환 타입을 바꾸지 마라. 내부 구현(private 헬퍼 등)은 재량이다.

### 규칙

**파일 배치**
- 파일은 `{dir}/YYYYMMDD.jsonl`, 한 줄에 기록 하나(JSON), 줄 끝은 `\n`.
- 날짜는 기록의 `t`를 **한국 시간(KST, +09:00 고정)** 으로 본 날짜다. 서버의 로컬 타임존이나 UTC 날짜가 아니다.
  날짜 계산은 `@ax/shared`의 `formatDbTime(t, 8)`을 쓴다. `Date`의 로컬 타임존 메서드(`getDate()`, `toLocaleDateString()` 등)로 직접 계산하지 마라.
- 생성자는 파일 시스템을 건드리지 않는다. `dir`이 없으면 `append` 때 중간 경로까지 만들어 쓴다.

**append**
- 기록 하나를 한 번의 append 쓰기(`JSON.stringify(rec) + '\n'`)로 덧붙인다. 파일 전체를 읽어서 다시 쓰지 마라. 이유: 기존 기록이 유실될 수 있고 파일이 커질수록 느려진다.
- `await` 없이 연달아 호출해도(`Promise.all`) 기록이 하나도 빠지지 않고 각 줄이 온전한 JSON이어야 한다.
- `t`가 유한한 숫자가 아니거나 `kind`가 문자열이 아니면 아무것도 쓰지 않고 reject한다. 이유: 날짜를 정할 수 없는 기록이 엉뚱한 파일에 쌓이면 안 된다.

**read**
- `fromDay` ≤ 파일 날짜 ≤ `toDay`인 파일만 읽는다(양끝 포함). 날짜 범위의 날을 하나씩 순회하지 말고 폴더 목록에서 이름으로 골라라. 이유: 범위가 넓어도 존재하는 파일 수만큼만 일한다.
- 결과는 `t` 오름차순. 한 파일 안에 `t`가 뒤섞여 기록돼 있어도 전체 결과가 시간순이어야 하고, `t`가 같은 기록은 기록된 순서(파일 날짜순 → 줄 순서)를 유지한다.
- 깨진 줄은 건너뛰고 나머지를 돌려준다. 깨진 줄: 빈 줄 · 공백뿐인 줄, JSON이 아닌 줄(쓰다 끊긴 마지막 줄 포함), JSON이지만 기록 모양이 아닌 줄(객체가 아니거나 `kind`가 문자열이 아니거나 `t`가 유한한 숫자가 아님). 깨진 줄 때문에 throw하지 마라.
- `kind`를 주면 `kind`가 정확히 일치하는 기록만 돌려준다.
- 폴더가 없거나, 해당 날짜 파일이 없거나, `fromDay > toDay`이면 빈 배열이다. throw하지 않는다. `read`는 폴더를 만들지 않는다.
- 기록의 추가 필드(`kind`, `t` 외)는 append한 그대로 돌려준다.

**prune**
- 오늘(= `now`의 KST 날짜)을 포함해 최근 `keepDays`일의 파일은 남기고, 그보다 오래된 날짜의 파일만 지운다. 지운 파일 수를 돌려준다.
  예: `now`가 KST 2026-03-10 어느 시각이고 `keepDays = 3`이면 `20260308` · `20260309` · `20260310`(과 그 이후 날짜)은 남고 `20260307.jsonl` 이전은 지워진다.
- 경계 날짜는 `formatDbTime(now - (keepDays - 1) * 86_400_000, 8)`로 구한다(KST는 서머타임이 없어 하루가 항상 24시간).
- 대상은 이름이 정확히 `숫자 8자리 + .jsonl`이고 실재하는 날짜인 **일반 파일**뿐이다. 그 밖의 것(`notes.txt`, `settings.json`, `20260307.jsonl.bak`, `2026030.jsonl`, `20261340.jsonl`, 같은 이름의 하위 폴더 등)은 얼마나 오래됐든 건드리지 않는다.
- 파일의 수정 시각(mtime)으로 판단하지 마라. 이유: 복사 · 백업 복원으로 mtime이 바뀌어도 파일 이름의 날짜가 기준이어야 한다.
- `keepDays`가 1 이상의 정수가 아니면 아무것도 지우지 않고 `RangeError`로 reject한다. 이유: 잘못된 설정값(0, 음수, NaN)으로 오늘 기록까지 지워지는 사고를 막는다.
- 폴더가 없으면 0을 돌려준다.
- `Date.now()`를 부르지 마라. 현재 시각은 인자 `now`로만 받는다(CLAUDE.md CRITICAL 규칙).

### 테스트 (`apps/server/src/history.test.ts`)

구현보다 먼저 작성하고, 실패하는 것을 확인한 뒤 구현하라. 테스트 이름은 한국어로 쓴다.

- 테스트마다 `mkdtemp(join(tmpdir(), ...))`로 임시 폴더를 만들고 `afterEach`에서 `rm(..., { recursive: true, force: true })`로 지운다. 저장소 안의 경로(`apps/server/data/` 등)에 쓰지 마라.
- 손으로 계산한 값을 그대로 넣는다. 최소한 아래 경우를 다룬다.
  1. **KST 날짜 경계**: `t = Date.UTC(2026, 0, 1, 14, 59, 59, 999)`(KST 1월 1일 23:59:59.999)는 `20260101.jsonl`에, `t = Date.UTC(2026, 0, 1, 15, 0, 0)`(KST 1월 2일 00:00)는 `20260102.jsonl`에 쌓인다. 실제 파일 이름과 줄 내용을 `readFile`/`readdir`로 직접 확인한다.
  2. 존재하지 않는 중첩 폴더(`{tmp}/a/b`)를 `dir`로 줘도 `append`가 만들어 쓴다.
  3. 같은 날 여러 번 append하면 한 파일에 한 줄씩 늘고, 추가 필드가 `read`에서 그대로 돌아온다.
  4. `read` 범위가 양끝을 포함하고, 범위 밖 날짜는 빠지며, 여러 날 + 뒤섞인 `t`에서도 결과가 시간순이다.
  5. `kind` 필터.
  6. 깨진 줄: 테스트에서 파일을 직접 만들어 정상 줄 사이에 빈 줄, `{"kind":"a","t":` 같은 끊긴 줄, `not json`, `123`, `null`, `{"kind":"a"}`(t 없음)을 섞고 정상 기록만 돌아오는지 확인한다.
  7. 없는 폴더 · 없는 날짜 · `fromDay > toDay`는 빈 배열.
  8. `Promise.all`로 50건을 동시에 append한 뒤 `read`하면 50건이 모두 있다.
  9. **prune**: 위 `keepDays = 3` 예제대로 남는 파일 · 지워지는 파일 · 반환값을 확인한다. `now`를 KST 자정 직후(예: `Date.parse('2026-03-10T00:00:30+09:00')`)로 줘서 UTC 날짜(3월 9일)가 아니라 KST 날짜가 기준임을 확인한다. `keepDays = 1`이면 오늘 파일만 남는다.
  10. prune이 날짜 형식이 아닌 이름(`notes.txt`, `20260101.jsonl.bak`, `2026010.jsonl`)을 지우지 않는다. 없는 폴더는 0.
  11. `keepDays`가 `0`, `-1`, `1.5`, `NaN`이면 `RangeError`로 reject하고 파일이 하나도 지워지지 않는다.
  12. `t`가 `NaN`인 기록의 append는 reject하고 파일이 생기지 않는다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/history.test.ts   # 새 테스트 통과
npm run typecheck                                 # 전 워크스페이스 타입 에러 없음
npm run test                                      # 기존 테스트 포함 전체 통과
git status --porcelain                            # 변경은 history.ts, history.test.ts, phases/history-store/index.json 뿐
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가? (`apps/server/src/history.ts`)
   - ADR 기술 스택을 벗어나지 않았는가? (새 의존성 없음, `node:fs/promises` · `node:path` · `@ax/shared`만 사용)
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (`Date.now()` 미사용, KST 변환은 `packages/shared/src/time.ts` 사용, 테스트 먼저)
3. 결과에 따라 `phases/history-store/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (생성한 파일과 export 이름, 유효하지 않은 `keepDays`/기록 처리 방식을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `engine.ts`, `main.ts` 등 기존 서버 코드에서 `HistoryStore`를 import하거나 연결하지 마라. 이유: 이번 범위는 저장소와 테스트뿐이고, 엔진 연결은 별도 작업이다.
- `history.ts`, `history.test.ts` 외의 소스 · 설정 · 문서 파일(`packages/shared` 포함, `.env.example`, `package.json`)을 수정하지 마라. 이유: 필요한 KST 변환(`formatDbTime`)은 이미 있고, 범위 밖 변경은 리뷰 대상을 넓힌다.
- 새 의존성을 추가하지 마라. 이유: CLAUDE.md 규칙이며 Node 내장 모듈로 충분하다.
- `Date.now()`와 로컬 타임존 `Date` 메서드를 `history.ts`에서 쓰지 마라. 이유: 시뮬레이터 시각으로 재현할 수 있어야 하고, 서버 타임존이 KST가 아니어도 날짜가 같아야 한다.
- 기록 내용(`rec`의 필드 값)을 로그로 출력하지 마라. 이유: 이후 이벤트 기록에 VOC 유래 텍스트가 섞일 수 있고, 원문을 로그에 남기지 않는 것이 프로젝트 규칙이다.
- 테스트에서 저장소 안의 폴더에 파일을 만들지 마라. 이유: 테스트 잔여물이 작업 트리에 남거나 실제 이력 폴더(`apps/server/data/history/`)를 오염시킨다.
- 기존 테스트를 깨뜨리지 마라
