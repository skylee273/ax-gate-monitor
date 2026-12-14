import { GATES, type ForecastAccuracy, type ForecastBucket, type GateCode, type GateForecast, type Level } from '@ax/shared';
import { timeHm } from '../format';

/**
 * 인도장 예측 화면의 표시용 순수 함수.
 * 대기시간 · 필요 창구 수는 스냅샷 값을 그대로 쓰고 다시 계산하지 않는다 (ADR-003). 여기서 하는 일은 고르기와 문장 만들기뿐이다.
 */

const min = (n: number) => Math.round(n);

/**
 * 예측 정확도 한 줄 (인도장 예측 화면의 안내 영역). 값은 서버가 계산한 것을 그대로 옮긴다.
 * 예: "최근 24시간 1시간 전 예측 오차 12% · 정체 예고 7건 중 6건 적중 (도착 건수 기준 · 구간 180개 비교)"
 * 비교한 구간이 모자라 서버가 값을 주지 않으면 "정확도 집계 중" — 0%로 보이게 하지 않는다.
 * 오차를 낼 수 없거나(실제 도착 0건) 정체 예고가 없었던 부분도 0이 아니라 그 사실을 적는다.
 */
export function accuracyText(a: ForecastAccuracy | null | undefined): string {
  if (!a) return '정확도 집계 중';
  const hours = Math.round((Date.parse(a.to) - Date.parse(a.from)) / 3_600_000);
  const range = hours > 0 ? `최근 ${hours}시간` : '최근';
  const h1 = a.arrivalsWape.h1;
  const error = h1 === null ? '1시간 전 예측 오차 집계 중' : `1시간 전 예측 오차 ${Math.round(h1 * 100)}%`;
  const jam = a.jamForecast > 0 ? `정체 예고 ${a.jamForecast}건 중 ${a.jamHit}건 적중` : '정체 예고 없음';
  return `${range} ${error} · ${jam} (도착 건수 기준 · 구간 ${a.n}개 비교)`;
}

/** '앞으로 3시간' · '앞으로 90분'. 구간 간격을 알 수 없으면(구간 1개 이하) '예측 범위 안' */
export function horizonText(g: GateForecast): string {
  const [a, b] = g.today;
  if (!a || !b) return '예측 범위 안';
  const total = Math.round(((Date.parse(b.start) - Date.parse(a.start)) / 60_000) * g.today.length);
  if (!(total > 0)) return '예측 범위 안';
  return total % 60 === 0 ? `앞으로 ${total / 60}시간` : `앞으로 ${total}분`;
}

/**
 * 권고 한 줄. 모든 수치는 추정값이며 스냅샷 값을 그대로 옮긴다.
 * "HH:MM부터"는 대기가 목표를 넘기 시작하는 구간(`firstOverStart`), 최대 대기와 필요 창구 수는 `peak`(대기가 가장 긴 구간)의 값이다.
 * 두 구간이 다르면 최대 대기 앞에 peak 구간 시각을 붙이고, 같으면 시각을 한 번만 쓴다.
 * 필요 창구 수는 "peak 구간부터 늘렸을 때" 기준이다 — 화면에서 문장 옆에 따로 밝힌다.
 * emphasis는 화면에서 굵게 보일 부분(text 안의 문자열)이다.
 */
export function recommendation(g: GateForecast, targetWaitMin: number): { tone: Level; text: string; emphasis: string | null; shortBy: number } {
  const p = g.peak;
  if (!p) {
    return { tone: 'ok', text: `${horizonText(g)} 대기 ${min(targetWaitMin)}분 이내 예상 · 현재 창구 ${g.counters}개로 충분`, emphasis: null, shortBy: 0 };
  }
  const over = firstOverStart(g) ?? p.start;
  const peakAt = over === p.start ? '' : `${timeHm(p.start)} `;
  const head = `${timeHm(over)}부터 대기 목표 초과 예상 · ${peakAt}최대 ${min(p.waitMin)}분`;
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

const dec = (n: number, digits: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: digits });

/**
 * 계산 기준 한 줄: '창구 4개 × 시간당 40건 = 30분에 80건 처리'.
 * 설정값(창구 수 · 창구당 시간당 처리 건수)을 한 구간 처리량으로 환산한 것이며 예측 계산이 아니다.
 */
export function capacityText(g: GateForecast, bucketMin: number): string {
  const perBucket = g.counters * g.perCounterPerHour * (bucketMin / 60);
  return `창구 ${g.counters}개 × 시간당 ${g.perCounterPerHour}건 = ${bucketMin}분에 ${dec(perBucket, 1)}건 처리`;
}

/**
 * 예상 대기 칸의 근거(title): '대기 건수 64건 ÷ 분당 처리량 4건 = 16분 (추정)'.
 * 분당 처리량은 설정값의 단위 환산(창구 수 × 시간당 처리 건수 ÷ 60)이고, 결과는 다시 나누지 않고 스냅샷의 waitMin을 쓴다.
 */
export function waitBasisText(b: ForecastBucket, g: GateForecast): string {
  const perMin = (g.counters * g.perCounterPerHour) / 60;
  return `대기 건수 ${dec(b.backlog, 1)}건 ÷ 분당 처리량 ${dec(perMin, 2)}건 = ${dec(b.waitMin, 1)}분 (추정)`;
}

/* ───── 다음 날 계획 ───── */

export interface NextDayCell {
  pickups: number;
  required: number;
  /** 권고 창구 수가 현재 설정 창구 수보다 큼 */
  over: boolean;
}

/**
 * 다음 날 계획 표의 행: 인도장 한 곳이라도 수령 예상 물량이 있는 시간대만, 이른 시간부터.
 * 값은 스냅샷의 `tomorrow`를 그대로 옮긴다 (추정값). 예측에 없는 인도장의 칸은 0건 · 0개.
 */
export function nextDayRows(gates: GateForecast[]): { hour: number; cells: Record<GateCode, NextDayCell> }[] {
  const hours = new Set<number>();
  for (const g of gates) for (const h of g.tomorrow) if (h.pickups > 0) hours.add(h.hour);
  return [...hours].sort((a, b) => a - b).map((hour) => {
    const cells = Object.fromEntries((Object.keys(GATES) as GateCode[]).map((code) => [code, { pickups: 0, required: 0, over: false }])) as Record<GateCode, NextDayCell>;
    for (const g of gates) {
      const h = g.tomorrow.find((x) => x.hour === hour);
      if (h) cells[g.gate] = { pickups: h.pickups, required: h.requiredCounters, over: h.requiredCounters > g.counters };
    }
    return { hour, cells };
  });
}

/** 인도장 하루 요약: 합계 건수(소수 첫째 자리), 수령 예상이 가장 많은 시간대(같으면 앞 시간대, 물량이 없으면 null), 그때의 권고 창구 수 */
export function nextDaySummary(g: GateForecast): { total: number; peakHour: number | null; peakRequired: number } {
  let total = 0;
  let peak: GateForecast['tomorrow'][number] | null = null;
  for (const h of g.tomorrow) {
    total += h.pickups;
    if (h.pickups > 0 && (!peak || h.pickups > peak.pickups)) peak = h;
  }
  return { total: Math.round(total * 10) / 10, peakHour: peak?.hour ?? null, peakRequired: peak?.requiredCounters ?? 0 };
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 'YYYYMMDD' → '2026-12-15 (화)'. 달력 날짜만 다루므로 시간대와 무관하다. 형식이 다르면 받은 값 그대로 */
export function nextDayDateText(date: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(date);
  if (!m) return date;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return `${m[1]}-${m[2]}-${m[3]} (${WEEKDAYS[day]})`;
}

/** 확정 물량 비율 표시와 그 뜻. 확정이 아닌 부분은 평시 평균이라는 점을 항상 함께 적는다 */
export function knownShareText(knownShare: number): { label: string; note: string } {
  const known = Math.round(knownShare * 100);
  const label = `확정 물량 ${known}%`;
  if (known <= 0) {
    return { label, note: '이미 팔린 물량이 아직 없어 전부 평시 평균(운항편 × 편당 평시 물량)입니다. 실제 예약 상황은 반영되지 않았습니다.' };
  }
  return { label, note: `이미 팔린 물량이 ${known}%이고, 나머지 ${100 - known}%는 평시 평균(운항편 × 편당 평시 물량)으로 채운 추정값입니다.` };
}
