/**
 * 공용 풍부한 툴팁(E15) 내용 (순수 함수). 값 · 기준(SLA · 평시 · 목표) 대비 % · 등급 점 · 기준선이 그려진 작은 막대 · "추정" 여부.
 * 비율은 화면에 이미 있는 값(서버 ratio)을 넘기면 그대로 쓰고, 없으면 값 ÷ 기준으로 표시용 %만 낸다 (판정 · 계산은 바꾸지 않음).
 */
import type { Level } from '@ax/shared';

export interface TipInput {
  title: string;
  /** 값. 없으면(undefined) 비율만 보여 준다 (히트맵 칸) */
  value?: number | null;
  unit?: string;
  /** 기준. value가 null이면 비율만 */
  base?: { label: string; value: number | null } | null;
  /** 기준 대비 비율 (1.2 = 120%). 주면 그대로, 안 주면 value ÷ base.value */
  ratio?: number | null;
  level?: Level | null;
  /** 추정값인가 ("추정" 칩) */
  estimate?: boolean;
  notes?: string[];
  /** 값 · 기준 숫자 형식 (기본 반올림 정수) */
  format?: (n: number) => string;
}

export interface TipModel {
  title: string;
  value: string;
  vs: string | null;
  bar: { fill: number; base: number } | null;
  level: Level | null;
  estimate: boolean;
  notes: string[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const pctText = (r: number) => `${Math.round(r * 100)}%`;

/** 막대: 눈금 = max(비율, 1) × 1.25. 채움 = 비율 ÷ 눈금, 기준선(1) = 1 ÷ 눈금 (백분율, 소수 첫째 자리) */
export function tipBar(ratio: number | null | undefined): { fill: number; base: number } | null {
  if (ratio == null || !Number.isFinite(ratio)) return null;
  const r = Math.max(0, ratio);
  const scale = Math.max(r, 1) * 1.25;
  return { fill: r1((r / scale) * 100), base: r1((1 / scale) * 100) };
}

export function tooltipModel(i: TipInput): TipModel {
  const fmt = i.format ?? ((n: number) => String(Math.round(n)));
  const unit = i.unit ?? '';
  const common = { title: i.title, level: i.level ?? null, estimate: !!i.estimate, notes: i.notes ?? [] };
  // 비율만 (값이 따로 없는 칸)
  if (i.value === undefined) {
    const r = i.ratio ?? null;
    const label = i.base?.label;
    return { ...common, value: r == null ? '자료 없음' : `${label ? `${label} 대비 ` : ''}${pctText(r)}`, vs: null, bar: tipBar(r) };
  }
  if (i.value == null || !Number.isFinite(i.value)) return { ...common, value: '자료 없음', vs: null, bar: null };
  const b = i.base;
  const ratio = i.ratio ?? (b && b.value != null && b.value > 0 ? i.value / b.value : null);
  let vs: string | null = null;
  if (b && b.value != null) vs = `${b.label} ${fmt(b.value)}${unit} ${ratio == null ? '· 대비 —' : `대비 ${pctText(ratio)}`}`;
  return { ...common, value: `${fmt(i.value)}${unit}`, vs, bar: tipBar(ratio) };
}
