/**
 * 더미 데이터(시뮬레이터) 설정 화면의 폼 ↔ SimConfig 변환 · 변경 문장 · 오류 문장 (순수 함수).
 * 폼은 입력 중 빈 칸을 허용하려고 문자열로 들고, 비율(운항 지연 · 분할 확률)은 화면에서 %로 받는다.
 * 검사는 shared `validateSimConfig`(Mock Gateway와 같은 검사)를 그대로 쓴다.
 */
import { DEFAULT_SIM_CONFIG, GATES, describeSimChanges, validateSimConfig, type GateCode, type ScenarioId, type SimConfig } from '@ax/shared';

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
  /** 빈 칸이면 null = 날짜 시드 */
  seed: string;
  /** 이름표는 들고 있지 않는다: 화면은 id별 기본 이름표를 보여 주고, 보낼 때도 기본 이름표를 쓴다 (이력에 자유 텍스트가 남지 않게) */
  scenarios: SimFormScenario[];
  salesScale: string;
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
    seed: c.seed === null ? '' : String(c.seed),
    scenarios: c.scenarios.map((s) => ({ id: s.id, from: s.from, to: s.to, enabled: s.enabled })),
    salesScale: String(c.salesScale),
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
    seed: f.seed.trim() === '' ? null : num(f.seed),
    scenarios: f.scenarios.map((s) => ({ id: s.id, label: scenarioLabel(s.id), from: s.from, to: s.to, enabled: s.enabled })),
    salesScale: num(f.salesScale),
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
    seed: '시드',
    scenarios: '정체 시나리오',
    salesScale: '판매량 배율',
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
