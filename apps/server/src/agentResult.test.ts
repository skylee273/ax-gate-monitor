import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_REQUIRED, type Insight } from '@ax/shared';
import {
  AGENT_RESULT_MAX_AGE_MIN, AgentResultSchema, agentResultPii, agentResultTiming, isFresh, registerAgentResultRoute, toInsight,
  type AgentResult, type AgentResultOutcome,
} from './agentResult.js';

const MIN = 60_000;
const at = (hms: string) => Date.parse(`2026-12-14T${hms}+09:00`);

/** scripts/agents/publish.py가 보내는 꼴 ({ runId, asOf, report: { gate, hq }, analysis }) */
const RESULT: AgentResult = {
  runId: '20261214-153200',
  asOf: '2026-12-14T15:32:00+09:00',
  report: {
    gate: ['T1 인도장 동 16:00 대기 24분 예상(추정).', '15:30~16:30 창구 6개 운영을 권합니다.'],
    hq: ['통물→T1 보세운송 배차 간격 확대로 추정.', '배차 간격 평시 21분 → 최근 47분(추정).', '요청: 통물→T1 배차 간격 확인', '주의: 선행시간은 기본값 기준'],
  },
  analysis: {
    headline: '통물→T1 보세운송 정체, T1 인도장 동 16시 대기 예고',
    findings: [
      {
        clusterId: 't2g1', kind: 'current', cause: '보세운송 배차 간격 확대(추정)', confidence: 0.7,
        evidence: [
          { source: 'signals', path: 'dispatch.t2g1.recentMedianIntervalMin', value: 47, text: '배차 간격 평시 21분 → 최근 47분' },
          { source: 'congestion', path: 'clusters[id=t2g1].ratio', value: 1.62 },
        ],
        alternatives: ['원패킹 일괄 처리로 한꺼번에 유입'],
      },
      {
        clusterId: 'gT1E', kind: 'forecast', cause: '출발편 집중으로 수령 수요 증가 예상', confidence: 0.5,
        evidence: [{ source: 'forecast', path: 'gates.T1E.peak.waitMin', value: 24, text: '16:00 예상 대기 24분' }],
      },
    ],
    actions: [{ owner: 'gate', text: '15:30~16:30 창구 6개 운영' }],
    requests: [{ to: '물류센터', text: '통물→T1 배차 간격 확인 요청' }],
    caveats: ['선행시간은 기본값 기준'],
  },
};

const clone = (): AgentResult => structuredClone(RESULT);
const ok = (v: unknown) => AgentResultSchema.safeParse(v).success;

describe('AgentResultSchema', () => {
  it('publish.py가 보내는 꼴을 받아들이고 문장을 그대로 둔다', () => {
    const parsed = AgentResultSchema.parse(clone());
    expect(parsed.report).toEqual(RESULT.report);
    expect(parsed.analysis.findings[0].cause).toBe('보세운송 배차 간격 확대(추정)');
    expect(parsed.analysis.findings[0].evidence[0].value).toBe(47);
  });

  it('정체가 없을 때의 빈 분석(findings · actions · requests · hq가 빈 목록)도 받는다', () => {
    const r = clone();
    r.report = { gate: ['앞으로 3시간 특이사항 없음'], hq: [] };
    r.analysis = { headline: '특이사항 없음', findings: [], actions: [], requests: [], caveats: [] };
    expect(ok(r)).toBe(true);
  });

  it('줄 수 초과를 거절한다: gate는 1~3줄, hq는 5줄 이내', () => {
    const gate4 = clone();
    gate4.report.gate = ['하나', '둘', '셋', '넷'];
    expect(ok(gate4)).toBe(false);
    const gate0 = clone();
    gate0.report.gate = [];
    expect(ok(gate0)).toBe(false);
    const hq6 = clone();
    hq6.report.hq = ['1', '2', '3', '4', '5', '6'].map((n) => `${n}번째 줄`);
    expect(ok(hq6)).toBe(false);
    const hq5 = clone();
    hq5.report.hq = hq6.report.hq.slice(0, 5);
    expect(ok(hq5)).toBe(true);
  });

  it('check_output.py를 통과하는 꼴은 거절하지 않는다: 조치의 gate · basis가 없거나 null, 근거 문장이 빈 글자, 문장 끝 줄바꿈', () => {
    const r = clone() as unknown as { report: { gate: string[] }; analysis: { actions: Record<string, unknown>[]; findings: { evidence: Record<string, unknown>[] }[] } };
    r.analysis.actions = [{ owner: 'gate', gate: null, text: '창구 6개 운영' }];
    r.analysis.findings[0].evidence[0].text = '';
    r.report.gate = ['창구 6개 운영을 권합니다.\n'];
    const parsed = AgentResultSchema.safeParse(r);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.report.gate).toEqual(['창구 6개 운영을 권합니다.\n']); // 다듬지 않는다
    expect(toInsight(parsed.data!, 0).causes[0].detail).toBe('통물→T1 · 현재 · 확신 0.7');
  });

  it('한 항목에 줄바꿈이 있거나, 비었거나, 너무 길면 거절한다', () => {
    const nl = clone();
    nl.report.gate = ['첫 줄\n둘째 줄'];
    expect(ok(nl)).toBe(false);
    const blank = clone();
    blank.report.hq = ['  '];
    expect(ok(blank)).toBe(false);
    const long = clone();
    long.report.gate = ['가'.repeat(301)];
    expect(ok(long)).toBe(false);
    const fits = clone();
    fits.report.gate = ['가'.repeat(300)];
    expect(ok(fits)).toBe(true);
    const headline = clone();
    headline.analysis.headline = '가'.repeat(61);
    expect(ok(headline)).toBe(false);
  });

  it('항목 누락을 거절한다', () => {
    for (const key of ['runId', 'asOf', 'report', 'analysis'] as const) {
      const r: Record<string, unknown> = clone() as unknown as Record<string, unknown>;
      delete r[key];
      expect(ok(r), key).toBe(false);
    }
    for (const key of ['headline', 'findings', 'actions', 'requests', 'caveats'] as const) {
      const r = clone() as unknown as { analysis: Record<string, unknown> };
      delete r.analysis[key];
      expect(ok(r), `analysis.${key}`).toBe(false);
    }
    const noHq = clone() as unknown as { report: Record<string, unknown> };
    delete noHq.report.hq;
    expect(ok(noHq)).toBe(false);
    const noValue = clone() as unknown as { analysis: { findings: { evidence: Record<string, unknown>[] }[] } };
    delete noValue.analysis.findings[0].evidence[0].value;
    expect(ok(noValue)).toBe(false);
  });

  it('모르는 구간 · 종류 · 범위 밖 확신 · 틀린 실행 id · 시각을 거절한다', () => {
    const cluster = clone() as unknown as { analysis: { findings: { clusterId: string }[] } };
    cluster.analysis.findings[0].clusterId = 'nowhere';
    expect(ok(cluster)).toBe(false);
    const kind = clone() as unknown as { analysis: { findings: { kind: string }[] } };
    kind.analysis.findings[0].kind = 'past';
    expect(ok(kind)).toBe(false);
    const conf = clone();
    conf.analysis.findings[0].confidence = 1.2;
    expect(ok(conf)).toBe(false);
    const owner = clone() as unknown as { analysis: { actions: { owner: string }[] } };
    owner.analysis.actions[0].owner = 'hq';
    expect(ok(owner)).toBe(false);
    expect(ok({ ...clone(), runId: '../../etc' })).toBe(false);
    expect(ok({ ...clone(), runId: '20261214-153200-2' })).toBe(true);
    expect(ok({ ...clone(), asOf: '오늘 오후' })).toBe(false);
    expect(ok('문자열')).toBe(false);
    expect(ok(null)).toBe(false);
  });
});

describe('toInsight', () => {
  const ins = toInsight(RESULT, at('15:34:10'));

  it('출처 · 기준 시각 · 실행 정보: 기준 시각은 분석의 asOf, 받은 시각은 따로 둔다', () => {
    expect(ins.source).toBe('agents');
    expect(ins.model).toBeNull();
    expect(ins.generatedAt).toBe('2026-12-14T15:32:00+09:00');
    expect(ins.agentRun).toEqual({ runId: '20261214-153200', gate: RESULT.report.gate, hq: RESULT.report.hq, receivedAt: '2026-12-14T15:34:10+09:00' });
    expect(ins.error).toBeUndefined();
  });

  it('헤드라인은 분석의 headline 그대로, 구간은 첫 원인의 구간', () => {
    expect(ins.headline).toEqual({ title: '통물→T1 보세운송 정체, T1 인도장 동 16시 대기 예고', clusterId: 't2g1' });
  });

  it('요약은 인도장 관리자용 문장을 고치지 않고 순서대로 이은 것', () => {
    expect(ins.summary).toBe('T1 인도장 동 16:00 대기 24분 예상(추정). 15:30~16:30 창구 6개 운영을 권합니다.');
  });

  // 결정 #11(기여 요인: 순위 + 근거)로 모든 원인에 rank가 붙는다 — findings 순서대로 1 · 2
  it('원인: 문구는 그대로, 설명에 구간 · 현재/예고 · 확신 · 근거 문장. 기여 비율은 받지 않으므로 0 (화면에서 숨김), 순위는 findings 순서', () => {
    expect(ins.causes).toEqual([
      { title: '보세운송 배차 간격 확대(추정)', detail: '통물→T1 · 현재 · 확신 0.7 · 배차 간격 평시 21분 → 최근 47분', rank: 1, sharePct: 0 },
      { title: '출발편 집중으로 수령 수요 증가 예상', detail: 'T1 인도장 동 · 예고 · 확신 0.5 · 16:00 예상 대기 24분', rank: 2, sharePct: 0 },
    ]);
  });

  it('권고는 인도장 관리자의 조치(actions)만. 요청 사항은 넣지 않는다', () => {
    expect(ins.actions).toEqual([{ title: '15:30~16:30 창구 6개 운영', expectedEffect: '' }]);
  });

  it('근거 카드: 원인마다 한 장(최대 3장). 현재는 warn, 예고는 info (등급은 받지 않으므로 jam을 쓰지 않는다)', () => {
    expect(ins.cards).toEqual([
      { tone: 'warn', title: '보세운송 배차 간격 확대(추정)', metric: '통물→T1 · 확신 0.7', body: '배차 간격 평시 21분 → 최근 47분' },
      { tone: 'info', title: '출발편 집중으로 수령 수요 증가 예상', metric: 'T1 인도장 동 · 확신 0.5', body: '16:00 예상 대기 24분' },
    ]);
    const many = clone();
    many.analysis.findings = Array.from({ length: 5 }, () => RESULT.analysis.findings[0]);
    expect(toInsight(many, at('15:34:10')).cards).toHaveLength(3);
  });

  it('구간 설명: 구간마다 원인 문구 (같은 구간에 둘이면 이어 붙임)', () => {
    expect(ins.clusterNotes).toEqual({ t2g1: '보세운송 배차 간격 확대(추정)', gT1E: '출발편 집중으로 수령 수요 증가 예상' });
    const two = clone();
    two.analysis.findings[1].clusterId = 't2g1';
    expect(toInsight(two, at('15:34:10')).clusterNotes).toEqual({ t2g1: '보세운송 배차 간격 확대(추정) / 출발편 집중으로 수령 수요 증가 예상' });
  });

  it('원인이 없으면(특이사항 없음 · 판단 보류) 구간 없이 헤드라인과 문장만', () => {
    const r = clone();
    r.report = { gate: ['수집 지연으로 판단 보류'], hq: [] };
    r.analysis = { headline: '수집 지연으로 판단 보류', findings: [], actions: [], requests: [], caveats: ['수집 지연'] };
    const i = toInsight(r, at('15:34:10'));
    expect(i.headline).toEqual({ title: '수집 지연으로 판단 보류', clusterId: null });
    expect(i.summary).toBe('수집 지연으로 판단 보류');
    expect([i.causes, i.actions, i.cards, i.clusterNotes]).toEqual([[], [], [], {}]);
  });
});

describe('isFresh', () => {
  const received = at('15:34:10');
  it('기본 45분: 딱 45분까지는 쓰고, 넘으면 버린다', () => {
    expect(AGENT_RESULT_MAX_AGE_MIN).toBe(45);
    expect(isFresh(received, received)).toBe(true);
    expect(isFresh(received, received + 45 * MIN)).toBe(true);
    expect(isFresh(received, received + 45 * MIN + 1)).toBe(false);
  });
  it('기준을 바꿀 수 있다', () => {
    expect(isFresh(received, received + 10 * MIN, 10)).toBe(true);
    expect(isFresh(received, received + 10 * MIN + 1, 10)).toBe(false);
  });
  it('수집 시각이 조금 되돌아가 받은 시각이 지금보다 뒤여도 신선한 것으로 본다', () => {
    expect(isFresh(received, received - 2_000)).toBe(true);
  });
});

describe('agentResultTiming', () => {
  it('기준 시각이 45분 안이고 서버 시각보다 5분 넘게 앞서지 않으면 통과(null)', () => {
    expect(agentResultTiming(RESULT, at('15:34:10'), null)).toBeNull();
    expect(agentResultTiming(RESULT, at('16:17:00'), null)).toBeNull();
    expect(agentResultTiming(RESULT, at('15:27:00'), null)).toBeNull();
  });
  it('기준 시각이 45분보다 오래됐으면 받지 않는다', () => {
    expect(agentResultTiming(RESULT, at('16:17:01'), null)).toMatch(/오래/);
  });
  it('기준 시각이 서버 시각보다 5분 넘게 앞서면 받지 않는다 (다른 날 · 다른 서버의 결과)', () => {
    expect(agentResultTiming(RESULT, at('15:26:59'), null)).toMatch(/앞/);
  });
  it('이미 더 새로운 기준 시각의 결과를 갖고 있으면 받지 않는다 (같은 기준 시각은 덮어씀)', () => {
    expect(agentResultTiming(RESULT, at('15:34:10'), at('15:40:00'))).toMatch(/새로운/);
    expect(agentResultTiming(RESULT, at('15:34:10'), at('15:32:00'))).toBeNull();
  });
});

describe('agentResultPii', () => {
  it('보통의 보고 문장(시각 · 편명 · 건수)에서는 아무것도 잡지 않는다', () => {
    expect(agentResultPii(RESULT)).toEqual({ strict: 0, name: 0 });
  });
  it('전화 · 이메일 · 번호처럼 형식이 정해진 개인정보는 strict로 센다', () => {
    const r = clone();
    r.report.hq[0] = '고객 연락처 010-1234-5678 확인';
    r.analysis.findings[0].evidence[0].text = '주문번호 2026121400012345 지연';
    expect(agentResultPii(r)).toEqual({ strict: 2, name: 0 });
  });
  it('이름으로 보이는 표현은 따로 센다 (규칙이 일반 낱말도 잡을 수 있어 거절 사유로 쓰지 않는다)', () => {
    const r = clone();
    r.report.gate[0] = '홍길동 고객 응대 필요';
    expect(agentResultPii(r)).toEqual({ strict: 0, name: 1 });
  });
});

describe('POST /api/agents/result', () => {
  let app: FastifyInstance;
  let accepted: AgentResult[];
  const TOKEN = 'gate-admin-2026';
  const INSIGHT = { source: 'agents' } as Insight;

  const build = async (adminToken: string | null, outcome: AgentResultOutcome = { ok: true, insight: INSIGHT }) => {
    accepted = [];
    app = Fastify({ logger: false });
    registerAgentResultRoute(app, {
      adminToken,
      engine: { acceptAgentResult: (r) => { accepted.push(r); return outcome; } },
    });
    await app.ready();
  };
  const post = (payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/agents/result', payload: payload as object, headers });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('토큰이 없는 서버: 형식이 맞으면 받아서 엔진에 넘긴다', async () => {
    await build(null);
    const res = await post(RESULT);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, runId: '20261214-153200' });
    expect(accepted).toEqual([RESULT]);
  });

  it('형식이 틀리면 400이고 엔진에 넘기지 않는다. 응답에 받은 문장을 되돌려 주지 않는다', async () => {
    await build(null);
    const bad = clone();
    bad.report.gate = ['하나', '둘', '셋', '비밀 문장'];
    const res = await post(bad);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/report\.gate/);
    expect(res.body).not.toContain('비밀 문장');
    expect((await post({})).statusCode).toBe(400);
    expect(accepted).toEqual([]);
  });

  it('토큰이 설정된 서버: 토큰이 없거나 틀리면 401, 맞으면 통과', async () => {
    await build(TOKEN);
    const none = await post(RESULT);
    expect(none.statusCode).toBe(401);
    expect(none.json()).toEqual({ error: ADMIN_TOKEN_REQUIRED });
    expect((await post(RESULT, { [ADMIN_TOKEN_HEADER]: 'gate-admin-2027' })).statusCode).toBe(401);
    expect(accepted).toEqual([]);
    expect((await post(RESULT, { [ADMIN_TOKEN_HEADER]: TOKEN })).statusCode).toBe(200);
    expect(accepted).toHaveLength(1);
  });

  it('토큰이 틀리면 형식 검사보다 먼저 거절한다', async () => {
    await build(TOKEN);
    expect((await post({})).statusCode).toBe(401);
  });

  it('형식이 정해진 개인정보가 섞였으면 400으로 거절하고, 로그에는 건수만 남긴다', async () => {
    await build(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = clone();
    r.report.hq[0] = '고객 연락처 010-1234-5678 확인';
    const res = await post(r);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('010-1234-5678');
    expect(accepted).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).toMatch(/1건/);
    expect(String(warn.mock.calls[0])).not.toContain('010');
  });

  it('이름으로 보이는 표현은 문장을 고치지 않고 받되 건수만 경고로 남긴다', async () => {
    await build(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = clone();
    r.report.gate[0] = '홍길동 고객 응대 필요';
    expect((await post(r)).statusCode).toBe(200);
    expect(accepted[0].report.gate[0]).toBe('홍길동 고객 응대 필요');
    expect(String(warn.mock.calls[0])).toMatch(/1건/);
    expect(String(warn.mock.calls[0])).not.toContain('홍길동');
  });

  it('엔진이 받지 않으면 사유에 따라 503(초기 수집 중) · 409(기준 시각 문제)', async () => {
    await build(null, { ok: false, reason: 'not_ready', message: '초기 수집 중입니다' });
    expect((await post(RESULT)).statusCode).toBe(503);
    await app.close();
    await build(null, { ok: false, reason: 'timing', message: '기준 시각이 45분보다 오래됐습니다' });
    const res = await post(RESULT);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ message: '기준 시각이 45분보다 오래됐습니다' });
  });
});
