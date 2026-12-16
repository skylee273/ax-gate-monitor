import { describe, expect, it } from 'vitest';
import { CLUSTERS, parseDbTime, type ClusterId, type FlowLinkCount, type Level } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import { laggedCorrelation, networkOf, parseHm, sankeyOf, timelineOf } from './analysis.js';

const DATE = '20261216';
const at = (hm: string, date = DATE) => parseDbTime(`${date}${hm.replace(':', '')}`);

type Item = Extract<HistoryRecord, { kind: 'clusters' }>['items'][number];
/** 모든 구간이 기본값(count 1 · ratio 0.5 · ok)이고 over로 일부를 바꾼 clusters 기록 */
const clusters = (t: number, over: Partial<Record<ClusterId, Partial<Item>>> = {}): HistoryRecord => ({
  kind: 'clusters', t,
  items: CLUSTERS.map((c) => ({ id: c.id, count: 1, avgDwellMin: 5, ratio: 0.5, level: 'ok' as Level, voc1h: 0, ...over[c.id] })),
});
const link = (from: FlowLinkCount['from'], to: FlowLinkCount['to'], count: number, bySaleType: FlowLinkCount['bySaleType'], byGate: FlowLinkCount['byGate']): FlowLinkCount =>
  ({ from, to, count, bySaleType, byGate });
const flows = (hour: number, links: FlowLinkCount[], date = DATE): HistoryRecord =>
  ({ kind: 'flows', t: at(`${String(hour).padStart(2, '0')}:00`, date), hour, links });

describe('parseHm', () => {
  it('HH:MM → 분, 24:00까지. 형식이 틀리면 null', () => {
    expect(parseHm('00:00')).toBe(0);
    expect(parseHm('09:30')).toBe(570);
    expect(parseHm('24:00')).toBe(1440);
    for (const bad of ['9:30', '24:10', '12:60', '1230', '', 'ab:cd']) expect(parseHm(bad), bad).toBeNull();
  });
});

describe('timelineOf — clusters 기록 → 10분 칸 시계열', () => {
  it('칸 시작 시각으로 맞추고, 같은 칸에 두 건이면 나중 것. 시간순, 다른 종류는 무시', () => {
    const recs: HistoryRecord[] = [
      clusters(at('10:14'), { shop: { count: 7 } }),
      clusters(at('10:03'), { shop: { count: 3 } }),
      clusters(at('10:07'), { shop: { count: 4, ratio: 1.2, level: 'warn', voc1h: 2 } }),
      { kind: 'insight', t: at('10:05'), headline: 'x', source: 'rule' },
    ];
    const tl = timelineOf(DATE, recs);
    expect(tl.date).toBe(DATE);
    expect(tl.stepMin).toBe(10);
    expect(tl.points.map((p) => p.t)).toEqual([at('10:00'), at('10:10')]);
    expect(tl.points[0].items.find((i) => i.id === 'shop')).toEqual({ id: 'shop', count: 4, ratio: 1.2, level: 'warn', voc1h: 2 });
    expect(tl.points[1].items.find((i) => i.id === 'shop')!.count).toBe(7);
    // avgDwellMin은 타임라인에 넣지 않는다 (step 문서: count · ratio · level · voc1h)
    expect(Object.keys(tl.points[0].items[0]).sort()).toEqual(['count', 'id', 'level', 'ratio', 'voc1h']);
  });

  it('다른 날의 기록은 빼고, 기록이 없으면 빈 목록', () => {
    expect(timelineOf(DATE, [clusters(at('23:55', '20261215'))]).points).toEqual([]);
    expect(timelineOf(DATE, []).points).toEqual([]);
  });
});

describe('laggedCorrelation — 시차 상관 (b가 a보다 k칸 늦게 따라옴)', () => {
  it('완전 상관: a = 1,2,3,4 · b = 2a → r 1, 시차 0, 표본 4', () => {
    const c = laggedCorrelation([1, 2, 3, 4], [2, 4, 6, 8], 0)!;
    expect(c.r).toBeCloseTo(1, 10);
    expect(c).toMatchObject({ lag: 0, n: 4 });
  });

  it('손계산 r 0.5: a = 1,2,3 · b = 1,3,2 → 편차곱 합 1 ÷ √(2 × 2)', () => {
    expect(laggedCorrelation([1, 2, 3], [1, 3, 2], 0)!.r).toBeCloseTo(0.5, 10);
  });

  it('10분(1칸) 시차: b[i+1] = a[i]이면 시차 1에서 r 1 (표본 4), 시차 0은 r ≈ 0.493', () => {
    const a = [1, 3, 2, 5, 4];
    const b = [0, 1, 3, 2, 5];
    // 시차 0 손계산: a 평균 3, b 평균 2.2 → 편차곱 합 6, 제곱합 10 · 14.8 → 6 / √148 ≈ 0.4932
    expect(laggedCorrelation(a, b, 0)!.r).toBeCloseTo(6 / Math.sqrt(148), 10);
    const c = laggedCorrelation(a, b, 3)!;
    expect(c.r).toBeCloseTo(1, 10);
    expect(c).toMatchObject({ lag: 1, n: 4 });
  });

  it('한쪽이 상수열이면 null (분산 0 — 상관을 정할 수 없다)', () => {
    expect(laggedCorrelation([2, 2, 2], [1, 2, 3], 0)).toBeNull();
    expect(laggedCorrelation([1, 2, 3], [5, 5, 5], 2)).toBeNull();
  });

  it('빈 칸(null)은 그 짝만 뺀다. 짝이 2개 미만이면 null', () => {
    const c = laggedCorrelation([1, null, 2, 3, 4], [2, 9, 4, 6, 8], 0)!;
    expect(c.r).toBeCloseTo(1, 10);
    expect(c.n).toBe(4);
    expect(laggedCorrelation([1, null], [1, 2], 0)).toBeNull();
  });

  it('음의 상관도 크기(|r|)로 고르고 부호는 그대로 준다. 같은 크기면 짧은 시차', () => {
    const c = laggedCorrelation([1, 2, 3, 4], [8, 6, 4, 2], 0)!;
    expect(c.r).toBeCloseTo(-1, 10);
    // a가 1칸 주기로 오르내리면 시차 0과 2가 같은 크기 → 0
    expect(laggedCorrelation([1, 2, 1, 2, 1, 2], [1, 2, 1, 2, 1, 2], 2)!.lag).toBe(0);
  });
});

describe('sankeyOf — 범위 안 flows 합치기', () => {
  const recs: HistoryRecord[] = [
    flows(9, [link('shop', 'shopwh', 2, { 대면: 2 }, { T1E: 1, T1W: 1 })]),
    flows(10, [
      link('shop', 'shopwh', 3, { 대면: 1, 전시점: 2 }, { T1E: 3 }),
      link('shopwh', 's2g', 1, { 대면: 1 }, { T1E: 1 }),
    ]),
    flows(11, [link('gT1E', 'shopwh', 1, { 대면: 1 }, { T1E: 1 })]),
    flows(23, [link('shop', 'shopwh', 9, { 대면: 9 }, { T2: 9 })], '20261215'), // 다른 날
  ];

  it('09:00~11:00: shop → shopwh 2 + 3 = 5, shopwh → s2g 1. 노드는 나온 것만 순서대로', () => {
    const s = sankeyOf(DATE, recs, { fromMin: 540, toMin: 660, by: null });
    expect(s.hours).toEqual([9, 10]);
    expect(s.nodes).toEqual([{ id: 'shop', name: 'T1 면세매장' }, { id: 'shopwh', name: 'T1 점창고·점보세' }, { id: 's2g', name: '점→인도장' }]);
    expect(s.links).toEqual([
      { source: 'shop', target: 'shopwh', count: 5, backward: false },
      { source: 'shopwh', target: 's2g', count: 1, backward: false },
    ]);
    expect(s).toMatchObject({ date: DATE, from: '09:00', to: '11:00', by: null, includesLive: false });
  });

  it('by=saleType: 링크마다 판매형태별 건수(대면 3 · 전시점 2)와 시별 분포(9시 2 · 10시 3) — 시마다 판매형태 분해도', () => {
    const s = sankeyOf(DATE, recs, { fromMin: 540, toMin: 660, by: 'saleType' });
    expect(s.links[0]).toEqual({
      source: 'shop', target: 'shopwh', count: 5, backward: false,
      breakdown: { 대면: 3, 전시점: 2 },
      byHour: [{ hour: 9, count: 2, breakdown: { 대면: 2 } }, { hour: 10, count: 3, breakdown: { 대면: 1, 전시점: 2 } }],
    });
  });

  it('by=gate: 인도장별 건수 (T1E 4 · T1W 1), 시별로는 9시 T1E 1 · T1W 1, 10시 T1E 3', () => {
    const l = sankeyOf(DATE, recs, { fromMin: 540, toMin: 660, by: 'gate' }).links[0];
    expect(l.breakdown).toEqual({ T1E: 4, T1W: 1 });
    expect(l.byHour).toEqual([{ hour: 9, count: 2, breakdown: { T1E: 1, T1W: 1 } }, { hour: 10, count: 3, breakdown: { T1E: 3 } }]);
  });

  it('범위와 겹치는 시는 통째로: 10:30~10:40이면 10시만 (shop → shopwh 3)', () => {
    const s = sankeyOf(DATE, recs, { fromMin: 630, toMin: 640, by: null });
    expect(s.hours).toEqual([10]);
    expect(s.links[0].count).toBe(3);
  });

  it('노드 순서상 뒤로 가는 이동은 backward', () => {
    const s = sankeyOf(DATE, recs, { fromMin: 0, toMin: 1440, by: null });
    expect(s.links.find((l) => l.source === 'gT1E')).toEqual({ source: 'gT1E', target: 'shopwh', count: 1, backward: true });
  });

  it('live(오늘 진행 중인 시)를 받으면 합치고 includesLive', () => {
    const live = flows(12, [link('shop', 'shopwh', 1, { 대면: 1 }, { T1E: 1 })]) as Extract<HistoryRecord, { kind: 'flows' }>;
    const s = sankeyOf(DATE, recs, { fromMin: 540, toMin: 780, by: null, live });
    expect(s.hours).toEqual([9, 10, 11, 12]);
    expect(s.includesLive).toBe(true);
    expect(s.links.find((l) => l.source === 'shop')!.count).toBe(6);
    // 범위 밖이면 넣지 않는다
    expect(sankeyOf(DATE, recs, { fromMin: 540, toMin: 600, by: null, live }).includesLive).toBe(false);
  });
});

describe('networkOf — 구간끼리 함께 막힘 (추정 연관)', () => {
  // 10:00 ~ 10:30 네 칸. shop ratio 1,2,3,4 · shopwh 2,4,6,8 · s2g 1,3,2,4 · 나머지 0.5 고정(상수열)
  const recs = [
    clusters(at('10:00'), { shop: { ratio: 1, count: 2 }, shopwh: { ratio: 2 }, s2g: { ratio: 1 } }),
    clusters(at('10:10'), { shop: { ratio: 2, count: 4 }, shopwh: { ratio: 4 }, s2g: { ratio: 3 } }),
    clusters(at('10:20'), { shop: { ratio: 3, count: 6 }, shopwh: { ratio: 6 }, s2g: { ratio: 2 } }),
    clusters(at('10:30'), { shop: { ratio: 4, count: 8, level: 'jam' }, shopwh: { ratio: 8 }, s2g: { ratio: 4 } }),
  ];

  it('minR 0.6 · 최소 표본 4: shop–shopwh r 1, shop–s2g · shopwh–s2g r 0.8 (손계산 편차곱 4 ÷ 5), 상수열 구간은 선 없음', () => {
    const n = networkOf(DATE, recs, { fromMin: 0, toMin: 1440, minR: 0.6, maxLagMin: 0, minSamples: 4 });
    expect(n.links.map((l) => [l.source, l.target, Number(l.r.toFixed(6)), l.lagMin, l.n])).toEqual([
      ['shop', 'shopwh', 1, 0, 4],
      ['shop', 's2g', 0.8, 0, 4],
      ['shopwh', 's2g', 0.8, 0, 4],
    ]);
    expect(n).toMatchObject({
      estimated: true, label: '함께 막힘 · 반대로 움직임 정도(추정 연관, 인과 아님)', samples: 4,
      params: { minR: 0.6, maxLagMin: 0, minSamples: 4, stepMin: 10 },
    });
  });

  it('minR 0.9면 shop–shopwh만, 최소 표본 5면 선 없음', () => {
    expect(networkOf(DATE, recs, { fromMin: 0, toMin: 1440, minR: 0.9, maxLagMin: 0, minSamples: 4 }).links).toHaveLength(1);
    expect(networkOf(DATE, recs, { fromMin: 0, toMin: 1440, minR: 0.6, maxLagMin: 0, minSamples: 5 }).links).toEqual([]);
  });

  it('노드: 범위 평균 건수 · 마지막 등급 (shop 평균 (2+4+6+8)/4 = 5, 마지막 jam)', () => {
    const n = networkOf(DATE, recs, { fromMin: 0, toMin: 1440, minR: 0.6, maxLagMin: 0, minSamples: 4 });
    expect(n.nodes).toHaveLength(CLUSTERS.length);
    expect(n.nodes[0]).toEqual({ id: 'shop', name: 'T1 면세매장', avgCount: 5, level: 'jam' });
  });

  it('시간 범위: 10:10~10:30(10:30 제외)이면 두 칸만', () => {
    const n = networkOf(DATE, recs, { fromMin: 610, toMin: 630, minR: 0.6, maxLagMin: 0, minSamples: 2 });
    expect(n.samples).toBe(2);
    expect(n.nodes[0].avgCount).toBe(5);
  });

  it('10분 시차: 뒤 구간(gT1E)이 shop을 한 칸 늦게 따라오면 lagMin 10', () => {
    const shop = [1, 3, 2, 5, 4];
    const gate = [0, 1, 3, 2, 5];
    const rs = shop.map((v, i) => clusters(at(`11:${i}0`), { shop: { ratio: v }, gT1E: { ratio: gate[i] } }));
    const n = networkOf(DATE, rs, { fromMin: 0, toMin: 1440, minR: 0.9, maxLagMin: 30, minSamples: 4 });
    expect(n.links).toHaveLength(1);
    expect(n.links[0]).toMatchObject({ source: 'shop', target: 'gT1E', lagMin: 10, n: 4 });
    expect(n.links[0].r).toBeCloseTo(1, 10);
  });

  it('기록이 없는 칸은 빈 칸(null)으로 둔다: 시차를 칸 번호로 센다', () => {
    // 11:00, 11:10, (11:20 없음), 11:30, 11:40, 11:50 — 시차 1칸(10분)이면 b는 a를 따라온다
    const a = [1, 3, null, 2, 5, 4];
    const b = [0, 1, 3, null, 2, 5];
    const rs = a.map((v, i) => {
      const rec = clusters(at(`11:${i}0`), { shop: { ratio: v ?? 0 }, gT1E: { ratio: b[i] ?? 0 } }) as Extract<HistoryRecord, { kind: 'clusters' }>;
      // 값이 없는 구간은 기록에서 뺀다
      return { ...rec, items: rec.items.filter((it) => !(it.id === 'shop' && v === null) && !(it.id === 'gT1E' && b[i] === null)) };
    });
    const n = networkOf(DATE, rs, { fromMin: 0, toMin: 1440, minR: 0.9, maxLagMin: 10, minSamples: 3 });
    expect(n.links.find((l) => l.source === 'shop' && l.target === 'gT1E')).toMatchObject({ lagMin: 10 });
  });

  it('기록이 없으면 노드는 avgCount · level null, 선 없음', () => {
    const n = networkOf(DATE, [], { fromMin: 0, toMin: 1440, minR: 0.6, maxLagMin: 60, minSamples: 12 });
    expect(n.samples).toBe(0);
    expect(n.links).toEqual([]);
    expect(n.nodes[0]).toMatchObject({ avgCount: null, level: null });
  });
});
