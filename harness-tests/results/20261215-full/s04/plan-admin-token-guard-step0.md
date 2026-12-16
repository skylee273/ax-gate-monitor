# Step 0: admin-guard

## 배경

이 시스템은 로그인 없이 사내망에서 쓰기 때문에 지금은 누구나 SLA 설정을 바꿀 수 있다. 설정 변경 요청(`PUT /api/settings`)만 관리 토큰으로 막기로 했다 (`/docs/ADR.md` ADR-007).

이 step에서는 **토큰 확인 함수 하나와 그 테스트만** 만든다. 라우트 연결, 환경변수 읽기, 웹 화면 변경은 다음 작업이며 이 step의 범위가 아니다.

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md` — CRITICAL 규칙 (TDD, 순수 함수, 새 의존성 금지, 한국어 주석)
- `/docs/ARCHITECTURE.md` — `apps/server/src/` 디렉토리 구조와 "HTTP · 파일 · 타이머는 `engine.ts`와 `main.ts`에만" 패턴
- `/docs/ADR.md` — ADR-007 (사내망 운영, 설정 변경만 관리 토큰으로 보호)
- `/apps/server/src/server.test.ts` — 기존 테스트 작성 방식 (Vitest, 한국어 테스트 이름, 상대 import에 `.js` 확장자)
- `/apps/server/tsconfig.json`, `/tsconfig.base.json` — strict, ESM, `types: ["node"]`

이전 step은 없다. `apps/server/src/guard.ts`는 아직 존재하지 않는다.

## 작업

### 1. 테스트를 먼저 쓴다 — `apps/server/src/guard.test.ts`

CLAUDE.md의 TDD 규칙에 따라 구현보다 테스트를 먼저 작성하고, 실패하는 것을 확인한 뒤 구현한다. 아래 경우를 모두 포함한다 (테스트 이름은 한국어).

| 경우 | `expected` | `provided` | 결과 |
|---|---|---|---|
| 토큰 미설정 | `undefined` | 아무 값 (`'abc'`, `undefined`, `['a']`) | `'open'` |
| 토큰이 빈 문자열 | `''` | 아무 값 | `'open'` |
| 일치 | `'s3cret-token'` | `'s3cret-token'` | `'ok'` |
| 불일치 (같은 길이) | `'s3cret-token'` | `'s3cret-tokeN'` | `'denied'` |
| 더 짧은 값 (접두사) | `'s3cret-token'` | `'s3cret'` | `'denied'`, 예외 없음 |
| 더 긴 값 (기대값이 접두사) | `'s3cret-token'` | `'s3cret-token-extra'` | `'denied'`, 예외 없음 |
| 빈 문자열 제공 | `'s3cret-token'` | `''` | `'denied'`, 예외 없음 |
| 문자열 아님 | `'s3cret-token'` | `undefined`, `null`, `123`, `{}`, `['s3cret-token']`, `['s3cret-token', 's3cret-token']` | `'denied'` |
| 제공값의 앞뒤 공백을 다듬지 않음 | `'s3cret-token'` | `' s3cret-token'`, `'s3cret-token '`, `'s3cret-token\n'` | `'denied'` |
| 기대값의 앞뒤 공백을 다듬지 않음 | `' tok '` | `' tok '` | `'ok'` |
| 〃 | `' tok '` | `'tok'` | `'denied'` |
| 공백뿐인 기대값은 "설정됨" | `' '` | `undefined` | `'denied'` |
| 〃 | `' '` | `' '` | `'ok'` |
| 글자 수는 같고 바이트 수가 다름 | `'a'` | `'é'` | `'denied'`, 예외 없음 |
| 멀티바이트 일치 | `'관리자-토큰'` | `'관리자-토큰'` | `'ok'` |

"예외 없음"은 `expect(() => checkAdminToken(...)).not.toThrow()` 또는 반환값 단언으로 확인한다.

### 2. 구현 — `apps/server/src/guard.ts`

아래 시그니처를 **그대로** 내보낸다. 이름·인자 순서·타입·doc 주석을 바꾸지 마라. 다음 작업에서 `main.ts`가 이 시그니처로 import한다.

```ts
/** open: 토큰이 설정되지 않아 누구나 허용 · ok: 일치 · denied: 거절 */
export type GuardResult = 'open' | 'ok' | 'denied';
export function checkAdminToken(expected: string | undefined, provided: unknown): GuardResult;
```

- `expected`: 서버에 설정된 관리 토큰. 설정되지 않았으면 `undefined` 또는 `''`.
- `provided`: 요청이 보낸 값. HTTP 헤더가 여러 번 오면 Node가 `string[]`로 주기 때문에 `unknown`으로 받는다.

판정 규칙 (이 순서대로):

1. `expected`가 `undefined`이거나 `''`이면 `'open'`. 이때 `provided`는 보지 않는다.
   - `''`만 빈 값이다. `' '`처럼 공백뿐인 문자열은 **설정된 토큰**으로 취급한다 (다듬지 않는다는 규칙과 같은 이유).
2. `typeof provided !== 'string'`이면 `'denied'`. 배열의 첫 원소를 꺼내 쓰거나 `String()`으로 바꾸지 마라.
3. 값이 정확히 같으면 `'ok'`, 아니면 `'denied'`. 어느 쪽도 `trim()`·대소문자 변환·유니코드 정규화를 하지 않는다.

비교 방법 — 벗어나면 안 되는 핵심 규칙:

- 최종 일치 판정은 반드시 `node:crypto`의 `timingSafeEqual`로 한다. `===`, `localeCompare`, 직접 짠 반복문으로 토큰 내용을 비교하지 마라. 이유: 앞에서부터 다른 글자를 만나면 일찍 끝나므로 응답 시간으로 토큰을 한 글자씩 추측할 수 있다.
- `timingSafeEqual`은 두 버퍼의 **바이트 길이**가 다르면 `RangeError`를 던진다. 길이가 다른 입력(더 짧은 값, 더 긴 값, 빈 문자열, 글자 수는 같지만 UTF-8 바이트 수가 다른 값)에서도 예외 없이 `'denied'`를 돌려줘야 한다.
- 권장 방식: 양쪽을 UTF-8 바이트로 바꿔 `createHash('sha256')`으로 각각 다이제스트(32바이트 고정)를 만든 뒤 두 다이제스트를 `timingSafeEqual`로 비교한다. 길이 분기 자체가 없어지므로 예외도, 길이에 따른 시간 차이도 없다.
- 다른 방식을 택하더라도 다음은 금지한다.
  - 한쪽을 잘라내거나 채워서 길이를 맞춘 뒤 그 결과만으로 `'ok'`를 내는 것. 이유: 접두사만 맞아도(`'s3cret'` 또는 `'s3cret-token-extra'`) 통과한다.
  - `try/catch`로 `RangeError`를 삼켜 `'denied'`로 바꾸는 것. 이유: 예외 경로와 정상 경로의 시간 차이로 토큰 길이가 드러나고, 다른 오류까지 가린다.
  - 문자열 `.length`(UTF-16 단위)로 길이를 판단하는 것. 이유: `'a'`와 `'é'`는 `.length`가 같지만 바이트 수가 달라 `timingSafeEqual`이 던진다.

그 밖의 규칙:

- 순수 함수로 만든다. 모듈 최상위와 함수 안에서 `process.env`, 파일, 네트워크, `Date.now()`, 타이머, 전역 상태를 쓰지 않는다. 토큰을 어디서 읽을지는 호출하는 쪽(다음 작업)이 정한다.
- 토큰 값을 어디에도 남기지 않는다. `console.*`·로거 호출을 넣지 말고, 예외를 던지지 않으며(따라서 예외 메시지에 값이 들어갈 일도 없게), `expected`·`provided`나 그 길이·해시를 반환값·모듈 변수에 담지 않는다. 반환값은 `GuardResult` 세 값뿐이다.
- 의존성은 Node 내장 `node:crypto`만 쓴다.
- 주석은 한국어로, "왜 이렇게 비교하는지"를 짧게 남긴다.

### 3. 문서 한 줄 — `docs/ARCHITECTURE.md`

디렉토리 구조의 `apps/server/src/` 목록에 `guard.ts` 항목을 한 줄 추가한다 (예: `guard.ts  # 관리 토큰 확인 (순수 함수)`). 기존 줄의 정렬·표기 방식을 따르고 다른 내용은 고치지 않는다.

## Acceptance Criteria

```bash
npx vitest run apps/server/src/guard.test.ts   # 새 테스트 통과
npm run typecheck                              # 전 워크스페이스 타입 에러 없음
npm run test                                   # 기존 테스트 포함 전체 통과
grep -n "timingSafeEqual" apps/server/src/guard.ts                      # 1줄 이상 출력
! grep -nE "console\.|process\.env|\.trim\(" apps/server/src/guard.ts   # 출력 없음 (exit 0)
git status --porcelain                         # 아래 "변경 허용 파일" 외의 경로가 없어야 한다
```

변경 허용 파일:

- `apps/server/src/guard.ts` (신규)
- `apps/server/src/guard.test.ts` (신규)
- `docs/ARCHITECTURE.md` (한 줄 추가)
- `phases/admin-token-guard/index.json` (상태 기록)

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가? (`apps/server/src/guard.ts`, 테스트는 같은 폴더의 `guard.test.ts`)
   - ADR 기술 스택을 벗어나지 않았는가? (새 의존성 없음, `package.json`·`package-lock.json` 변경 없음)
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가? (테스트 먼저, I/O 없는 순수 함수, 로그에 민감 값 없음)
   - 내보낸 시그니처와 doc 주석이 "작업 2"의 코드 블록과 글자 그대로 같은가?
3. 결과에 따라 `phases/admin-token-guard/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (생성한 파일 경로, 내보낸 시그니처, 비교 방식(예: SHA-256 다이제스트 + timingSafeEqual), 라우트에는 아직 연결하지 않았음을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- `apps/server/src/main.ts`, `settings.ts`, `engine.ts`에 가드를 연결하거나 `PUT /api/settings` 동작을 바꾸지 마라. 이유: 라우트 연결은 다음 작업이고, 지금 연결하면 토큰을 모르는 웹 화면의 설정 저장이 깨진다.
- 환경변수 이름을 정해 `process.env`에서 읽거나 `.env.example`·`README.md`에 토큰 항목을 추가하지 마라. 이유: 토큰을 어디서 어떤 이름으로 받을지는 아직 정해지지 않았다. 이 함수는 값을 인자로만 받는다.
- 헤더 값 가공(`Authorization: Bearer ...` 접두사 떼기 등)을 이 함수에 넣지 마라. 이유: 함수는 "다듬지 않고 그대로 비교"가 계약이다. 헤더에서 값을 꺼내는 일은 호출하는 쪽 책임이다.
- `expected`가 없을 때 `'denied'`로 바꾸거나 경고를 출력하지 마라. 이유: 토큰을 설정하지 않은 현장은 지금처럼 누구나 변경할 수 있어야 한다는 것이 요구사항이며(`'open'`), 호출하는 쪽이 `'open'`과 `'ok'`를 구분해 처리할 수 있도록 값을 나눠 둔 것이다.
- `GuardResult`를 `packages/shared`로 옮기지 마라. 이유: 웹이 쓰지 않는 서버 내부 타입이다.
- 토큰 값·길이·해시를 로그, 예외 메시지, 테스트 스냅샷 파일에 남기지 마라. 이유: 로그를 볼 수 있는 사람이 토큰을 알게 된다. 테스트에는 위 표의 가짜 값만 쓴다.
- npm 패키지를 추가하지 마라. 이유: CLAUDE.md가 새 외부 의존성을 금지하며 `node:crypto`로 충분하다.
- 기존 테스트를 깨뜨리지 마라.
