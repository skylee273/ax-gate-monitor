/**
 * 흐름 분석 라우트 (phase 9, `#/flow` 탭용). 모두 GET.
 *
 * - GET /api/flow/days                          이력이 있는 날짜(YYYYMMDD) 목록
 * - GET /api/flow/timeline?date=                그날 clusters 기록 → 10분 칸 시계열
 * - GET /api/flow/sankey?date=&from=&to=&by=    범위 안 구간 이동 건수 합 (by=saleType|gate면 분해 · 시별 분포)
 * - GET /api/flow/network?date=&from=&to=&minR=&maxLagMin=&minSamples=
 *                                               구간끼리 함께 막힘 (시차 상관, 추정 연관 — 인과 아님)
 *
 * date는 필수(YYYYMMDD), from · to는 HH:MM(기본 00:00 ~ 24:00, to 제외).
 * 지난 날짜는 이력만, 오늘(엔진 시각의 KST 날짜)의 흐름도는 이력 + 엔진 메모리의 진행 중인 시를 합친다.
 * 연결망 기준값은 Settings가 아니라 쿼리 기본값(FLOW_NETWORK_DEFAULTS)이고, 쓴 값을 응답 params에 적는다.
 * 나가는 것은 건수 · 비율뿐이다 (빌번호 · 고객번호 없음).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { FLOW_NETWORK_DEFAULTS, FLOW_NETWORK_LIMITS, FLOW_STEP_MIN, formatDbTime } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import { isHistoryDay } from '../summary.js';
import { networkOf, parseHm, sankeyOf, timelineOf } from './analysis.js';

export interface FlowRouteDeps {
  history: {
    read(fromDay: string, toDay: string, kind?: HistoryRecord['kind']): Promise<HistoryRecord[]>;
    days(): Promise<string[]>;
  };
  /** 현재 시각 (시뮬레이터 · Gateway 시각, epoch ms). "오늘"을 정한다 */
  now: () => number;
  /** 엔진이 메모리에 누적 중인 시의 흐름 (아직 이력에 쓰지 않은 것). 없으면 null */
  pending: () => Extract<HistoryRecord, { kind: 'flows' }> | null;
}

type Query = Record<string, unknown>;

/** date(필수) · from · to 검사. 틀리면 400을 보내고 null */
function parseRange(q: Query, reply: FastifyReply): { date: string; fromMin: number; toMin: number } | null {
  const { date } = q;
  if (typeof date !== 'string' || !isHistoryDay(date)) {
    void reply.status(400).send({ message: 'date는 YYYYMMDD 형식의 날짜여야 합니다' });
    return null;
  }
  const from = q.from === undefined ? 0 : typeof q.from === 'string' ? parseHm(q.from) : null;
  const to = q.to === undefined ? 24 * 60 : typeof q.to === 'string' ? parseHm(q.to) : null;
  if (from === null || to === null) {
    void reply.status(400).send({ message: 'from · to는 HH:MM 형식(00:00 ~ 24:00)이어야 합니다' });
    return null;
  }
  if (from >= to) {
    void reply.status(400).send({ message: 'from은 to보다 앞서야 합니다' });
    return null;
  }
  return { date, fromMin: from, toMin: to };
}

const L = FLOW_NETWORK_LIMITS;
const NetworkQuery = z.object({
  minR: z.coerce.number().min(L.minR.min).max(L.minR.max).default(FLOW_NETWORK_DEFAULTS.minR),
  maxLagMin: z.coerce.number().int().min(L.maxLagMin.min).max(L.maxLagMin.max)
    .refine((v) => v % FLOW_STEP_MIN === 0).default(FLOW_NETWORK_DEFAULTS.maxLagMin),
  minSamples: z.coerce.number().int().min(L.minSamples.min).max(L.minSamples.max).default(FLOW_NETWORK_DEFAULTS.minSamples),
});

export function registerFlowRoutes(app: FastifyInstance, { history, now, pending }: FlowRouteDeps) {
  app.get('/api/flow/days', async () => history.days());

  app.get('/api/flow/timeline', async (req, reply) => {
    const q = (req.query ?? {}) as Query;
    if (typeof q.date !== 'string' || !isHistoryDay(q.date)) return reply.status(400).send({ message: 'date는 YYYYMMDD 형식의 날짜여야 합니다' });
    return timelineOf(q.date, await history.read(q.date, q.date, 'clusters'));
  });

  app.get('/api/flow/sankey', async (req, reply) => {
    const q = (req.query ?? {}) as Query;
    const range = parseRange(q, reply);
    if (!range) return reply;
    if (q.by !== undefined && q.by !== 'saleType' && q.by !== 'gate') return reply.status(400).send({ message: 'by는 saleType 또는 gate여야 합니다' });
    const live = range.date === formatDbTime(now(), 8) ? pending() : null;
    return sankeyOf(range.date, await history.read(range.date, range.date, 'flows'), {
      fromMin: range.fromMin, toMin: range.toMin, by: (q.by as 'saleType' | 'gate' | undefined) ?? null, live,
    });
  });

  app.get('/api/flow/network', async (req, reply) => {
    const q = (req.query ?? {}) as Query;
    const range = parseRange(q, reply);
    if (!range) return reply;
    const p = NetworkQuery.safeParse({ minR: q.minR, maxLagMin: q.maxLagMin, minSamples: q.minSamples });
    if (!p.success) {
      return reply.status(400).send({
        message: `minR은 ${L.minR.min}~${L.minR.max}, maxLagMin은 ${L.maxLagMin.min}~${L.maxLagMin.max}분(${FLOW_STEP_MIN}분 단위), minSamples는 ${L.minSamples.min}~${L.minSamples.max} 정수여야 합니다`,
      });
    }
    return networkOf(range.date, await history.read(range.date, range.date, 'clusters'), { fromMin: range.fromMin, toMin: range.toMin, ...p.data });
  });
}
