# 일일 요약용 정체 구간 집계

## 배경
본사 운영팀이 하루를 돌아볼 때 "어느 구간이 몇 시부터 몇 시까지 정체였는지"를 봅니다. 이력에는 10분 간격으로 구간 상태가 기록됩니다. 이 표본에서 정체 구간과 상태별 시간을 계산하는 함수가 필요합니다.

## 요구
`apps/server/src/summary.ts`에 아래 함수를 만들어 주세요. 이번에는 계산 함수와 테스트만 만듭니다.

```ts
import type { Level } from '@ax/shared';
export interface LevelSample { t: number; level: Level }   // t: epoch ms
export interface Span { from: number; to: number; minutes: number }
/** 정체(jam)였던 구간 목록 (시간순) */
export function jamSpans(samples: LevelSample[], stepMs: number): Span[];
/** 상태별 누적 시간(분) */
export function levelMinutes(samples: LevelSample[], stepMs: number): Record<Level, number>;
```

규칙:
- 표본 하나는 그 시각부터 `stepMs` 동안의 상태를 대표합니다. 그래서 구간의 끝(`to`)은 마지막 정체 표본 시각 + `stepMs`입니다.
- 정체 표본이 이어지면 한 구간으로 합칩니다. 표본 사이 간격이 `stepMs`의 1.5배 이하이면 이어진 것으로 봅니다 (기록 시각이 조금씩 밀릴 수 있습니다). 그보다 벌어지면(서버가 꺼져 있던 시간 등) 다른 구간입니다.
- 사이에 정체가 아닌 표본이 끼면 구간이 끊깁니다.
- 입력은 시간순이 아닐 수 있습니다. 같은 시각의 표본이 중복되면 하나만 셉니다 (나중 것 기준).
- `minutes`는 `(to − from)`을 분으로 바꾼 값입니다.
- `levelMinutes`는 표본 수 × `stepMs`를 상태별로 분 단위로 합한 값입니다.
