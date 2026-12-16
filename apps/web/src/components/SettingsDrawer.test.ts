import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@ax/shared';
import { fromForm, leadShapeText, toForm } from './SettingsDrawer';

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

describe('설정 폼 — 기존 항목 범위는 서버 검증(SETTINGS_RANGE)과 같다', () => {
  it('경계값은 통과한다: SLA 1 · 600분, 경계 50 · 500%, VOC 배지 1 · 100건, 급증 배수 1 · 20배, 출국 임박 15 · 480분', () => {
    const f = toForm(base);
    f.sla.gCon = '1';
    f.warn = '50';
    f.jam = '500';
    f.vocBadgeMin = '1';
    f.vocSpikeRatio = '1';
    f.riskWindowMin = '15';
    const lo = fromForm(f, base) as Settings;
    expect(typeof lo).toBe('object');
    expect(lo.sla.gCon).toBe(1);
    expect(lo.thresholds).toEqual({ warn: 0.5, jam: 5 });
    expect(lo.vocBadgeMin).toBe(1);
    expect(lo.vocSpikeRatio).toBe(1);
    expect(lo.riskWindowMin).toBe(15);
    const g = toForm(base);
    g.sla.gCon = '600';
    g.vocBadgeMin = '100';
    g.vocSpikeRatio = '20';
    g.riskWindowMin = '480';
    const hi = fromForm(g, base) as Settings;
    expect(hi.sla.gCon).toBe(600);
    expect(hi.vocBadgeMin).toBe(100);
    expect(hi.vocSpikeRatio).toBe(20);
    expect(hi.riskWindowMin).toBe(480);
  });

  // 예전 화면 검사는 통과시켰지만 서버가 거절하던 값들
  const bad: [string, (f: ReturnType<typeof toForm>) => void, string][] = [
    ['SLA 601 (예전 화면 상한 1440)', (f) => { f.sla.gCon = '601'; }, '1~600분'],
    ['SLA 1440', (f) => { f.sla.gCon = '1440'; }, '1~600분'],
    ['SLA 0.6 (반올림하면 1이지만 1 미만)', (f) => { f.sla.gCon = '0.6'; }, '1~600분'],
    ['SLA 빈 칸', (f) => { f.sla.gCon = ''; }, 'SLA'],
    ['주의 49%', (f) => { f.warn = '49'; }, '50~500%'],
    ['정체 501%', (f) => { f.jam = '501'; }, '50~500%'],
    ['주의 빈 칸', (f) => { f.warn = ''; }, '50~500%'],
    ['주의 ≥ 정체', (f) => { f.warn = '140'; f.jam = '140'; }, '주의 기준은 정체 기준보다'],
    ['VOC 배지 0', (f) => { f.vocBadgeMin = '0'; }, '1~100'],
    ['VOC 배지 101', (f) => { f.vocBadgeMin = '101'; }, '1~100'],
    ['VOC 배지 소수', (f) => { f.vocBadgeMin = '2.5'; }, '1~100'],
    ['급증 배수 0.9', (f) => { f.vocSpikeRatio = '0.9'; }, '1~20'],
    ['급증 배수 21', (f) => { f.vocSpikeRatio = '21'; }, '1~20'],
    ['출국 임박 10 (예전 화면 하한)', (f) => { f.riskWindowMin = '10'; }, '15~480분'],
    ['출국 임박 14', (f) => { f.riskWindowMin = '14'; }, '15~480분'],
    ['출국 임박 720 (예전 화면 상한)', (f) => { f.riskWindowMin = '720'; }, '15~480분'],
    ['출국 임박 소수', (f) => { f.riskWindowMin = '30.5'; }, '15~480분'],
  ];
  it.each(bad)('범위 밖이면 범위가 든 오류 문구를 돌려준다: %s', (_name, mutate, text) => {
    const f = toForm(base);
    mutate(f);
    const r = fromForm(f, base);
    expect(typeof r).toBe('string');
    expect(r as string).toContain(text);
  });
});

describe('leadShapeText — 선행시간 기본 분포 설명 (결정 #34)', () => {
  it('꼭짓점 N분 전, N − 2×퍼짐 ~ N + 2×퍼짐분 전 삼각 분포', () => {
    // 100 − 2×30 = 40, 100 + 2×30 = 160
    expect(leadShapeText('100', '30')).toBe('꼭짓점 100분 전, 40~160분 전 삼각 분포');
    // 120 ± 2×12.5 = 95~145
    expect(leadShapeText('120', '12.5')).toBe('꼭짓점 120분 전, 95~145분 전 삼각 분포');
  });
  it('0분 아래로 내려가면 0분에서 자른다 (서버 pickup.ts도 잘라 낸다)', () => {
    // 50 − 60 = −10 → 0, 50 + 60 = 110
    expect(leadShapeText('50', '30')).toBe('꼭짓점 50분 전, 0~110분 전 삼각 분포 (0분 아래는 잘라 냄)');
  });
  it('숫자가 아니면 null', () => {
    expect(leadShapeText('', '30')).toBeNull();
    expect(leadShapeText('100', 'abc')).toBeNull();
  });
});
