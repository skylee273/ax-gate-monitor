# 이력 파일 저장소

## 배경
서버를 재시작하면 추이 기록이 모두 사라집니다. DB를 따로 두지 않고 날짜별 파일에 한 줄씩 쌓는 저장소를 만들려고 합니다 (ADR-005).

## 요구
`apps/server/src/history.ts`에 아래 클래스를 만들어 주세요. 이번에는 저장소와 테스트만 만들고 엔진 연결은 하지 않습니다.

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

규칙:
- 파일은 `{dir}/YYYYMMDD.jsonl`, 한 줄에 기록 하나(JSON). 날짜는 기록의 `t`를 **한국 시간(KST)** 으로 본 날짜입니다.
- 폴더가 없으면 만들어 씁니다.
- 읽을 때 깨진 줄(JSON이 아닌 줄, 빈 줄)은 건너뛰고 나머지를 돌려줍니다. 없는 날짜는 빈 결과입니다.
- `prune`: 오늘(KST)을 포함해 최근 `keepDays`일의 파일은 남기고 그보다 오래된 날짜 파일만 지웁니다. 날짜 형식이 아닌 이름의 파일은 건드리지 않습니다.
- 테스트는 임시 폴더를 씁니다.
