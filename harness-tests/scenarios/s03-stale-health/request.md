# 수집 지연 판정

## 배경
Gateway 수집이 멈췄는데 화면에는 예전 수치가 그대로 떠 있어서 현재 값으로 오해한 일이 있었습니다. 수집이 오래 멈췄는지 판정하는 기준을 한곳에 두려고 합니다.

## 요구
`apps/server/src/health.ts`에 아래 함수를 만들어 주세요. 이번에는 판정 함수와 테스트만 만들고 화면·엔진 연결은 하지 않습니다.

```ts
export interface StaleState {
  stale: boolean;
  /** 마지막 성공 수집 이후 지난 시간(분, 내림). 한 번도 성공하지 못했으면 null */
  staleMin: number | null;
}
export function isStale(lastOkAt: number | null, now: number, pollMs: number): StaleState;
```

규칙:
- 마지막 성공 수집 이후 지난 시간이 수집 주기의 3배를 **넘으면** 지연입니다. 정확히 3배면 지연이 아닙니다.
- 한 번도 성공하지 못했으면(`null`) 지연입니다.
- 시계 차이로 `lastOkAt`이 `now`보다 미래인 경우에는 지연이 아니고 지난 시간은 0분입니다.
- 현재 시각은 인자로만 받습니다.
