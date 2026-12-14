/**
 * Mock API Gateway — docs/api/gateway-spec.md 규격으로 응답하는 시뮬레이터.
 *
 * 환경변수
 *   PORT=4100
 *   SIM_DATE=2026-12-14      시뮬레이션 날짜 (기본: 오늘, KST)
 *   SIM_START=15:20          서버 기동 시점의 시뮬레이션 시각 (KST)
 *   SIM_SPEED=1              배속 (1 = 실시간)
 *   SAFETY_LAG_SEC=30        이 시간 이내 행은 아직 반환하지 않음 (지연 커밋 대비)
 *
 * 시뮬레이터 전용(실제 Gateway에는 없음): profile=normal 쿼리 → 정체 시나리오가 없는 "평시" 하루 (운항 지연도 없음).
 */
import Fastify from 'fastify';
import { formatDbTime, kstDayStart, parseDbTime, toIsoKst, type FlightRow, type Page } from '@ax/shared';
import { DEFAULT_SCENARIOS, flightsAsOf, scheduleFor, simulateDay, type SimResult } from './sim.js';

const PORT = Number(process.env.PORT ?? 4100);
const SPEED = Number(process.env.SIM_SPEED ?? 1);
const SAFETY_LAG = Number(process.env.SAFETY_LAG_SEC ?? 30) * 1000;

const realDay = kstDayStart(Date.now());
const day0 = process.env.SIM_DATE ? kstDayStart(Date.parse(`${process.env.SIM_DATE}T12:00:00+09:00`)) : realDay;
const [sh, sm] = (process.env.SIM_START ?? '15:20').split(':').map(Number);
const simAnchor = day0 + (sh * 60 + sm) * 60_000;
const realAnchor = Date.now();
const simNow = () => simAnchor + (Date.now() - realAnchor) * SPEED;

const t0 = performance.now();
const live = simulateDay(day0);
// 평시 프로필: 같은 날, 정체 원인 없음, 다른 시드 (4주 평시를 대신하는 기준선)
const normal = simulateDay(day0, { scenarios: [], seed: 7_777_777 });
console.log(
  `[sim] ${formatDbTime(day0, 8)} bills=${live.bills} events=${live.events.length} voc=${live.vocs.length} ` +
    `(normal bills=${normal.bills}) in ${Math.round(performance.now() - t0)}ms · start ${process.env.SIM_START ?? '15:20'} ×${SPEED}`,
);

const app = Fastify({ logger: false });
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const dec = <T,>(s: string): T => JSON.parse(Buffer.from(s, 'base64url').toString());
const dataset = (q: { profile?: string }): SimResult => (q.profile === 'normal' ? normal : live);
const horizon = (q: { profile?: string }) => (q.profile === 'normal' ? Infinity : simNow() - SAFETY_LAG);

/** (키, 보조키) 기준 키셋 페이지네이션 — 실제 Gateway의 WHERE (CHG_HIST_TM, BILL_NO) > (:t, :k) 와 동일 */
function keyset<T>(rows: { t: number; row: T }[], key: (r: T) => [string, string], q: { from?: string; cursor?: string; limit?: string }, until: number): Page<T> {
  const limit = Math.min(Math.max(Number(q.limit ?? 1000), 1), 5000);
  let after: [string, string] | null = null;
  let fromKey: string | null = null;
  if (q.cursor) after = dec<[string, string]>(q.cursor);
  else if (q.from) fromKey = q.from;
  else throw Object.assign(new Error('from 또는 cursor가 필요합니다'), { statusCode: 400 });

  // 이진 탐색으로 시작 위치
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const k = key(rows[mid].row);
    const before = after ? k[0] < after[0] || (k[0] === after[0] && k[1] <= after[1]) : k[0] < fromKey!;
    if (before) lo = mid + 1;
    else hi = mid;
  }
  const items: T[] = [];
  let i = lo;
  for (; i < rows.length && items.length < limit && rows[i].t <= until; i++) items.push(rows[i].row);
  const last = items.length ? key(items[items.length - 1]) : after ?? [fromKey!, ''];
  const hasMore = i < rows.length && rows[i].t <= until;
  return { items, nextCursor: enc(last), hasMore, asOf: toIsoKst(simNow()) };
}

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  reply.status(err.statusCode ?? 500).send({ code: err.statusCode === 400 ? 'BAD_REQUEST' : 'INTERNAL', message: err.message });
});

app.get('/health', async () => ({ ok: true, simNow: toIsoKst(simNow()) }));

app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/bond/bill-loc-hist', async (req) =>
  keyset(dataset(req.query).events, (r) => [r.CHG_HIST_TM, r.BILL_NO], req.query, horizon(req.query)),
);

app.post<{ Body: { billNos: string[] }; Querystring: { profile?: string } }>('/v1/sales/bill-headers', async (req) => {
  const nos = (req.body?.billNos ?? []).slice(0, 500);
  const h = dataset(req.query).headers;
  return nos.map((n) => h.get(n)).filter(Boolean);
});

app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/voc', async (req) =>
  keyset(dataset(req.query).vocs, (r) => [r.RCPT_DTTM, r.VOC_NO], req.query, horizon(req.query)),
);

/** 운항 정보: 하루 전체, 페이지 없음. 당일은 시뮬레이션 운항편, 다른 날짜는 날짜 시드 스케줄 */
app.get<{ Querystring: { date?: string; profile?: string } }>('/v1/flights', async (req): Promise<FlightRow[]> => {
  const { date } = req.query;
  if (!date || !/^\d{8}$/.test(date)) throw Object.assign(new Error('date(YYYYMMDD)가 필요합니다'), { statusCode: 400 });
  const rows = date === formatDbTime(day0, 8) ? dataset(req.query).flights : scheduleFor(parseDbTime(date));
  // 상태는 시뮬레이터 현재 시각 기준 (출발시각이 지났으면 DEP). 평시 프로필은 지연 없는 스케줄
  return flightsAsOf(rows, simNow(), { noDelay: req.query.profile === 'normal' });
});

/** 시뮬레이터 상태 (실제 Gateway에는 없음) */
app.get('/_sim/info', async () => ({
  simNow: toIsoKst(simNow()), day: formatDbTime(day0, 8), speed: SPEED, scenarios: DEFAULT_SCENARIOS,
  totals: { bills: live.bills, events: live.events.length, voc: live.vocs.length },
}));

app.listen({ port: PORT, host: '0.0.0.0' }).then(() => console.log(`[mock-gateway] http://localhost:${PORT}`));
