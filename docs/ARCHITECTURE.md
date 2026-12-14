# 아키텍처

## 디렉토리 구조
```
packages/shared/src/      # 서버·웹 공용: 타입(types.ts), 코드표(codes.ts), 처리상태 규칙(process.ts),
                          # 도면 구간(clusters.ts), 등급·기본 설정(levels.ts), 시각(time.ts)
apps/mock-gateway/src/    # Gateway 규격대로 응답하는 시뮬레이터 (sim.ts 생성, main.ts HTTP)
apps/server/src/          # 분석 서버
├── gateway.ts            #   Gateway 클라이언트 (증분 · 키셋 페이지)
├── store.ts              #   BillStore: 빌별 구간 타임라인
├── engine.ts             #   수집 주기 · 스냅샷 재계산 · SSE 발행
├── aggregate.ts          #   스냅샷 집계 (순수 함수)
├── profile.ts signals.ts #   평시 프로필, 원인 신호
├── voc.ts insight.ts     #   VOC 매핑, AI/규칙 인사이트
├── settings.ts           #   설정 저장 (apps/server/data/settings.json)
├── forecast/             #   예측: arrival.ts pickup.ts queue.ts nextday.ts index.ts (순수 함수)
├── history.ts mask.ts    #   이력 저장, 개인정보 가리기
└── main.ts               #   Fastify 라우트
apps/web/src/             # 대시보드
├── App.tsx api.ts        #   화면 전환, 스냅샷 구독(SSE)
├── components/           #   화면 조각
├── views/                #   관제 외 화면 (인도장 예측, 다음 날 계획, 일일 요약)
├── theme.ts styles.css   #   디자인 토큰, 스타일
└── dev/fixture.ts        #   서버 없이 보는 데모 데이터
phases/                   # 하네스 작업 단위
scripts/                  # 하네스 실행기, 검증 스크립트
docs/                     # 기획 · 규칙 · API 규격
```

## 패턴
- **수집 → 스토어 → 순수 계산 → 스냅샷**. 계산 함수는 스토어와 설정, 현재 시각을 받아 값을 돌려준다. HTTP · 파일 · 타이머는 `engine.ts`와 `main.ts`에만 있다.
- **스냅샷 하나로 화면 전체를 그린다.** 웹은 `/api/stream`(SSE)의 `Snapshot`을 받아 그대로 표시하고 계산하지 않는다. 화면 표시용 가공은 `apps/web/src/format.ts` 같은 순수 함수에 둔다.
- **가정은 교체 가능하게.** 실제 테이블을 받기 전의 추정(처리상태 판별, 판매형태, 평시 기준, 선행시간 분포)은 한 모듈 안에 가두고 인터페이스로 분리한다.

## 데이터 흐름
```
Gateway(실제 or Mock) ──60초 증분──▶ engine.poll ──▶ BillStore · VOC · 운항정보
                                                        │
                        평시 기준(baseline) ────────────┤
                                                        ▼
                              aggregate(현재) + forecast(예측) ──▶ Snapshot ──SSE──▶ 웹
                                                        │
                                                        └──▶ history(파일) ──▶ 정확도 · 일일 요약
```

## 예측 계산
1. `arrival`: 진행 중인 빌의 남은 처리상태 평시 처리시간을 더해 인도장 도착 시각 추정
2. `pickup`: 출국 시각 − 선행시간 분포로 고객이 찾으러 오는 시각 추정 (운항 변경 반영)
3. `queue`: 시간대별 수요 ÷ (창구 수 × 창구당 처리량) → 예상 대기시간, 목표 대기시간을 지키는 필요 창구 수
4. `nextday`: 다음 날 운항편 × 편당 평시 물량 + 이미 팔린 빌

## 상태 관리
- 서버: 메모리(BillStore, 최근 26시간) + 파일(설정, 이력). 재시작하면 Gateway에서 당일분을 다시 받는다.
- 웹: 서버 스냅샷은 `useSnapshot` 하나로 구독. 화면 상태(선택 구간, 열린 화면)는 `useState`와 URL 해시.
