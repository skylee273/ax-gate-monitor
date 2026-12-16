import { describe, expect, it } from 'vitest';
import { tooltipModel } from '../components/tooltipModel';
import type { FlowNetwork, FlowNetworkLink, FlowTimeline } from '@ax/shared';
import {
  clampPoint, countMax, edgeEnds, edgeLabel, edgeTip, edgeWidth, isDrag, neighborsOf, networkEmptyText, networkHead,
  nodeRadius, nodeStateAt, nodeTip, seedPositions, timelineIndex,
} from './networkView';

const at = (hm: string) => Date.parse(`2026-12-14T${hm}:00+09:00`);

describe('seedPositions — 공정 순서(단계 = 열) 시작 위치', () => {
  it('손계산: 360×220, 여백 30 → 안쪽 300×160. 열 x = 30 + 단계 × 100, 열 안에서는 지도 북쪽(y 작은 것)부터 칸 가운데', () => {
    const p = seedPositions({ width: 360, height: 220 }, 30);
    // 단계 0: 매장 하나 → 가운데 y 30 + 0.5 × 160 = 110
    expect(p.shop).toEqual({ x: 30, y: 110 });
    // 단계 1: 점창고(지도 y 396) · 통물(428) → 칸 높이 80 → 70 · 150
    expect(p.shopwh).toEqual({ x: 130, y: 70 });
    expect(p.tcenter).toEqual({ x: 130, y: 150 });
    // 단계 2: 통물→T2(205) · 점→인도장(396) · 통물→T1(479) → 칸 높이 160/3
    expect(p.t2g2.x).toBe(230);
    expect(p.t2g2.y).toBeCloseTo(30 + 160 / 6, 9);
    expect(p.s2g.y).toBeCloseTo(110, 9);
    expect(p.t2g1.y).toBeCloseTo(30 + 160 * 5 / 6, 9);
    // 단계 3: T2(108) · 탑승동(250) · T1 동(459) · T1 서(459, 같으면 CLUSTERS 순서) → 칸 높이 40 → 50 · 90 · 130 · 170
    expect([p.gT2, p.gCon, p.gT1E, p.gT1W]).toEqual([{ x: 330, y: 50 }, { x: 330, y: 90 }, { x: 330, y: 130 }, { x: 330, y: 170 }]);
  });
});

describe('nodeRadius — 크기 = 건수 (제곱근 눈금)', () => {
  it('손계산: 최소 8 · 최대 22, 최대 건수 100 → 25건은 8 + 14 × √0.25 = 15, 100건 22, 0건 8', () => {
    expect(nodeRadius(25, 100)).toBe(15);
    expect(nodeRadius(100, 100)).toBe(22);
    expect(nodeRadius(0, 100)).toBe(8);
  });
  it('값이 없거나 최대가 0이면 최소, 최대를 넘으면 최대', () => {
    expect(nodeRadius(null, 100)).toBe(8);
    expect(nodeRadius(5, 0)).toBe(8);
    expect(nodeRadius(400, 100)).toBe(22);
  });
});

describe('edgeWidth — 굵기 = |r|', () => {
  it('손계산: 기준 0.6에서 1.5, 1에서 6 → r 0.8은 가운데 3.75 → 3.8, 음수도 절댓값', () => {
    expect(edgeWidth(0.8, 0.6)).toBe(3.8);
    expect(edgeWidth(-0.6, 0.6)).toBe(1.5);
    expect(edgeWidth(1, 0.6)).toBe(6);
    expect(edgeWidth(-0.9, 0.6)).toBe(4.9); // (0.3 / 0.4) × 4.5 + 1.5 = 4.875 → 4.9
  });
  it('기준이 1이면 언제나 최대 (0으로 나누지 않음)', () => {
    expect(edgeWidth(1, 1)).toBe(6);
  });
});

describe('edgeEnds — 노드 둘레에서 자른 선 끝 (화살표 자리)', () => {
  it('손계산: (0,0) → (100,0), 반지름 10 · 20, 화살표 틈 3 → (10,0) → (77,0)', () => {
    expect(edgeEnds({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, 20, 3)).toEqual({ x1: 10, y1: 0, x2: 77, y2: 0 });
  });
  it('손계산: 3-4-5 삼각형 (0,0) → (30,40) 거리 50, 반지름 5 · 5, 틈 0 → (3,4) → (27,36)', () => {
    expect(edgeEnds({ x: 0, y: 0 }, { x: 30, y: 40 }, 5, 5, 0)).toEqual({ x1: 3, y1: 4, x2: 27, y2: 36 });
  });
  it('겹쳐서 그릴 길이가 없으면 null', () => {
    expect(edgeEnds({ x: 0, y: 0 }, { x: 20, y: 0 }, 10, 10, 3)).toBeNull();
  });
});

const link = (source: FlowNetworkLink['source'], target: FlowNetworkLink['target'], r: number, lagMin: number, n = 96): FlowNetworkLink =>
  ({ source, target, r, lagMin, n });

describe('edgeLabel', () => {
  it('"r 0.82 · 20분 뒤", 시차 0은 "같은 때", 음수는 부호 그대로', () => {
    expect(edgeLabel(link('shop', 'shopwh', 0.82, 20))).toBe('r 0.82 · 20분 뒤');
    expect(edgeLabel(link('gT1E', 'gT2', -0.634, 0))).toBe('r -0.63 · 같은 때');
  });
});

describe('neighborsOf — 호버 · 선택한 구간과 선으로 이어진 구간', () => {
  const ls = [link('shop', 'shopwh', 0.8, 10), link('shopwh', 's2g', 0.7, 20), link('gT1E', 'gT2', -0.6, 0)];
  it('자기 자신 + 앞 · 뒤 이웃', () => {
    expect([...neighborsOf(ls, 'shopwh')!].sort()).toEqual(['s2g', 'shop', 'shopwh']);
    expect([...neighborsOf(ls, 'gT2')!].sort()).toEqual(['gT1E', 'gT2']);
  });
  it('선이 없는 구간은 자기만, 초점이 없으면 null(전부 진하게)', () => {
    expect([...neighborsOf(ls, 'gCon')!]).toEqual(['gCon']);
    expect(neighborsOf(ls, null)).toBeNull();
  });
});

const tl: FlowTimeline = {
  date: '20261214',
  stepMin: 10,
  points: [
    { t: at('09:00'), items: [{ id: 'shop', count: 10, ratio: 0.8, level: 'ok', voc1h: 0 }, { id: 'gT1E', count: 60, ratio: 1.4, level: 'jam', voc1h: 3 }] },
    { t: at('09:10'), items: [{ id: 'shop', count: 14, ratio: 1.1, level: 'warn', voc1h: 0 }] },
    { t: at('09:30'), items: [{ id: 'shop', count: 7, ratio: 0.6, level: 'ok', voc1h: 0 }] },
  ],
};

describe('nodeStateAt — 재생 시각의 노드 상태 (10분 칸)', () => {
  const idx = timelineIndex(tl);
  it('시각이 든 10분 칸의 기록: 09:14 → 09:10 칸', () => {
    expect(nodeStateAt(idx, at('09:14')).get('shop')).toMatchObject({ count: 14, level: 'warn' });
  });
  it('그 칸에 구간 기록이 없으면 null (09:10 칸의 T1 동), 칸 자체가 없으면 모두 null (09:20)', () => {
    expect(nodeStateAt(idx, at('09:10')).get('gT1E')).toBeNull();
    expect(nodeStateAt(idx, at('09:25')).get('shop')).toBeNull();
  });
  it('타임라인이 없으면 모두 null', () => {
    expect(nodeStateAt(null, at('09:00')).get('shop')).toBeNull();
  });
});

describe('countMax — 크기 눈금 (하루 전체 최대, 재생 중 눈금이 흔들리지 않게)', () => {
  it('손계산: 10 · 60 · 14 · 7 → 60, 타임라인이 없으면 범위 평균의 최대', () => {
    expect(countMax(tl, [])).toBe(60);
    expect(countMax(null, [{ avgCount: 12.5 }, { avgCount: null }, { avgCount: 30 }])).toBe(30);
    expect(countMax(null, [])).toBe(0);
  });
});

const net = (links: FlowNetworkLink[], samples = 108): FlowNetwork => ({
  date: '20261214', from: '06:00', to: '24:00', estimated: true, label: '함께 막힘 · 반대로 움직임 정도(추정 연관, 인과 아님)',
  params: { minR: 0.6, maxLagMin: 60, minSamples: 12, stepMin: 10 }, samples, nodes: [], links,
});

describe('networkHead · networkEmptyText', () => {
  it('머리: API 문구 + 표본 칸 수 + 기준', () => {
    expect(networkHead(net([]))).toEqual({
      label: '함께 막힘 · 반대로 움직임 정도(추정 연관, 인과 아님)',
      samples: '표본 108칸(10분)',
      criteria: '기준 |r| ≥ 0.6 · 시차 ≤ 60분 · 표본 ≥ 12칸',
    });
  });
  it('선이 없으면 "기준을 넘는 연관 없음", 표본이 모자라면 까닭도', () => {
    expect(networkEmptyText(net([]))).toBe('기준을 넘는 연관 없음');
    expect(networkEmptyText(net([], 6))).toBe('기준을 넘는 연관 없음 (표본 6칸 < 12칸 — 범위를 넓혀 보세요)');
    expect(networkEmptyText(net([link('shop', 'shopwh', 0.8, 10)]))).toBeNull();
  });
});

describe('edgeTip · nodeTip — 공용 툴팁(E15) 내용', () => {
  it('선: 관계 · r · 시차 · 표본 · 추정 칩 · 인과 아님', () => {
    const m = tooltipModel(edgeTip(link('gT1E', 'gT2', -0.63, 0, 107)));
    expect(m).toMatchObject({ title: 'T1 인도장 동 → T2 인도장 · 반대로 움직임', value: 'r -0.63', estimate: true, level: null, bar: null });
    expect(m.notes).toEqual(['같은 때 · 표본 107칸(10분)', '추정 연관 — 인과 아님 (한쪽이 오를 때 다른 쪽이 내림)']);
    const p = tooltipModel(edgeTip(link('shop', 'shopwh', 0.82, 20, 96)));
    expect(p.title).toBe('T1 면세매장 → T1 점창고·점보세 · 함께 막힘');
    expect(p.notes).toEqual(['20분 뒤 · 표본 96칸(10분)', '추정 연관 — 인과 아님 (함께 오르내림)']);
  });
  it('노드: 그 시각 건수 · 범위 평균 대비 · 등급 · SLA 대비 · 시각', () => {
    const m = tooltipModel(nodeTip('통합물류센터', { count: 44, ratio: 1.6, level: 'jam' }, 40, at('09:10'), 3));
    expect(m).toMatchObject({ title: '통합물류센터', value: '44건', vs: '범위 평균 40건 대비 110%', level: 'jam', estimate: false });
    expect(m.notes).toEqual(['09:10 칸 · SLA 대비 160%', '연결선 3개']);
    const e = tooltipModel(nodeTip('T2 인도장', null, null, at('09:10'), 0));
    expect(e).toMatchObject({ value: '자료 없음', level: null });
    expect(e.notes).toEqual(['09:10 칸 · 기록 없음', '연결선 없음']);
  });
});

describe('clampPoint · isDrag', () => {
  it('끌어 놓은 자리를 여백 안으로 자른다', () => {
    expect(clampPoint({ x: -5, y: 500 }, { width: 400, height: 300 }, 20)).toEqual({ x: 20, y: 280 });
    expect(clampPoint({ x: 100, y: 100 }, { width: 400, height: 300 }, 20)).toEqual({ x: 100, y: 100 });
  });
  it('4px 이상 움직여야 끌기 (그보다 적으면 누르기)', () => {
    expect(isDrag(3, 0)).toBe(false);
    expect(isDrag(3, 3)).toBe(true); // √18 ≈ 4.24
  });
});
