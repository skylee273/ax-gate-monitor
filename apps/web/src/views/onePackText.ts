import { formatDbTime, kstHm, parseDbTime, type OnePackAnalysis } from '@ax/shared';

/**
 * 원패킹 분석 화면의 표시용 순수 함수. 비율 · 구간 · 작업량은 서버(`GET /api/onepack`)가 준 값을 문장으로 옮기기만 하고 다시 계산하지 않는다.
 * 판정은 두 집단의 비율이 다른지만 말한다 (상관관계) — 분할이 미인도의 원인이라고 쓰지 않는다.
 */

type BucketRow = Pick<OnePackAnalysis['byBillCount'][number], 'onePack' | 'split' | 'undeliveredDiff'>;

const DAY_MS = 24 * 3_600_000;

/** 0~1 비율에 100을 곱해 소수 1자리로. -0.0은 0.0으로 적는다 */
const one = (v: number) => {
  const s = (v * 100).toFixed(1);
  return s === '-0.0' ? '0.0' : s;
};

/** 비율(0~1) → '12.3%'. 집단이 비어 값이 없으면 '–' (0%로 보이지 않게) */
export function pct(v: number | null): string {
  return v === null ? '–' : `${one(v)}%`;
}

/** 분 → '8.1분'. 값이 없으면 '–' */
export function minText(v: number | null): string {
  return v === null ? '–' : `${v}분`;
}

const insufficientLine = (onePackN: number, splitN: number, minSample: number) =>
  `비교할 고객 수가 모자랍니다 (원패킹 ${onePackN}명, 분할 ${splitN}명 · 집단별 최소 ${minSample}명).`;

/**
 * 미인도 비율 비교 판정 한 줄. 표본이 모자라거나(insufficient) 차이가 없으면(null) 차이 수치를 적지 않는다.
 * 차이는 분할 − 원패킹(%p). onepack-worse는 방향을 뒤집어 양수로 적는다
 */
export function verdictLine(a: Pick<OnePackAnalysis, 'verdict' | 'undeliveredDiff' | 'onePack' | 'split'>, minSample: number): string {
  const d = a.undeliveredDiff;
  if (a.verdict === 'insufficient' || !d) return insufficientLine(a.onePack.customers, a.split.customers, minSample);
  // 결정 #47: 두 비율이 모두 0 또는 모두 1이면 서버가 구간을 주지 않는다 — 폭 0인 구간 대신 "두 집단 모두 N%"
  if (d.low === null || d.high === null) return noIntervalText(a.onePack.undeliveredRate);
  const caveat = '상관관계이며 원인으로 단정할 수 없습니다.';
  if (a.verdict === 'split-worse') {
    return `분할 고객의 미인도 비율이 원패킹보다 ${one(d.value)}%p 높습니다 (95% 구간 ${one(d.low)}~${one(d.high)}%p). ${caveat}`;
  }
  if (a.verdict === 'onepack-worse') {
    return `원패킹 고객의 미인도 비율이 분할보다 ${one(-d.value)}%p 높습니다 (95% 구간 ${one(-d.high)}~${one(-d.low)}%p). ${caveat}`;
  }
  return `두 집단의 미인도 비율 차이는 오차 범위 안입니다 (${one(d.value)}%p, 구간 ${one(d.low)}~${one(d.high)}%p).`;
}

/** 구간이 없을 때(결정 #47)의 문구. 두 비율이 같으므로 원패킹 쪽 비율을 적는다 */
const noIntervalText = (rate: number | null) => `두 집단 모두 ${pct(rate)} — 구간 없음`;

/** 합치기 작업량 한 줄. 서버가 준 건수 · 건당 시간 · 시간(personHours)을 그대로 적고 항상 "추정"을 붙인다 */
export function workloadLine(w: OnePackAnalysis['workload']): string {
  return `${LATE_BILLS_LABEL} ${w.lateBills}건 × 건당 ${w.minPerBill}분 = 약 ${w.personHours}시간 (추정)`;
}

/**
 * 빌 수별 표의 차이 칸. 구간별 값에는 서버 판정이 없으므로(표본 기준 없음) 한 집단이라도 minSample 미만이면 차이 · 구간을 숨긴다.
 * 보여 줄 때도 판정 문장으로 쓰지 않는다 (차이와 구간만)
 */
export function bucketDiffText(row: BucketRow, minSample: number): { short: boolean; text: string } {
  const d = row.undeliveredDiff;
  if (!d || row.onePack.customers < minSample || row.split.customers < minSample) return { short: true, text: ONEPACK_TERMS.shortSample };
  if (d.low === null || d.high === null) return { short: false, text: noIntervalText(row.onePack.undeliveredRate) };
  return { short: false, text: `${one(d.value)}%p (95% 구간 ${one(d.low)}~${one(d.high)}%p)` };
}

export function bucketLabel(b: OnePackAnalysis['byBillCount'][number]['bucket']): string {
  return b === '9+' ? '9건 이상' : `${b.replace('-', '~')}건`;
}

/** 추이 표의 조회 범위: date까지 days일 (양끝 포함, YYYYMMDD) */
export function trendRange(date: string, days: number): { from: string; to: string } {
  return { from: formatDbTime(parseDbTime(date) - (days - 1) * DAY_MS, 8), to: date };
}

/** 주소의 날짜가 YYYYMMDD면 그 날짜, 없거나 형식이 다르면 오늘 */
export function pickDate(param: string | undefined, today: string): string {
  return param && /^\d{8}$/.test(param) ? param : today;
}

/** 막대 길이(%): 가장 큰 값을 100으로 본다. 표시용 비례일 뿐 지표가 아니다 */
export function barPct(n: number, max: number): number {
  return max > 0 ? (n / max) * 100 : 0;
}

/** 늦은 빌의 라벨 · 설명 (결정 #42). 실제로 다시 합친 건수가 아니다 */
export const LATE_BILLS_LABEL = '늦게 도착한 빌';
export const LATE_BILLS_DESC = '첫 회차보다 늦게 접수된 빌 — 출국 전 · 미인도 고객 포함, 실제로 합친 건수가 아님';

/**
 * 화면과 "원패킹 분석이란?" 설명 카드(OnePackExplainer)가 함께 쓰는 용어 (phase 8 step 6).
 * 설명 그림의 이름표는 이 값만 쓴다 — 화면에 없는 말로 설명하지 않게 onePackHelp.test.ts가 맞춰 본다
 */
export const ONEPACK_TERMS = {
  splitRate: '분할 고객 비율',
  lateBills: LATE_BILLS_LABEL,
  undeliveredRate: '미인도 비율',
  diff: '차이',
  interval: '95% 구간',
  partial: '일부만 도착',
  noneReceived: '한 건도 안 옴',
  shortSample: '표본 부족',
  workload: '합치기 작업량',
} as const;

/** 머리의 계산 · 기록 시각 (결정 #45): 오늘은 'HH:MM 계산', 지난 날짜는 'HH:MM 기록' (KST). 읽을 수 없으면 null */
export function stampText(computedAt: string, isToday: boolean): string | null {
  const t = Date.parse(computedAt);
  if (Number.isNaN(t)) return null;
  return `${kstHm(t)} ${isToday ? '계산' : '기록'}`;
}

/**
 * 문장 · 표본 부족 판단에 쓰는 집단별 최소 고객 수 (결정 #40). 응답의 minSample(계산 당시 값)을 쓰고,
 * 옛 기록이라 없으면(null) 지금 설정값을 쓰되 fromSettings로 알린다
 */
export function sampleOf(a: Pick<OnePackAnalysis, 'minSample'>, current: number): { n: number; fromSettings: boolean } {
  return a.minSample === null ? { n: current, fromSettings: true } : { n: a.minSample, fromSettings: false };
}

/** 판매취소 빌 · 일부 취소 고객 안내 (결정 #41). 옛 기록(null)이면 null */
export function canceledText(a: Pick<OnePackAnalysis, 'canceledBills' | 'partlyCanceledCustomers'>): string | null {
  if (a.canceledBills === null) return null;
  const partly = a.partlyCanceledCustomers ?? 0;
  return `판매취소된 빌 ${a.canceledBills.toLocaleString('ko-KR')}건은 뺐습니다${partly > 0 ? ` (빌 일부만 취소된 고객 ${partly.toLocaleString('ko-KR')}명은 남은 빌로 판단)` : ''}.`;
}

/**
 * 비교표 아래에 붙는 판정 없는 행 (결정 #43): "일부만 도착"(고객 수 · 미인도 비율), "한 건도 안 옴"(고객 수만, rate null).
 * 옛 기록(partial · noneReceived null)이면 빈 배열
 */
export function extraGroups(a: Pick<OnePackAnalysis, 'partial' | 'noneReceived'>): { name: string; customers: number; rate: string | null }[] {
  const out: { name: string; customers: number; rate: string | null }[] = [];
  if (a.partial) out.push({ name: ONEPACK_TERMS.partial, customers: a.partial.customers, rate: pct(a.partial.undeliveredRate) });
  if (a.noneReceived !== null) out.push({ name: ONEPACK_TERMS.noneReceived, customers: a.noneReceived, rate: null });
  return out;
}

/**
 * 시간대별 늦게 도착한 빌을 출국일 당일 접수(same) · 전날 접수(prev)로 나눈다 (결정 #46). 막대 기준 max는 시별 합의 최대.
 * 옛 기록(byHourPrevDay null)은 byHour에 날짜 구분 없이 다 들어 있으므로 나누지 않는다(split false, prev 0)
 */
export function lateHours(occ: Pick<OnePackAnalysis['occurrence'], 'byHour' | 'byHourPrevDay'>): {
  rows: { hour: number; same: number; prev: number; total: number }[];
  max: number;
  split: boolean;
} {
  const prev = new Map((occ.byHourPrevDay ?? []).map((h) => [h.hour, h.lateBills]));
  const rows = occ.byHour.map((h) => {
    const p = prev.get(h.hour) ?? 0;
    return { hour: h.hour, same: h.lateBills, prev: p, total: h.lateBills + p };
  });
  return { rows, max: Math.max(0, ...rows.map((r) => r.total)), split: occ.byHourPrevDay !== null };
}

/**
 * 옛 기록(결정 #43 · #44 이전에 쓴 지난 날짜 기록, partial이 null) 안내. 그 기록의 비교는 예전 정의로 계산돼 있다.
 * 새 형식이면 null
 */
export function oldRecordNote(a: Pick<OnePackAnalysis, 'partial' | 'minSample'>, currentMinSample: number): string | null {
  if (a.partial !== null) return null;
  const sample = a.minSample === null ? ` 판정 때의 최소 고객 수가 기록에 없어 문장의 기준은 지금 설정(${currentMinSample}명)으로 적었습니다.` : '';
  return (
    '이 날짜는 계산 방식을 바꾸기 전에 남긴 기록이라 예전 비교 정의로 계산돼 있습니다: 일부만 접수된 고객도 원패킹 · 분할 비교에 들어 있고, ' +
    '출국 판정은 계획 출발 기준이며, 판매취소 · 일부만 도착 · 전날 접수 구분이 없습니다. 지금 날짜의 값과 견주지 마세요.' +
    sample
  );
}
