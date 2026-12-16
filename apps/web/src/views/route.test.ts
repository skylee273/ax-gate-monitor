import { describe, expect, it } from 'vitest';
import { VIEWS, parseHash, tabsFor, toHash, type ViewId } from './route';

describe('화면 목록', () => {
  it('관제 · 인도장 예측 · 다음 날 계획 · 일일 요약 · 원패킹 분석 · 흐름 분석 순서다', () => {
    expect(VIEWS).toEqual([
      { id: 'monitor', label: '관제' },
      { id: 'gate', label: '인도장 예측' },
      { id: 'nextday', label: '다음 날 계획' },
      { id: 'summary', label: '일일 요약' },
      { id: 'onepack', label: '원패킹 분석' },
      { id: 'flow', label: '흐름 분석' },
    ]);
  });
});

describe('parseHash', () => {
  it('화면과 매개변수를 읽는다', () => {
    expect(parseHash('#/gate?g=T1E')).toEqual({ view: 'gate', params: { g: 'T1E' } });
    expect(parseHash('#/nextday')).toEqual({ view: 'nextday', params: {} });
    expect(parseHash('#/onepack?date=20261214')).toEqual({ view: 'onepack', params: { date: '20261214' } });
    expect(parseHash('#/flow?date=20261213')).toEqual({ view: 'flow', params: { date: '20261213' } });
    expect(parseHash('#/summary?d=2026-12-14&x=1')).toEqual({ view: 'summary', params: { d: '2026-12-14', x: '1' } });
  });

  it('# · / 가 빠지거나 끝에 / 가 붙어도 읽는다', () => {
    expect(parseHash('#gate?g=T2')).toEqual({ view: 'gate', params: { g: 'T2' } });
    expect(parseHash('/gate')).toEqual({ view: 'gate', params: {} });
    expect(parseHash('#/gate/')).toEqual({ view: 'gate', params: {} });
  });

  it('빈 해시는 monitor', () => {
    for (const h of ['', '#', '#/', '#/monitor']) expect(parseHash(h)).toEqual({ view: 'monitor', params: {} });
  });

  it('모르는 화면이면 monitor이고 매개변수는 버린다', () => {
    expect(parseHash('#/nope')).toEqual({ view: 'monitor', params: {} });
    expect(parseHash('#/nope?g=T1E')).toEqual({ view: 'monitor', params: {} });
    expect(parseHash('#/GATE')).toEqual({ view: 'monitor', params: {} });
    expect(parseHash('#/gate/extra')).toEqual({ view: 'monitor', params: {} });
    expect(parseHash('#/toString')).toEqual({ view: 'monitor', params: {} });
  });

  it('인코딩된 값을 풀어 읽는다', () => {
    expect(parseHash('#/gate?g=T1%20E&q=%EC%9D%B8%EB%8F%84')).toEqual({ view: 'gate', params: { g: 'T1 E', q: '인도' } });
  });
});

describe('탭에 없는 화면', () => {
  it('받는 자료 화면은 주소로 들어갈 수 있지만 탭 목록에는 없다', () => {
    expect(parseHash('#/data')).toEqual({ view: 'data', params: {} });
    expect(VIEWS.some((v) => v.id === 'data')).toBe(false);
  });
});

describe('더미 데이터 탭', () => {
  it('시뮬레이터(mock)로 돌 때만 탭 끝에 "더미 데이터"가 보인다', () => {
    expect(tabsFor('mock')).toEqual([...VIEWS, { id: 'sim', label: '더미 데이터' }]);
    expect(tabsFor('gateway')).toEqual(VIEWS);
    expect(tabsFor(null)).toEqual(VIEWS);
    expect(tabsFor(undefined)).toEqual(VIEWS);
  });

  it('주소로는 모드와 상관없이 들어갈 수 있다 (화면이 안내한다)', () => {
    expect(parseHash('#/sim')).toEqual({ view: 'sim', params: {} });
    expect(parseHash(toHash('sim'))).toEqual({ view: 'sim', params: {} });
  });
});

describe('toHash', () => {
  it('매개변수가 없으면 화면만 적는다', () => {
    expect(toHash('monitor')).toBe('#/monitor');
    expect(toHash('gate')).toBe('#/gate');
    expect(toHash('gate', {})).toBe('#/gate');
  });

  it('매개변수를 쿼리로 붙인다', () => {
    expect(toHash('gate', { g: 'T1E' })).toBe('#/gate?g=T1E');
    expect(toHash('summary', { d: '2026-12-14', x: '1' })).toBe('#/summary?d=2026-12-14&x=1');
  });
});

describe('왕복', () => {
  const cases: [ViewId, Record<string, string>][] = [
    ['monitor', {}],
    ['gate', { g: 'T1E' }],
    ['gate', { g: 'T1 E&x=1', q: '인도장?#/' }],
    ['nextday', { g: 'CON', print: '' }],
    ['summary', { d: '2026-12-14' }],
  ];
  it.each(cases)('%s %j', (view, params) => {
    expect(parseHash(toHash(view, params))).toEqual({ view, params });
  });

  it('모든 화면이 왕복된다', () => {
    for (const v of VIEWS) expect(parseHash(toHash(v.id)).view).toBe(v.id);
  });
});
