/**
 * 에이전트 파이프라인(⑥ 발행)의 결과 받기.
 * `scripts/agents/publish.py`가 `POST /api/agents/result`로 `{ runId, asOf, report: { gate, hq }, analysis }`를 보낸다.
 *
 * - 형식 검사 · 화면용 변환 · 신선도 판정은 순수 함수다 (시각은 인자로 받는다).
 * - 받은 문장은 검증(⑥)을 통과한 문구이므로 여기서 고쳐 쓰지 않는다. 형식 · 길이가 틀리면 통째로 거절한다.
 * - 문장은 화면에 그대로 나가므로 개인정보 형식(전화 · 이메일 · 번호 등)이 섞였으면 가려서 내보내지 않고 거절한다.
 *   로그에는 건수만 남기고 본문은 남기지 않는다.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_REQUIRED, CLUSTER_BY_ID, CLUSTERS, toIsoKst, type ClusterId, type Insight } from '@ax/shared';
import { tokenMatches } from './guard.js';
import { maskPii, type MaskKind } from './mask.js';

/** 에이전트 결과를 쓰는 기한(분): 한 바퀴가 30분마다 도므로 한 번 실패해도 15분은 직전 결과를 쓴다 */
export const AGENT_RESULT_MAX_AGE_MIN = 45;
/** 기준 시각이 서버(Gateway) 시각보다 이만큼(분) 넘게 앞서면 다른 날 · 다른 서버의 결과로 보고 받지 않는다 */
export const AGENT_RESULT_MAX_AHEAD_MIN = 5;
/** 형식 한도. 줄 수 · 헤드라인 길이는 scripts/agents/check_output.py와 같다 */
export const AGENT_GATE_LINES_MAX = 3;
export const AGENT_HQ_LINES_MAX = 5;
export const AGENT_HEADLINE_MAX = 60;
/** 문장 하나의 최대 글자 수 (화면에 그대로 나가는 글이라 서버가 길이를 막는다) */
export const AGENT_TEXT_MAX = 300;
/** 목록 하나의 최대 항목 수 */
export const AGENT_LIST_MAX = 20;

const MIN_MS = 60_000;

export interface AgentEvidence {
  source: 'congestion' | 'signals' | 'forecast' | 'voc.classified';
  path: string;
  /** 입력 파일의 값 그대로 (수 · 글자 · 참거짓). 화면에는 쓰지 않는다 */
  value: unknown;
  text?: string;
}

export interface AgentFinding {
  clusterId: ClusterId;
  /** current: 지금 정체 · forecast: 예고 */
  kind: 'current' | 'forecast';
  cause: string;
  /** 확신 정도 0~1 */
  confidence: number;
  evidence: AgentEvidence[];
  alternatives?: string[];
}

export interface AgentAnalysis {
  headline: string;
  findings: AgentFinding[];
  /** 인도장 관리자가 할 수 있는 조치 (창구 · 인력). 보낸 쪽의 gate · basis는 화면에 쓰지 않아 받지 않는다 */
  actions: { owner: 'gate'; text: string }[];
  /** 인도장 밖에 요청할 것 */
  requests: { to: string; text: string }[];
  caveats: string[];
}

export interface AgentResult {
  /** 실행 id: 기준 시각(KST)의 YYYYMMDD-HHMMSS, 같은 시각에 다시 돌면 -2, -3 */
  runId: string;
  /** 분석의 기준 시각 (ISO) */
  asOf: string;
  report: { gate: string[]; hq: string[] };
  analysis: AgentAnalysis;
}

const CLUSTER_IDS = CLUSTERS.map((c) => c.id) as [ClusterId, ...ClusterId[]];

/*
 * 검사 기준은 scripts/agents/check_output.py(파이프라인이 발행 전에 하는 형식 검사)보다 엄하지 않게 둔다:
 * 거기를 통과한 결과가 여기서 걸리면 한 바퀴가 통째로 실패한다. 서버가 더하는 것은 길이 · 항목 수 한도뿐이다.
 */
/** 글: 비어 있지 않고 max자 이내. 다듬지(trim) 않는다 — 받은 그대로 둔다 */
const text = (max: number = AGENT_TEXT_MAX) =>
  z.string().max(max, `${max}자 이내여야 합니다`).refine((s) => /\S/.test(s), '비어 있지 않은 문자열이어야 합니다');
/** 한 줄짜리 글: 글 안에 줄바꿈이 없어야 한다 (끝의 줄바꿈은 check_output과 같이 눈감는다) */
const line = (max: number = AGENT_TEXT_MAX) => text(max).refine((s) => !/[\r\n]/.test(s.trim()), '한 항목에 한 줄만 씁니다 (줄바꿈 금지)');
const lines = (max: number, min = 0) => z.array(line()).min(min, `${min}줄 이상이어야 합니다`).max(max, `${max}줄 이내여야 합니다`);

const EvidenceSchema = z.object({
  source: z.enum(['congestion', 'signals', 'forecast', 'voc.classified']),
  path: text(),
  value: z.unknown(),
  text: z.string().max(AGENT_TEXT_MAX, `${AGENT_TEXT_MAX}자 이내여야 합니다`).optional(),
}).refine((e) => e.value !== undefined, { path: ['value'], message: '항목이 없습니다' });

const FindingSchema = z.object({
  clusterId: z.enum(CLUSTER_IDS),
  kind: z.enum(['current', 'forecast']),
  cause: text(),
  confidence: z.number().min(0).max(1),
  evidence: z.array(EvidenceSchema).max(AGENT_LIST_MAX),
  alternatives: z.array(text()).max(AGENT_LIST_MAX).optional(),
});

export const AgentResultSchema: z.ZodType<AgentResult> = z.object({
  runId: z.string().regex(/^\d{8}-\d{6}(-\d{1,3})?$/, 'YYYYMMDD-HHMMSS 형식이어야 합니다'),
  asOf: z.string().max(40).refine((s) => Number.isFinite(Date.parse(s)), 'ISO 시각이어야 합니다'),
  report: z.object({
    gate: lines(AGENT_GATE_LINES_MAX, 1),
    hq: lines(AGENT_HQ_LINES_MAX),
  }),
  analysis: z.object({
    headline: text(AGENT_HEADLINE_MAX),
    findings: z.array(FindingSchema).max(AGENT_LIST_MAX),
    actions: z.array(z.object({ owner: z.literal('gate'), text: text() })).max(AGENT_LIST_MAX),
    requests: z.array(z.object({ to: text(), text: text() })).max(AGENT_LIST_MAX),
    caveats: z.array(text()).max(AGENT_LIST_MAX),
  }),
});

/** 화면에 싣는 근거 카드 수 (기존 인사이트와 같다) */
const CARDS_MAX = 3;

/**
 * 에이전트 분석을 화면용 Insight로 바꾼다. 문장은 고치지 않고 자리만 옮긴다.
 * - generatedAt = 분석의 기준 시각(asOf). 받은 시각은 agentRun.receivedAt.
 * - 에이전트는 기여 비율을 내지 않으므로 causes[].sharePct는 0이고(화면이 숨긴다), 확신 정도를 설명에 적는다. 순위(rank)는 findings 순서다 (결정 #11).
 * - 구간 등급을 받지 않으므로 카드 색은 현재 = warn, 예고 = info만 쓴다.
 * - 요청 사항 · 주의할 점은 본사용 문장(agentRun.hq)에 들어 있어 따로 옮기지 않는다.
 */
export function toInsight(r: AgentResult, receivedAt: number): Insight {
  const { analysis, report } = r;
  const texts = (f: AgentFinding) => f.evidence.map((e) => e.text).filter((t): t is string => !!t);
  const name = (f: AgentFinding) => CLUSTER_BY_ID[f.clusterId].name;
  const clusterNotes: Insight['clusterNotes'] = {};
  for (const f of analysis.findings) clusterNotes[f.clusterId] = clusterNotes[f.clusterId] ? `${clusterNotes[f.clusterId]} / ${f.cause}` : f.cause;
  return {
    generatedAt: toIsoKst(Date.parse(r.asOf)),
    source: 'agents',
    model: null,
    headline: { title: analysis.headline, clusterId: analysis.findings[0]?.clusterId ?? null },
    summary: report.gate.join(' '),
    causes: analysis.findings.map((f, i) => ({
      title: f.cause,
      detail: [name(f), f.kind === 'forecast' ? '예고' : '현재', `확신 ${f.confidence}`, ...texts(f)].join(' · '),
      rank: i + 1,
      sharePct: 0,
    })),
    actions: analysis.actions.map((a) => ({ title: a.text, expectedEffect: '' })),
    cards: analysis.findings.slice(0, CARDS_MAX).map((f) => ({
      tone: f.kind === 'forecast' ? 'info' as const : 'warn' as const,
      title: f.cause,
      metric: `${name(f)} · 확신 ${f.confidence}`,
      body: texts(f).join(' · '),
    })),
    clusterNotes,
    agentRun: { runId: r.runId, gate: [...report.gate], hq: [...report.hq], receivedAt: toIsoKst(receivedAt) },
  };
}

/** 에이전트 결과가 아직 쓸 만한가. 받은 지 maxAgeMin(기본 45분)이 넘었으면 false (딱 그 시간까지는 true) */
export function isFresh(receivedAt: number, now: number, maxAgeMin: number = AGENT_RESULT_MAX_AGE_MIN): boolean {
  return now - receivedAt <= maxAgeMin * MIN_MS;
}

/**
 * 받을 수 있는 시점의 결과인가. 받을 수 없으면 사유 문장, 받을 수 있으면 null.
 * - 기준 시각이 이미 기한(45분)을 넘겼으면 받아도 화면에 쓰지 못한다 (오래된 실행 폴더를 다시 발행한 경우).
 * - 기준 시각이 서버 시각보다 5분 넘게 앞서면 이 서버의 자료로 낸 결과가 아니다.
 * - 더 새로운 기준 시각의 결과를 이미 갖고 있으면 늦게 도착한 옛 결과로 덮지 않는다.
 * @param heldAsOf 지금 갖고 있는 결과의 기준 시각 (없으면 null)
 */
export function agentResultTiming(r: Pick<AgentResult, 'asOf'>, now: number, heldAsOf: number | null): string | null {
  const asOf = Date.parse(r.asOf);
  if (!isFresh(asOf, now)) return `기준 시각이 ${AGENT_RESULT_MAX_AGE_MIN}분보다 오래됐습니다`;
  if (asOf - now > AGENT_RESULT_MAX_AHEAD_MIN * MIN_MS) return `기준 시각이 서버 시각보다 ${AGENT_RESULT_MAX_AHEAD_MIN}분 넘게 앞섭니다`;
  if (heldAsOf !== null && asOf < heldAsOf) return '더 새로운 기준 시각의 결과를 이미 받았습니다';
  return null;
}

/** 형식이 정해져 있어 잘못 잡을 일이 드문 종류. 이름(name)은 "○○○ 고객" 꼴의 일반 낱말도 잡을 수 있어 뺀다 */
const STRICT_KINDS: MaskKind[] = ['phone', 'email', 'passport', 'rrn', 'card', 'bill'];

/** 결과 안의 모든 문장에서 개인정보로 보이는 표현의 건수 (본문은 돌려주지 않는다) */
export function agentResultPii(r: AgentResult): { strict: number; name: number } {
  const a = r.analysis;
  const all = [
    ...r.report.gate, ...r.report.hq, a.headline, ...a.caveats,
    ...a.findings.flatMap((f) => [f.cause, ...(f.alternatives ?? []), ...f.evidence.flatMap((e) => [e.text ?? '', typeof e.value === 'string' ? e.value : ''])]),
    ...a.actions.map((x) => x.text), ...a.requests.flatMap((x) => [x.to, x.text]),
  ];
  let strict = 0;
  let name = 0;
  for (const t of all) {
    const { counts } = maskPii(t);
    for (const k of STRICT_KINDS) strict += counts[k];
    name += counts.name;
  }
  return { strict, name };
}

/** 엔진이 결과를 받았는지. 받지 않았으면 사유 (not_ready: 아직 수집 전 · timing: 기준 시각 문제) */
export type AgentResultOutcome =
  | { ok: true; insight: Insight }
  | { ok: false; reason: 'not_ready' | 'timing'; message: string };

export interface AgentResultRouteDeps {
  engine: { acceptAgentResult(r: AgentResult): AgentResultOutcome };
  /** null이면 누구나 보낼 수 있다 (설정 변경과 같은 보호, ADR-007) */
  adminToken: string | null;
}

/**
 * POST /api/agents/result: 검증을 통과한 보고 문장과 분석을 받아 스냅샷의 insight로 내보낸다.
 * 401 토큰 없음 · 틀림 / 400 형식 · 개인정보 / 503 초기 수집 중 / 409 기준 시각이 오래됐거나 어긋남.
 * 오류 응답 · 로그에는 받은 문장을 넣지 않는다 (자리 이름과 건수만).
 */
export function registerAgentResultRoute(app: FastifyInstance, { engine, adminToken }: AgentResultRouteDeps) {
  app.post('/api/agents/result', async (req, reply) => {
    if (adminToken !== null && !tokenMatches(adminToken, req.headers[ADMIN_TOKEN_HEADER])) return reply.status(401).send({ error: ADMIN_TOKEN_REQUIRED });
    const parsed = AgentResultSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '본문'}: ${i.message}`).join(', ') });
    }
    const result = parsed.data;
    const pii = agentResultPii(result);
    if (pii.strict > 0) {
      console.warn(`[agents] 결과 ${result.runId} 거절: 개인정보 형식으로 보이는 표현 ${pii.strict}건 (본문은 남기지 않음)`);
      return reply.status(400).send({ message: `문장에 개인정보 형식(전화 · 이메일 · 번호 등)으로 보이는 표현이 ${pii.strict}건 있어 받지 않습니다` });
    }
    if (pii.name > 0) console.warn(`[agents] 결과 ${result.runId}: 이름으로 보이는 표현 ${pii.name}건 (문장은 고치지 않고 받음, 본문은 남기지 않음)`);
    const out = engine.acceptAgentResult(result);
    if (!out.ok) return reply.status(out.reason === 'not_ready' ? 503 : 409).send({ message: out.message });
    return { ok: true, runId: result.runId };
  });
}
