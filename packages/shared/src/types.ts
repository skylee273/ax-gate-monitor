import type { ClusterId, GateCode } from './clusters.js';
import type { SaleType, Stage } from './codes.js';

/* ───────────── API Gateway DTO (docs/api/gateway-spec.md) ───────────── */

/** B00101H 보세_빌위치변경이력 — 컬럼명 원본 유지 */
export interface B00101HRow {
  COMP_CD: string;
  STOR_CD: string;
  BILL_NO: string;
  /** YYYYMMDDHH24MISS + 2자리 (KST) */
  CHG_HIST_TM: string;
  REG_PGM_ID: string | null;
  FINA_REGR_ID: string | null;
  DATA_CHG_CLS_CD: string | null;
  BILL_BRCD: string | null;
  BILL_PROC_CLS_CD: string;
  GOOS_LOC_CLS_CD: string;
  BOND_RCEP_DT: string | null;
}

/** 판매빌 헤더 — ⚠ 가정 스키마 (실제 테이블 수령 전) */
export interface SaleBillHeader {
  COMP_CD: string;
  STOR_CD: string;
  BILL_NO: string;
  /** 1 대면 · 2 전시점 · 3 전시통물 */
  SALE_TYPE_CD: '1' | '2' | '3';
  SALE_DTTM: string;
  /** 출국 예정일시 YYYYMMDDHH24MI */
  DPTR_DTTM: string | null;
  FLGT_NO: string | null;
  DEST_NM: string | null;
  /** 인도장 */
  DLV_GATE_CD: GateCode | null;
  BRDG_GATE_NO: string | null;
  /** 인도장 고객번호 (여권 · 출국시간 · 시간대로 채번한 번호, 예: 'A0024') — ⚠ 가정 스키마: 실제 컬럼명 미확인. 없으면 null */
  DLV_CUST_NO: string | null;
}

/** 사내 VOC — ⚠ 가정 스키마 (실제 테이블 수령 전). 빌번호는 없을 수 있음 */
export interface VocRow {
  VOC_NO: string;
  /** YYYYMMDDHH24MISS */
  RCPT_DTTM: string;
  /** APP 앱 리뷰 · CALL 콜센터 · BOT 챗봇 · GATE 인도장 현장 */
  CHNL_CD: 'APP' | 'CALL' | 'BOT' | 'GATE';
  /** C 불만 · Q 문의 · P 칭찬 */
  VOC_TYPE_CD: 'C' | 'Q' | 'P';
  VOC_CONT: string;
  BILL_NO: string | null;
  FLGT_NO: string | null;
}

/**
 * 항공편 운항 정보 — ⚠ 가정 스키마 (실제 테이블 · 연계 수령 전).
 * 하루 안에서 FLGT_NO는 겹치지 않는다고 가정한다 (키: DPTR_DT + FLGT_NO).
 */
export interface FlightRow {
  FLGT_NO: string;
  /** 출발 예정일 YYYYMMDD (KST) */
  DPTR_DT: string;
  /** 계획 출발시각 YYYYMMDDHH24MI */
  SCHD_DPTR_DTTM: string;
  /** 변경 출발시각. 변경이 없으면 null */
  ESTM_DPTR_DTTM: string | null;
  TMNL_CD: 'T1' | 'CON' | 'T2';
  BRDG_GATE_NO: string | null;
  /** SCH 예정 · DLY 지연 · DEP 출발 · CNL 결항 */
  FLGT_STAT_CD: 'SCH' | 'DLY' | 'DEP' | 'CNL';
  DEST_NM: string | null;
}

export interface Page<T> {
  items: T[];
  /** 다음 요청에 그대로 넘기는 불투명 커서 */
  nextCursor: string;
  hasMore: boolean;
  /** 게이트웨이 기준 조회 시각 (ISO, KST 오프셋) */
  asOf: string;
}

/* ───────────── 대시보드 스냅샷 DTO (server → web) ───────────── */

export type Level = 'ok' | 'warn' | 'jam';

export interface Settings {
  /** 구간별 SLA(분) */
  sla: Record<ClusterId, number>;
  /** ratio 경계: ok ≤ warn < … ≤ jam < 정체 */
  thresholds: { warn: number; jam: number };
  /** VOC 배지 노출 최소 건수 */
  vocBadgeMin: number;
  /** 평시 대비 이 배수 초과면 VOC 배지 빨강 */
  vocSpikeRatio: number;
  /** 출국 임박 리스크 기준(분) */
  riskWindowMin: number;
  /** 인도장별 창구 운영 */
  gates: Record<GateCode, { counters: number; perCounterPerHour: number }>;
  /** 고객 대기시간 목표(분) */
  targetWaitMin: number;
  /** 선행시간(출국 몇 분 전에 찾으러 오는가) 기본값. 평시 이력에서 분포를 못 구했을 때만 쓴다 */
  pickupLead: { medianMin: number; spreadMin: number };
  /** 원패킹 분할 분석 기준 — 임시값 */
  onePack: {
    /** 비교에 필요한 집단별 최소 고객 수 */
    minSample: number;
    /** 늦은 빌 1건을 다시 합치는 데 드는 시간(분) — 현장 확인 전 임시값 */
    mergeMinPerBill: number;
  };
}

export interface ClusterRow {
  processStateId: string;
  processState: string;
  stage: Stage;
  saleType: SaleType | '미상' | '전체';
  bill: string;
  loc: string;
  count: number;
  /** 평균 체류(분). 인도·미인도·반입 행은 null */
  avgDwellMin: number | null;
  level: Level | null;
}

export interface ClusterSnapshot {
  id: ClusterId;
  name: string;
  place: string;
  stage: Stage;
  x: number;
  y: number;
  labelOffset: number;
  diamond: boolean;
  sla: number;
  /** 체류 빌: 진행 중인 빌만 (04 고객인도 · 05 미인도 · 06 반입등록 · 07 반입확정 제외 — 결정 #6). 제외한 빌은 rows와 미인도 현황에만 있다 */
  count: number;
  avgDwellMin: number;
  ratio: number;
  level: Level;
  rows: ClusterRow[];
  /** 최근 8시간 시간대별 평균 체류(분), 오래된 것부터 */
  trend: { hour: number; avgDwellMin: number | null }[];
  /** baseline: 평시 하루의 같은 직전 60분 창 건수(결정 #17). 평시 기준선이 없으면 null (결정 #7) */
  voc: { count1h: number; baseline: number | null; keywords: string[] };
  note: string;
}

export interface StageSummary {
  stage: Stage;
  name: string;
  /** 수령 단계는 최근 1시간 인도 건수 */
  count: number;
  avgDwellMin: number;
  sla: number;
  ratio: number;
  level: Level;
}

export interface VocItem {
  id: string;
  at: string;
  channel: '앱 리뷰' | '콜센터' | '챗봇' | '인도장 현장';
  sentiment: '부정' | '문의' | '긍정';
  text: string;
  billNo: string | null;
  clusterId: ClusterId | null;
  /** bill: 빌번호로 당시 위치 매핑 · inferred: 키워드·시각·편명 추정 · none: 매핑 불가 */
  matchedBy: 'bill' | 'inferred' | 'none';
  confidence: number;
  keywords: string[];
}

export interface EventItem {
  at: string;
  tag: '정체' | '주의' | '해소' | '이동' | '도착' | '인도' | '미인도';
  message: string;
}

export interface InsightCard {
  tone: 'jam' | 'warn' | 'info';
  title: string;
  metric: string;
  body: string;
  /** 규칙 기반 카드처럼 추정 문장이면 true (화면에 "추정" 표시 — 결정 #15). 없으면 false로 읽는다 */
  estimated?: boolean;
}

/**
 * 기여 요인 (결정 #11). rank = 1부터 (영향이 큰 순).
 * evidence = 근거 수치 한 줄 (규칙 기반: "배차 간격 평시의 1.8배" 등). AI · 에이전트 원인은 근거를 detail에 쓰므로 없을 수 있다.
 * sharePct = AI(llm)가 낸 기여 비율(%). 규칙 기반은 단위가 다른 무게를 섞게 되어 내지 않는다. 에이전트는 0(화면이 숨긴다)
 */
export interface InsightCause {
  title: string;
  detail: string;
  rank: number;
  evidence?: string;
  sharePct?: number;
}

export interface Insight {
  /** 분석의 기준 시각 (ISO). 에이전트 분석이면 파이프라인이 자료를 받은 시각(asOf)이다 */
  generatedAt: string;
  /** llm: 서버가 AI를 직접 불러 만든 문구 · rule: 규칙 기반 · agents: 에이전트 파이프라인이 검증해 보낸 문구 */
  source: 'llm' | 'rule' | 'agents';
  model: string | null;
  headline: { title: string; clusterId: ClusterId | null };
  summary: string;
  causes: InsightCause[];
  actions: { title: string; expectedEffect: string }[];
  cards: InsightCard[];
  clusterNotes: Partial<Record<ClusterId, string>>;
  error?: string;
  /**
   * 에이전트 분석(source = 'agents')일 때만 있다. gate = 인도장 관리자용 문장(3줄 이내), hq = 본사 운영용 문장(5줄 이내),
   * receivedAt = 서버가 받은 시각 (ISO). 문장은 검증을 통과한 그대로이고 서버가 고치지 않는다
   */
  agentRun?: { runId: string; gate: string[]; hq: string[]; receivedAt: string };
}

/* ───────────── 예측 (모든 값은 추정값) ───────────── */

export interface ForecastBucket {
  /**
   * 구간 시작 (ISO, KST). 구간 i = [경계 + i·bucketMin, +bucketMin), 경계 = generatedAt이 속한 bucketMin 경계 (결정 #33).
   * 첫 구간의 값(도착 · 수령)은 generatedAt 뒤 남은 부분만이다
   */
  start: string;
  /** 물건 도착 예상 (추정, 기댓값이라 소수 첫째 자리까지). 진행 중인 빌 + 아직 팔리지 않은 물량(평시 판매 패턴) */
  arrivals: number;
  /** 고객 수령 수요 예상 (추정, 기댓값이라 소수 첫째 자리까지). 진행 중인 빌 + 아직 팔리지 않은 물량(평시 판매 패턴) */
  pickups: number;
  /** 구간 끝 대기 건수 (추정) */
  backlog: number;
  /** 구간 끝에 줄 맨 뒤에 선 고객의 예상 대기시간(분, 추정) */
  waitMin: number;
  /** 목표 대기시간을 지키는 데 필요한 창구 수. 현재 창구 수로 넘어온 잔량 기준이라 구간마다 독립된 값이다 ("그 구간부터 늘렸을 때") */
  requiredCounters: number;
  /** waitMin ≤ 목표: ok · ≤ 목표×2: warn · 그 이상: jam */
  level: Level;
}

export interface GateForecast {
  gate: GateCode;
  clusterId: ClusterId;
  counters: number;
  perCounterPerHour: number;
  /** 지금 기다리는 건수 (추정) = counterQueueNow + waitingGoodsNow (결정 #24, 예전 화면과 맞추려고 합을 그대로 둔다) */
  backlogNow: number;
  /**
   * 창구 앞 줄 (추정): 물건이 인도장에 접수(P13)됐고 아직 인도 · 미인도가 아니며 고객이 왔다고 볼 건수.
   * 대기열(today[].backlog · waitMin)의 시작 잔량은 이 값만 쓴다 (결정 #24)
   */
  counterQueueNow: number;
  /** 물건 기다리는 고객 (추정): 물건이 아직 인도장에 접수되지 않았는데 고객이 왔다고 볼 건수. 대기열 시작 잔량에는 넣지 않는다 (결정 #24) */
  waitingGoodsNow: number;
  /** 30분 × 6. 30분 경계(:00 · :30)에 맞춘다: 첫 칸은 지금 시각이 속한 칸이고 지금 뒤 남은 부분만 담는다 (결정 #33) */
  today: ForecastBucket[];
  /** today 중 waitMin이 가장 큰 구간(같으면 앞 구간). 전부 ok면 null */
  peak: { start: string; waitMin: number; requiredCounters: number; level: Level } | null;
  /** 수요가 큰 편 (이미 팔린 빌 기준). depTime은 ISO(KST)이고 변경 출발시각을 반영한다. count = 지금 기다리는 건수 + 예측 범위 안 수요 (추정) */
  drivers: { flightNo: string; depTime: string; delayed: boolean; count: number }[];
  /** 다음 날 0~23시(KST). 다음 날 운항 정보를 받지 못했으면 빈 배열 */
  tomorrow: { hour: number; pickups: number; requiredCounters: number; waitMin: number }[];
  /** 수집 이상(`Snapshot.collector.stale`) 중에 오래된 자료로 낸 예측이면 true. 정상일 때는 없다 */
  stale?: boolean;
}

/** 예측 정확도 요약: 저장해 둔 예측(1시간 전 · 2시간 전)과 구간이 끝난 뒤의 실제 값을 비교한 결과 */
export interface AccuracySummary {
  /** 비교한 구간 수 (인도장 × 30분 구간. 실제와 1시간 전 · 2시간 전 예측 중 하나 이상이 있는 것) */
  n: number;
  /** 그중 1시간 전 예측과 비교한 구간 수 (`arrivalsWape.h1`의 표본) */
  nH1: number;
  /** 그중 2시간 전 예측과 비교한 구간 수 (`arrivalsWape.h2`의 표본) */
  nH2: number;
  /** 비율을 내는 최소 비교 구간 수. `n`이 이보다 적으면 비율(오차 · 적중 · 재현)은 null ("비교 구간 부족") */
  minBuckets: number;
  /** 1시간 전 · 2시간 전 예측의 도착 건수 WAPE (0~1). 표본 없으면 null */
  arrivalsWape: { h1: number | null; h2: number | null };
  /**
   * 정체(level jam) 예고의 적중: 예고한 구간(예측 대기 > 목표 × 2) 중 실제 값도 목표 × 2를 넘은 비율. 예고가 없으면 null.
   * 실제 값은 고객 대기가 아니라 대용값이다(`actualProxy`)
   */
  jamPrecision: number | null;
  /** 실제 값이 목표 × 2를 넘은 구간 중 미리 예고했던 비율. 넘은 구간이 없으면 null */
  jamRecall: number | null;
  /**
   * 적중 판정에 쓴 "실제 값"이 무엇인가. 'goods-dwell' = 그 구간에 인도된 빌의 물건이 인도장에 머문 시간
   * (도착 P13 → 인도 P14 평균). 고객이 줄 선 시간은 관측할 수 없어 쓰는 대용값이다
   */
  actualProxy: 'goods-dwell';
  /**
   * 목표 대기는 예측을 기록한 때의 값을 쓴다. 그 값이 없는 옛 기록이 하나라도 있어 지금 설정으로 판정했으면 true
   */
  targetFromSettings: boolean;
  /** 조회 범위 (ISO, KST) */
  from: string;
  to: string;
  /** 실제로 비교된 첫 구간의 시작 ~ 마지막 구간의 끝 (ISO, KST). 비교한 구간이 없으면 null */
  spanFrom: string | null;
  spanTo: string | null;
}

/** 스냅샷에 싣는 정확도: 요약에 정체 예고 건수를 더한 것 (화면의 "7건 중 6건 적중") */
export interface ForecastAccuracy extends AccuracySummary {
  /** 정체를 예고한 구간 수 (실제 값을 잴 수 있었던 구간만) */
  jamForecast: number;
  /** 그중 실제 값도 목표 × 2를 넘은 구간 수 */
  jamHit: number;
}

export interface Forecast {
  generatedAt: string;
  /** 이 객체의 건수 · 대기시간 · 창구 수는 모두 추정값이다 (항상 true) */
  estimated: true;
  bucketMin: number; // 30
  horizonMin: number; // 180 (첫 구간 시작 = 30분 경계부터. 경계가 아닌 시각이면 지금부터는 그만큼 짧다)
  targetWaitMin: number;
  /** 선행시간 분포 출처 */
  leadSource: 'history' | 'default';
  /** 다음 날 날짜 YYYYMMDD와 확정 물량 비율 */
  tomorrow: { date: string; knownShare: number } | null;
  /** 운항 정보를 받지 못해 헤더의 출국 시각만 썼으면 true */
  flightsMissing: boolean;
  /** 도착 예측의 근거: 인도장을 몰라 뺀 빌 수, 평시 처리시간이 없어 SLA 기본값을 쓴 빌 수 */
  arrivalBasis: { unknownGate: number; fallbackUsed: number };
  /** 이 예측을 읽을 때 알아야 할 한계 (화면 · 보고에 그대로 쓸 수 있는 문장) */
  caveats: string[];
  gates: GateForecast[];
  /**
   * 최근 24시간(조회 범위)의 예측 정확도. 실제 비교된 기간은 `spanFrom ~ spanTo`.
   * 비교한 구간이 모자라면(집계 중) null — 0%로 보이게 하지 않는다.
   */
  accuracy: ForecastAccuracy | null;
}

export interface Snapshot {
  asOf: string;
  /** 서버가 판단한 오늘 (KST YYYYMMDD, `formatDbTime(now, 8)` — 결정 #56). 화면은 자기 시계 대신 이 값을 쓴다 */
  today: string;
  /** 수집 상태. 시각 · 지연은 서버 시계 기준이다 */
  collector: {
    /** 마지막 수집 성공 시각 (ISO). 한 번도 성공하지 못했으면 null */
    lastPollAt: string | null;
    /** 마지막 수집 성공 이후 지난 초. 한 번도 성공하지 못했으면 0 */
    lagSec: number;
    /** 수집 이상: 마지막 성공 수집이 수집 주기의 3배보다 오래됐거나 한 번도 성공하지 못했다. 이때 스냅샷의 수치는 마지막 성공 시각(asOf − lagSec)의 자료다 */
    stale: boolean;
    /** 마지막 성공 수집 이후 지난 분(내림). 한 번도 성공하지 못했으면 0 */
    staleMin: number;
    mode: 'mock' | 'gateway';
    error: string | null;
    billsTracked: number;
    /**
     * 시뮬레이터(Mock Gateway) 상태. mock 모드가 아니거나 아직 /_sim/info를 받지 못했으면 null.
     * generation: 시뮬레이터 설정 세대 (적용할 때마다 +1), appliedAt: 적용(또는 기동) 시각 ISO KST,
     * isDefault: 하루를 만드는 설정이 기본값과 같은가 (날짜 · 시작 시각 · 배속은 빼고 비교 — isDefaultSimConfig)
     * speed: 배속 (시뮬레이터 시각 = 실제 경과 × speed — 수집 사이 시각을 늘릴 때 곱한다),
     * dayIndex: 진행 중인 날 순번(0부터, 끝났으면 days − 1), days: 기간(일), ended: 기간이 끝나 시뮬레이터 시각이 멈췄는가.
     * 서버는 늘 채운다(값 또는 null). 선택 필드인 것은 이 필드가 생기기 전의 화면 개발용 예제 자료와 맞추기 위해서다 — 없으면 null로 읽는다.
     */
    sim?: {
      generation: number; appliedAt: string; isDefault: boolean;
      speed: number; dayIndex: number; days: number; ended: boolean;
    } | null;
  };
  /** inProcess: 진행 중 빌 (05 미인도 · 06 반입등록 제외 — 결정 #6) */
  kpi: { inProcess: number; avgLeadMin: number; delivered1h: number };
  clusters: ClusterSnapshot[];
  stages: StageSummary[];
  heatmap: {
    hours: number[];
    currentHour: number;
    rows: { processStateId: string; processState: string; stage: Stage; cells: (number | null)[] }[];
  };
  matrix: {
    bills: [string, string][];
    locs: [string, string][];
    cells: { bill: string; loc: string; count: number; stage: Stage; level: Level | null }[];
  };
  voc: {
    total1h: number;
    /** 평시 하루의 같은 직전 60분 창 VOC 건수 (결정 #17) */
    baseline1h: number;
    /** 평시 대비 증감(%). 평시 기준선이 없거나 평시 0건이면 null (결정 #7) */
    vsBaselinePct: number | null;
    /** 정체·주의 구간으로 매핑된 VOC 비중(%) */
    congestedSharePct: number;
    /**
     * 구간별 (체류/SLA) vs (VOC/평시) Pearson r. VOC는 빌번호 · 편명으로 연결된 것만 센다 (본문 추정 제외 — 결정 #21).
     * 평시 기준선이 없으면 null
     */
    correlationR: number | null;
    /** 최근 1시간 0건이고 평시도 0 또는 없음인 구간은 뺀다 (결정 #19) */
    byCluster: { clusterId: ClusterId; count: number; baseline: number | null; keywords: string[]; ratio: number; level: Level }[];
    lag: { clusterId: ClusterId; buckets: { label: string; dwellRatio: number | null; voc: number; level: Level | null }[] };
    /** 최근 VOC 20건. text는 개인정보를 가린 문장이다 (mask.ts — 결정 #23) */
    feed: VocItem[];
    mapping: { bill: number; inferred: number; none: number };
  };
  delay: {
    /** baselineMin: 평시 같은 시간대 평균 체류(분). 평시 값이 없으면 null (결정 #7) */
    stageCompare: { stage: Stage; name: string; currentMin: number; baselineMin: number | null }[];
  };
  saleTypes: { saleType: SaleType; inProcess: number; avgLeadMin: number }[];
  undelivered: {
    total: number;
    byGate: { clusterId: ClusterId; name: string; count: number }[];
    returnRegistered: number;
    returnConfirmed: number;
  };
  departureRisk: {
    windowMin: number;
    total: number;
    /** depTime · remainMin: 운항 정보가 있으면 변경 출발(ESTM → SCHD), 없으면 헤더 출국 시각. 결항 편은 뺀다 (결정 #22) */
    items: { flightNo: string; depTime: string; remainMin: number; dest: string; gate: string; location: string; count: number }[];
  };
  events: EventItem[];
  insight: Insight | null;
  /** 인도장 예측. 계산하지 못했으면 null */
  forecast: Forecast | null;
  settings: Settings;
  /**
   * 서버가 기동할 때 읽은 설정 파일에서 기본값으로 바꾸거나 버린 항목 경로 (결정 #53, 예: 'gates.T1W.counters', 모르는 항목 'oldThing',
   * 파일 전체를 못 읽었으면 '(전체)'). 값은 싣지 않는다. 설정을 저장하면 비워진다. 비어 있으면 알릴 것 없음
   */
  settingsWarnings: string[];
}

/**
 * 일일 요약 (GET /api/summary). 서버가 이력 기록에서 만든 하루 집계이며 화면은 이 값을 그대로 보여 준다.
 * 시간은 모두 10분 간격 기록에서 센 것이라 10분 단위다
 */
export interface DailySummary {
  /** YYYYMMDD (KST) */
  date: string;
  /** 도면 순서대로 모든 구간. 기록이 없던 구간도 0 · null로 나온다 */
  clusters: {
    id: ClusterId; name: string;
    /** 주의 · 정체였던 시간(분). 10분 간격 기록 수 × 10 (기록이 없던 시간은 세지 않으므로 실제보다 짧을 수 있다) */
    warnMin: number; jamMin: number;
    /** 가장 나빴던(SLA 대비 비율이 가장 높았던) 기록의 시각과 그때의 평균 체류 · 비율. 기록이 없거나 비율이 줄곧 0이면 null (이유는 worstNote) */
    worst: { at: string; avgDwellMin: number; ratio: number } | null;
    /**
     * worst가 null인 이유 (결정 #48): 'no-record' = 그날 이 구간 기록이 없음, 'no-dwell' = 기록은 있으나 체류 빌이 줄곧 0(비율 0).
     * worst가 있으면 null
     */
    worstNote: 'no-record' | 'no-dwell' | null;
    /** 정체 구간 [시작, 끝] 목록 (ISO). 10분 칸 경계 시각이고, 기록이 빈 칸을 사이에 둔 정체는 잇지 않는다 */
    jamSpans: [string, string][];
    /**
     * 그날 이 구간에 연결된 VOC 건수 (근사값, 결정 #49). 시(KST)마다 그 시의 마지막 기록의 "최근 1시간 건수"를 더한 것이라
     * 표본 사이가 1시간보다 벌어지면 그 사이 VOC는 빠지고, 1시간보다 가까우면 겹쳐 두 번 세질 수 있다. 첫 표본에는 전날 끝의 몇 분이 섞일 수 있다
     */
    vocTotal: number;
    /**
     * VOC 표본이 없어 합계에서 빠진 시간 수 (결정 #49). 06시부터 끝(오늘이면 지금이 속한 시, 지난 날짜면 23시)까지의 시 중
     * 이 구간 표본이 하나도 없는 시의 수. 그 시는 0건이 아니라 "알 수 없음"이다
     */
    vocMissingHours: number;
  }[];
  /**
   * 구간 값을 더한 합계 (화면이 다시 더하지 않도록 서버가 함께 준다).
   * jamClusters = 정체 시간이 있었던 구간 수, jamMin = 구간별 정체 시간의 합(여러 구간이 같은 시각에 정체였으면 겹쳐 더해진다),
   * vocTotal = 구간별 VOC 건수의 합 (근사값: 위 설명 참고. 구간에 연결되지 않은 VOC는 들어 있지 않다),
   * vocMissingHours = 06시 ~ 끝까지의 시 중 구간 기록이 하나도 없는 시의 수 (그 시의 VOC는 합계에 빠져 있다 — 결정 #49)
   */
  totals: { jamClusters: number; jamMin: number; vocTotal: number; vocMissingHours: number };
  /** 그날의 인사이트 헤드라인 (시간순, 연속 중복 제거). 개인정보 가리기를 거쳐 기록된 제목 */
  headlines: { at: string; text: string }[];
  /**
   * 예측 정확도: 구간 시작이 그날인 (인도장 × 30분 구간)의 예측과 실제 비교. 비교한 구간이 하나도 없으면 null.
   * 비교 구간이 `minBuckets`(스냅샷과 같은 6)개 미만이면 비율은 모두 null이고 `n` · `nH1` · `nH2`만 준다 ("비교 구간 부족").
   * 적중은 예측을 기록한 때의 목표 대기로 판정한다 (옛 기록은 지금 설정 — `targetFromSettings`)
   */
  accuracy: AccuracySummary | null;
  /**
   * 이력이 비어 있는 시간(분, 결정 #51): 06:00부터 끝(오늘이면 지금, 지난 날짜면 24:00)까지 중 구간 기록이 덮지 않은 시간.
   * 기록 하나가 자기 10분 칸을 덮는다 (오늘의 마지막 칸은 지금까지만). 06:00 전 기록은 세지 않는다.
   * 서버가 꺼져 있던 시간뿐 아니라 수집이 멈춰 있던 시간(오래된 자료라 기록하지 않음), 첫 기록 전 · 마지막 기록 뒤도 포함한다
   */
  gapMin: number;
}

/** GET · PUT /api/settings 응답: 설정 + 설정 파일 경고 (Snapshot.settingsWarnings와 같은 값, 결정 #53). PUT 요청의 이 필드는 무시된다 */
export type SettingsResponse = Settings & { settingsWarnings: string[] };

/** GET /api/meta 응답 */
export interface ServerMeta {
  /** 설정 변경에 관리 토큰(x-admin-token)이 필요한가 */
  settingsProtected: boolean;
}

/**
 * 원패킹 분석 — 고객 집단 하나의 집계.
 * 원패킹 = 물건이 한 번에(접수일시 하나) 접수된 고객, 분할 = 접수일시가 둘 이상인 고객.
 */
export interface GroupStat {
  customers: number;
  bills: number;
  /** 미인도 고객 비율 (0~1, 빌이 한 건이라도 미인도인 고객 ÷ 고객). customers가 0이면 null */
  undeliveredRate: number | null;
  /**
   * 물건이 다 모인 뒤 인도까지(분) 중앙값 · 90번째 백분위. 전부 접수 · 전부 인도된 고객만 잰다. 그런 고객이 없으면 null.
   * 고객이 기다린 시간이 아니다 (고객이 온 시각은 이력에 없다)
   */
  handoverMedianMin: number | null;
  handoverP90Min: number | null;
}

/** 두 집단의 비율 차와 그 범위 (추정) */
export interface RateDiff {
  /** 분할 − 원패킹 (비율 차) */
  value: number;
  /**
   * 95% 구간 (정규 근사). 표본이 적거나 비율이 0 · 1에 가까우면 맞지 않는다.
   * 두 집단 비율이 모두 0 또는 모두 1이면 null이다 (폭 0인 구간이 확정값처럼 보이지 않게 — 결정 #47, 이때 value는 0)
   */
  low: number | null;
  high: number | null;
}

/**
 * 미인도 비율 비교 판정. 두 집단의 비율이 다른지만 말한다 — 분할이 미인도의 원인인지는 말하지 않는다 (상관관계).
 * split-worse = 분할 쪽 비율이 높다(구간이 0보다 위), onepack-worse = 원패킹 쪽이 높다,
 * no-difference = 구간이 0을 포함한다, insufficient = 표본이 모자라 판정하지 않는다
 */
export type SplitVerdict = 'split-worse' | 'no-difference' | 'onepack-worse' | 'insufficient';

/** 시(KST 0~23)별 늦은 빌 수 */
export type LateBillsByHour = { hour: number; lateBills: number }[];

/**
 * 원패킹 분석 결과 (하루치).
 * 지난 날짜는 이력의 그날 마지막 기록이다. 결정 #40 · #41 · #43 · #45 · #46 이전에 쓴 옛 기록에는 그 필드가 없어
 * API가 null로 채운다 (`computedAt`은 기록 시각, `mergeMinPerBill`은 workload.minPerBill로 채운다)
 */
export interface OnePackAnalysis {
  /** YYYYMMDD — 출국일 기준 (고객 묶음 키의 출국일 = 헤더 DPTR_DTTM의 KST 날짜) */
  date: string;
  /** 계산 시각 (ISO KST). 오늘은 이번 계산의 기준 시각, 지난 날짜는 기록 시각 (결정 #45) */
  computedAt: string;
  /** 판정에 쓴 집단별 최소 고객 수 (계산 당시 설정값, 결정 #40). 옛 기록이면 null */
  minSample: number | null;
  /** 합치기 건당 작업시간(분, 계산 당시 설정값, 결정 #40) */
  mergeMinPerBill: number;
  /**
   * 고객 묶음을 만들지 못해 뺀 빌 수. 고객번호가 없는 빌과, 인도장 · 출국 시각을 몰라 키를 만들지 못한 빌을 합친 값이다.
   * ⚠ 이 출국일만의 값이 아니다 — 조회 시점에 서버가 가진 빌 전체 기준이다 (출국일을 모르는 빌은 날짜로 나눌 수 없다)
   */
  noKey: number;
  /**
   * 판매취소(빌상태 08)로 묶음에서 뺀 빌 수 — 헤더 출국일이 이 날짜인 빌 (결정 #41).
   * 출국 시각을 모르는 취소 빌은 날짜로 나눌 수 없어 들어가지 않는다. 옛 기록이면 null
   */
  canceledBills: number | null;
  /** 빌 일부만 판매취소된 고객 수 (이 출국일, 남은 빌이 1건 이상). 이 고객들은 남은 빌로 판단한다. 옛 기록이면 null */
  partlyCanceledCustomers: number | null;
  /**
   * 비교는 빌 2건 이상이고 출국이 지났고 모든 빌이 접수된 고객만 (1건 고객은 분할될 수 없다).
   * 출국이 지났는지는 운항 정보의 변경 출발(ESTM → SCHD), 운항 정보가 없으면 헤더 DPTR_DTTM으로 본다 (결정 #44).
   * 일부만 접수된 고객은 `partial`, 한 건도 접수되지 않은 고객은 `noneReceived`로 따로 센다 (결정 #43)
   */
  onePack: GroupStat;
  split: GroupStat;
  /**
   * 일부만 도착: 출국이 지난 빌 2건 이상 고객 중 1건 이상 · 빌 수 미만이 접수된 고객 (결정 #43).
   * 원패킹 · 분할 비교에는 넣지 않는다. 옛 기록이면 null
   */
  partial: { customers: number; undeliveredRate: number | null } | null;
  /** 출국이 지난 빌 2건 이상 고객 중 한 건도 접수되지 않은 고객 수 (결정 #43). 옛 기록이면 null */
  noneReceived: number | null;
  /** 미인도 비율 차 (분할 − 원패킹). 한쪽 집단이 비어 있으면 null */
  undeliveredDiff: RateDiff | null;
  verdict: SplitVerdict;
  /** 빌 수가 같은 고객끼리 비교 (모든 빌이 접수된 고객만) */
  byBillCount: { bucket: '2-3' | '4-8' | '9+'; onePack: GroupStat; split: GroupStat; undeliveredDiff: RateDiff | null }[];
  /** 발생 현황 — 물건이 하나라도 접수된 빌 2건 이상 고객 전체 (출국 전 · 일부만 도착 포함) */
  occurrence: {
    customers: number;
    splitCustomers: number;
    /** 분할 고객 ÷ 고객. customers가 0이면 null */
    splitRate: number | null;
    /** 늦은 빌 수: 첫 회차보다 늦게 접수된 빌 (출국 전 · 미인도 포함, 결정 #42) */
    lateBills: number;
    byGate: { gate: GateCode; customers: number; splitCustomers: number; lateBills: number }[];
    /** 늦은 빌이 출국일 당일에 접수된 것의 KST 시(0~23)별 수 (결정 #46). 옛 기록은 날짜 구분 없이 전부 여기 있다 */
    byHour: LateBillsByHour;
    /** 늦은 빌이 출국일 전날(드물게 그 이전)에 접수된 것의 KST 시별 수 (결정 #46). 옛 기록이면 null */
    byHourPrevDay: LateBillsByHour | null;
    /** 회차 수 분포 */
    byBatches: { batches: '1' | '2' | '3+'; customers: number }[];
  };
  /** 합치기 작업량 추정 = 늦은 빌 수 × 건당 작업시간. 추정값이다 (건당 작업시간은 설정값, 현장 확인 전) */
  workload: {
    /** 실측이 아니라 추정임을 응답에 싣는다 (화면은 이 값으로 "추정" 표기) */
    estimated: true;
    /** 늦은 빌 수 (occurrence.lateBills와 같다) */
    lateBills: number;
    minPerBill: number;
    totalMin: number;
    /** totalMin ÷ 60 (소수 1자리) */
    personHours: number;
    byGate: { gate: GateCode; totalMin: number }[];
  };
}

/** 원패킹 분석 추이 표의 한 행 (하루, `GET /api/onepack/range`). 비율은 0~1, 집단이 비어 있으면 null */
export interface OnePackRangeRow {
  /** YYYYMMDD — 출국일 */
  date: string;
  /** 분할 고객 ÷ 빌 2건 이상 접수 고객 */
  splitRate: number | null;
  /** 늦은 빌 수: 첫 회차보다 늦게 접수된 빌 (출국 전 · 미인도 포함) */
  lateBills: number;
  /** 원패킹 고객의 미인도 비율 */
  onePackUndeliveredRate: number | null;
  /** 분할 고객의 미인도 비율 */
  splitUndeliveredRate: number | null;
}
