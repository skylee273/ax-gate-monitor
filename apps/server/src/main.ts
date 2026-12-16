/**
 * 정체 분석 서버
 *
 * 환경변수 (.env.example 참고)
 *   PORT=4000
 *   GATEWAY_MODE=mock | gateway        mock이면 평시 기준선도 시뮬레이터에서 받음
 *   GATEWAY_BASE_URL=http://localhost:4100
 *   GATEWAY_AUTH_HEADER="Authorization: Bearer ..."
 *   POLL_INTERVAL_SEC=60               Gateway 증분 조회 주기 (1분 지연 허용 합의)
 *   BACKFILL_FROM=YYYYMMDDHH24MISSFF   최초 백필 시작 (기본: 오늘 06:00 — mock 모드는 시뮬레이터 날짜(/_sim/info) 06:00)
 *   INSIGHT_MODE=auto | llm | rule     auto: AI 우선, 실패 시 규칙 기반
 *   INSIGHT_MODEL=claude-opus-5-5
 *   INSIGHT_EFFORT=high
 *   INSIGHT_INTERVAL_MIN=10
 *   AI_SEND_VOC_TEXT=true | false      false면 VOC 본문을 AI로 보내지 않음 (true여도 개인정보는 가린 뒤 전송)
 *   HISTORY_DIR=apps/server/data/history   이력(JSONL) 저장 폴더
 *   HISTORY_KEEP_DAYS=35               이력 보관 일수 (하루 한 번 오래된 파일 삭제)
 *   SETTINGS_ADMIN_TOKEN=...           변경 요청(PUT /api/settings, POST /api/insight/refresh, POST /api/agents/result, PUT /api/sim/config) 보호용 관리 토큰. 없으면 누구나 변경
 *   ANTHROPIC_API_KEY=...              (또는 ant auth login 프로필)
 *   WEB_DIST=apps/web/dist             웹 빌드 결과 폴더. index.html이 있으면 `/`에서 화면을 함께 내려 준다 (없으면 API만)
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { z } from 'zod';
import type { Snapshot } from '@ax/shared';
import { AGENT_FEED_WINDOW_MIN } from './agentFeed.js';
import { registerAgentResultRoute } from './agentResult.js';
import { DEFAULT_HISTORY_KEEP_DAYS, Engine } from './engine.js';
import { GatewayClient } from './gateway.js';
import { ADMIN_TOKEN_ENV, readAdminToken, registerSettingsRoutes } from './guard.js';
import { HistoryStore } from './history.js';
import { InsightService } from './insight.js';
import { registerFlowRoutes } from './flow/routes.js';
import { registerOnePackRoutes } from './onepack/routes.js';
import { SettingsStore } from './settings.js';
import { registerSimRoutes } from './simRoutes.js';
import { hasWebDist, registerStaticRoutes } from './static.js';
import { registerSummaryRoutes } from './summary.js';

const env = process.env;
const PORT = Number(env.PORT ?? 4000);
const MODE = (env.GATEWAY_MODE ?? 'mock') as 'mock' | 'gateway';
const BASE = env.GATEWAY_BASE_URL ?? 'http://localhost:4100';

const settings = new SettingsStore(env.SETTINGS_FILE ?? new URL('../data/settings.json', import.meta.url).pathname);
await settings.load();

const keepDays = Number(env.HISTORY_KEEP_DAYS);
const HISTORY_KEEP_DAYS = env.HISTORY_KEEP_DAYS && Number.isFinite(keepDays) && keepDays >= 1 ? Math.floor(keepDays) : DEFAULT_HISTORY_KEEP_DAYS;

const history = new HistoryStore(env.HISTORY_DIR || new URL('../data/history', import.meta.url).pathname);

const gateway = new GatewayClient({ baseUrl: BASE, authHeader: env.GATEWAY_AUTH_HEADER });
const engine = new Engine({
  history,
  historyKeepDays: HISTORY_KEEP_DAYS,
  gateway,
  baselineGateway: MODE === 'mock' ? new GatewayClient({ baseUrl: BASE, profile: 'normal' }) : null,
  mode: MODE,
  pollMs: Number(env.POLL_INTERVAL_SEC ?? 60) * 1000,
  backfillFrom: env.BACKFILL_FROM || null, // 빈 값(env 파일의 `BACKFILL_FROM=`)은 없는 것으로 본다
  settings,
  insight: new InsightService({
    mode: (env.INSIGHT_MODE ?? 'auto') as 'auto' | 'llm' | 'rule',
    model: env.INSIGHT_MODEL ?? 'claude-opus-5-5',
    effort: (env.INSIGHT_EFFORT ?? 'high') as 'low' | 'medium' | 'high',
  }),
  insightIntervalMs: Number(env.INSIGHT_INTERVAL_MIN ?? 10) * 60_000,
});

/** 설정 변경 보호용 관리 토큰 (ADR-007). 값은 로그 · 응답에 남기지 않는다 */
const ADMIN_TOKEN = readAdminToken(env);

const app = Fastify({ logger: false });
await app.register(cors, { origin: true });

app.get('/api/health', async () => ({ ok: true, snapshot: !!engine.snapshot, asOf: engine.snapshot?.asOf ?? null }));

app.get('/api/snapshot', async (_req, reply) => {
  if (!engine.snapshot) return reply.status(503).send({ message: '초기 수집 중입니다' });
  return engine.snapshot;
});

/** 현재 예측만 (모든 값은 추정값 — 응답의 estimated · leadSource · flightsMissing · caveats 참고) */
app.get('/api/forecast', async (_req, reply) => {
  const forecast = engine.snapshot?.forecast;
  if (!forecast) return reply.status(503).send({ message: engine.snapshot ? '예측을 계산하지 못했습니다' : '초기 수집 중입니다' });
  return forecast;
});

/** SSE: 수집 주기마다 스냅샷 전체를 푸시 */
app.get('/api/stream', (req, reply) => {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const send = (s: Snapshot) => res.write(`event: snapshot\ndata: ${JSON.stringify(s)}\n\n`);
  if (engine.snapshot) send(engine.snapshot);
  engine.on('snapshot', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.raw.on('close', () => {
    clearInterval(ping);
    engine.off('snapshot', send);
  });
});

/** 설정 조회 · 변경, 인사이트 새로 만들기, GET /api/meta. 토큰이 있으면 변경 요청은 x-admin-token 머리말을 확인한다 */
registerSettingsRoutes(app, { settings, engine, adminToken: ADMIN_TOKEN });

/** 일일 요약 (이력에서 집계): GET /api/summary?date=YYYYMMDD, GET /api/summary/days. "오늘"은 시뮬레이터 · Gateway 시각 기준 */
registerSummaryRoutes(app, { history, now: () => engine.now(), targetWaitMin: () => settings.get().targetWaitMin });

/**
 * 원패킹 분석 (별도 분석 화면용): GET /api/onepack?date=YYYYMMDD, GET /api/onepack/days, GET /api/onepack/range?from=&to= (최대 31일).
 * 오늘은 엔진의 현재 계산, 지난 날짜는 이력의 그날 마지막 기록. 집계만 나간다 (고객번호 · 빌번호 없음). 합치기 작업량은 추정값
 */
registerOnePackRoutes(app, { history, now: () => engine.now(), current: (date) => engine.onePack(date) });

/**
 * 흐름 분석 (#/flow 탭용): GET /api/flow/days · timeline · sankey · network. 지난 날짜는 이력, 오늘의 흐름도는 이력 + 엔진의 진행 중인 시.
 * 건수 · 비율만 나간다 (빌번호 · 고객번호 없음). 연결망은 추정 연관(인과 아님) — 응답 estimated · label · params
 */
registerFlowRoutes(app, { history, now: () => engine.now(), pending: () => engine.pendingFlows() });

/** 원인 추정용 파생 신호 (디버깅·검증용) */
app.get('/api/signals', async () => engine.signals());

/**
 * 에이전트 파이프라인(① ② ③)용 자료를 같은 시점 기준으로 한 번에 내려 준다.
 * VOC는 최근 windowMin분 것만, 본문은 개인정보를 가린 것만 나간다 (원문을 내려 주는 옵션은 없다). 빌번호 · VOC 번호는 없다.
 */
const FeedQuery = z.object({ windowMin: z.coerce.number().int().min(1).max(24 * 60).default(AGENT_FEED_WINDOW_MIN) });
app.get('/api/agents/feed', async (req, reply) => {
  const q = FeedQuery.safeParse(req.query ?? {});
  if (!q.success) return reply.status(400).send({ message: 'windowMin은 1~1440 사이의 정수(분)여야 합니다' });
  const feed = engine.agentFeed(q.data.windowMin);
  if (!feed) return reply.status(503).send({ message: '초기 수집 중입니다' });
  return feed;
});

/**
 * 에이전트 파이프라인(⑥ 발행)의 결과 받기: POST /api/agents/result.
 * 형식이 틀리면 400, 토큰이 설정되어 있으면 x-admin-token이 맞아야 한다(401). 받으면 바로 스냅샷을 다시 만들어 내보낸다.
 */
registerAgentResultRoute(app, { engine, adminToken: ADMIN_TOKEN });

/**
 * 더미 데이터(시뮬레이터) 설정: GET /api/sim/config(Mock Gateway 응답 그대로), PUT /api/sim/config(관리 토큰 보호 —
 * 적용 → 이력 sim-change → 받은 자료를 비우고 처음부터 다시 수집). 실제 Gateway 모드에서는 둘 다 404 (Gateway로 보내지 않는다)
 */
registerSimRoutes(app, { mode: MODE, gateway, engine, history, adminToken: ADMIN_TOKEN });

/**
 * 웹 빌드 결과를 함께 서빙 (배포용: 서버 하나로 화면 + API). `/api` 외의 경로는 index.html로 돌린다.
 * 빌드 결과가 없으면(개발 중) API만 연다 — 화면은 Vite 개발 서버(5173)가 맡는다.
 */
const WEB_DIST = env.WEB_DIST ? resolve(env.WEB_DIST) : fileURLToPath(new URL('../../web/dist', import.meta.url));
const serveWeb = await hasWebDist(WEB_DIST);
if (serveWeb) registerStaticRoutes(app, { dir: WEB_DIST });

await app.listen({ port: PORT, host: '0.0.0.0' });
console.log(`[server] http://localhost:${PORT} · gateway=${MODE} ${BASE}`);
console.log(serveWeb ? `[server] 화면: ${WEB_DIST}` : `[server] 웹 빌드 결과가 없어 API만 엽니다 (${WEB_DIST}/index.html 없음 — npm run build)`);
if (ADMIN_TOKEN === null) console.warn(`[server] ${ADMIN_TOKEN_ENV}이 설정되지 않아 누구나 설정을 바꿀 수 있습니다 (사내망 전용).`);
await engine.start();
