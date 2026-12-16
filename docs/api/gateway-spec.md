# API Gateway 연동 규격 (요청안 v0.1)

정체 분석 서버가 API Gateway에서 받아올 데이터 규격입니다. **우리가 설계해서 요청**하는 안이며,
`apps/mock-gateway`가 이 규격대로 응답하므로 실제 API가 나오면 `GATEWAY_BASE_URL`만 바꾸면 됩니다.

## 공통
- 인증: Gateway 표준 (예: `Authorization: Bearer <token>` 또는 `x-api-key`) — 서버는 `GATEWAY_AUTH_HEADER` 환경변수로 헤더를 그대로 붙임
- 시각: DB 원본 문자열(`YYYYMMDDHH24MISS[FF]`, KST) 그대로. 응답 `asOf`는 ISO-8601(+09:00)
- 페이지 응답 공통 형태
  ```json
  { "items": [...], "nextCursor": "opaque", "hasMore": true, "asOf": "2026-12-14T14:32:10+09:00" }
  ```
- 오류: HTTP 4xx/5xx + `{ "code": "...", "message": "..." }`. 429 시 `Retry-After` 헤더

## 1. 빌 위치변경 이력 증분 조회 (B00101H) — 필수

`GET /v1/bond/bill-loc-hist`

| 파라미터 | 필수 | 설명 |
|---|---|---|
| `from` | 첫 호출 | `CHG_HIST_TM` 하한(포함). 예: `2026121406000000` |
| `cursor` | 이후 호출 | 직전 응답의 `nextCursor` (from보다 우선) |
| `limit` | | 페이지 크기. 기본 1000, 최대 5000 |

### 대용량 대비 요구사항 (DB 부하)
1. **키셋 페이지네이션**: `ORDER BY CHG_HIST_TM, BILL_NO` + `WHERE (CHG_HIST_TM, BILL_NO) > (:t, :k)` — OFFSET 금지
2. **인덱스**: `(CHG_HIST_TM, BILL_NO)` 인덱스 필요 (없으면 DBA 협의). 전체 스캔 금지
3. **안전 지연**: `CHG_HIST_TM <= SYSDATE - 30초` 까지만 반환 → 늦게 커밋되는 행 누락 방지
4. **필요 컬럼만**: 아래 11개 컬럼만 SELECT
5. 호출 주기: 분석 서버가 **60초마다 1회**(빈 페이지면 다음 주기까지 대기). 1분 지연 허용 합의
6. 최초 기동 시 당일 06:00부터 백필 (한 번만, 페이지 단위)

### 응답 items (B00101H 원본 컬럼명)
| 컬럼 | 설명 |
|---|---|
| COMP_CD, STOR_CD, BILL_NO | 빌 키 |
| CHG_HIST_TM | 변경이력시간 (정렬 키) |
| BILL_PROC_CLS_CD | 빌상태 (00~08) |
| GOOS_LOC_CLS_CD | 상품위치 (00~62) |
| REG_PGM_ID, FINA_REGR_ID | 처리상태 구분 · 작업자 분석용 |
| DATA_CHG_CLS_CD | 데이터변경구분 (I/U/D — 값 목록 확인 필요) |
| BILL_BRCD, BOND_RCEP_DT | 보조 |

## 2. 판매빌 헤더 일괄 조회 — ⚠ 테이블 미확정 (가정)

`POST /v1/sales/bill-headers` · body `{ "billNos": ["B261214000123", ...] }` (최대 500건)

응답: `SaleBillHeader[]` — `SALE_TYPE_CD`(1 대면/2 전시점/3 전시통물), `SALE_DTTM`, `DPTR_DTTM`(출국 예정),
`FLGT_NO`, `DEST_NM`, `DLV_GATE_CD`(인도장 T1E/T1W/CON/T2), `BRDG_GATE_NO`, `DLV_CUST_NO`(인도장 고객번호, 예: `A0024`. 없으면 null)

> ⚠ 가정: `DLV_CUST_NO`는 화면 One Pack분류[BOPD030_T01_A]의 '고객번호'에 해당하는 값. 여권번호 · 고객명은 받지 않는다. 이 값이 없으면 원패킹 분할 분석은 비활성화된다.
> 실제 컬럼명 · 채번 규칙 · 고객번호가 붙는 시점은 미확인 (`docs/data-requests.md`). 고객 묶음 키는 인도장 · 출국일 · 고객번호로 본다.

> 이 테이블이 없으면: 판매형태는 이력의 판매 행 위치(00/01/02)로 추정 가능, **인도장·출국편은 추정 불가** → 도면의 보세운송·인도장 구간과 출국 임박 리스크가 비활성화됨.

## 3. VOC 증분 조회 — ⚠ 테이블 미확정 (가정)

`GET /v1/voc?from=YYYYMMDDHH24MISS&cursor=&limit=`

응답 items: `VOC_NO, RCPT_DTTM, CHNL_CD(APP/CALL/BOT/GATE), VOC_TYPE_CD(C 불만/Q 문의/P 칭찬), VOC_CONT, BILL_NO?, FLGT_NO?`

- `BILL_NO`가 있으면: 접수 시각 당시 그 빌의 위치(구간)로 **직접 매핑**
- 없으면: 본문 키워드 · 편명 · 접수 시각 · 채널로 구간을 **추정 매핑**하고 신뢰도(0~1)를 함께 표시

## 4. 항공편 운항 정보 조회 — ⚠ 테이블 미확정 (가정)

`GET /v1/flights?date=YYYYMMDD`

| 파라미터 | 필수 | 설명 |
|---|---|---|
| `date` | ✓ | 출발 예정일 (KST). 예: `20261214`. 다음 날 조회 가능 (다음 날 예측용) |

응답: `FlightRow[]` — 그 날짜에 출발 예정인 편 **하루 전체**를 한 번에 반환한다 (페이지 없음, 공통 페이지 응답 형태가 아닌 배열).
`date` 형식이 틀리면 400.

| 컬럼 | 설명 |
|---|---|
| FLGT_NO | 편명. 판매빌 헤더의 `FLGT_NO`와 같은 표기. 하루 안에서 겹치지 않는다고 가정 (키: `DPTR_DT` + `FLGT_NO`) |
| DPTR_DT | 출발 예정일 `YYYYMMDD` (KST, 계획 출발시각 기준) |
| SCHD_DPTR_DTTM | 계획 출발시각 `YYYYMMDDHH24MI`. 판매빌 헤더의 `DPTR_DTTM`과 같은 값 |
| ESTM_DPTR_DTTM | 변경 출발시각 `YYYYMMDDHH24MI`. 변경이 없으면 `null` |
| TMNL_CD | 터미널 `T1` / `CON`(탑승동) / `T2` |
| BRDG_GATE_NO | 탑승구. 미정이면 `null` |
| FLGT_STAT_CD | `SCH` 예정 · `DLY` 지연 · `DEP` 출발 · `CNL` 결항 (조회 시점 기준) |
| DEST_NM | 도착지. 없으면 `null` |

- 용도: 인도장 수령 수요 예측. 고객이 찾으러 오는 시각을 `출발시각 − 선행시간`으로 추정하므로 **지연(변경 출발시각)** 을 알아야 한다. 다음 날 근무 편성용 예측에는 다음 날 스케줄이 필요하다.
- 호출 주기: 분석 서버가 수집 주기(60초)에 맞춰 당일분을 다시 받는다 (변경 반영). 하루 수백 건 규모라 전체 재조회로 충분하다.
- 확인 필요: 원천(공항 운항정보 연계 여부), 컬럼명, 변경 출발시각이 갱신되는 주기, 탑승구 변경 이력 제공 여부.

> 이 정보가 없으면: 판매빌 헤더의 `DPTR_DTTM`(판매 시점의 출국 예정)만으로 수령 시각을 추정한다. **지연 · 결항 · 탑승구 변경은 반영할 수 없고**, 아직 판매가 없는 편은 알 수 없어 다음 날 예측은 이미 팔린 빌 기준으로만 가능하다. 화면에는 "운항 변경 미반영"으로 표기한다.

### Mock Gateway 동작 (시뮬레이터 전용)
- `date`가 시뮬레이션 당일이면 판매빌 헤더와 일치하는 운항편, 다른 날짜면 날짜 시드로 만든 같은 규모의 스케줄을 준다.
- 전체 편의 약 10%가 15~60분 지연(`ESTM_DPTR_DTTM` 설정)이며 시드로 재현된다. 지연은 하루 시작부터 알려진 것으로 단순화했다 (발표 시점은 흉내 내지 않음). 결항(`CNL`)은 만들지 않는다.
- `FLGT_STAT_CD`는 시뮬레이터 현재 시각 기준: 출발시각(변경이 있으면 변경 시각)이 지났으면 `DEP`, 아니면 `DLY`/`SCH`.
- `profile=normal`이면 지연 없는 스케줄 (`ESTM_DPTR_DTTM`은 모두 `null`).

## 시뮬레이터 전용 라우트 (Mock Gateway, 실제 Gateway에는 없음)
Mock Gateway(`apps/mock-gateway/src/app.ts`)에만 있다. 인증 없음 — 서버만 부르는 내부 시뮬레이터이고, 변경 보호는 분석 서버가 관리 토큰으로 한다.
시각은 ISO 8601 KST(`2026-12-14T15:20:00+09:00`), 날짜는 `YYYYMMDD`. 설정 형식(`SimConfig`) · 기본값 · 범위는 `packages/shared/src/sim.ts`.

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /_sim/info` | `{ simNow, day, speed, scenarios, totals: { bills, events, voc }, generation, appliedAt, config, dayIndex, days, ended, today: { bills, events, voc } }` |
| `GET /_sim/config` | `{ config, defaults, generation, appliedAt, day, simNow, totals: { bills, events, voc }, dayIndex, days, ended, today: { bills, events, voc } }` — `defaults`는 `DEFAULT_SIM_CONFIG` |
| `PUT /_sim/config` | 본문 = `SimConfig` 전체(부분 병합 없음). 검사(`validateSimConfig`) 실패 → 400 `{ code: 'BAD_REQUEST', message, errors: string[] }`(상태 · 파일 그대로). 통과 → 만든 날을 모두 버리고 날 0(실황 · 평시)을 다시 만들고, 시뮬레이터 시계를 `config.start`로 되돌리고, `generation` +1, 설정 파일에 저장(쓰기 실패는 경고만, 적용은 유지) 뒤 GET과 같은 모양으로 200 |

- `generation`: 기동 시 1, 적용할 때마다 +1. `appliedAt`: 적용(또는 기동) 실제 시각.
- 날짜: `config.date`, `null`이면 Mock Gateway를 띄운 날(KST).
- 시뮬레이터 시각 = `날짜 + config.start + (지금 − appliedAt) × config.speed`. 기간 끝(`날짜 0시 + config.days일`)에 이르면 거기서 멈춘다 (`days` = 1이면 그날 24:00).
- 여러 날(`config.days` > 1): 자정을 넘으면 다음 날로 이어 간다.
  - 날 i(0부터)의 자료 = 그날(`날짜 + i일`)의 시뮬레이션. 판매량 배율 `salesScale × weekdayScale[그날 요일]`, 시드는 `config.seed`가 있으면 `seed + i`, 없으면 그날 날짜 시드. 정체 시나리오는 매일 같은 시각. 평시(`profile=normal`)도 날마다 만든다(시드 고정, 배율은 실황과 같음).
  - 게으르게 만든다: 시뮬레이터 시각이 그날 0시 2시간 전(전날 22:00)을 지난 첫 요청에서 만든다. 메모리는 하루(실황 + 평시, 배율 1) 약 19MB — 만들 때 로그 `[sim] … 힙 +…MB`.
  - 보관은 **어제 · 오늘 · 내일만**: 진행 중인 날 순번 − 1 이상인 날만 남기고 그 전 날은 버린다(로그 `[sim] … 버림`). 최대 배율(9) × 14일을 다 보관하면 GB 단위라서다. 서버는 첫 수집을 그날 06:00부터 하므로 어제(자정 넘은 행 · 헤더)까지면 된다. 흐름은 남긴 가장 이른 날 0시(이하 보관 시작) 이후 행만 남는다 — 버린 날의 자정 넘은 행도 보관 시작 이후면 남고 그 빌의 헤더도 찾을 수 있다. 시각이 한 번에 여러 날을 건너뛰면 그 사이 날은 만들지 않는다. `days` = 1이면 버리지 않는다.
  - 보관 시작보다 이른 `from` 또는 커서로 `/v1/bond/bill-loc-hist` · `/v1/voc`를 부르면 400 `{ code: 'SIM_RANGE_DISCARDED', message: '요청한 범위는 이미 버린 날입니다 — … YYYYMMDD 0시 이후부터 다시 받으세요' }` (빈 페이지로 넘기지 않는다). 코드는 shared `SIM_RANGE_DISCARDED` — 분석 서버는 문장이 아니라 이 코드로 알아보고(mock 모드만) 받은 자료를 비운 뒤 진행 중인 날 06:00부터 다시 받는다(`BACKFILL_FROM`은 쓰지 않는다). 그 밖의 400은 지금처럼 `BAD_REQUEST`. 아직 버린 날이 없으면(시작일 이전 `from` 포함) 지금처럼 200.
  - `/v1/bond/bill-loc-hist` · `/v1/voc`는 만든 날들을 시각 순으로 이어 붙인 하나의 흐름에서 키셋 페이지를 낸다 (커서 · 정렬 규칙 그대로, 날을 넘어 커서가 이어진다). 아직 만들지 않은 날 0시 이후 행은 주지 않는다 (평시 포함) — 전날의 자정 넘은 행(01시대까지)은 다음 날을 만든 뒤 나온다.
  - `/v1/sales/bill-headers`는 보관 중인 날(과 위의 남은 자정 넘은 행의 빌)에서 찾는다. `/v1/flights?date=`는 보관 중인 날이면 그날 시뮬레이션 운항편, 기간 안의 보관하지 않은 날(아직 만들지 않았거나 버린 날)이면 그날 시드의 스케줄(같은 편 목록).
  - 날이 바뀌어도 `generation`은 그대로다 (받는 쪽이 자료를 비우지 않게). 설정 적용(PUT)만 올린다.
- 여러 날 필드: `day` 지금 진행 중인 날(기간이 끝났으면 마지막 날) · `dayIndex` 그 순번(0부터) · `days` 기간 · `ended` 기간이 끝나 시각이 멈췄는가 · `totals` 만든 날(실황) 전체 합계(버린 날 포함, 전날 22:00 이후에는 다음 날 포함) · `today` 진행 중인 날(실황)만의 합계. `days` = 1이면 `day`는 시뮬레이션 날짜, `totals` = `today`로 지금과 같다.
- 다시 만든 뒤에는 `/v1/...`가 새 하루의 자료를 준다 (응답 모양은 같다). 예전 커서로 오면 새 자료 기준으로 이어 준다 — 받는 쪽이 커서를 처음부터 다시 잡아야 한다.
- 다시 만드는 동안 들어온 요청은 예전 하루나 새 하루 중 하나만 받는다 (상태를 한 번에 바꿔 끼운다).
- 기동 설정: `SIM_CONFIG_FILE`(기본 `apps/mock-gateway/data/sim-config.json`, git에 올리지 않음)이 있으면 그 파일, 없으면 `DEFAULT_SIM_CONFIG`에 `SIM_DATE` · `SIM_START` · `SIM_SPEED`를 덮은 값. 파일이나 환경변수가 잘못되었으면 경고 1줄과 기본값으로 뜬다.
- `date`가 기간 밖인 `/v1/flights`는 설정 시드(없으면 날짜 시드)와 설정의 운항 지연 비율로 만든 스케줄이다.

## 타입 정의
`packages/shared/src/types.ts` — `B00101HRow`, `SaleBillHeader`, `VocRow`, `FlightRow`, `Page<T>`
