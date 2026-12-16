/**
 * 표 칸 강조 판단 (순수 함수). 표에서는 주의 · 정체 칸만 색을 쓰고 나머지는 흑백이다 (phase 8 표 규칙).
 * 경계는 설정(`snap.settings.thresholds`)에서 받는다 — 결정 #4 · levelOf와 같은 "초과부터" 규칙.
 * 색만으로 뜻을 전하지 않도록 CSS(.tone-warn · .tone-crit)는 연한 배경과 함께 굵은 글자를 쓴다.
 */
import type { Level, Settings } from '@ax/shared';

export type Tone = 'none' | 'warn' | 'crit';
type Thresholds = Settings['thresholds'];

const LEVEL_TONE: Record<Level, Tone> = { ok: 'none', warn: 'warn', jam: 'crit' };

/**
 * 칸 색: 비율(1.25 = SLA 대비 125%)이면 설정 경계로, 이미 정해진 등급(Level)이면 그대로 옮긴다.
 * 비율 > 정체 경계 → crit, > 주의 경계 → warn, 그 밖 · 값 없음 → none
 */
export function cellTone(v: number | Level | null | undefined, t: Thresholds): Tone {
  if (v == null) return 'none';
  if (typeof v === 'string') return LEVEL_TONE[v];
  if (!Number.isFinite(v)) return 'none';
  if (v > t.jam) return 'crit';
  if (v > t.warn) return 'warn';
  return 'none';
}

/** 양(주의 시간 · 정체 시간 등)이 0보다 크면 정한 색, 아니면 none */
export const presenceTone = (amount: number, tone: Exclude<Tone, 'none'>): Tone => (amount > 0 ? tone : 'none');

/** 필요 · 권고 창구 수가 지금 창구 수보다 많으면 주의 (같으면 부족 아님) */
export const shortTone = (required: number, current: number): Tone => (required > current ? 'warn' : 'none');

/** 칸 클래스 (none은 없음) */
export const toneClass = (t: Tone): 'tone-warn' | 'tone-crit' | null => (t === 'warn' ? 'tone-warn' : t === 'crit' ? 'tone-crit' : null);
