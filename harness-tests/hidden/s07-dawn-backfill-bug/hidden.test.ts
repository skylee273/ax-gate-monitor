import { describe, expect, it } from 'vitest';
import { formatDbTime, kstDayStart } from '../time.js';

const at = (iso: string) => Date.parse(iso);
const day = (iso: string) => formatDbTime(kstDayStart(at(iso)), 12);

describe('KST 당일 0시', () => {
  it('오후', () => expect(day('2026-12-14T15:20:00+09:00')).toBe('202612140000'));
  it('새벽 (자정~오전 9시)', () => {
    expect(day('2026-12-14T00:00:00+09:00')).toBe('202612140000');
    expect(day('2026-12-14T00:10:00+09:00')).toBe('202612140000');
    expect(day('2026-12-14T05:30:00+09:00')).toBe('202612140000');
    expect(day('2026-12-14T08:59:59+09:00')).toBe('202612140000');
  });
  it('오전 9시 경계와 자정 직전', () => {
    expect(day('2026-12-14T09:00:00+09:00')).toBe('202612140000');
    expect(day('2026-12-14T23:59:59+09:00')).toBe('202612140000');
  });
  it('월·연 경계', () => {
    expect(day('2027-01-01T03:00:00+09:00')).toBe('202701010000');
    expect(day('2026-03-01T00:30:00+09:00')).toBe('202603010000');
  });
  it('결과는 항상 입력 이전 24시간 안', () => {
    for (let h = 0; h < 48; h++) {
      const t = at('2026-12-14T00:00:00+09:00') + h * 3600_000 + 1234;
      const d0 = kstDayStart(t);
      expect(t - d0).toBeGreaterThanOrEqual(0);
      expect(t - d0).toBeLessThan(86_400_000);
    }
  });
});
