/**
 * 더미 데이터(시뮬레이터) 설정 화면의 폼 ↔ SimConfig 변환 · 변경 문장 · 오류 문장 (순수 함수).
 * 폼은 입력 중 빈 칸을 허용하려고 문자열로 들고, 비율(운항 지연 · 분할 확률)은 화면에서 %로 받는다.
 * 검사는 shared `validateSimConfig`(Mock Gateway와 같은 검사)를 그대로 쓴다.
 */
import {
  DEFAULT_SIM_CONFIG, GATES, WEEKDAYS, WEEKDAY_LABEL, describeSimChanges, formatDbTime, kstDayStart, kstWeekday, parseDbTime, toIsoKst, validateSimConfig, weekdayOf,
  type GateCode, type ScenarioId, type SimConfig, type SimConfigState, type Snapshot, type Weekday,
} from '@ax/shared';

const GATE_CODES = Object.keys(GATES) as GateCode[];
const BUNDLE_KEYS = ['one', 'twoToThree', 'fourToEight', 'ninePlus'] as const;
type BundleKey = (typeof BUNDLE_KEYS)[number];

export interface SimFormScenario {
  id: ScenarioId;
  from: string;
  to: string;
  enabled: boolean;
}

export interface SimForm {
  /** YYYY-MM-DD (input type=date). 빈 칸이면 null = Mock Gateway를 띄운 날 */
  date: string;
  /** HH:MM */
  start: string;
  speed: string;
  /** 기간(일) 1~14 */
  days: string;
  /** 빈 칸이면 null = 날짜 시드 */
  seed: string;
  /** 이름표는 들고 있지 않는다: 화면은 id별 기본 이름표를 보여 주고, 보낼 때도 기본 이름표를 쓴다 (이력에 자유 텍스트가 남지 않게) */
  scenarios: SimFormScenario[];
  salesScale: string;
  /** 요일별 물량 배율 (월~일) */
  weekdayScale: Record<Weekday, string>;
  /** % (10 = 0.1) */
  flightDelayPct: string;
  gateOps: Record<GateCode, { counters: string; perCounterPerHour: string }>;
  /** % */
  splitBatchPct: string;
  /** % */
  splitOtherPct: string;
  /** % — 합 100 */
  bundle: Record<BundleKey, string>;
}

/** 비율 → % 문자열. 부동소수 잔여 자릿수를 버린다 (0.07 × 100 = 7.000000000000001 → '7') */
export const pctText = (v: number) => String(+(v * 100).toFixed(6));
/** 빈 칸 · 글자는 NaN — validateSimConfig가 "숫자여야 합니다"로 알린다 */
const num = (s: string) => (s.trim() === '' ? Number.NaN : Number(s));
const fromPct = (s: string) => num(s) / 100;

const DEFAULT_LABEL = new Map(DEFAULT_SIM_CONFIG.scenarios.map((s) => [s.id, s.label]));
/** 시나리오의 화면 이름표 (id별 기본 이름표) */
export const scenarioLabel = (id: ScenarioId): string => DEFAULT_LABEL.get(id) ?? id;

export function toForm(c: SimConfig): SimForm {
  return {
    date: c.date ? `${c.date.slice(0, 4)}-${c.date.slice(4, 6)}-${c.date.slice(6, 8)}` : '',
    start: c.start,
    speed: String(c.speed),
    days: String(c.days),
    seed: c.seed === null ? '' : String(c.seed),
    scenarios: c.scenarios.map((s) => ({ id: s.id, from: s.from, to: s.to, enabled: s.enabled })),
    salesScale: String(c.salesScale),
    weekdayScale: Object.fromEntries(WEEKDAYS.map((w) => [w, String(c.weekdayScale[w])])) as SimForm['weekdayScale'],
    flightDelayPct: pctText(c.flightDelayRate),
    gateOps: Object.fromEntries(
      GATE_CODES.map((g) => [g, { counters: String(c.gateOps[g].counters), perCounterPerHour: String(c.gateOps[g].perCounterPerHour) }]),
    ) as SimForm['gateOps'],
    splitBatchPct: pctText(c.split.onePackBatch),
    splitOtherPct: pctText(c.split.other),
    bundle: Object.fromEntries(BUNDLE_KEYS.map((k) => [k, String(c.bundleSize[k])])) as SimForm['bundle'],
  };
}

/** 폼 → SimConfig. 검사는 validateSimConfig 그대로 (오류는 '필드 경로: 이유' 문장 목록). 입력을 바꾸지 않는다 */
export function fromForm(f: SimForm): { ok: true; config: SimConfig } | { ok: false; errors: string[] } {
  const raw = {
    date: f.date.trim() === '' ? null : f.date.trim().replace(/-/g, ''),
    start: f.start,
    speed: num(f.speed),
    days: num(f.days),
    seed: f.seed.trim() === '' ? null : num(f.seed),
    scenarios: f.scenarios.map((s) => ({ id: s.id, label: scenarioLabel(s.id), from: s.from, to: s.to, enabled: s.enabled })),
    salesScale: num(f.salesScale),
    weekdayScale: Object.fromEntries(WEEKDAYS.map((w) => [w, num(f.weekdayScale[w])])),
    flightDelayRate: fromPct(f.flightDelayPct),
    gateOps: Object.fromEntries(GATE_CODES.map((g) => [g, { counters: num(f.gateOps[g].counters), perCounterPerHour: num(f.gateOps[g].perCounterPerHour) }])),
    split: { onePackBatch: fromPct(f.splitBatchPct), other: fromPct(f.splitOtherPct) },
    bundleSize: Object.fromEntries(BUNDLE_KEYS.map((k) => [k, num(f.bundle[k])])),
  };
  return validateSimConfig(raw);
}

/** 고객 묶음 크기 네 칸의 합(%). 숫자가 아닌 칸이 있으면 null */
export function bundleSum(f: SimForm): number | null {
  const xs = BUNDLE_KEYS.map((k) => num(f.bundle[k]));
  if (xs.some((x) => !Number.isFinite(x))) return null;
  return Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
}

/** 적용 전 확인 창에 보여 줄 변경 문장 — 서버가 이력(sim-change)에 남기는 문장과 같은 함수(shared describeSimChanges) */
export const changesOf = (before: SimConfig, after: SimConfig): string[] => describeSimChanges(before, after);

/* ── 오류 문장 ── */

const BUNDLE_LABEL: Record<BundleKey, string> = { one: '1건', twoToThree: '2~3건', fourToEight: '4~8건', ninePlus: '9~15건' };
const SCENARIO_FIELD: Record<string, string> = { from: '시작', to: '끝', enabled: '켜기', id: '종류', label: '이름표' };
/** 화면에서 %로 받는 필드 */
const PCT_PATHS = new Set(['flightDelayRate', 'split.onePackBatch', 'split.other']);

const splitPath = (e: string): [string, string] | null => {
  const i = e.indexOf(': ');
  return i < 0 ? null : [e.slice(0, i), e.slice(i + 2)];
};

/** 필드 경로 → 화면 이름. 모르면 null */
function pathLabel(path: string): string | null {
  const fixed: Record<string, string> = {
    date: '날짜',
    start: '시작 시각',
    speed: '배속',
    days: '기간(일)',
    seed: '시드',
    scenarios: '정체 시나리오',
    salesScale: '판매량 배율',
    weekdayScale: '요일별 물량 배율',
    flightDelayRate: '운항 지연 비율',
    gateOps: '인도장 창구',
    split: '분할 확률',
    'split.onePackBatch': '분할 확률(원패킹 일괄 처리 시간대)',
    'split.other': '분할 확률(그 밖)',
    bundleSize: '고객 묶음 크기',
  };
  if (fixed[path]) return fixed[path];
  const sc = /^scenarios\[(\d+)\](?:\.(\w+))?$/.exec(path);
  if (sc) {
    const head = `정체 시나리오 ${Number(sc[1]) + 1}번째`;
    return sc[2] ? `${head} ${SCENARIO_FIELD[sc[2]] ?? sc[2]}` : head;
  }
  const go = /^gateOps\.(\w+)(?:\.(counters|perCounterPerHour))?$/.exec(path);
  if (go && go[1]! in GATES) {
    const name = GATES[go[1] as GateCode];
    return go[2] === 'counters' ? `${name} 창구 수` : go[2] === 'perCounterPerHour' ? `${name} 창구당 시간당 처리 건수` : name;
  }
  const ws = /^weekdayScale\.(\w+)$/.exec(path);
  if (ws && ws[1]! in WEEKDAY_LABEL) return `요일별 물량 배율 ${WEEKDAY_LABEL[ws[1] as Weekday]}`;
  const bs = /^bundleSize\.(\w+)$/.exec(path);
  if (bs && bs[1]! in BUNDLE_LABEL) return `고객 묶음 크기 ${BUNDLE_LABEL[bs[1] as BundleKey]}`;
  return null;
}

/**
 * 검사 오류 문장을 화면 말로: 필드 경로 → 화면 이름, %로 받는 필드의 범위 · 받은 값은 %로.
 * 예: 'flightDelayRate: 0~0.5 사이여야 합니다 (받은 값 0.6)' → '운항 지연 비율: 0~50% 사이여야 합니다 (받은 값 60%)'
 */
export function errorText(e: string): string {
  const parts = splitPath(e);
  if (!parts) return e;
  const [path, reason] = parts;
  const label = pathLabel(path);
  if (!label) return e;
  const why = PCT_PATHS.has(path)
    ? reason.replace(/^(-?[\d.]+)~(-?[\d.]+) 사이여야 합니다 \(받은 값 (-?[\d.e+-]+)\)$/, (_m, a: string, b: string, v: string) =>
        `${pctText(Number(a))}~${pctText(Number(b))}% 사이여야 합니다 (받은 값 ${pctText(Number(v))}%)`,
      )
    : reason;
  return `${label}: ${why}`;
}

/** 필드 경로가 prefixes 중 하나이거나 그 아래(. 또는 [)인 오류만, 원래 순서대로 */
export function errorsFor(errors: string[], prefixes: string[]): string[] {
  return errors.filter((e) => {
    const path = splitPath(e)?.[0];
    return !!path && prefixes.some((p) => path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`));
  });
}

/* ── 빨리 감기 · 진행 표시 ── */

/** 배속 빠른 선택 (1 = 실시간, 1440 = 하루 1분) */
export const SPEED_PRESETS = [1, 60, 360, 1440] as const;

const DAY_MS = 86_400_000;

/** 그날(YYYYMMDD)이 속한 주의 월요일 (KST, YYYYMMDD) */
export function mondayOf(day: string): string {
  const ms = parseDbTime(day);
  return formatDbTime(ms - ((kstWeekday(ms) + 6) % 7) * DAY_MS, 8);
}

/**
 * "1주 빨리 감기": 시작일 = today(YYYYMMDD)가 속한 주의 월요일, 시작 06:00, 기간 7일, 배속 1,440으로 채운 새 폼.
 * 다른 칸은 그대로 두고, 적용은 하지 않는다 (사용자가 "적용"을 누른다). 입력 폼을 바꾸지 않는다.
 */
export function weekPreset(f: SimForm, today: string): SimForm {
  const m = mondayOf(today);
  return { ...f, date: `${m.slice(0, 4)}-${m.slice(4, 6)}-${m.slice(6, 8)}`, start: '06:00', days: '7', speed: '1440' };
}

type ProgressState = Pick<SimConfigState, 'day' | 'simNow' | 'dayIndex' | 'days' | 'ended'> & { config: Pick<SimConfig, 'speed' | 'days'> };

/** 진행 중인 날 순번(1부터) · 기간. 여러 날 필드가 없는 Mock Gateway(이전 버전)는 1일째 · 설정의 기간으로 읽는다 */
const progressOf = (s: ProgressState) => ({ n: (s.dayIndex ?? 0) + 1, m: s.days ?? s.config.days, ended: s.ended ?? false });
const weekdayText = (day: string) => WEEKDAY_LABEL[weekdayOf(parseDbTime(day))];

/**
 * 더미 데이터 탭 상태 영역의 진행 문장: "진행: 3/7일째 (수) · 시뮬레이터 10:24 · ×1440".
 * 기간이 끝났으면 "기간 끝 — 시각이 멈췄습니다" (그때 simNow는 기간 다음 날 0시라 날짜 · 시각을 쓰지 않는다).
 */
export function simProgressText(s: ProgressState): string {
  const p = progressOf(s);
  if (p.ended) return '기간 끝 — 시각이 멈췄습니다';
  return `진행: ${p.n}/${p.m}일째 (${weekdayText(s.day)}) · 시뮬레이터 ${s.simNow.slice(11, 16)} · ×${s.config.speed}`;
}

/** 시뮬레이터 현재 시각 HH:MM:SS. 기간이 끝났으면 다음 날 00:00 대신 마지막 날 "24:00:00 (멈춤)" */
export function simClockText(s: Pick<SimConfigState, 'simNow' | 'ended'>): string {
  return s.ended ? '24:00:00 (멈춤)' : s.simNow.slice(11, 19);
}

/** 상태를 다시 읽는 주기: 배속 > 1(빨리 감기 중)이면 1초, 1배 · 기간 끝이면 10초 */
export function statusPollMs(speed: number, ended: boolean): number {
  return speed > 1 && !ended ? 1_000 : 10_000;
}

/**
 * 머리 배지 (mock 모드): 배속 > 1이면 "×1440 · 3/7일째(수)", 기간이 끝났으면 "기간 끝", 그 밖(1배 진행 중 · 정보 없음)은 null.
 * today: 스냅샷의 서버 오늘(YYYYMMDD) — 진행 중인 날의 요일. 끝난 뒤의 today(기간 다음 날)는 쓰지 않는다.
 */
export function simBadgeText(sim: Snapshot['collector']['sim'], today: string): string | null {
  if (!sim) return null;
  if (sim.ended) return '기간 끝';
  if (sim.speed <= 1) return null;
  return `×${sim.speed} · ${sim.dayIndex + 1}/${sim.days}일째(${weekdayText(today)})`;
}

/** 머리 시계 "YYYY-MM-DD HH:MM:SS" (KST). 기간 끝에서 멈춘 시각(다음 날 0시)은 마지막 날 "24:00:00"으로 쓴다 */
export function headerClockText(now: number, ended: boolean): string {
  if (ended && kstDayStart(now) === now) return `${toIsoKst(now - DAY_MS).slice(0, 10)} 24:00:00`;
  const iso = toIsoKst(now);
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}
