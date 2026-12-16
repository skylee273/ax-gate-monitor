import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { CLUSTERS, type ClusterId, type Level } from '@ax/shared';
import type { HistoryRecord } from './history.js';
import { buildDailySummary, registerSummaryRoutes } from './summary.js';

const MIN = 60_000;
const DAY = '20261214';
/** 14일 KST HH:MM:SS → epoch ms */
const at = (hms: string, day = '2026-12-14') => Date.parse(`${day}T${hms}+09:00`);
const iso = (hms: string, day = '2026-12-14') => `${day}T${hms}+09:00`;

const NAMES = Object.fromEntries(CLUSTERS.map((c) => [c.id, c.name])) as Record<ClusterId, string>;
const TARGET_WAIT = 10;
/** 지난 날짜 요약용 현재 시각 (14일보다 뒤): 기록 공백 · VOC 빠진 시간은 그날 06:00 ~ 24:00으로 센다 (결정 #51 · #49) */
const PAST = Date.parse('2026-12-20T12:00:00+09:00');

type Item = Extract<HistoryRecord, { kind: 'clusters' }>['items'][number];
const item = (id: ClusterId, level: Level, ratio: number, avgDwellMin = ratio * 20, voc1h = 0): Item => ({ id, count: 5, avgDwellMin, ratio, level, voc1h });
const clusters = (t: number, ...items: Item[]): HistoryRecord => ({ kind: 'clusters', t, items });
const insight = (t: number, headline: string): HistoryRecord => ({ kind: 'insight', t, headline, source: 'rule' });
const forecast = (t: number, bucketStart: number, arrivals: number, waitMin = 3): HistoryRecord => ({
  kind: 'forecast', t, gate: 'T1E', bucketStart, arrivals, pickups: arrivals, waitMin, requiredCounters: 4, counters: 6,
});
const actual = (t: number, bucketStart: number, arrivals: number, avgWaitMin: number | null = 5): HistoryRecord => ({
  kind: 'actual', t, gate: 'T1E', bucketStart, arrivals, delivered: arrivals, avgWaitMin,
});

const cluster = (s: ReturnType<typeof buildDailySummary>, id: ClusterId) => s.clusters.find((c) => c.id === id)!;

/**
 * 손으로 만든 하루 (T1 인도장 동). 기록 시각은 실제처럼 칸 경계보다 37초 늦다.
 *   10:00 원활 0.8 │ 10:10 주의 1.2 │ 10:20 정체 2.1 │ 10:30 정체 2.6 │ 10:40 주의 1.5
 *   10:50 · 11:00 기록 없음 (수집 멈춤 또는 서버 꺼짐)
 *   11:10 정체 2.2 │ 11:20 원활 → 같은 칸 11:25에 정체 2.2로 다시 기록(재시작) │ 11:30 원활 0.9
 */
const DAY_RECORDS: HistoryRecord[] = [
  clusters(at('10:00:37'), item('gT1E', 'ok', 0.8), item('tcenter', 'ok', 0.5)),
  clusters(at('10:10:37'), item('gT1E', 'warn', 1.2), item('tcenter', 'ok', 0.5)),
  clusters(at('10:20:37'), item('gT1E', 'jam', 2.1, 42), item('tcenter', 'ok', 0.5)),
  clusters(at('10:30:37'), item('gT1E', 'jam', 2.6, 52), item('tcenter', 'ok', 0.6)),
  clusters(at('10:40:37'), item('gT1E', 'warn', 1.5), item('tcenter', 'ok', 0.5)),
  clusters(at('11:10:37'), item('gT1E', 'jam', 2.2), item('tcenter', 'ok', 0.5)),
  clusters(at('11:20:05'), item('gT1E', 'ok', 0.9), item('tcenter', 'ok', 0.5)),
  clusters(at('11:25:00'), item('gT1E', 'jam', 2.2), item('tcenter', 'ok', 0.5)),
  clusters(at('11:30:37'), item('gT1E', 'ok', 0.9), item('tcenter', 'ok', 0.5)),
];

describe('buildDailySummary', () => {
  it('주의 · 정체 시간(분) = 그 등급이었던 10분 칸 수 × 10. 같은 칸에 두 번 쓰였으면 뒤의 것만 센다', () => {
    const s = buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, PAST);
    expect(s.date).toBe(DAY);
    const g = cluster(s, 'gT1E');
    expect(g.name).toBe('T1 인도장 동');
    // 주의: 10:10, 10:40 → 2칸 = 20분
    expect(g.warnMin).toBe(20);
    // 정체: 10:20, 10:30, 11:10, 11:20(뒤의 기록) → 4칸 = 40분
    expect(g.jamMin).toBe(40);
    expect(cluster(s, 'tcenter')).toMatchObject({ warnMin: 0, jamMin: 0, jamSpans: [] });
  });

  it('정체 구간: 10분 칸이 이어지면 한 구간으로 묶고, 칸 경계 시각으로 적는다 (길이 합 = jamMin)', () => {
    const g = cluster(buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, PAST), 'gT1E');
    expect(g.jamSpans).toEqual([
      [iso('10:20:00'), iso('10:40:00')],
      [iso('11:10:00'), iso('11:30:00')],
    ]);
  });

  it('정체 사이에 기록이 빈 칸이 있으면 구간을 잇지 않는다 (그 시간은 알 수 없음)', () => {
    const recs = [clusters(at('12:00:10'), item('s2g', 'jam', 2.4)), clusters(at('12:20:10'), item('s2g', 'jam', 2.4))];
    const c = cluster(buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST), 's2g');
    expect(c.jamMin).toBe(20);
    expect(c.jamSpans).toEqual([
      [iso('12:00:00'), iso('12:10:00')],
      [iso('12:20:00'), iso('12:30:00')],
    ]);
  });

  it('가장 나빴던 시각 = 비율이 가장 높았던 기록의 시각과 그때 값. 같으면 먼저 온 것', () => {
    const s = buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, PAST);
    expect(cluster(s, 'gT1E').worst).toEqual({ at: iso('10:30:37'), avgDwellMin: 52, ratio: 2.6 });
    // 통합물류센터: 0.5가 여러 번, 10:30에 0.6 한 번
    expect(cluster(s, 'tcenter').worst).toEqual({ at: iso('10:30:37'), avgDwellMin: 12, ratio: 0.6 });
    const tie = [clusters(at('09:00:00'), item('shop', 'warn', 1.3, 20)), clusters(at('09:10:00'), item('shop', 'warn', 1.3, 21))];
    expect(cluster(buildDailySummary(DAY, tie, NAMES, TARGET_WAIT, PAST), 'shop').worst).toEqual({ at: iso('09:00:00'), avgDwellMin: 20, ratio: 1.3 });
  });

  it('worst가 null인 이유를 구분한다: 그 구간 기록이 없음(no-record) · 기록은 있으나 체류 빌이 줄곧 0(no-dwell) (결정 #48)', () => {
    const recs = [clusters(at('10:00:00'), item('shop', 'ok', 0, 0), item('gT1E', 'jam', 2.1, 42))];
    const s = buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST);
    // shop: 기록 1건(10시대) · 비율 0 → no-dwell. VOC 빠진 시간 = 06 ~ 23시 18시간 중 10시 표본 하나 → 17
    expect(cluster(s, 'shop')).toEqual({
      id: 'shop', name: 'T1 면세매장', warnMin: 0, jamMin: 0, worst: null, worstNote: 'no-dwell', jamSpans: [], vocTotal: 0, vocMissingHours: 17,
    });
    // gT2: 그날 기록에 이 구간이 한 번도 없음 → no-record, 18시간 모두 빠짐
    expect(cluster(s, 'gT2')).toMatchObject({ worst: null, worstNote: 'no-record', vocMissingHours: 18 });
    // worst가 있으면 worstNote는 null
    expect(cluster(s, 'gT1E')).toMatchObject({ worst: { ratio: 2.1 }, worstNote: null });
    // 구간은 도면 순서대로 모두 나온다
    expect(s.clusters.map((c) => c.id)).toEqual(CLUSTERS.map((c) => c.id));
  });

  it('기록 공백(분): 지난 날짜는 06:00 ~ 24:00 중 기록이 덮지 않은 시간 (결정 #51)', () => {
    // 손계산 예 (step 문서): 기록이 10:00 ~ 17:00뿐(10:00 ~ 16:50 칸 42개) → 06~10시 240분 + 17~24시 420분 = 660분
    const day = Array.from({ length: 42 }, (_, i) => clusters(at('10:00:30') + i * 10 * MIN, item('shop', 'ok', 0.5)));
    expect(buildDailySummary(DAY, day, NAMES, TARGET_WAIT, PAST).gapMin).toBe(660);
    // DAY_RECORDS: 기록 있는 칸 8개(10:00 ~ 10:40, 11:10 ~ 11:30, 11:20 칸은 2건이어도 1칸) = 80분 → 1080 − 80 = 1000
    expect(buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, PAST).gapMin).toBe(1000);
    // 09:00 · 13:00 두 칸뿐 → 1080 − 20 = 1060
    const far = [clusters(at('09:00:00'), item('shop', 'ok', 0.5)), clusters(at('13:00:00'), item('shop', 'ok', 0.5))];
    expect(buildDailySummary(DAY, far, NAMES, TARGET_WAIT, PAST).gapMin).toBe(1060);
    // 06:00 전 칸(05:50)은 세지 않는다 → 06:00 칸 하나만 덮음 = 1070
    const early = [clusters(at('05:50:00'), item('shop', 'ok', 0.5)), clusters(at('06:00:20'), item('shop', 'ok', 0.5))];
    expect(buildDailySummary(DAY, early, NAMES, TARGET_WAIT, PAST).gapMin).toBe(1070);
  });

  it('기록 공백(분): 오늘이면 06:00 ~ 지금까지만 센다 (결정 #51)', () => {
    // 지금 11:35: 06:00 ~ 11:35 = 335분. 덮은 시간 = 7칸 × 10 + 11:30 칸 중 지금까지 5분 = 75 → 260
    expect(buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, at('11:35:00')).gapMin).toBe(260);
    // 지금 13:00: 06:00 ~ 13:00 = 420분 − 80 = 340 (마지막 기록 뒤 11:40 ~ 13:00 80분도 공백)
    expect(buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, at('13:00:00')).gapMin).toBe(340);
    // 06:00 전이면 셀 시간이 없다 → 0
    expect(buildDailySummary(DAY, [clusters(at('05:00:00'), item('shop', 'ok', 0.5))], NAMES, TARGET_WAIT, at('05:30:00')).gapMin).toBe(0);
  });

  it('VOC 합계: 시(時)마다 그 시의 마지막 표본의 voc1h를 더한다 (결정 #49, 6칸 조건 없음)', () => {
    const v = (hms: string, voc1h: number) => clusters(at(hms), item('gT1E', 'ok', 0.5, 10, voc1h));
    // 손계산 예 (step 문서): 10:50 · 11:40 · 12:50 표본 → 세 시 모두 더함 5 + 2 + 7 = 14 (예전에는 11:40이 10:50과 50분이라 빠졌다)
    const ex = [v('10:50:20', 5), v('11:40:20', 2), v('12:50:20', 7)];
    const c = cluster(buildDailySummary(DAY, ex, NAMES, TARGET_WAIT, PAST), 'gT1E');
    expect(c.vocTotal).toBe(14);
    // 06 ~ 23시 18시간 중 표본 있는 시 3개 → 빠짐 15시간
    expect(c.vocMissingHours).toBe(15);
    // 같은 시 안에서는 마지막 표본만: 9시 09:50 → 3, 10시 10:00(4) · 10:50(5) 중 5, 12시 7 → 15
    const base = [v('09:50:20', 3), v('10:00:20', 4), v('10:50:20', 5), v('12:50:20', 7)];
    expect(cluster(buildDailySummary(DAY, base, NAMES, TARGET_WAIT, PAST), 'gT1E').vocTotal).toBe(15);
    // 11시대 표본이 11:20뿐이어도 더한다 (예전에는 10:50과 30분이라 건너뛰어 15였다) → 17
    const overlap = [...base.slice(0, 3), v('11:20:20', 2), base[3]!];
    expect(cluster(buildDailySummary(DAY, overlap, NAMES, TARGET_WAIT, PAST), 'gT1E').vocTotal).toBe(17);
  });

  it('VOC 빠진 시간: 오늘이면 06시 ~ 지금이 속한 시까지 중 표본이 없는 시 (0건으로 세지 않음)', () => {
    const v = (hms: string, voc1h: number) => clusters(at(hms), item('gT1E', 'ok', 0.5, 10, voc1h));
    // 지금 12:55 → 06 ~ 12시 7시간, 표본 10 · 11 · 12시 → 빠짐 4 (06 · 07 · 08 · 09시)
    const recs = [v('10:50:20', 5), v('11:40:20', 2), v('12:50:20', 7)];
    expect(cluster(buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, at('12:55:00')), 'gT1E')).toMatchObject({ vocTotal: 14, vocMissingHours: 4 });
    // 06시 전 표본(05:50)은 더하되 빠진 시간 계산 범위에는 들지 않는다
    const early = [v('05:50:20', 1), v('06:10:20', 2)];
    expect(cluster(buildDailySummary(DAY, early, NAMES, TARGET_WAIT, at('06:30:00')), 'gT1E')).toMatchObject({ vocTotal: 3, vocMissingHours: 0 });
  });

  it('다른 날짜의 clusters · insight 기록은 세지 않는다 (KST 자정 기준)', () => {
    const recs = [
      clusters(at('23:50:00', '2026-12-13'), item('gT1E', 'jam', 3)),
      insight(at('23:55:00', '2026-12-13'), '어제 문장'),
      clusters(at('00:00:00'), item('gT1E', 'jam', 2.5)),
      insight(at('00:01:00'), '오늘 문장'),
      clusters(at('00:00:00', '2026-12-15'), item('gT1E', 'jam', 4)),
      insight(at('00:00:00', '2026-12-15'), '내일 문장'),
    ];
    const s = buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST);
    expect(cluster(s, 'gT1E')).toMatchObject({ jamMin: 10, jamSpans: [[iso('00:00:00'), iso('00:10:00')]], worst: { ratio: 2.5 } });
    expect(s.headlines).toEqual([{ at: iso('00:01:00'), text: '오늘 문장' }]);
    // 결정 #51: 공백은 06:00 ~ 24:00으로 센다. 00:00 칸은 그 앞이라 덮는 시간이 없다 → 1080 (예전 기준은 0)
    expect(s.gapMin).toBe(1080);
  });

  it('헤드라인: 시간순, 바로 앞과 같은 문장은 뺀다 (떨어져서 다시 나온 것은 남긴다)', () => {
    const recs = [
      insight(at('10:20:00'), 'T1 인도장 동 정체'),
      insight(at('10:00:00'), '전 구간 원활'),
      insight(at('10:10:00'), '전 구간 원활'),
      insight(at('10:30:00'), 'T1 인도장 동 정체'),
      insight(at('10:40:00'), '전 구간 원활'),
    ];
    expect(buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST).headlines).toEqual([
      { at: iso('10:00:00'), text: '전 구간 원활' },
      { at: iso('10:20:00'), text: 'T1 인도장 동 정체' },
      { at: iso('10:40:00'), text: '전 구간 원활' },
    ]);
  });

  it('예측 정확도: 구간 시작이 그날인 것만 비교한다 (기록 시각이 전날 · 다음 날이어도 포함)', () => {
    const recs = [
      // 00:30 구간: 1시간 전 예측은 전날 23:31에 기록 (예측 8, 실제 10 → 오차 2)
      forecast(at('23:31:00', '2026-12-13'), at('00:30:00'), 8),
      actual(at('01:00:40'), at('00:30:00'), 10),
      // 10:00 구간: 1시간 전 예측 12, 실제 10 → 오차 2
      forecast(at('09:01:00'), at('10:00:00'), 12),
      actual(at('10:30:40'), at('10:00:00'), 10),
      // 23:30 구간: 실제 값은 다음 날 00:00에 기록 (2시간 전 예측 6, 실제 5 → 오차 1)
      forecast(at('21:31:00'), at('23:30:00'), 6),
      actual(at('00:00:40', '2026-12-15'), at('23:30:00'), 5),
      // 다음 날 00:00 구간은 제외
      forecast(at('23:01:00'), at('00:00:00', '2026-12-15'), 50),
      actual(at('00:30:40', '2026-12-15'), at('00:00:00', '2026-12-15'), 10),
    ];
    const a = buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST).accuracy!;
    // 결정 #58: 비교 구간 3개 < 최소 6개 → 비율은 모두 null, 표본 수는 그대로 (예전에는 h1 · h2 오차 0.2를 냈다)
    expect(a.n).toBe(3);
    expect([a.nH1, a.nH2]).toEqual([2, 1]);
    expect(a.minBuckets).toBe(6);
    expect(a.arrivalsWape).toEqual({ h1: null, h2: null });
    expect(a.jamPrecision).toBeNull();
    expect(a.jamRecall).toBeNull();
    expect(a.from).toBe(iso('00:00:00'));
    // 결정 #27: 실제 비교된 첫 구간 00:30 ~ 마지막 구간 끝 24:00(다음 날 00:00)
    expect(a.spanFrom).toBe(iso('00:30:00'));
    expect(a.spanTo).toBe(iso('00:00:00', '2026-12-15'));
    expect(a).not.toHaveProperty('jamForecast');
  });

  it('예측 정확도: 비교 구간이 6개 이상이면 비율을 낸다 (결정 #58, 스냅샷과 같은 최소 표본)', () => {
    // 10:00 ~ 12:30 6구간, 1시간 전 예측 12 · 실제 10 → 오차 12 ÷ 60 = 0.2
    const recs = [0, 1, 2, 3, 4, 5].flatMap((i) => {
      const b = at('10:00:00') + i * 30 * MIN;
      return [forecast(b - 59 * MIN, b, 12), actual(b + 31 * MIN, b, 10)];
    });
    const a = buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST).accuracy!;
    expect(a.n).toBe(6);
    expect(a.arrivalsWape.h1).toBeCloseTo(0.2);
    expect(a.arrivalsWape.h2).toBeNull();
    expect([a.spanFrom, a.spanTo]).toEqual([iso('10:00:00'), iso('13:00:00')]);
  });

  it('예측 정확도: 기록 시점 목표 대기로 적중을 판정하고, 옛 기록(목표 없음)은 지금 설정으로 보고 표시한다 (결정 #50)', () => {
    // 6구간, 구간 0만 예측 대기 45분 · 실제 평균 30분. 기록 목표 20분 → 예고 45 > 40, 실제 30 ≤ 40 → 적중 0
    const make = (target: number | undefined) => [0, 1, 2, 3, 4, 5].flatMap((i) => {
      const b = at('10:00:00') + i * 30 * MIN;
      const f = forecast(b - 59 * MIN, b, 10, i === 0 ? 45 : 3) as Extract<HistoryRecord, { kind: 'forecast' }>;
      return [target === undefined ? f : { ...f, targetWaitMin: target }, actual(b + 31 * MIN, b, 10, i === 0 ? 30 : 5)];
    });
    const recorded = buildDailySummary(DAY, make(20), NAMES, TARGET_WAIT, PAST).accuracy!;
    expect(recorded.jamPrecision).toBe(0);
    expect(recorded.targetFromSettings).toBe(false);
    // 옛 기록 → 지금 설정 10분: 예고 45 > 20, 실제 30 > 20 → 적중
    const old = buildDailySummary(DAY, make(undefined), NAMES, TARGET_WAIT, PAST).accuracy!;
    expect(old.jamPrecision).toBe(1);
    expect(old.targetFromSettings).toBe(true);
  });

  it('비교할 구간이 하나도 없으면 accuracy는 null (0%로 보이지 않게)', () => {
    expect(buildDailySummary(DAY, DAY_RECORDS, NAMES, TARGET_WAIT, PAST).accuracy).toBeNull();
    // 예측만 있고 실제 값이 없는 경우
    expect(buildDailySummary(DAY, [forecast(at('09:01:00'), at('10:00:00'), 12)], NAMES, TARGET_WAIT, PAST).accuracy).toBeNull();
  });

  it('합계: 정체가 있었던 구간 수 · 구간별 정체 시간의 합 · 구간별 VOC의 합 (화면이 다시 더하지 않게 서버가 준다)', () => {
    // gT1E: 정체 10:00, 10:10 → 20분, VOC 표본 10:10(3건) 하나 · s2g: 정체 10:10 → 10분, VOC 2건 · tcenter: 주의만, VOC 4건
    const recs = [
      clusters(at('10:00:10'), item('gT1E', 'jam', 2.1, 42, 1), item('s2g', 'ok', 0.5, 10, 0), item('tcenter', 'warn', 1.2, 24, 9)),
      clusters(at('10:10:10'), item('gT1E', 'jam', 2.3, 46, 3), item('s2g', 'jam', 2.2, 44, 2), item('tcenter', 'warn', 1.2, 24, 4)),
    ];
    const s = buildDailySummary(DAY, recs, NAMES, TARGET_WAIT, PAST);
    // vocMissingHours(결정 #49): 06 ~ 23시 18시간 중 구간 기록이 하나라도 있는 시 1개(10시) → 17
    expect(s.totals).toEqual({ jamClusters: 2, jamMin: 30, vocTotal: 9, vocMissingHours: 17 });
    expect(s.totals.jamMin).toBe(s.clusters.reduce((n, c) => n + c.jamMin, 0));
    expect(buildDailySummary(DAY, [], NAMES, TARGET_WAIT, PAST).totals).toEqual({ jamClusters: 0, jamMin: 0, vocTotal: 0, vocMissingHours: 18 });
  });

  it('기록이 하나도 없어도 빈 요약을 돌려준다 (404 판단은 라우트 몫)', () => {
    const s = buildDailySummary(DAY, [], NAMES, TARGET_WAIT, PAST);
    // 결정 #51: 기록이 없으면 06:00 ~ 24:00 전부 공백 (예전 기준은 0)
    expect(s).toMatchObject({ date: DAY, headlines: [], accuracy: null, gapMin: 1080 });
    expect(s.clusters).toHaveLength(CLUSTERS.length);
  });
});

describe('GET /api/summary · /api/summary/days', () => {
  let app: FastifyInstance;
  afterEach(() => app.close());

  /** 날짜별 파일을 흉내 낸 가짜 이력: 기록의 t가 속한 KST 날짜로 나눈다 */
  function setup(byDay: Record<string, HistoryRecord[]>, now = at('12:00:00')) {
    const calls: [string, string][] = [];
    app = Fastify();
    registerSummaryRoutes(app, {
      history: {
        days: async () => Object.keys(byDay).sort(),
        read: async (from, to) => {
          calls.push([from, to]);
          return Object.entries(byDay).filter(([d]) => d >= from && d <= to).flatMap(([, r]) => r).sort((a, b) => a.t - b.t);
        },
      },
      now: () => now,
      targetWaitMin: () => TARGET_WAIT,
    });
    return calls;
  }

  it('date가 없으면 오늘(주어진 현재 시각의 KST 날짜) 요약', async () => {
    setup({ [DAY]: DAY_RECORDS });
    const res = await app.inject({ method: 'GET', url: '/api/summary' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.date).toBe(DAY);
    // 결정 #51: 오늘(지금 12:00) → 06:00 ~ 12:00 360분 − 기록 칸 8개 80분 = 280 (예전 기준 20)
    expect(body.gapMin).toBe(280);
    expect(body.clusters.find((c: { id: string }) => c.id === 'gT1E').jamMin).toBe(40);
  });

  it('자정 직후(KST)에는 새 날짜가 오늘이다', async () => {
    setup({ [DAY]: DAY_RECORDS }, at('00:00:30', '2026-12-15'));
    expect((await app.inject({ method: 'GET', url: '/api/summary' })).statusCode).toBe(404);
  });

  it('date를 주면 그날 요약. 정확도 짝을 맞추려고 앞뒤 하루를 함께 읽는다', async () => {
    const calls = setup({
      '20261213': [forecast(at('23:31:00', '2026-12-13'), at('00:30:00'), 8)],
      [DAY]: [actual(at('01:00:40'), at('00:30:00'), 10)],
    }, at('12:00:00', '2026-12-20'));
    const res = await app.inject({ method: 'GET', url: `/api/summary?date=${DAY}` });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([['20261213', '20261215']]);
    expect(res.json().accuracy.n).toBe(1);
  });

  it('그날 기록이 하나도 없으면 404 (앞뒤 날짜에만 기록이 있어도)', async () => {
    setup({ '20261213': DAY_RECORDS.map((r) => ({ ...r, t: r.t - 24 * 60 * MIN })) });
    const res = await app.inject({ method: 'GET', url: `/api/summary?date=${DAY}` });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain('기록이 없습니다');
  });

  it('date 형식이 틀리거나 없는 날짜면 400', async () => {
    setup({ [DAY]: DAY_RECORDS });
    for (const bad of ['2026-12-14', '2026121', '20261314', '20260230', 'today']) {
      expect((await app.inject({ method: 'GET', url: `/api/summary?date=${bad}` })).statusCode, bad).toBe(400);
    }
  });

  it('/api/summary/days는 이력이 있는 날짜 목록 (오래된 것부터)', async () => {
    setup({ '20261213': [], [DAY]: DAY_RECORDS });
    const res = await app.inject({ method: 'GET', url: '/api/summary/days' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(['20261213', DAY]);
  });
});
