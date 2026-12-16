import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, type SimConfig } from '@ax/shared';
import { bundleSum, changesOf, errorText, errorsFor, fromForm, toForm } from './simForm';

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
