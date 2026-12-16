/**
 * 원패킹 분석 라우트 (별도 분석 화면용).
 *
 * - 오늘(시뮬레이터 · Gateway 시각의 KST 날짜)은 엔진의 현재 계산, 지난 날짜는 이력의 그날 마지막 `onepack` 기록을 쓴다.
 *   지난 날짜의 계산 조건(minSample · mergeMinPerBill)과 계산 시각(computedAt)은 기록 당시 값이다 (결정 #40 · #45).
 * - 나가는 것은 집계(`OnePackAnalysis`)와 거기서 뽑은 수치뿐이다. 고객번호 · 묶음 키 · 빌번호는 이력에도 응답에도 없다.
 * - 합치기 작업량은 추정값이다 (`workload.estimated`). 비율은 반올림하지 않은 값이다 (화면이 표시할 때 자른다).
 * - 이력 읽기 · 현재 시각 · 현재 계산은 주입받는다.
 */
import type { FastifyInstance } from 'fastify';
import { formatDbTime, parseDbTime, toIsoKst, type OnePackAnalysis, type OnePackRangeRow } from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import { isHistoryDay } from '../summary.js';

/** 추이 조회(range)의 최대 기간(일, 양끝 포함) */
export const ONEPACK_RANGE_MAX_DAYS = 31;
const DAY_MS = 24 * 3600_000;

/** 추이 표의 한 행 — 웹과 함께 쓰는 타입이라 `packages/shared`에 있다 */
export type { OnePackRangeRow };

export interface OnePackRouteDeps {
  history: {
    read(fromDay: string, toDay: string, kind?: HistoryRecord['kind']): Promise<HistoryRecord[]>;
    days(): Promise<string[]>;
  };
  /** 현재 시각 (시뮬레이터 · Gateway 시각 기준, epoch ms). "오늘"을 정한다 */
  now: () => number;
  /** 엔진의 현재 계산 (`engine.onePack(date)`). 고객번호가 있는 빌이 없으면 null */
  current: (date: string) => OnePackAnalysis | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 이력에서 읽은 줄이 쓸 수 있는 onepack 기록인가 (손상된 줄 · 예전 형식은 건너뛴다) */
function usable(r: HistoryRecord): r is Extract<HistoryRecord, { kind: 'onepack' }> {
  if (r.kind !== 'onepack') return false;
  const a: unknown = r.analysis;
  return isObject(a) && typeof a.date === 'string' && isObject(a.onePack) && isObject(a.split) && isObject(a.occurrence) && isObject(a.workload);
}

/**
 * 옛 기록(결정 #40 · #41 · #43 · #45 · #46 이전 형식)에 없는 필드를 채운다. 있는 값은 그대로 둔다 (기록 당시 값).
 * - computedAt: 기록 시각 `t` (ISO KST)
 * - mergeMinPerBill: 기록의 workload.minPerBill (그때 쓴 값). minSample은 남아 있지 않아 null
 * - 그 밖의 새 집계(취소 · 일부만 도착 · 전날 접수 시간대)는 그때 계산하지 않았으므로 null
 */
export function withRecordDefaults(a: OnePackAnalysis, t: number): OnePackAnalysis {
  const raw = a as Partial<OnePackAnalysis> & Pick<OnePackAnalysis, 'occurrence' | 'workload'>;
  return {
    ...a,
    computedAt: raw.computedAt ?? toIsoKst(t),
    minSample: raw.minSample ?? null,
    mergeMinPerBill: raw.mergeMinPerBill ?? a.workload.minPerBill,
    canceledBills: raw.canceledBills ?? null,
    partlyCanceledCustomers: raw.partlyCanceledCustomers ?? null,
    partial: raw.partial ?? null,
    noneReceived: raw.noneReceived ?? null,
    occurrence: { ...a.occurrence, byHourPrevDay: raw.occurrence.byHourPrevDay ?? null },
  };
}

/**
 * 날짜(분석의 출국일)별 마지막 기록. 기록은 쓴 시각의 "오늘" 출국분이므로 기록 시각의 날짜와 분석 날짜가 같은 것만 쓴다.
 * 같은 날짜에 여러 건이면 시각이 가장 늦은 것 (같은 시각이면 뒤에 쓴 것). 옛 형식 기록은 withRecordDefaults로 새 필드를 채운다.
 */
export function lastOnePackByDay(records: HistoryRecord[]): Map<string, OnePackAnalysis> {
  const out = new Map<string, OnePackAnalysis>();
  for (const r of [...records].sort((a, b) => a.t - b.t)) {
    if (usable(r) && formatDbTime(r.t, 8) === r.analysis.date) out.set(r.analysis.date, withRecordDefaults(r.analysis, r.t));
  }
  return out;
}

export const toRangeRow = (a: OnePackAnalysis): OnePackRangeRow => ({
  date: a.date,
  splitRate: a.occurrence.splitRate,
  lateBills: a.occurrence.lateBills,
  onePackUndeliveredRate: a.onePack.undeliveredRate,
  splitUndeliveredRate: a.split.undeliveredRate,
});

export function registerOnePackRoutes(app: FastifyInstance, { history, now, current }: OnePackRouteDeps) {
  const today = () => formatDbTime(now(), 8);

  /** onepack 기록이 있는 날짜(YYYYMMDD) 목록, 오래된 것부터 */
  app.get('/api/onepack/days', async () => {
    const days = await history.days();
    if (days.length === 0) return [];
    const records = await history.read(days[0]!, days[days.length - 1]!, 'onepack');
    return [...lastOnePackByDay(records).keys()].sort();
  });

  /**
   * 날짜별 추이 행 (최대 31일, 양끝 포함). 자료가 없는 날짜는 행이 없다.
   * 오늘은 엔진의 현재 계산, 지난 날짜는 그날의 마지막 기록에서 뽑는다.
   */
  app.get('/api/onepack/range', async (req, reply) => {
    const q = (req.query ?? {}) as { from?: unknown; to?: unknown };
    const { from, to } = q;
    if (typeof from !== 'string' || typeof to !== 'string' || !isHistoryDay(from) || !isHistoryDay(to)) {
      return reply.status(400).send({ message: 'from · to는 YYYYMMDD 형식의 날짜여야 합니다' });
    }
    if (from > to) return reply.status(400).send({ message: 'from은 to보다 늦을 수 없습니다' });
    const span = Math.round((parseDbTime(to) - parseDbTime(from)) / DAY_MS) + 1;
    if (span > ONEPACK_RANGE_MAX_DAYS) return reply.status(400).send({ message: `기간은 최대 ${ONEPACK_RANGE_MAX_DAYS}일입니다` });

    const byDay = lastOnePackByDay(await history.read(from, to, 'onepack'));
    const day = today();
    if (from <= day && day <= to) {
      const live = current(day);
      if (live) byDay.set(day, live);
      else byDay.delete(day);
    }
    return [...byDay.keys()].sort().map((d) => toRangeRow(byDay.get(d)!));
  });

  /** 하루 분석. date(YYYYMMDD)가 없으면 오늘. 자료가 없으면 404 */
  app.get('/api/onepack', async (req, reply) => {
    const q = (req.query ?? {}) as { date?: unknown };
    const day = today();
    const date = q.date === undefined ? day : q.date;
    if (typeof date !== 'string' || !isHistoryDay(date)) return reply.status(400).send({ message: 'date는 YYYYMMDD 형식의 날짜여야 합니다' });

    const analysis = date === day ? current(date) : lastOnePackByDay(await history.read(date, date, 'onepack')).get(date) ?? null;
    if (!analysis) return reply.status(404).send({ message: `${date} 원패킹 분석 자료가 없습니다` });
    return analysis;
  });
}
