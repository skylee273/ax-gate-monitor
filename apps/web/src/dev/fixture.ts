/**
 * 백엔드 없이 화면을 확인하기 위한 데모 스냅샷 (?fixture=1).
 * 수치는 디자인 시안의 목업 데이터를 그대로 옮긴 것이며 실제 데이터가 아니다.
 */
import {
  BILL_STATUS_SHORT,
  CLUSTERS,
  DEFAULT_SETTINGS,
  GOODS_LOC_SHORT,
  PROCESS_STATES,
  STAGES,
  formatDbTime,
  levelOf,
  stageOf,
  toIsoKst,
  type ClusterId,
  type ClusterRow,
  type ClusterSnapshot,
  type DailySummary,
  type EventItem,
  type Forecast,
  type ForecastBucket,
  type GateCode,
  GATE_CLUSTER,
  type Insight,
  type Level,
  type SaleType,
  type Snapshot,
  type Stage,
  type VocItem,
} from '@ax/shared';

type R = [string, string, string, string, number, number];
const ROWS: Record<ClusterId, R[]> = {
  shop: [['판매', '대면', '00', '00', 22, 6], ['판매', '전시점', '00', '01', 14, 7], ['Picking', '전시점', '00', '01', 11, 12], ['Picking 검수', '전시점', '00', '11', 9, 10]],
  shopwh: [['상품보세접수', '대면', '00', '11', 12, 9], ['미래보세 Rack(점)', '대면', '00', '11', 21, 18], ['미래보세 Rack(점)', '전시점', '00', '11', 16, 22], ['최초운송면장등록(점)', '대면', '01', '11', 10, 26], ['최초운송면장등록(점)', '전시점', '01', '11', 9, 27], ['최초운송면장확정(점)', '대면', '02', '22', 6, 14]],
  tcenter: [['판매', '전시통물', '00', '02', 24, 7], ['Picking', '전시통물', '00', '02', 19, 16], ['Picking 검수', '전시통물', '00', '12', 15, 14], ['점보세운송반입(통물)', '대면', '03', '12', 10, 21], ['점보세운송반입(통물)', '전시점', '03', '12', 8, 21], ['미래보세 Rack(통물)', '대면', '03', '12', 14, 26], ['미래보세 Rack(통물)', '전시통물', '00', '12', 27, 29], ['원패킹(통물)', '대면', '03', '13', 18, 41], ['원패킹(통물)', '전시점', '03', '13', 16, 41], ['원패킹(통물)', '전시통물', '00', '13', 35, 44], ['최초운송면장등록(통물)', '대면', '01', '13', 14, 38], ['최초운송면장등록(통물)', '전시점', '01', '13', 13, 38], ['최초운송면장등록(통물)', '전시통물', '01', '13', 19, 35]],
  s2g: [['최초운송면장확정(점)', '대면', '02', '21', 21, 28], ['최초운송면장확정(점)', '전시점', '02', '21', 17, 33]],
  t2g1: [['최초운송면장확정(통물)', '대면', '02', '23', 25, 64], ['최초운송면장확정(통물)', '전시점', '02', '23', 23, 64], ['최초운송면장확정(통물)', '전시통물', '02', '23', 53, 71]],
  t2g2: [['최초운송면장확정(통물)', '대면', '02', '23', 12, 38], ['최초운송면장확정(통물)', '전시점', '02', '23', 10, 38], ['최초운송면장확정(통물)', '전시통물', '02', '23', 19, 42]],
  gT1E: [['인도장접수및 Rack', '대면', '02', '31', 46, 72], ['인도장접수및 Rack', '전시점', '02', '31', 38, 78], ['인도장접수및 Rack', '전시통물', '02', '31', 41, 84], ['인도', '전체', '04', '41', 64, 0], ['미인도', '전체', '05', '31', 6, 0], ['인도장면장등록', '전체', '06', '51', 5, 0], ['인도장면장확정', '전체', '07', '61', 3, 0]],
  gT1W: [['인도장접수및 Rack', '대면', '02', '31', 35, 52], ['인도장접수및 Rack', '전시점', '02', '31', 29, 49], ['인도장접수및 Rack', '전시통물', '02', '31', 24, 58], ['인도', '전체', '04', '41', 48, 0], ['미인도', '전체', '05', '31', 4, 0]],
  gCon: [['인도장접수및 Rack', '대면', '02', '31', 18, 44], ['인도장접수및 Rack', '전시점', '02', '31', 12, 47], ['인도장접수및 Rack', '전시통물', '02', '31', 14, 52], ['인도', '전체', '04', '41', 22, 0], ['미인도', '전체', '05', '31', 2, 0]],
  gT2: [['인도장접수및 Rack', '대면', '02', '31', 31, 55], ['인도장접수및 Rack', '전시점', '02', '31', 24, 58], ['인도장접수및 Rack', '전시통물', '02', '31', 29, 68], ['인도', '전체', '04', '41', 48, 0], ['미인도', '전체', '05', '31', 5, 0], ['인도장면장등록', '전체', '06', '52', 8, 0], ['인도장면장확정', '전체', '07', '62', 4, 0]],
};
const VOC: Record<ClusterId, [number, number, string[]]> = {
  shop: [3, 3, ['결제 대기', 'Picking 지연']], shopwh: [2, 2, ['상품 확인']], tcenter: [6, 2, ['배송 상태 조회', '출고 지연']],
  s2g: [2, 2, ['인도장 위치']], t2g1: [19, 4, ['상품 미도착', '탑승 시간', '대기 안내']], t2g2: [7, 3, ['상품 미도착', '지연 안내']],
  gT1E: [24, 7, ['대기 줄', '번호표', '탑승 임박']], gT1W: [5, 5, ['인도장 위치']], gCon: [6, 3, ['셔틀 지연', '인도장 위치']], gT2: [11, 6, ['대기 줄', '반입 문의']],
};
const HOT: Record<string, [number, number]> = { '원패킹(통물)': [14, 1.1], '최초운송면장확정(통물)': [14.8, 1.25], '최초운송면장등록(통물)': [14.2, 0.8], '인도장접수및 Rack': [15.5, 0.6], '미인도': [16, 0.6], '최초운송면장등록(점)': [13.5, 0.4] };

/**
 * 데모 예측 (실제 계산 결과가 아니다). 창구 수는 기본 설정, 목표 대기 10분 기준으로 맞춘 숫자다.
 * 구간: [도착, 수령 수요, 구간 끝 대기 건수, 대기(분), 필요 창구]. T1 인도장 동에 주의 · 정체 구간이 하나씩 있다.
 */
type FB = [number, number, number, number, number];
const FORECAST_DEMO: Record<GateCode, {
  /** 지금 대기 = 창구 앞 줄 + 물건 기다리는 고객 (결정 #24) */
  counterQueueNow: number; waitingGoodsNow: number; today: FB[]; drivers: [string, number, boolean, number][]; dayScale: number;
}> = {
  T1E: {
    counterQueueNow: 40, waitingGoodsNow: 24,
    today: [[96, 90, 34, 8.5, 6], [132, 150, 64, 16, 7], [88, 170, 114, 28.5, 9], [61, 40, 34, 8.5, 6], [47, 70, 0, 0, 4], [39, 50, 0, 0, 2]],
    drivers: [['OZ102', 113, false, 58], ['7C1301', 123, true, 44], ['KE623', 148, false, 37], ['LJ201', 158, false, 29]],
    dayScale: 1,
  },
  T1W: {
    counterQueueNow: 5, waitingGoodsNow: 7,
    today: [[38, 40, 0, 0, 2], [44, 55, 0, 0, 3], [41, 60, 0, 0, 3], [36, 45, 0, 0, 2], [28, 30, 0, 0, 2], [22, 25, 0, 0, 1]],
    drivers: [['TW213', 98, false, 26], ['CX411', 141, false, 21], ['JL954', 167, false, 15]],
    dayScale: 0.55,
  },
  CON: {
    counterQueueNow: 3, waitingGoodsNow: 5,
    today: [[21, 25, 0, 0, 2], [26, 30, 0, 0, 2], [24, 35, 0, 0, 2], [19, 28, 0, 0, 2], [15, 20, 0, 0, 1], [12, 15, 0, 0, 1]],
    drivers: [['VN417', 108, false, 17], ['5J189', 152, true, 12]],
    dayScale: 0.35,
  },
  T2: {
    counterQueueNow: 8, waitingGoodsNow: 12,
    today: [[52, 50, 0, 0, 3], [63, 70, 0, 0, 3], [58, 85, 0, 0, 4], [49, 60, 0, 0, 3], [37, 45, 0, 0, 2], [30, 30, 0, 0, 2]],
    drivers: [['KE081', 68, false, 41], ['KE657', 113, false, 33], ['DL158', 174, false, 22]],
    dayScale: 0.7,
  },
};
/** 다음 날 시간대별 수령 물량 모양 (T1 인도장 동 기준 건수) */
const TOMORROW_SHAPE = [0, 0, 0, 0, 0, 12, 68, 121, 146, 168, 154, 133, 141, 152, 177, 203, 188, 171, 160, 139, 118, 84, 46, 9];

function makeForecast(asOfMs: number, s: Snapshot['settings']): Forecast {
  const waitLevel = (w: number): Level => (w <= s.targetWaitMin ? 'ok' : w <= s.targetWaitMin * 2 ? 'warn' : 'jam');
  return {
    generatedAt: toIsoKst(asOfMs),
    estimated: true,
    bucketMin: 30,
    horizonMin: 180,
    targetWaitMin: s.targetWaitMin,
    leadSource: 'history',
    tomorrow: { date: '20261215', knownShare: 0.18 },
    flightsMissing: false,
    arrivalBasis: { unknownGate: 3, fallbackUsed: 0 },
    caveats: [
      '모든 건수 · 대기시간 · 필요 창구 수는 추정값이다',
      '대기시간은 물건이 이미 도착해 있다고 보고 계산한다 (물건 미도착으로 인도하지 못하는 경우는 반영하지 않음)',
    ],
    gates: (Object.keys(FORECAST_DEMO) as GateCode[]).map((gate) => {
      const d = FORECAST_DEMO[gate];
      const ops = s.gates[gate];
      // 구간은 30분 경계에 맞춘다 (결정 #33): 첫 구간 = 지금 시각이 속한 경계
      const boundary = Math.floor(asOfMs / (30 * 60_000)) * 30 * 60_000;
      const today: ForecastBucket[] = d.today.map(([arrivals, pickups, backlog, waitMin, requiredCounters], i) => ({
        start: toIsoKst(boundary + i * 30 * 60_000), arrivals, pickups, backlog, waitMin, requiredCounters, level: waitLevel(waitMin),
      }));
      const top = today.reduce((a, b) => (b.waitMin > a.waitMin ? b : a));
      return {
        gate, clusterId: GATE_CLUSTER[gate], counters: ops.counters, perCounterPerHour: ops.perCounterPerHour,
        backlogNow: d.counterQueueNow + d.waitingGoodsNow,
        counterQueueNow: d.counterQueueNow,
        waitingGoodsNow: d.waitingGoodsNow,
        today,
        peak: top.level === 'ok' ? null : { start: top.start, waitMin: top.waitMin, requiredCounters: top.requiredCounters, level: top.level },
        drivers: d.drivers.map(([flightNo, afterMin, delayed, count]) => ({ flightNo, depTime: toIsoKst(asOfMs + afterMin * 60_000), delayed, count })),
        tomorrow: TOMORROW_SHAPE.map((n, hour) => {
          const pickups = Math.round(n * d.dayScale);
          // 창구 하나가 한 시간 + 목표 대기시간 동안 처리하는 건수로 나눈 값
          return { hour, pickups, requiredCounters: Math.max(1, Math.ceil(pickups / ((ops.perCounterPerHour * (60 + s.targetWaitMin)) / 60))), waitMin: 0 };
        }),
      };
    }),
    // 데모 값: 최근 24시간 비교 결과 (서버에서는 이력 파일에서 계산한다)
    accuracy: {
      n: 184, nH1: 180, nH2: 176, minBuckets: 6, arrivalsWape: { h1: 0.12, h2: 0.19 }, jamPrecision: 6 / 7, jamRecall: 0.75, jamForecast: 7, jamHit: 6,
      actualProxy: 'goods-dwell', targetFromSettings: false,
      from: toIsoKst(asOfMs - 24 * 3600_000), to: toIsoKst(asOfMs),
      // 실제 비교된 기간: 데모라 조회 범위 안 30분 경계로 맞춰 넣는다 (서버는 비교된 첫 구간 시작 ~ 마지막 구간 끝)
      spanFrom: toIsoKst(Math.ceil((asOfMs - 23 * 3600_000) / 1_800_000) * 1_800_000), spanTo: toIsoKst(Math.floor(asOfMs / 1_800_000) * 1_800_000),
    },
  };
}

/**
 * 에이전트 파이프라인이 보낸 분석의 표본 (?fixture=agents). 서버의 toInsight(apps/server/src/agentResult.ts)가 만드는 꼴을 손으로 채웠다.
 * 기준 시각은 스냅샷 4분 전, 받은 시각은 2분 전
 */
function agentInsight(asOfMs: number): Insight {
  const basis = asOfMs - 240_000;
  return {
    generatedAt: toIsoKst(basis), source: 'agents', model: null,
    headline: { title: '통물→T1 정체, T1 인도장 동 대기 예고(추정)', clusterId: 't2g1' },
    summary: 'T1 인도장 동 16:00 대기 24분 예상(추정). 15:30~16:30 창구 6개 운영을 권합니다.',
    causes: [
      { title: '보세운송 배차 간격 확대(추정)', detail: '통물→T1 · 현재 · 확신 0.7 · 배차 간격 평시 21분 → 최근 47분', rank: 1, sharePct: 0 },
      { title: '출발편 집중으로 수령 수요 증가 예상', detail: 'T1 인도장 동 · 예고 · 확신 0.5 · 16:00 예상 대기 24분', rank: 2, sharePct: 0 },
    ],
    actions: [{ title: '15:30~16:30 창구 6개 운영', expectedEffect: '' }],
    cards: [
      { tone: 'warn', title: '보세운송 배차 간격 확대(추정)', metric: '통물→T1 · 확신 0.7', body: '배차 간격 평시 21분 → 최근 47분' },
      { tone: 'info', title: '출발편 집중으로 수령 수요 증가 예상', metric: 'T1 인도장 동 · 확신 0.5', body: '16:00 예상 대기 24분' },
    ],
    clusterNotes: { t2g1: '보세운송 배차 간격 확대(추정)', gT1E: '출발편 집중으로 수령 수요 증가 예상' },
    agentRun: {
      runId: `${formatDbTime(basis, 8)}-${formatDbTime(basis, 14).slice(8)}`,
      gate: ['T1 인도장 동 16:00 대기 24분 예상(추정).', '15:30~16:30 창구 6개 운영을 권합니다.'],
      hq: ['통물→T1 보세운송 배차 간격 확대로 추정.', '배차 간격 평시 21분 → 최근 47분(추정).', '요청: 통물→T1 배차 간격 확인', '주의: 선행시간은 기본값 기준'],
      receivedAt: toIsoKst(asOfMs - 120_000),
    },
  };
}

/** 데모 스냅샷의 기준 시각 (KST 2026-12-14 14:32:07) */
export const FIXTURE_AS_OF_MS = Date.parse('2026-12-14T14:32:07+09:00');

/**
 * stale: 수집이 7분째 멈춘 상태의 화면을 본다 (?fixture=stale)
 * agents: 원인 분석이 에이전트 파이프라인 결과인 화면을 본다 (?fixture=agents)
 * warn: 설정 파일의 항목 2개가 범위를 벗어나 기본값을 쓴 화면을 본다 (?fixture=warn, 결정 #53)
 */
export function makeFixture(opts: { stale?: boolean; agents?: boolean; warn?: boolean } = {}): Snapshot {
  const s = DEFAULT_SETTINGS;
  const lv = (r: number): Level => levelOf(r, s.thresholds);
  const asOfMs = FIXTURE_AS_OF_MS;
  const pid = (name: string) => PROCESS_STATES.find((p) => p.name === name)!;

  const clusters: ClusterSnapshot[] = CLUSTERS.map((def) => {
    const sla = s.sla[def.id];
    const rows: ClusterRow[] = ROWS[def.id].map(([state, type, bill, loc, n, d]) => {
      const p = pid(state);
      return { processStateId: p.id, processState: p.name, stage: stageOf(bill, loc), saleType: type as SaleType | '전체', bill, loc, count: n, avgDwellMin: d || null, level: d ? lv(d / sla) : null };
    });
    const active = rows.filter((r) => r.bill !== '04');
    const wd = rows.filter((r) => r.avgDwellMin);
    const wn = wd.reduce((a, r) => a + r.count, 0);
    const dwell = wn ? wd.reduce((a, r) => a + r.count * r.avgDwellMin!, 0) / wn : 0;
    const ratio = dwell / sla;
    const seed = def.id.length;
    return {
      id: def.id, name: def.name, place: def.place, stage: def.stage, x: def.x, y: def.y, labelOffset: def.labelOffset, diamond: !!def.diamond, sla,
      count: active.reduce((a, r) => a + r.count, 0), avgDwellMin: dwell, ratio, level: lv(ratio), rows,
      trend: Array.from({ length: 8 }, (_, i) => ({ hour: 7 + i, avgDwellMin: Math.round(sla * (0.45 + 0.6 * Math.exp(-((i - 7) ** 2) / (4 + (seed % 3))) * Math.min(1.6, ratio) + 0.06 * Math.sin(i * 2 + seed))) })),
      voc: { count1h: VOC[def.id][0], baseline: VOC[def.id][1], keywords: VOC[def.id][2] },
      note: '데모 데이터 — 구간 분석 문구는 AI 인사이트에서 생성됩니다.',
    };
  });
  const byId = Object.fromEntries(clusters.map((c) => [c.id, c])) as Record<ClusterId, ClusterSnapshot>;
  const allRows = clusters.flatMap((c) => c.rows.map((r) => ({ ...r, sla: c.sla })));

  const stages = STAGES.map((name, i) => {
    const rs = allRows.filter((r) => r.stage === i);
    const wd = rs.filter((r) => r.avgDwellMin);
    const wn = wd.reduce((a, r) => a + r.count, 0);
    const ratio = wn ? wd.reduce((a, r) => a + (r.count * r.avgDwellMin!) / r.sla, 0) / wn : 0;
    const dwell = wn ? wd.reduce((a, r) => a + r.count * r.avgDwellMin!, 0) / wn : 0;
    return { stage: i as Stage, name, count: rs.reduce((a, r) => a + r.count, 0), avgDwellMin: dwell, sla: wn ? dwell / (ratio || 1) : 0, ratio, level: lv(ratio) };
  });

  const NOW = 14;
  const hours = Array.from({ length: 15 }, (_, i) => 8 + i);
  const heatRows = PROCESS_STATES.map((p, ri) => {
    const rs = allRows.filter((r) => r.processStateId === p.id && r.avgDwellMin);
    const wn = rs.reduce((a, r) => a + r.count, 0);
    const cur = wn ? rs.reduce((a, r) => a + (r.count * r.avgDwellMin!) / r.sla, 0) / wn : null;
    return {
      processStateId: p.id, processState: p.name, stage: p.stage,
      cells: hours.map((h) => {
        let r = 0.35 + 0.35 * Math.exp(-((h - 14) ** 2) / 16) + 0.07 * Math.sin(ri * 7.1 + h * 2.3);
        const hot = HOT[p.name];
        if (hot) r += hot[1] * Math.exp(-((h - hot[0]) ** 2) / 3.2);
        if (h === NOW && cur != null) r = cur;
        return Math.round(r * 100) / 100;
      }),
    };
  });

  const agg = new Map<string, { n: number; w: number; wn: number; st: Stage }>();
  for (const r of allRows) {
    const k = `${r.bill}-${r.loc}`;
    const a = agg.get(k) ?? { n: 0, w: 0, wn: 0, st: r.stage };
    a.n += r.count;
    if (r.avgDwellMin) {
      a.w += (r.count * r.avgDwellMin) / r.sla;
      a.wn += r.count;
    }
    agg.set(k, a);
  }
  const cells = [...agg.entries()].map(([k, a]) => {
    const [bill, loc] = k.split('-');
    return { bill, loc, count: a.n, stage: a.st, level: a.wn ? lv(a.w / a.wn) : null };
  });

  const vocList = clusters.map((c) => ({ c, n: c.voc.count1h, base: c.voc.baseline ?? 0 }));
  const total = vocList.reduce((a, v) => a + v.n, 0);
  const base = vocList.reduce((a, v) => a + v.base, 0);
  const jamV = vocList.filter((v) => v.c.level !== 'ok').reduce((a, v) => a + v.n, 0);
  const xs = vocList.map((v) => v.c.ratio), ys = vocList.map((v) => v.n / v.base);
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  const corr = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((a, x) => a + (x - mx) ** 2, 0) * ys.reduce((a, y) => a + (y - my) ** 2, 0));

  const lagD = [0.8, 0.85, 0.95, 1.1, 1.3, 1.55, 1.75, 1.9, 1.95, 1.94, 1.95, byId.t2g1.ratio];
  const lagV = [3, 3, 4, 3, 4, 5, 8, 11, 14, 16, 18, 19];
  const msgs: [ClusterId, VocItem['channel'], VocItem['sentiment'], string, VocItem['matchedBy'], number][] = [
    ['gCon', '챗봇', '문의', '탑승동 인도장 위치를 못 찾겠어요', 'inferred', 0.72],
    ['tcenter', '인도장 현장', '부정', '주문 상태가 1시간째 "출고 준비"에서 안 바뀌어요', 'bill', 1],
    ['t2g1', '앱 리뷰', '부정', '출발 1시간 남았는데 앱에 아직 "운송 중"으로 나와요', 'bill', 1],
    ['gT2', '챗봇', '문의', '반입된 상품 재수령 가능한가요?', 'inferred', 0.58],
    ['t2g1', '인도장 현장', '부정', '탑승 시간이 다가오는데 상품 언제 도착하나요?', 'inferred', 0.81],
    ['gT1E', '콜센터', '부정', '인도장 동편 줄이 너무 길어요, 30분째 대기 중', 'none', 0],
  ];
  const feed: VocItem[] = msgs.map(([cid, channel, sentiment, text, matchedBy, confidence], i) => ({
    id: `V${i}`, at: toIsoKst(asOfMs - i * 41_000), channel, sentiment, text, billNo: matchedBy === 'bill' ? `B2412-${4100 + i}` : null,
    clusterId: matchedBy === 'none' ? null : cid, matchedBy, confidence, keywords: VOC[cid][2].slice(0, 1),
  }));
  const evMsgs: [EventItem['tag'], string][] = [
    ['이동', 'B2412-9653 원패킹확정(13) → 면장등록(01)'], ['미인도', 'B2412-6789 미인도(05) 전환 · 탑승구 변경'],
    ['정체', '통물→T1 상차 대기 53건 · 체류 68분'], ['이동', 'B2412-8370 면장확정 · 23 통물→인도장 T1'],
    ['도착', 'B2412-3934 T1 인도장 동 접수·Rack (31)'], ['인도', 'B2412-1986 고객인도 완료 (04/41) · T2 인도장'],
    ['주의', 'T1 인도장 동 체류 78분 · SLA 60분 초과'], ['도착', 'B2412-6240 T1 인도장 동 접수·Rack (31)'],
  ];

  return {
    asOf: toIsoKst(asOfMs),
    today: formatDbTime(asOfMs, 8),
    collector: opts.stale
      ? { lastPollAt: toIsoKst(asOfMs - 420_000), lagSec: 420, stale: true, staleMin: 7, mode: 'mock', error: 'Gateway 503 /v1/bond/bill-loc-hist', billsTracked: 1105 }
      : { lastPollAt: toIsoKst(asOfMs - 20_000), lagSec: 20, stale: false, staleMin: 0, mode: 'mock', error: null, billsTracked: 1105 },
    kpi: { inProcess: allRows.filter((r) => r.bill !== '04').reduce((a, r) => a + r.count, 0), avgLeadMin: Math.round(stages.slice(0, 4).reduce((a, x) => a + x.avgDwellMin, 0)), delivered1h: 182 },
    clusters,
    stages,
    heatmap: { hours, currentHour: NOW, rows: heatRows },
    matrix: { bills: BILL_STATUS_SHORT, locs: GOODS_LOC_SHORT, cells },
    voc: {
      total1h: total, baseline1h: base, vsBaselinePct: Math.round((total / base - 1) * 100), congestedSharePct: Math.round((jamV / total) * 100), correlationR: Math.round(corr * 100) / 100,
      byCluster: vocList.map((v) => ({ clusterId: v.c.id, count: v.n, baseline: v.base, keywords: v.c.voc.keywords, ratio: v.c.ratio, level: v.c.level })),
      lag: { clusterId: 't2g1', buckets: lagD.map((d, i) => { const m = 12 * 60 + 40 + i * 10; return { label: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, dwellRatio: d, voc: lagV[i], level: lv(d) }; }) },
      feed,
      mapping: { bill: 31, inferred: 42, none: 12 },
    },
    // 주문 단계는 평시 값이 없는 경우의 표시("— (평시 없음)", 결정 #7)를 보려고 null로 둔다
    delay: { stageCompare: [{ stage: 0, name: '주문', currentMin: 8, baselineMin: null }, { stage: 1, name: '창고작업', currentMin: Math.round(stages[1].avgDwellMin), baselineMin: 26 }, { stage: 2, name: '보세운송신고', currentMin: Math.round(stages[2].avgDwellMin), baselineMin: 33 }, { stage: 3, name: '인도장 대기', currentMin: Math.round(stages[3].avgDwellMin), baselineMin: 58 }] },
    saleTypes: [{ saleType: '대면', inProcess: 212, avgLeadMin: 52 }, { saleType: '전시점', inProcess: 168, avgLeadMin: 64 }, { saleType: '전시통물', inProcess: 241, avgLeadMin: 118 }],
    undelivered: { total: 17, byGate: (['gT1E', 'gT1W', 'gCon', 'gT2'] as ClusterId[]).map((id) => ({ clusterId: id, name: byId[id].name, count: byId[id].rows.find((r) => r.bill === '05')?.count ?? 0 })), returnRegistered: 13, returnConfirmed: 7 },
    departureRisk: {
      windowMin: 120, total: 23,
      items: [
        { flightNo: 'KE081', depTime: '15:40', remainMin: 68, dest: '뉴욕', gate: 'T2 252', location: '통물→T2 보세운송', count: 4 },
        { flightNo: 'OZ102', depTime: '15:55', remainMin: 83, dest: '도쿄', gate: 'T1 28', location: '통물센터 원패킹', count: 3 },
        { flightNo: '7C1301', depTime: '16:05', remainMin: 93, dest: '오사카', gate: 'T1 113', location: '통물→T1 상차 대기', count: 5 },
        { flightNo: 'TW213', depTime: '16:10', remainMin: 98, dest: '후쿠오카', gate: 'T1 120', location: '면장등록(통물)', count: 2 },
        { flightNo: 'KE657', depTime: '16:25', remainMin: 113, dest: '방콕', gate: 'T2 236', location: '통물→T2 보세운송', count: 6 },
        { flightNo: 'LJ201', depTime: '16:30', remainMin: 118, dest: '나리타', gate: 'T1 43', location: '점미래보세 Rack', count: 3 },
      ],
    },
    events: evMsgs.map(([tag, message], i) => ({ at: toIsoKst(asOfMs - i * 23_000), tag, message })),
    insight: opts.agents ? agentInsight(asOfMs) : {
      generatedAt: toIsoKst(asOfMs - 120_000), source: 'llm', model: 'claude-opus-5-5',
      headline: { title: `통물→T1 보세운송 체류 ${Math.round(byId.t2g1.avgDwellMin)}분 (SLA ${byId.t2g1.sla}분)`, clusterId: 't2g1' },
      summary: '원패킹(13) 적체분이 14시대에 일괄 면장확정되면서 인도장행 차량 대기가 누적되고 있습니다. T1 인도장 동으로 정체가 전이되는 중입니다.',
      causes: [
        { title: '보세운송 배차 간격 확대', detail: `통물→T1 20분 → 45분, 체류 ${Math.round(byId.t2g1.avgDwellMin)}분`, rank: 1, sharePct: 41 },
        { title: '원패킹 적체 후 일괄 면장확정', detail: '14시대 확정 건 평시 2.1배', rank: 2, sharePct: 27 },
        { title: 'T1 출발편 집중', detail: '14–16시 58편, 4주 평균 +31%', rank: 3, sharePct: 19 },
        { title: '세관 면장확정 대기', detail: '01→02 평균 38분', rank: 4, sharePct: 13 },
      ],
      actions: [
        { title: '통물→T1 보세운송 1회 추가 배차', expectedEffect: '예상 체류 68 → 41분' },
        { title: '원패킹 인력 2명 재배치', expectedEffect: '15:30 T1 인도장 동 정체 전이 차단' },
      ],
      cards: [
        { tone: 'jam', title: '정체 발생 약 20분 후 VOC 급증', metric: '19건 · 평시 4건', body: '통물→T1 체류가 SLA 140%를 넘긴 13:30 이후 20분 뒤부터 "상품 미도착" VOC가 늘었습니다. 체류가 10분 늘 때마다 VOC는 약 2.4건 증가합니다.' },
        { tone: 'warn', title: '인도장 동 VOC의 62%는 상류 지연 원인', metric: '24건', body: '"대기 줄·탑승 임박" VOC 빌을 추적하면 대부분 통물→T1 지연분입니다. 인도장 인력 증원보다 보세운송 추가 배차가 VOC 감소에 더 효과적입니다.' },
        { tone: 'info', title: '앱 상태 미갱신이 문의를 키움', metric: '문의 31%', body: '면장확정(02)·23 상태가 앱에서 "운송 중"으로만 보여 위치 문의가 몰립니다. 예상 도착 시각을 노출하면 문의성 VOC 감소가 예상됩니다.' },
      ],
      clusterNotes: {
        shop: '14시 대면 판매 피크로 판매 직후 Picking 대기가 소폭 늘었으나 SLA 이내입니다.',
        shopwh: '면장등록(01) 단계 체류가 평시 대비 +6분. 세관 면장확정 처리 대기 영향입니다.',
        tcenter: '원패킹(13) 체류 41~44분으로 SLA 2배. 14시대 면장등록 건이 평시 대비 2.1배 몰려 일괄 처리 중입니다.',
        t2g1: '배차 간격이 평시 20분에서 45분으로 늘어 면장확정(23) 빌이 상차 대기 중입니다. 1회 추가 배차 시 체류 68→41분 예상.',
        gT1E: '통물→T1 지연분 도착이 15시 전후 집중 예상. 접수·Rack 인력 1명 추가 권고.',
      },
    },
    forecast: ((f) => (opts.stale ? { ...f, gates: f.gates.map((g) => ({ ...g, stale: true })) } : f))(makeForecast(asOfMs, s)),
    settings: s,
    // 결정 #53: 설정 파일 경고 없음
    settingsWarnings: opts.warn ? ['sla.gT1E', 'onePack.minSample'] : [],
  };
}

/**
 * 데모 일일 요약 (실제 집계가 아니다). 서버의 `GET /api/summary` 응답 꼴을 손으로 채운 표본이다.
 * 13일: 하루 전체(기록 공백 15:10~15:50 40분, 06시 전 정체 포함) · 14일: 진행 중인 날(14:32까지, 09:00~09:30 공백 30분, 비교 구간이 적다)
 * · 12일: 정체 없는 날(예측 비교 기록 없음, 08:00에 첫 기록 + 11:00~14:50 공백 → 06시부터 350분 비어 있고 06 · 07 · 11 · 12 · 13시 VOC 빠짐).
 * gapMin · vocMissingHours는 결정 #51 · #49 기준(06시부터, 끝은 지난 날 24시 · 오늘은 지금)으로 손으로 셌다
 */
type SD = [ClusterId, number, number, [string, number, number] | null, [string, string][], number];
const SUMMARY_DEMO: Record<string, { rows: SD[]; headlines: [string, string][]; accuracy: [number, number | null, number | null, number | null] | null; gapMin: number; vocMissingHours: number }> = {
  '20261212': {
    rows: [
      ['shop', 0, 0, ['11:20', 9, 0.6], [], 4], ['shopwh', 20, 0, ['13:10', 34, 1.13], [], 2], ['tcenter', 0, 0, ['15:40', 21, 0.95], [], 3],
      ['s2g', 0, 0, ['10:30', 24, 0.69], [], 1], ['t2g1', 30, 0, ['16:10', 42, 1.2], [], 6], ['t2g2', 0, 0, ['16:30', 30, 0.86], [], 2],
      ['gT1E', 10, 0, ['17:00', 68, 1.13], [], 9], ['gT1W', 0, 0, ['12:40', 41, 0.68], [], 3], ['gCon', 0, 0, null, [], 0], ['gT2', 0, 0, ['18:20', 52, 0.87], [], 5],
    ],
    headlines: [],
    accuracy: null,
    // 06:00~08:00 120분 + 11:00~14:50 230분 = 350분 (예전 기준은 첫 기록 뒤 공백 230분만 셌다)
    gapMin: 350,
    // 구간 기록이 하나도 없는 시: 06 · 07 · 11 · 12 · 13시 (14시는 14:50 기록이 있음)
    vocMissingHours: 5,
  },
  '20261213': {
    rows: [
      ['shop', 10, 0, ['12:10', 11, 0.73], [], 7], ['shopwh', 40, 0, ['13:20', 37, 1.23], [], 5],
      ['tcenter', 80, 50, ['13:40', 38, 1.73], [['13:10', '14:00']], 14], ['s2g', 0, 0, ['14:10', 29, 0.83], [], 4],
      ['t2g1', 60, 130, ['14:30', 71, 2.03], [['13:40', '15:10'], ['16:20', '17:00']], 31], ['t2g2', 30, 0, ['15:20', 40, 1.14], [], 9],
      ['gT1E', 90, 110, ['14:50', 96, 1.6], [['14:10', '15:30'], ['17:00', '17:30']], 38], ['gT1W', 20, 0, ['15:10', 71, 1.18], [], 8],
      ['gCon', 0, 0, ['16:40', 49, 0.82], [], 5], ['gT2', 40, 20, ['05:40', 89, 1.48], [['05:30', '05:50']], 12],
    ],
    headlines: [
      ['13:22', '통합물류센터 원패킹 체류 38분 (SLA 22분)'],
      ['13:52', '통물→T1 보세운송 체류 58분 (SLA 35분)'],
      ['14:24', 'T1 인도장 동 대기 증가 · 통물→T1 정체 전이'],
      ['16:31', '통물→T1 보세운송 체류 52분 (SLA 35분)'],
      ['17:40', '주요 구간 정체 해소'],
    ],
    accuracy: [184, 0.12, 6 / 7, 0.75],
    // 15:10~15:50 = 40분 (10분 칸 단위. 예전 기준 표본값 42분을 새 기준에 맞춰 고침). 15시에는 15:00 · 15:50 기록이 있어 VOC 빠진 시 없음
    gapMin: 40,
    vocMissingHours: 0,
  },
  '20261214': {
    rows: [
      ['shop', 0, 0, ['11:40', 10, 0.67], [], 3], ['shopwh', 30, 0, ['13:30', 36, 1.2], [], 2], ['tcenter', 50, 20, ['13:20', 33, 1.5], [['13:10', '13:30']], 6],
      ['s2g', 0, 0, ['13:50', 31, 0.89], [], 2], ['t2g1', 30, 60, ['14:30', 67, 1.91], [['13:40', '14:40']], 19], ['t2g2', 20, 0, ['14:20', 40, 1.14], [], 7],
      ['gT1E', 40, 30, ['14:30', 78, 1.3], [['14:10', '14:40']], 24], ['gT1W', 0, 0, ['13:00', 53, 0.88], [], 5], ['gCon', 0, 0, ['12:20', 48, 0.8], [], 6], ['gT2', 10, 0, ['14:00', 67, 1.12], [], 11],
    ],
    headlines: [
      ['13:24', '통합물류센터 원패킹 체류 33분 (SLA 22분)'],
      ['14:30', '통물→T1 보세운송 체류 67분 (SLA 35분)'],
    ],
    accuracy: [8, 0.31, null, 0],
    // 진행 중인 날: 06:00~14:32 중 09:00~09:30 = 30분 (09시에는 09:30 · 09:40 · 09:50 기록이 있어 VOC 빠진 시 없음)
    gapMin: 30,
    vocMissingHours: 0,
  },
};

/** 데모 요약이 있는 날짜 (오래된 것부터) */
export const fixtureSummaryDays = (): string[] => Object.keys(SUMMARY_DEMO).sort();

/** 데모 일일 요약. date가 없으면 가장 최근 날짜, 표본에 없는 날짜면 null */
export function fixtureSummary(date?: string): DailySummary | null {
  const day = date ?? fixtureSummaryDays().at(-1)!;
  const d = SUMMARY_DEMO[day];
  if (!d) return null;
  const ymd = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
  const iso = (hm: string) => `${ymd}T${hm}:00+09:00`;
  const names = Object.fromEntries(CLUSTERS.map((c) => [c.id, c.name])) as Record<ClusterId, string>;
  const clusters = d.rows.map(([id, warnMin, jamMin, w, spans, vocTotal]) => ({
    id, name: names[id], warnMin, jamMin,
    worst: w ? { at: iso(w[0]), avgDwellMin: w[1], ratio: w[2] } : null,
    // 결정 #48 (서버 step 6): 표본에서는 worst가 없으면 '기록은 있으나 체류 빌 없음'으로 둔다
    worstNote: w ? null : ('no-dwell' as const),
    jamSpans: spans.map(([a, b]): [string, string] => [iso(a), iso(b)]),
    vocTotal,
    // 결정 #49: 표본은 모든 구간이 같은 시각에 기록되므로 구간별 빠진 시 = 전체 빠진 시
    vocMissingHours: d.vocMissingHours,
  }));
  return {
    date: day,
    clusters,
    // 서버에서는 요약을 만들 때 함께 계산해 주는 합계다 (표본이라 여기서 맞춰 넣는다)
    totals: {
      jamClusters: clusters.filter((c) => c.jamMin > 0).length,
      jamMin: clusters.reduce((n, c) => n + c.jamMin, 0),
      vocTotal: clusters.reduce((n, c) => n + c.vocTotal, 0),
      vocMissingHours: d.vocMissingHours,
    },
    headlines: d.headlines.map(([hm, text]) => ({ at: iso(hm), text })),
    accuracy: d.accuracy && {
      n: d.accuracy[0], nH1: d.accuracy[0], nH2: 0, minBuckets: 6,
      arrivalsWape: { h1: d.accuracy[1], h2: null }, jamPrecision: d.accuracy[2], jamRecall: d.accuracy[3],
      actualProxy: 'goods-dwell' as const, targetFromSettings: false,
      from: iso('00:00'), to: `${ymd}T23:59:59+09:00`, spanFrom: iso('06:00'), spanTo: iso('22:00'),
    },
    gapMin: d.gapMin,
  };
}
