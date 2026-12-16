import { describe, expect, it } from 'vitest';
import { easeOut, retarget, tweenAt, tweenDone } from './tween';

describe('easeOut — 감속 곡선 1 − (1 − t)³', () => {
  it('t = 0 → 0, 0.5 → 0.875, 1 → 1, 범위 밖은 0 · 1로 자름', () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(0.5)).toBe(0.875); // 1 − 0.5³ = 1 − 0.125
    expect(easeOut(1)).toBe(1);
    expect(easeOut(-0.2)).toBe(0);
    expect(easeOut(1.3)).toBe(1);
  });
});

describe('tweenAt — 숫자 굴리기의 지금 값', () => {
  const tw = { from: 0, to: 100, start: 1000, dur: 400 };
  it('시작 전 · 시작 순간은 출발값 0', () => {
    expect(tweenAt(tw, 900)).toBe(0);
    expect(tweenAt(tw, 1000)).toBe(0);
  });
  it('절반(200ms) 지점: 0 + 100 × 0.875 = 87.5', () => {
    expect(tweenAt(tw, 1200)).toBe(87.5);
  });
  it('끝(400ms) 이후는 목표 100', () => {
    expect(tweenAt(tw, 1400)).toBe(100);
    expect(tweenAt(tw, 5000)).toBe(100);
    expect(tweenDone(tw, 1400)).toBe(true);
    expect(tweenDone(tw, 1399)).toBe(false);
  });
  it('내려가는 값도 같음: 40 → 20, 절반 지점 = 40 − 20 × 0.875 = 22.5', () => {
    expect(tweenAt({ from: 40, to: 20, start: 0, dur: 400 }, 200)).toBe(22.5);
  });
});

describe('retarget — 새 값이 오면 지금 보이는 값에서 이어 간다 (처음부터 다시 굴리지 않음)', () => {
  it('처음 값(진행 중인 굴리기 없음)은 굴리지 않고 바로 보인다', () => {
    const t = retarget(null, 42, 1000, 400);
    expect(t).toEqual({ from: 42, to: 42, start: 1000, dur: 400 });
    expect(tweenAt(t, 1000)).toBe(42);
  });
  it('0 → 100을 굴리는 중 1200ms(87.5)에 새 목표 50: 87.5에서 출발, 200ms 뒤 87.5 − 37.5 × 0.875 = 54.6875', () => {
    const a = { from: 0, to: 100, start: 1000, dur: 400 };
    const b = retarget(a, 50, 1200, 400);
    expect(b).toEqual({ from: 87.5, to: 50, start: 1200, dur: 400 });
    expect(tweenAt(b, 1400)).toBe(54.6875);
    expect(tweenAt(b, 1600)).toBe(50);
  });
  it('끝난 굴리기에서 새 목표: 직전 목표에서 출발', () => {
    const a = { from: 0, to: 100, start: 0, dur: 400 };
    expect(retarget(a, 120, 2000, 400)).toEqual({ from: 100, to: 120, start: 2000, dur: 400 });
  });
  it('지속 0(움직임 줄이기)은 바로 새 값', () => {
    const a = { from: 0, to: 100, start: 1000, dur: 400 };
    const b = retarget(a, 50, 1200, 0);
    expect(tweenAt(b, 1200)).toBe(50);
    expect(tweenDone(b, 1200)).toBe(true);
  });
});
