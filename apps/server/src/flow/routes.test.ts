import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { CLUSTERS, FLOW_NETWORK_DEFAULTS, parseDbTime, type FlowNetwork, type FlowSankey, type FlowTimeline, type Level } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import { registerFlowRoutes } from './routes.js';

const DATE = '20261215';
const TODAY = '20261216';
const at = (hm: string, date = DATE) => parseDbTime(`${date}${hm.replace(':', '')}`);

const clusters = (t: number, shopRatio: number): HistoryRecord => ({
  kind: 'clusters', t,
  items: CLUSTERS.map((c) => ({ id: c.id, count: 2, avgDwellMin: 5, ratio: c.id === 'shop' ? shopRatio : c.id === 'shopwh' ? shopRatio * 2 : 0.5, level: 'ok' as Level, voc1h: 0 })),
});
const flows = (hour: number, count: number, date = DATE): Extract<HistoryRecord, { kind: 'flows' }> => ({
  kind: 'flows', t: at(`${String(hour).padStart(2, '0')}:00`, date), hour,
  links: [{ from: 'shop', to: 'shopwh', count, bySaleType: { 대면: count }, byGate: { T1E: count } }],
});

function setup(records: HistoryRecord[], pending: Extract<HistoryRecord, { kind: 'flows' }> | null = null) {
  const calls: [string, string, string | undefined][] = [];
  const app = Fastify();
  registerFlowRoutes(app, {
    history: {
      days: async () => [...new Set(records.map((r) => DATE_OF(r.t)))].sort(),
      read: async (from, to, kind) => {
        calls.push([from, to, kind]);
        return records.filter((r) => DATE_OF(r.t) >= from && DATE_OF(r.t) <= to && (!kind || r.kind === kind));
      },
    },
    now: () => at('12:30', TODAY),
    pending: () => pending,
  });
  return { app, calls };
}
const DATE_OF = (t: number) => (t >= parseDbTime(TODAY) ? TODAY : DATE);

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

describe('흐름 분석 API — 입력 검사', () => {
  it('date가 없거나 잘못된 날짜면 400 (모든 날짜 라우트)', async () => {
    ({ app } = setup([]));
    for (const path of ['/api/flow/timeline', '/api/flow/sankey', '/api/flow/network']) {
      for (const q of ['', '?date=', '?date=2026-12-15', '?date=20261332', '?date=2026121']) {
        const res = await app.inject({ method: 'GET', url: `${path}${q}` });
        expect(res.statusCode, `${path}${q}`).toBe(400);
        expect(res.json().message).toMatch(/date/);
      }
    }
  });

  it('from · to가 HH:MM이 아니거나 from ≥ to면 400', async () => {
    ({ app } = setup([]));
    for (const q of ['from=9:00', 'to=25:00', 'from=10:00&to=10:00', 'from=11:00&to=10:00']) {
      expect((await app.inject({ method: 'GET', url: `/api/flow/sankey?date=${DATE}&${q}` })).statusCode, q).toBe(400);
      expect((await app.inject({ method: 'GET', url: `/api/flow/network?date=${DATE}&${q}` })).statusCode, q).toBe(400);
    }
  });

  it('by는 saleType · gate만, 연결망 기준값은 허용 범위 · 10분 단위만', async () => {
    ({ app } = setup([]));
    expect((await app.inject({ method: 'GET', url: `/api/flow/sankey?date=${DATE}&by=custNo` })).statusCode).toBe(400);
    for (const q of ['minR=1.5', 'minR=-0.1', 'minR=x', 'maxLagMin=15', 'maxLagMin=190', 'minSamples=2', 'minSamples=1.5']) {
      expect((await app.inject({ method: 'GET', url: `/api/flow/network?date=${DATE}&${q}` })).statusCode, q).toBe(400);
    }
  });
});

describe('흐름 분석 API — 응답', () => {
  const records: HistoryRecord[] = [
    ...[1, 2, 3, 4].map((v, i) => clusters(at(`10:${i}0`), v)),
    flows(9, 2), flows(10, 3),
    { kind: 'insight', t: at('10:05'), headline: '머리', source: 'rule' },
  ];

  it('/api/flow/days: 이력이 있는 날짜 목록', async () => {
    ({ app } = setup([...records, flows(1, 1, TODAY)]));
    expect((await app.inject({ method: 'GET', url: '/api/flow/days' })).json()).toEqual([DATE, TODAY]);
  });

  it('/api/flow/timeline: 그날 clusters만 10분 칸으로', async () => {
    let calls;
    ({ app, calls } = setup(records));
    const tl = (await app.inject({ method: 'GET', url: `/api/flow/timeline?date=${DATE}` })).json() as FlowTimeline;
    expect(tl.points.map((p) => p.t)).toEqual([at('10:00'), at('10:10'), at('10:20'), at('10:30')]);
    expect(calls).toEqual([[DATE, DATE, 'clusters']]);
  });

  it('/api/flow/sankey: 기본 범위는 하루 전체, by=saleType이면 분해 · 시별 분포', async () => {
    ({ app } = setup(records));
    const s = (await app.inject({ method: 'GET', url: `/api/flow/sankey?date=${DATE}&by=saleType` })).json() as FlowSankey;
    expect(s).toMatchObject({ from: '00:00', to: '24:00', hours: [9, 10], by: 'saleType', includesLive: false });
    expect(s.links).toEqual([{
      source: 'shop', target: 'shopwh', count: 5, backward: false, breakdown: { 대면: 5 },
      byHour: [{ hour: 9, count: 2, breakdown: { 대면: 2 } }, { hour: 10, count: 3, breakdown: { 대면: 3 } }],
    }]);
  });

  it('/api/flow/sankey: 오늘이면 엔진 메모리의 진행 중인 시를 합친다 (지난 날은 합치지 않는다)', async () => {
    ({ app } = setup([...records, flows(11, 4, TODAY)], flows(12, 1, TODAY)));
    const today = (await app.inject({ method: 'GET', url: `/api/flow/sankey?date=${TODAY}` })).json() as FlowSankey;
    expect(today).toMatchObject({ hours: [11, 12], includesLive: true });
    expect(today.links[0].count).toBe(5);
    const past = (await app.inject({ method: 'GET', url: `/api/flow/sankey?date=${DATE}` })).json() as FlowSankey;
    expect(past.includesLive).toBe(false);
  });

  it('/api/flow/network: 기본 기준값(0.6 · 60분 · 12)을 응답에 적고, 추정 표시 · 문구 · 표본 수를 준다', async () => {
    ({ app } = setup(records));
    const n = (await app.inject({ method: 'GET', url: `/api/flow/network?date=${DATE}` })).json() as FlowNetwork;
    expect(n.params).toEqual({ ...FLOW_NETWORK_DEFAULTS, stepMin: 10 });
    expect(n).toMatchObject({ estimated: true, label: '함께 막힘 · 반대로 움직임 정도(추정 연관, 인과 아님)', samples: 4 });
    expect(n.links).toEqual([]); // 표본 4 < 최소 12
  });

  it('/api/flow/network: 쿼리 기준값을 쓰고 응답에 그대로 적는다', async () => {
    ({ app } = setup(records));
    const n = (await app.inject({ method: 'GET', url: `/api/flow/network?date=${DATE}&minR=0.9&maxLagMin=0&minSamples=4&from=10:00&to=11:00` })).json() as FlowNetwork;
    expect(n.params).toEqual({ minR: 0.9, maxLagMin: 0, minSamples: 4, stepMin: 10 });
    expect(n.links.map((l) => [l.source, l.target, l.n])).toEqual([['shop', 'shopwh', 4]]);
    expect(n.links[0].r).toBeCloseTo(1, 10);
  });
});
