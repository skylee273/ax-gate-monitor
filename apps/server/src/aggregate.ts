import {
  BILL_STATUS_SHORT, CLUSTER_BY_ID, CLUSTERS, formatDbTime, GATE_CLUSTER, GOODS_LOC_SHORT, kstDayStart, kstHour, kstHm, levelOf, parseDbTime,
  PROCESS_STATE_BY_ID, PROCESS_STATES, SALE_TYPES, STAGES, stageOf,
  type ClusterId, type ClusterRow, type ClusterSnapshot, type EventItem, type FlightRow, type Insight, type Level, type Settings, type Snapshot,
  type Stage, type StageSummary,
} from '@ax/shared';
import { maskPii } from './mask.js';
import { vocFeedKey } from './vocKey.js';
import { avgMin, avgRatio, type Profile } from './profile.js';
import { current, isFinal, isTerminalState, type BillState, type BillStore } from './store.js';
import type { MappedVoc, VocLinkedBy } from './voc.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const STAGE_FALLBACK_SLA = [15, 22, 35, 60, 60];

/** 평시 하루의 VOC 한 건 (접수 시각 · 연결 구간 · 연결 방식만. 본문은 담지 않는다) */
export interface BaselineVoc {
  t: number;
  clusterId: ClusterId | null;
  linkedBy: VocLinkedBy;
}

export interface Baseline {
  source: 'sim-normal' | 'file' | 'none';
  profile: Profile | null;
  /** 평시 하루의 VOC. 평시 건수는 지금의 직전 60분 창을 평시 날짜로 옮겨 센다 (결정 #17) */
  vocs: BaselineVoc[];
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
  /** 당일 운항 정보 (출국 임박 리스크의 변경 출발 · 결항 판정 — 결정 #22). 없으면 헤더의 출국 시각만 쓴다 */
  flightsToday?: FlightRow[] | null;
  /** 설정 파일에서 기본값으로 바꾸거나 버린 항목 경로 (결정 #53). 없으면 [] */
  settingsWarnings?: string[];
}

const round1 = (v: number) => Math.round(v * 10) / 10;
/** 처리 중 빌에서 빼는 빌상태: 미인도(05) · 반입등록(06) (결정 #6) */
const NOT_IN_PROCESS = new Set(['05', '06']);
const slaOf = (settings: Settings, cluster: ClusterId | null, stage: Stage) => (cluster ? settings.sla[cluster] : STAGE_FALLBACK_SLA[stage]);

/** 하루 안의 시각(KST 0시부터 ms) */
const timeOfDay = (t: number) => t - kstDayStart(t);

/**
 * 평시 VOC가 지금의 직전 60분 창 (now − 1h, now]을 평시 날짜로 옮긴 창에 드는가 (결정 #17).
 * 평시는 하루치라 시각(하루 안의 위치)만 비교한다. 자정 직후의 창은 평시 하루의 23시대 끝과 0시대 앞을 함께 센다.
 * 예: 14:05 → 평시 13:05 초과 ~ 14:05 이하
 */
function inBaselineWindow(t: number, now: number): boolean {
  const DAY = 24 * HOUR;
  const back = (((timeOfDay(now) - timeOfDay(t)) % DAY) + DAY) % DAY;
  return back < HOUR;
}

/** 상관 r에 쓰는 연결 방식: 빌번호 · 편명으로 연결된 VOC만 (본문 추정 제외 — 결정 #21) */
const LINKED_FOR_CORR = new Set<VocLinkedBy>(['bill', 'flight']);

/**
 * 빌의 출국 시각 (결정 #22): 그 편의 운항 정보가 있으면 ESTM_DPTR_DTTM → SCHD_DPTR_DTTM, 없으면 헤더 DPTR_DTTM.
 * 결항(CNL) 편이면 'cancelled'. 같은 편명이 여럿이면 헤더 출국 시각과 계획 출발이 가장 가까운 것 (forecast/pickup.ts와 같은 규칙)
 */
function departureOf(b: BillState, byNo: Map<string, FlightRow[]>): number | 'cancelled' | null {
  const cands = b.flightNo ? byNo.get(b.flightNo) : undefined;
  let f: FlightRow | null = null;
  if (cands?.length) {
    const dep = b.dep;
    if (dep === null) f = cands.length === 1 ? cands[0] : null;
    else {
      const dist = (c: FlightRow) => Math.abs(parseDbTime(c.SCHD_DPTR_DTTM) - dep);
      f = cands.reduce((a, c) => (dist(c) < dist(a) ? c : a));
    }
  }
  if (f) return f.FLGT_STAT_CD === 'CNL' ? 'cancelled' : parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM);
  return b.dep;
}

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
  // 평시: 평시 하루의 같은 직전 60분 창 (결정 #17). 평시 기준선이 없으면 null (결정 #7)
  const hasBaseline = baseline.source !== 'none';
  const baseWin = hasBaseline ? baseline.vocs.filter((v) => inBaselineWindow(v.t, now)) : [];
  const baseCount = new Map<ClusterId, number>();
  for (const v of baseWin) if (v.clusterId) baseCount.set(v.clusterId, (baseCount.get(v.clusterId) ?? 0) + 1);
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
      // 체류 빌: 진행 중인 행만 (인도 P14 · 미인도 P15 · 반입 P16 · P17은 rows에만 — 결정 #6)
      sla, count: rs.filter((r) => !isTerminalState(r.processStateId)).reduce((a, r) => a + r.count, 0),
      avgDwellMin: round1(avg), ratio: Math.round(ratio * 100) / 100, level: levelOf(ratio, t), rows: rs, trend,
      voc: { count1h: vocCount.get(def.id) ?? 0, baseline: hasBaseline ? round1(baseCount.get(def.id) ?? 0) : null, keywords: topKw(def.id) },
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
  const baseTotal = baseWin.length;
  const mapped = voc1h.filter((v) => v.clusterId);
  const congested = mapped.filter((v) => clusterById.get(v.clusterId!)!.level !== 'ok').length;
  const byCluster = clusters
    .map((c) => ({ clusterId: c.id, count: c.voc.count1h, baseline: c.voc.baseline, keywords: c.voc.keywords, ratio: c.ratio, level: c.level }))
    // 최근 0건이고 평시도 0(또는 없음)인 구간은 표에서 뺀다 (결정 #19)
    .filter((r) => r.count > 0 || (r.baseline ?? 0) > 0)
    .sort((a, b) => b.count - a.count || b.ratio - a.ratio);
  // 상관 r: 빌번호 · 편명으로 연결된 VOC만 센다 (결정 #21). 평시 기준선이 없으면 VOC 배수를 낼 수 없어 null
  const linkedCount = (vs: { clusterId: ClusterId | null; linkedBy: VocLinkedBy }[], id: ClusterId) =>
    vs.filter((v) => v.clusterId === id && LINKED_FOR_CORR.has(v.linkedBy)).length;
  const corr = hasBaseline
    ? pearson(clusters.map((c) => c.ratio), clusters.map((c) => linkedCount(voc1h, c.id) / Math.max(linkedCount(baseWin, c.id), 0.5)))
    : null;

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
    // 평시 값이 없으면 0분이 아니라 null (결정 #7)
    baselineMin: ((m) => (m === null ? null : round1(m)))(avgMin(baseProf?.get(curHour)?.byStage.get(s))),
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
  // 출국 시각: 운항 정보의 변경 출발(ESTM → SCHD), 없으면 헤더. 결항 편은 뺀다 (결정 #22)
  const flightsByNo = new Map<string, FlightRow[]>();
  for (const f of inp.flightsToday ?? []) {
    const a = flightsByNo.get(f.FLGT_NO);
    if (a) a.push(f);
    else flightsByNo.set(f.FLGT_NO, [f]);
  }
  const risk = new Map<string, { b: BillState; dep: number; count: number; locs: Map<string, number> }>();
  for (const b of live) {
    const s = current(b);
    if (!b.flightNo || s.stage >= 3 || isTerminalState(s.stateId)) continue;
    const dep = departureOf(b, flightsByNo);
    if (dep === null || dep === 'cancelled') continue;
    const remain = (dep - now) / MIN;
    if (remain <= 0 || remain > settings.riskWindowMin) continue;
    const r = risk.get(b.flightNo) ?? { b, dep, count: 0, locs: new Map() };
    r.count++;
    const label = s.cluster ? `${CLUSTER_BY_ID[s.cluster].name} · ${PROCESS_STATE_BY_ID[s.stateId!]?.name ?? ''}` : PROCESS_STATE_BY_ID[s.stateId!]?.name ?? '-';
    r.locs.set(label, (r.locs.get(label) ?? 0) + 1);
    risk.set(b.flightNo, r);
  }
  const riskItems = [...risk.values()]
    .map((r) => ({
      flightNo: r.b.flightNo!, depTime: kstHm(r.dep), remainMin: Math.round((r.dep - now) / MIN), dest: r.b.dest ?? '-',
      gate: r.b.boardingGate ?? '-', location: [...r.locs.entries()].sort((a, b) => b[1] - a[1])[0][0], count: r.count,
    }))
    .sort((a, b) => a.remainMin - b.remainMin);

  const leads = delivered1h.filter((b) => b.saleAt !== null).map((b) => (current(b).start - b.saleAt!) / MIN);

  return {
    asOf: new Date(now).toISOString(),
    // 서버가 판단한 오늘 (KST, 결정 #56)
    today: formatDbTime(now, 8),
    collector: inp.collector,
    // 처리 중: 미인도(05) · 반입등록(06)은 빼고 센다 (미인도 현황 패널에만 — 결정 #6)
    kpi: { inProcess: live.filter((b) => !NOT_IN_PROCESS.has(current(b).bill)).length, avgLeadMin: leads.length ? Math.round(leads.reduce((a, b) => a + b, 0) / leads.length) : 0, delivered1h: delivered1h.length },
    clusters,
    stages,
    heatmap: { hours, currentHour: curHour, rows: heatRows },
    matrix: { bills: BILL_STATUS_SHORT, locs: GOODS_LOC_SHORT, cells: matrixCells },
    voc: {
      total1h: voc1h.length,
      baseline1h: round1(baseTotal),
      vsBaselinePct: hasBaseline && baseTotal ? Math.round((voc1h.length / baseTotal - 1) * 100) : null,
      congestedSharePct: mapped.length ? Math.round((congested / mapped.length) * 100) : 0,
      correlationR: corr,
      byCluster,
      lag: { clusterId: lagTarget.id, buckets: lagBuckets },
      // 화면으로 가는 본문은 개인정보를 가린다 (결정 #23). 서버 내부 값(t · linkedBy)은 싣지 않는다.
      // id는 원본 VOC_NO가 아니라 해시 키 (phase 8 step 4 — 피드가 새 글을 알아보는 용도)
      feed: [...inp.vocs].filter((v) => v.t <= now).slice(-20).reverse().map(({ t, linkedBy: _l, ...v }) => ({ ...v, id: vocFeedKey(t, v.id), text: maskPii(v.text).text })),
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
    // 설정 파일에서 기본값으로 바꾸거나 버린 항목 경로 (결정 #53, 값은 싣지 않는다)
    settingsWarnings: [...(inp.settingsWarnings ?? [])],
  };
}

/** 구간 상세 하단 「구간 분석」 기본 문구 (AI 문구가 없을 때) */
function ruleNote(c: ClusterSnapshot, settings: Settings): string {
  const worst = c.rows.filter((r) => r.avgDwellMin !== null).sort((a, b) => b.avgDwellMin! - a.avgDwellMin!)[0];
  if (!c.rows.length) return '현재 체류 중인 빌이 없습니다.';
  // 행이 모두 종료 상태(인도 · 미인도 · 반입)면 평균 체류를 낼 수 없다 (결정 #3)
  if (!worst) return '평균 체류를 낼 빌이 없습니다 (인도 · 미인도 · 반입 빌만 있습니다).';
  const pct = Math.round(c.ratio * 100);
  // 원활 범위라도 SLA를 넘었으면(100% 초과) "SLA 이내"라고 쓰지 않는다 (결정 #3)
  if (c.level === 'ok') {
    return c.ratio <= 1
      ? `평균 체류 ${c.avgDwellMin}분으로 SLA ${c.sla}분 이내입니다.`
      : `평균 체류 ${c.avgDwellMin}분으로 SLA를 조금 넘었지만 원활 범위입니다 (${pct}%).`;
  }
  const v = c.voc.count1h >= settings.vocBadgeMin ? ` 최근 1시간 VOC ${c.voc.count1h}건(평시 ${c.voc.baseline === null ? '없음' : `${c.voc.baseline}건`}).` : '';
  return `평균 체류 ${c.avgDwellMin}분으로 SLA 대비 ${pct}%. ${worst ? `${worst.processState}(${worst.bill}/${worst.loc}) ${worst.count}건이 평균 ${worst.avgDwellMin}분 체류 중입니다.` : ''}${v}`;
}
