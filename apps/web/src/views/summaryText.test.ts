import { describe, expect, it } from 'vitest';
import type { AccuracySummary, DailySummary } from '@ax/shared';
import { bandBars, bandNow, durationText, gapText, pickDay, summaryAccuracyText, summaryRows, vocMissingCell, vocMissingNote, worstNoteText, worstText } from './summaryText';

const iso = (hm: string, day = '2026-12-13') => `${day}T${hm}:00+09:00`;
type Row = DailySummary['clusters'][number];
const row = (id: Row['id'], jamMin: number, warnMin = 0): Row => ({ id, name: id, warnMin, jamMin, worst: null, worstNote: 'no-dwell', jamSpans: [], vocTotal: 0, vocMissingHours: 0 });

describe('durationText', () => {
  it('분을 "N시간 M분"으로 옮긴다 (60분 미만은 분만, 딱 떨어지면 시간만)', () => {
    expect(durationText(0)).toBe('0분');
    expect(durationText(40)).toBe('40분');
    expect(durationText(60)).toBe('1시간');
    // 200분 = 3 × 60 + 20
    expect(durationText(200)).toBe('3시간 20분');
  });
});

describe('summaryRows', () => {
  it('정체 시간이 긴 순, 같으면 주의 시간이 긴 순, 그것도 같으면 받은 순서(도면 순서)', () => {
    const clusters = [row('shop', 0, 10), row('tcenter', 40), row('s2g', 0, 30), row('gT1E', 90), row('gT1W', 40, 20), row('gT2', 0, 10)];
    expect(summaryRows(clusters).map((c) => c.id)).toEqual(['gT1E', 'gT1W', 'tcenter', 's2g', 'shop', 'gT2']);
  });

  it('받은 배열은 바꾸지 않는다', () => {
    const clusters = [row('shop', 0), row('gT1E', 90)];
    summaryRows(clusters);
    expect(clusters.map((c) => c.id)).toEqual(['shop', 'gT1E']);
  });
});

describe('worstText', () => {
  it('시각(KST HH:MM)과 그때의 평균 체류 · SLA 대비 비율을 그대로 옮긴다', () => {
    // ratio 1.42 → 142%, 체류 63.6분 → 64분
    expect(worstText({ at: iso('14:20'), avgDwellMin: 63.6, ratio: 1.42 })).toEqual({ at: '14:20', dwell: '64', pct: '142' });
    // 정체가 아니었던 구간도 값이 있다 (SLA의 60%)
    expect(worstText({ at: '2026-12-13T09:10:37+09:00', avgDwellMin: 12, ratio: 0.6 })).toEqual({ at: '09:10', dwell: '12', pct: '60' });
  });

  it('기록이 없으면 null', () => {
    expect(worstText(null)).toBeNull();
  });
});

describe('gapText (결정 #51: 06시부터, 끝은 오늘이면 지금 · 지난 날짜면 24시)', () => {
  // 기대값 변경: 예전 공백은 첫 기록과 마지막 기록 사이만 셌다. 이제 서버 gapMin이 06시부터 끝까지를 세므로 문장에 그 범위를 적는다
  it('지난 날짜: 06시부터 24시까지 중 빈 시간. 원인(서버 꺼짐 · 수집 멈춤)은 단정하지 않는다', () => {
    const t = gapText(42, false)!;
    expect(t).toBe('06시부터 24시까지 중 기록이 42분 비어 있습니다 (첫 기록 전 · 마지막 기록 뒤 포함). 그 시간의 주의 · 정체 · VOC는 아래 수치에 들어 있지 않습니다.');
    expect(t).not.toMatch(/서버가 꺼|수집이 멈/);
    // 230분 = 3시간 50분
    expect(gapText(230, false)).toContain('기록이 3시간 50분 비어 있습니다');
    // 기록이 하나도 없는 지난 날: 06~24시 = 1080분 = 18시간
    expect(gapText(1080, false)).toContain('06시부터 24시까지 중 기록이 18시간 비어 있습니다');
  });

  it('오늘: 06시부터 지금까지 중 빈 시간', () => {
    // 서버가 준 660분 = 11 × 60 → '11시간'으로 옮기기만 한다
    expect(gapText(660, true)).toMatch(/^06시부터 지금까지 중 기록이 11시간 비어 있습니다/);
  });

  it('빈 시간이 없으면 안내도 없다', () => {
    expect(gapText(0, false)).toBeNull();
    expect(gapText(0, true)).toBeNull();
  });
});

describe('worstNoteText (결정 #48: 기록 없음 · 체류 빌 없음 구분)', () => {
  it('worst가 없는 이유를 적는다', () => {
    expect(worstNoteText('no-record')).toBe('기록 없음');
    expect(worstNoteText('no-dwell')).toBe('체류 빌 없음');
    expect(worstNoteText(null)).toBe('–');
  });
});

describe('VOC 빠진 시간 (결정 #49)', () => {
  it('구간 칸: 표본이 빠진 시가 있으면 "N시간 표본 빠짐", 없으면 null', () => {
    expect(vocMissingCell(3)).toBe('3시간 표본 빠짐');
    expect(vocMissingCell(0)).toBeNull();
  });
  it('합계 안내: 06시부터 구간 기록이 하나도 없던 시 수', () => {
    expect(vocMissingNote(5, false)).toBe('06시부터 24시까지 중 5시간은 기록이 없어 그 시간의 VOC가 합계에 빠져 있습니다 (0건이 아니라 알 수 없음).');
    expect(vocMissingNote(2, true)).toBe('06시부터 지금까지 중 2시간은 기록이 없어 그 시간의 VOC가 합계에 빠져 있습니다 (0건이 아니라 알 수 없음).');
    expect(vocMissingNote(0, false)).toBeNull();
  });
});

describe('summaryAccuracyText', () => {
  const acc = (over: Partial<AccuracySummary> = {}): AccuracySummary => ({
    n: 184, nH1: 184, nH2: 180, minBuckets: 6, arrivalsWape: { h1: 0.12, h2: 0.19 }, jamPrecision: 6 / 7, jamRecall: 0.75,
    actualProxy: 'goods-dwell', targetFromSettings: false, from: iso('00:00'), to: iso('23:59'), spanFrom: iso('00:00'), spanTo: iso('23:30'), ...over,
  });

  // 결정 #25 · #27 · #28: 인도장 예측 화면의 정확도 한 줄과 같은 기준 — 오차 옆에 표본(nH1), 정체 기준은 목표 × 2, 실제 값은 대용값, 기간은 실제 비교 구간
  it('서버 값을 그대로 옮기고 표본 · 실제 비교 기간 · 실제 값의 뜻을 함께 적는다', () => {
    // 6 ÷ 7 = 0.857 → 86%. 오차 표본은 nH1 180개 (n 184와 구별). 실제 비교 00:00~23:30
    expect(summaryAccuracyText(acc({ nH1: 180 }))).toEqual({
      text: '1시간 전 예측 오차 12% (도착 건수 · 구간 180개) · 정체 예고의 86% 적중 · 정체(목표 대기 2배 초과) 구간의 75%를 미리 예고',
      basis: '00:00~23:30 인도장 × 30분 구간 184개 비교 · 실제 = 물건이 인도장에 머문 시간, 대용값',
    });
  });

  it('하루 끝(다음 날 0시)에 끝나면 24:00으로 적는다', () => {
    expect(summaryAccuracyText(acc({ spanFrom: iso('06:00'), spanTo: iso('00:00', '2026-12-14') })).basis).toMatch(/^06:00~24:00 /);
  });

  it('옛 기록을 지금 목표로 판정했으면 근거에 붙인다 (결정 #50)', () => {
    expect(summaryAccuracyText(acc({ targetFromSettings: true })).basis).toMatch(/ · 옛 기록은 지금 목표로 판정$/);
  });

  it('비교한 구간이 없으면(null) 0%가 아니라 기록 없음으로 적는다', () => {
    const t = summaryAccuracyText(null);
    expect(t.text).toBe('비교할 예측 기록이 없습니다 (집계 중이거나 기록 없음)');
    expect(t.basis).toBeNull();
  });

  it('비교 구간이 최소보다 적으면 비율 대신 "비교 구간 부족" (결정 #58)', () => {
    // 이전 기대값은 비율마다 "낼 수 없음"을 적었다. step 3부터 서버가 n < minBuckets면 비율을 null로 보내므로 그 이유를 한 번에 적는다
    const t = summaryAccuracyText(acc({ n: 3, nH1: 3, nH2: 0, arrivalsWape: { h1: null, h2: null }, jamPrecision: null, jamRecall: null }));
    expect(t.text).toBe('비교 구간 부족 (구간 3개, 최소 6개) — 오차 · 적중 비율을 내지 않습니다');
    expect(t.basis).toBe('00:00~23:30 인도장 × 30분 구간 3개 비교 · 실제 = 물건이 인도장에 머문 시간, 대용값');
    expect(t.text).not.toContain('0%');
  });

  it('구간이 충분해도 낼 수 없는 부분은 0%가 아니라 그 사실을 적는다', () => {
    const t = summaryAccuracyText(acc({ nH1: 0, arrivalsWape: { h1: null, h2: 0.2 }, jamPrecision: null, jamRecall: null }));
    expect(t.text).toBe('1시간 전 예측 오차를 낼 수 없음 (구간 0개) · 정체 예고 없음 · 정체(목표 대기 2배 초과) 구간 없음');
    expect(t.text).not.toContain('0%');
  });
});

describe('bandBars', () => {
  // 띠는 06:00~24:00 = 18시간 = 1080분
  it('정체 구간을 띠 너비에 대한 비율(0~1)로 옮긴다', () => {
    // 06:00~07:30 → 시작 0, 너비 90 ÷ 1080 · 15:00~15:40 → 시작 540 ÷ 1080 = 0.5, 너비 40 ÷ 1080
    const b = bandBars('20261213', [[iso('06:00'), iso('07:30')], [iso('15:00'), iso('15:40')]], 6, 24);
    expect(b.before).toBe(false);
    expect(b.bars).toHaveLength(2);
    expect(b.bars[0]).toMatchObject({ x: 0, from: '06:00', to: '07:30' });
    expect(b.bars[0]!.w).toBeCloseTo(90 / 1080, 10);
    expect(b.bars[1]!.x).toBeCloseTo(0.5, 10);
    expect(b.bars[1]!.w).toBeCloseTo(40 / 1080, 10);
  });

  it('띠 시작(06시) 전의 정체는 잘라 내고 있었다는 사실만 알린다. 표시 시각은 원래 값', () => {
    // 05:40~06:20 → 띠에는 06:00~06:20(20분)만 · 03:00~03:30 → 띠에 없음
    const b = bandBars('20261213', [[iso('03:00'), iso('03:30')], [iso('05:40'), iso('06:20')]], 6, 24);
    expect(b.before).toBe(true);
    expect(b.bars).toHaveLength(1);
    expect(b.bars[0]).toMatchObject({ x: 0, from: '05:40', to: '06:20' });
    expect(b.bars[0]!.w).toBeCloseTo(20 / 1080, 10);
  });

  it('자정까지 이어진 정체는 띠 끝에서 끝난다 (끝 시각은 24:00으로 적는다)', () => {
    // 23:30~24:00 → 시작 1050 ÷ 1080, 너비 30 ÷ 1080
    const b = bandBars('20261213', [[iso('23:30'), iso('00:00', '2026-12-14')]], 6, 24);
    expect(b.bars[0]!.x + b.bars[0]!.w).toBeCloseTo(1, 10);
    expect(b.bars[0]).toMatchObject({ from: '23:30', to: '24:00' });
  });

  it('정체가 없으면 빈 띠', () => {
    expect(bandBars('20261213', [], 6, 24)).toEqual({ bars: [], before: false });
  });
});

describe('bandNow', () => {
  it('그날이 오늘이면 지금의 위치: 14:30 → (14.5 − 6) ÷ 18', () => {
    expect(bandNow('20261213', Date.parse(iso('14:30')), 6, 24)).toBeCloseTo(8.5 / 18, 10);
  });
  it('띠 시작 전이면 0', () => {
    expect(bandNow('20261213', Date.parse(iso('04:00')), 6, 24)).toBe(0);
  });
  it('지난 날짜 · 앞으로 올 날짜면 null (띠 전체를 그린다)', () => {
    expect(bandNow('20261213', Date.parse(iso('00:00', '2026-12-14')), 6, 24)).toBeNull();
    expect(bandNow('20261213', Date.parse(iso('23:59', '2026-12-12')), 6, 24)).toBeNull();
  });
});

describe('pickDay', () => {
  const days = ['20261212', '20261213', '20261214'];
  it('주소에 날짜가 없으면 가장 최근 날짜', () => {
    expect(pickDay(days, undefined)).toBe('20261214');
  });
  it('주소의 날짜가 YYYYMMDD 꼴이면 목록에 없어도 그대로 쓴다 (없는 날은 서버가 알려 준다)', () => {
    expect(pickDay(days, '20261213')).toBe('20261213');
    expect(pickDay(days, '20261101')).toBe('20261101');
  });
  it('꼴이 다르면 버리고 가장 최근 날짜', () => {
    expect(pickDay(days, 'abc')).toBe('20261214');
  });
  it('기록이 있는 날이 하나도 없으면 null', () => {
    expect(pickDay([], undefined)).toBeNull();
  });
});
