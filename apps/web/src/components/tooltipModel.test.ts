import { describe, expect, it } from 'vitest';
import { tipBar, tooltipModel } from './tooltipModel';

describe('tipBar — 기준선이 그려진 작은 막대 (비율 → 채움 % · 기준선 %)', () => {
  it('비율 1.2: 눈금 = max(1.2, 1) × 1.25 = 1.5 → 채움 80%, 기준선 66.7%', () => {
    expect(tipBar(1.2)).toEqual({ fill: 80, base: 66.7 });
  });
  it('비율 0.5: 눈금 = 1 × 1.25 = 1.25 → 채움 40%, 기준선 80%', () => {
    expect(tipBar(0.5)).toEqual({ fill: 40, base: 80 });
  });
  it('비율 0 → 채움 0, 기준선 80% · 음수는 0으로', () => {
    expect(tipBar(0)).toEqual({ fill: 0, base: 80 });
    expect(tipBar(-1)).toEqual({ fill: 0, base: 80 });
  });
  it('비율 없음 · 무한 → 막대 없음', () => {
    expect(tipBar(null)).toBeNull();
    expect(tipBar(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('tooltipModel — 값 · 기준 대비 % · 등급 점 · 막대 · 추정', () => {
  it('지도 마커: 평균 체류 72분, SLA 60분, 서버 비율 1.2 → "72분" · "SLA 60분 대비 120%"', () => {
    const m = tooltipModel({ title: 'T1 인도장 동', value: 72, unit: '분', base: { label: 'SLA', value: 60 }, ratio: 1.2, level: 'warn' });
    expect(m).toEqual({
      title: 'T1 인도장 동', value: '72분', vs: 'SLA 60분 대비 120%', bar: { fill: 80, base: 66.7 }, level: 'warn', estimate: false, notes: [],
    });
  });
  it('비율을 안 주면 값 ÷ 기준: 예상 대기 15분 / 목표 10분 = 150% (눈금 1.875 → 채움 80%, 기준선 53.3%), 추정', () => {
    const m = tooltipModel({ title: '14:30 예상 대기', value: 15, unit: '분', base: { label: '목표 대기', value: 10 }, level: 'jam', estimate: true, notes: ['대기 30건 ÷ 분당 2건'] });
    expect(m.vs).toBe('목표 대기 10분 대비 150%');
    expect(m.bar).toEqual({ fill: 80, base: 53.3 });
    expect(m.estimate).toBe(true);
    expect(m.notes).toEqual(['대기 30건 ÷ 분당 2건']);
  });
  it('기준이 0이면 비율을 내지 않는다 (막대 없음, vs는 기준값만)', () => {
    const m = tooltipModel({ title: '필요 창구', value: 3, unit: '개', base: { label: '현재 창구', value: 0 } });
    expect(m.vs).toBe('현재 창구 0개 · 대비 —');
    expect(m.bar).toBeNull();
  });
  it('값 없이 비율만(히트맵 칸): 값 = "SLA 대비 135%", vs 없음, 막대는 비율로', () => {
    const m = tooltipModel({ title: '인도장 대기 · 14시', ratio: 1.35, base: { label: 'SLA', value: null }, level: 'jam', estimate: true });
    expect(m.value).toBe('SLA 대비 135%');
    expect(m.vs).toBeNull();
    expect(m.bar).toEqual({ fill: 80, base: 59.3 });
  });
  it('값이 없으면 "자료 없음", 막대 없음', () => {
    const m = tooltipModel({ title: 'x', value: null, unit: '분', base: { label: 'SLA', value: 60 } });
    expect(m.value).toBe('자료 없음');
    expect(m.bar).toBeNull();
    expect(m.vs).toBeNull();
  });
  it('format을 주면 값 · 기준 모두 그 형식 (소수 첫째 자리 건수)', () => {
    const m = tooltipModel({ title: 'x', value: 12.34, unit: '건', base: { label: '평시', value: 10 }, format: (n) => n.toFixed(1) });
    expect(m.value).toBe('12.3건');
    expect(m.vs).toBe('평시 10.0건 대비 123%');
  });
});
