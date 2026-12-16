import { describe, expect, it } from 'vitest';
import { bandPath, forceLayout, sankeyLayout, seededRandom } from './layout';

describe('bandPath — 흐름도 띠의 SVG 경로', () => {
  it('출발 오른쪽 (x0, y0) → 도착 왼쪽 (x1, y1), 조절점은 가운데 x', () => {
    // 가운데 x = (10 + 90) / 2 = 50
    expect(bandPath(10, 25, 90, 75)).toBe('M10,25C50,25,50,75,90,75');
  });
});

describe('sankeyLayout — d3-sankey 결과를 일반 객체로', () => {
  it('손계산: A → B 10건, 100×50, 노드 폭 10, 간격 0 → A는 0~10, B는 90~100, 높이 50, 띠 폭 50 · 가운데 y 25', () => {
    const r = sankeyLayout(
      { nodes: [{ id: 'A' }, { id: 'B' }], links: [{ source: 'A', target: 'B', count: 10 }] },
      { width: 100, height: 50 }, { nodeWidth: 10, nodePadding: 0 },
    );
    expect(r.nodes).toEqual([
      { id: 'A', x0: 0, x1: 10, y0: 0, y1: 50, value: 10, depth: 0 },
      { id: 'B', x0: 90, x1: 100, y0: 0, y1: 50, value: 10, depth: 1 },
    ]);
    expect(r.links).toEqual([{ source: 'A', target: 'B', value: 10, width: 50, y0: 25, y1: 25, path: 'M10,25C50,25,50,25,90,25' }]);
    expect(r.dropped).toEqual([]);
  });

  it('손계산: A → B 6 · A → C 4, 높이 110 · 간격 10 → 세로 배율 min(110/10, (110−10)/10) = 10 → A 100 · B 60 · C 40, 띠 폭 60 · 40', () => {
    const r = sankeyLayout(
      { nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }], links: [{ source: 'A', target: 'B', count: 6 }, { source: 'A', target: 'C', count: 4 }] },
      { width: 200, height: 110 }, { nodeWidth: 10, nodePadding: 10 },
    );
    const h = Object.fromEntries(r.nodes.map((n) => [n.id, n.y1 - n.y0]));
    expect(h.A).toBeCloseTo(100, 6);
    expect(h.B).toBeCloseTo(60, 6);
    expect(h.C).toBeCloseTo(40, 6);
    expect(r.links.map((l) => [l.source, l.target, l.width])).toEqual([['A', 'B', 60], ['A', 'C', 40]]);
    // 같은 열(B · C)은 겹치지 않고 간격 10 이상, 모두 영역 안
    const [b, c] = [r.nodes[1], r.nodes[2]].sort((p, q) => p.y0 - q.y0);
    expect(c.y0 - b.y1).toBeGreaterThanOrEqual(10 - 1e-6);
    for (const n of r.nodes) {
      expect(n.y0).toBeGreaterThanOrEqual(-1e-6);
      expect(n.y1).toBeLessThanOrEqual(110 + 1e-6);
    }
  });

  it('뒤로 가는 링크(backward 또는 노드 목록 순서상 뒤로) · 0건 · 모르는 노드 · 자기 자신은 배치에서 빼고 dropped로 돌려준다 (순환이면 d3-sankey가 멈추므로)', () => {
    const r = sankeyLayout({
      nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
      links: [
        { source: 'A', target: 'B', count: 5 },
        { source: 'B', target: 'A', count: 1 },
        { source: 'B', target: 'C', count: 2, backward: true },
        { source: 'A', target: 'C', count: 0 },
        { source: 'A', target: 'Z', count: 3 },
        { source: 'C', target: 'C', count: 1 },
      ],
    }, { width: 300, height: 100 });
    expect(r.links.map((l) => [l.source, l.target])).toEqual([['A', 'B']]);
    expect(r.dropped).toEqual([
      { source: 'B', target: 'A', value: 1 },
      { source: 'B', target: 'C', value: 2 },
      { source: 'A', target: 'Z', value: 3 },
      { source: 'C', target: 'C', value: 1 },
    ]);
  });

  it('링크가 없으면 빈 결과 (d3를 부르지 않는다)', () => {
    expect(sankeyLayout({ nodes: [{ id: 'A' }], links: [] }, { width: 100, height: 100 })).toEqual({ nodes: [], links: [], dropped: [] });
  });

  it('입력을 바꾸지 않는다', () => {
    const data = { nodes: [{ id: 'A' }, { id: 'B' }], links: [{ source: 'A', target: 'B', count: 3 }] };
    const copy = structuredClone(data);
    sankeyLayout(data, { width: 100, height: 100 });
    expect(data).toEqual(copy);
  });
});

describe('seededRandom', () => {
  it('같은 시드는 같은 수열, 0 이상 1 미만', () => {
    const a = seededRandom(42), b = seededRandom(42), c = seededRandom(7);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(xs);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
  });
});

describe('forceLayout — 시드 고정 · 고정 반복으로 결정적인 힘 배치', () => {
  const nodes = ['shop', 'shopwh', 's2g', 'gT1E', 'gT2'].map((id) => ({ id }));
  const links = [
    { source: 'shop', target: 'shopwh', weight: 0.9 },
    { source: 'shopwh', target: 's2g', weight: 0.7 },
    { source: 's2g', target: 'gT1E', weight: 0.6 },
  ];
  const size = { width: 400, height: 300 };

  it('같은 입력 · 같은 시드 → 같은 좌표', () => {
    expect(forceLayout(nodes, links, size, 1)).toEqual(forceLayout(nodes, links, size, 1));
  });

  it('시드가 다르면 시작 위치가 달라 좌표가 다르다', () => {
    expect(forceLayout(nodes, links, size, 1)).not.toEqual(forceLayout(nodes, links, size, 2));
  });

  it('모든 노드가 여백 안 영역에 있고, 입력 순서대로 돌려준다', () => {
    const out = forceLayout(nodes, links, size, 3, { margin: 20 });
    expect(out.map((n) => n.id)).toEqual(nodes.map((n) => n.id));
    for (const n of out) {
      expect(n.x).toBeGreaterThanOrEqual(20);
      expect(n.x).toBeLessThanOrEqual(380);
      expect(n.y).toBeGreaterThanOrEqual(20);
      expect(n.y).toBeLessThanOrEqual(280);
    }
  });

  it('손계산: 밀어내기 0 · 링크 거리 100인 두 노드는 반복 뒤 거리 ≈ 100', () => {
    const out = forceLayout([{ id: 'a' }, { id: 'b' }], [{ source: 'a', target: 'b', weight: 1 }], { width: 600, height: 600 }, 5,
      { charge: 0, linkDistance: 100, iterations: 300, margin: 0 });
    expect(Math.hypot(out[0].x - out[1].x, out[0].y - out[1].y)).toBeCloseTo(100, 0);
  });

  it('모르는 노드를 가리키는 링크는 무시하고, 입력을 바꾸지 않는다', () => {
    const ns = [{ id: 'a' }, { id: 'b' }];
    const ls = [{ source: 'a', target: 'zzz', weight: 1 }];
    const copy = structuredClone([ns, ls]);
    expect(forceLayout(ns, ls, size, 1)).toHaveLength(2);
    expect([ns, ls]).toEqual(copy);
  });
  it('손계산: 시작 위치(x · y)를 주고 반복 0번이면 그 자리 그대로 (여백 안으로 자름)', () => {
    const out = forceLayout([{ id: 'a', x: 100, y: 50 }, { id: 'b', x: 390, y: 5 }], [], size, 1, { iterations: 0, margin: 20 });
    expect(out).toEqual([{ id: 'a', x: 100, y: 50 }, { id: 'b', x: 380, y: 20 }]);
  });

  it('손계산: 밀어내기 0 · 링크 없음 · anchor 0.5면 서로 먼 두 노드는 시작 자리에 머문다 (가운데로 끌지 않음)', () => {
    const out = forceLayout([{ id: 'a', x: 100, y: 50 }, { id: 'b', x: 300, y: 250 }], [], size, 1, { charge: 0, anchor: 0.5, margin: 0 });
    expect(out[0].x).toBeCloseTo(100, 6);
    expect(out[0].y).toBeCloseTo(50, 6);
    expect(out[1].x).toBeCloseTo(300, 6);
    expect(out[1].y).toBeCloseTo(250, 6);
  });

  it('anchor가 있으면 공정 순서(왼쪽 → 오른쪽)로 둔 시작 위치의 좌우 순서가 링크로 당겨도 유지된다', () => {
    const ns = [{ id: 'shop', x: 40, y: 150 }, { id: 'shopwh', x: 150, y: 150 }, { id: 's2g', x: 260, y: 150 }, { id: 'gT1E', x: 360, y: 150 }];
    const out = forceLayout(ns, links, size, 7, { anchor: 0.3 });
    const xs = out.map((n) => n.x);
    expect([...xs].sort((p, q) => p - q)).toEqual(xs);
  });

  it('시작 위치가 없는 노드의 좌표는 anchor 기본값(0)일 때 예전과 같다 (기존 호출 그대로)', () => {
    expect(forceLayout(nodes.map((n) => ({ id: n.id })), links, size, 1)).toEqual(forceLayout(nodes, links, size, 1));
  });
});
