/**
 * 하루치 면세 인도 흐름 시뮬레이션.
 * - 빌마다 판매형태·경로·출국편을 정하고, 처리상태별 소요시간을 확률적으로 뽑아 B00101H 이력 행을 만든다.
 * - 정체는 "원인"으로 넣는다 (배차 간격 확대, 원패킹 일괄 처리, 세관 지연, 인도장 인력 부족).
 *   결과(체류 증가)는 원인으로부터 자연스럽게 나온다.
 * - 인도장 대기도 원인에서 나온다: 고객이 오는 시각(실제 출발시각 − 선행시간), 창구 수, 창구당 처리량.
 *   고객은 온 순서대로 줄을 서고, 물건이 아직 없으면 도착할 때까지 기다린 뒤 줄에 선다.
 * - VOC는 빌의 실제 상태(상품 미도착인데 고객이 인도장에 옴, 출국 임박인데 지연 중, 인도장 줄)로부터
 *   확률적으로 생성한다. 정체 ↔ VOC 상관은 데이터에서 "발견"되어야 한다.
 * - 고객 묶음: 같은 편 · 같은 경로 · 같은 판매형태이고 판매 시각이 가까운(30분 안) 빌을 고객 1명당 1~N건으로 묶어 인도장 고객번호(DLV_CUST_NO)를 붙인다.
 *   같은 고객의 빌은 함께 움직여 같은 분에 접수되지만, 일부가 나뉘어 늦게 접수되기도 한다(분할 도착).
 *   분할은 도착 시각만 다르게 만든다. 인도 · 미인도는 창구 대기열이 정하고, 인도장의 합치기 작업은 흉내 내지 않는다.
 */
import {
  clusterOf, DEFAULT_SIM_CONFIG, formatDbTime, kstDayStart, parseDbTime, simDaySalesScale, STANDARD_PATHS,
  type B00101HRow, type SimConfig, type ClusterId, type FlightRow, type GateCode, type Route, type SaleBillHeader, type SaleType, type VocRow,
} from '@ax/shared';

const MIN = 60_000;
const DAY_MS = 86_400_000;

export interface Scenario {
  id: string;
  label: string;
  /** 시작·종료 (당일 HH:MM) */
  from: string;
  to: string;
  enabled: boolean;
}

/** 정체 시나리오 기본값 — shared DEFAULT_SIM_CONFIG.scenarios의 사본 (값은 이 파일에 있던 상수와 같다) */
export const DEFAULT_SCENARIOS: Scenario[] = DEFAULT_SIM_CONFIG.scenarios.map((s) => ({ ...s }));

/** 인도장 창구 운영: 창구 수와 창구 하나가 1시간에 처리하는 건수 */
export interface GateOps { counters: number; perCounterPerHour: number }

/** 인도장별 창구 운영 기본값 — 현장 확인 전 임시값. shared DEFAULT_SIM_CONFIG.gateOps의 사본 (T1E 6 · T1W 4 · CON 3 · T2 5개, 창구당 40건/시) */
export const DEFAULT_GATE_OPS: Record<GateCode, GateOps> = Object.fromEntries(
  Object.entries(DEFAULT_SIM_CONFIG.gateOps).map(([g, o]) => [g, { ...o }]),
) as Record<GateCode, GateOps>;

const GATES: readonly GateCode[] = ['T1E', 'T1W', 'CON', 'T2'];

/* ───────── 고객 묶음 · 분할 도착 (시뮬레이터 가정 — 모두 임시값, 실데이터가 오면 다시 맞춘다) ───────── */
/** 고객 1명의 빌 수 분포(%): 1건 · 2~3건 · 4~8건 · 9~15건 */
export type BundleSizePct = SimConfig['bundleSize'];
/** 묶음 크기 구간별 [최소 건수, 최대 건수] — BundleSizePct의 키 순서 */
const BUNDLE_SIZE_BINS: readonly (readonly [keyof BundleSizePct, number, number])[] = [['one', 1, 1], ['twoToThree', 2, 3], ['fourToEight', 4, 8], ['ninePlus', 9, 15]];
/**
 * 비율(%) → [누적 확률, 최소 건수, 최대 건수]. 합으로 나눠 마지막 누적값이 정확히 1이 되게 한다.
 * 기본값(45 · 35 · 17 · 3)이면 0.45 · 0.8 · 0.97 · 1로 예전 상수와 비트 단위로 같다.
 */
function bundleSizeDist(pct: BundleSizePct): (readonly [number, number, number])[] {
  const total = BUNDLE_SIZE_BINS.reduce((s, [k]) => s + pct[k], 0);
  let acc = 0;
  return BUNDLE_SIZE_BINS.map(([k, lo, hi]) => {
    acc += pct[k];
    return [acc / total, lo, hi] as const;
  });
}
/**
 * 고객 1명의 빌 수 분포 기본값: [누적 확률, 최소 건수, 최대 건수]. 구간 안에서는 균등.
 * 1건 45% · 2~3건 35% · 4~8건 17% · 9~15건 3% (shared DEFAULT_SIM_CONFIG.bundleSize).
 * 뽑은 건수만큼 묶을 빌(같은 편 · 경로 · 판매형태, 판매 시각이 가까운 이웃)이 없으면 있는 만큼만 묶으므로 실제 분포는 작은 쪽으로 치우친다
 * (2026-12-14 기본 시드: 고객의 약 73%가 1건, 가장 큰 묶음 6건).
 */
const BUNDLE_SIZE_DIST: readonly (readonly [number, number, number])[] = bundleSizeDist(DEFAULT_SIM_CONFIG.bundleSize);
/**
 * 한 고객의 빌은 한 번의 쇼핑에서 가까운 시각에 팔린다: 묶음의 첫 빌 판매부터 이 시간(분) 안에 팔린 빌만 같은 고객으로 묶는다.
 * 폭을 두지 않으면 일찍 팔린 빌이 한두 시간 뒤에 팔린 빌의 원패킹을 기다리게 되어 접수가 크게 늦어진다.
 * 같은 이유로 판매형태(= 창고 경로)가 다른 빌도 묶지 않는다: 빠른 경로의 빌이 느린 경로의 빌을 기다리게 된다.
 */
const BUNDLE_SALE_SPAN_MIN = 30;
/** 점 직행 빌이 다음 배차로 밀릴 때 늦어지는 시간(분) = 점→인도장 운송 배치 간격 */
const DIRECT_NEXT_SLOT_MIN = 15;

/** 고객 묶음(빌 2건 이상)이 나뉘어 도착할 확률 — 원인별 */
export interface SplitProb {
  /** 원패킹 일괄 처리(onePackBatch) 시간대에 원패킹을 시작한 빌이 있는 묶음에서 일부가 다음 배차로 밀릴 확률 */
  onePackBatch: number;
  /** 그 밖의 묶음에서 일부가 다음 배차로 밀릴 확률 */
  other: number;
}
/** 분할 확률 기본값 — 현장 · 실데이터 확인 전 임시값. shared DEFAULT_SIM_CONFIG.split의 사본 (0.3 · 0.05) */
export const DEFAULT_SPLIT_PROB: SplitProb = { ...DEFAULT_SIM_CONFIG.split };

export interface SimResult {
  events: { t: number; row: B00101HRow }[];
  headers: Map<string, SaleBillHeader>;
  vocs: { t: number; row: VocRow }[];
  bills: number;
  /** 당일 운항편 (계획 출발시각 순). 판매빌 헤더의 FLGT_NO · DPTR_DTTM과 일치한다 */
  flights: FlightRow[];
  /**
   * 검증용 정답 (시각 순). 실제 Gateway에는 없는 값이므로 HTTP 응답으로 내보내지 않는다.
   * 예측 검증 스크립트가 시뮬레이터를 직접 불러서 쓴다.
   */
  truth: {
    /**
     * 고객이 인도장에 온 시각. 물건이 늦어 받지 못하고 떠난 고객(미인도)도 포함하고,
     * 끝내 오지 않은 고객(미방문)과 인도장에 물건이 도착하지 않은 빌(판매취소)은 넣지 않는다.
     */
    customerArrivals: { t: number; gate: GateCode; billNo: string; flightNo: string }[];
    /** 물건이 인도장에 도착한 시각 (P13) */
    goodsArrivals: { t: number; gate: GateCode; billNo: string }[];
    /** 이 시뮬레이션에 쓴 창구 운영 (시나리오로 줄이기 전 기준값) */
    gateOps: Record<GateCode, GateOps>;
  };
}

/* ───────── RNG ───────── */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Flight { no: string; dest: string; dep: number; dlvGate: GateCode; boardingGate: string }

interface Segment { start: number; end: number; stateId: string; bill: string; loc: string; cluster: ClusterId | null }

interface SimBill {
  billNo: string;
  saleType: SaleType;
  route: Route;
  flight: Flight;
  saleAt: number;
  /** 고객이 인도장에 오는 시각 = 실제 출발시각(지연 반영) − 선행시간. 같은 고객의 빌은 묶음의 첫 빌 값으로 맞춘다 */
  customerAt: number;
  /** 선행시간을 정한 균등 난수 (예전 난수 소비 개수를 맞추는 데 쓴다) */
  leadU: number;
  /** 고객 묶음 (빌 생성이 끝난 뒤 정한다) */
  cust: Cust | null;
  cancelled: boolean;
  emit: Emit;
  /** 통물 경유: 원패킹(P10) 시작 · 종료 시각과, 그 뒤 두 단계(P11 · P12)에 쓸 주 난수를 미리 뽑아 둔 값 */
  center: { p10At: number; p10End: number; w11: number; g11: number; w12: number; combo11: string; combo12: string } | null;
  /** 점 직행: 혼자 갔을 때 인도장에 도착하는 시각과, 접수(P13)에 쓸 주 난수를 미리 뽑아 둔 값 */
  direct: { rawArrive: number; w13: number; noShow: boolean } | null;
  /** 창구 줄에 선 시각 = max(고객이 온 시각, 그 고객의 마지막 빌 접수). 줄에 서지 못했으면 null */
  queuedAt: number | null;
  segments: Segment[];
  deliveredAt: number | null;
  vocCount: number;
  lastVocAt: number;
}

type Emit = (time: number, stateId: string, bill: string, loc: string, r?: () => number) => void;

/** 고객 1명 = 같은 편 · 같은 경로 · 같은 판매형태이고 판매 시각이 가까운 빌 묶음 */
interface Cust {
  /** 인도장 고객번호 (인도장 · 출국일별 순번) */
  no: string;
  bills: SimBill[];
  customerAt: number;
  /** 이 고객의 빌 중 마지막으로 인도장에 접수된 시각 */
  lastArrived: number;
  /** 고객이 오지 않음 (묶음에서 빌번호가 가장 앞선 접수 빌의 값) */
  noShow: boolean;
  noShowBill: string | null;
}

/** 함께 움직여 같은 시각에 접수되는 빌 묶음 (보세운송 적재 단위). bump = 놓치는 차량 수 */
interface Lot { entry: number; gate: GateCode; bills: SimBill[]; bump: number }

const DESTS: [string, string[]][] = [
  ['KE', ['뉴욕', '파리', 'LA', '방콕', '싱가포르', '도쿄']],
  ['OZ', ['프랑크푸르트', '홍콩', '오사카', '시드니', '상하이']],
  ['7C', ['오사카', '후쿠오카', '다낭', '나리타', '세부']],
  ['TW', ['후쿠오카', '방콕', '나트랑', '삿포로']],
  ['LJ', ['나리타', '오키나와', '클라크']],
  ['ZE', ['나리타', '타이베이', '다낭']],
  ['JL', ['하네다', '나리타']],
  ['CX', ['홍콩']],
];

const PGM: Record<string, string> = {
  P01: 'SL_SALE_REG', P02: 'WM_PICK_REG', P03: 'WM_PICK_INSP', P04: 'BO_BOND_RCEP', P05: 'BO_RACK_STOR',
  P06: 'BO_TRNS_DECL_REG', P07: 'BO_TRNS_DECL_CNFM', P08: 'BO_CNTR_CARI', P09: 'BO_RACK_CNTR', P10: 'WM_ONEPACK',
  P11: 'BO_TRNS_DECL_REG', P12: 'BO_TRNS_DECL_CNFM', P13: 'DL_GATE_RCEP', P14: 'DL_CUST_DLV', P15: 'DL_UNDLV',
  P16: 'BO_RETN_DECL_REG', P17: 'BO_RETN_DECL_CNFM', CXL: 'SL_SALE_CNCL',
};

/* ───────── 운항편 ───────── */
const hmAt = (day0: number, hm: string) => day0 + (+hm.slice(0, 2) * 60 + +hm.slice(3, 5)) * MIN;
const dateSeed = (day0: number) => Number(formatDbTime(day0, 8));

/**
 * 하루 출국편 생성. 난수 호출 순서는 기존 simulateDay의 출국편 루프와 같다 (빌 · 이벤트 수 유지).
 * 편명이 겹치면 난수를 더 쓰지 않고 번호를 1씩 올려 하루 안에서 유일하게 만든다.
 */
function genFlights(day0: number, rnd: () => number): Flight[] {
  const uni = (a: number, b: number) => a + (b - a) * rnd();
  const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)];
  const flights: Flight[] = [];
  const used = new Set<string>();
  for (let t = hmAt(day0, '07:30'); t < hmAt(day0, '23:55'); t += uni(3, 7) * MIN) {
    const [air, dests] = pick(DESTS);
    const r = rnd();
    const dlvGate: GateCode = r < 0.3 ? 'T2' : r < 0.6 ? 'T1E' : r < 0.82 ? 'T1W' : 'CON';
    const boardingGate = dlvGate === 'T2' ? `T2 ${200 + Math.floor(rnd() * 70)}` : dlvGate === 'CON' ? `T1 ${101 + Math.floor(rnd() * 32)}` : dlvGate === 'T1E' ? `T1 ${30 + Math.floor(rnd() * 21)}` : `T1 ${1 + Math.floor(rnd() * 29)}`;
    let num = 100 + Math.floor(rnd() * 900);
    while (used.has(`${air}${num}`)) num = num >= 999 ? 100 : num + 1;
    const no = `${air}${num}`;
    used.add(no);
    flights.push({ no, dest: pick(dests), dep: Math.round(t / MIN) * MIN, dlvGate, boardingGate });
  }
  return flights;
}

/** 지연 비율과 지연 폭(분) — 시뮬레이터 가정. 비율 기본값은 shared DEFAULT_SIM_CONFIG.flightDelayRate (0.1) */
const DELAY_RATE = DEFAULT_SIM_CONFIG.flightDelayRate;
const DELAY_MIN: [number, number] = [15, 60];

/**
 * 내부 편 목록 → 운항 정보 행. 지연은 빌 생성과 섞이지 않게 별도 RNG(시드에서 파생)로 정한다.
 * 상태는 조회 시각과 무관한 계획 기준(SCH/DLY)이며, 출발 여부는 flightsAsOf가 계산한다.
 */
function toFlightRows(flights: Flight[], seed: number, delayRate: number = DELAY_RATE): FlightRow[] {
  const rnd = mulberry32((seed ^ 0x5f17a3c1) >>> 0);
  return flights.map((f) => {
    // 편마다 난수 2개를 항상 소비 (지연 여부, 지연 폭) → 앞 편의 지연 여부가 뒤 편에 영향을 주지 않는다.
    // 지연 비율을 바꿔도 소비 개수는 같으므로 편 목록 · 빌 생성은 달라지지 않는다
    const delayed = rnd() < delayRate;
    const lateMin = DELAY_MIN[0] + Math.floor(rnd() * (DELAY_MIN[1] - DELAY_MIN[0] + 1));
    return {
      FLGT_NO: f.no,
      DPTR_DT: formatDbTime(f.dep, 8),
      SCHD_DPTR_DTTM: formatDbTime(f.dep, 12),
      ESTM_DPTR_DTTM: delayed ? formatDbTime(f.dep + lateMin * MIN, 12) : null,
      TMNL_CD: f.dlvGate === 'T2' ? 'T2' : f.dlvGate === 'CON' ? 'CON' : 'T1',
      BRDG_GATE_NO: f.boardingGate,
      FLGT_STAT_CD: delayed ? 'DLY' : 'SCH',
      DEST_NM: f.dest,
    };
  });
}

/**
 * 날짜별 운항 스케줄. 시드를 생략하면 날짜 시드(simulateDay 기본값과 같음)를 쓰므로,
 * 같은 날짜 · 같은 시드 · 같은 지연 비율의 simulateDay(...).flights와 같은 결과를 준다. 다음 날 예측용.
 * opts.flightDelayRate를 주지 않으면 기본 지연 비율(0.1).
 */
export function scheduleFor(dayMs: number, seed?: number, opts: { flightDelayRate?: number } = {}): FlightRow[] {
  const day0 = kstDayStart(dayMs);
  const s = seed ?? dateSeed(day0);
  return toFlightRows(genFlights(day0, mulberry32(s)), s, opts.flightDelayRate ?? DELAY_RATE);
}

/**
 * 조회 시각(now, epoch ms) 기준 운항 상태를 채운 사본을 돌려준다.
 * 출발시각(변경이 있으면 변경 시각)이 지났으면 DEP, 아니면 지연 여부에 따라 DLY/SCH. 결항(CNL)은 그대로.
 * noDelay: 변경 출발시각을 지운 스케줄 (시뮬레이터 평시 프로필).
 */
export function flightsAsOf(rows: FlightRow[], now: number, opts: { noDelay?: boolean } = {}): FlightRow[] {
  return rows.map((f) => {
    const estm = opts.noDelay ? null : f.ESTM_DPTR_DTTM;
    if (f.FLGT_STAT_CD === 'CNL') return { ...f, ESTM_DPTR_DTTM: estm };
    const dep = parseDbTime(estm ?? f.SCHD_DPTR_DTTM);
    return { ...f, ESTM_DPTR_DTTM: estm, FLGT_STAT_CD: now >= dep ? 'DEP' : estm ? 'DLY' : 'SCH' };
  });
}

/* ───────── 고객 수령 행동 (시뮬레이터 가정) ───────── */
/**
 * 선행시간(출국 몇 분 전에 인도장에 오는가, 분). 균등 난수 u(0~1) 하나를 삼각분포(40 · 100 · 165분)로 바꾼다.
 * 중앙값 약 101분, 약 92%가 60~150분.
 */
function leadMinOf(u: number): number {
  const a = 40, c = 100, b = 165;
  return u < (c - a) / (b - a) ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
}
/** 판매 직후에는 인도장에 올 수 없다: 고객이 오는 시각의 하한 (판매 후 분) */
const MIN_AFTER_SALE_MIN = 15;
/** 출발 이 시간 전까지 물건이 오지 않으면 고객은 포기하고 탑승한다 (분) */
const GIVE_UP_BEFORE_DEP_MIN = 25;

export interface SimulateDayOptions {
  /** 정체 시나리오 (주지 않으면 DEFAULT_SCENARIOS, enabled가 false인 것은 무시) */
  scenarios?: Scenario[];
  /** 난수 시드 (주지 않으면 날짜 시드 YYYYMMDD) */
  seed?: number;
  /** 판매량 배율 (기본 1) */
  scale?: number;
  gateOps?: Partial<Record<GateCode, GateOps>>;
  /** 분할 확률 (주지 않은 항목은 DEFAULT_SPLIT_PROB). 모두 0이면 같은 고객의 빌은 항상 같은 분에 접수된다 */
  split?: Partial<SplitProb>;
  /** false면 빌 1건 = 고객 1명 (고객 묶음을 넣기 전과 같은 이력이 나오는지 확인하는 용도). 기본 true */
  bundle?: boolean;
  /** 운항 지연 비율 (기본 0.1). 지연 전용 난수를 쓰므로 편 목록 · 빌 생성의 난수 순서는 바뀌지 않는다 */
  flightDelayRate?: number;
  /** 고객 1명의 빌 수 분포(%) (기본 45 · 35 · 17 · 3). 묶음 전용 난수의 소비 개수는 같다 */
  bundleSize?: BundleSizePct;
}

/** 평시 기준선(4주 평시를 대신하는 하루)의 고정 시드 */
export const NORMAL_PROFILE_SEED = 7_777_777;

/**
 * 시뮬레이터 설정 → simulateDay 옵션.
 * - live(실황): 설정 전부. 시드가 null이면 넣지 않는다(= 날짜 시드).
 * - normal(평시 기준선): 시나리오만 끄고 시드는 NORMAL_PROFILE_SEED로 고정. 판매량 · 운항 지연 · 창구 · 분할 · 묶음은 실황과 같다.
 * - seedFor(dayMs): 그 날 실황에 쓰는 시드 (설정 시드 또는 날짜 시드).
 * date · start · speed는 하루를 만드는 데 쓰지 않는다 (Mock Gateway의 날짜 · 시계).
 */
export function simOptionsOf(config: SimConfig): { live: SimulateDayOptions; normal: SimulateDayOptions; seedFor: (dayMs: number) => number } {
  const common: SimulateDayOptions = {
    scale: config.salesScale,
    flightDelayRate: config.flightDelayRate,
    gateOps: Object.fromEntries(Object.entries(config.gateOps).map(([g, o]) => [g, { ...o }])) as Record<GateCode, GateOps>,
    split: { ...config.split },
    bundleSize: { ...config.bundleSize },
  };
  const live: SimulateDayOptions = { ...common, scenarios: config.scenarios.map((s) => ({ ...s })) };
  if (config.seed !== null) live.seed = config.seed;
  return {
    live,
    normal: { ...common, scenarios: [], seed: NORMAL_PROFILE_SEED },
    seedFor: (dayMs) => config.seed ?? dateSeed(kstDayStart(dayMs)),
  };
}

/**
 * 여러 날 시뮬레이션에서 날 i(시작일부터 0, 1, …)의 simulateDay 옵션 (순수 함수).
 * - dayMs: 시작일 0시(KST) + i일. day0은 시작일의 아무 시각이어도 된다
 * - 판매량 배율: salesScale × weekdayScale[그날 요일] (simDaySalesScale). 실황 · 평시 모두
 * - 시드(seed): 설정 시드가 있으면 seed + i, 없으면 그날 날짜 시드(YYYYMMDD). live.seed는 설정 시드가 있을 때만 넣는다
 * - 평시는 시드 NORMAL_PROFILE_SEED 고정 (날마다 bill 번호 · 날짜만 다르다)
 * 시나리오(HH:MM)는 simulateDay가 그날 0시 기준으로 적용하므로 매일 같은 시간에 들어간다.
 * 기본 설정의 날 0은 simOptionsOf(config)와 같다.
 */
export function simDayOptionsOf(config: SimConfig, day0: number, i: number): { dayMs: number; seed: number; live: SimulateDayOptions; normal: SimulateDayOptions } {
  const dayMs = kstDayStart(day0) + i * DAY_MS;
  const o = simOptionsOf(config);
  const scale = simDaySalesScale(config, dayMs);
  const live: SimulateDayOptions = { ...o.live, scale };
  if (config.seed !== null) live.seed = config.seed + i;
  return { dayMs, seed: config.seed !== null ? config.seed + i : dateSeed(dayMs), live, normal: { ...o.normal, scale } };
}

export function simulateDay(dayMs: number, opts: SimulateDayOptions = {}): SimResult {
  const day0 = kstDayStart(dayMs);
  const seed = opts.seed ?? dateSeed(day0);
  const rnd = mulberry32(seed);
  const scale = opts.scale ?? 1;
  const scen = new Map((opts.scenarios ?? DEFAULT_SCENARIOS).filter((s) => s.enabled).map((s) => [s.id, s]));
  const at = (hm: string) => day0 + (+hm.slice(0, 2) * 60 + +hm.slice(3, 5)) * MIN;
  const active = (id: string, t: number) => {
    const s = scen.get(id);
    return !!s && t >= at(s.from) && t < at(s.to);
  };

  const uni = (a: number, b: number) => a + (b - a) * rnd();
  /** 평균 m(분)의 감마형(형상 3) 소요시간 — 꼬리가 있는 현실적인 분포 */
  const gam = () => {
    const k = 3;
    let s = 0;
    for (let i = 0; i < k; i++) s += -Math.log(1 - rnd());
    return s / k;
  };
  /** 미리 뽑아 둔 감마 난수 g(평균 1)를 평균 m(분)의 소요시간으로 */
  const durOf = (g: number, m: number) => Math.max(0.5, g * m) * MIN;
  const dur = (m: number) => durOf(gam(), m);
  const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)];
  const nextSlot = (t: number, everyMin: number, offsetMin = 0) => {
    const base = day0 + offsetMin * MIN;
    const k = Math.ceil((t - base) / (everyMin * MIN) + 1e-9);
    return base + k * everyMin * MIN;
  };

  /* ── 출국편 ── (이 함수의 첫 난수 소비. scheduleFor가 같은 시드로 같은 스케줄을 재현한다) */
  const flights = genFlights(day0, rnd);
  // 운항 정보(지연 포함)는 별도 RNG로 만들므로 여기서 먼저 만들어도 빌 생성 난수에 영향이 없다
  const flightRows = toFlightRows(flights, seed, opts.flightDelayRate ?? DELAY_RATE);
  /** 편명 → 실제 출발시각 (지연 반영) */
  const actualDepOf = new Map(flightRows.map((f) => [f.FLGT_NO, parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM)]));

  /* ── 판매 도착률 (시간당) ── */
  const rate = (h: number) => (h < 7 ? 50 : h < 9 ? 130 : h < 12 ? 220 : h < 14 ? 190 : h < 17 ? 230 : h < 20 ? 190 : h < 22 ? 110 : 0) * scale;

  const bills: SimBill[] = [];
  const events: SimResult['events'] = [];
  const headers = new Map<string, SaleBillHeader>();
  let seq = 0;
  const workers = Array.from({ length: 40 }, (_, i) => `E${String(10231 + i * 7)}`);
  /** 인도장에 물건이 도착한 빌. 인도 · 미인도는 모든 빌이 모인 뒤 창구 대기열로 정한다 */
  const atGate: { b: SimBill; arrived: number }[] = [];
  /**
   * 예전에는 인도 · 미인도 시각을 접수 때 주 난수로 뽑았다. 그 뒤에 만들어지는 빌 · 보세운송 도착이
   * 달라지지 않도록 같은 개수의 난수를 소비만 한다 (값은 쓰지 않는다).
   */
  const burnOldDraws = (b: SimBill, arrived: number, noShow: boolean) => {
    const oldPickupAt = b.flight.dep - (45 + 50 * b.leadU) * MIN;
    const oldDraws = noShow ? 5 : arrived <= oldPickupAt ? 2 : arrived <= b.flight.dep - 25 * MIN ? 3 : 6;
    for (let k = 0; k < oldDraws; k++) rnd();
  };
  /** 인도장 접수 기록. 고객 단위 값(마지막 접수 시각, 미방문)도 함께 모은다 */
  const noteArrival = (b: SimBill, arrived: number, noShow: boolean) => {
    atGate.push({ b, arrived });
    const c = b.cust!;
    c.lastArrived = Math.max(c.lastArrived, arrived);
    if (c.noShowBill === null || b.billNo < c.noShowBill) { c.noShowBill = b.billNo; c.noShow = noShow; }
  };

  for (let t = at('06:00'); t < at('22:00'); ) {
    const h = Math.floor((t - day0) / 3_600_000);
    const lam = rate(h) / 60; // per minute
    if (lam <= 0) break;
    t += (-Math.log(1 - rnd()) / lam) * MIN;
    const saleAt = Math.round(t / 1000) * 1000;

    const r = rnd();
    const saleType: SaleType = r < 0.4 ? '대면' : r < 0.65 ? '전시점' : '전시통물';
    const route: Route = saleType === '전시통물' ? 'viaCenter' : rnd() < 0.3 ? 'viaCenter' : 'direct';
    // 통물 경유는 출국 3시간 10분 전까지, 점 직행은 1시간 50분 전까지 판매 (운영 정책 가정). 직행은 T1·탑승동 인도장만
    const minLead = route === 'viaCenter' ? 190 : 110;
    const candidates = flights.filter((f) => f.dep >= saleAt + minLead * MIN && f.dep <= saleAt + (minLead + 140) * MIN && (route === 'viaCenter' || f.dlvGate !== 'T2'));
    if (!candidates.length) continue;
    const flight = candidates[Math.floor(Math.pow(rnd(), 1.3) * candidates.length)];
    const path = STANDARD_PATHS[saleType][route]!;

    seq += 1;
    const billNo = `B${formatDbTime(day0, 8).slice(2)}${String(seq).padStart(6, '0')}`;
    const leadU = rnd();
    const actualDep = actualDepOf.get(flight.no) ?? flight.dep;
    const customerAt = Math.max(actualDep - leadMinOf(leadU) * MIN, saleAt + MIN_AFTER_SALE_MIN * MIN);
    headers.set(billNo, {
      COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo,
      SALE_TYPE_CD: saleType === '대면' ? '1' : saleType === '전시점' ? '2' : '3',
      SALE_DTTM: formatDbTime(saleAt, 14), DPTR_DTTM: formatDbTime(flight.dep, 12),
      FLGT_NO: flight.no, DEST_NM: flight.dest, DLV_GATE_CD: flight.dlvGate, BRDG_GATE_NO: flight.boardingGate,
      DLV_CUST_NO: null, // 빌 생성이 끝난 뒤 고객 묶음에서 채운다
    });

    const emit: Emit = (time, stateId, bill, loc, r = rnd) => {
      const prev = b.segments[b.segments.length - 1];
      if (prev) prev.end = time;
      b.segments.push({ start: time, end: Infinity, stateId, bill, loc, cluster: clusterOf(stateId, saleType, loc, flight.dlvGate) });
      events.push({
        t: time,
        row: {
          COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, CHG_HIST_TM: formatDbTime(time),
          REG_PGM_ID: PGM[stateId] ?? null, FINA_REGR_ID: workers[Math.floor(r() * workers.length)], DATA_CHG_CLS_CD: b.segments.length === 1 ? 'I' : 'U',
          BILL_BRCD: `${billNo}01`, BILL_PROC_CLS_CD: bill, GOOS_LOC_CLS_CD: loc,
          BOND_RCEP_DT: stateId === 'P04' || stateId === 'P03' ? formatDbTime(time, 8) : null,
        },
      });
    };

    /** 처리상태별 체류시간 = 원인 모델 */
    const stay = (stateId: string, loc: string, now: number): number => {
      switch (stateId) {
        case 'P01': return dur(saleType === '전시점' ? 3 : 4);
        case 'P02': return dur(9);
        case 'P03': return dur(7);
        case 'P04': return dur(5);
        case 'P05': return nextSlot(now, 15) - now + uni(0, 3) * MIN; // 면장 신고 배치 15분
        case 'P06':
        case 'P11': {
          let m = stateId === 'P06' ? 10 : 12;
          if (active('customsSlow', now)) m *= 1.5;
          return dur(m);
        }
        case 'P07':
          if (loc === '22') return nextSlot(now, 30, 5) - now + dur(14); // 점→통물 셔틀 30분 간격
          return nextSlot(now, 15) - now + (8 + uni(0, 3)) * MIN + (flight.dlvGate === 'CON' && active('shuttleCon', now) ? 6 * MIN : 0);
        case 'P08': return dur(8);
        case 'P09': return dur(11);
        case 'P10': return dur(active('onePackBatch', now) ? 16 * 2.4 : 16);
        default: return dur(5);
      }
    };

    const b: SimBill = {
      billNo, saleType, route, flight, saleAt, customerAt, leadU, cust: null, cancelled: false, emit, center: null, direct: null,
      queuedAt: null, segments: [], deliveredAt: null, vocCount: 0, lastVocAt: 0,
    };
    bills.push(b);

    /*
     * 여기서는 빌이 혼자 움직이는 구간까지만 만든다: 통물 경유는 원패킹(P10)까지, 점 직행은 인도장 도착 직전까지.
     * 그 뒤(P11 · P12 · 접수)는 고객 묶음이 정해져야 시각이 나오므로 아래에서 만든다.
     * CRITICAL: 주 난수(rnd)는 고객 묶음을 넣기 전과 같은 순서 · 같은 개수로 소비한다. 뒤 단계에 쓸 값은 여기서 미리 뽑아 둔다.
     */
    let now = saleAt;
    for (let i = 0; i < path.length; i++) {
      const [stateId, combo] = path[i];
      const [bc, lc] = combo.split('/');
      if (stateId === 'P13') break;
      emit(now, stateId, bc, lc);
      if (i <= 2 && rnd() < 0.001) { b.cancelled = true; break; }
      const enteredAt = now;
      now += stay(stateId, lc, now);
      if (stateId === 'P10') {
        // 예전 순서: P11 작업자 → P11 소요시간(난수 3개) → P12 작업자
        const w11 = rnd(), g11 = gam(), w12 = rnd();
        b.center = { p10At: enteredAt, p10End: now, w11, g11, w12, combo11: path[i + 1][1], combo12: path[i + 2][1] };
        break;
      }
    }
    if (b.cancelled) {
      const last = b.segments[b.segments.length - 1];
      const cxlAt = now + dur(6);
      emit(cxlAt, 'CXL', '08', last.loc);
      b.segments[b.segments.length - 1].end = cxlAt + 1;
      continue;
    }
    if (!b.center) {
      // 점 직행. 예전 순서: 접수(P13) 작업자 → 미방문 여부 → 예전 인도 · 미인도 난수
      const w13 = rnd();
      const noShow = rnd() < 0.012; // 탑승구 변경·미방문 등
      burnOldDraws(b, now, noShow);
      b.direct = { rawArrive: now, w13, noShow };
    }
  }

  /* ── 고객 묶음 ── (전용 RNG. 주 난수의 호출 순서를 바꾸지 않는다) */
  const custRnd = mulberry32((seed ^ 0x3b1e6d95) >>> 0);
  const bundle = opts.bundle ?? true;
  const splitProb: SplitProb = { ...DEFAULT_SPLIT_PROB, ...opts.split };
  const sizeDist = opts.bundleSize ? bundleSizeDist(opts.bundleSize) : BUNDLE_SIZE_DIST;
  const custs: Cust[] = [];
  {
    // 같은 편 · 같은 경로 · 같은 판매형태의 빌을 판매 순서대로 이어서 묶는다. 경로를 나누는 이유: 원패킹(P10)은 통물 경유에만 있다
    const byFlight = new Map<string, SimBill[]>();
    for (const b of bills) {
      const key = `${b.flight.no}|${b.route}|${b.saleType}`;
      const list = byFlight.get(key);
      if (list) list.push(b);
      else byFlight.set(key, [b]);
    }
    for (const list of byFlight.values()) {
      for (let i = 0; i < list.length; ) {
        const first = list[i];
        let want = 1;
        if (bundle) {
          // 고객마다 난수 2개를 항상 소비 (크기 구간, 구간 안의 건수)
          const u = custRnd(), v = custRnd();
          const [, lo, hi] = sizeDist.find(([p]) => u < p) ?? sizeDist[sizeDist.length - 1];
          want = lo + Math.floor(v * (hi - lo + 1));
        }
        // 판매 시각순 이웃 중 첫 빌 판매부터 정해진 폭 안에 팔린 빌만 묶는다.
        // 고객이 인도장에 온 뒤(정확히는 오기 15분 전 이후)에 판매된 빌도 같은 고객일 수 없다
        let n = 1;
        while (
          n < want && i + n < list.length
          && list[i + n].saleAt - first.saleAt <= BUNDLE_SALE_SPAN_MIN * MIN
          && list[i + n].saleAt + MIN_AFTER_SALE_MIN * MIN <= first.customerAt
        ) n += 1;
        custs.push({ no: '', bills: list.slice(i, i + n), customerAt: first.customerAt, lastArrived: -Infinity, noShow: false, noShowBill: null });
        i += n;
      }
    }
    // 고객번호: 인도장 · 출국일별로 첫 빌 판매 순서대로 'A' + 4자리 순번 (9999를 넘으면 다음 글자). ⚠ 실제 채번 규칙은 미확인
    custs.sort((a, b) => (a.bills[0].billNo < b.bills[0].billNo ? -1 : 1));
    const seqOf = new Map<string, number>();
    for (const c of custs) {
      const f = c.bills[0].flight;
      const key = `${f.dlvGate}|${formatDbTime(f.dep, 8)}`;
      const k = seqOf.get(key) ?? 0;
      seqOf.set(key, k + 1);
      c.no = `${String.fromCharCode(65 + (Math.floor(k / 9999) % 26))}${String((k % 9999) + 1).padStart(4, '0')}`;
      for (const b of c.bills) {
        b.cust = c;
        b.customerAt = c.customerAt;
        headers.get(b.billNo)!.DLV_CUST_NO = c.no;
      }
    }
  }

  /* ── 함께 움직이는 단위(lot)로 나누기 = 분할 도착 ── */
  const pendingP12: Lot[] = [];
  for (const c of custs) {
    const act = c.bills.filter((b) => !b.cancelled); // 판매취소 빌은 인도장에 오지 않는다
    if (!act.length) continue;
    /** [함께 가는 빌, 놓치는 차량 수, 이 빌들이 기다려 주는 빌] */
    let parts: [SimBill[], number, SimBill[]][] = [[act, 0, act]];
    if (act.length >= 2) {
      // 묶음마다 난수 2개를 항상 소비 → 분할 확률을 바꿔도 다른 묶음의 결과가 달라지지 않는다
      const uCause = custRnd(), uCount = custRnd();
      const batch = act.some((b) => b.center && active('onePackBatch', b.center.p10At));
      if (uCause < (batch ? splitProb.onePackBatch : splitProb.other)) {
        // 함께 준비됐지만 뒤쪽 1 ~ (n−1)건이 다음 배차로 밀린다
        const k = 1 + Math.floor(uCount * (act.length - 1));
        parts = [[act.slice(0, act.length - k), 0, act], [act.slice(act.length - k), 1, act]];
      }
    }
    for (const [lot, bump, waitFor] of parts) {
      if (lot[0].center) {
        // 원패킹(P10)이 끝나는 시각 중 가장 늦은 시각에 함께 면장 신고(P11) → 보세운송 대기(P12)로 넘어간다
        const release = Math.max(...waitFor.map((b) => b.center!.p10End));
        const m = 12 * (active('customsSlow', release) ? 1.5 : 1);
        const entry = release + Math.max(...lot.map((b) => durOf(b.center!.g11, m)));
        for (const b of lot) {
          const { w11, w12, combo11, combo12 } = b.center!;
          const [b11, l11] = combo11.split('/');
          const [b12, l12] = combo12.split('/');
          b.emit(release, 'P11', b11, l11, () => w11);
          b.emit(entry, 'P12', b12, l12, () => w12);
        }
        // 보세운송 차량 배차 대기열로 (용량 제한) — 아래 dispatch()에서 도착 시각 결정
        pendingP12.push({ entry, gate: lot[0].flight.dlvGate, bills: lot, bump });
      } else {
        // 점 직행: 가장 늦게 도착하는 빌에 맞춰 함께 접수된다. 밀린 빌은 다음 운송 배치로
        const arrived = Math.max(...waitFor.map((b) => b.direct!.rawArrive)) + bump * DIRECT_NEXT_SLOT_MIN * MIN;
        for (const b of lot) {
          const { w13, noShow } = b.direct!;
          b.emit(arrived, 'P13', '02', '31', () => w13);
          noteArrival(b, arrived, noShow);
        }
      }
    }
  }

  /**
   * 통물→인도장 보세운송: 정해진 간격으로 출발, 1회 적재 용량 초과분은 다음 차량으로 이월.
   * 함께 움직이는 빌(lot)은 한 차량에 같이 실려 같은 시각에 접수된다. bump가 남은 lot은 탈 수 있던 차량을 한 번 놓친다.
   */
  const dispatch = (list: Lot[], every: (t: number) => number, offsetMin: number, cap: (t: number) => number, travelMin: number) => {
    list.sort((a, b) => a.entry - b.entry);
    let t = day0 + offsetMin * MIN;
    while (list.length) {
      let loaded = 0;
      const arrive = t + travelMin * MIN * uni(0.85, 1.25); // 같은 차량 = 같은 도착 시각 (하차·스캔 편차만)
      for (let i = 0; i < list.length && list[i].entry <= t - 2 * MIN; ) {
        const lot = list[i];
        if (lot.bump > 0) { lot.bump -= 1; i += 1; continue; }
        // 온 순서대로 싣는다. 다 실리지 않으면 그 뒤는 다음 차량 (빈 차량에는 크기와 관계없이 싣는다)
        if (loaded > 0 && loaded + lot.bills.length > cap(t)) break;
        if (loaded === 0 && cap(t) <= 0) break;
        const arrived = arrive + uni(0, 3) * MIN;
        for (const b of lot.bills) {
          // 예전 순서: 접수(P13) 작업자 → 미방문 여부 → 예전 인도 · 미인도 난수
          b.emit(arrived, 'P13', '02', '31');
          const noShow = rnd() < 0.012; // 탑승구 변경·미방문 등
          burnOldDraws(b, arrived, noShow);
          noteArrival(b, arrived, noShow);
        }
        loaded += lot.bills.length;
        list.splice(i, 1);
      }
      t += every(t) * MIN;
    }
  };
  // 시나리오: 차량 1대 정비 → 배차 간격 45분 + 소형 차량(적재 16건)으로 대체
  dispatch(pendingP12.filter((p) => p.gate !== 'T2'), (t) => (active('dispatchT1', t) ? 45 : 20), 3, (t) => (active('dispatchT1', t) ? 16 : 34), 13);
  dispatch(pendingP12.filter((p) => p.gate === 'T2'), () => 25, 10, () => 45, 18);

  /* ── 인도장: 창구 대기열 ── (인도장 단계 전용 RNG. 창구 설정을 바꿔도 그 앞 단계는 달라지지 않는다) */
  const gateRnd = mulberry32((seed ^ 0x2c9d41b7) >>> 0);
  const gateUni = (a: number, b: number) => a + (b - a) * gateRnd();
  const gateOps = {} as Record<GateCode, GateOps>;
  for (const g of GATES) {
    const o = opts.gateOps?.[g] ?? DEFAULT_GATE_OPS[g];
    gateOps[g] = { counters: Math.max(1, Math.floor(o.counters)), perCounterPerHour: o.perCounterPerHour };
  }
  const truth: SimResult['truth'] = { customerArrivals: [], goodsArrivals: [], gateOps };
  const staff = scen.get('gateT1EStaff');

  for (const gate of GATES) {
    const { counters, perCounterPerHour } = gateOps[gate];
    const serviceMs = (60 / perCounterPerHour) * MIN;
    // 시나리오: 그 시간대에 T1E 창구 절반(올림)만 연다. 닫힌 창구는 시간대가 끝나야 다음 고객을 받는다
    const closing = gate === 'T1E' && staff ? { open: Math.ceil(counters / 2), from: at(staff.from), to: at(staff.to) } : null;
    const freeAt = new Array<number>(counters).fill(-Infinity);
    const startOn = (i: number, t: number) => {
      const s = Math.max(freeAt[i], t);
      return closing && i >= closing.open && s >= closing.from && s < closing.to ? closing.to : s;
    };

    // 고객은 자기 빌이 모두 접수되어야 줄에 설 수 있다: 줄 서는 시각 = max(고객이 온 시각, 마지막 빌 접수 시각)
    const list = atGate
      .filter((x) => x.b.flight.dlvGate === gate)
      .map((x) => ({ ...x, joinAt: Math.max(x.b.customerAt, x.b.cust!.lastArrived) }))
      .sort((x, y) => x.joinAt - y.joinAt || (x.b.billNo < y.b.billNo ? -1 : 1));

    for (const { b, arrived, joinAt } of list) {
      const { emit } = b;
      const { noShow, lastArrived } = b.cust!;
      const dep = actualDepOf.get(b.flight.no) ?? b.flight.dep;
      const undelivered = (t1: number) => {
        emit(t1, 'P15', '05', '31', gateRnd);
        const reg = t1 + gateUni(40, 110) * MIN;
        const cnf = reg + gateUni(20, 60) * MIN;
        const center = b.saleType === '전시통물';
        emit(reg, 'P16', '06', center ? '52' : '51', gateRnd);
        emit(cnf, 'P17', '07', center ? '62' : '61', gateRnd);
        b.segments[b.segments.length - 1].end = cnf + 1;
      };
      truth.goodsArrivals.push({ t: arrived, gate, billNo: b.billNo });
      if (noShow) {
        undelivered(Math.max(lastArrived + 2 * MIN, dep - 15 * MIN));
        continue;
      }
      truth.customerArrivals.push({ t: b.customerAt, gate, billNo: b.billNo, flightNo: b.flight.no });
      if (lastArrived > dep - GIVE_UP_BEFORE_DEP_MIN * MIN) {
        // 물건(이 고객의 마지막 빌)이 너무 늦게 도착 → 고객은 이미 탑승하러 떠남. 먼저 와 있던 빌도 함께 미인도
        undelivered(lastArrived + gateUni(3, 8) * MIN);
        continue;
      }
      // 가장 먼저 받을 수 있는 창구로 (온 순서대로)
      let best = 0;
      for (let i = 1; i < counters; i++) if (startOn(i, joinAt) < startOn(best, joinAt)) best = i;
      const done = startOn(best, joinAt) + serviceMs;
      freeAt[best] = done;
      b.queuedAt = joinAt;
      b.deliveredAt = done;
      emit(done, 'P14', '04', '41', gateRnd);
      b.segments[b.segments.length - 1].end = done + 1;
    }
  }
  truth.customerArrivals.sort((a, b) => a.t - b.t || (a.billNo < b.billNo ? -1 : 1));
  truth.goodsArrivals.sort((a, b) => a.t - b.t || (a.billNo < b.billNo ? -1 : 1));

  events.sort((a, b) => a.t - b.t || (a.row.BILL_NO < b.row.BILL_NO ? -1 : 1));
  const vocs = simulateVoc(bills, day0, at, rnd, active);
  return { events, headers, vocs, bills: bills.length, flights: flightRows, truth };
}

/* ───────── VOC 생성: 빌의 실제 상태 → 확률 ───────── */
const GATE_HINT: Record<GateCode, string[]> = {
  T1E: ['T1 동편 인도장', '1터미널 동쪽 인도장', '인도장 동편'],
  T1W: ['T1 서편 인도장', '1터미널 서쪽 인도장'],
  CON: ['탑승동 인도장', '탑승동'],
  T2: ['T2 인도장', '2터미널 인도장', '제2터미널'],
};

function simulateVoc(
  bills: SimBill[], day0: number, at: (hm: string) => number, rnd: () => number,
  active: (id: string, t: number) => boolean,
): SimResult['vocs'] {
  const out: SimResult['vocs'] = [];
  let seq = 0;
  const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)];
  const push = (t: number, b: SimBill | null, type: VocRow['VOC_TYPE_CD'], text: string, chOverride?: VocRow['CHNL_CD']) => {
    seq += 1;
    const ch: VocRow['CHNL_CD'] = chOverride ?? pick(['APP', 'CALL', 'BOT', 'GATE'] as const);
    // 빌번호는 로그인 채널(앱·챗봇)일수록 잘 붙음. 콜센터는 편명을 묻는 경우가 많음
    const withBill = b && rnd() < (ch === 'APP' ? 0.7 : ch === 'BOT' ? 0.55 : ch === 'GATE' ? 0.35 : 0.2);
    const withFlight = b && !withBill && rnd() < (ch === 'CALL' ? 0.6 : 0.25);
    out.push({
      t,
      row: {
        VOC_NO: `V${formatDbTime(day0, 8).slice(2)}${String(seq).padStart(5, '0')}`,
        RCPT_DTTM: formatDbTime(t, 14), CHNL_CD: ch, VOC_TYPE_CD: type, VOC_CONT: text,
        BILL_NO: withBill ? b!.billNo : null, FLGT_NO: withFlight ? b!.flight.no : null,
      },
    });
    if (b) { b.vocCount += 1; b.lastVocAt = t; }
  };

  const start = at('06:00'), end = at('23:59');
  const sorted = [...bills].sort((a, b) => a.saleAt - b.saleAt);
  let lo = 0;
  const live: SimBill[] = [];
  for (let m = start; m < end; m += MIN) {
    while (lo < sorted.length && sorted[lo].saleAt <= m) live.push(sorted[lo++]);
    for (let i = live.length - 1; i >= 0; i--) {
      const b = live[i];
      const lastSeg = b.segments[b.segments.length - 1];
      if (lastSeg.end <= m && (b.deliveredAt ?? Infinity) <= m) { live.splice(i, 1); continue; }
      if (b.vocCount >= 2 || m - b.lastVocAt < 30 * MIN) continue;
      const seg = b.segments.find((s) => s.start <= m && m < s.end);
      if (!seg) continue;
      const atGate = seg.stateId === 'P13';
      const remain = (b.flight.dep - m) / MIN;
      const hint = pick(GATE_HINT[b.flight.dlvGate]);

      // ① 고객은 인도장에 왔는데 상품 미도착 (가장 강한 신호)
      if (!atGate && m > b.customerAt && ['P07', 'P08', 'P09', 'P10', 'P11', 'P12'].includes(seg.stateId)) {
        if (rnd() < 0.03) {
          push(m, b, 'C', pick([
            `${hint} 왔는데 상품이 아직 안 왔다고 기다리래요`,
            `탑승 시간이 다가오는데 상품 언제 도착하나요? (${b.flight.no})`,
            `출발 ${Math.max(20, Math.round(remain / 10) * 10)}분 남았는데 앱에 아직 "운송 중"으로 나와요`,
            `인도장에서 상품 준비 중이라고만 해요. 비행기 놓칠까 걱정됩니다`,
          ]), rnd() < 0.5 ? 'GATE' : undefined);
        }
        continue;
      }
      // ② 출국 임박인데 창고 단계에서 오래 머무름
      if (!atGate && remain < 140 && m - seg.start > 25 * MIN && ['P02', 'P05', 'P06', 'P09', 'P10', 'P11'].includes(seg.stateId)) {
        if (rnd() < 0.006) {
          push(m, b, 'C', pick([
            `주문 상태가 1시간째 "출고 준비"에서 안 바뀌어요`,
            `면세품 배송 상태 조회가 안 바뀌네요, 출국 ${Math.round(remain / 60)}시간 전입니다`,
            `물류센터에서 출고 지연된다는데 시간 안에 받을 수 있나요?`,
          ]), pick(['APP', 'BOT', 'CALL'] as const));
        }
        continue;
      }
      // ③ 인도장 줄 (창구 대기)
      if (atGate && b.queuedAt !== null && b.deliveredAt && m >= b.queuedAt && b.deliveredAt - b.queuedAt > 7 * MIN && m < b.deliveredAt) {
        if (rnd() < 0.02) {
          push(m, b, 'C', pick([
            `${hint} 줄이 너무 길어요, ${Math.round((m - b.queuedAt) / MIN) + 10}분째 대기 중`,
            `번호표 순서가 안 맞는 것 같아요 (${hint})`,
            `탑승 마감 임박인데 먼저 받을 수 없나요? ${hint}`,
          ]), 'GATE');
        }
        continue;
      }
      // ④ 일반 문의 (정체와 무관한 배경 VOC)
      if (rnd() < 0.000025) {
        const q = atGate
          ? [`${hint} 위치를 못 찾겠어요`, `${hint} 운영 시간이 어떻게 되나요?`]
          : seg.cluster === 'shop'
            ? ['계산 대기 줄이 좀 있었어요', '결제 후 교환 가능한가요?']
            : ['인도장 위치가 어디인가요?', '여권 정보 변경 가능한가요?'];
        push(m, b, 'Q', pick(q), pick(['BOT', 'CALL', 'APP'] as const));
      }
    }
    // ⑤ 반입 재수령 문의 (미인도 후속)
    if (rnd() < 0.006) push(m, null, 'Q', pick(['반입된 상품 재수령 가능한가요?', '미인도 상품 다음 출국 때 받을 수 있나요?']), 'CALL');
  }
  void active;
  return out.sort((a, b) => a.t - b.t);
}
