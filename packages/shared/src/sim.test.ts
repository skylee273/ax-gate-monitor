import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, SIM_CONFIG_RANGE, validateSimConfig, type SimConfig } from './sim.js';

/** 기본값의 깊은 사본에 변경을 적용한 원본 입력 */
const withChange = (f: (c: any) => void): unknown => {
  const c = JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG));
  f(c);
  return c;
};
const errorsOf = (raw: unknown): string[] => {
  const r = validateSimConfig(raw);
  return r.ok ? [] : r.errors;
};
/** 오류가 있고, 그중 하나가 주어진 필드 경로로 시작한다 */
const expectError = (raw: unknown, path: string) => {
  const errs = errorsOf(raw);
  expect(errs.length, `${path}에 오류가 있어야 함`).toBeGreaterThan(0);
  expect(errs.some((e) => e.startsWith(`${path}:`)), errs.join(' / ')).toBe(true);
};

describe('DEFAULT_SIM_CONFIG — 지금 시뮬레이터 코드의 값과 같다', () => {
  it('시간 · 물량 · 운항 · 창구 · 분할 · 묶음 기본값', () => {
    expect(DEFAULT_SIM_CONFIG.date).toBeNull();
    expect(DEFAULT_SIM_CONFIG.start).toBe('15:20');
    expect(DEFAULT_SIM_CONFIG.speed).toBe(1);
    expect(DEFAULT_SIM_CONFIG.seed).toBeNull();
    expect(DEFAULT_SIM_CONFIG.salesScale).toBe(1);
    expect(DEFAULT_SIM_CONFIG.flightDelayRate).toBe(0.1);
    expect(DEFAULT_SIM_CONFIG.gateOps).toEqual({
      T1E: { counters: 6, perCounterPerHour: 40 }, T1W: { counters: 4, perCounterPerHour: 40 },
      CON: { counters: 3, perCounterPerHour: 40 }, T2: { counters: 5, perCounterPerHour: 40 },
    });
    expect(DEFAULT_SIM_CONFIG.split).toEqual({ onePackBatch: 0.3, other: 0.05 });
    expect(DEFAULT_SIM_CONFIG.bundleSize).toEqual({ one: 45, twoToThree: 35, fourToEight: 17, ninePlus: 3 });
  });

  it('정체 시나리오 5개 (id · 시간대 · 켬)', () => {
    expect(DEFAULT_SIM_CONFIG.scenarios.map((s) => [s.id, s.from, s.to, s.enabled])).toEqual([
      ['dispatchT1', '13:20', '15:40', true],
      ['onePackBatch', '13:50', '15:10', true],
      ['customsSlow', '13:00', '14:30', true],
      ['gateT1EStaff', '14:30', '16:00', true],
      ['shuttleCon', '13:40', '15:20', true],
    ]);
    for (const s of DEFAULT_SIM_CONFIG.scenarios) expect(s.label.length).toBeGreaterThan(0);
  });

  it('범위표', () => {
    expect(SIM_CONFIG_RANGE).toEqual({
      speed: { min: 1, max: 60, int: false },
      salesScale: { min: 0.2, max: 3, int: false },
      flightDelayRate: { min: 0, max: 0.5, int: false },
      counters: { min: 1, max: 30, int: true },
      perCounterPerHour: { min: 5, max: 200, int: false },
      splitProb: { min: 0, max: 1, int: false },
      bundlePct: { min: 0, max: 100, int: false },
    });
  });
});

describe('validateSimConfig', () => {
  it('기본값은 통과하고 같은 값을 돌려준다 (입력과 다른 객체)', () => {
    const r = validateSimConfig(DEFAULT_SIM_CONFIG);
    expect(r).toEqual({ ok: true, config: DEFAULT_SIM_CONFIG });
    if (r.ok) expect(r.config).not.toBe(DEFAULT_SIM_CONFIG);
  });

  it('JSON을 거친 기본값도 통과한다', () => {
    expect(validateSimConfig(JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG))).ok).toBe(true);
  });

  it('범위 경계값은 통과한다', () => {
    const r = validateSimConfig(withChange((c) => {
      c.speed = 60; c.salesScale = 0.2; c.flightDelayRate = 0.5; c.seed = 2 ** 31 - 1;
      c.gateOps.T1E = { counters: 30, perCounterPerHour: 5 }; c.gateOps.T2 = { counters: 1, perCounterPerHour: 200 };
      c.split = { onePackBatch: 1, other: 0 };
      c.bundleSize = { one: 100, twoToThree: 0, fourToEight: 0, ninePlus: 0 };
      c.start = '00:00'; c.date = '20261231';
    }));
    expect(r.ok).toBe(true);
  });

  it('객체가 아니면 실패', () => {
    for (const raw of [null, undefined, 3, 'x', []]) expect(validateSimConfig(raw).ok).toBe(false);
  });

  it('범위 밖이면 필드 경로가 붙은 한국어 오류', () => {
    expectError(withChange((c) => { c.speed = 0.5; }), 'speed');
    expectError(withChange((c) => { c.speed = 61; }), 'speed');
    expectError(withChange((c) => { c.salesScale = 0.1; }), 'salesScale');
    expectError(withChange((c) => { c.salesScale = 3.5; }), 'salesScale');
    expectError(withChange((c) => { c.flightDelayRate = -0.01; }), 'flightDelayRate');
    expectError(withChange((c) => { c.flightDelayRate = 0.6; }), 'flightDelayRate');
    expectError(withChange((c) => { c.gateOps.T1W.counters = 31; }), 'gateOps.T1W.counters');
    expectError(withChange((c) => { c.gateOps.T1W.counters = 0; }), 'gateOps.T1W.counters');
    expectError(withChange((c) => { c.gateOps.CON.perCounterPerHour = 4; }), 'gateOps.CON.perCounterPerHour');
    expectError(withChange((c) => { c.gateOps.CON.perCounterPerHour = 201; }), 'gateOps.CON.perCounterPerHour');
    expectError(withChange((c) => { c.split.onePackBatch = 1.1; }), 'split.onePackBatch');
    expectError(withChange((c) => { c.split.other = -0.1; }), 'split.other');
    expectError(withChange((c) => { c.bundleSize.one = 101; c.bundleSize.twoToThree = -1; }), 'bundleSize.one');
    expectError(withChange((c) => { c.seed = 0; }), 'seed');
    expectError(withChange((c) => { c.seed = 2 ** 31; }), 'seed');
    const errs = errorsOf(withChange((c) => { c.speed = 100; }));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^speed: .*1.*60/);
    expect(errs[0]).toMatch(/[가-힣]/);
  });

  it('정수가 아니면 실패 (창구 수 · 시드)', () => {
    expectError(withChange((c) => { c.gateOps.T2.counters = 2.5; }), 'gateOps.T2.counters');
    expectError(withChange((c) => { c.seed = 12.5; }), 'seed');
  });

  it('숫자가 아니거나 빠졌으면 실패', () => {
    expectError(withChange((c) => { c.speed = '2'; }), 'speed');
    expectError(withChange((c) => { c.salesScale = Number.NaN; }), 'salesScale');
    expectError(withChange((c) => { c.flightDelayRate = Infinity; }), 'flightDelayRate');
    expectError(withChange((c) => { delete c.salesScale; }), 'salesScale');
    expectError(withChange((c) => { delete c.gateOps.T1E; }), 'gateOps.T1E');
    expectError(withChange((c) => { c.split = null; }), 'split');
    expectError(withChange((c) => { delete c.seed; }), 'seed');
    expectError(withChange((c) => { delete c.date; }), 'date');
  });

  it('묶음 비율 합이 100(±0.01)이 아니면 실패', () => {
    expectError(withChange((c) => { c.bundleSize.one = 50; }), 'bundleSize');
    expectError(withChange((c) => { c.bundleSize.ninePlus = 2.98; }), 'bundleSize');
    expect(validateSimConfig(withChange((c) => { c.bundleSize.ninePlus = 2.995; })).ok).toBe(true);
    expect(validateSimConfig(withChange((c) => { c.bundleSize = { one: 33.33, twoToThree: 33.33, fourToEight: 33.34, ninePlus: 0 }; })).ok).toBe(true);
  });

  it('시각: HH:MM 00:00~23:59, 시나리오는 from < to', () => {
    expectError(withChange((c) => { c.start = '24:00'; }), 'start');
    expectError(withChange((c) => { c.start = '9:00'; }), 'start');
    expectError(withChange((c) => { c.start = '12:60'; }), 'start');
    expect(validateSimConfig(withChange((c) => { c.start = '23:59'; })).ok).toBe(true);
    expectError(withChange((c) => { c.scenarios[1].from = '15:10'; }), 'scenarios[1]');
    expectError(withChange((c) => { c.scenarios[1].from = '16:00'; }), 'scenarios[1]');
    expectError(withChange((c) => { c.scenarios[2].to = '25:00'; }), 'scenarios[2].to');
    expectError(withChange((c) => { c.scenarios[0].enabled = 'yes'; }), 'scenarios[0].enabled');
  });

  it('시나리오는 5개 id가 하나씩', () => {
    expectError(withChange((c) => { c.scenarios.pop(); }), 'scenarios');
    expectError(withChange((c) => { c.scenarios[4].id = 'dispatchT1'; }), 'scenarios');
    expectError(withChange((c) => { c.scenarios[4].id = 'unknown'; }), 'scenarios[4].id');
    expectError(withChange((c) => { c.scenarios = 'x'; }), 'scenarios');
    const dup = errorsOf(withChange((c) => { c.scenarios[4].id = 'dispatchT1'; }));
    expect(dup.join(' ')).toMatch(/shuttleCon/); // 빠진 id를 알려 준다
  });

  it('시나리오 순서가 달라도 통과하고 받은 순서를 지킨다', () => {
    const r = validateSimConfig(withChange((c) => { c.scenarios.reverse(); }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.scenarios.map((s) => s.id)).toEqual(['shuttleCon', 'gateT1EStaff', 'customsSlow', 'onePackBatch', 'dispatchT1']);
  });

  it('날짜: 실제 있는 YYYYMMDD 또는 null', () => {
    expect(validateSimConfig(withChange((c) => { c.date = '20261231'; })).ok).toBe(true);
    expect(validateSimConfig(withChange((c) => { c.date = '20240229'; })).ok).toBe(true);
    expect(validateSimConfig(withChange((c) => { c.date = null; })).ok).toBe(true);
    expectError(withChange((c) => { c.date = '20260230'; }), 'date');
    expectError(withChange((c) => { c.date = '20261301'; }), 'date');
    expectError(withChange((c) => { c.date = '2026-12-14'; }), 'date');
    expectError(withChange((c) => { c.date = 20261214; }), 'date');
  });

  it('시드: null 또는 1~2^31−1 정수', () => {
    expect(validateSimConfig(withChange((c) => { c.seed = 1; })).ok).toBe(true);
    expect(validateSimConfig(withChange((c) => { c.seed = 7_777_777; })).ok).toBe(true);
    expectError(withChange((c) => { c.seed = -5; }), 'seed');
    expectError(withChange((c) => { c.seed = '42'; }), 'seed');
  });

  it('오류는 모두 모아 돌려준다', () => {
    const errs = errorsOf(withChange((c) => { c.speed = 0; c.salesScale = 9; c.date = 'x'; }));
    expect(errs.length).toBe(3);
  });

  it('모르는 필드는 버린다 (최상위 · 중첩 모두)', () => {
    const r = validateSimConfig(withChange((c) => {
      c.extra = 1;
      c.gateOps.T1E.note = 'x';
      c.gateOps.XX = { counters: 1, perCounterPerHour: 10 };
      c.split.foo = 0.5;
      c.bundleSize.bar = 3;
      c.scenarios[0].color = 'red';
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config).toEqual(DEFAULT_SIM_CONFIG);
    expect(Object.keys(r.config).sort()).toEqual(Object.keys(DEFAULT_SIM_CONFIG).sort());
    expect(Object.keys(r.config.gateOps).sort()).toEqual(['CON', 'T1E', 'T1W', 'T2']);
    expect(Object.keys(r.config.scenarios[0]).sort()).toEqual(['enabled', 'from', 'id', 'label', 'to']);
  });

  it('입력 객체를 바꾸지 않는다 (순수 함수)', () => {
    const raw = withChange((c) => { c.extra = 1; });
    const before = JSON.stringify(raw);
    validateSimConfig(raw);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it('돌려준 설정의 타입', () => {
    const r = validateSimConfig(DEFAULT_SIM_CONFIG);
    const c: SimConfig | null = r.ok ? r.config : null;
    expect(c?.scenarios).toHaveLength(5);
  });
});
