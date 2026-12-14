import {
  BILL_STATUS_SHORT, CLUSTER_BY_ID, CLUSTERS, GATE_CLUSTER, GOODS_LOC_SHORT, kstHour, kstHm, levelOf, PROCESS_STATE_BY_ID, PROCESS_STATES,
  SALE_TYPES, STAGES, stageOf,
  type ClusterId, type ClusterRow, type ClusterSnapshot, type EventItem, type Insight, type Level, type Settings, type Snapshot,
  type Stage, type StageSummary,
} from '@ax/shared';
import { avgMin, avgRatio, type Profile } from './profile.js';
import { current, isFinal, isTerminalState, type BillState, type BillStore } from './store.js';
import type { MappedVoc } from './voc.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const STAGE_FALLBACK_SLA = [15, 22, 35, 60, 60];

export interface Baseline {
  source: 'sim-normal' | 'file' | 'none';
  profile: Profile | null;
  /** 시간대별 구간 VOC 건수 (평시) */
  vocByHour: Map<number, Map<ClusterId | 'none', number>>;
}

export interface AggregateInput {
  store: BillStore;
  vocs: MappedVoc[];
  liveProfile: Profile;
  baseline: Baseline;
  settings: Settings;
  now: number;
  events: EventItem[];
  insight: Insight | null;
  collector: Snapshot['collector'];
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const slaOf = (settings: Settings, cluster: ClusterId | null, stage: Stage) => (cluster ? settings.sla[cluster] : STAGE_FALLBACK_SLA[stage]);

function pearson(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (sxx === 0 || syy === 0) return null;
  return Math.round((sxy / Math.sqrt(sxx * syy)) * 100) / 100;
}

export function aggregate(inp: AggregateInput): Snapshot {
  const { store, settings, now, baseline } = inp;
  const t = settings.thresholds;
  const curHour = kstHour(now);
  const hourAgo = now - HOUR;

  const live: BillState[] = [];
  const delivered1h: BillState[] = [];
  const gateArrivals1h: { b: BillState; at: number }[] = [];
  for (const b of store.bills.values()) {
    const cur = current(b);
    if (!cur) continue;
    if (cur.bill === '04') {
      if (cur.start > hourAgo && cur.start <= now) delivered1h.push(b);
    } else if (!isFinal(b)) live.push(b);
    for (const s of b.segments) if (s.stateId === 'P13' && s.start > hourAgo && s.start <= now) gateArrivals1h.push({ b, at: s.start });
  }

  /* ── 구간별 행 ── */
  type RowAcc = ClusterRow & { dwellSum: number; ratioSum: number };
  const rows = new Map<string, RowAcc>();
  const addRow = (cluster: ClusterId, stateId: string, saleType: ClusterRow['saleType'], bill: string, loc: string, dwell: number | null) => {
    const key = `${cluster}|${stateId}|${saleType}|${bill}|${loc}`;
    let r = rows.get(key);
    if (!r) {
      const def = PROCESS_STATE_BY_ID[stateId];
      r = { processStateId: stateId, processState: def.name, stage: def.stage, saleType, bill, loc, count: 0, avgDwellMin: null, level: null, dwellSum: 0, ratioSum: 0 };
      rows.set(key, r);
    }
    r.count++;
    if (dwell !== null) {
      r.dwellSum += dwell;
      r.ratioSum += dwell / settings.sla[cluster];
    }
  };
  for (const b of live) {
    const s = current(b);
    if (!s.cluster || !s.stateId) continue;
    const terminal = isTerminalState(s.stateId);
    addRow(s.cluster, s.stateId, terminal ? '전체' : b.saleType ?? '미상', s.bill, s.loc, terminal ? null : (now - s.start) / MIN);
  }
  for (const b of delivered1h) {
    const s = current(b);
    if (s.cluster) addRow(s.cluster, 'P14', '전체', '04', '41', null);
  }
  // 인도장면장확정(07)은 종료 상태라 live에 없음 → 최근 1시간 확정분 표시
  for (const b of store.bills.values()) {
    const s = current(b);
    if (s?.stateId === 'P17' && s.start > hourAgo && s.cluster) addRow(s.cluster, 'P17', '전체', s.bill, s.loc, null);
  }

  const clusterRows = new Map<ClusterId, ClusterRow[]>();
  for (const [key, r] of rows) {
    const cid = key.split('|')[0] as ClusterId;
    const terminal = isTerminalState(r.processStateId);
    const row: ClusterRow = {
      processStateId: r.processStateId, processState: r.processState, stage: r.stage, saleType: r.saleType, bill: r.bill, loc: r.loc,
      count: r.count, avgDwellMin: terminal ? null : round1(r.dwellSum / r.count), level: terminal ? null : levelOf(r.ratioSum / r.count, t),
    };
    if (!clusterRows.has(cid)) clusterRows.set(cid, []);
    clusterRows.get(cid)!.push(row);
  }

  /* ── VOC (최근 1시간) ── */
  const voc1h = inp.vocs.filter((v) => v.t > hourAgo && v.t <= now);
  const vocBaseHour = baseline.vocByHour.get(curHour);
  const vocCount = new Map<ClusterId, number>();
  const vocKw = new Map<ClusterId, Map<string, number>>();
  for (const v of voc1h) {
    if (!v.clusterId) continue;
    vocCount.set(v.clusterId, (vocCount.get(v.clusterId) ?? 0) + 1);
    const m = vocKw.get(v.clusterId) ?? new Map<string, number>();
    for (const k of v.keywords) m.set(k, (m.get(k) ?? 0) + 1);
    vocKw.set(v.clusterId, m);
  }
  const topKw = (c: ClusterId) => [...(vocKw.get(c) ?? new Map()).entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);

  /* ── 구간 스냅샷 ── */
  const clusters: ClusterSnapshot[] = CLUSTERS.map((def) => {
    const rs = (clusterRows.get(def.id) ?? []).sort((a, b) => a.processStateId.localeCompare(b.processStateId) || a.saleType.localeCompare(b.saleType));
    const dwellRows = rs.filter((r) => r.avgDwellMin !== null);
    const n = dwellRows.reduce((a, r) => a + r.count, 0);
    const avg = n ? dwellRows.reduce((a, r) => a + r.avgDwellMin! * r.count, 0) / n : 0;
    const sla = settings.sla[def.id];
    const ratio = avg / sla;
    const trend: ClusterSnapshot['trend'] = [];
    for (let k = 7; k >= 0; k--) {
      const h = (curHour - k + 24) % 24;
      const m = avgMin(inp.liveProfile.get(h)?.byCluster.get(def.id));
      trend.push({ hour: h, avgDwellMin: m === null ? null : round1(m) });
    }
    return {
      id: def.id, name: def.name, place: def.place, stage: def.stage, x: def.x, y: def.y, labelOffset: def.labelOffset, diamond: !!def.diamond,
      sla, count: rs.filter((r) => r.processStateId !== 'P14').reduce((a, r) => a + r.count, 0),
      avgDwellMin: round1(avg), ratio: Math.round(ratio * 100) / 100, level: levelOf(ratio, t), rows: rs, trend,
      voc: { count1h: vocCount.get(def.id) ?? 0, baseline: round1(vocBaseHour?.get(def.id) ?? 0), keywords: topKw(def.id) },
      note: '',
    };
  });
  const clusterById = new Map(clusters.map((c) => [c.id, c]));
  for (const c of clusters) c.note = ruleNote(c, settings);

  /* ── 단계 ── */
  const stageAcc = STAGES.map(() => ({ n: 0, dwell: 0, sla: 0 }));
  for (const b of live) {
    const s = current(b);
    if (!s.stateId || isTerminalState(s.stateId)) continue;
    const a = stageAcc[s.stage];
    a.n++;
    a.dwell += (now - s.start) / MIN;
    a.sla += slaOf(settings, s.cluster, s.stage);
  }
  const stages: StageSummary[] = STAGES.map((name, i) => {
    const stage = i as Stage;
    if (stage === 4) return { stage, name, count: delivered1h.length, avgDwellMin: 0, sla: 0, ratio: 0, level: 'ok' as Level };
    const a = stageAcc[i];
    const avg = a.n ? a.dwell / a.n : 0, sla = a.n ? a.sla / a.n : STAGE_FALLBACK_SLA[i];
    return { stage, name, count: a.n, avgDwellMin: round1(avg), sla: round1(sla), ratio: Math.round((avg / sla) * 100) / 100, level: levelOf(avg / sla, t) };
  });

  /* ── 히트맵 ── */
  const hours = Array.from({ length: 15 }, (_, i) => 8 + i);
  const baseProf = baseline.profile;
  const heatRows = PROCESS_STATES.map((p) => {
    const curLive = avgRatio(inp.liveProfile.get(curHour)?.byState.get(p.id));
    const curBase = baseProf ? avgRatio(baseProf.get(curHour)?.byState.get(p.id)) : null;
    const dev = curLive !== null && curBase ? curLive / curBase : 1;
    const cells = hours.map((h) => {
      if (p.terminal) {
        // 종료 상태는 체류가 아닌 건수 → 평시 대비 배수 (미인도·반입: 많을수록 나쁨).
        // 인도(P14)는 많을수록 좋은 지표라 색으로 표시하지 않음. 평시 건수가 적으면 잡음이라 비움
        if (p.id === 'P14' || h > curHour) return null;
        const liveN = inp.liveProfile.get(h)?.entries.get(p.id) ?? 0;
        const baseN = baseProf?.get(h)?.entries.get(p.id) ?? 0;
        return baseN >= 3 ? Math.round((liveN / baseN) * 100) / 100 : null;
      }
      if (h <= curHour) {
        const r = avgRatio(inp.liveProfile.get(h)?.byState.get(p.id));
        return r === null ? null : Math.round(r * 100) / 100;
      }
      // 이후 시간대 예측: 평시 패턴 × 현재 편차(시간이 갈수록 감쇠)
      const b = baseProf ? avgRatio(baseProf.get(h)?.byState.get(p.id)) : null;
      if (b === null) return null;
      return Math.round(b * (1 + (dev - 1) * Math.pow(0.6, h - curHour)) * 100) / 100;
    });
    return { processStateId: p.id, processState: p.name, stage: p.stage, cells };
  });

  /* ── 빌상태 × 상품위치 매트릭스 ── */
  const mat = new Map<string, { count: number; ratioSum: number; n: number }>();
  for (const b of [...live, ...delivered1h]) {
    const s = current(b);
    const k = `${s.bill}/${s.loc}`;
    const m = mat.get(k) ?? { count: 0, ratioSum: 0, n: 0 };
    m.count++;
    if (s.stateId && !isTerminalState(s.stateId) && s.bill !== '04') {
      m.ratioSum += (now - s.start) / MIN / slaOf(settings, s.cluster, s.stage);
      m.n++;
    }
    mat.set(k, m);
  }
  const matrixCells = [...mat.entries()].map(([k, m]) => {
    const [bill, loc] = k.split('/');
    return { bill, loc, count: m.count, stage: stageOf(bill, loc), level: m.n ? levelOf(m.ratioSum / m.n, t) : null };
  });

  /* ── VOC 섹션 ── */
  const baseTotal = vocBaseHour ? [...vocBaseHour.values()].reduce((a, b) => a + b, 0) : 0;
  const mapped = voc1h.filter((v) => v.clusterId);
  const congested = mapped.filter((v) => clusterById.get(v.clusterId!)!.level !== 'ok').length;
  const byCluster = clusters
    .map((c) => ({ clusterId: c.id, count: c.voc.count1h, baseline: c.voc.baseline, keywords: c.voc.keywords, ratio: c.ratio, level: c.level }))
    .sort((a, b) => b.count - a.count || b.ratio - a.ratio);
  const corr = pearson(clusters.map((c) => c.ratio), clusters.map((c) => c.voc.count1h / Math.max(c.voc.baseline, 0.5)));

  // 래그 차트 대상: VOC × 체류비가 가장 큰 비(非)인도장 구간
  const lagTarget = clusters.filter((c) => c.stage === 1 || c.stage === 2).reduce((best, c) => {
    const score = (c.voc.count1h + 1) * c.ratio;
    return score > (best.voc.count1h + 1) * best.ratio ? c : best;
  });
  const bucketMs = 10 * MIN;
  const lastEdge = Math.floor(now / bucketMs) * bucketMs;
  const lagBuckets = [];
  for (let k = 11; k >= 0; k--) {
    const end = lastEdge - k * bucketMs;
    const startB = end - bucketMs;
    let sum = 0, n = 0;
    for (const b of store.bills.values()) {
      for (let i = b.segments.length - 1; i >= 0; i--) {
        const s = b.segments[i];
        if (s.start > end) continue;
        if (s.cluster === lagTarget.id && s.stateId && !isTerminalState(s.stateId) && (s.end === null || s.end > end)) {
          sum += (end - s.start) / MIN;
          n++;
        }
        break;
      }
    }
    const ratio = n ? sum / n / lagTarget.sla : null;
    lagBuckets.push({
      label: kstHm(end),
      dwellRatio: ratio === null ? null : Math.round(ratio * 100) / 100,
      voc: inp.vocs.filter((v) => v.clusterId === lagTarget.id && v.t > startB && v.t <= end).length,
      level: ratio === null ? null : levelOf(ratio, t),
    });
  }

  /* ── 지연 원인: 단계별 현재 vs 평시 ── */
  const stageCompare = ([0, 1, 2, 3] as Stage[]).map((s) => ({
    stage: s, name: STAGES[s], currentMin: stages[s].avgDwellMin,
    baselineMin: round1(avgMin(baseProf?.get(curHour)?.byStage.get(s)) ?? 0),
  }));

  /* ── 판매형태 ── */
  const saleTypes = SALE_TYPES.map((st) => {
    const arr = gateArrivals1h.filter((g) => g.b.saleType === st && g.b.saleAt !== null);
    return {
      saleType: st,
      inProcess: live.filter((b) => b.saleType === st).length,
      avgLeadMin: arr.length ? Math.round(arr.reduce((a, g) => a + (g.at - g.b.saleAt!) / MIN, 0) / arr.length) : 0,
    };
  });

  /* ── 미인도 ── */
  const undeliveredByGate = new Map<ClusterId, number>();
  let returnRegistered = 0, returnConfirmed = 0;
  const day0 = now - ((now + 9 * HOUR) % (24 * HOUR));
  for (const b of store.bills.values()) {
    const s = current(b);
    if (s.stateId === 'P15' && s.cluster) undeliveredByGate.set(s.cluster, (undeliveredByGate.get(s.cluster) ?? 0) + 1);
    if (s.stateId === 'P16') returnRegistered++;
    if (s.stateId === 'P17' && s.start >= day0) returnConfirmed++;
  }
  const gateIds = Object.values(GATE_CLUSTER);

  /* ── 출국 임박 리스크 ── */
  const risk = new Map<string, { b: BillState; count: number; locs: Map<string, number> }>();
  for (const b of live) {
    const s = current(b);
    if (!b.dep || !b.flightNo || s.stage >= 3 || isTerminalState(s.stateId)) continue;
    const remain = (b.dep - now) / MIN;
    if (remain <= 0 || remain > settings.riskWindowMin) continue;
    const r = risk.get(b.flightNo) ?? { b, count: 0, locs: new Map() };
    r.count++;
    const label = s.cluster ? `${CLUSTER_BY_ID[s.cluster].name} · ${PROCESS_STATE_BY_ID[s.stateId!]?.name ?? ''}` : PROCESS_STATE_BY_ID[s.stateId!]?.name ?? '-';
    r.locs.set(label, (r.locs.get(label) ?? 0) + 1);
    risk.set(b.flightNo, r);
  }
  const riskItems = [...risk.values()]
    .map((r) => ({
      flightNo: r.b.flightNo!, depTime: kstHm(r.b.dep!), remainMin: Math.round((r.b.dep! - now) / MIN), dest: r.b.dest ?? '-',
      gate: r.b.boardingGate ?? '-', location: [...r.locs.entries()].sort((a, b) => b[1] - a[1])[0][0], count: r.count,
    }))
    .sort((a, b) => a.remainMin - b.remainMin);

  const leads = delivered1h.filter((b) => b.saleAt !== null).map((b) => (current(b).start - b.saleAt!) / MIN);

  return {
    asOf: new Date(now).toISOString(),
    collector: inp.collector,
    kpi: { inProcess: live.length, avgLeadMin: leads.length ? Math.round(leads.reduce((a, b) => a + b, 0) / leads.length) : 0, delivered1h: delivered1h.length },
    clusters,
    stages,
    heatmap: { hours, currentHour: curHour, rows: heatRows },
    matrix: { bills: BILL_STATUS_SHORT, locs: GOODS_LOC_SHORT, cells: matrixCells },
    voc: {
      total1h: voc1h.length,
      baseline1h: round1(baseTotal),
      vsBaselinePct: baseTotal ? Math.round((voc1h.length / baseTotal - 1) * 100) : 0,
      congestedSharePct: mapped.length ? Math.round((congested / mapped.length) * 100) : 0,
      correlationR: corr,
      byCluster,
      lag: { clusterId: lagTarget.id, buckets: lagBuckets },
      feed: [...inp.vocs].filter((v) => v.t <= now).slice(-20).reverse().map(({ t: _t, ...v }) => v),
      mapping: {
        bill: voc1h.filter((v) => v.matchedBy === 'bill').length,
        inferred: voc1h.filter((v) => v.matchedBy === 'inferred').length,
        none: voc1h.filter((v) => v.matchedBy === 'none').length,
      },
    },
    delay: { stageCompare },
    saleTypes,
    undelivered: {
      total: [...undeliveredByGate.values()].reduce((a, b) => a + b, 0),
      byGate: gateIds.map((id) => ({ clusterId: id, name: CLUSTER_BY_ID[id].name, count: undeliveredByGate.get(id) ?? 0 })),
      returnRegistered, returnConfirmed,
    },
    departureRisk: { windowMin: settings.riskWindowMin, total: riskItems.reduce((a, r) => a + r.count, 0), items: riskItems.slice(0, 8) },
    events: inp.events.slice(0, 30),
    insight: inp.insight,
    // 예측은 입력과 갱신 주기가 달라 여기서 계산하지 않는다. engine.ts가 forecast/index.ts 결과로 채운다
    forecast: null,
    settings,
  };
}

/** 구간 상세 하단 「구간 분석」 기본 문구 (AI 문구가 없을 때) */
function ruleNote(c: ClusterSnapshot, settings: Settings): string {
  const worst = c.rows.filter((r) => r.avgDwellMin !== null).sort((a, b) => b.avgDwellMin! - a.avgDwellMin!)[0];
  if (!c.count) return '현재 체류 중인 빌이 없습니다.';
  if (c.level === 'ok') return `평균 체류 ${c.avgDwellMin}분으로 SLA ${c.sla}분 이내입니다.`;
  const pct = Math.round(c.ratio * 100);
  const v = c.voc.count1h >= settings.vocBadgeMin ? ` 최근 1시간 VOC ${c.voc.count1h}건(평시 ${c.voc.baseline}건).` : '';
  return `평균 체류 ${c.avgDwellMin}분으로 SLA 대비 ${pct}%. ${worst ? `${worst.processState}(${worst.bill}/${worst.loc}) ${worst.count}건이 평균 ${worst.avgDwellMin}분 체류 중입니다.` : ''}${v}`;
}
