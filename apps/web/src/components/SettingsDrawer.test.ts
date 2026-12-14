import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@ax/shared';
import { fromForm, toForm } from './SettingsDrawer';

const base: Settings = structuredClone(DEFAULT_SETTINGS);

describe('설정 폼 — 예측 항목', () => {
  it('toForm은 인도장 창구 · 목표 대기시간 · 선행시간을 문자열로 옮긴다', () => {
    const f = toForm(base);
    expect(f.gates.T1E).toEqual({ counters: '6', perCounterPerHour: '40' });
    expect(f.gates.CON).toEqual({ counters: '3', perCounterPerHour: '40' });
    expect(f.targetWaitMin).toBe('10');
    expect(f.leadMedianMin).toBe('100');
    expect(f.leadSpreadMin).toBe('30');
  });

  it('입력한 값이 저장할 설정에 들어간다 (서버 값을 그대로 되돌려 보내지 않는다)', () => {
    const f = toForm(base);
    f.gates.T1W = { counters: '7', perCounterPerHour: '35.5' };
    f.targetWaitMin = '15';
    f.leadMedianMin = '120';
    f.leadSpreadMin = '45';
    const s = fromForm(f, base);
    expect(typeof s).toBe('object');
    const out = s as Settings;
    expect(out.gates.T1W).toEqual({ counters: 7, perCounterPerHour: 35.5 });
    expect(out.gates.T1E).toEqual({ counters: 6, perCounterPerHour: 40 });
    expect(out.targetWaitMin).toBe(15);
    expect(out.pickupLead).toEqual({ medianMin: 120, spreadMin: 45 });
    // 기존 항목은 그대로
    expect(out.sla).toEqual(base.sla);
    expect(out.thresholds).toEqual(base.thresholds);
  });

  it('고치지 않고 저장하면 원래 설정과 같다', () => {
    expect(fromForm(toForm(base), base)).toEqual(base);
  });

  it('범위 경계값(서버 검증과 같음)은 통과한다', () => {
    const f = toForm(base);
    f.gates.T2 = { counters: '1', perCounterPerHour: '300' };
    f.gates.CON = { counters: '50', perCounterPerHour: '1' };
    f.targetWaitMin = '120';
    f.leadMedianMin = '10';
    f.leadSpreadMin = '300';
    expect(typeof fromForm(f, base)).toBe('object');
    f.targetWaitMin = '1';
    f.leadMedianMin = '600';
    f.leadSpreadMin = '1';
    expect(typeof fromForm(f, base)).toBe('object');
  });

  const bad: [string, (f: ReturnType<typeof toForm>) => void, string][] = [
    ['창구 수 0', (f) => { f.gates.T1E.counters = '0'; }, 'T1 인도장 동 창구 수'],
    ['창구 수 51', (f) => { f.gates.T1E.counters = '51'; }, 'T1 인도장 동 창구 수'],
    ['창구 수 소수', (f) => { f.gates.T2.counters = '2.5'; }, 'T2 인도장 창구 수'],
    ['창구 수 빈 칸', (f) => { f.gates.CON.counters = ''; }, '탑승동 인도장 창구 수'],
    ['처리 건수 0.5', (f) => { f.gates.T1W.perCounterPerHour = '0.5'; }, 'T1 인도장 서 창구당 시간당 처리 건수'],
    ['처리 건수 301', (f) => { f.gates.T1W.perCounterPerHour = '301'; }, 'T1 인도장 서 창구당 시간당 처리 건수'],
    ['처리 건수 글자', (f) => { f.gates.T1W.perCounterPerHour = 'abc'; }, 'T1 인도장 서 창구당 시간당 처리 건수'],
    ['목표 대기 0', (f) => { f.targetWaitMin = '0'; }, '고객 대기시간 목표'],
    ['목표 대기 121', (f) => { f.targetWaitMin = '121'; }, '고객 대기시간 목표'],
    ['중앙값 9', (f) => { f.leadMedianMin = '9'; }, '선행시간 중앙값'],
    ['중앙값 601', (f) => { f.leadMedianMin = '601'; }, '선행시간 중앙값'],
    ['퍼짐 0', (f) => { f.leadSpreadMin = '0'; }, '선행시간 퍼짐'],
    ['퍼짐 301', (f) => { f.leadSpreadMin = '301'; }, '선행시간 퍼짐'],
    ['퍼짐 빈 칸', (f) => { f.leadSpreadMin = ' '; }, '선행시간 퍼짐'],
  ];
  it.each(bad)('범위 밖이면 항목 이름이 든 오류 문구를 돌려준다: %s', (_name, mutate, label) => {
    const f = toForm(base);
    mutate(f);
    const r = fromForm(f, base);
    expect(typeof r).toBe('string');
    expect(r as string).toContain(label);
  });

  it('"기본값으로"에 쓰는 toForm(DEFAULT_SETTINGS)는 예측 항목도 기본값으로 되돌린다', () => {
    const changed: Settings = { ...base, gates: { ...base.gates, T1E: { counters: 9, perCounterPerHour: 55 } }, targetWaitMin: 20, pickupLead: { medianMin: 150, spreadMin: 60 } };
    const out = fromForm(toForm(DEFAULT_SETTINGS), changed) as Settings;
    expect(out.gates).toEqual(DEFAULT_SETTINGS.gates);
    expect(out.targetWaitMin).toBe(DEFAULT_SETTINGS.targetWaitMin);
    expect(out.pickupLead).toEqual(DEFAULT_SETTINGS.pickupLead);
  });
});
