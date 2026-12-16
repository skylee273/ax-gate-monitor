import { describe, expect, it } from 'vitest';
import { type FlowNetwork, type FlowTimeline } from '@ax/shared';
import {
  axisSlots, heatCellText, heatRows, inSpan, networkRelation, networkSummary, sparkOf, sparkPath, tOf, xOf,
} from './timelineView';

const at = (hm: string, d = '14') => Date.parse(`2026-12-${d}T${hm}:00+09:00`);
const W = { from: at('06:00'), to: Date.parse('2026-12-15T00:00:00+09:00') };

const tl: FlowTimeline = {
  date: '20261214',
  stepMin: 10,
  points: [
    // 축(06:00) 앞 칸은 히트맵 · 스파크에서 빠진다
    { t: at('05:50'), items: [{ id: 'shop', count: 3, ratio: 0.5, level: 'ok', voc1h: 0 }] },
    { t: at('06:00'), items: [
      { id: 'shop', count: 10, ratio: 0.9, level: 'ok', voc1h: 0 },
      { id: 'tcenter', count: 40, ratio: 1.5, level: 'jam', voc1h: 1 },
    ] },
    { t: at('06:20'), items: [
      { id: 'shop', count: 12, ratio: 1.2, level: 'warn', voc1h: 0 },
      { id: 'tcenter', count: 44, ratio: 1.6, level: 'jam', voc1h: 2 },
      { id: 'gT1E', count: 70, ratio: 1.45, level: 'jam', voc1h: 4 },
    ] },
  ],
};

describe('axisSlots', () => {
  it('06:00부터 23:50까지 10분 칸 108개', () => {
    const s = axisSlots('20261214');
    expect(s.length).toBe(108);
    expect(s[0]).toBe(at('06:00'));
    expect(s[1]).toBe(at('06:10'));
    expect(s.at(-1)).toBe(at('23:50'));
  });
});

describe('heatRows', () => {
  it('구간(CLUSTERS 순서) × 10분 칸. 기록 없는 칸은 null, 축 밖 기록은 뺀다', () => {
    const h = heatRows(tl);
    expect(h.slots.length).toBe(108);
    expect(h.rows.map((r) => r.id)).toEqual(['shop', 'shopwh', 'tcenter', 's2g', 't2g1', 't2g2', 'gT1E', 'gT1W', 'gCon', 'gT2']);
    const shop = h.rows[0];
    expect(shop.name).toBe('T1 면세매장');
    expect(shop.cells[0]?.ratio).toBe(0.9);
    expect(shop.cells[1]).toBeNull(); // 06:10 기록 없음
    expect(shop.cells[2]?.count).toBe(12);
    expect(h.rows[1].cells.every((c) => c === null)).toBe(true); // shopwh 기록 없음
    expect(h.rows[6].cells[2]?.level).toBe('jam');
  });
});

describe('sparkOf', () => {
  it('칸마다 정체 · 주의 구간 수 (축 안만)', () => {
    expect(sparkOf(tl)).toEqual([
      { t: at('06:00'), jam: 1, warn: 0 },
      { t: at('06:20'), jam: 2, warn: 1 },
    ]);
  });
});

describe('sparkPath', () => {
  it('정체 구간 수 영역 경로 — 너비 108(1칸 = 1px), 높이 20, 최대 2', () => {
    // 06:00 → x 0, 06:20 → x 2 (칸 2개), 값 1 → y 10, 값 2 → y 0, 바닥 y 20. 칸 끝(+1)까지 이어 그린다
    expect(sparkPath(sparkOf(tl).map((p) => ({ t: p.t, v: p.jam })), W, 108, 20, 2)).toBe('M0,20L0,10L1,10L1,20L2,20L2,0L3,0L3,20Z');
  });
  it('주의 이상(정체 + 주의) 층 — 06:20은 3개라 최대 3이면 맨 위', () => {
    expect(sparkPath(sparkOf(tl).map((p) => ({ t: p.t, v: p.jam + p.warn })), W, 108, 30, 3)).toBe('M0,30L0,20L1,20L1,30L2,30L2,0L3,0L3,30Z');
  });
  it('점이 없으면 빈 경로', () => {
    expect(sparkPath([], W, 108, 20, 2)).toBe('');
  });
});

describe('xOf · tOf', () => {
  it('축 18시간을 너비 1080에 펴면 1분 = 1px', () => {
    expect(xOf(at('06:00'), W, 1080)).toBe(0);
    expect(xOf(at('07:30'), W, 1080)).toBe(90);
    expect(xOf(W.to, W, 1080)).toBe(1080);
    expect(tOf(90, W, 1080)).toBe(at('07:30'));
    expect(tOf(-5, W, 1080)).toBe(W.from);
    expect(tOf(2000, W, 1080)).toBe(W.to);
  });
});

describe('inSpan', () => {
  it('범위가 없으면 언제나 안, 있으면 [시작, 끝)', () => {
    expect(inSpan(at('09:00'), null)).toBe(true);
    expect(inSpan(at('09:00'), [at('09:00'), at('10:00')])).toBe(true);
    expect(inSpan(at('09:50'), [at('09:00'), at('10:00')])).toBe(true);
    expect(inSpan(at('10:00'), [at('09:00'), at('10:00')])).toBe(false);
    expect(inSpan(at('08:50'), [at('09:00'), at('10:00')])).toBe(false);
  });
});

describe('heatCellText', () => {
  it('구간 · 시각 · SLA 대비 · 등급 · 건수', () => {
    expect(heatCellText('통합물류센터', at('06:20'), { id: 'tcenter', count: 44, ratio: 1.6, level: 'jam', voc1h: 2 }))
      .toBe('통합물류센터 06:20 · SLA 대비 160% · 정체 · 44건');
  });
  it('기록이 없으면 그렇게 적는다', () => {
    expect(heatCellText('T1 면세매장', at('06:10'), null)).toBe('T1 면세매장 06:10 · 기록 없음');
  });
});

describe('networkRelation · networkSummary', () => {
  it('양의 상관은 함께 막힘, 음의 상관은 반대로 움직임 (둘 다 추정 연관)', () => {
    expect(networkRelation(0.82)).toEqual({ kind: 'together', label: '함께 막힘' });
    expect(networkRelation(-0.64)).toEqual({ kind: 'opposite', label: '반대로 움직임' });
  });

  it('선 수를 관계별로 센다', () => {
    const net = {
      samples: 42,
      links: [
        { source: 'shop', target: 'shopwh', r: 0.8, lagMin: 10, n: 41 },
        { source: 'tcenter', target: 't2g1', r: 0.7, lagMin: 20, n: 40 },
        { source: 's2g', target: 'gT2', r: -0.65, lagMin: 0, n: 42 },
      ],
    } as Pick<FlowNetwork, 'samples' | 'links'>;
    expect(networkSummary(net)).toEqual({ together: 2, opposite: 1, samples: 42 });
  });
});
