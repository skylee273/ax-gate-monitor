import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@ax/shared';
import { clockAnchorOf, clockNow } from './clock';

const SEC = 1000;
const MIN = 60 * SEC;
/** 받은 실제 시각 (브라우저 시계) */
const AT = Date.parse('2026-12-16T12:00:00+09:00');

type Sim = NonNullable<Snapshot['collector']['sim']>;
const snapOf = (asOf: string, mode: 'mock' | 'gateway', sim: Sim | null | undefined): Pick<Snapshot, 'asOf'> & { collector: Pick<Snapshot['collector'], 'mode' | 'sim'> } => ({
  asOf, collector: { mode, sim },
});
const sim = (o: Partial<Sim> = {}): Sim => ({ generation: 1, appliedAt: '2026-12-16T09:00:00+09:00', isDefault: true, speed: 1440, dayIndex: 2, days: 7, ended: false, ...o });

describe('화면 시계 — 스냅샷 시각 사이를 배속으로 늘린다', () => {
  it('실제 Gateway · 1배: 받은 뒤 지난 실제 시간만큼 (지금과 같다)', () => {
    const a = clockAnchorOf(snapOf('2026-12-16T15:20:00+09:00', 'gateway', null), AT);
    expect(clockNow(a, AT + 3 * SEC)).toBe(Date.parse('2026-12-16T15:20:03+09:00'));
    const m = clockAnchorOf(snapOf('2026-12-16T15:20:00+09:00', 'mock', sim({ speed: 1, days: 1, dayIndex: 0 })), AT);
    expect(clockNow(m, AT + 3 * SEC)).toBe(Date.parse('2026-12-16T15:20:03+09:00'));
  });

  it('1,440배: 실제 1초 = 시뮬레이터 24분 (10:00 + 2.5초 → 11:00)', () => {
    const a = clockAnchorOf(snapOf('2026-12-16T10:00:00+09:00', 'mock', sim()), AT);
    expect(clockNow(a, AT + 1 * SEC)).toBe(Date.parse('2026-12-16T10:24:00+09:00'));
    expect(clockNow(a, AT + 2.5 * SEC)).toBe(Date.parse('2026-12-16T11:00:00+09:00'));
  });

  it('기간 끝을 넘지 않는다: 3/7일째(12-16)면 끝 = 12-21 0시 (12-16 0시 + (7 − 2)일)', () => {
    const a = clockAnchorOf(snapOf('2026-12-20T23:59:00+09:00', 'mock', sim({ dayIndex: 6 })), AT);
    expect(clockNow(a, AT + 30 * SEC)).toBe(Date.parse('2026-12-21T00:00:00+09:00'));
    const b = clockAnchorOf(snapOf('2026-12-16T23:00:00+09:00', 'mock', sim()), AT);
    expect(clockNow(b, AT + 10 * MIN)).toBe(Date.parse('2026-12-21T00:00:00+09:00'));
  });

  it('기간이 끝났으면 멈춘다', () => {
    const a = clockAnchorOf(snapOf('2026-12-21T00:00:00+09:00', 'mock', sim({ dayIndex: 6, ended: true })), AT);
    expect(clockNow(a, AT + 5 * MIN)).toBe(Date.parse('2026-12-21T00:00:00+09:00'));
  });

  it('시뮬레이터 정보가 없는 mock 스냅샷(sim 없음 · null)은 1배', () => {
    for (const s of [null, undefined]) {
      const a = clockAnchorOf(snapOf('2026-12-16T10:00:00+09:00', 'mock', s), AT);
      expect(clockNow(a, AT + 2 * SEC)).toBe(Date.parse('2026-12-16T10:00:02+09:00'));
    }
  });

  it('실제 Gateway 모드는 sim이 와도 배속을 쓰지 않는다', () => {
    const a = clockAnchorOf(snapOf('2026-12-16T10:00:00+09:00', 'gateway', sim()), AT);
    expect(clockNow(a, AT + 2 * SEC)).toBe(Date.parse('2026-12-16T10:00:02+09:00'));
  });

  it('배속일 때 브라우저 시계가 받은 시각보다 앞이면 받은 시각 그대로 (뒤로 가지 않는다, 서버 clockNow와 같은 규칙)', () => {
    const a = clockAnchorOf(snapOf('2026-12-16T10:00:00+09:00', 'mock', sim()), AT);
    expect(clockNow(a, AT - 1 * SEC)).toBe(Date.parse('2026-12-16T10:00:00+09:00'));
  });

  it('스냅샷이 없으면 브라우저 시계', () => {
    expect(clockNow(null, AT)).toBe(AT);
  });
});
