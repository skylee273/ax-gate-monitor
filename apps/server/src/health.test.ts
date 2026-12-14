import { describe, expect, it } from 'vitest';
import { isStale, STALE_POLL_MULTIPLE } from './health.js';

const MIN = 60_000;
/** 2026-12-14 15:49 KST */
const NOW = Date.parse('2026-12-14T15:49:00+09:00');
/** 수집 주기 60초 → 기준은 3배인 180초 */
const POLL = 60_000;

describe('isStale — 수집 이상 판정', () => {
  it('기준은 수집 주기의 3배다', () => {
    expect(STALE_POLL_MULTIPLE).toBe(3);
  });

  it('한 번도 성공하지 못했으면 이상이고, 멈춘 시간은 잴 수 없어 0분이다', () => {
    expect(isStale(null, NOW, POLL)).toEqual({ stale: true, staleMin: 0 });
  });

  it('방금 성공했으면 정상이다', () => {
    expect(isStale(NOW, NOW, POLL)).toEqual({ stale: false, staleMin: 0 });
    // 20초 전
    expect(isStale(NOW - 20_000, NOW, POLL)).toEqual({ stale: false, staleMin: 0 });
  });

  it('주기의 2배(120초 전)면 정상이다', () => {
    // 120초 ≤ 180초 → 정상, 120초 = 2분
    expect(isStale(NOW - 2 * POLL, NOW, POLL)).toEqual({ stale: false, staleMin: 2 });
  });

  it('주기의 딱 3배(180초 전)까지는 정상이고, 그보다 오래되면 이상이다', () => {
    expect(isStale(NOW - 3 * POLL, NOW, POLL)).toEqual({ stale: false, staleMin: 3 });
    expect(isStale(NOW - 3 * POLL - 1, NOW, POLL)).toEqual({ stale: true, staleMin: 3 });
  });

  it('15:42에 마지막으로 성공하고 지금이 15:49면 7분째 이상이다', () => {
    // 7분 = 420초 > 180초. 7분 59초까지는 7분으로 적는다 (내림)
    expect(isStale(NOW - 7 * MIN, NOW, POLL)).toEqual({ stale: true, staleMin: 7 });
    expect(isStale(NOW - 7 * MIN - 59_000, NOW, POLL)).toEqual({ stale: true, staleMin: 7 });
  });

  it('수집 주기가 길면 기준도 길어진다 (주기 5분 → 15분)', () => {
    expect(isStale(NOW - 14 * MIN, NOW, 5 * MIN)).toEqual({ stale: false, staleMin: 14 });
    expect(isStale(NOW - 16 * MIN, NOW, 5 * MIN)).toEqual({ stale: true, staleMin: 16 });
  });

  it('시계가 어긋나 마지막 성공이 지금보다 뒤여도 음수를 내지 않는다', () => {
    expect(isStale(NOW + 5_000, NOW, POLL)).toEqual({ stale: false, staleMin: 0 });
  });
});
