/**
 * Mock API Gateway 앱 — docs/api/gateway-spec.md 규격으로 응답하는 시뮬레이터 (listen은 main.ts).
 *
 * 상태: 설정 · 세대(generation) · 적용 시각 · 만든 날들(실황/평시) · 시뮬레이터 시계 기준점.
 * 설정을 적용(PUT /_sim/config)하면 날 0을 다시 만들고 시계를 config.start로 되돌린다.
 * 상태는 한 객체로 묶어 한 번에 바꿔 끼우므로, 요청은 예전 설정이나 새 설정 중 하나만 본다.
 *
 * 여러 날(config.days > 1): 시뮬레이터 시각이 자정을 넘으면 다음 날로 이어 간다.
 * - 날 i는 게으르게 만든다: 시뮬레이터 시각이 그날 0시 − LOOKAHEAD_MS(전날 22:00)를 지난 첫 요청에서 (simDayOptionsOf).
 *   같은 세대 안에서 날을 덧붙이고 버리는 것은 한 요청 안에서 끝난다(await 없음).
 * - 보관은 어제 · 오늘 · 내일만: 진행 중인 날 순번 − 1 이상인 날만 남기고 그 전 날은 버린다 (하루 약 19MB × 배율이라
 *   14일 · 최대 배율 9면 GB 단위). 서버는 첫 수집을 그날 06:00부터 하므로 어제(자정 넘은 행 · 헤더)까지면 된다.
 *   흐름은 남긴 가장 이른 날 0시(keptFrom) 이후 행만 남긴다 — 버린 날의 자정 넘은 행도 그 시각 이후면 남고, 그 빌의 헤더도 남긴다.
 *   한 번에 여러 날을 건너뛰면 그 사이 날은 만들지 않는다. keptFrom보다 이른 from · 커서로 오면 400 (빈 페이지로 넘기지 않는다).
 * - 이벤트 · VOC는 만든 날들을 시각 순으로 이어 붙인 하나의 흐름 → 키셋 커서가 날을 넘어 끊기지 않는다.
 *   아직 만들지 않은 날의 0시 이후 행은 주지 않는다(frontier) — 나중에 그 날을 만들어도 이미 지나간 커서 뒤에 끼어들지 않게.
 * - 날이 바뀌어도 generation은 그대로. 기간 끝(시작일 0시 + days일)에 이르면 시뮬레이터 시각이 거기서 멈춘다.
 * days = 1(기본)이면 날 0 하나뿐이고 frontier도 없고 버리지도 않아 지금과 같은 응답이다 (자정에 시각이 멈추는 것만 다르다).
 *
 * 시뮬레이터 전용(실제 Gateway에는 없음): profile=normal 쿼리 → 정체 시나리오가 없는 "평시" 하루 (운항 지연도 없음),
 * /_sim/info · /_sim/config.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  DEFAULT_SIM_CONFIG, formatDbTime, kstDayStart, parseDbTime, SIM_RANGE_DISCARDED, simDayOf, toIsoKst, validateSimConfig, weekdayOf, WEEKDAY_LABEL,
  type FlightRow, type Page, type SaleBillHeader, type SimConfig,
} from '@ax/shared';
import { flightsAsOf, scheduleFor, simDayOptionsOf, simOptionsOf, simulateDay, type SimResult } from './sim.js';

/** 이 시간 이내 행은 아직 반환하지 않음 (지연 커밋 대비) 기본값 */
const DEFAULT_SAFETY_LAG_MS = 30_000;
const DAY_MS = 86_400_000;
/** 다음 날을 미리 만드는 시간: 시뮬레이터 시각이 다음 날 0시 − 2시간(전날 22:00)을 지나면 만든다 */
const LOOKAHEAD_MS = 2 * 3_600_000;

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

type Row<T> = { t: number; row: T };
type Profile = 'live' | 'normal';

/** 만든 날 하나 (날 i) */
interface SimDay {
  index: number;
  /** 그날 0시 (KST) */
  dayMs: number;
  /** 그날 실황 시드 (운항편 재현용) */
  seed: number;
  live: SimResult;
  normal: SimResult;
}

/** 만든 날들을 시각 순으로 이어 붙인 흐름 (프로필별) */
interface Stream {
  events: Row<SimResult['events'][number]['row']>[];
  vocs: Row<SimResult['vocs'][number]['row']>[];
}

/** 한 번에 바꿔 끼우는 시뮬레이터 상태. days · streams는 같은 세대 안에서 날을 덧붙일 때만 바뀐다 */
interface SimState {
  config: SimConfig;
  generation: number;
  /** 적용(또는 기동) 실제 시각 */
  appliedAt: number;
  /** 시작일 0시 (KST) */
  day0: number;
  /** 기간 끝 = 시작일 0시 + days일. 시뮬레이터 시각은 여기서 멈춘다 */
  endMs: number;
  /** 보관 중인 만든 날 (순번 오름차순, 비지 않음) */
  days: SimDay[];
  streams: Record<Profile, Stream>;
  /** 버린 날이 있으면 남긴 가장 이른 날 0시 (흐름은 이 시각 이후 행만). 없으면 null */
  keptFrom: number | null;
  /** 버린 날의 빌 중 keptFrom 이후 행이 남은 빌의 헤더 (프로필별) */
  carryHeaders: Record<Profile, Map<string, SaleBillHeader>>;
  /** 만든 날 전체(버린 날 포함)의 실황 합계 */
  built: { bills: number; events: number; voc: number };
  seedFor: (dayMs: number) => number;
  /** 적용 순간의 시뮬레이터 시각 (= day0 + config.start) */
  simAnchor: number;
  realAnchor: number;
}

const hmMs = (hm: string) => (+hm.slice(0, 2) * 60 + +hm.slice(3, 5)) * 60_000;

/** 정렬된 두 흐름을 (t, 보조키) 순으로 합친다. 앞 흐름의 끝이 뒤 흐름의 처음보다 앞서면(보통) 그냥 이어 붙인다 */
function mergeRows<T>(a: Row<T>[], b: Row<T>[], sub: (r: T) => string): Row<T>[] {
  const before = (x: Row<T>, y: Row<T>) => x.t < y.t || (x.t === y.t && sub(x.row) < sub(y.row));
  if (!a.length) return b;
  if (!b.length || before(a[a.length - 1], b[0])) return a.concat(b);
  const out: Row<T>[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) out.push(before(b[j], a[i]) ? b[j++] : a[i++]);
  while (i < a.length) out.push(a[i++]);
  while (j < b.length) out.push(b[j++]);
  return out;
}

const totalsOf = (rs: SimResult[]) => ({
  bills: rs.reduce((n, r) => n + r.bills, 0),
  events: rs.reduce((n, r) => n + r.events.length, 0),
  voc: rs.reduce((n, r) => n + r.vocs.length, 0),
});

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

  /** 날 i를 만든다. 메모리는 힙 사용량 차이로 대강 잰다 (GC 시점에 따라 흔들린다) */
  function makeDay(config: SimConfig, generation: number, day0: number, i: number): SimDay {
    const t0 = performance.now();
    const h0 = process.memoryUsage().heapUsed;
    const d = simDayOptionsOf(config, day0, i);
    const live = simulateDay(d.dayMs, d.live);
    const normal = simulateDay(d.dayMs, d.normal);
    const heap = process.memoryUsage().heapUsed;
    const mb = (b: number) => (b / 1_048_576).toFixed(1);
    log(
      `[sim] #${generation} 날 ${i + 1}/${config.days} ${formatDbTime(d.dayMs, 8)}(${WEEKDAY_LABEL[weekdayOf(d.dayMs)]}) ×${d.live.scale} ` +
        `bills=${live.bills} events=${live.events.length} voc=${live.vocs.length} (normal bills=${normal.bills}) ` +
        `in ${Math.round(performance.now() - t0)}ms · 힙 +${mb(heap - h0)}MB (총 ${mb(heap)}MB)` +
        (i === 0 ? ` · start ${config.start} ×${config.speed}` : ''),
    );
    return { index: i, dayMs: d.dayMs, seed: d.seed, live, normal };
  }

  function build(config: SimConfig, generation: number): SimState {
    const now = clock();
    const day0 = config.date ? parseDbTime(config.date) : bootDay;
    const d0 = makeDay(config, generation, day0, 0);
    const streams: Record<Profile, Stream> = {
      live: { events: d0.live.events, vocs: d0.live.vocs },
      normal: { events: d0.normal.events, vocs: d0.normal.vocs },
    };
    return {
      config, generation, appliedAt: now, day0, endMs: simDayOf(config, day0, day0).endMs, days: [d0], streams,
      keptFrom: null, carryHeaders: { live: new Map(), normal: new Map() }, built: totalsOf([d0.live]),
      seedFor: simOptionsOf(config).seedFor, simAnchor: day0 + hmMs(config.start), realAnchor: now,
    };
  }

  let state = build(opts.config, 1);

  /** 시뮬레이터 시각 — 기간 끝에서 멈춘다 */
  const simNowOf = (s: SimState) => Math.min(s.simAnchor + (clock() - s.realAnchor) * s.config.speed, s.endMs);

  const lastIndexOf = (s: SimState) => s.days[s.days.length - 1].index;

  /** 진행 중인 날 순번 − 1보다 이른 날을 버리고, 흐름을 keptFrom 이후로 자른다 (days > 1만) */
  function pruneDays(s: SimState, keepFrom: number): void {
    if (s.config.days <= 1 || keepFrom <= 0) return;
    const keptFrom = s.day0 + keepFrom * DAY_MS;
    if (s.keptFrom !== null && s.keptFrom >= keptFrom) return;
    const dropped = s.days.filter((d) => d.index < keepFrom);
    s.days = s.days.filter((d) => d.index >= keepFrom);
    const firstAt = <T,>(rows: Row<T>[]) => {
      let lo = 0, hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].t < keptFrom) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    for (const p of ['live', 'normal'] as const) {
      const st = s.streams[p];
      s.streams[p] = { events: st.events.slice(firstAt(st.events)), vocs: st.vocs.slice(firstAt(st.vocs)) };
      // 자정 넘은 행은 다음 날 몇 시간 안에 끝나므로 이번에 버린 날만 본다 (그 전 carry는 이미 keptFrom 전)
      const carry = new Map<string, SaleBillHeader>();
      for (const d of dropped) {
        for (const e of d[p].events) {
          if (e.t < keptFrom || carry.has(e.row.BILL_NO)) continue;
          const h = d[p].headers.get(e.row.BILL_NO);
          if (h) carry.set(e.row.BILL_NO, h);
        }
      }
      s.carryHeaders[p] = carry;
    }
    s.keptFrom = keptFrom;
    if (dropped.length) {
      log(
        `[sim] #${s.generation} 날 ${dropped.map((d) => d.index + 1).join(',')} 버림 — 보관: ${formatDbTime(keptFrom, 8)} 0시 이후 ` +
          `(남은 날 ${s.days.length}개, 넘겨 둔 헤더 ${s.carryHeaders.live.size}건)`,
      );
    }
  }

  /**
   * 시뮬레이터 시각 + LOOKAHEAD_MS까지의 날(기간 안)을 만들어 덧붙이고, 어제보다 이른 날을 버린다. 요청마다 처음에 부른다.
   * 먼저 버리고 나서 만든다 — 한 번에 여러 날을 건너뛰면 버릴 날은 만들지 않는다.
   */
  function ensureDays(s: SimState): SimState {
    const want = Math.min(s.config.days - 1, simDayOf(s.config, simNowOf(s) + LOOKAHEAD_MS, s.day0).index);
    const keepFrom = Math.min(s.config.days - 1, simDayOf(s.config, simNowOf(s), s.day0).index) - 1;
    const next = Math.max(lastIndexOf(s) + 1, keepFrom);
    pruneDays(s, keepFrom); // 다 버려 days가 비는 것은 keepFrom > 마지막 날일 때뿐 — 그때 next = keepFrom ≤ want라 아래에서 다시 채운다
    for (let i = next; i <= want; i++) {
      const d = makeDay(s.config, s.generation, s.day0, i);
      s.days.push(d);
      const t = totalsOf([d.live]);
      s.built = { bills: s.built.bills + t.bills, events: s.built.events + t.events, voc: s.built.voc + t.voc };
      for (const p of ['live', 'normal'] as const) {
        s.streams[p] = {
          events: mergeRows(s.streams[p].events, d[p].events, (r) => r.BILL_NO),
          vocs: mergeRows(s.streams[p].vocs, d[p].vocs, (r) => r.VOC_NO),
        };
      }
    }
    return s;
  }
  /** 지금 상태 (필요한 날을 만든 뒤) */
  const current = () => ensureDays(state);

  /** 아직 만들지 않은 첫 날의 0시 직전(행은 이 시각까지). 다 만들었으면 Infinity */
  const frontierOf = (s: SimState) => (lastIndexOf(s) + 1 < s.config.days ? s.day0 + (lastIndexOf(s) + 1) * DAY_MS - 1 : Infinity);

  /** 진행 중인 날 (기간 끝이면 마지막 날) */
  const todayOf = (s: SimState) => {
    const r = simDayOf(s.config, simNowOf(s), s.day0);
    const index = Math.min(r.index, s.config.days - 1);
    return { index, ended: r.ended, day: s.days.find((d) => d.index === index) ?? s.days[s.days.length - 1] };
  };

  /** 여러 날 필드: dayIndex · days · ended · day(진행 중인 날) · totals(만든 날 전체 합계, 버린 날 포함, 실황) · today(진행 중인 날, 실황) */
  const dayFields = (s: SimState) => {
    const t = todayOf(s);
    return {
      day: formatDbTime(t.day.dayMs, 8), dayIndex: t.index, days: s.config.days, ended: t.ended,
      totals: s.built, today: totalsOf([t.day.live]),
    };
  };

  const view = (s: SimState) => {
    const f = dayFields(s);
    return {
      config: s.config,
      defaults: DEFAULT_SIM_CONFIG,
      generation: s.generation,
      appliedAt: toIsoKst(s.appliedAt),
      day: f.day,
      simNow: toIsoKst(simNowOf(s)),
      totals: f.totals,
      dayIndex: f.dayIndex,
      days: f.days,
      ended: f.ended,
      today: f.today,
    };
  };

  const app = Fastify({ logger: false });
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const dec = <T,>(s: string): T => JSON.parse(Buffer.from(s, 'base64url').toString());
  const profileOf = (q: { profile?: string }): Profile => (q.profile === 'normal' ? 'normal' : 'live');
  /** 이 시각까지의 행만 준다: 실황은 시뮬레이터 시각 − 안전 지연, 평시는 제한 없음. 둘 다 아직 만들지 않은 날 0시 전까지 */
  const horizon = (s: SimState, q: { profile?: string }) =>
    Math.min(q.profile === 'normal' ? Infinity : simNowOf(s) - safetyLag, frontierOf(s));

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
    // 버린 범위: 남긴 가장 이른 날 0시보다 이른 키 (요청 값에 빌번호가 섞일 수 있어 메시지에 넣지 않는다)
    const startKey = after ? after[0] : fromKey!;
    if (s.keptFrom !== null && startKey < formatDbTime(s.keptFrom, 16).slice(0, startKey.length)) {
      throw Object.assign(
        new Error(
          `요청한 범위는 이미 버린 날입니다 — Mock Gateway는 어제 · 오늘 · 내일만 보관합니다. ` +
            `${formatDbTime(s.keptFrom, 8)} 0시 이후부터 다시 받으세요`,
        ),
        { statusCode: 400, apiCode: SIM_RANGE_DISCARDED },
      );
    }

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

  // apiCode: 받는 쪽이 문장 대신 알아볼 고정 코드 (버린 날 SIM_RANGE_DISCARDED). 없으면 지금처럼 BAD_REQUEST · INTERNAL
  app.setErrorHandler((err: Error & { statusCode?: number; apiCode?: string }, _req, reply) => {
    reply.status(err.statusCode ?? 500).send({ code: err.apiCode ?? (err.statusCode === 400 ? 'BAD_REQUEST' : 'INTERNAL'), message: err.message });
  });

  app.get('/health', async () => ({ ok: true, simNow: toIsoKst(simNowOf(current())) }));

  app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/bond/bill-loc-hist', async (req) => {
    const s = current();
    return keyset(s, s.streams[profileOf(req.query)].events, (r) => [r.CHG_HIST_TM, r.BILL_NO], req.query, horizon(s, req.query));
  });

  /** 헤더: 보관 중인 날과, 버린 날 중 남은 행이 있는 빌에서 찾는다 */
  app.post<{ Body: { billNos: string[] }; Querystring: { profile?: string } }>('/v1/sales/bill-headers', async (req) => {
    const s = current();
    const nos = (req.body?.billNos ?? []).slice(0, 500);
    const p = profileOf(req.query);
    const find = (n: string): SaleBillHeader | undefined => {
      for (const d of s.days) {
        const h = d[p].headers.get(n);
        if (h) return h;
      }
      return s.carryHeaders[p].get(n);
    };
    return nos.map(find).filter(Boolean);
  });

  app.get<{ Querystring: { from?: string; cursor?: string; limit?: string; profile?: string } }>('/v1/voc', async (req) => {
    const s = current();
    return keyset(s, s.streams[profileOf(req.query)].vocs, (r) => [r.RCPT_DTTM, r.VOC_NO], req.query, horizon(s, req.query));
  });

  /**
   * 운항 정보: 하루 전체, 페이지 없음. 보관 중인 날은 그날 시뮬레이션 운항편,
   * 기간 안의 보관하지 않은 날(아직 만들지 않았거나 버린 날)은 그날 시드(simDayOptionsOf)의 스케줄(같은 편 목록),
   * 기간 밖 날짜는 설정 시드(없으면 날짜 시드) · 지연 비율의 스케줄
   */
  app.get<{ Querystring: { date?: string; profile?: string } }>('/v1/flights', async (req): Promise<FlightRow[]> => {
    const s = current();
    const { date } = req.query;
    if (!date || !/^\d{8}$/.test(date)) throw Object.assign(new Error('date(YYYYMMDD)가 필요합니다'), { statusCode: 400 });
    const dayMs = parseDbTime(date);
    const made = s.days.find((d) => formatDbTime(d.dayMs, 8) === date);
    const i = Math.round((kstDayStart(dayMs) - s.day0) / DAY_MS);
    const rows = made
      ? made[profileOf(req.query)].flights
      : scheduleFor(dayMs, i >= 0 && i < s.config.days ? simDayOptionsOf(s.config, s.day0, i).seed : s.seedFor(dayMs), {
        flightDelayRate: s.config.flightDelayRate,
      });
    // 상태는 시뮬레이터 현재 시각 기준 (출발시각이 지났으면 DEP). 평시 프로필은 지연 없는 스케줄
    return flightsAsOf(rows, simNowOf(s), { noDelay: req.query.profile === 'normal' });
  });

  /** 시뮬레이터 상태 (실제 Gateway에는 없음) */
  app.get('/_sim/info', async () => {
    const s = current();
    const f = dayFields(s);
    return {
      simNow: toIsoKst(simNowOf(s)), day: f.day, speed: s.config.speed, scenarios: s.config.scenarios,
      totals: f.totals, generation: s.generation, appliedAt: toIsoKst(s.appliedAt), config: s.config,
      dayIndex: f.dayIndex, days: f.days, ended: f.ended, today: f.today,
    };
  });

  /** 시뮬레이터 설정 (실제 Gateway에는 없음) */
  app.get('/_sim/config', async () => view(current()));

  app.put('/_sim/config', async (req, reply) => {
    const r = validateSimConfig(req.body);
    if (!r.ok) return reply.status(400).send({ code: 'BAD_REQUEST', message: '시뮬레이터 설정이 올바르지 않습니다', errors: r.errors });
    // 새 하루를 다 만든 뒤 한 번에 바꿔 끼운다
    state = ensureDays(build(r.config, state.generation + 1));
    if (configFile) {
      try {
        mkdirSync(dirname(configFile), { recursive: true });
        writeFileSync(configFile, `${JSON.stringify(r.config, null, 2)}\n`);
      } catch (e) {
        warn(`[mock-gateway] 설정 파일 저장 실패 (적용은 유지): ${(e as Error).message}`);
      }
    }
    return view(current());
  });

  return app;
}
