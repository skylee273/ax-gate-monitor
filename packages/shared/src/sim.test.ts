import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, describeSimChanges, isDefaultSimConfig, SIM_CONFIG_RANGE, simDayOf, simDaySalesScale, validateSimConfig, weekdayOf, WEEKDAYS, type SimConfig } from './sim.js';
import { kstWeekday, parseDbTime } from './time.js';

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

  it('여러 날 · 요일 배율 기본값은 지금 동작 (하루, 모두 1)', () => {
    expect(DEFAULT_SIM_CONFIG.days).toBe(1);
    expect(DEFAULT_SIM_CONFIG.weekdayScale).toEqual({ mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 });
    expect(WEEKDAYS).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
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
      speed: { min: 1, max: 1440, int: false },
      days: { min: 1, max: 14, int: true },
      weekdayScale: { min: 0.2, max: 3, int: false },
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
      c.speed = 1440; c.days = 14; c.weekdayScale.sat = 3; c.weekdayScale.sun = 0.2; c.salesScale = 0.2; c.flightDelayRate = 0.5; c.seed = 2 ** 31 - 1;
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
    expectError(withChange((c) => { c.speed = 1441; }), 'speed');
    expectError(withChange((c) => { c.days = 0; }), 'days');
    expectError(withChange((c) => { c.days = 15; }), 'days');
    expectError(withChange((c) => { c.weekdayScale.sat = 3.1; }), 'weekdayScale.sat');
    expectError(withChange((c) => { c.weekdayScale.mon = 0.1; }), 'weekdayScale.mon');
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
    const errs = errorsOf(withChange((c) => { c.speed = 2000; }));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/^speed: .*1.*1440/);
    expect(errs[0]).toMatch(/[가-힣]/);
  });

  it('배속 60 초과(옛 상한)도 이제 통과한다 (하루 1분 = 1440배)', () => {
    expect(validateSimConfig(withChange((c) => { c.speed = 61; })).ok).toBe(true);
    expect(validateSimConfig(withChange((c) => { c.speed = 720; })).ok).toBe(true);
  });

  it('정수가 아니면 실패 (창구 수 · 시드 · 기간)', () => {
    expectError(withChange((c) => { c.days = 2.5; }), 'days');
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
    expectError(withChange((c) => { c.days = '7'; }), 'days');
    expectError(withChange((c) => { c.days = null; }), 'days');
    expectError(withChange((c) => { c.weekdayScale = 'x'; }), 'weekdayScale');
    expectError(withChange((c) => { c.weekdayScale = null; }), 'weekdayScale');
    expectError(withChange((c) => { delete c.weekdayScale.wed; }), 'weekdayScale.wed');
    expectError(withChange((c) => { c.weekdayScale.fri = Number.NaN; }), 'weekdayScale.fri');
  });

  it('옛 저장 파일 호환: days · weekdayScale이 없으면 기본값으로 채운다', () => {
    const old = withChange((c) => { delete c.days; delete c.weekdayScale; c.salesScale = 1.5; });
    const r = validateSimConfig(old);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.days).toBe(1);
    expect(r.config.weekdayScale).toEqual({ mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 1 });
    expect(r.config.salesScale).toBe(1.5);
    // 기본값 객체를 그대로 넘기지 않는다 (돌려준 설정을 고쳐도 기본값이 바뀌지 않게)
    expect(r.config.weekdayScale).not.toBe(DEFAULT_SIM_CONFIG.weekdayScale);
    // 하나만 빠져도 채운다
    const r2 = validateSimConfig(withChange((c) => { delete c.days; c.weekdayScale.sat = 1.5; }));
    expect(r2.ok && r2.config.days).toBe(1);
    expect(r2.ok && r2.config.weekdayScale.sat).toBe(1.5);
    // 다른 필드는 지금처럼 모두 있어야 한다
    expectError(withChange((c) => { delete c.days; delete c.weekdayScale; delete c.speed; }), 'speed');
  });

  it('새 필드 값은 받은 대로 돌려준다', () => {
    const r = validateSimConfig(withChange((c) => { c.days = 7; c.weekdayScale.sat = 1.5; c.weekdayScale.sun = 0.5; }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.days).toBe(7);
    expect(r.config.weekdayScale).toEqual({ mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1.5, sun: 0.5 });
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
      c.weekdayScale.holiday = 2;
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config).toEqual(DEFAULT_SIM_CONFIG);
    expect(Object.keys(r.config).sort()).toEqual(Object.keys(DEFAULT_SIM_CONFIG).sort());
    expect(Object.keys(r.config.gateOps).sort()).toEqual(['CON', 'T1E', 'T1W', 'T2']);
    expect(Object.keys(r.config.scenarios[0]).sort()).toEqual(['enabled', 'from', 'id', 'label', 'to']);
    expect(Object.keys(r.config.weekdayScale)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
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

describe('isDefaultSimConfig — 날짜 · 시작 시각 · 배속은 빼고 기본값과 같은가', () => {
  const cfg = (f: (c: SimConfig) => void): SimConfig => {
    const c = structuredClone(DEFAULT_SIM_CONFIG);
    f(c);
    return c;
  };
  it('기본값은 기본', () => {
    expect(isDefaultSimConfig(DEFAULT_SIM_CONFIG)).toBe(true);
  });
  it('시간(날짜 · 시작 · 배속)만 바꾼 것은 기본으로 본다', () => {
    expect(isDefaultSimConfig(cfg((c) => Object.assign(c, { date: '20261201', start: '08:00', speed: 10 })))).toBe(true);
  });
  it('시나리오 순서 · 이름표가 달라도 같은 시나리오면 기본 (하루 만들기는 id로만 찾는다)', () => {
    expect(isDefaultSimConfig(cfg((c) => {
      c.scenarios.reverse();
      c.scenarios[0].label = '다른 이름';
    }))).toBe(true);
  });
  it('시드 · 시나리오 · 물량 · 창구 · 분할 · 묶음 중 하나라도 다르면 기본이 아니다', () => {
    const changes: ((c: SimConfig) => void)[] = [
      (c) => { c.seed = 42; },
      (c) => { c.scenarios[1].enabled = false; },
      (c) => { c.scenarios[2].from = '13:10'; },
      (c) => { c.scenarios[3].to = '16:10'; },
      (c) => { c.salesScale = 1.5; },
      (c) => { c.flightDelayRate = 0.2; },
      (c) => { c.gateOps.T2.counters = 6; },
      (c) => { c.gateOps.CON.perCounterPerHour = 45; },
      (c) => { c.split.onePackBatch = 0.4; },
      (c) => { c.split.other = 0; },
      (c) => { c.bundleSize = { one: 50, twoToThree: 30, fourToEight: 17, ninePlus: 3 }; },
      (c) => { c.days = 7; },
      (c) => { c.weekdayScale.sat = 1.5; },
    ];
    for (const f of changes) expect(isDefaultSimConfig(cfg(f))).toBe(false);
  });
});

describe('describeSimChanges — 적용 이력에 남길 한국어 변경 문장', () => {
  const next = (f: (c: SimConfig) => void): SimConfig => {
    const c = structuredClone(DEFAULT_SIM_CONFIG);
    f(c);
    return c;
  };
  it('같으면 빈 목록', () => {
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, structuredClone(DEFAULT_SIM_CONFIG))).toEqual([]);
  });
  it('시간 · 시드', () => {
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, next((c) => Object.assign(c, { date: '20261201', start: '08:00', speed: 10, seed: 42 })))).toEqual([
      '날짜 띄운 날 → 20261201',
      '시작 시각 15:20 → 08:00',
      '배속 1 → 10',
      '시드 날짜 시드 → 42',
    ]);
  });
  it('물량 · 운항 · 창구 (비율은 %로)', () => {
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, next((c) => {
      c.salesScale = 1.5;
      c.flightDelayRate = 0.25;
      c.gateOps.T1W.counters = 8;
      c.gateOps.T2.perCounterPerHour = 32.5;
    }))).toEqual([
      '판매량 배율 1 → 1.5',
      '운항 지연 비율 10% → 25%',
      '시뮬레이터 창구 수(T1 인도장 서) 4 → 8',
      '시뮬레이터 창구당 시간당 처리(T2 인도장) 40 → 32.5',
    ]);
  });
  it('시나리오 켜기/끄기 · 시간대 (id로 짝짓고 순서는 기본값 순)', () => {
    const n = next((c) => {
      c.scenarios.reverse();
      c.scenarios.find((s) => s.id === 'customsSlow')!.enabled = false;
      Object.assign(c.scenarios.find((s) => s.id === 'shuttleCon')!, { from: '14:00', to: '15:00' });
    });
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, n)).toEqual([
      '정체 시나리오 「세관 면장확정 처리 지연 (1.5배)」 켬 → 끔',
      '정체 시나리오 「탑승동 셔틀트레인 연계 지연 (+6분)」 시간대 13:40~15:20 → 14:00~15:00',
    ]);
  });
  it('기간 · 요일 배율 (요일은 월~일 순)', () => {
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, next((c) => {
      c.days = 7;
      c.weekdayScale.sun = 0.8;
      c.weekdayScale.sat = 1.5;
    }))).toEqual([
      '기간 1일 → 7일',
      '요일 배율 토 1 → 1.5',
      '요일 배율 일 1 → 0.8',
    ]);
  });
  it('분할 확률 · 묶음 크기', () => {
    expect(describeSimChanges(DEFAULT_SIM_CONFIG, next((c) => {
      c.split = { onePackBatch: 0.5, other: 0.05 };
      c.bundleSize = { one: 40, twoToThree: 40, fourToEight: 17, ninePlus: 3 };
    }))).toEqual([
      '분할 확률(원패킹 일괄 처리 시간대) 30% → 50%',
      '고객 묶음 크기 1건 45% → 40%',
      '고객 묶음 크기 2~3건 35% → 40%',
    ]);
  });
  it('입력을 바꾸지 않는다', () => {
    const a = structuredClone(DEFAULT_SIM_CONFIG);
    const b = next((c) => { c.salesScale = 2; });
    const [a0, b0] = [JSON.stringify(a), JSON.stringify(b)];
    describeSimChanges(a, b);
    expect([JSON.stringify(a), JSON.stringify(b)]).toEqual([a0, b0]);
  });
});

describe('weekdayOf — KST 요일', () => {
  it('손계산: 2026-12-14 월 · 2026-12-19 토 · 2026-12-20 일 · 2024-02-29 목', () => {
    expect(weekdayOf(parseDbTime('20261214'))).toBe('mon');
    expect(weekdayOf(parseDbTime('20261219'))).toBe('sat');
    expect(weekdayOf(parseDbTime('20261220'))).toBe('sun');
    expect(weekdayOf(parseDbTime('20240229'))).toBe('thu');
  });
  it('KST 자정 경계: UTC로는 전날이어도 KST 날짜의 요일', () => {
    // 2026-12-14 00:00 KST = 2026-12-13T15:00Z (UTC로는 일요일)
    expect(weekdayOf(Date.UTC(2026, 11, 13, 15, 0, 0))).toBe('mon');
    // 2026-12-13 23:59:59 KST = 2026-12-13T14:59:59Z → 일요일
    expect(weekdayOf(Date.UTC(2026, 11, 13, 14, 59, 59))).toBe('sun');
    // 하루 중 아무 시각이어도 같은 요일
    expect(weekdayOf(parseDbTime('20261214235959'))).toBe('mon');
  });
  it('kstWeekday: 0=일 ~ 6=토', () => {
    expect(kstWeekday(parseDbTime('20261220'))).toBe(0);
    expect(kstWeekday(parseDbTime('20261214'))).toBe(1);
    expect(kstWeekday(parseDbTime('20261219'))).toBe(6);
    expect(kstWeekday(Date.UTC(2026, 11, 13, 15, 0, 0))).toBe(1);
  });
});

describe('simDayOf — 시작일부터 몇째 날(0부터)인가, 기간이 끝났는가', () => {
  const H = 3_600_000;
  const day0 = parseDbTime('20261214'); // 월요일 0시 KST
  const days = (n: number) => ({ days: n });
  it('첫날 안: 0일째, 끝나지 않음', () => {
    expect(simDayOf(days(1), day0, day0)).toEqual({ index: 0, dayMs: day0, endMs: day0 + 24 * H, ended: false });
    expect(simDayOf(days(1), day0 + 15 * H + 20 * 60_000, day0)).toEqual({ index: 0, dayMs: day0, endMs: day0 + 24 * H, ended: false });
    expect(simDayOf(days(1), day0 + 24 * H - 1, day0).ended).toBe(false);
  });
  it('day0 + 25시간 → 1일째. days=1이면 끝남, days=7이면 진행 중', () => {
    expect(simDayOf(days(1), day0 + 25 * H, day0)).toEqual({ index: 1, dayMs: day0 + 24 * H, endMs: day0 + 24 * H, ended: true });
    expect(simDayOf(days(7), day0 + 25 * H, day0)).toEqual({ index: 1, dayMs: day0 + 24 * H, endMs: day0 + 7 * 24 * H, ended: false });
  });
  it('자정 정각에 다음 날로 넘어간다', () => {
    expect(simDayOf(days(7), day0 + 24 * H, day0).index).toBe(1);
    expect(simDayOf(days(1), day0 + 24 * H, day0).ended).toBe(true);
  });
  it('7일: 일요일(6일째) 23시는 진행 중, 다음 월요일 0시는 끝남', () => {
    const sunLate = day0 + (6 * 24 + 23) * H;
    expect(simDayOf(days(7), sunLate, day0)).toMatchObject({ index: 6, ended: false });
    expect(weekdayOf(simDayOf(days(7), sunLate, day0).dayMs)).toBe('sun');
    expect(simDayOf(days(7), day0 + 7 * 24 * H, day0)).toMatchObject({ index: 7, ended: true });
  });
  it('day0이 0시가 아니어도 그날 0시를 기준으로 센다', () => {
    expect(simDayOf(days(2), day0 + 25 * H, day0 + 15 * H)).toEqual({ index: 1, dayMs: day0 + 24 * H, endMs: day0 + 48 * H, ended: false });
  });
  it('시작 전 시각은 0일째로 본다', () => {
    expect(simDayOf(days(3), day0 - H, day0)).toMatchObject({ index: 0, dayMs: day0, ended: false });
  });
});

describe('simDaySalesScale — 그날 판매량 배율 = salesScale × weekdayScale[요일]', () => {
  it('기본 설정은 모든 요일 1', () => {
    for (const d of ['20261214', '20261219', '20261220']) expect(simDaySalesScale(DEFAULT_SIM_CONFIG, parseDbTime(d))).toBe(1);
  });
  it('손계산: salesScale 1.2 × 토 1.5 = 1.8, 일 0.5 → 0.6, 월 1 → 1.2', () => {
    const c = structuredClone(DEFAULT_SIM_CONFIG);
    c.salesScale = 1.2;
    c.weekdayScale.sat = 1.5;
    c.weekdayScale.sun = 0.5;
    expect(simDaySalesScale(c, parseDbTime('20261219120000'))).toBeCloseTo(1.8, 10);
    expect(simDaySalesScale(c, parseDbTime('20261220'))).toBeCloseTo(0.6, 10);
    expect(simDaySalesScale(c, parseDbTime('20261214'))).toBeCloseTo(1.2, 10);
  });
});
