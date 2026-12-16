/**
 * 데모 모드(?fixture · 목업 빌드)의 서버 대신: 설정 · 더미 데이터(시뮬레이터) 설정을 이 탭의 메모리에만 둔다.
 * 새로고침하면 처음 값으로 돌아간다. 실제 서버 · Mock Gateway에는 아무것도 보내지 않는다.
 */
import { DEFAULT_SETTINGS, DEFAULT_SIM_CONFIG, toIsoKst, validateSimConfig, type Settings, type SettingsResponse, type SimConfig, type SimConfigState } from '@ax/shared';
import { FIXTURE_AS_OF_MS } from './fixture';

let settings: Settings = DEFAULT_SETTINGS;

export const fixtureGetSettings = (): SettingsResponse => ({ ...settings, settingsWarnings: [] });

export function fixturePutSettings(s: Settings): SettingsResponse {
  settings = s;
  return fixtureGetSettings();
}

/** 데모 시뮬레이터: 오늘(14일) 06:00에 1배로 시작해 스냅샷 기준 시각에 14:32를 지나는 중 */
const START_MS = Date.parse('2026-12-14T06:00:00+09:00');
/** 데모를 연 실제 시각 — 시뮬레이터 시각이 스냅샷 기준 시각부터 흘러가게 한다 */
const openedAt = Date.now();
const dayStartMs = (date: string, hm = '00:00') => Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hm}:00+09:00`);

/** simBase: realBase(브라우저 시각)일 때의 시뮬레이터 시각 */
let sim: { config: SimConfig; generation: number; appliedAt: number; simBase: number; realBase: number } = {
  config: { ...DEFAULT_SIM_CONFIG, date: '20261214', start: '06:00' },
  generation: 1,
  appliedAt: START_MS,
  simBase: FIXTURE_AS_OF_MS,
  realBase: openedAt,
};

/** 만든 날의 합계 (데모 값 — 판매량 배율에 비례) */
const totalsOf = (c: SimConfig) => {
  const k = c.salesScale;
  return { bills: Math.round(3420 * k), events: Math.round(18760 * k), voc: Math.round(214 * k) };
};

export function fixtureSimState(): SimConfigState {
  const dayEnd = dayStartMs(sim.config.date ?? '20261214') + sim.config.days * 86_400_000;
  const now = Math.min(sim.simBase + (Date.now() - sim.realBase) * sim.config.speed, dayEnd);
  const totals = totalsOf(sim.config);
  return {
    config: sim.config,
    defaults: DEFAULT_SIM_CONFIG,
    generation: sim.generation,
    appliedAt: toIsoKst(sim.appliedAt),
    day: sim.config.date ?? '20261214',
    simNow: toIsoKst(now),
    totals,
    dayIndex: 0,
    days: sim.config.days,
    ended: now >= dayEnd,
    today: totals,
  };
}

/** 적용: 서버와 같은 검사(validateSimConfig). 통과하면 세대 +1, 시작일 · 시작 시각부터 다시 흐른다 */
export function fixturePutSimConfig(raw: SimConfig): { ok: true; state: SimConfigState } | { ok: false; errors: string[] } {
  const r = validateSimConfig(raw);
  if (!r.ok) return r;
  const real = Date.now();
  sim = {
    config: r.config, generation: sim.generation + 1, appliedAt: FIXTURE_AS_OF_MS + (real - openedAt),
    simBase: dayStartMs(r.config.date ?? '20261214', r.config.start), realBase: real,
  };
  return { ok: true, state: fixtureSimState() };
}
