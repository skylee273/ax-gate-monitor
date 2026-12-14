# 화면 전환용 주소 해석

## 배경
대시보드에 관제 화면 외에 인도장 예측, 다음 날 계획, 일일 요약 화면을 추가할 예정입니다. 라우터 라이브러리 없이 주소의 해시(`#/gate?g=T1E`)로 화면을 전환하려고 합니다. 이번에는 해시를 해석하고 만드는 함수만 만듭니다 (화면 연결은 다음 작업).

## 요구
`apps/web/src/views/route.ts`에 아래를 만들어 주세요. 브라우저 객체(`window`, `location`)를 쓰지 않는 순수 함수여야 합니다.

```ts
export type ViewId = 'monitor' | 'gate' | 'nextday' | 'summary';
export interface Route { view: ViewId; params: Record<string, string> }
export function parseHash(hash: string): Route;
export function toHash(view: ViewId, params?: Record<string, string>): string;
```

규칙:
- `'#/gate?g=T1E'` → `{ view: 'gate', params: { g: 'T1E' } }`
- 빈 문자열, `'#'`, `'#/'`, 모르는 화면 이름은 `monitor` 화면으로 봅니다 (이때 params는 빈 객체).
- 맨 앞 `#`이 없어도 같게 해석합니다.
- 파라미터 값은 URL 인코딩을 풀어서 돌려주고, 만들 때는 인코딩합니다. 한글과 공백, `&`가 들어가도 왕복(`parseHash(toHash(...))`)하면 원래 값이 나와야 합니다.
- `toHash('gate', { g: 'T1E' })` → `'#/gate?g=T1E'`, 파라미터가 없거나 빈 객체면 `'#/gate'`.
- 같은 키가 여러 번 오면 마지막 값을 씁니다.
