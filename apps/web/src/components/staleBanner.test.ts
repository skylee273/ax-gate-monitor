import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@ax/shared';
import { STALE_FORECAST_NOTE, staleBanner } from './staleBanner';

/** 화면 시각 15:49 KST (수집이 멈춰도 asOf는 계속 흘러간다) */
const AS_OF = '2026-12-14T15:49:00+09:00';

/** 띠가 읽는 항목만 채운 스냅샷 */
const snap = (collector: Partial<Snapshot['collector']> = {}): Pick<Snapshot, 'asOf' | 'collector'> => ({
  asOf: AS_OF,
  collector: { lastPollAt: '2026-12-14T06:48:40.000Z', lagSec: 20, stale: false, staleMin: 0, mode: 'gateway', error: null, billsTracked: 10, ...collector },
});

describe('staleBanner — 화면 상단의 수집 이상 띠', () => {
  it('수집이 정상이고 연결돼 있으면 띠가 없다', () => {
    expect(staleBanner(snap(), 'open')).toBeNull();
    expect(staleBanner(snap(), 'fixture')).toBeNull();
    expect(staleBanner(null, 'connecting')).toBeNull();
    // 수집이 한 번 실패했지만 아직 기준(주기의 3배)을 넘지 않았다
    expect(staleBanner(snap({ error: 'Gateway 503', lagSec: 120, staleMin: 2 }), 'open')).toBeNull();
  });

  it('수집 이상이면 멈춘 분과 수치의 기준 시각(마지막 성공 수집)을 적는다', () => {
    // 15:49에 7분(420초)째 → 마지막 성공은 15:42
    expect(staleBanner(snap({ stale: true, staleMin: 7, lagSec: 420, error: 'Gateway 503' }), 'open'))
      .toBe('데이터 수집이 7분째 멈춰 있습니다. 아래 수치는 15:42 기준입니다.');
    // 7분 59초째(479초): 분은 내림, 기준 시각은 15:49:00 − 479초 = 15:41:01 → 15:41
    expect(staleBanner(snap({ stale: true, staleMin: 7, lagSec: 479 }), 'open'))
      .toBe('데이터 수집이 7분째 멈춰 있습니다. 아래 수치는 15:41 기준입니다.');
  });

  it('한 번도 수집하지 못했으면 기준 시각을 지어내지 않는다', () => {
    expect(staleBanner(snap({ stale: true, staleMin: 0, lagSec: 0, lastPollAt: null, error: 'ECONNREFUSED' }), 'open'))
      .toBe('데이터 수집에 아직 한 번도 성공하지 못했습니다. 아래 수치는 현재 상황이 아닙니다.');
  });

  it('서버와 연결이 끊기면 마지막으로 받은 수치의 기준 시각을 적는다', () => {
    // 마지막 스냅샷 15:49:00, 수집 지연 20초 → 15:48:40 → 15:48
    expect(staleBanner(snap(), 'error')).toBe('서버와 연결이 끊겼습니다. 아래 수치는 15:48 기준입니다.');
    // 받은 스냅샷이 없으면 기준 시각이 없다
    expect(staleBanner(null, 'error')).toBe('서버와 연결이 끊겼습니다.');
  });

  it('연결도 끊기고 마지막 스냅샷도 수집 이상이었으면 연결 끊김을 알리고 기준 시각은 마지막 성공 수집이다', () => {
    expect(staleBanner(snap({ stale: true, staleMin: 7, lagSec: 420 }), 'error')).toBe('서버와 연결이 끊겼습니다. 아래 수치는 15:42 기준입니다.');
    expect(staleBanner(snap({ stale: true, staleMin: 0, lagSec: 0, lastPollAt: null }), 'error')).toBe('서버와 연결이 끊겼습니다.');
  });

  it('권고에 붙이는 문구', () => {
    expect(STALE_FORECAST_NOTE).toBe('수집 지연으로 예측이 정확하지 않을 수 있습니다');
  });
});
