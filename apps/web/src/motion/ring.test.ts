import { describe, expect, it } from 'vitest';
import { levelChange } from './change';
import { nextRing, ringClass, type RingState } from './ring';

const s0: RingState = { on: false, gen: 0 };

describe('nextRing — 마커 등급이 나빠진 순간 고리 한 번', () => {
  it('원활 → 주의(나빠짐): 고리 켬, 차례 1', () => {
    expect(nextRing(s0, levelChange('ok', 'warn'), false)).toEqual({ on: true, gen: 1 });
  });
  it('주의 → 정체(나빠짐): 고리 켬', () => {
    expect(nextRing(s0, levelChange('warn', 'jam'), false)).toEqual({ on: true, gen: 1 });
  });
  it('정체 → 주의(좋아짐): 고리 없음 (색 전환만)', () => {
    expect(nextRing(s0, levelChange('jam', 'warn'), false)).toBe(s0);
  });
  it('처음 등급(이전 없음)이 정체여도 고리 없음 — 첫 화면은 빛나지 않는다', () => {
    expect(nextRing(s0, levelChange(null, 'jam'), false)).toBe(s0);
  });
  it('정체 → 정체(같음): 고리 없음 — 계속 맥박치지 않는다', () => {
    expect(nextRing(s0, levelChange('jam', 'jam'), false)).toBe(s0);
  });
  it('고리 중 또 나빠지면 쌓지 않고 다시 시작: 차례 2 → 3', () => {
    expect(nextRing({ on: true, gen: 2 }, 'worse', false)).toEqual({ on: true, gen: 3 });
  });
  it('움직임 줄이기 중에는 나빠져도 고리 없음 (색 전환만)', () => {
    expect(nextRing(s0, 'worse', true)).toBe(s0);
  });
});

describe('ringClass', () => {
  it('꺼져 있으면 빈 문자열, 켜져 있으면 차례 홀짝으로 ring-a · ring-b', () => {
    expect(ringClass({ on: false, gen: 3 })).toBe('');
    expect(ringClass({ on: true, gen: 1 })).toBe('ring-worse ring-a');
    expect(ringClass({ on: true, gen: 2 })).toBe('ring-worse ring-b');
  });
});
