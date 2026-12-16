import { describe, expect, it } from 'vitest';
import { parseDbTime, type FlowSankey, type FlowTimeline } from '@ax/shared';
import {
  placeNodeLabels, textWidth,
  bandTone, crumbs, cumulativeSankey, cutHourCount, drillReduce, hourBars, INITIAL_DRILL, pieceLabel, pieces, resolveDrill,
  sankeyHighlight, splitLayout, worstLevel, type Drill,
} from './sankeyView';

const DATE = '20261212';
const D0 = parseDbTime(DATE);
const H = 3_600_000;
const at = (h: number, m = 0) => D0 + h * H + m * 60_000;

/** 손계산 예: shop → shopwh 9시 2건(대면 2) · 10시 3건(대면 1 · 전시점 2), shopwh → s2g 10시 1건(대면 1) */
const S: FlowSankey = {
  date: DATE, from: '09:00', to: '11:00', hours: [9, 10], by: 'saleType', includesLive: false,
  nodes: [{ id: 'shop', name: 'T1 면세매장' }, { id: 'shopwh', name: 'T1 점창고·점보세' }, { id: 's2g', name: '점→인도장' }],
  links: [
    {
      source: 'shop', target: 'shopwh', count: 5, backward: false, breakdown: { 대면: 3, 전시점: 2 },
      byHour: [{ hour: 9, count: 2, breakdown: { 대면: 2 } }, { hour: 10, count: 3, breakdown: { 대면: 1, 전시점: 2 } }],
    },
    { source: 'shopwh', target: 's2g', count: 1, backward: false, breakdown: { 대면: 1 }, byHour: [{ hour: 10, count: 1, breakdown: { 대면: 1 } }] },
  ],
};

describe('cutHourCount — 재생 헤드까지 시작한 시', () => {
  it('10:30이면 0시~10시 11개, 정확히 10:00이면 10시는 아직 시작 전 → 10개', () => {
    expect(cutHourCount(DATE, at(10, 30))).toBe(11);
    expect(cutHourCount(DATE, at(10))).toBe(10);
    expect(cutHourCount(DATE, D0)).toBe(0);
  });
});

describe('cumulativeSankey — 재생 중이면 그 시각까지 누적', () => {
  it('null이면 그대로 (같은 객체)', () => {
    expect(cumulativeSankey(S, null)).toBe(S);
  });

  it('10:30까지(11시간): 그대로 5 · 1', () => {
    const c = cumulativeSankey(S, 11);
    expect(c.links.map((l) => l.count)).toEqual([5, 1]);
    expect(c.hours).toEqual([9, 10]);
  });

  it('10:00까지(10시간 = 9시만): shop → shopwh 2(대면 2), shopwh → s2g는 0이라 빠지고 노드도 빠진다', () => {
    const c = cumulativeSankey(S, 10);
    expect(c.links).toEqual([{
      source: 'shop', target: 'shopwh', count: 2, backward: false, breakdown: { 대면: 2 },
      byHour: [{ hour: 9, count: 2, breakdown: { 대면: 2 } }],
    }]);
    expect(c.hours).toEqual([9]);
    expect(c.nodes.map((n) => n.id)).toEqual(['shop', 'shopwh']);
  });

  it('9시 전이면 링크 없음', () => {
    expect(cumulativeSankey(S, 9).links).toEqual([]);
  });
});

describe('worstLevel · bandTone — 띠 색은 도착 구간의 범위 안 최악 등급', () => {
  const item = (id: 'shopwh' | 's2g', level: 'ok' | 'warn' | 'jam') => ({ id, count: 1, ratio: 1, level, voc1h: 0 });
  const tl: FlowTimeline = {
    date: DATE, stepMin: 10, points: [
      { t: at(9), items: [item('shopwh', 'ok'), item('s2g', 'warn')] },
      { t: at(9, 10), items: [item('shopwh', 'warn'), item('s2g', 'ok')] },
      { t: at(9, 20), items: [item('shopwh', 'jam'), item('s2g', 'ok')] },
    ],
  };
  it('09:00~09:20: shopwh 주의(정체 칸 09:20은 범위 밖), 09:00~09:30: 정체, s2g 주의', () => {
    expect(worstLevel(tl, 'shopwh', at(9), at(9, 20))).toBe('warn');
    expect(worstLevel(tl, 'shopwh', at(9), at(9, 30))).toBe('jam');
    expect(worstLevel(tl, 's2g', at(9), at(9, 30))).toBe('warn');
  });
  it('기록이 없거나 종료 상태면 null', () => {
    expect(worstLevel(tl, 'shopwh', at(12), at(13))).toBeNull();
    expect(worstLevel(tl, 'delivered', at(9), at(10))).toBeNull();
    expect(worstLevel(null, 'shopwh', at(9), at(10))).toBeNull();
  });
  it('주의 · 정체만 색, 원활 · 없음은 회색(null)', () => {
    expect([bandTone('jam'), bandTone('warn'), bandTone('ok'), bandTone(null)]).toEqual(['jam', 'warn', null, null]);
  });
});

describe('sankeyHighlight — 연결된 경로만 진하게', () => {
  const links = [
    { source: 'start', target: 'shop' }, { source: 'shop', target: 'shopwh' }, { source: 'shopwh', target: 's2g' }, { source: 'start', target: 'tcenter' },
  ];
  it('노드 shop: 들어오고 나가는 띠 2개와 양끝 노드', () => {
    const h = sankeyHighlight(links, { node: 'shop' })!;
    expect([...h.links].sort()).toEqual(['shop>shopwh', 'start>shop']);
    expect([...h.nodes].sort()).toEqual(['shop', 'shopwh', 'start']);
  });
  it('띠 shop → shopwh: 그 띠와 양끝 노드', () => {
    const h = sankeyHighlight(links, { link: ['shop', 'shopwh'] })!;
    expect([...h.links]).toEqual(['shop>shopwh']);
    expect([...h.nodes].sort()).toEqual(['shop', 'shopwh']);
  });
  it('초점이 없거나 그림에 없는 구간이면 null (아무것도 흐리지 않음)', () => {
    expect(sankeyHighlight(links, null)).toBeNull();
    expect(sankeyHighlight(links, { node: 'gT2' })).toBeNull();
  });
});

describe('drillReduce — 단계적 펼침 상태', () => {
  it('띠를 누르면 1단계, 조각을 누르면 2단계, 같은 조각을 다시 누르면 1단계', () => {
    let d: Drill = INITIAL_DRILL;
    expect(d).toEqual({ by: 'saleType', link: null, part: null });
    d = drillReduce(d, { type: 'open', source: 'shop', target: 'shopwh' });
    expect(d).toEqual({ by: 'saleType', link: ['shop', 'shopwh'], part: null });
    d = drillReduce(d, { type: 'part', key: '대면' });
    expect(d.part).toBe('대면');
    expect(drillReduce(d, { type: 'part', key: '대면' }).part).toBeNull();
  });
  it('판매형태 ↔ 인도장 토글은 조각을 지운다. 같은 값이면 같은 객체', () => {
    const d: Drill = { by: 'saleType', link: ['shop', 'shopwh'], part: '대면' };
    expect(drillReduce(d, { type: 'by', by: 'gate' })).toEqual({ by: 'gate', link: ['shop', 'shopwh'], part: null });
    expect(drillReduce(d, { type: 'by', by: 'saleType' })).toBe(d);
  });
  it('빵 부스러기: 0 = 전체, 1 = 띠까지', () => {
    const d: Drill = { by: 'gate', link: ['shop', 'shopwh'], part: 'T1E' };
    expect(drillReduce(d, { type: 'back', depth: 0 })).toEqual({ by: 'gate', link: null, part: null });
    expect(drillReduce(d, { type: 'back', depth: 1 })).toEqual({ by: 'gate', link: ['shop', 'shopwh'], part: null });
    expect(drillReduce(INITIAL_DRILL, { type: 'back', depth: 0 })).toBe(INITIAL_DRILL);
  });
  it('조각은 띠가 열려 있을 때만', () => {
    expect(drillReduce(INITIAL_DRILL, { type: 'part', key: '대면' })).toBe(INITIAL_DRILL);
  });
});

describe('resolveDrill · crumbs — 자료가 바뀌어 띠 · 조각이 없어지면 한 단계씩 물러난다', () => {
  it('있는 띠 · 조각', () => {
    const r = resolveDrill({ by: 'saleType', link: ['shop', 'shopwh'], part: '전시점' }, S);
    expect(r.link?.count).toBe(5);
    expect(r.part).toEqual({ key: '전시점', label: '전시점', count: 2, share: 0.4 });
    expect(crumbs(r, S)).toEqual(['전체', 'T1 면세매장 → T1 점창고·점보세', '전시점']);
  });
  it('조각이 없어지면 띠까지, 띠가 없어지면 전체', () => {
    const c = cumulativeSankey(S, 10);
    expect(resolveDrill({ by: 'saleType', link: ['shop', 'shopwh'], part: '전시점' }, c)).toMatchObject({ part: null });
    expect(resolveDrill({ by: 'saleType', link: ['shopwh', 's2g'], part: null }, c)).toEqual({ link: null, part: null });
    expect(crumbs({ link: null, part: null }, c)).toEqual(['전체']);
  });
});

describe('pieces · pieceLabel — 판매형태 · 인도장별 조각 (많은 순)', () => {
  it('전시점 2 · 대면 3 → 대면, 전시점 순, 비율', () => {
    expect(pieces(S.links[0], 'saleType')).toEqual([
      { key: '대면', label: '대면', count: 3, share: 0.6 },
      { key: '전시점', label: '전시점', count: 2, share: 0.4 },
    ]);
  });
  it('인도장 코드는 이름으로, 모름은 모름', () => {
    expect(pieceLabel('gate', 'T1E')).toBe('T1 인도장 동');
    expect(pieceLabel('gate', 'unknown')).toBe('인도장 모름');
    expect(pieceLabel('saleType', 'unknown')).toBe('판매형태 모름');
  });
  it('분해가 없으면 빈 목록', () => {
    expect(pieces({ count: 3 }, 'gate')).toEqual([]);
  });
});

describe('splitLayout — 띠가 갈라지는 자리', () => {
  it('6 · 3 · 1건, 높이 100, 틈 10: 굵기 60 · 30 · 10, 붙은 가운데 30 · 75 · 95, 갈라진 가운데 20 · 75 · 105', () => {
    // 붙음: 위 0 · 60 · 90 → 가운데 30 · 75 · 95. 갈라짐: i × 10 − (3 − 1) × 10 / 2 = −10 · 0 · +10
    expect(splitLayout([6, 3, 1], 0, 100, 10)).toEqual([
      { w: 60, joined: 30, split: 20 },
      { w: 30, joined: 75, split: 75 },
      { w: 10, joined: 95, split: 105 },
    ]);
  });
  it('합이 0이면 빈 목록', () => {
    expect(splitLayout([0, 0], 0, 100, 10)).toEqual([]);
  });
});

describe('hourBars — 고른 조각의 시간대별 건수', () => {
  it('대면: 9시 2 · 10시 1, 전시점: 9시 0 · 10시 2 (범위의 시 모두, 없으면 0)', () => {
    expect(hourBars(S.links[0], '대면', S.hours)).toEqual([{ hour: 9, count: 2 }, { hour: 10, count: 1 }]);
    expect(hourBars(S.links[0], '전시점', S.hours)).toEqual([{ hour: 9, count: 0 }, { hour: 10, count: 2 }]);
  });
  it('조각을 안 고르면 띠 전체 시별', () => {
    expect(hourBars(S.links[0], null, S.hours)).toEqual([{ hour: 9, count: 2 }, { hour: 10, count: 3 }]);
  });
});

describe('placeNodeLabels — 노드 이름이 이웃 열 이름과 겹치지 않게 (9-5)', () => {
  const size = { width: 300, height: 200 };
  it('글자 폭 어림: "T2 인도장 473" = 한글 3 × 10.5 + 그 밖 7 × 6.2 = 74.9', () => {
    expect(textWidth('T2 인도장 473')).toBeCloseTo(74.9, 5);
  });
  it('자리가 넉넉하면 오른쪽 가운데', () => {
    const m = placeNodeLabels([{ id: 'a', x0: 10, x1: 20, y0: 40, y1: 60, text: 'AB' }], size, 5);
    expect(m.get('a')).toEqual({ x: 25, y: 50, anchor: 'start' });
  });
  it('오른쪽이 그림 밖이면 왼쪽(끝 맞춤)', () => {
    const m = placeNodeLabels([{ id: 'z', x0: 280, x1: 290, y0: 40, y1: 60, text: 'ABCD' }], size, 5);
    expect(m.get('z')).toEqual({ x: 275, y: 50, anchor: 'end' });
  });
  it('왼쪽 열 이름(오른쪽으로 뻗음)과 오른쪽 열 이름(왼쪽으로 뻗음)이 같은 높이면, 뒤 노드는 오른쪽 · 위 · 아래 중 빈 자리로', () => {
    // a: x1 100 → 이름 105~167(10자 × 6.2 = 62), 막대 y 95~105. b: x0 180, 오른쪽은 그림 밖(195 + 124 > 300)
    const nodes = [
      { id: 'a', x0: 90, x1: 100, y0: 95, y1: 105, text: 'AAAAAAAAAA' },
      { id: 'b', x0: 180, x1: 190, y0: 90, y1: 110, text: 'BBBBBBBBBBBBBBBBBBBB' }, // 20자 × 6.2 = 124 → 오른쪽 195~319는 밖
    ];
    const m = placeNodeLabels(nodes, size, 5);
    expect(m.get('a')).toEqual({ x: 105, y: 100, anchor: 'start' });
    // 왼쪽 가운데(51~175, y 93.5~106.5)는 a 이름(105~167)과 겹침 → 오른쪽 위 · 아래는 밖 → 왼쪽 위 y 86(79.5~92.5, a 막대 95~ 위)
    expect(m.get('b')).toEqual({ x: 175, y: 86, anchor: 'end' });
  });
});
