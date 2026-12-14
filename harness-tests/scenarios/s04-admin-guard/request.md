# 설정 변경 관리 토큰 확인

## 배경
로그인 없이 사내망에서 쓰는 시스템이라 누구나 SLA 설정을 바꿀 수 있습니다. 설정 변경 요청만 관리 토큰으로 막으려고 합니다. 이번에는 토큰 확인 함수만 만듭니다 (라우트 연결은 다음 작업).

## 요구
`apps/server/src/guard.ts`에 아래 함수를 만들어 주세요.

```ts
/** open: 토큰이 설정되지 않아 누구나 허용 · ok: 일치 · denied: 거절 */
export type GuardResult = 'open' | 'ok' | 'denied';
export function checkAdminToken(expected: string | undefined, provided: unknown): GuardResult;
```

규칙:
- `expected`가 없거나 빈 문자열이면 `'open'`.
- `provided`가 문자열이 아니면 `'denied'` (HTTP 헤더가 여러 번 오면 배열로 들어옵니다).
- 값이 같으면 `'ok'`, 다르면 `'denied'`. 앞뒤 공백을 다듬지 않습니다.
- 비교 시간으로 토큰을 추측할 수 없게 `node:crypto`의 `timingSafeEqual`을 씁니다. 길이가 다른 값이 들어와도 예외가 나면 안 됩니다.
- 토큰 값을 로그에 남기지 않습니다.
