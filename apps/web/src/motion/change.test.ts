import { describe, expect, it } from 'vitest';
import { changeOf, flashClass, levelChange, nextFlash } from './change';

describe('changeOf — 숫자가 바뀐 방향 (나빠짐 · 좋아짐)', () => {
  it('대기 12분 → 15분, 늘면 나쁨(higherWorse) → worse', () => {
    expect(changeOf(12, 15, 'higherWorse')).toBe('worse');
  });
  it('대기 15분 → 12분, higherWorse → better', () => {
    expect(changeOf(15, 12, 'higherWorse')).toBe('better');
  });
  it('적중률 0.6 → 0.7, 늘면 좋음(higherBetter) → better', () => {
    expect(changeOf(0.6, 0.7, 'higherBetter')).toBe('better');
  });
  it('적중률 0.7 → 0.6, higherBetter → worse', () => {
    expect(changeOf(0.7, 0.6, 'higherBetter')).toBe('worse');
  });
  it('5 → 5는 방향과 관계없이 same', () => {
    expect(changeOf(5, 5, 'higherWorse')).toBe('same');
    expect(changeOf(5, 5, 'higherBetter')).toBe('same');
    expect(changeOf(5, 5, 'neutral')).toBe('same');
  });
  it('neutral(상관 r 등): 바뀌면 방향 없이 better(회색으로 빛남, 주황은 나빠짐에만)', () => {
    expect(changeOf(0.3, 0.5, 'neutral')).toBe('better');
    expect(changeOf(0.5, 0.3, 'neutral')).toBe('better');
  });
  it('처음 값(prev null) · 값 없어짐(next null) · 둘 다 null → none (빛나지 않음)', () => {
    expect(changeOf(null, 15, 'higherWorse')).toBe('none');
    expect(changeOf(15, null, 'higherWorse')).toBe('none');
    expect(changeOf(null, null, 'higherBetter')).toBe('none');
  });
  it('숫자가 아닌 값(NaN · Infinity)이 끼면 none', () => {
    expect(changeOf(Number.NaN, 3, 'higherWorse')).toBe('none');
    expect(changeOf(3, Number.POSITIVE_INFINITY, 'higherWorse')).toBe('none');
  });
  it('0 → 1도 바뀐 것이다 (0을 값 없음으로 보지 않음): 체류 빌 0 → 1, higherWorse → worse', () => {
    expect(changeOf(0, 1, 'higherWorse')).toBe('worse');
  });
});

describe('levelChange — 등급 순서 원활 < 주의 < 정체', () => {
  it('원활 → 주의, 주의 → 정체, 원활 → 정체는 worse', () => {
    expect(levelChange('ok', 'warn')).toBe('worse');
    expect(levelChange('warn', 'jam')).toBe('worse');
    expect(levelChange('ok', 'jam')).toBe('worse');
  });
  it('정체 → 주의, 주의 → 원활, 정체 → 원활은 better', () => {
    expect(levelChange('jam', 'warn')).toBe('better');
    expect(levelChange('warn', 'ok')).toBe('better');
    expect(levelChange('jam', 'ok')).toBe('better');
  });
  it('같은 등급은 same', () => {
    expect(levelChange('jam', 'jam')).toBe('same');
    expect(levelChange('ok', 'ok')).toBe('same');
  });
  it('처음 등급(prev null)은 none', () => {
    expect(levelChange(null, 'jam')).toBe('none');
  });
});

describe('flashClass · nextFlash — 하이라이트 클래스 (쌓지 않고 다시 시작)', () => {
  it('worse → flash-worse, better → flash-better, same · none → 없음', () => {
    expect(flashClass('worse')).toBe('flash-worse');
    expect(flashClass('better')).toBe('flash-better');
    expect(flashClass('same')).toBeNull();
    expect(flashClass('none')).toBeNull();
  });
  it('처음 빛남: 꺼진 상태 + worse → flash-worse, 차례 0', () => {
    expect(nextFlash({ cls: null, gen: 0 }, 'worse')).toEqual({ cls: 'flash-worse', gen: 1 });
  });
  it('빛나는 중 새 변화: 클래스는 하나만 (나빠짐 → 좋아짐이면 flash-better로 바뀜), 차례만 +1', () => {
    expect(nextFlash({ cls: 'flash-worse', gen: 1 }, 'better')).toEqual({ cls: 'flash-better', gen: 2 });
    expect(nextFlash({ cls: 'flash-worse', gen: 2 }, 'worse')).toEqual({ cls: 'flash-worse', gen: 3 });
  });
  it('same · none은 상태를 그대로 둔다 (진행 중인 빛남을 끊지 않음)', () => {
    const s = { cls: 'flash-worse' as const, gen: 4 };
    expect(nextFlash(s, 'same')).toBe(s);
    expect(nextFlash(s, 'none')).toBe(s);
  });
});
