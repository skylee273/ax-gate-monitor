import { kstHm, kstHms, levelOf, type Level, type Settings } from '@ax/shared';

export const num = (n: number) => Math.round(n).toLocaleString('ko-KR');
export const pct = (r: number) => `${Math.round(r * 100)}%`;
export const signed = (n: number, unit = '') => `${n >= 0 ? '+' : ''}${Math.round(n)}${unit}`;

const toMs = (s: string) => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
};
/** ISO 또는 'HH:MM[:SS]' 문자열 → KST HH:MM:SS */
export const timeHms = (s: string) => {
  const t = toMs(s);
  return t == null ? s : kstHms(t);
};
export const timeHm = (s: string) => {
  if (/^\d{2}:\d{2}/.test(s)) return s.slice(0, 5);
  const t = toMs(s);
  return t == null ? s : kstHm(t);
};

export const lvl = (ratio: number, s: Settings): Level => levelOf(ratio, s.thresholds);

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');
