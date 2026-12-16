import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, type SimConfig } from '@ax/shared';
import {
  SPEED_PRESETS, bundleSum, changesOf, errorText, errorsFor, fromForm, headerClockText, mondayOf, simBadgeText, simClockText, simProgressText, statusPollMs, toForm, weekPreset,
} from './simForm';

const base: SimConfig = structuredClone(DEFAULT_SIM_CONFIG);
const ok = (r: ReturnType<typeof fromForm>): SimConfig => {
  if (!r.ok) throw new Error(`검사 실패: ${r.errors.join(' / ')}`);
  return r.config;
};

describe('toForm', () => {
  it('비율은 %로 옮긴다 (지연 0.1 → 10, 분할 0.3 · 0.05 → 30 · 5)', () => {
    const f = toForm(base);
    expect(f.flightDelayPct).toBe('10');
    expect(f.splitBatchPct).toBe('30');
    expect(f.splitOtherPct).toBe('5');
  });

  it('날짜 · 시드가 null이면 빈 칸, 날짜는 YYYY-MM-DD 칸으로', () => {
    expect(toForm(base).date).toBe('');
    expect(toForm(base).seed).toBe('');
    const f = toForm({ ...base, date: '20261215', seed: 42 });
    expect(f.date).toBe('2026-12-15');
    expect(f.seed).toBe('42');
  });

  it('부동소수 잔여 자릿수를 보이지 않는다 (0.07 × 100 = 7.000000000000001 → 7)', () => {
    expect(toForm({ ...base, flightDelayRate: 0.07 }).flightDelayPct).toBe('7');
    expect(toForm({ ...base, split: { onePackBatch: 0.145, other: 0.05 } }).splitBatchPct).toBe('14.5');
  });

  it('창구 · 묶음 · 시나리오를 옮긴다', () => {
    const f = toForm(base);
    expect(f.gateOps.T1E).toEqual({ counters: '6', perCounterPerHour: '40' });
    expect(f.bundle).toEqual({ one: '45', twoToThree: '35', fourToEight: '17', ninePlus: '3' });
    expect(f.scenarios[2]).toEqual({ id: 'customsSlow', from: '13:00', to: '14:30', enabled: true });
  });

  it('기간(일) · 요일별 물량 배율을 옮긴다 (월~일)', () => {
    const f = toForm({ ...base, days: 7, weekdayScale: { ...base.weekdayScale, sat: 1.5, sun: 0.8 } });
    expect(f.days).toBe('7');
    expect(f.weekdayScale).toEqual({ mon: '1', tue: '1', wed: '1', thu: '1', fri: '1', sat: '1.5', sun: '0.8' });
  });
});

describe('fromForm', () => {
  it('고치지 않으면 원래 설정과 같다', () => {
    expect(ok(fromForm(toForm(base)))).toEqual(base);
  });

  it('% 칸을 비율로 되돌린다 (10% ↔ 0.1, 25% → 0.25, 7% → 0.07)', () => {
    const f = toForm(base);
    f.flightDelayPct = '25';
    f.splitBatchPct = '7';
    f.splitOtherPct = '0';
    const c = ok(fromForm(f));
    expect(c.flightDelayRate).toBe(0.25);
    expect(c.split).toEqual({ onePackBatch: 0.07, other: 0 });
    expect(toForm(c).splitBatchPct).toBe('7');
  });

  it('날짜 · 시드 · 숫자 칸을 읽는다', () => {
    const f = toForm(base);
    f.date = '2026-12-15';
    f.seed = '42';
    f.speed = '10';
    f.salesScale = '1.5';
    f.gateOps.T2 = { counters: '7', perCounterPerHour: '35.5' };
    const c = ok(fromForm(f));
    expect(c.date).toBe('20261215');
    expect(c.seed).toBe(42);
    expect(c.speed).toBe(10);
    expect(c.salesScale).toBe(1.5);
    expect(c.gateOps.T2).toEqual({ counters: 7, perCounterPerHour: 35.5 });
    expect(c.gateOps.T1E).toEqual(base.gateOps.T1E);
  });

  it('고객 묶음 크기 합이 99면 오류 (45+35+17+2)', () => {
    const f = toForm(base);
    f.bundle.ninePlus = '2';
    expect(bundleSum(f)).toBe(99);
    const r = fromForm(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['bundleSize: 비율의 합이 100이어야 합니다 (받은 합 99)']);
  });

  it('빈 칸 · 범위 밖은 shared 검사의 오류 문장을 그대로 돌려준다', () => {
    const f = toForm(base);
    f.speed = '';
    f.gateOps.T1W.counters = '31';
    f.flightDelayPct = '60';
    const r = fromForm(f);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors).toEqual([
        'speed: 숫자여야 합니다',
        'flightDelayRate: 0~0.5 사이여야 합니다 (받은 값 0.6)',
        'gateOps.T1W.counters: 1~30 사이여야 합니다 (받은 값 31)',
      ]);
  });

  it('시나리오 이름표는 id별 기본 이름표로 보낸다 (화면에서 바꾸지 않는다)', () => {
    const c = ok(fromForm(toForm({ ...base, scenarios: base.scenarios.map((s) => ({ ...s, label: '자유 문구' })) })));
    expect(c.scenarios.map((s) => s.label)).toEqual(base.scenarios.map((s) => s.label));
  });

  it('시나리오 켜기 · 시간대를 바꾼다', () => {
    const f = toForm(base);
    f.scenarios[2] = { ...f.scenarios[2]!, enabled: false };
    f.scenarios[0] = { ...f.scenarios[0]!, from: '12:00', to: '13:00' };
    const c = ok(fromForm(f));
    expect(c.scenarios[2]!.enabled).toBe(false);
    expect(c.scenarios[0]).toMatchObject({ id: 'dispatchT1', from: '12:00', to: '13:00', enabled: true });
  });

  it('기간(일) · 요일별 물량 배율을 읽는다 — 적용해도 기본값으로 돌아가지 않는다', () => {
    const custom: SimConfig = { ...base, days: 7, speed: 1440, weekdayScale: { ...base.weekdayScale, fri: 1.2, sat: 1.5 } };
    expect(ok(fromForm(toForm(custom)))).toEqual(custom);
    const f = toForm(base);
    f.days = '14';
    f.weekdayScale = { ...f.weekdayScale, mon: '0.5' };
    const c = ok(fromForm(f));
    expect(c.days).toBe(14);
    expect(c.weekdayScale).toEqual({ ...base.weekdayScale, mon: 0.5 });
  });

  it('기간 · 요일 배율 빈 칸 · 범위 밖은 shared 검사 오류 (기간 1~14 정수, 배율 0.2~3)', () => {
    const f = toForm(base);
    f.days = '15';
    f.weekdayScale = { ...f.weekdayScale, tue: '', sun: '3.5' };
    const r = fromForm(f);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors).toEqual([
        'days: 1~14 사이여야 합니다 (받은 값 15)',
        'weekdayScale.tue: 숫자여야 합니다',
        'weekdayScale.sun: 0.2~3 사이여야 합니다 (받은 값 3.5)',
      ]);
    f.days = '2.5';
    f.weekdayScale = toForm(base).weekdayScale;
    const r2 = fromForm(f);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors).toEqual(['days: 정수여야 합니다 (받은 값 2.5)']);
  });

  it('배속 1,440까지 받는다 (1,441은 오류)', () => {
    const f = toForm(base);
    f.speed = '1440';
    expect(ok(fromForm(f)).speed).toBe(1440);
    f.speed = '1441';
    const r = fromForm(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['speed: 1~1440 사이여야 합니다 (받은 값 1441)']);
  });

  it('입력 폼을 바꾸지 않는다', () => {
    const f = toForm(base);
    const copy = structuredClone(f);
    fromForm(f);
    expect(f).toEqual(copy);
  });
});

describe('bundleSum', () => {
  it('네 칸의 합, 숫자가 아닌 칸이 있으면 null', () => {
    expect(bundleSum(toForm(base))).toBe(100);
    const f = toForm(base);
    f.bundle.one = '';
    expect(bundleSum(f)).toBeNull();
    f.bundle.one = '45.5';
    expect(bundleSum(f)).toBe(100.5);
  });
});

describe('changesOf', () => {
  it('판매량 배율 1 → 1.5', () => {
    expect(changesOf(base, { ...base, salesScale: 1.5 })).toEqual(['판매량 배율 1 → 1.5']);
  });

  it('세관 면장확정 지연 시나리오를 끈다', () => {
    const after = { ...base, scenarios: base.scenarios.map((s) => (s.id === 'customsSlow' ? { ...s, enabled: false } : s)) };
    expect(changesOf(base, after)).toEqual(['정체 시나리오 「세관 면장확정 처리 지연 (1.5배)」 켬 → 끔']);
  });

  it('운항 지연 10% → 25%, 배속 1 → 10 (시간 먼저)', () => {
    expect(changesOf(base, { ...base, flightDelayRate: 0.25, speed: 10 })).toEqual(['배속 1 → 10', '운항 지연 비율 10% → 25%']);
  });

  it('같으면 빈 목록', () => {
    expect(changesOf(base, structuredClone(base))).toEqual([]);
  });
});

describe('오류 문장 표시', () => {
  it('기간 · 요일 배율 경로를 화면 이름으로', () => {
    expect(errorText('days: 1~14 사이여야 합니다 (받은 값 15)')).toBe('기간(일): 1~14 사이여야 합니다 (받은 값 15)');
    expect(errorText('weekdayScale.sat: 0.2~3 사이여야 합니다 (받은 값 5)')).toBe('요일별 물량 배율 토: 0.2~3 사이여야 합니다 (받은 값 5)');
    expect(errorText('weekdayScale: 객체여야 합니다')).toBe('요일별 물량 배율: 객체여야 합니다');
  });

  it('필드 경로를 화면 이름으로, 비율 범위는 %로 바꾼다', () => {
    expect(errorText('flightDelayRate: 0~0.5 사이여야 합니다 (받은 값 0.6)')).toBe('운항 지연 비율: 0~50% 사이여야 합니다 (받은 값 60%)');
    expect(errorText('split.other: 0~1 사이여야 합니다 (받은 값 1.2)')).toBe('분할 확률(그 밖): 0~100% 사이여야 합니다 (받은 값 120%)');
    expect(errorText('gateOps.T1W.counters: 1~30 사이여야 합니다 (받은 값 31)')).toBe('T1 인도장 서 창구 수: 1~30 사이여야 합니다 (받은 값 31)');
    expect(errorText('scenarios[2]: 시작 시각(15:00)이 종료 시각(14:00)보다 앞서야 합니다')).toBe(
      '정체 시나리오 3번째: 시작 시각(15:00)이 종료 시각(14:00)보다 앞서야 합니다',
    );
    expect(errorText('bundleSize: 비율의 합이 100이어야 합니다 (받은 합 99)')).toBe('고객 묶음 크기: 비율의 합이 100이어야 합니다 (받은 합 99)');
  });

  it('모르는 경로 · 경로 없는 문장은 그대로', () => {
    expect(errorText('설정: 객체여야 합니다')).toBe('설정: 객체여야 합니다');
    expect(errorText('알 수 없는 오류')).toBe('알 수 없는 오류');
  });

  it('errorsFor는 경로 앞부분이 같은 오류만 고른다', () => {
    const errs = ['speed: 숫자여야 합니다', 'scenarios[1].from: x', 'scenarios: y', 'split.other: z', 'salesScale: w'];
    expect(errorsFor(errs, ['scenarios'])).toEqual(['scenarios[1].from: x', 'scenarios: y']);
    expect(errorsFor(errs, ['salesScale', 'split'])).toEqual(['split.other: z', 'salesScale: w']);
    expect(errorsFor(errs, ['s'])).toEqual([]);
  });
});

describe('1주 빨리 감기', () => {
  it('이번 주 월요일 (KST): 2026-12-16(수) → 12-14, 월요일은 그날, 일요일은 6일 전, 달 · 해를 넘는다', () => {
    expect(mondayOf('20261216')).toBe('20261214');
    expect(mondayOf('20261214')).toBe('20261214');
    expect(mondayOf('20261220')).toBe('20261214');
    expect(mondayOf('20261221')).toBe('20261221');
    expect(mondayOf('20270102')).toBe('20261228'); // 2027-01-02(토)
  });

  it('폼을 시작일 = 이번 주 월요일 · 06:00 · 7일 · 1,440배로 채우고 다른 값은 그대로 (적용은 하지 않는다)', () => {
    const f = toForm({ ...base, seed: 42, salesScale: 1.3, weekdayScale: { ...base.weekdayScale, sat: 1.5 } });
    const before = structuredClone(f);
    const w = weekPreset(f, '20261216');
    expect(w).toEqual({ ...before, date: '2026-12-14', start: '06:00', days: '7', speed: '1440' });
    expect(f).toEqual(before); // 입력 폼을 바꾸지 않는다
    const c = ok(fromForm(w));
    expect([c.date, c.start, c.days, c.speed, c.seed, c.salesScale, c.weekdayScale.sat]).toEqual(['20261214', '06:00', 7, 1440, 42, 1.3, 1.5]);
  });

  it('빠른 선택 배속은 1 · 60 · 360 · 1,440', () => {
    expect(SPEED_PRESETS).toEqual([1, 60, 360, 1440]);
  });
});

describe('진행 표시', () => {
  /** 2026-12-14(월) 06:00 시작 7일, 지금 3일째(수) 10:24 */
  const st = {
    config: { ...base, speed: 1440, days: 7 }, day: '20261216', simNow: '2026-12-16T10:24:31+09:00', dayIndex: 2, days: 7, ended: false,
  };

  it('진행: N/M일째 (요일) · 시뮬레이터 HH:MM · ×배속', () => {
    expect(simProgressText(st)).toBe('진행: 3/7일째 (수) · 시뮬레이터 10:24 · ×1440');
    expect(simProgressText({ ...st, dayIndex: 0, day: '20261214', simNow: '2026-12-14T06:00:00+09:00' })).toBe('진행: 1/7일째 (월) · 시뮬레이터 06:00 · ×1440');
    expect(simProgressText({ ...st, config: { ...base }, days: 1, dayIndex: 0, simNow: '2026-12-16T15:20:00+09:00' })).toBe('진행: 1/1일째 (수) · 시뮬레이터 15:20 · ×1');
  });

  it('기간이 끝나면 "기간 끝 — 시각이 멈췄습니다" (simNow가 다음 날 0시여도 마지막 날로 읽지 않는다)', () => {
    expect(simProgressText({ ...st, dayIndex: 6, day: '20261220', simNow: '2026-12-21T00:00:00+09:00', ended: true })).toBe('기간 끝 — 시각이 멈췄습니다');
  });

  it('여러 날 필드가 없는 Mock Gateway(이전 버전): 기간은 설정, 순번은 1일째로 읽는다', () => {
    expect(simProgressText({ config: { ...base, speed: 60, days: 1 }, day: '20261216', simNow: '2026-12-16T15:20:00+09:00' })).toBe(
      '진행: 1/1일째 (수) · 시뮬레이터 15:20 · ×60',
    );
  });

  it('시뮬레이터 현재 시각: 기간 끝이면 다음 날 00:00이 아니라 마지막 날 24:00 (멈춤)', () => {
    expect(simClockText(st)).toBe('10:24:31');
    expect(simClockText({ ...st, simNow: '2026-12-21T00:00:00+09:00', ended: true })).toBe('24:00:00 (멈춤)');
  });

  it('상태 다시 읽기 주기: 배속 > 1이면 1초, 1배 · 기간 끝이면 10초', () => {
    expect(statusPollMs(1440, false)).toBe(1_000);
    expect(statusPollMs(2, false)).toBe(1_000);
    expect(statusPollMs(1, false)).toBe(10_000);
    expect(statusPollMs(1440, true)).toBe(10_000);
  });
});

describe('머리 배지', () => {
  const sim = { generation: 1, appliedAt: '2026-12-16T09:00:00+09:00', isDefault: true, speed: 1440, dayIndex: 2, days: 7, ended: false };

  it('배속 > 1이면 "×1440 · 3/7일째(수)" (요일은 서버의 오늘)', () => {
    expect(simBadgeText(sim, '20261216')).toBe('×1440 · 3/7일째(수)');
    expect(simBadgeText({ ...sim, speed: 60, dayIndex: 0, days: 1 }, '20261216')).toBe('×60 · 1/1일째(수)');
  });

  it('기간 끝이면 "기간 끝" (서버의 오늘이 기간 다음 날이어도)', () => {
    expect(simBadgeText({ ...sim, dayIndex: 6, ended: true }, '20261221')).toBe('기간 끝');
    expect(simBadgeText({ ...sim, speed: 1, days: 1, dayIndex: 0, ended: true }, '20261217')).toBe('기간 끝');
  });

  it('1배속(끝나지 않음) · 시뮬레이터 정보 없음은 배지 없음', () => {
    expect(simBadgeText({ ...sim, speed: 1 }, '20261216')).toBeNull();
    expect(simBadgeText(null, '20261216')).toBeNull();
    expect(simBadgeText(undefined, '20261216')).toBeNull();
  });
});

describe('머리 시계 문구', () => {
  const ms = (iso: string) => Date.parse(iso);
  it('YYYY-MM-DD HH:MM:SS (KST)', () => {
    expect(headerClockText(ms('2026-12-16T15:20:03+09:00'), false)).toBe('2026-12-16 15:20:03');
    expect(headerClockText(ms('2026-12-21T00:00:00+09:00'), false)).toBe('2026-12-21 00:00:00');
  });

  it('기간 끝에서 멈춘 시각(다음 날 0시)은 마지막 날 24:00:00으로', () => {
    expect(headerClockText(ms('2026-12-21T00:00:00+09:00'), true)).toBe('2026-12-20 24:00:00');
    expect(headerClockText(ms('2027-01-01T00:00:00+09:00'), true)).toBe('2026-12-31 24:00:00');
  });
});
