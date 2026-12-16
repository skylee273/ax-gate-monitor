import { describe, expect, it } from 'vitest';
import { parseDbTime } from '@ax/shared';
import { clockNow, nextTickDelayMs, pollIntervalMs, SIM_POLL_MIN_MS, SIM_STEP_MAX_MIN, simEndMs } from './simClock.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe('pollIntervalMs — 배속을 따르는 실제 수집 간격', () => {
  it('기본 상수: 한 번에 시뮬레이터 5분, 최소 250ms', () => {
    expect(SIM_STEP_MAX_MIN).toBe(5);
    expect(SIM_POLL_MIN_MS).toBe(250);
  });

  it('실제 Gateway(시뮬레이터 정보 없음)는 pollMs 그대로', () => {
    expect(pollIntervalMs(60_000, null)).toBe(60_000);
  });

  it('1배속: min(60초, 5분 ÷ 1 = 300초) = 60초 (지금과 같다)', () => {
    expect(pollIntervalMs(60_000, { speed: 1, ended: false })).toBe(60_000);
  });

  it('10배속: 5분 ÷ 10 = 30초', () => {
    expect(pollIntervalMs(60_000, { speed: 10, ended: false })).toBe(30_000);
  });

  it('60배속: 5분 ÷ 60 = 5초', () => {
    expect(pollIntervalMs(60_000, { speed: 60, ended: false })).toBe(5_000);
  });

  it('7배속: 300000 ÷ 7 = 42857.14… → 내림 42857ms', () => {
    expect(pollIntervalMs(60_000, { speed: 7, ended: false })).toBe(42_857);
  });

  it('1440배속: 300000 ÷ 1440 = 208.3ms → 최소 250ms', () => {
    expect(pollIntervalMs(60_000, { speed: 1440, ended: false })).toBe(250);
  });

  it('기간이 끝나 시각이 멈췄으면 pollMs', () => {
    expect(pollIntervalMs(60_000, { speed: 1440, ended: true })).toBe(60_000);
  });

  it('상수는 인자로 바꿀 수 있다: 최대 2분 · 최소 1초, 60배속 → 2분 ÷ 60 = 2초', () => {
    expect(pollIntervalMs(60_000, { speed: 60, ended: false }, { stepMaxMin: 2, minMs: 1_000 })).toBe(2_000);
    expect(pollIntervalMs(60_000, { speed: 1440, ended: false }, { stepMaxMin: 2, minMs: 1_000 })).toBe(1_000);
  });
});

describe('nextTickDelayMs — 다음 tick까지 기다릴 시간 (시작 기준)', () => {
  it('간격 250ms, tick 100ms → 150ms 뒤', () => expect(nextTickDelayMs(250, 100)).toBe(150));
  it('tick이 간격보다 오래 걸리면(400ms) 끝나자마자 (0)', () => expect(nextTickDelayMs(250, 400)).toBe(0));
});

describe('simEndMs — 기간 끝 (시작일 0시 + days일)', () => {
  it('days 1, 날 0 (20250301) → 20250302 0시', () => {
    expect(simEndMs({ day: '20250301', dayIndex: 0, days: 1 })).toBe(parseDbTime('20250302'));
  });
  it('days 7, 날 2 (20250303, 시작 20250301) → 20250308 0시', () => {
    expect(simEndMs({ day: '20250303', dayIndex: 2, days: 7 })).toBe(parseDbTime('20250308'));
  });
});

describe('clockNow — 수집 사이 시각 늘리기', () => {
  const asOf = parseDbTime('20250301152000'); // 15:20
  const at = 1_000_000;

  it('시뮬레이터 정보가 없으면(실제 Gateway) 1배: 1초 뒤 → 15:20:01', () => {
    expect(clockNow(asOf, at, at + 1_000, null)).toBe(asOf + 1_000);
  });

  it('60배속: 실제 1초 뒤 → 시뮬레이터 1분 뒤 15:21', () => {
    expect(clockNow(asOf, at, at + 1_000, { speed: 60, ended: false, endMs: asOf + DAY })).toBe(asOf + MIN);
  });

  it('1440배속: 실제 0.5초 뒤 → 12분 뒤 15:32', () => {
    expect(clockNow(asOf, at, at + 500, { speed: 1440, ended: false, endMs: asOf + DAY })).toBe(asOf + 12 * MIN);
  });

  it('기간 끝을 넘지 않는다: 끝 10초 전, 60배속, 실제 1초 뒤(+60초) → 끝', () => {
    const end = asOf + 10_000;
    expect(clockNow(asOf, at, at + 1_000, { speed: 60, ended: false, endMs: end })).toBe(end);
  });

  it('기간이 끝났으면 멈춘다', () => {
    expect(clockNow(asOf, at, at + 5_000, { speed: 60, ended: true, endMs: asOf })).toBe(asOf);
  });

  it('서버 시계가 뒤로 가도 asOf보다 이르지 않다', () => {
    expect(clockNow(asOf, at, at - 1_000, { speed: 60, ended: false, endMs: asOf + DAY })).toBe(asOf);
  });
});
