import { formatDbTime, parseDbTime, type OnePackAnalysis } from '@ax/shared';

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
  // 결정 #47: 두 비율이 모두 0 또는 모두 1이면 서버가 구간을 주지 않는다 — 폭 0인 구간 대신 "둘 다 N%"
  if (d.low === null || d.high === null) return `두 집단의 미인도 비율이 같습니다 (둘 다 ${pct(a.onePack.undeliveredRate)}).`;
  const caveat = '상관관계이며 원인으로 단정할 수 없습니다.';
  if (a.verdict === 'split-worse') {
    return `분할 고객의 미인도 비율이 원패킹보다 ${one(d.value)}%p 높습니다 (95% 구간 ${one(d.low)}~${one(d.high)}%p). ${caveat}`;
  }
  if (a.verdict === 'onepack-worse') {
    return `원패킹 고객의 미인도 비율이 분할보다 ${one(-d.value)}%p 높습니다 (95% 구간 ${one(-d.high)}~${one(-d.low)}%p). ${caveat}`;
  }
  return `두 집단의 미인도 비율 차이는 오차 범위 안입니다 (${one(d.value)}%p, 구간 ${one(d.low)}~${one(d.high)}%p).`;
}

/** 합치기 작업량 한 줄. 서버가 준 건수 · 건당 시간 · 시간(personHours)을 그대로 적고 항상 "추정"을 붙인다 */
export function workloadLine(w: OnePackAnalysis['workload']): string {
  return `늦은 물건 ${w.lateBills}건 × 건당 ${w.minPerBill}분 = 약 ${w.personHours}시간 (추정)`;
}

/**
 * 빌 수별 표의 차이 칸. 구간별 값에는 서버 판정이 없으므로(표본 기준 없음) 한 집단이라도 minSample 미만이면 차이 · 구간을 숨긴다.
 * 보여 줄 때도 판정 문장으로 쓰지 않는다 (차이와 구간만)
 */
export function bucketDiffText(row: BucketRow, minSample: number): { short: boolean; text: string } {
  const d = row.undeliveredDiff;
  if (!d || row.onePack.customers < minSample || row.split.customers < minSample) return { short: true, text: '표본 부족' };
  if (d.low === null || d.high === null) return { short: false, text: `${one(d.value)}%p (둘 다 ${pct(row.onePack.undeliveredRate)})` };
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
