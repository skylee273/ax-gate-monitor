/**
 * Mock API Gateway 앱 — docs/api/gateway-spec.md 규격으로 응답하는 시뮬레이터 (listen은 main.ts).
 *
 * 상태: 설정 · 세대(generation) · 적용 시각 · 실황/평시 하루 · 시뮬레이터 시계 기준점.
 * 설정을 적용(PUT /_sim/config)하면 하루를 다시 만들고 시계를 config.start로 되돌린다.
 * 상태는 한 객체로 묶어 한 번에 바꿔 끼우므로, 요청은 예전 하루나 새 하루 중 하나만 본다.
 *
 * 시뮬레이터 전용(실제 Gateway에는 없음): profile=normal 쿼리 → 정체 시나리오가 없는 "평시" 하루 (운항 지연도 없음),
 * /_sim/info · /_sim/config.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  DEFAULT_SIM_CONFIG, formatDbTime, kstDayStart, parseDbTime, toIsoKst, validateSimConfig, type FlightRow, type Page, type SimConfig,
} from '@ax/shared';
import { flightsAsOf, scheduleFor, simOptionsOf, simulateDay, type SimResult } from './sim.js';

/** 이 시간 이내 행은 아직 반환하지 않음 (지연 커밋 대비) 기본값 */
const DEFAULT_SAFETY_LAG_MS = 30_000;

export interface CreateAppOptions {
  config: SimConfig;
  /** 적용한 설정을 저장할 파일. null이면 저장하지 않는다 */
  configFile: string | null;
  /** 실제 시각(epoch ms) */
  clock: () => number;
  /** 이 시간(ms) 이내 행은 아직 반환하지 않음. 기본 30초 */
  safetyLagMs?: number;
  /** 경고 1줄 (기본 console.warn) */
  warn?: (msg: string) => void;
  /** 정보 1줄 (기본 console.log) */
  log?: (msg: string) => void;
}

/** 한 번에 바꿔 끼우는 시뮬레이터 상태 */
interface SimState {
  config: SimConfig;
  generation: number;
  /** 적용(또는 기동) 실제 시각 */
  appliedAt: number;
  /** 시뮬레이션 날짜 0시 (KST) */
  day0: number;
  live: SimResult;
  normal: SimResult;
  seedFor: (dayMs: number) => number;
  /** 적용 순간의 시뮬레이터 시각 (= day0 + config.start) */
  simAnchor: number;
  realAnchor: number;
}

const hmMs = (hm: string) => (+hm.slice(0, 2) * 60 + +hm.slice(3, 5)) * 60_000;

/** 환경변수 SIM_DATE(YYYY-MM-DD 또는 YYYYMMDD) · SIM_START · SIM_SPEED를 기본값에 덮는다. 빈 값은 없음. 검사 실패면 경고 1줄과 기본값 */
export function configFromEnv(env: Record<string, string | undefined>, warn: (msg: string) => void = console.warn): SimConfig {
  const raw: Record<string, unknown> = structuredClone(DEFAULT_SIM_CONFIG) as unknown as Record<string, unknown>;
  if (env.SIM_DATE) raw.date = env.SIM_DATE.replaceAll('-', '');
  if (env.SIM_START) raw.start = env.SIM_START;
  if (env.SIM_SPEED) raw.speed = Number(env.SIM_SPEED);
  const r = validateSimConfig(raw);
  if (r.ok) return r.config;
  warn(`[mock-gateway] 환경변수 SIM_DATE · SIM_START · SIM_SPEED가 잘못되어 기본값으로 뜹니다: ${r.errors.join(' / ')}`);
  return structuredClone(DEFAULT_SIM_CONFIG);
}

/**
 * 기동 설정: 파일이 있으면 그 파일(검사 통과 시), 없으면 기본값에 환경변수를 덮은 값.
 * 파일이 깨졌으면 경고 1줄을 남기고 기본값(환경변수를 덮은 값)으로 뜬다.
 */
export function loadSimConfig(opts: { file: string | null; env: Record<string, string | undefined>; warn?: (msg: string) => void }): {
  config: SimConfig;
  source: 'file' | 'default';
} {
  const warn = opts.warn ?? console.warn;
  if (opts.file && existsSync(opts.file)) {
    let reason: string;
    try {
      const r = validateSimConfig(JSON.parse(readFileSync(opts.file, 'utf8')));
      if (r.ok) return { config: r.config, source: 'file' };
      reason = r.errors.join(' / ');
    } catch (e) {
      reason = (e as Error).message;
    }
    warn(`[mock-gateway] 설정 파일 ${opts.file}이(가) 잘못되어 기본값으로 뜹니다: ${reason}`);
  }
  return { config: configFromEnv(opts.env, warn), source: 'default' };
}

export function createApp(opts: CreateAppOptions): FastifyInstance {
  const { clock, configFile } = opts;
  const safetyLag = opts.safetyLagMs ?? DEFAULT_SAFETY_LAG_MS;
  const warn = opts.warn ?? console.warn;
  const log = opts.log ?? console.log;
  /** 날짜가 null일 때 쓰는 날: Mock Gateway를 띄운 날 (KST) */
  const bootDay = kstDayStart(clock());

  function build(config: SimConfig, generation: number): SimState {
    const now = clock();
    const day0 = config.date ? parseDbTime(config.date) : bootDay;
    const t0 = performance.now();
    const o = simOptionsOf(config);
    const live = simulateDay(day0, o.live);
    const normal = simulateDay(day0, o.normal);
    log(
      `[sim] #${generation} ${formatDbTime(day0, 8)} bills=${live.bills} events=${live.events.length} voc=${live.vocs.length} ` +
        `(normal bills=${normal.bills}) in ${Math.round(performance.now() - t0)}ms · start ${config.start} ×${config.speed}`,
    );
    return { config, generation, appliedAt: now, day0, live, normal, seedFor: o.seedFor, simAnchor: day0 + hmMs(config.start), realAnchor: now };
  }

  let state = build(opts.config, 1);

  const simNowOf = (s: SimState) => s.simAnchor + (clock() - s.realAnchor) * s.config.speed;
  const view = (s: SimState) => ({
    config: s.config,
    defaults: DEFAULT_SIM_CONFIG,
    generation: s.generation,
    appliedAt: toIsoKst(s.appliedAt),
    day: formatDbTime(s.day0, 8),
    simNow: toIsoKst(simNowOf(s)),
    totals: { bills: s.live.bills, events: s.live.events.length, voc: s.live.vocs.length },
  });

  const app = Fastify({ logger: false });
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const dec = <T,>(s: string): T => JSON.parse(Buffer.from(s, 'base64url').toString());
  const dataset = (s: SimState, q: { profile?: string }): SimResult => (q.profile === 'normal' ? s.normal : s.live);
  const horizon = (s: SimState, q: { profile?: string }) => (q.profile === 'normal' ? Infinity : simNowOf(s) - safetyLag);

  /** (키, 보조키) 기준 키셋 페이지네이션 — 실제 Gateway의 WHERE (CHG_HIST_TM, BILL_NO) > (:t, :k) 와 동일 */
  function keyset<T>(
    s: SimState, rows: { t: number; row: T }[], key: (r: T) => [string, string], q: { from?: string; cursor?: string; limit?: string }, until: number,
  ): Page<T> {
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
    return { items, nextCursor: enc(last), hasMore, asOf: toIsoKst(simNowOf(s)) };
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    reply.status(err.statusCode ?? 500).send({ code: err.statusCode === 400 ? 'BAD_REQUEST' : 'INTERNAL', message: err.message });
  });

  app.get('/health', async () => ({ ok: true, simNow: toIsoKst(simNowOf(state)) }));

  app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/bond/bill-loc-hist', async (req) => {
    const s = state;
    return keyset(s, dataset(s, req.query).events, (r) => [r.CHG_HIST_TM, r.BILL_NO], req.query, horizon(s, req.query));
  });

  app.post<{ Body: { billNos: string[] }; Querystring: { profile?: string } }>('/v1/sales/bill-headers', async (req) => {
    const nos = (req.body?.billNos ?? []).slice(0, 500);
    const h = dataset(state, req.query).headers;
    return nos.map((n) => h.get(n)).filter(Boolean);
  });

  app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/voc', async (req) => {
    const s = state;
    return keyset(s, dataset(s, req.query).vocs, (r) => [r.RCPT_DTTM, r.VOC_NO], req.query, horizon(s, req.query));
  });

  /** 운항 정보: 하루 전체, 페이지 없음. 당일은 시뮬레이션 운항편, 다른 날짜는 설정 시드(없으면 날짜 시드) · 지연 비율의 스케줄 */
  app.get<{ Querystring: { date?: string; profile?: string } }>('/v1/flights', async (req): Promise<FlightRow[]> => {
    const s = state;
    const { date } = req.query;
    if (!date || !/^\d{8}$/.test(date)) throw Object.assign(new Error('date(YYYYMMDD)가 필요합니다'), { statusCode: 400 });
    const dayMs = parseDbTime(date);
    const rows = date === formatDbTime(s.day0, 8)
      ? dataset(s, req.query).flights
      : scheduleFor(dayMs, s.seedFor(dayMs), { flightDelayRate: s.config.flightDelayRate });
    // 상태는 시뮬레이터 현재 시각 기준 (출발시각이 지났으면 DEP). 평시 프로필은 지연 없는 스케줄
    return flightsAsOf(rows, simNowOf(s), { noDelay: req.query.profile === 'normal' });
  });

  /** 시뮬레이터 상태 (실제 Gateway에는 없음) */
  app.get('/_sim/info', async () => {
    const s = state;
    return {
      simNow: toIsoKst(simNowOf(s)), day: formatDbTime(s.day0, 8), speed: s.config.speed, scenarios: s.config.scenarios,
      totals: { bills: s.live.bills, events: s.live.events.length, voc: s.live.vocs.length },
      generation: s.generation, appliedAt: toIsoKst(s.appliedAt), config: s.config,
    };
  });

  /** 시뮬레이터 설정 (실제 Gateway에는 없음) */
  app.get('/_sim/config', async () => view(state));

  app.put('/_sim/config', async (req, reply) => {
    const r = validateSimConfig(req.body);
    if (!r.ok) return reply.status(400).send({ code: 'BAD_REQUEST', message: '시뮬레이터 설정이 올바르지 않습니다', errors: r.errors });
    // 새 하루를 다 만든 뒤 한 번에 바꿔 끼운다
    state = build(r.config, state.generation + 1);
    if (configFile) {
      try {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, `${JSON.stringify(r.config, null, 2)}\n`);
      } catch (e) {
        warn(`[mock-gateway] 설정 파일 저장 실패 (적용은 유지): ${(e as Error).message}`);
      }
    }
    return view(state);
  });

  return app;
}
