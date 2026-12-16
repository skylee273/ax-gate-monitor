import { describe, expect, it } from 'vitest';
import { cellTone, presenceTone, shortTone, toneClass } from './tone';

const T = { warn: 1.1, jam: 1.4 };

describe('cellTone — 비율(SLA 대비 등)을 설정 경계로 칸 색 고르기', () => {
  it('경계 1.1/1.4: 0.8 → none (원활 칸은 흑백)', () => {
    expect(cellTone(0.8, T)).toBe('none');
  });
  it('경계와 같은 1.1은 아직 주의가 아니다 (levelOf와 같이 "초과"부터) → none', () => {
    expect(cellTone(1.1, T)).toBe('none');
  });
  it('1.25 (125%) → warn', () => {
    expect(cellTone(1.25, T)).toBe('warn');
  });
  it('정체 경계와 같은 1.4 → warn (초과부터 정체)', () => {
    expect(cellTone(1.4, T)).toBe('warn');
  });
  it('1.52 (152%) → crit', () => {
    expect(cellTone(1.52, T)).toBe('crit');
  });
  it('경계를 설정에서 받는다: 경계 1.2/2.0이면 1.5 → warn, 2.1 → crit, 1.15 → none', () => {
    const t = { warn: 1.2, jam: 2.0 };
    expect(cellTone(1.5, t)).toBe('warn');
    expect(cellTone(2.1, t)).toBe('crit');
    expect(cellTone(1.15, t)).toBe('none');
  });
  it('값이 없거나 숫자가 아니면 none (null · undefined · NaN · Infinity)', () => {
    expect(cellTone(null, T)).toBe('none');
    expect(cellTone(undefined, T)).toBe('none');
    expect(cellTone(Number.NaN, T)).toBe('none');
    expect(cellTone(Number.POSITIVE_INFINITY, T)).toBe('none');
  });
});

describe('cellTone — 이미 정해진 등급(Level)을 칸 색으로', () => {
  it('ok → none, warn → warn, jam → crit', () => {
    expect(cellTone('ok', T)).toBe('none');
    expect(cellTone('warn', T)).toBe('warn');
    expect(cellTone('jam', T)).toBe('crit');
  });
});

describe('presenceTone — 0보다 크면 정한 색 (주의 시간 · 정체 시간 칸)', () => {
  it('주의 시간 30분 → warn, 0분 → none', () => {
    expect(presenceTone(30, 'warn')).toBe('warn');
    expect(presenceTone(0, 'warn')).toBe('none');
  });
  it('정체 시간 10분 → crit, 음수 · NaN → none', () => {
    expect(presenceTone(10, 'crit')).toBe('crit');
    expect(presenceTone(-5, 'crit')).toBe('none');
    expect(presenceTone(Number.NaN, 'crit')).toBe('none');
  });
});

describe('shortTone — 필요 · 권고 창구가 지금 창구보다 많으면 주의', () => {
  it('필요 7개 · 현재 6개 → warn', () => {
    expect(shortTone(7, 6)).toBe('warn');
  });
  it('필요 6개 · 현재 6개 → none (같으면 부족 아님)', () => {
    expect(shortTone(6, 6)).toBe('none');
  });
  it('필요 3개 · 현재 4개 → none', () => {
    expect(shortTone(3, 4)).toBe('none');
  });
});

describe('toneClass — 칸 클래스', () => {
  it('none → null, warn → tone-warn, crit → tone-crit', () => {
    expect(toneClass('none')).toBeNull();
    expect(toneClass('warn')).toBe('tone-warn');
    expect(toneClass('crit')).toBe('tone-crit');
  });
});
