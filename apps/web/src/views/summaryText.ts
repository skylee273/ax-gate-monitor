import { kstHm, parseDbTime, type AccuracySummary, type DailySummary } from '@ax/shared';

/**
 * 일일 요약 화면의 표시용 순수 함수. 수치는 서버(`GET /api/summary`)가 준 값을 문장 · 좌표로 옮기기만 하고 다시 집계하지 않는다.
 */

type ClusterSummary = DailySummary['clusters'][number];

/** 시간 띠가 보여 주는 범위 (KST 시). 인도장 운영 시간대 */
export const BAND_HOURS = { from: 6, to: 24 } as const;

const HOUR_MS = 3_600_000;

/** 적중 판정에 쓴 실제 값의 뜻 (결정 #25). 인도장 예측 화면의 정확도 한 줄도 같은 문구를 쓴다 */
export const ACTUAL_PROXY_TEXT: Record<AccuracySummary['actualProxy'], string> = {
  'goods-dwell': '실제 = 물건이 인도장에 머문 시간, 대용값',
};
/** 기록에 목표 대기가 없는 옛 예측을 지금 설정으로 판정했을 때 붙이는 문구 (결정 #50) */
export const TARGET_FROM_SETTINGS_TEXT = '옛 기록은 지금 목표로 판정';

const pct = (r: number) => String(Math.round(r * 100));

/** 분 → '40분' · '1시간' · '3시간 20분' */
export function durationText(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min - h * 60);
  if (h <= 0) return `${m}분`;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

/** 구간 표의 줄 순서: 정체 시간이 긴 순 → 주의 시간이 긴 순 → 받은 순서(도면 순서) */
export function summaryRows(clusters: ClusterSummary[]): ClusterSummary[] {
  return clusters
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.jamMin - a.c.jamMin || b.c.warnMin - a.c.warnMin || a.i - b.i)
    .map((x) => x.c);
}

/** 가장 나빴던 기록: 시각(HH:MM) · 평균 체류(분, 반올림) · SLA 대비(%, 반올림). 정체가 아니었던 구간에도 값이 있다 */
export function worstText(w: ClusterSummary['worst']): { at: string; dwell: string; pct: string } | null {
  if (!w) return null;
  const t = Date.parse(w.at);
  return { at: Number.isNaN(t) ? w.at : kstHm(t), dwell: String(Math.round(w.avgDwellMin)), pct: pct(w.ratio) };
}

/** 공백 · 빠진 시간을 세는 범위 (결정 #51): 06시부터, 끝은 오늘이면 지금 · 지난 날짜면 24시 */
const rangeText = (isToday: boolean) => `${String(BAND_HOURS.from).padStart(2, '0')}시부터 ${isToday ? '지금' : `${BAND_HOURS.to}시`}까지 중`;

/**
 * 기록 공백 안내 (결정 #51). 서버 gapMin은 06시부터 끝(오늘이면 지금, 지난 날짜면 24시)까지 중 기록이 덮지 않은 시간이라
 * 첫 기록 전 · 마지막 기록 뒤도 들어 있다. 공백에는 서버가 꺼져 있던 시간과 수집이 멈춰 있던 시간이 모두 들어 있어 원인은 적지 않는다.
 * 공백이 없으면 null
 */
export function gapText(gapMin: number, isToday: boolean): string | null {
  if (!(gapMin > 0)) return null;
  return `${rangeText(isToday)} 기록이 ${durationText(gapMin)} 비어 있습니다 (첫 기록 전 · 마지막 기록 뒤 포함). 그 시간의 주의 · 정체 · VOC는 아래 수치에 들어 있지 않습니다.`;
}

/** 가장 나빴던 기록이 없는 이유 (결정 #48): 그날 기록이 없음 / 기록은 있으나 체류 빌이 줄곧 0. 이유가 없으면 '–' */
export function worstNoteText(note: ClusterSummary['worstNote']): string {
  return note === 'no-record' ? '기록 없음' : note === 'no-dwell' ? '체류 빌 없음' : '–';
}

/** 구간 VOC 칸 옆 안내 (결정 #49): 표본이 없어 합계에서 빠진 시가 있으면 'N시간 표본 빠짐' */
export function vocMissingCell(hours: number): string | null {
  return hours > 0 ? `${hours}시간 표본 빠짐` : null;
}

/** VOC 합계 안내 (결정 #49): 06시부터 끝까지 구간 기록이 하나도 없던 시. 그 시의 VOC는 0건이 아니라 알 수 없다 */
export function vocMissingNote(hours: number, isToday: boolean): string | null {
  if (!(hours > 0)) return null;
  return `${rangeText(isToday)} ${hours}시간은 기록이 없어 그 시간의 VOC가 합계에 빠져 있습니다 (0건이 아니라 알 수 없음).`;
}

/** 일일 요약 정확도의 실제 비교 기간 'HH:MM~HH:MM' (다음 날 0시에 끝나면 24:00). 없으면 null */
function spanHm(a: AccuracySummary): string | null {
  if (!a.spanFrom || !a.spanTo) return null;
  const from = Date.parse(a.spanFrom);
  const to = Date.parse(a.spanTo);
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  const end = kstHm(to);
  return `${kstHm(from)}~${end === '00:00' && to > from ? '24:00' : end}`;
}

/**
 * 예측 적중 한 줄. 서버 값을 그대로 옮기고, 인도장 예측 화면의 정확도 한 줄과 같은 기준으로 적는다 (결정 #25 · #27 · #28):
 * 오차 옆에 그 표본(1시간 전 비교 구간 수 nH1), 정체 기준은 목표 × 2, 실제 값은 대용값, 기간은 실제 비교된 구간.
 * 비교 구간 수(basis)는 항상 함께 보여 준다. 비교한 구간이 없으면(null) 0%가 아니라 기록 없음,
 * 최소보다 적으면(서버가 비율을 null로 보냄, 결정 #58) "비교 구간 부족"으로 적는다.
 */
export function summaryAccuracyText(a: AccuracySummary | null): { text: string; basis: string | null } {
  if (!a) return { text: '비교할 예측 기록이 없습니다 (집계 중이거나 기록 없음)', basis: null };
  const span = spanHm(a);
  const basis = [
    `${span ? `${span} ` : ''}인도장 × 30분 구간 ${a.n}개 비교`,
    ACTUAL_PROXY_TEXT[a.actualProxy],
    ...(a.targetFromSettings ? [TARGET_FROM_SETTINGS_TEXT] : []),
  ].join(' · ');
  if (a.n < a.minBuckets) return { text: `비교 구간 부족 (구간 ${a.n}개, 최소 ${a.minBuckets}개) — 오차 · 적중 비율을 내지 않습니다`, basis };
  const h1 = a.arrivalsWape.h1;
  const parts = [
    h1 === null ? `1시간 전 예측 오차를 낼 수 없음 (구간 ${a.nH1}개)` : `1시간 전 예측 오차 ${pct(h1)}% (도착 건수 · 구간 ${a.nH1}개)`,
    a.jamPrecision === null ? '정체 예고 없음' : `정체 예고의 ${pct(a.jamPrecision)}% 적중`,
    a.jamRecall === null ? '정체(목표 대기 2배 초과) 구간 없음' : `정체(목표 대기 2배 초과) 구간의 ${pct(a.jamRecall)}%를 미리 예고`,
  ];
  return { text: parts.join(' · '), basis };
}

export interface BandBar {
  /** 띠 왼쪽 끝에서의 시작 위치와 너비 (띠 전체 = 1) */
  x: number;
  w: number;
  /** 정체 구간의 원래 시각 (HH:MM, 자정에 끝나면 24:00). 띠 밖으로 잘린 부분도 포함한 값 */
  from: string;
  to: string;
}

/**
 * 정체 구간(`jamSpans`)을 fromHour~toHour 띠 위의 막대로 옮긴다. 띠 밖은 잘라 내고,
 * 띠 시작 전에 정체가 있었으면 `before`로 알린다 (띠만 보고 "새벽엔 정체가 없었다"고 읽지 않게).
 */
export function bandBars(date: string, spans: [string, string][], fromHour: number, toHour: number): { bars: BandBar[]; before: boolean } {
  const day = parseDbTime(date);
  const lo = day + fromHour * HOUR_MS;
  const hi = day + toHour * HOUR_MS;
  const dayEnd = day + 24 * HOUR_MS;
  const bars: BandBar[] = [];
  let before = false;
  for (const [s, e] of spans) {
    const a = Date.parse(s);
    const b = Date.parse(e);
    if (Number.isNaN(a) || Number.isNaN(b) || b <= a) continue;
    if (a < lo) before = true;
    const x0 = Math.max(a, lo);
    const x1 = Math.min(b, hi);
    if (x1 <= x0) continue;
    bars.push({ x: (x0 - lo) / (hi - lo), w: (x1 - x0) / (hi - lo), from: kstHm(a), to: b === dayEnd ? '24:00' : kstHm(b) });
  }
  return { bars, before };
}

/**
 * 오늘(진행 중인 날)의 요약일 때 띠에서 "지금"의 위치 (0~1). 그 뒤는 아직 오지 않은 시간이라 빈 띠로 그리지 않는다.
 * 지난 날짜면 null, 지금이 띠 시작 전이면 0
 */
export function bandNow(date: string, now: number, fromHour: number, toHour: number): number | null {
  const day = parseDbTime(date);
  if (!(now >= day && now < day + 24 * HOUR_MS)) return null;
  const lo = day + fromHour * HOUR_MS;
  const hi = day + toHour * HOUR_MS;
  return Math.min(1, Math.max(0, (now - lo) / (hi - lo)));
}

/** 보여 줄 날짜: 주소의 값(YYYYMMDD 꼴일 때) → 기록이 있는 가장 최근 날짜 → 없으면 null */
export function pickDay(days: string[], d: string | undefined): string | null {
  if (d && /^\d{8}$/.test(d)) return d;
  return days[days.length - 1] ?? null;
}
