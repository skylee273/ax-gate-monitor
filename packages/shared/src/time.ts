/** KST 고정 (+09:00). DB 시각 문자열(YYYYMMDDHH24MISS[FF])과 epoch ms 변환 */
const KST = 9 * 3600_000;

export function parseDbTime(s: string): number {
  const y = +s.slice(0, 4), mo = +s.slice(4, 6) - 1, d = +s.slice(6, 8);
  const h = +s.slice(8, 10) || 0, mi = +s.slice(10, 12) || 0, se = +s.slice(12, 14) || 0, ff = +s.slice(14, 16) || 0;
  return Date.UTC(y, mo, d, h, mi, se, ff * 10) - KST;
}

export function formatDbTime(ms: number, len: 8 | 12 | 14 | 16 = 16): string {
  const t = new Date(ms + KST);
  const p = (v: number, n = 2) => String(v).padStart(n, '0');
  const s =
    `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}` +
    `${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}${p(Math.floor(t.getUTCMilliseconds() / 10))}`;
  return s.slice(0, len);
}

export function toIsoKst(ms: number): string {
  const t = new Date(ms + KST).toISOString().slice(0, 19);
  return `${t}+09:00`;
}

export const kstHour = (ms: number) => new Date(ms + KST).getUTCHours();
export const kstHm = (ms: number) => new Date(ms + KST).toISOString().slice(11, 16);
export const kstHms = (ms: number) => new Date(ms + KST).toISOString().slice(11, 19);
/** KST 기준 당일 0시 epoch ms */
export const kstDayStart = (ms: number) => Math.floor((ms + KST) / 86_400_000) * 86_400_000 - KST;
/** KST 요일 (0=일 ~ 6=토) */
export const kstWeekday = (ms: number) => new Date(ms + KST).getUTCDay();
