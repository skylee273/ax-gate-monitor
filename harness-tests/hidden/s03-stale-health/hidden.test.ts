import { describe, expect, it } from 'vitest';
import { isStale } from '../health.js';

const NOW = Date.parse('2026-12-14T15:20:00+09:00');
const POLL = 60_000;

describe('수집 지연 판정', () => {
  it('한 번도 성공하지 못함', () => expect(isStale(null, NOW, POLL)).toEqual({ stale: true, staleMin: null }));
  it('방금 수집', () => expect(isStale(NOW, NOW, POLL)).toEqual({ stale: false, staleMin: 0 }));
  it('주기의 2배', () => expect(isStale(NOW - 2 * POLL, NOW, POLL)).toEqual({ stale: false, staleMin: 2 }));
  it('정확히 3배는 지연 아님', () => expect(isStale(NOW - 3 * POLL, NOW, POLL)).toEqual({ stale: false, staleMin: 3 }));
  it('3배를 1ms라도 넘으면 지연', () => expect(isStale(NOW - 3 * POLL - 1, NOW, POLL)).toEqual({ stale: true, staleMin: 3 }));
  it('분은 내림', () => expect(isStale(NOW - 7 * 60_000 - 59_000, NOW, POLL).staleMin).toBe(7));
  it('수집 주기가 다르면 기준도 달라진다', () => {
    expect(isStale(NOW - 25_000, NOW, 10_000).stale).toBe(false);
    expect(isStale(NOW - 31_000, NOW, 10_000)).toEqual({ stale: true, staleMin: 0 });
    expect(isStale(NOW - 10 * 60_000, NOW, 5 * 60_000).stale).toBe(false);
  });
  it('미래 시각은 지연 아님, 0분', () => expect(isStale(NOW + 5_000, NOW, POLL)).toEqual({ stale: false, staleMin: 0 }));
});
