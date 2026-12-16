import { describe, expect, it } from 'vitest';
import { isReduced, readReduceToggle, REDUCE_MOTION_KEY, writeReduceToggle } from './reduceMotion';

const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };

describe('움직임 줄이기 — OS 설정 OR 서랍 토글', () => {
  it('저장 키는 ax.reduceMotion', () => {
    expect(REDUCE_MOTION_KEY).toBe('ax.reduceMotion');
  });
  it('OS 꺼짐 · 토글 꺼짐만 움직임을 보인다', () => {
    expect(isReduced(false, false)).toBe(false);
    expect(isReduced(true, false)).toBe(true);
    expect(isReduced(false, true)).toBe(true);
    expect(isReduced(true, true)).toBe(true);
  });
  it('토글 쓰기 · 읽기: 켜면 "1", 끄면 지움', () => {
    const s = memStorage();
    expect(readReduceToggle(s)).toBe(false);
    writeReduceToggle(true, s);
    expect(s.m.get('ax.reduceMotion')).toBe('1');
    expect(readReduceToggle(s)).toBe(true);
    writeReduceToggle(false, s);
    expect(s.m.has('ax.reduceMotion')).toBe(false);
    expect(readReduceToggle(s)).toBe(false);
  });
  it('"1"이 아닌 값은 꺼짐으로 본다', () => {
    const s = memStorage();
    s.setItem(REDUCE_MOTION_KEY, 'true');
    expect(readReduceToggle(s)).toBe(false);
  });
  it('저장소가 없거나 막혀 있으면 꺼짐, 쓰기는 조용히 넘어감', () => {
    expect(readReduceToggle(null)).toBe(false);
    expect(readReduceToggle(broken)).toBe(false);
    expect(() => writeReduceToggle(true, broken)).not.toThrow();
  });
});
