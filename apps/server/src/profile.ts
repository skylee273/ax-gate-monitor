/**
 * 시간대 프로필: 10분 간격 표본 시각마다 "그 순간 체류 중인 빌의 경과시간"을 모은다.
 * 실시간 지표(현재 체류 = now - 진입시각)와 같은 정의라서 평시와 바로 비교할 수 있다.
 */
import { CLUSTER_BY_ID, kstHour, type ClusterId, type Settings, type Stage } from '@ax/shared';
import { isTerminalState, type BillStore } from './store.js';

const MIN = 60_000;

export interface Acc { sum: number; ratioSum: number; n: number; samples: number }
const acc = (): Acc => ({ sum: 0, ratioSum: 0, n: 0, samples: 0 });

export interface HourProfile {
  /** 평균 체류(분) = sum/n, 평균 SLA 비율 = ratioSum/n, 표본당 평균 체류 빌 수 = n/samples */
  byState: Map<string, Acc>;
  byStage: Map<Stage, Acc>;
  byCluster: Map<ClusterId, Acc>;
  /** 그 시간에 진입한 건수 (인도·미인도·반입 등) */
  entries: Map<string, number>;
}

export type Profile = Map<number, HourProfile>;

const newHour = (): HourProfile => ({ byState: new Map(), byStage: new Map(), byCluster: new Map(), entries: new Map() });
function add<K>(m: Map<K, Acc>, k: K, mins: number, ratio: number) {
  let a = m.get(k);
  if (!a) m.set(k, (a = acc()));
  a.sum += mins;
  a.ratioSum += ratio;
  a.n += 1;
}

export function computeProfile(store: BillStore, from: number, to: number, settings: Settings, stepMin = 10): Profile {
  const prof: Profile = new Map();
  const step = stepMin * MIN;
  const first = Math.ceil(from / step) * step;
  const hourOf = (t: number) => {
    const h = kstHour(t);
    let hp = prof.get(h);
    if (!hp) prof.set(h, (hp = newHour()));
    return hp;
  };
  for (let T = first; T <= to; T += step) hourOf(T);
  for (const b of store.bills.values()) {
    for (const s of b.segments) {
      if (s.start >= from && s.start <= to && s.stateId) {
        const hp = hourOf(s.start);
        hp.entries.set(s.stateId, (hp.entries.get(s.stateId) ?? 0) + 1);
      }
      if (!s.stateId || isTerminalState(s.stateId)) continue;
      const end = Math.min(s.end ?? to, to);
      const sla = s.cluster ? settings.sla[s.cluster] : null;
      for (let T = Math.max(first, Math.ceil(s.start / step) * step); T < end; T += step) {
        if (T === s.start) continue;
        const mins = (T - s.start) / MIN;
        const hp = hourOf(T);
        const fallbackSla = s.stage === 0 ? 15 : s.stage === 2 ? 35 : s.stage === 3 ? 60 : 22;
        const ratio = mins / (sla ?? fallbackSla);
        add(hp.byState, s.stateId, mins, ratio);
        add(hp.byStage, s.stage, mins, ratio);
        if (s.cluster) add(hp.byCluster, s.cluster, mins, ratio);
      }
    }
  }
  // 표본 수 기록
  const samplesPerHour = new Map<number, number>();
  for (let T = first; T <= to; T += step) samplesPerHour.set(kstHour(T), (samplesPerHour.get(kstHour(T)) ?? 0) + 1);
  for (const [h, hp] of prof) {
    const n = samplesPerHour.get(h) ?? 1;
    for (const m of [hp.byState, hp.byStage, hp.byCluster] as Map<unknown, Acc>[]) for (const a of m.values()) a.samples = n;
  }
  return prof;
}

export const avgMin = (a?: Acc) => (a && a.n ? a.sum / a.n : null);
export const avgRatio = (a?: Acc) => (a && a.n ? a.ratioSum / a.n : null);
export const avgCount = (a?: Acc) => (a && a.samples ? a.n / a.samples : 0);
export { CLUSTER_BY_ID };
