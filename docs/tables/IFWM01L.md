# IFWM01L · 인터페이스_세관신고재고내역

- 주제영역: 03_물류관리 · 테이블스페이스: `TS_WM_DAT`
- 정의: (정의서상 공란)
- 출처: 신세계 DF 디지털 혁신 프로젝트 테이블 정의서 (Page 1/244, **1페이지만 전달받음 — 18번 이후 컬럼 확인 필요**)

| No | 컬럼명 | 한글명 | 타입 | 길이 | Null | PK | FK |
|---|---|---|---|---|---|---|---|
| 1 | COMP_CD | 회사코드 | CHAR | 2 | | Y | |
| 2 | STOR_CD | 점코드 | VARCHAR2 | 2 | | Y | |
| 3 | CSTM_STOC_MNGE_NO | 세관재고관리번호 | VARCHAR2 | 20 | | Y | |
| 4 | CSTM_RPT_KIND_CD | 세관신고종류코드 | VARCHAR2 | 2 | Y | | |
| 5 | CSTM_RPT_WRK_CD | 세관신고작업코드 | VARCHAR2 | 3 | Y | | |
| 6 | EDI_RPT_NO | EDI 신고번호 | VARCHAR2 | 24 | Y | | |
| 7 | EDI_REPA_DT | EDI 수리일자 | VARCHAR2 | 8 | Y | | |
| 8 | BILL_NO | 빌번호 | VARCHAR2 | 16 | Y | | |
| 9 | CSTM_ITEM_CLS_CD | 세관물품구분코드 | VARCHAR2 | 1 | Y | | |
| 10 | HS_CD | HS 코드 | VARCHAR2 | 10 | Y | | |
| 11 | CSTM_GOOS_CD | 세관상품코드 | VARCHAR2 | 20 | Y | | |
| 12 | GOOS_CD | 상품코드 | VARCHAR2 | 12 | Y | | |
| 13 | CARI_QTY | 반입수량 | NUMBER | 10 | | | |
| 14 | TAKE_OUT_QTY | 반출수량 | NUMBER | 10 | | | |
| 15 | CHG_RPT_CLS_CD | 정정신고구분코드 | CHAR | 18 | Y | | |
| 16 | NET_SALE_DOLR_AMT | 순매출달러금액 | NUMBER | 18,4 | | | |
| 17 | REG_PGM_ID | 등록프로그램ID | VARCHAR2 | 50 | Y | | |
| 18 | FIRS_REGR_ID | 최초등록자ID | VARCHAR2 | 10 | Y | | |

## 이 시스템에서의 역할 (가정 — 인터뷰로 확정)
- 빌 단위 **세관 신고(EDI) 처리 이력** → "면장등록(01) → 면장확정(02)" 사이 대기가 **세관 수리 지연** 때문인지 판별.
- `EDI_REPA_DT`는 일자(8자리)뿐이라 분 단위 분석에는 부족 → 수리 **시각** 컬럼(또는 FIRS_REG_DTTM) 존재 여부 확인 필요.
- `BILL_NO`로 B00101H와 조인. 빌 1건에 상품(GOOS_CD) 여러 행 → 빌 단위 집계 필요.
