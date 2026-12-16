/**
 * 시뮬레이터(Mock Gateway) 설정: 타입 · 기본값 · 범위 검사.
 * 웹(더미 데이터 화면) · 서버(설정 전달) · Mock Gateway(하루 만들기)가 함께 쓴다.
 *
 * 이 값들은 더미 데이터를 만드는 시뮬레이터 전용 가정값이다. 운영 기준값(Settings)이 아니며,
 * 특히 gateOps(시뮬레이터가 흉내 내는 현장 창구 운영)는 예측이 가정하는 창구 수(Settings.gates)와 별개다.
 * CRITICAL: DEFAULT_SIM_CONFIG는 시뮬레이터 코드의 기존 상수와 같아야 한다. 바꾸면 예측 검증(backtest)과 테스트 고정값이 달라진다.
 */
import { GATES, type GateCode } from './clusters.js';
import { formatDbTime, kstDayStart, kstWeekday, parseDbTime } from './time.js';

export type ScenarioId = 'dispatchT1' | 'onePackBatch' | 'customsSlow' | 'gateT1EStaff' | 'shuttleCon';

export interface SimScenario {
  id: ScenarioId;
  label: string;
  /** 시작 · 종료 (당일 HH:MM, from < to) */
  from: string;
  to: string;
  enabled: boolean;
}

export interface SimGateOps { counters: number; perCounterPerHour: number }

/** KST 요일 */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
/** 요일 순서 (월~일) — 화면 · 변경 문장 순서 */
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKDAY_LABEL: Record<Weekday, string> = { mon: '월', tue: '화', wed: '수', thu: '목', fri: '금', sat: '토', sun: '일' };

export interface SimConfig {
  /** YYYYMMDD. null이면 Mock Gateway를 띄운 날(KST 오늘) */
  date: string | null;
  /** 적용(또는 기동) 순간의 시뮬레이터 시각 HH:MM */
  start: string;
  /** 배속 (1 = 실시간, 1440 = 하루 1분) */
  speed: number;
  /** 이어서 진행할 날 수 (1 = 그날 하루만). 시작일(date)부터 자정마다 다음 날로 넘어간다 */
  days: number;
  /** 실황 난수 시드. null이면 날짜 시드(YYYYMMDD 숫자) */
  seed: number | null;
  scenarios: SimScenario[];
  /** 판매량 배율 (1 = 지금) */
  salesScale: number;
  /** 요일별 판매량 배율 (KST 요일). 그날 실제 배율 = salesScale × weekdayScale[그날 요일] (simDaySalesScale) */
  weekdayScale: Record<Weekday, number>;
  /** 운항 지연 비율 (0.1 = 10%) */
  flightDelayRate: number;
  /** 시뮬레이터가 흉내 내는 인도장 실제 창구 운영 (예측 가정값 Settings.gates와 별개) */
  gateOps: Record<GateCode, SimGateOps>;
  /** 분할 도착 확률: 원패킹 일괄 처리 시간대 · 그 밖 */
  split: { onePackBatch: number; other: number };
  /** 고객 1명의 빌 수를 뽑는 분포(%): 1건 · 2~3건 · 4~8건 · 9~15건. 합 100 */
  bundleSize: { one: number; twoToThree: number; fourToEight: number; ninePlus: number };
}

export const SCENARIO_IDS: readonly ScenarioId[] = ['dispatchT1', 'onePackBatch', 'customsSlow', 'gateT1EStaff', 'shuttleCon'];

/** 시뮬레이터 기본 설정 — 기존 시뮬레이터 상수와 같은 값 (현장 확인 전 임시값) */
export const DEFAULT_SIM_CONFIG: SimConfig = {
  date: null,
  start: '15:20',
  speed: 1,
  days: 1,
  seed: null,
  scenarios: [
    { id: 'dispatchT1', label: '통물→T1 보세운송 배차 간격 20분 → 45분 (소형 차량 대체, 적재 34 → 16건)', from: '13:20', to: '15:40', enabled: true },
    { id: 'onePackBatch', label: '통합물류센터 원패킹 일괄 처리 (처리시간 2.4배)', from: '13:50', to: '15:10', enabled: true },
    { id: 'customsSlow', label: '세관 면장확정 처리 지연 (1.5배)', from: '13:00', to: '14:30', enabled: true },
    { id: 'gateT1EStaff', label: 'T1 인도장 동 접수·인도 인력 부족', from: '14:30', to: '16:00', enabled: true },
    { id: 'shuttleCon', label: '탑승동 셔틀트레인 연계 지연 (+6분)', from: '13:40', to: '15:20', enabled: true },
  ],
  salesScale: 1,
  weekdayScale: { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 },
  flightDelayRate: 0.1,
  gateOps: {
    T1E: { counters: 6, perCounterPerHour: 40 },
    T1W: { counters: 4, perCounterPerHour: 40 },
    CON: { counters: 3, perCounterPerHour: 40 },
    T2: { counters: 5, perCounterPerHour: 40 },
  },
  split: { onePackBatch: 0.3, other: 0.05 },
  bundleSize: { one: 45, twoToThree: 35, fourToEight: 17, ninePlus: 3 },
};

export interface SimRange { min: number; max: number; int: boolean }

/** 입력 허용 범위 — 시뮬레이터 전용 임시값 (운영 기준값이 아니다) */
export const SIM_CONFIG_RANGE = {
  speed: { min: 1, max: 1440, int: false },
  days: { min: 1, max: 14, int: true },
  weekdayScale: { min: 0.2, max: 3, int: false },
  salesScale: { min: 0.2, max: 3, int: false },
  flightDelayRate: { min: 0, max: 0.5, int: false },
  counters: { min: 1, max: 30, int: true },
  perCounterPerHour: { min: 5, max: 200, int: false },
  splitProb: { min: 0, max: 1, int: false },
  bundlePct: { min: 0, max: 100, int: false },
} as const satisfies Record<string, SimRange>;

/** 시드 범위: 1 ~ 2^31−1 정수 */
const SEED_MAX = 2 ** 31 - 1;
/** 묶음 비율 합 허용 오차 (%) */
const BUNDLE_SUM_TOLERANCE = 0.01;
const BUNDLE_KEYS = ['one', 'twoToThree', 'fourToEight', 'ninePlus'] as const;
const GATE_CODES = Object.keys(GATES) as GateCode[];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hmMin = (hm: string) => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);

/** 실제 있는 날짜의 YYYYMMDD인가 (KST 달력) */
function isRealDate(s: string): boolean {
  return /^\d{8}$/.test(s) && formatDbTime(parseDbTime(s), 8) === s;
}

/**
 * 원본 입력을 검사해 SimConfig로 돌려준다. 모든 필드가 있어야 하고, 모르는 필드는 버린다.
 * 옛 저장 파일 호환: days · weekdayScale이 아예 없으면(undefined) 기본값으로 채운다. 있으면 검사한다.
 * 오류는 "필드 경로: 이유" 한국어 문장 목록. 입력을 바꾸지 않는 순수 함수.
 */
export function validateSimConfig(raw: unknown): { ok: true; config: SimConfig } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ['설정: 객체여야 합니다'] };

  const num = (v: unknown, path: string, r: SimRange): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      errors.push(`${path}: 숫자여야 합니다`);
      return Number.NaN;
    }
    if (r.int && !Number.isInteger(v)) errors.push(`${path}: 정수여야 합니다 (받은 값 ${v})`);
    if (v < r.min || v > r.max) errors.push(`${path}: ${r.min}~${r.max} 사이여야 합니다 (받은 값 ${v})`);
    return v;
  };
  const hm = (v: unknown, path: string): string => {
    if (typeof v !== 'string' || !HM_RE.test(v)) {
      errors.push(`${path}: 00:00~23:59의 HH:MM 형식이어야 합니다`);
      return '';
    }
    return v;
  };
  const obj = (v: unknown, path: string): Record<string, unknown> | null => {
    if (!isObj(v)) errors.push(`${path}: 객체여야 합니다`);
    return isObj(v) ? v : null;
  };

  // 시간
  let date: string | null = null;
  if (raw.date === null) date = null;
  else if (typeof raw.date === 'string' && isRealDate(raw.date)) date = raw.date;
  else errors.push('date: 실제 있는 날짜의 YYYYMMDD이거나 null이어야 합니다');
  const start = hm(raw.start, 'start');
  const speed = num(raw.speed, 'speed', SIM_CONFIG_RANGE.speed);
  const days = raw.days === undefined ? DEFAULT_SIM_CONFIG.days : num(raw.days, 'days', SIM_CONFIG_RANGE.days);
  let seed: number | null = null;
  if (raw.seed === null) seed = null;
  else if (typeof raw.seed === 'number' && Number.isInteger(raw.seed) && raw.seed >= 1 && raw.seed <= SEED_MAX) seed = raw.seed;
  else errors.push(`seed: null이거나 1~${SEED_MAX} 사이의 정수여야 합니다`);

  // 정체 시나리오
  const scenarios: SimScenario[] = [];
  if (!Array.isArray(raw.scenarios)) errors.push('scenarios: 배열이어야 합니다');
  else {
    if (raw.scenarios.length !== SCENARIO_IDS.length) errors.push(`scenarios: ${SCENARIO_IDS.length}개여야 합니다 (받은 개수 ${raw.scenarios.length})`);
    raw.scenarios.forEach((s, i) => {
      const path = `scenarios[${i}]`;
      const o = obj(s, path);
      if (!o) return;
      const id = o.id;
      if (typeof id !== 'string' || !(SCENARIO_IDS as readonly string[]).includes(id)) errors.push(`${path}.id: ${SCENARIO_IDS.join(' · ')} 중 하나여야 합니다`);
      if (typeof o.label !== 'string') errors.push(`${path}.label: 문자열이어야 합니다`);
      const from = hm(o.from, `${path}.from`);
      const to = hm(o.to, `${path}.to`);
      if (from && to && hmMin(from) >= hmMin(to)) errors.push(`${path}: 시작 시각(${from})이 종료 시각(${to})보다 앞서야 합니다`);
      if (typeof o.enabled !== 'boolean') errors.push(`${path}.enabled: true 또는 false여야 합니다`);
      scenarios.push({ id: id as ScenarioId, label: o.label as string, from, to, enabled: o.enabled as boolean });
    });
    const ids = raw.scenarios.map((s) => (isObj(s) ? s.id : undefined));
    const dup = SCENARIO_IDS.filter((id) => ids.filter((x) => x === id).length > 1);
    const missing = SCENARIO_IDS.filter((id) => !ids.includes(id));
    if (dup.length) errors.push(`scenarios: 같은 시나리오가 두 번 이상 있습니다 (${dup.join(', ')})`);
    if (missing.length) errors.push(`scenarios: 빠진 시나리오가 있습니다 (${missing.join(', ')})`);
  }

  // 물량 · 운항 · 창구
  const salesScale = num(raw.salesScale, 'salesScale', SIM_CONFIG_RANGE.salesScale);
  const weekdayScale = { ...DEFAULT_SIM_CONFIG.weekdayScale };
  if (raw.weekdayScale !== undefined) {
    const ws = obj(raw.weekdayScale, 'weekdayScale');
    if (ws) for (const w of WEEKDAYS) weekdayScale[w] = num(ws[w], `weekdayScale.${w}`, SIM_CONFIG_RANGE.weekdayScale);
  }
  const flightDelayRate = num(raw.flightDelayRate, 'flightDelayRate', SIM_CONFIG_RANGE.flightDelayRate);
  const gateOps = {} as Record<GateCode, SimGateOps>;
  const go = obj(raw.gateOps, 'gateOps');
  if (go) {
    for (const g of GATE_CODES) {
      const o = obj(go[g], `gateOps.${g}`);
      if (!o) continue;
      gateOps[g] = {
        counters: num(o.counters, `gateOps.${g}.counters`, SIM_CONFIG_RANGE.counters),
        perCounterPerHour: num(o.perCounterPerHour, `gateOps.${g}.perCounterPerHour`, SIM_CONFIG_RANGE.perCounterPerHour),
      };
    }
  }

  // 원패킹 분할
  const sp = obj(raw.split, 'split');
  const split = sp
    ? { onePackBatch: num(sp.onePackBatch, 'split.onePackBatch', SIM_CONFIG_RANGE.splitProb), other: num(sp.other, 'split.other', SIM_CONFIG_RANGE.splitProb) }
    : { onePackBatch: Number.NaN, other: Number.NaN };
  const bs = obj(raw.bundleSize, 'bundleSize');
  const bundleSize = { one: Number.NaN, twoToThree: Number.NaN, fourToEight: Number.NaN, ninePlus: Number.NaN };
  if (bs) {
    const before = errors.length;
    for (const k of BUNDLE_KEYS) bundleSize[k] = num(bs[k], `bundleSize.${k}`, SIM_CONFIG_RANGE.bundlePct);
    const sum = BUNDLE_KEYS.reduce((s, k) => s + bundleSize[k], 0);
    // 각 항목이 올바를 때만 합을 본다 (같은 원인으로 오류가 두 번 나지 않게)
    if (errors.length === before && Math.abs(sum - 100) > BUNDLE_SUM_TOLERANCE) errors.push(`bundleSize: 비율의 합이 100이어야 합니다 (받은 합 ${Math.round(sum * 100) / 100})`);
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { date, start, speed, days, seed, scenarios, salesScale, weekdayScale, flightDelayRate, gateOps, split, bundleSize } };
}

/** 시뮬레이터 설정 상태 — Mock Gateway GET/PUT /_sim/config 응답 (서버 GET/PUT /api/sim/config도 그대로 전달) */
export interface SimConfigState {
  config: SimConfig;
  /** DEFAULT_SIM_CONFIG */
  defaults: SimConfig;
  /** 기동 시 1, 적용할 때마다 +1 */
  generation: number;
  /** 적용(또는 기동) 실제 시각 (ISO KST) */
  appliedAt: string;
  /** 지금 진행 중인 날 YYYYMMDD (기간이 끝났으면 마지막 날). days = 1이면 시뮬레이션 날짜 */
  day: string;
  /** 시뮬레이터 현재 시각 (ISO KST). 기간 끝(시작일 0시 + days일)에서 멈춘다 */
  simNow: string;
  /** 만든 날(실황) 합계. 다음 날은 전날 22:00(시뮬레이터 시각)부터 만들어 여기에 들어간다 */
  totals: { bills: number; events: number; voc: number };
  /** 진행 중인 날의 순번 (0부터, 기간이 끝났으면 days − 1). 이 필드가 없는 Mock Gateway(이전 버전)도 있어 선택 필드 */
  dayIndex?: number;
  /** 기간(일) = config.days */
  days?: number;
  /** 기간이 끝나 시뮬레이터 시각이 멈췄는가 */
  ended?: boolean;
  /** 진행 중인 날(실황)만의 합계 */
  today?: { bills: number; events: number; voc: number };
}

/**
 * Mock Gateway 오류 코드: 요청한 범위(from · 커서)가 이미 버린 날이다 (400 `{ code, message }`, 어제 · 오늘 · 내일만 보관).
 * 받는 쪽(서버)은 문장이 아니라 이 코드로 알아보고 진행 중인 날 06:00부터 다시 받는다. 실제 Gateway에는 없는 코드다.
 */
export const SIM_RANGE_DISCARDED = 'SIM_RANGE_DISCARDED';

/** 시나리오를 id로 찾는다 (하루 만들기가 id로만 찾으므로 순서 · 이름표는 결과에 영향이 없다) */
const scenarioById = (c: SimConfig) => new Map(c.scenarios.map((s) => [s.id, s]));

/**
 * 하루를 만드는 설정이 기본값과 같은가. 날짜 · 시작 시각 · 배속은 빼고 비교한다 (시간만 바꾼 것은 "기본 데이터").
 * 기간(days) · 요일 배율은 만드는 자료가 달라지므로 비교한다.
 * 시나리오는 id로 짝지어 시간대 · 켜짐만 본다 (순서 · 이름표는 하루 만들기에 쓰이지 않는다).
 */
export function isDefaultSimConfig(config: SimConfig): boolean {
  return dataChanges(DEFAULT_SIM_CONFIG, config).length === 0;
}

const pct = (v: number) => `${Math.round(v * 10_000) / 100}%`;
const BUNDLE_LABEL: Record<(typeof BUNDLE_KEYS)[number], string> = { one: '1건', twoToThree: '2~3건', fourToEight: '4~8건', ninePlus: '9~15건' };

/** 하루를 만드는 값(시간 제외)의 변경 문장 */
function dataChanges(prev: SimConfig, next: SimConfig): string[] {
  const out: string[] = [];
  const diff = (name: string, a: unknown, b: unknown, fmt: (v: never) => string = String) => {
    if (a !== b) out.push(`${name} ${fmt(a as never)} → ${fmt(b as never)}`);
  };
  diff('시드', prev.seed, next.seed, (v: number | null) => (v === null ? '날짜 시드' : String(v)));
  diff('기간', prev.days, next.days, (v: number) => `${v}일`);
  const pm = scenarioById(prev);
  const nm = scenarioById(next);
  for (const id of SCENARIO_IDS) {
    const a = pm.get(id);
    const b = nm.get(id);
    if (!a || !b) continue;
    const name = `정체 시나리오 「${b.label}」`;
    diff(name, a.enabled, b.enabled, (v: boolean) => (v ? '켬' : '끔'));
    if (a.from !== b.from || a.to !== b.to) out.push(`${name} 시간대 ${a.from}~${a.to} → ${b.from}~${b.to}`);
  }
  diff('판매량 배율', prev.salesScale, next.salesScale);
  for (const w of WEEKDAYS) diff(`요일 배율 ${WEEKDAY_LABEL[w]}`, prev.weekdayScale[w], next.weekdayScale[w]);
  diff('운항 지연 비율', prev.flightDelayRate, next.flightDelayRate, pct);
  for (const g of GATE_CODES) {
    diff(`시뮬레이터 창구 수(${GATES[g]})`, prev.gateOps[g].counters, next.gateOps[g].counters);
    diff(`시뮬레이터 창구당 시간당 처리(${GATES[g]})`, prev.gateOps[g].perCounterPerHour, next.gateOps[g].perCounterPerHour);
  }
  diff('분할 확률(원패킹 일괄 처리 시간대)', prev.split.onePackBatch, next.split.onePackBatch, pct);
  diff('분할 확률(그 밖)', prev.split.other, next.split.other, pct);
  for (const k of BUNDLE_KEYS) diff(`고객 묶음 크기 ${BUNDLE_LABEL[k]}`, prev.bundleSize[k], next.bundleSize[k], (v: number) => `${v}%`);
  return out;
}

/**
 * 적용 이력(sim-change)에 남길 변경 문장 목록 ("판매량 배율 1 → 1.5"). 같으면 빈 목록. 입력을 바꾸지 않는 순수 함수.
 * 순서: 시간(날짜 · 시작 · 배속) → 시드 → 기간 → 시나리오(기본값 순) → 물량(판매량 · 요일 배율 월~일) · 운항 · 창구 → 분할 → 묶음.
 */
export function describeSimChanges(prev: SimConfig, next: SimConfig): string[] {
  const out: string[] = [];
  if (prev.date !== next.date) out.push(`날짜 ${prev.date ?? '띄운 날'} → ${next.date ?? '띄운 날'}`);
  if (prev.start !== next.start) out.push(`시작 시각 ${prev.start} → ${next.start}`);
  if (prev.speed !== next.speed) out.push(`배속 ${prev.speed} → ${next.speed}`);
  return [...out, ...dataChanges(prev, next)];
}

const DAY_MS = 86_400_000;
const WEEKDAY_BY_INDEX: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** 그 시각이 속한 KST 날짜의 요일 */
export function weekdayOf(dayMs: number): Weekday {
  return WEEKDAY_BY_INDEX[kstWeekday(dayMs)]!;
}

/**
 * 여러 날 시뮬레이션에서 지금이 시작일부터 몇째 날인가 (순수 함수).
 * - index: 0부터. 시작일 0시(KST)부터 자정마다 +1. 시작 전 시각은 0으로 본다
 * - dayMs: 그날 0시(KST) epoch ms
 * - endMs: 기간 끝 = 시작일 0시 + days일 (이 시각부터 끝난 것으로 본다)
 * - ended: simNow ≥ endMs (index ≥ days)
 * day0은 시작일의 아무 시각이어도 되고 그날 0시로 맞춘다.
 */
export function simDayOf(config: Pick<SimConfig, 'days'>, simNow: number, day0: number): { index: number; dayMs: number; endMs: number; ended: boolean } {
  const start = kstDayStart(day0);
  const index = Math.max(0, Math.floor((simNow - start) / DAY_MS));
  const endMs = start + config.days * DAY_MS;
  return { index, dayMs: start + index * DAY_MS, endMs, ended: simNow >= endMs };
}

/** 그날의 실제 판매량 배율 = salesScale × weekdayScale[그날 KST 요일] */
export function simDaySalesScale(config: Pick<SimConfig, 'salesScale' | 'weekdayScale'>, dayMs: number): number {
  return config.salesScale * config.weekdayScale[weekdayOf(dayMs)];
}
