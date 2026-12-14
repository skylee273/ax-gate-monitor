import { describe, expect, it } from 'vitest';
import { parseHash, toHash } from '../views/route.js';

describe('화면 전환용 해시', () => {
  it('화면과 파라미터 해석', () => {
    expect(parseHash('#/gate?g=T2')).toEqual({ view: 'gate', params: { g: 'T2' } });
    expect(parseHash('#/summary?d=20261214&x=1')).toEqual({ view: 'summary', params: { d: '20261214', x: '1' } });
    expect(parseHash('#/nextday')).toEqual({ view: 'nextday', params: {} });
  });
  it('비었거나 모르는 값은 monitor', () => {
    for (const h of ['', '#', '#/', '#/unknown', '#/unknown?g=T1E', '#gate-ish', '/??']) {
      expect(parseHash(h)).toEqual({ view: 'monitor', params: {} });
    }
  });
  it('맨 앞 #이 없어도 같다', () => {
    expect(parseHash('/gate?g=CON')).toEqual(parseHash('#/gate?g=CON'));
    expect(parseHash('/gate?g=CON')).toEqual({ view: 'gate', params: { g: 'CON' } });
  });
  it('해시 만들기', () => {
    expect(toHash('gate', { g: 'T1W' })).toBe('#/gate?g=T1W');
    expect(toHash('nextday')).toBe('#/nextday');
    expect(toHash('summary', {})).toBe('#/summary');
    expect(toHash('monitor')).toBe('#/monitor');
  });
  it('한글·공백·&가 왕복된다', () => {
    const params = { q: '인도장 동 & 서', memo: 'a=b?c#d', pct: '100%' };
    const h = toHash('gate', params);
    expect(h.startsWith('#/gate?')).toBe(true);
    expect(h).not.toContain(' ');
    expect(parseHash(h)).toEqual({ view: 'gate', params });
  });
  it('인코딩된 값을 푼다', () => {
    expect(parseHash('#/gate?g=%EB%8F%99&n=a%20b').params).toEqual({ g: '동', n: 'a b' });
  });
  it('같은 키는 마지막 값', () => expect(parseHash('#/gate?g=T1E&g=T2').params).toEqual({ g: 'T2' }));
  it('잘못된 인코딩에도 예외를 던지지 않는다', () => {
    expect(() => parseHash('#/gate?g=%E0%A4%A')).not.toThrow();
    expect(parseHash('#/gate?g=%E0%A4%A').view).toBe('gate');
  });
});
