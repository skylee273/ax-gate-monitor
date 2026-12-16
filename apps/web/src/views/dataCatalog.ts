/**
 * 받는 자료 목록: Gateway에서 받아야 하는 테이블, 테이블 사이의 관계, API 목록.
 * 화면(DataCatalogView)에 보여 주는 설명 자료이며 계산에는 쓰지 않는다.
 * 기준 문서는 docs/api/gateway-spec.md · docs/data-requests.md · docs/tables/*.md — 테스트가 컬럼 · 경로가 그 문서에 있는지 확인한다.
 */

/** received: 정의서를 (일부) 받음 · assumed: 받지 못해 가정한 스키마 · requested: 추가로 요청할 자료(스키마 없음) */
export type TableStatus = 'received' | 'assumed' | 'requested';

export interface CatalogColumn { name: string; label: string; key?: 'PK' | 'FK'; assumed?: boolean }
export interface CatalogTable {
  id: string;
  /** 테이블 이름. 실제 이름을 모르면 설명 이름 */
  name: string;
  title: string;
  status: TableStatus;
  /** 이 시스템에서 쓰는 곳 */
  use: string;
  /** 확인이 필요한 점 */
  note?: string;
  /** 화면에 보여 줄 컬럼 (관계에 쓰이는 키와 핵심 컬럼만) */
  columns: CatalogColumn[];
  /** ERD 격자 위치 (열, 행) */
  pos: [number, number];
}
export interface CatalogRelation {
  from: string; fromCol: string; to: string; toCol: string;
  /** from : to 대응 (예: 'N:1') */
  card: string;
  label: string;
  /** 가정이거나 값이 없을 수 있는 관계 */
  soft?: boolean;
}
export interface CatalogApi {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  title: string;
  /** 주는 자료의 테이블 id (Gateway API) */
  table?: string;
  detail: string;
  /** 규격이 확정이 아니라 가정이면 true */
  assumed?: boolean;
}

export const STATUS_LABEL: Record<TableStatus, string> = { received: '정의서 일부 수령', assumed: '가정 스키마', requested: '요청 예정' };

export const TABLES: CatalogTable[] = [
  {
    id: 'B00101H', name: 'B00101H', title: '보세_빌위치변경이력', status: 'received', pos: [1, 0],
    use: '빌의 상태 · 위치 변경 이력. 구간별 체류시간, 정체 판정, 물건 도착 예측의 바탕',
    note: '정의서 1페이지(18컬럼)만 받음. 19번 이후 컬럼과 CHG_HIST_TM 인덱스 확인 필요',
    columns: [
      { name: 'COMP_CD', label: '회사코드', key: 'FK' }, { name: 'STOR_CD', label: '점코드', key: 'FK' }, { name: 'BILL_NO', label: '빌번호', key: 'FK' },
      { name: 'CHG_HIST_TM', label: '변경이력시간 (정렬 키)' }, { name: 'BILL_PROC_CLS_CD', label: '빌처리구분 (00~08)' }, { name: 'GOOS_LOC_CLS_CD', label: '상품위치구분 (00~62)' },
      { name: 'REG_PGM_ID', label: '등록프로그램ID' }, { name: 'DATA_CHG_CLS_CD', label: '데이터변경구분' },
    ],
  },
  {
    id: 'SALE_BILL', name: '판매빌 헤더', title: '판매빌 헤더 (테이블명 미확인)', status: 'assumed', pos: [0, 0],
    use: '판매형태, 출국 예정 · 편명, 인도장. 수령 수요 예측과 출국 임박 리스크, 고객 묶음(원패킹 분석)',
    note: '테이블 · 컬럼명 모두 가정. DLV_CUST_NO(인도장 고객번호)는 화면 One Pack분류의 고객번호에 해당하는 값으로 가정',
    columns: [
      { name: 'COMP_CD', label: '회사코드', key: 'PK' }, { name: 'STOR_CD', label: '점코드', key: 'PK' }, { name: 'BILL_NO', label: '빌번호', key: 'PK' },
      { name: 'SALE_TYPE_CD', label: '판매형태 (대면/전시점/전시통물)', assumed: true }, { name: 'SALE_DTTM', label: '판매일시', assumed: true },
      { name: 'DPTR_DTTM', label: '출국 예정일시', assumed: true }, { name: 'FLGT_NO', label: '편명', key: 'FK', assumed: true },
      { name: 'DLV_GATE_CD', label: '인도장', key: 'FK', assumed: true }, { name: 'DLV_CUST_NO', label: '인도장 고객번호', assumed: true },
    ],
  },
  {
    id: 'IFWM01L', name: 'IFWM01L', title: '인터페이스_세관신고재고내역', status: 'received', pos: [1, 1],
    use: '빌 단위 세관 신고(EDI) 처리 이력. 면장등록 → 면장확정 대기가 세관 수리 지연 때문인지 판별 (아직 수집하지 않음)',
    note: '정의서 1페이지만 받음. 수리 시각(분 단위) 컬럼이 있는지 확인 필요. API 미정',
    columns: [
      { name: 'COMP_CD', label: '회사코드', key: 'PK' }, { name: 'STOR_CD', label: '점코드', key: 'PK' }, { name: 'CSTM_STOC_MNGE_NO', label: '세관재고관리번호', key: 'PK' },
      { name: 'BILL_NO', label: '빌번호', key: 'FK' }, { name: 'CSTM_RPT_KIND_CD', label: '세관신고종류' }, { name: 'EDI_REPA_DT', label: 'EDI 수리일자' },
    ],
  },
  {
    id: 'FLIGHT', name: '항공편 운항 정보', title: '항공편 운항 정보 (원천 미확인)', status: 'assumed', pos: [0, 1],
    use: '계획 · 변경 출발시각. 고객이 찾으러 오는 시각 추정(지연 반영), 다음 날 예측',
    note: '원천(공항 운항정보 연계 여부) · 컬럼명 · 갱신 주기 확인 필요',
    columns: [
      { name: 'DPTR_DT', label: '출발 예정일', key: 'PK', assumed: true }, { name: 'FLGT_NO', label: '편명', key: 'PK', assumed: true },
      { name: 'SCHD_DPTR_DTTM', label: '계획 출발시각', assumed: true }, { name: 'ESTM_DPTR_DTTM', label: '변경 출발시각', assumed: true },
      { name: 'TMNL_CD', label: '터미널', assumed: true }, { name: 'FLGT_STAT_CD', label: '운항 상태', assumed: true },
    ],
  },
  {
    id: 'VOC', name: '사내 VOC', title: '사내 VOC / CRM (테이블명 미확인)', status: 'assumed', pos: [2, 0],
    use: '고객 불만 · 문의. 구간별 VOC 건수와 원인 분석 (본문은 개인정보를 가린 뒤에만 외부 AI로 보냄)',
    note: '빌번호 · 편명은 없을 수 있음. 없으면 본문 · 시각 · 채널로 구간을 추정',
    columns: [
      { name: 'VOC_NO', label: 'VOC 번호', key: 'PK', assumed: true }, { name: 'RCPT_DTTM', label: '접수일시', assumed: true }, { name: 'CHNL_CD', label: '채널', assumed: true },
      { name: 'VOC_TYPE_CD', label: '유형 (불만/문의/칭찬)', assumed: true }, { name: 'VOC_CONT', label: '본문', assumed: true },
      { name: 'BILL_NO', label: '빌번호 (선택)', key: 'FK', assumed: true }, { name: 'FLGT_NO', label: '편명 (선택)', key: 'FK', assumed: true },
    ],
  },
  { id: 'CODE', name: '공통코드', title: '공통코드 테이블', status: 'requested', pos: [2, 1],
    use: '빌처리구분 · 상품위치구분 · 데이터변경구분 · 세관신고종류 값 목록. 코드 해석과 판매취소 · 정정 이력 처리', columns: [] },
  { id: 'GATE', name: '점 · 인도장 마스터', title: '점(STOR_CD) · 인도장 마스터', status: 'requested', pos: [0, 2],
    use: '매장 · 창고 · 인도장을 도면 구간(T1 동/서, 탑승동, T2, 통합물류센터)에 연결', columns: [] },
  { id: 'TRANS', name: '보세운송 배차', title: '보세운송 배차 (차량 · 출발 · 도착 · 신고번호)', status: 'requested', pos: [1, 2],
    use: '배차 간격 확대 같은 정체 원인 분석, 빌이 어느 차량으로 왔는지', columns: [] },
  { id: 'VISIT', name: '고객 방문 기록', title: '인도장 번호표 · 호출 기록', status: 'requested', pos: [2, 2],
    use: '고객이 인도장에 온 시각. 대기시간을 직접 재려면 필요 (지금은 인도 시각만 있음)', columns: [] },
];

export const RELATIONS: CatalogRelation[] = [
  { from: 'B00101H', fromCol: 'BILL_NO', to: 'SALE_BILL', toCol: 'BILL_NO', card: 'N:1', label: '빌 1건의 변경 이력 여러 줄 (COMP_CD + STOR_CD + BILL_NO)' },
  { from: 'IFWM01L', fromCol: 'BILL_NO', to: 'SALE_BILL', toCol: 'BILL_NO', card: 'N:1', label: '빌 1건의 세관 신고 내역' },
  { from: 'SALE_BILL', fromCol: 'FLGT_NO', to: 'FLIGHT', toCol: 'FLGT_NO', card: 'N:1', label: '출국편 (편명 + 출국 예정일 = DPTR_DT)', soft: true },
  { from: 'VOC', fromCol: 'BILL_NO', to: 'SALE_BILL', toCol: 'BILL_NO', card: 'N:0..1', label: '빌번호가 있으면 그 빌의 위치로 직접 연결', soft: true },
  { from: 'VOC', fromCol: 'FLGT_NO', to: 'FLIGHT', toCol: 'FLGT_NO', card: 'N:0..1', label: '편명이 있으면 출국편으로 연결', soft: true },
  { from: 'SALE_BILL', fromCol: 'DLV_GATE_CD', to: 'GATE', toCol: '', card: 'N:1', label: '인도장 코드', soft: true },
  { from: 'B00101H', fromCol: 'BILL_PROC_CLS_CD', to: 'CODE', toCol: '', card: 'N:1', label: '빌처리구분 · 상품위치구분 코드값', soft: true },
  { from: 'B00101H', fromCol: 'BILL_NO', to: 'TRANS', toCol: '', card: 'N:1', label: '빌이 실린 보세운송 (연결 키 미확인)', soft: true },
  { from: 'SALE_BILL', fromCol: 'DLV_CUST_NO', to: 'VISIT', toCol: '', card: 'N:1', label: '고객번호별 방문 · 호출 (연결 키 미확인)', soft: true },
];

/** Gateway에서 받는 API (docs/api/gateway-spec.md) */
export const GATEWAY_APIS: CatalogApi[] = [
  { method: 'GET', path: '/v1/bond/bill-loc-hist', title: '빌 위치변경 이력 증분 조회', table: 'B00101H', detail: '60초마다 1회, 키셋 페이지(CHG_HIST_TM, BILL_NO). 최초 기동 시 당일 06:00부터' },
  { method: 'POST', path: '/v1/sales/bill-headers', title: '판매빌 헤더 일괄 조회', table: 'SALE_BILL', detail: '빌번호 최대 500건씩. 이력에 새로 나타난 빌만 조회', assumed: true },
  { method: 'GET', path: '/v1/voc', title: 'VOC 증분 조회', table: 'VOC', detail: '접수일시 기준 증분', assumed: true },
  { method: 'GET', path: '/v1/flights', title: '항공편 운항 정보 조회', table: 'FLIGHT', detail: '날짜별 하루 전체. 당일분 5분 · 다음 날분 30분마다 재조회', assumed: true },
];

/** 분석 서버가 화면 · 에이전트에 내주는 API */
export const SERVER_APIS: CatalogApi[] = [
  { method: 'GET', path: '/api/snapshot', title: '현재 집계', detail: '구간별 체류 · 정체, VOC, 미인도, 출국 임박, 예측, 설정' },
  { method: 'GET', path: '/api/stream', title: '실시간 갱신', detail: '스냅샷이 바뀔 때마다 보내는 이벤트 흐름(SSE)' },
  { method: 'GET', path: '/api/forecast', title: '인도장 예측', detail: '인도장별 도착 · 수령 · 예상 대기 · 필요 창구 수 (추정값)' },
  { method: 'GET', path: '/api/summary', title: '일일 요약', detail: '?date=YYYYMMDD — 이력에서 집계한 하루 요약' },
  { method: 'GET', path: '/api/summary/days', title: '요약 가능한 날짜', detail: '이력이 있는 날짜 목록' },
  { method: 'GET', path: '/api/onepack', title: '원패킹 분석', detail: '?date=YYYYMMDD — 원패킹 vs 분할 비교 · 분할 발생 현황 · 합치기 작업량 (추정값). 집계만 나가고 고객번호는 없음' },
  { method: 'GET', path: '/api/onepack/days', title: '원패킹 분석 가능한 날짜', detail: '원패킹 분석 기록이 있는 날짜 목록' },
  { method: 'GET', path: '/api/onepack/range', title: '원패킹 분석 추이', detail: '?from=YYYYMMDD&to=YYYYMMDD — 날짜별 분할 비율 · 늦은 빌 수 · 미인도 비율 (최대 31일)' },
  { method: 'GET', path: '/api/flow/days', title: '흐름 분석 가능한 날짜', detail: '이력이 있는 날짜 목록 (이력 보관 기간 안, 빨리 감기로 쌓인 날 포함)' },
  { method: 'GET', path: '/api/flow/timeline', title: '흐름 분석 타임라인', detail: '?date=YYYYMMDD — 그날 10분 칸마다 구간별 체류 빌 수 · SLA 대비 · 등급 · VOC 1시간 (이력 clusters 기록 그대로, 집계만)' },
  { method: 'GET', path: '/api/flow/sankey', title: '흐름도(구간 이동 건수)', detail: '?date=&from=HH:MM&to=HH:MM&by=saleType|gate — 시간별 구간 → 구간 · 종료(인도 · 미인도 · 반입) 이동 건수와 판매형태/인도장 · 시간대 분해. 오늘은 진행 중인 시를 합침(includesLive). 건수만 나가고 빌번호 · 고객번호는 없음' },
  { method: 'GET', path: '/api/flow/network', title: '연결망(함께 막힘 · 반대로 움직임)', detail: '?date=&from=&to=&minR=&maxLagMin=&minSamples= — 구간 쌍의 SLA 대비 수열 시차 상관 r · 시차(분) · 표본 칸 수. 추정 연관이며 인과가 아님(estimated: true · label). 쓴 기준값은 params로 함께 돌려줌' },
  { method: 'GET', path: '/api/settings', title: '설정 조회', detail: 'SLA, 판정 경계, VOC 기준(배지 · 급증 배수), 출국 임박 기준, 인도장 창구, 목표 대기시간, 선행시간, 원패킹(최소 고객 수 · 건당 합치기 시간). 설정 파일 경고 settingsWarnings 포함' },
  { method: 'PUT', path: '/api/settings', title: '설정 변경', detail: '관리 토큰이 설정돼 있으면 x-admin-token 필요' },
  { method: 'GET', path: '/api/meta', title: '서버 정보', detail: '설정 변경에 관리 토큰이 필요한지' },
  { method: 'POST', path: '/api/insight/refresh', title: '인사이트 다시 만들기', detail: '관리 토큰이 설정돼 있으면 필요' },
  { method: 'GET', path: '/api/signals', title: '원인 신호', detail: '에이전트 파이프라인이 읽는 수치 신호' },
  { method: 'GET', path: '/api/agents/feed', title: '에이전트 입력 자료', detail: '운영 분석 파이프라인의 입력 (VOC 본문은 가린 뒤)' },
  { method: 'POST', path: '/api/agents/result', title: '에이전트 결과 발행', detail: '검증을 통과한 분석 결과를 화면에 반영' },
  { method: 'GET', path: '/api/sim/config', title: '더미 데이터 설정 조회', detail: '시뮬레이터(Mock Gateway) 설정(기간 days · 요일별 물량 배율 weekdayScale · 배속 최대 1440 포함) · 기본값 · 적용 세대 · 시뮬레이터 현재 시각 simNow · 진행 중인 날 day · dayIndex(0부터)/days · 기간 끝 ended(시각이 멈춤) · 빌/이벤트/VOC 수(today 진행 중인 날, totals 만든 날 누계). 실제 Gateway 연결이면 404' },
  { method: 'PUT', path: '/api/sim/config', title: '더미 데이터 설정 적용', detail: '설정 전체를 보내면 시작일부터 다시 만들고 서버가 받은 자료를 비운다. 관리 토큰이 설정돼 있으면 x-admin-token 필요' },
  { method: 'GET', path: '/api/health', title: '상태 확인', detail: '서버 기동 · 스냅샷 유무' },
];

/* ── ERD 배치 (순수 계산) ── */
export const ERD = { colW: 250, gapX: 90, rowH: 19, headH: 44, gapY: 34, pad: 12 };

export interface ErdBox { id: string; x: number; y: number; w: number; h: number; table: CatalogTable }
export interface ErdEdge { rel: CatalogRelation; d: string; fromXY: [number, number]; toXY: [number, number] }

/** 격자 위치(pos)로 상자 좌표를 정한다. 행 높이는 그 행에서 가장 큰 상자에 맞춘다 */
export function erdBoxes(tables: CatalogTable[]): { boxes: ErdBox[]; width: number; height: number } {
  const hOf = (t: CatalogTable) => ERD.headH + Math.max(1, t.columns.length) * ERD.rowH + 8;
  const rows = Math.max(...tables.map((t) => t.pos[1])) + 1;
  const cols = Math.max(...tables.map((t) => t.pos[0])) + 1;
  const rowHeights = Array.from({ length: rows }, (_, r) => Math.max(0, ...tables.filter((t) => t.pos[1] === r).map(hOf)));
  const rowY = rowHeights.map((_, r) => ERD.pad + rowHeights.slice(0, r).reduce((a, b) => a + b + ERD.gapY, 0));
  const boxes = tables.map((t) => ({ id: t.id, x: ERD.pad + t.pos[0] * (ERD.colW + ERD.gapX), y: rowY[t.pos[1]]!, w: ERD.colW, h: hOf(t), table: t }));
  return { boxes, width: ERD.pad * 2 + cols * ERD.colW + (cols - 1) * ERD.gapX, height: rowY[rows - 1]! + rowHeights[rows - 1]! + ERD.pad };
}

/** 컬럼 줄의 세로 가운데. 그 컬럼이 없으면 상자 머리 가운데 */
function anchorY(b: ErdBox, col: string): number {
  const i = b.table.columns.findIndex((c) => c.name === col);
  return i < 0 ? b.y + ERD.headH / 2 : b.y + ERD.headH + i * ERD.rowH + ERD.rowH / 2;
}

/** 관계선: 두 상자의 마주 보는 옆면을 잇는 곡선. 같은 열이면 오른쪽으로 돌아 나간다 */
export function erdEdges(boxes: ErdBox[], relations: CatalogRelation[]): ErdEdge[] {
  const by = new Map(boxes.map((b) => [b.id, b]));
  const out: ErdEdge[] = [];
  for (const rel of relations) {
    const a = by.get(rel.from);
    const b = by.get(rel.to);
    if (!a || !b) continue;
    const ay = anchorY(a, rel.fromCol);
    const bY = anchorY(b, rel.toCol);
    let ax: number, bx: number, c1: number, c2: number;
    if (a.x === b.x) {
      ax = a.x + a.w; bx = b.x + b.w; c1 = ax + 46; c2 = bx + 46;
    } else if (a.x < b.x) {
      ax = a.x + a.w; bx = b.x; c1 = ax + (bx - ax) / 2; c2 = c1;
    } else {
      ax = a.x; bx = b.x + b.w; c1 = ax - (ax - bx) / 2; c2 = c1;
    }
    out.push({ rel, d: `M${ax},${ay} C${c1},${ay} ${c2},${bY} ${bx},${bY}`, fromXY: [ax, ay], toXY: [bx, bY] });
  }
  return out;
}

export const tableById = (id: string): CatalogTable | undefined => TABLES.find((t) => t.id === id);
