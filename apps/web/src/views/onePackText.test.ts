import { describe, expect, it } from 'vitest';
import type { GroupStat, OnePackAnalysis } from '@ax/shared';
import {
  barPct, bucketDiffText, bucketLabel, canceledText, extraGroups, LATE_BILLS_DESC, LATE_BILLS_LABEL, lateHours, minText, oldRecordNote, pct, pickDate, sampleOf,
  stampText, trendRange, verdictLine, workloadLine,
} from './onePackText';

const stat = (customers: number, undeliveredRate: number | null = null): GroupStat => ({
  customers, bills: customers * 2, undeliveredRate, handoverMedianMin: null, handoverP90Min: null,
});

describe('pct', () => {
  it('비율을 소수 1자리 %로, 없으면 –', () => {
    expect(pct(0.123)).toBe('12.3%');
    expect(pct(null)).toBe('–');
    expect(pct(0)).toBe('0.0%');
    expect(pct(1)).toBe('100.0%');
    // 분할 42명 ÷ 대상 530명 = 0.07924… → 7.9%
    expect(pct(42 / 530)).toBe('7.9%');
  });
});

describe('minText', () => {
  it('분은 받은 값 그대로, 없으면 –', () => {
    expect(minText(8.1)).toBe('8.1분');
    expect(minText(14)).toBe('14분');
    expect(minText(null)).toBe('–');
  });
});

describe('verdictLine', () => {
  it('split-worse: step 문서의 예', () => {
    expect(verdictLine({ verdict: 'split-worse', undeliveredDiff: { value: 0.07, low: 0.0202, high: 0.1198 }, onePack: stat(400), split: stat(100) }, 30)).toBe(
      '분할 고객의 미인도 비율이 원패킹보다 7.0%p 높습니다 (95% 구간 2.0~12.0%p). 상관관계이며 원인으로 단정할 수 없습니다.',
    );
  });

  it('no-difference: 차이와 구간을 부호 그대로 적는다 (분할 − 원패킹)', () => {
    // 시뮬레이터 하루치: 차 +0.049, 구간 −0.060 ~ +0.158
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0.049, low: -0.06, high: 0.158 }, onePack: stat(488), split: stat(42) }, 30)).toBe(
      '두 집단의 미인도 비율 차이는 오차 범위 안입니다 (4.9%p, 구간 -6.0~15.8%p).',
    );
  });

  it('onepack-worse: 방향을 뒤집어 양수로 적는다', () => {
    // 분할 − 원패킹 = −5%p, 구간 −9 ~ −1 → 원패킹이 5%p 높음, 구간 1 ~ 9
    expect(verdictLine({ verdict: 'onepack-worse', undeliveredDiff: { value: -0.05, low: -0.09, high: -0.01 }, onePack: stat(300), split: stat(200) }, 30)).toBe(
      '원패킹 고객의 미인도 비율이 분할보다 5.0%p 높습니다 (95% 구간 1.0~9.0%p). 상관관계이며 원인으로 단정할 수 없습니다.',
    );
  });

  it('insufficient: 차이를 적지 않고 고객 수와 기준만 적는다', () => {
    const line = verdictLine({ verdict: 'insufficient', undeliveredDiff: { value: 0.2, low: 0.05, high: 0.35 }, onePack: stat(488), split: stat(12) }, 30);
    expect(line).toBe('비교할 고객 수가 모자랍니다 (원패킹 488명, 분할 12명 · 집단별 최소 30명).');
    expect(line).not.toContain('%p');
  });

  it('판정이 있어도 차이가 없으면(null) 결론을 쓰지 않는다', () => {
    expect(verdictLine({ verdict: 'split-worse', undeliveredDiff: null, onePack: stat(40), split: stat(0) }, 30)).toBe(
      '비교할 고객 수가 모자랍니다 (원패킹 40명, 분할 0명 · 집단별 최소 30명).',
    );
  });

  it('-0.0은 0.0으로 적는다', () => {
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: -0.0001, low: -0.05, high: 0.05 }, onePack: stat(100), split: stat(100) }, 30)).toBe(
      '두 집단의 미인도 비율 차이는 오차 범위 안입니다 (0.0%p, 구간 -5.0~5.0%p).',
    );
  });
});

describe('verdictLine — 구간 없음 (결정 #47, 서버가 두 비율이 모두 0 또는 모두 1일 때 low · high를 null로 준다)', () => {
  // step 5의 임시 문구('두 집단의 미인도 비율이 같습니다 (둘 다 N%)')를 결정 #47 문구로 바꿨다
  it('둘 다 0% · 둘 다 100%: 구간을 적지 않고 "두 집단 모두 N% — 구간 없음"', () => {
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0, low: null, high: null }, onePack: stat(40, 0), split: stat(35, 0) }, 30)).toBe(
      '두 집단 모두 0.0% — 구간 없음',
    );
    expect(verdictLine({ verdict: 'no-difference', undeliveredDiff: { value: 0, low: null, high: null }, onePack: stat(40, 1), split: stat(35, 1) }, 30)).toBe(
      '두 집단 모두 100.0% — 구간 없음',
    );
  });
});

describe('workloadLine', () => {
  const w = (lateBills: number, minPerBill: number, totalMin: number, personHours: number): OnePackAnalysis['workload'] => ({
    estimated: true, lateBills, minPerBill, totalMin, personHours, byGate: [],
  });

  // 결정 #42: 라벨을 "늦은 물건"에서 "늦게 도착한 빌"로 바꿔 기대값을 고쳤다 (수치는 그대로)
  it('step 문서의 예: 45건 × 4분 = 180분 = 3시간', () => {
    expect(workloadLine(w(45, 4, 180, 3))).toBe('늦게 도착한 빌 45건 × 건당 4분 = 약 3시간 (추정)');
  });

  it('서버가 준 시간(소수 1자리)을 그대로 적는다: 53건 × 4분 = 212분 = 3.5시간', () => {
    expect(workloadLine(w(53, 4, 212, 3.5))).toBe('늦게 도착한 빌 53건 × 건당 4분 = 약 3.5시간 (추정)');
    expect(workloadLine(w(12, 2.5, 30, 0.5))).toBe('늦게 도착한 빌 12건 × 건당 2.5분 = 약 0.5시간 (추정)');
    expect(workloadLine(w(0, 4, 0, 0))).toBe('늦게 도착한 빌 0건 × 건당 4분 = 약 0시간 (추정)');
  });
});

describe('bucketDiffText (빌 수별 표의 차이 칸)', () => {
  const row = (o: number, s: number, d: OnePackAnalysis['undeliveredDiff']) => ({ onePack: stat(o), split: stat(s), undeliveredDiff: d });

  it('두 집단 모두 기준 이상이면 차이와 구간', () => {
    expect(bucketDiffText(row(445, 38, { value: 0.04, low: -0.07, high: 0.15 }), 30)).toEqual({ short: false, text: '4.0%p (95% 구간 -7.0~15.0%p)' });
    // 딱 기준만큼이면 보여 준다
    expect(bucketDiffText(row(30, 30, { value: 0.1, low: 0.01, high: 0.19 }), 30)).toEqual({ short: false, text: '10.0%p (95% 구간 1.0~19.0%p)' });
  });

  it('한 집단이라도 기준 미만이면 차이 · 구간을 숨긴다', () => {
    expect(bucketDiffText(row(43, 4, { value: 0.3, low: 0.1, high: 0.5 }), 30)).toEqual({ short: true, text: '표본 부족' });
    expect(bucketDiffText(row(29, 500, { value: 0.3, low: 0.1, high: 0.5 }), 30)).toEqual({ short: true, text: '표본 부족' });
    expect(bucketDiffText(row(0, 0, null), 30)).toEqual({ short: true, text: '표본 부족' });
  });

  // step 5의 임시 문구('0.0%p (둘 다 N%)')를 결정 #47 문구로 바꿨다
  it('구간이 없으면(결정 #47) "두 집단 모두 N% — 구간 없음"', () => {
    const both0 = { onePack: stat(40, 0), split: stat(40, 0), undeliveredDiff: { value: 0, low: null, high: null } };
    expect(bucketDiffText(both0, 30)).toEqual({ short: false, text: '두 집단 모두 0.0% — 구간 없음' });
  });

  it('차이가 없으면(null) 표본 부족', () => {
    expect(bucketDiffText(row(100, 100, null), 30)).toEqual({ short: true, text: '표본 부족' });
  });
});

describe('표시 보조', () => {
  it('bucketLabel', () => {
    expect(bucketLabel('2-3')).toBe('2~3건');
    expect(bucketLabel('4-8')).toBe('4~8건');
    expect(bucketLabel('9+')).toBe('9건 이상');
  });

  it('trendRange: 고른 날짜까지 14일 (양끝 포함)', () => {
    expect(trendRange('20261214', 14)).toEqual({ from: '20261201', to: '20261214' });
    // 해 · 달을 넘는다: 1월 5일에서 13일 전 = 12월 23일
    expect(trendRange('20270105', 14)).toEqual({ from: '20261223', to: '20270105' });
    expect(trendRange('20261214', 1)).toEqual({ from: '20261214', to: '20261214' });
  });

  it('pickDate: 주소의 날짜가 YYYYMMDD면 그 날짜, 아니면 오늘', () => {
    expect(pickDate('20261213', '20261214')).toBe('20261213');
    expect(pickDate(undefined, '20261214')).toBe('20261214');
    expect(pickDate('2026-12-13', '20261214')).toBe('20261214');
    expect(pickDate('abc', '20261214')).toBe('20261214');
  });

  it('barPct: 가장 큰 값에 대한 막대 길이(%)', () => {
    expect(barPct(5, 20)).toBe(25);
    expect(barPct(20, 20)).toBe(100);
    expect(barPct(0, 20)).toBe(0);
    expect(barPct(0, 0)).toBe(0);
  });
});

/** 새 필드가 모두 있는 분석 (결정 #40~#47 이후 형식). over로 일부만 바꾼다 */
const analysis = (over: Partial<OnePackAnalysis> = {}): OnePackAnalysis => ({
  date: '20261214', computedAt: '2026-12-14T14:32:07+09:00', minSample: 30, mergeMinPerBill: 4, noKey: 0,
  canceledBills: 3, partlyCanceledCustomers: 2, onePack: stat(120, 0.05), split: stat(40, 0.1),
  partial: { customers: 7, undeliveredRate: 2 / 7 }, noneReceived: 4, undeliveredDiff: null, verdict: 'insufficient', byBillCount: [],
  occurrence: { customers: 0, splitCustomers: 0, splitRate: null, lateBills: 0, byGate: [], byHour: [], byHourPrevDay: [], byBatches: [] },
  workload: { estimated: true, lateBills: 0, minPerBill: 4, totalMin: 0, personHours: 0, byGate: [] },
  ...over,
});
/** 옛 기록 (서버 withRecordDefaults가 새 필드를 null로 채운 꼴) */
const oldRecord = (over: Partial<OnePackAnalysis> = {}) =>
  analysis({ minSample: null, canceledBills: null, partlyCanceledCustomers: null, partial: null, noneReceived: null, ...over });

describe('stampText — 계산 · 기록 시각 (결정 #45)', () => {
  it('오늘이면 "HH:MM 계산", 지난 날짜면 "HH:MM 기록" (KST)', () => {
    expect(stampText('2026-12-14T14:32:07+09:00', true)).toBe('14:32 계산');
    expect(stampText('2026-12-13T23:50:12+09:00', false)).toBe('23:50 기록');
    // UTC로 온 값도 KST로 옮긴다: 14:50Z = 23:50 KST
    expect(stampText('2026-12-13T14:50:00Z', false)).toBe('23:50 기록');
  });
  it('읽을 수 없는 시각이면 null', () => {
    expect(stampText('', true)).toBeNull();
  });
});

describe('sampleOf — 문장의 최소 고객 수 (결정 #40)', () => {
  it('응답의 minSample(계산 당시 값)을 쓴다 — 지금 설정이 달라도', () => {
    expect(sampleOf(analysis({ minSample: 50 }), 30)).toEqual({ n: 50, fromSettings: false });
  });
  it('옛 기록이라 null이면 지금 설정을 쓰고 그렇다고 표시한다', () => {
    expect(sampleOf(oldRecord(), 30)).toEqual({ n: 30, fromSettings: true });
  });
});

describe('canceledText — 판매취소 빌 · 일부 취소 고객 (결정 #41)', () => {
  it('취소 빌 수와 일부 취소 고객 수를 함께 적는다', () => {
    expect(canceledText(analysis())).toBe('판매취소된 빌 3건은 뺐습니다 (빌 일부만 취소된 고객 2명은 남은 빌로 판단).');
  });
  it('일부 취소 고객이 없으면 괄호를 붙이지 않는다', () => {
    expect(canceledText(analysis({ canceledBills: 5, partlyCanceledCustomers: 0 }))).toBe('판매취소된 빌 5건은 뺐습니다.');
  });
  it('취소가 하나도 없으면 0건이라고 적는다', () => {
    expect(canceledText(analysis({ canceledBills: 0, partlyCanceledCustomers: 0 }))).toBe('판매취소된 빌 0건은 뺐습니다.');
  });
  it('옛 기록(null)이면 안내하지 않는다 (옛 기록 안내가 따로 있다)', () => {
    expect(canceledText(oldRecord())).toBeNull();
  });
});

describe('늦게 도착한 빌 라벨 (결정 #42)', () => {
  it('라벨과 설명', () => {
    expect(LATE_BILLS_LABEL).toBe('늦게 도착한 빌');
    expect(LATE_BILLS_DESC).toBe('첫 회차보다 늦게 접수된 빌 — 출국 전 · 미인도 고객 포함, 실제로 합친 건수가 아님');
  });
});

describe('extraGroups — 비교표의 "일부만 도착" · "한 건도 안 옴" 행 (결정 #43)', () => {
  it('일부만 도착은 고객 수 · 미인도 비율, 한 건도 안 옴은 고객 수만 (둘 다 판정 없음)', () => {
    // 2 ÷ 7 = 0.2857 → 28.6%
    expect(extraGroups(analysis())).toEqual([
      { name: '일부만 도착', customers: 7, rate: '28.6%' },
      { name: '한 건도 안 옴', customers: 4, rate: null },
    ]);
  });
  it('일부만 도착 고객이 없어 비율이 null이면 –', () => {
    expect(extraGroups(analysis({ partial: { customers: 0, undeliveredRate: null }, noneReceived: 0 }))).toEqual([
      { name: '일부만 도착', customers: 0, rate: '–' },
      { name: '한 건도 안 옴', customers: 0, rate: null },
    ]);
  });
  it('옛 기록이면 행이 없다', () => {
    expect(extraGroups(oldRecord())).toEqual([]);
  });
});

describe('lateHours — 시간대별 늦게 도착한 빌을 당일 · 전날 접수로 나눔 (결정 #46)', () => {
  it('시마다 당일 · 전날 · 합을 내고, 막대 기준은 합의 최대', () => {
    const occ = analysis({
      occurrence: {
        ...analysis().occurrence,
        byHour: [{ hour: 9, lateBills: 3 }, { hour: 10, lateBills: 5 }, { hour: 22, lateBills: 0 }],
        byHourPrevDay: [{ hour: 9, lateBills: 0 }, { hour: 10, lateBills: 1 }, { hour: 22, lateBills: 7 }],
      },
    }).occurrence;
    // 10시: 5 + 1 = 6, 22시: 0 + 7 = 7 → 최대 7
    expect(lateHours(occ)).toEqual({
      rows: [
        { hour: 9, same: 3, prev: 0, total: 3 },
        { hour: 10, same: 5, prev: 1, total: 6 },
        { hour: 22, same: 0, prev: 7, total: 7 },
      ],
      max: 7,
      split: true,
    });
  });
  it('옛 기록(byHourPrevDay null)은 나누지 않는다 (byHour에 날짜 구분 없이 다 있다)', () => {
    const occ = oldRecord({
      occurrence: { ...analysis().occurrence, byHour: [{ hour: 9, lateBills: 3 }, { hour: 10, lateBills: 5 }], byHourPrevDay: null },
    }).occurrence;
    expect(lateHours(occ)).toEqual({
      rows: [{ hour: 9, same: 3, prev: 0, total: 3 }, { hour: 10, same: 5, prev: 0, total: 5 }],
      max: 5,
      split: false,
    });
  });
});

describe('oldRecordNote — 옛 정의로 계산된 지난 날짜 기록 안내', () => {
  it('새 필드가 없는 옛 기록(partial null)이면 예전 비교 정의임을 알린다', () => {
    const t = oldRecordNote(oldRecord(), 30)!;
    expect(t).toContain('예전 비교 정의');
    expect(t).toContain('일부만 접수된 고객도 원패킹 · 분할 비교에 들어 있고');
    expect(t).toContain('출국 판정은 계획 출발 기준');
    // minSample이 없어 지금 설정으로 적었음을 함께 알린다
    expect(t).toContain('지금 설정(30명)');
  });
  it('새 형식이면 null', () => {
    expect(oldRecordNote(analysis(), 30)).toBeNull();
  });
});
