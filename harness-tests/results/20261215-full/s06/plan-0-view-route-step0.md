# Step 0: hash-route

## 배경

대시보드에 관제 화면 외에 인도장 예측, 다음 날 계획, 일일 요약 화면을 추가할 예정이다. 라우터 라이브러리 없이 주소의 해시(`#/gate?g=T1E`)로 화면을 전환한다. 이 step에서는 **해시를 해석하고 만드는 순수 함수만** 만든다. 화면에 연결하는 일은 다음 작업이며 이 step의 범위가 아니다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — 특히 "개발 프로세스"의 TDD 규칙, "새 외부 의존성은 추가하지 않는다"
- `/docs/ARCHITECTURE.md` — `apps/web/src/views/` 의 자리, "상태 관리" 절(화면 상태는 `useState`와 URL 해시)
- `/docs/ADR.md`
- `/apps/web/src/format.ts` — 웹의 순수 함수 모듈 작성 방식(주석·export 스타일) 참고
- `/packages/shared/src/process.test.ts` — 이 저장소의 Vitest 테스트 작성 방식 참고
- `/vitest.config.ts`, `/apps/web/tsconfig.json` — 테스트 포함 경로와 타입 검사 범위

`apps/web/src/views/` 디렉토리는 아직 없다. 이 step에서 처음 만든다. 이전 step은 없다.

## 작업

만들 파일은 두 개뿐이다.

- `apps/web/src/views/route.test.ts` (먼저 작성)
- `apps/web/src/views/route.ts`

### 1. 인터페이스 (그대로 지킬 것)

```ts
export type ViewId = 'monitor' | 'gate' | 'nextday' | 'summary';
export interface Route { view: ViewId; params: Record<string, string> }
export function parseHash(hash: string): Route;
export function toHash(view: ViewId, params?: Record<string, string>): string;
```

이름, 인자, 반환 타입을 바꾸지 마라. 내부 구현과 내부 보조 함수는 재량이다.

### 2. 요청된 규칙 (전부 테스트로 고정할 것)

`parseHash`:

- `'#/gate?g=T1E'` → `{ view: 'gate', params: { g: 'T1E' } }`
- 빈 문자열 `''`, `'#'`, `'#/'`, 모르는 화면 이름(예: `'#/unknown'`, `'#/unknown?g=T1E'`)은 `{ view: 'monitor', params: {} }`. 모르는 화면일 때는 쿼리가 붙어 있어도 params는 빈 객체다.
- 맨 앞 `#`이 없어도 같게 해석한다. `'/gate?g=T1E'`는 `'#/gate?g=T1E'`와 결과가 같다.
- 파라미터 값은 URL 인코딩을 풀어서 돌려준다.
- 같은 키가 여러 번 오면 마지막 값을 쓴다. `'#/gate?g=T1E&g=T2W'` → `params.g === 'T2W'`

`toHash`:

- `toHash('gate', { g: 'T1E' })` → `'#/gate?g=T1E'`
- 파라미터가 없거나(`undefined`) 빈 객체면 `'#/gate'` (끝에 `?`를 붙이지 않는다)
- 파라미터 값은 URL 인코딩한다.

왕복:

- 한글, 공백, `&`가 값에 들어가도 `parseHash(toHash(view, params))`가 `{ view, params }`와 같아야 한다 (`toEqual`). 예: `{ g: '제1터미널 동편', q: 'A&B' }`
- 네 가지 `ViewId` 모두에 대해 왕복을 확인한다.

### 3. 요청에 없어 이 계획에서 정한 세부 규칙

요청이 말하지 않은 입력에 대한 동작이다. 아래대로 구현하고 테스트로 고정하라.

- **`parseHash`는 어떤 문자열에도 예외를 던지지 않는다.** 이유: 해시는 사용자가 주소창에 직접 넣을 수 있는 입력이고, 여기서 던지면 화면 전체가 죽는다. 잘못된 퍼센트 인코딩(예: `'#/gate?g=%E0%A4%A'`, `'#/gate?g=%'`)은 해당 값을 디코딩하지 않은 원문 그대로 돌려준다.
- 화면 이름은 `#/` 뒤부터 첫 `?` 앞까지이고, `ViewId`와 **정확히 일치**해야 한다. 대소문자가 다르거나(`'#/Gate'`) 뒤에 경로가 더 붙으면(`'#/gate/x'`, `'#/gate/'`) 모르는 화면으로 본다.
- 알려진 화면이면 `monitor`도 params를 유지한다. `'#/monitor?x=1'` → `{ view: 'monitor', params: { x: '1' } }`
- 값은 첫 `=`에서만 나눈다. `'#/gate?g=a=b'` → `params.g === 'a=b'`
- `=`가 없는 항목은 값이 빈 문자열이다. `'#/gate?g'` → `{ g: '' }`. 키가 빈 항목(`'&&'`, `'=x'`)은 버린다.
- 키도 값과 같은 방식으로 인코딩·디코딩한다. 이유: 키에 `&`나 `=`가 들어가도 왕복이 깨지지 않게 한다.
- `+`는 공백으로 바꾸지 않고 `+` 그대로 둔다. 공백은 `toHash`에서 `%20`으로 인코딩한다. 값에 `+`가 있어도 왕복이 유지되어야 한다 (`{ q: '1+1' }`).
- `toHash`는 params의 키를 객체의 열거 순서대로 `&`로 잇는다. `toHash('gate', { g: 'T1E', h: '14' })` → `'#/gate?g=T1E&h=14'`
- `toHash`는 화면이 `monitor`여도 `'#/monitor'`를 돌려준다. 빈 해시로 줄이지 않는다.
- 두 함수 모두 인자로 받은 객체를 수정하지 않는다. `parseHash`는 호출마다 새 `params` 객체를 돌려준다.

### 4. 반드시 지킬 핵심 규칙

- **순수 함수.** `window`, `location`, `document`, `history` 등 브라우저 객체를 참조하지 마라. 모듈 최상위에서도 마찬가지다. 이유: Vitest가 브라우저 없이 Node 환경에서 돌고, 다음 작업에서 해시 문자열을 인자로 넘겨 쓰기로 했다. `apps/web/tsconfig.json`에 DOM 타입이 켜져 있어 `window`를 써도 타입 검사는 통과하므로 직접 확인해야 한다.
- 언어 내장 기능(`encodeURIComponent`, `decodeURIComponent` 등)만 쓴다. 새 의존성을 추가하지 마라.
- 화면 이름 목록을 `ViewId` 타입과 런타임 값 두 곳에 따로 적어 어긋나게 만들지 마라. 한쪽에서 다른 쪽이 나오도록 하거나, 어긋나면 타입 검사가 실패하도록 작성하라.

### 5. 진행 순서 (TDD)

1. `route.test.ts`에 위 2·3절의 규칙을 테스트로 먼저 쓴다. 테스트 이름은 한국어로 쓴다.
2. `npx vitest run apps/web/src/views/route.test.ts`를 실행해 실패(모듈 없음)를 확인한다.
3. `route.ts`를 구현해 통과시킨다.

## Acceptance Criteria

```bash
npx vitest run apps/web/src/views/route.test.ts   # 새 테스트 통과
npm run typecheck                                 # 전 워크스페이스 타입 에러 없음
npm run test                                      # 기존 테스트 포함 전체 통과
npm run build                                     # 웹 프로덕션 빌드 성공
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. Grep 도구로 `apps/web/src/views/route.ts`에서 `window|location|document|history`를 검색해 결과가 없는지 확인한다 (주석도 포함해 없도록 한다).
3. `git status`로 `phases/` 밖에서 바뀐 파일이 `apps/web/src/views/route.ts`, `apps/web/src/views/route.test.ts` 둘뿐인지 확인한다. (`phases/` 아래 계획 파일은 아직 커밋 전일 수 있으니 무시한다.)
4. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가? (`apps/web/src/views/`)
   - ADR 기술 스택을 벗어나지 않았는가? (새 의존성 없음)
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (테스트 먼저, 웹이 서버 코드를 import하지 않음)
5. 결과에 따라 `phases/0-view-route/index.json`의 step 0을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (생성한 파일 경로와 export 이름, 3절의 세부 규칙 중 다음 작업이 알아야 할 것을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `App.tsx`, `main.tsx`, `components/` 등 기존 화면 코드를 수정하지 마라. `hashchange` 리스너, 훅(`useRoute` 등), 화면 컴포넌트를 만들지 마라. 이유: 화면 연결은 다음 작업이고, 이 step은 해석·생성 함수만 다룬다.
- 라우터 라이브러리나 쿼리 문자열 라이브러리를 추가하지 마라. `package.json`, `package-lock.json`을 수정하지 마라. 이유: 라우터 없이 해시로 전환하기로 했고, CLAUDE.md가 새 외부 의존성을 금지한다.
- `route.ts`를 `packages/shared`에 두지 마라. 이유: 서버가 쓰지 않는 웹 전용 코드다.
- `ViewId`에 화면을 추가하거나 이름을 바꾸지 마라. 이유: 다음 작업이 이 네 이름을 전제로 한다.
- `vitest.config.ts`, `tsconfig` 파일들을 수정하지 마라. 이유: 현재 설정이 이미 `apps/*/src/**/*.test.ts`를 포함한다.
- 테스트를 통과시키려고 테스트의 기대값을 규칙과 다르게 고치지 마라. 규칙끼리 충돌한다고 판단되면 `blocked`로 끝내고 사유를 적어라.
- 기존 테스트를 깨뜨리지 마라.
