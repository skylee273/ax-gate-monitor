/**
 * 원인 추정용 파생 신호. 시나리오를 알려주지 않고 데이터에서만 뽑는다.
 * - 보세운송 배차: 인도장 도착 시각이 몰리는 "묶음"의 간격 = 차량 배차 간격, 묶음 크기 = 적재량
 * - 처리상태별 처리시간: 최근 1시간에 끝난 구간의 소요시간 vs 평시 같은 시간대
 */
import { CLUSTER_BY_ID, PROCESS_STATE_BY_ID, type ClusterId } from '@ax/shared';
import { isTerminalState, type BillStore } from './store.js';

const MIN = 60_000;

export interface DispatchSignal {
  clusterId: ClusterId;
  route: string;
  recentMedianIntervalMin: number | null;
  baselineMedianIntervalMin: number | null;
  recentAvgLoad: number | null;
  baselineAvgLoad: number | null;
  waitingNow: number;
}

export interface ProcessSignal {
  stateId: string;
  name: string;
  recentAvgMin: number;
  baselineAvgMin: number | null;
  ratio: number | null;
  completed: number;
  baselineCompleted: number | null;
}

export interface Signals {
  dispatch: DispatchSignal[];
  processTime: ProcessSignal[];
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

function bursts(store: BillStore, cluster: ClusterId, from: number, to: number) {
  const times: number[] = [];
  for (const b of store.bills.values()) for (const s of b.segments) if (s.cluster === cluster && s.end !== null && s.end > from && s.end <= to) times.push(s.end);
  times.sort((a, b) => a - b);
  const groups: { at: number; n: number }[] = [];
  for (const x of times) {
    const g = groups[groups.length - 1];
    if (g && x - g.at < 6 * MIN) g.n++; // 같은 차량 도착은 소요시간 편차로 수 분 안에 퍼짐
    else groups.push({ at: x, n: 1 });
  }
  const intervals = groups.slice(1).map((g, i) => (g.at - groups[i].at) / MIN);
  return { intervals, loads: groups.map((g) => g.n) };
}

function processTimes(store: BillStore, from: number, to: number) {
  const m = new Map<string, { sum: number; n: number }>();
  for (const b of store.bills.values()) {
    for (const s of b.segments) {
      if (!s.stateId || s.end === null || s.end <= from || s.end > to || isTerminalState(s.stateId)) continue;
      const a = m.get(s.stateId) ?? { sum: 0, n: 0 };
      a.sum += (s.end - s.start) / MIN;
      a.n++;
      m.set(s.stateId, a);
    }
  }
  return m;
}

export function computeSignals(store: BillStore, baselineStore: BillStore | null, now: number): Signals {
  const win = 120 * MIN;
  const dispatch: DispatchSignal[] = (['t2g1', 't2g2', 's2g'] as ClusterId[]).map((c) => {
    const r = bursts(store, c, now - win, now);
    const b = baselineStore ? bursts(baselineStore, c, now - win, now) : null;
    let waiting = 0;
    for (const bill of store.bills.values()) {
      const s = bill.segments[bill.segments.length - 1];
      if (s?.cluster === c && s.end === null) waiting++;
    }
    const avg = (a: number[]) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
    return {
      clusterId: c, route: CLUSTER_BY_ID[c].name,
      recentMedianIntervalMin: median(r.intervals) === null ? null : Math.round(median(r.intervals)!),
      baselineMedianIntervalMin: b && median(b.intervals) !== null ? Math.round(median(b.intervals)!) : null,
      recentAvgLoad: avg(r.loads), baselineAvgLoad: b ? avg(b.loads) : null, waitingNow: waiting,
    };
  });

  const recent = processTimes(store, now - 60 * MIN, now);
  const base = baselineStore ? processTimes(baselineStore, now - 60 * MIN, now) : null;
  const processTime: ProcessSignal[] = [...recent.entries()]
    .map(([id, a]) => {
      const bAcc = base?.get(id);
      const ra = a.sum / a.n, ba = bAcc ? bAcc.sum / bAcc.n : null;
      return {
        stateId: id, name: PROCESS_STATE_BY_ID[id].name, recentAvgMin: Math.round(ra * 10) / 10,
        baselineAvgMin: ba === null ? null : Math.round(ba * 10) / 10, ratio: ba ? Math.round((ra / ba) * 100) / 100 : null,
        completed: a.n, baselineCompleted: bAcc?.n ?? null,
      };
    })
    .sort((x, y) => (y.ratio ?? 0) - (x.ratio ?? 0));
  return { dispatch, processTime };
}
