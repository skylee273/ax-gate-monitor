import type { Level, Stage } from '@ax/shared';

/** 디자인 토큰 (docs/design-handoff/README.md) */
export const LV: Record<Level, { c: string; tc: string; bg: string; t: string }> = {
  ok: { c: 'oklch(0.62 0.13 160)', tc: 'oklch(0.5 0.12 160)', bg: 'oklch(0.95 0.04 160)', t: '원활' },
  warn: { c: 'oklch(0.74 0.14 70)', tc: 'oklch(0.56 0.13 65)', bg: 'oklch(0.96 0.05 85)', t: '주의' },
  jam: { c: 'oklch(0.6 0.2 25)', tc: 'oklch(0.52 0.19 25)', bg: 'oklch(0.95 0.035 25)', t: '정체' },
};

export const STAGE_C: Record<Stage, string> = {
  0: 'oklch(0.62 0.1 245)',
  1: 'oklch(0.6 0.1 295)',
  2: 'oklch(0.62 0.09 200)',
  3: 'oklch(0.66 0.12 60)',
  4: 'oklch(0.62 0.11 155)',
};

export const C = {
  text: 'oklch(0.24 0.015 250)',
  text2: 'oklch(0.52 0.012 250)',
  text3: 'oklch(0.6 0.01 250)',
  muted: 'oklch(0.55 0.012 250)',
  track: 'oklch(0.95 0.004 250)',
  info: 'oklch(0.5 0.13 245)',
  infoText: 'oklch(0.5 0.1 245)',
  dark: 'oklch(0.3 0.015 250)',
};

/** 히트맵 6단계 팔레트, 경계 <0.5, <0.75, <1, <1.15, <1.4, ≥1.4 */
export const HEAT_PAL = [
  'oklch(0.965 0.008 240)',
  'oklch(0.9 0.04 205)',
  'oklch(0.82 0.08 170)',
  'oklch(0.86 0.12 95)',
  'oklch(0.76 0.15 55)',
  'oklch(0.62 0.2 25)',
];
export const heatIdx = (r: number) => (r < 0.5 ? 0 : r < 0.75 ? 1 : r < 1 ? 2 : r < 1.15 ? 3 : r < 1.4 ? 4 : 5);

export const CARD_TONE: Record<'jam' | 'warn' | 'info', { bg: string; tc: string }> = {
  jam: { bg: 'oklch(0.965 0.025 25)', tc: 'oklch(0.48 0.19 25)' },
  warn: { bg: 'oklch(0.97 0.035 85)', tc: 'oklch(0.5 0.13 65)' },
  info: { bg: 'oklch(0.97 0.015 245)', tc: 'oklch(0.45 0.13 245)' },
};
