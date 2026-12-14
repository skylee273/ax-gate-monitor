import type { GateForecast, Level } from '@ax/shared';
import { timeHm } from '../format';

/**
 * 인도장 예측 화면의 표시용 순수 함수.
 * 대기시간 · 필요 창구 수는 스냅샷 값을 그대로 쓰고 다시 계산하지 않는다 (ADR-003). 여기서 하는 일은 고르기와 문장 만들기뿐이다.
 */

const min = (n: number) => Math.round(n);

/** '앞으로 3시간' · '앞으로 90분'. 구간 간격을 알 수 없으면(구간 1개 이하) '예측 범위 안' */
export function horizonText(g: GateForecast): string {
  const [a, b] = g.today;
  if (!a || !b) return '예측 범위 안';
  const total = Math.round(((Date.parse(b.start) - Date.parse(a.start)) / 60_000) * g.today.length);
  if (!(total > 0)) return '예측 범위 안';
  return total % 60 === 0 ? `앞으로 ${total / 60}시간` : `앞으로 ${total}분`;
}

/**
 * 권고 한 줄. 모든 수치는 추정값이며 `peak`(대기가 가장 긴 구간)의 값을 그대로 옮긴다.
 * 필요 창구 수는 "그 구간부터 늘렸을 때" 기준이다 — 화면에서 문장 옆에 따로 밝힌다.
 * emphasis는 화면에서 굵게 보일 부분(text 안의 문자열)이다.
 */
export function recommendation(g: GateForecast, targetWaitMin: number): { tone: Level; text: string; emphasis: string | null; shortBy: number } {
  const p = g.peak;
  if (!p) {
    return { tone: 'ok', text: `${horizonText(g)} 대기 ${min(targetWaitMin)}분 이내 예상 · 현재 창구 ${g.counters}개로 충분`, emphasis: null, shortBy: 0 };
  }
  const head = `${timeHm(p.start)}부터 대기 ${min(p.waitMin)}분 예상`;
  const shortBy = Math.max(0, p.requiredCounters - g.counters);
  if (shortBy === 0) {
    return { tone: p.level, text: `${head} · 필요 창구 ${p.requiredCounters}개 (현재 ${g.counters}개로 충분)`, emphasis: null, shortBy };
  }
  const emphasis = `${p.requiredCounters}개`;
  return { tone: p.level, text: `${head} · 창구 ${emphasis} 필요 (현재 ${g.counters}개, ${shortBy}개 부족)`, emphasis, shortBy };
}

/** 예측 범위에서 대기가 가장 긴 구간. peak가 있으면 그 값, 없으면(전부 ok) 구간 중 가장 긴 것(같으면 앞 구간) */
export function longestWait(g: GateForecast): { start: string; waitMin: number; level: Level } | null {
  if (g.peak) return { start: g.peak.start, waitMin: g.peak.waitMin, level: g.peak.level };
  const first = g.today[0];
  if (!first) return null;
  const top = g.today.reduce((a, b) => (b.waitMin > a.waitMin ? b : a), first);
  return { start: top.start, waitMin: top.waitMin, level: top.level };
}

/** 대기가 목표를 넘기 시작하는 첫 구간의 시작 시각. 판정은 스냅샷의 level을 그대로 쓴다. 전부 ok면 null */
export const firstOverStart = (g: GateForecast): string | null => g.today.find((b) => b.level !== 'ok')?.start ?? null;

/** 선택할 인도장: 해시의 g가 있으면 그 인도장, 없으면 peak.waitMin이 가장 큰 인도장, peak가 하나도 없으면 첫 인도장 */
export function pickGate(gates: GateForecast[], g: string | undefined): GateForecast | null {
  const byHash = gates.find((x) => x.gate === g);
  if (byHash) return byHash;
  let best: GateForecast | null = null;
  for (const x of gates) if (x.peak && (!best?.peak || x.peak.waitMin > best.peak.waitMin)) best = x;
  return best ?? gates[0] ?? null;
}

/** 필요 창구 수가 현재 창구 수보다 클 때 붙이는 차이 ('+2'). 아니면 빈 문자열 */
export const counterGap = (required: number, counters: number): string => (required > counters ? `+${required - counters}` : '');
