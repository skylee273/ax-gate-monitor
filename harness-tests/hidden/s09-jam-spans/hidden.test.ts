import { describe, expect, it } from 'vitest';
import { jamSpans, levelMinutes } from '../summary.js';

const T0 = Date.parse('2026-12-14T13:00:00+09:00');
const STEP = 10 * 60_000;
const at = (i: number, level: 'ok' | 'warn' | 'jam', shiftMs = 0) => ({ t: T0 + i * STEP + shiftMs, level });

describe('정체 구간 집계', () => {
  it('이어진 정체는 한 구간', () => {
    const s = [at(0, 'ok'), at(1, 'jam'), at(2, 'jam'), at(3, 'jam'), at(4, 'warn')];
    expect(jamSpans(s, STEP)).toEqual([{ from: T0 + STEP, to: T0 + 4 * STEP, minutes: 30 }]);
  });
  it('정체가 아닌 표본이 끼면 끊긴다', () => {
    const s = [at(0, 'jam'), at(1, 'warn'), at(2, 'jam'), at(3, 'jam')];
    expect(jamSpans(s, STEP)).toEqual([
      { from: T0, to: T0 + STEP, minutes: 10 },
      { from: T0 + 2 * STEP, to: T0 + 4 * STEP, minutes: 20 },
    ]);
  });
  it('기록이 조금 밀려도(1.5배 이하) 이어진 것으로 본다', () => {
    const s = [at(0, 'jam'), at(1, 'jam', 4 * 60_000), at(2, 'jam', 4 * 60_000)];
    const r = jamSpans(s, STEP);
    expect(r).toHaveLength(1);
    expect(r[0].from).toBe(T0);
    expect(r[0].to).toBe(T0 + 2 * STEP + 4 * 60_000 + STEP);
    expect(r[0].minutes).toBe(34);
  });
  it('정확히 1.5배 간격은 이어지고, 그보다 벌어지면 다른 구간', () => {
    expect(jamSpans([{ t: T0, level: 'jam' }, { t: T0 + 15 * 60_000, level: 'jam' }], STEP)).toHaveLength(1);
    const r = jamSpans([{ t: T0, level: 'jam' }, { t: T0 + 15 * 60_000 + 1, level: 'jam' }], STEP);
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({ from: T0, to: T0 + STEP, minutes: 10 });
  });
  it('서버가 꺼져 있던 공백은 구간을 나눈다', () => {
    const s = [at(0, 'jam'), at(1, 'jam'), at(7, 'jam')];
    expect(jamSpans(s, STEP).map((x) => x.minutes)).toEqual([20, 10]);
  });
  it('입력 순서가 섞여도 같다', () => {
    const sorted = [at(0, 'ok'), at(1, 'jam'), at(2, 'jam'), at(3, 'ok'), at(4, 'jam')];
    const shuffled = [sorted[3], sorted[1], sorted[4], sorted[0], sorted[2]];
    expect(jamSpans(shuffled, STEP)).toEqual(jamSpans(sorted, STEP));
    expect(shuffled[0]).toBe(sorted[3]); // 입력 배열을 정렬해 바꾸지 않는다
  });
  it('같은 시각 중복은 나중 것 하나만', () => {
    const s = [at(0, 'jam'), at(1, 'jam'), at(1, 'ok'), at(2, 'jam')];
    expect(jamSpans(s, STEP).map((x) => x.minutes)).toEqual([10, 10]);
    expect(levelMinutes(s, STEP)).toEqual({ ok: 10, warn: 0, jam: 20 });
  });
  it('정체가 없으면 빈 목록, 표본이 없으면 0', () => {
    expect(jamSpans([at(0, 'ok'), at(1, 'warn')], STEP)).toEqual([]);
    expect(jamSpans([], STEP)).toEqual([]);
    expect(levelMinutes([], STEP)).toEqual({ ok: 0, warn: 0, jam: 0 });
  });
  it('상태별 누적 시간', () => {
    const s = [at(0, 'ok'), at(1, 'jam'), at(2, 'jam'), at(3, 'warn'), at(4, 'ok'), at(5, 'ok')];
    expect(levelMinutes(s, STEP)).toEqual({ ok: 30, warn: 10, jam: 20 });
    expect(levelMinutes(s, 5 * 60_000)).toEqual({ ok: 15, warn: 5, jam: 10 });
  });
});
