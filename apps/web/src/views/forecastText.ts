import { GATES, type ForecastAccuracy, type ForecastBucket, type GateCode, type GateForecast, type Level } from '@ax/shared';
import { timeHm } from '../format';
import { ACTUAL_PROXY_TEXT, durationText, TARGET_FROM_SETTINGS_TEXT } from './summaryText';

/**
 * 인도장 예측 화면의 표시용 순수 함수.
 * 대기시간 · 필요 창구 수는 스냅샷 값을 그대로 쓰고 다시 계산하지 않는다 (ADR-003). 여기서 하는 일은 고르기와 문장 만들기뿐이다.
 */

const min = (n: number) => Math.round(n);

/** 실제 비교된 기간(spanFrom ~ spanTo)의 길이 → '23시간 30분'. 없거나 0 이하면 null (결정 #27) */
function spanText(a: Pick<ForecastAccuracy, 'spanFrom' | 'spanTo'>): string | null {
  if (!a.spanFrom || !a.spanTo) return null;
  const minutes = Math.round((Date.parse(a.spanTo) - Date.parse(a.spanFrom)) / 60_000);
  return minutes > 0 ? durationText(minutes) : null;
}

/**
 * 예측 정확도 한 줄 (인도장 예측 화면의 안내 영역). 값은 서버가 계산한 것을 그대로 옮긴다.
 * 예: "최근 23시간 30분 1시간 전 예측 오차 12% (도착 건수 · 구간 180개) · 정체 예고 7건 중 6건 적중 (실제 = 물건이 인도장에 머문 시간, 대용값)"
 * - 기간은 실제 비교된 첫 구간 시작 ~ 마지막 구간 끝 (결정 #27), 오차 옆 구간 수는 1시간 전 예측과 비교한 수 nH1 (결정 #28)
 * - 정체 예고 적중의 표본은 "N건 중"으로 이미 보인다. 실제 값은 대용값임을 적는다 (결정 #25)
 * 서버가 값을 주지 않으면 "정확도 집계 중", 비교 구간이 최소보다 적으면 "비교 구간 부족" — 0%로 보이게 하지 않는다.
 */
export function accuracyText(a: ForecastAccuracy | null | undefined): string {
  if (!a) return '정확도 집계 중';
  const span = spanText(a);
  const range = span ? `최근 ${span}` : '최근';
  if (a.n < a.minBuckets) return `${range} 비교 구간 부족 (구간 ${a.n}개, 최소 ${a.minBuckets}개)`;
  const h1 = a.arrivalsWape.h1;
  const error = `1시간 전 예측 오차 ${h1 === null ? '집계 중' : `${Math.round(h1 * 100)}%`} (도착 건수 · 구간 ${a.nH1}개)`;
  const jam = a.jamForecast > 0 ? `정체 예고 ${a.jamForecast}건 중 ${a.jamHit}건 적중` : '정체 예고 없음';
  const old = a.targetFromSettings ? ` · ${TARGET_FROM_SETTINGS_TEXT}` : '';
  return `${range} ${error} · ${jam} (${ACTUAL_PROXY_TEXT[a.actualProxy]})${old}`;
}

/** 지금 기다리는 고객 (결정 #24): '창구 앞 줄 40건 · 물건 기다리는 고객 24건 (추정)'. 대기열 계산의 시작값은 창구 앞 줄뿐이다 */
export const nowQueueText = (g: GateForecast): string =>
  `창구 앞 줄 ${dec(g.counterQueueNow, 1)}건 · 물건 기다리는 고객 ${dec(g.waitingGoodsNow, 1)}건 (추정)`;

/** 목표 대기 표기 (결정 #36): 정수면 정수, 아니면 소수 첫째 자리. 반올림해 정수로 만들지 않는다 */
export const targetText = (n: number): string => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));

/**
 * 예측 표 · 막대의 열 머리 (결정 #33). 구간은 30분 경계에 맞춰 있고 첫 구간은 지금이 속한 칸이라,
 * 지금이 경계 뒤면 첫 칸은 'HH:MM~'(지금부터 남은 부분), 나머지는 구간 시작 시각이다.
 */
export function bucketHeads(g: GateForecast, generatedAt: string): string[] {
  const now = Date.parse(generatedAt);
  return g.today.map((b, i) => (i === 0 && now > Date.parse(b.start) ? `${timeHm(generatedAt)}~` : timeHm(b.start)));
}

/** 첫 칸이 부분 칸이면 그 설명 ('첫 칸(15:20~15:30)은 지금 뒤 남은 10분만 담습니다'), 아니면 null (결정 #33) */
export function firstBucketNote(g: GateForecast, generatedAt: string, bucketMin: number): string | null {
  const first = g.today[0];
  if (!first) return null;
  const now = Date.parse(generatedAt);
  const end = Date.parse(first.start) + bucketMin * 60_000;
  if (!(now > Date.parse(first.start)) || !(now < end)) return null;
  return `첫 칸(${timeHm(generatedAt)}~${timeHm(new Date(end).toISOString())})은 지금 뒤 남은 ${Math.round((end - now) / 60_000)}분만 담습니다`;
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
    return { tone: 'ok', text: `${horizonText(g)} 대기 ${targetText(targetWaitMin)}분 이내 예상 · 현재 창구 ${g.counters}개로 충분`, emphasis: null, shortBy: 0 };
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
  /** 권고 창구 수가 현재 설정 창구 수보다 큼 (물량이 있는 칸만) */
  over: boolean;
  /** 그 인도장의 수령 예상 물량이 0인 칸: 화면은 건수 · 권고 창구 모두 '—' (결정 #31) */
  none: boolean;
}

/**
 * 다음 날 계획 표의 행: 인도장 한 곳이라도 수령 예상 물량이 있는 시간대만, 이른 시간부터.
 * 값은 스냅샷의 `tomorrow`를 그대로 옮긴다 (추정값). 물량이 0인 칸과 예측에 없는 인도장의 칸은 none.
 */
export function nextDayRows(gates: GateForecast[]): { hour: number; cells: Record<GateCode, NextDayCell> }[] {
  const hours = new Set<number>();
  for (const g of gates) for (const h of g.tomorrow) if (h.pickups > 0) hours.add(h.hour);
  return [...hours].sort((a, b) => a - b).map((hour) => {
    const cells = Object.fromEntries((Object.keys(GATES) as GateCode[]).map((code) => [code, { pickups: 0, required: 0, over: false, none: true }])) as Record<GateCode, NextDayCell>;
    for (const g of gates) {
      const h = g.tomorrow.find((x) => x.hour === hour);
      if (h) {
        const none = !(h.pickups > 0);
        cells[g.gate] = { pickups: h.pickups, required: h.requiredCounters, over: !none && h.requiredCounters > g.counters, none };
      }
    }
    return { hour, cells };
  });
}

export interface NextDaySummary {
  /** 하루 합계 건수 (소수 첫째 자리) */
  total: number;
  /** 수령 예상이 가장 많은 시간 (같으면 앞 시간, 물량이 없으면 null)과 그때의 권고 창구 수 */
  peakHour: number | null;
  peakRequired: number;
  /** 권고 창구가 가장 큰 시간 (물량이 있는 시간 중, 같으면 앞 시간, 없으면 null)과 그 값 (결정 #29) */
  maxHour: number | null;
  maxRequired: number;
  /** 하루 중 최대 부족 = 권고 최대 − 현재 창구 (0 이상) */
  shortBy: number;
}

/**
 * 인도장 하루 요약. 가장 바쁜 시간(수령 최대)과 권고 창구가 가장 큰 시간은 앞 시간에서 넘어온 줄 때문에 다를 수 있어 둘 다 낸다 (결정 #29).
 * 부족은 하루 중 최대 부족 기준이다.
 */
export function nextDaySummary(g: GateForecast): NextDaySummary {
  let total = 0;
  let peak: GateForecast['tomorrow'][number] | null = null;
  let max: GateForecast['tomorrow'][number] | null = null;
  for (const h of g.tomorrow) {
    total += h.pickups;
    if (!(h.pickups > 0)) continue;
    if (!peak || h.pickups > peak.pickups) peak = h;
    if (!max || h.requiredCounters > max.requiredCounters) max = h;
  }
  const maxRequired = max?.requiredCounters ?? 0;
  return {
    total: Math.round(total * 10) / 10,
    peakHour: peak?.hour ?? null,
    peakRequired: peak?.requiredCounters ?? 0,
    maxHour: max?.hour ?? null,
    maxRequired,
    shortBy: Math.max(0, maxRequired - g.counters),
  };
}

/** 다음 날 화면도 인도장 예측 탭처럼 수집 지연 표시를 하는가: 인도장 예측 중 하나라도 stale (결정 #38) */
export const nextDayStale = (gates: GateForecast[]): boolean => gates.some((g) => g.stale === true);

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
