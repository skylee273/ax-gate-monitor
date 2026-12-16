/**
 * 데모 스냅샷 진행 (순수 함수). 목업 · ?fixture 화면에서 FIXTURE_TICK_MS마다 수집이 새로 온 것처럼 숫자 · 등급 · 히트맵 현재 칸 · VOC 피드(새 글)와 VOC 집계를 조금씩 바꿔
 * 바뀐 칸 하이라이트 · 숫자 굴리기를 볼 수 있게 한다. 무작위 없이 회차(tick)만으로 정해진다. 실제 집계가 아니다.
 * 회차마다 원본(tick 0)에서 다시 계산하므로 오래 켜 두어도 값이 한쪽으로 흘러가지 않는다.
 */
import { levelOf, toIsoKst, type ClusterId, type Settings, type Snapshot, type VocItem } from '@ax/shared';

export const FIXTURE_TICK_MS = 5000;
/** 체류 빌 증감표: (회차 + 구간 순번) % 6 */
const COUNT_DELTA = [0, 3, -2, 4, -1, 2];
/** 히트맵 현재 시각 칸 배율: (회차 + 행 순번) % 6 — 칸 하이라이트 · 색 전환을 볼 수 있게 */
const HEAT_FACTOR = [1, 1.15, 0.9, 1.25, 0.95, 1.1];
/** 1시간 인도 증감: 회차 % 4 */
const DELIVERED_DELTA = [0, 2, 5, 3];
/** 피드에 남기는 최대 건수 (서버 피드와 같음) */
const FEED_MAX = 20;
/**
 * 데모 VOC (가린 문장만 — 이름 · 연락처 · 번호는 [이름] · [전화] · ****로). 실제 VOC가 아니다.
 * [구간, 채널, 유형, 본문, 매핑, 신뢰도, 키워드]
 */
const DEMO_VOC: [ClusterId, VocItem['channel'], VocItem['sentiment'], string, VocItem['matchedBy'], number, string[]][] = [
  ['gT1E', '인도장 현장', '부정', '동편 인도장 줄이 길어서 20분째 대기 중이에요', 'inferred', 0.66, ['대기 줄']],
  ['t2g1', '앱 리뷰', '부정', '앱에 계속 "운송 중"으로만 나와요. [이름] 고객 주문 확인 부탁드립니다', 'bill', 1, ['운송 중 표시']],
  ['gCon', '챗봇', '문의', '탑승동 인도장 운영 시간이 어떻게 되나요?', 'inferred', 0.61, ['운영 시간']],
  ['tcenter', '콜센터', '부정', '출고 준비 상태에서 바뀌지 않아요. 연락처 [전화] 로 회신 부탁드려요', 'bill', 1, ['출고 지연']],
  ['gT1W', '인도장 현장', '문의', '서편 인도장 번호표는 어디서 뽑나요?', 'inferred', 0.7, ['번호표']],
  ['gT2', '앱 리뷰', '긍정', 'T2 인도장은 금방 받았어요. 안내가 친절했습니다', 'inferred', 0.55, []],
  ['t2g1', '콜센터', '부정', '탑승 시간이 다가오는데 상품이 아직 안 왔어요', 'inferred', 0.78, ['상품 미도착', '탑승 시간']],
];
/** 회차마다 새로 붙는 VOC 건수: 회차 % 4 = 3이면 2건(함께 등장), 아니면 1건 */
const vocPerTick = (tick: number) => (tick % 4 === 3 ? 2 : 1);

/** VOC 집계 창(최근 1시간)에 드는 회차 수: 60분 ÷ 5초 = 720 */
const VOC_WINDOW_TICKS = (60 * 60 * 1000) / FIXTURE_TICK_MS;

/**
 * 1~tick회차에 붙은 데모 VOC, 맨 위가 가장 최근. 앞 회차의 글은 같은 id(F순번) · 같은 내용.
 * recent = 그중 최근 1시간 창(tick − 720 < 회차)에 든 글 — 집계(건수 · 연결 방식 · 구간별)를 맞추는 데 쓴다
 */
function demoFeed(base: Snapshot, tick: number): { feed: VocItem[]; recent: VocItem[] } {
  const out: VocItem[] = [];
  const recent: VocItem[] = [];
  let seq = 0;
  for (let t = 1; t <= tick; t++) {
    const at = toIsoKst(Date.parse(base.asOf) + t * FIXTURE_TICK_MS);
    for (let k = 0; k < vocPerTick(t); k++, seq++) {
      const [clusterId, channel, sentiment, text, matchedBy, confidence, keywords] = DEMO_VOC[seq % DEMO_VOC.length];
      const item: VocItem = { id: `F${seq}`, at, channel, sentiment, text, billNo: matchedBy === 'bill' ? '****' : null, clusterId, matchedBy, confidence, keywords };
      // 피드는 20건만 보이므로 오래된 글은 담지 않는다 (집계에는 창 안의 글을 모두 센다)
      if (t > tick - FEED_MAX) out.push(item);
      if (t > tick - VOC_WINDOW_TICKS) recent.push(item);
    }
  }
  return { feed: out.reverse(), recent };
}

/**
 * VOC 집계를 붙은 글과 맞춘다 (step 8-7): 최근 1시간 건수 · 평시 대비 % · 연결 방식 · 구간별 건수(+ 지도 마커 VOC) ·
 * 주의 · 정체 구간 연관 %(지금 등급 기준). 원본 데모는 구간별 합 = 연결 방식 합 = 전체(85건)라 더해도 맞는다.
 * 상관 r · 시차 그림은 그대로 둔다 (데모).
 */
function addVoc(voc: Snapshot['voc'], clusters: Snapshot['clusters'], recent: VocItem[]): { voc: Snapshot['voc']; clusters: Snapshot['clusters'] } {
  if (recent.length === 0) return { voc, clusters };
  const byId = new Map<string, number>();
  const mapping = { ...voc.mapping };
  for (const v of recent) {
    mapping[v.matchedBy] += 1;
    if (v.clusterId) byId.set(v.clusterId, (byId.get(v.clusterId) ?? 0) + 1);
  }
  const total1h = voc.total1h + recent.length;
  const nextClusters = clusters.map((c) => (byId.has(c.id) ? { ...c, voc: { ...c.voc, count1h: c.voc.count1h + byId.get(c.id)! } } : c));
  const lv = new Map(nextClusters.map((c) => [c.id, c]));
  const byCluster = voc.byCluster.map((b) => {
    const c = lv.get(b.clusterId);
    return { ...b, count: b.count + (byId.get(b.clusterId) ?? 0), ...(c ? { ratio: c.ratio, level: c.level } : {}) };
  });
  const congested = byCluster.filter((b) => b.level === 'warn' || b.level === 'jam').reduce((a, b) => a + b.count, 0);
  return {
    clusters: nextClusters,
    voc: {
      ...voc,
      total1h,
      vsBaselinePct: voc.baseline1h > 0 ? Math.round((total1h / voc.baseline1h - 1) * 100) : voc.vsBaselinePct,
      congestedSharePct: total1h > 0 ? Math.round((congested / total1h) * 100) : voc.congestedSharePct,
      byCluster,
      mapping,
    },
  };
}

/** 등급이 원활 → 주의 → 정체 → 주의 → 원활로 도는 구간 */
export const LEVEL_CYCLE_ID: ClusterId = 'gT1W';

/** 회차 % 4에 따른 등급 순환 구간의 비율. 0은 원래 값, 경계는 설정에서 */
function cycleRatio(phase: number, base: number, t: Settings['thresholds']): number {
  if (phase === 0) return base;
  const mid = (t.warn + t.jam) / 2;
  return phase === 2 ? t.jam + 0.15 : mid;
}

export function advanceFixture(base: Snapshot, tick: number, settings: Settings = base.settings): Snapshot {
  if (tick <= 0) return base;
  const shift = tick * FIXTURE_TICK_MS;
  const iso = (s: string) => toIsoKst(Date.parse(s) + shift);
  const stageDelta = new Map<number, number>();
  let total = 0;

  const clusters = base.clusters.map((c, i) => {
    const d = COUNT_DELTA[(tick + i) % COUNT_DELTA.length];
    total += d;
    stageDelta.set(c.stage, (stageDelta.get(c.stage) ?? 0) + d);
    // 첫 체류 행에 증감을 얹어 행 합과 구간 체류 빌이 맞게 둔다
    const first = c.rows.findIndex((r) => r.avgDwellMin != null);
    let rows = c.rows.map((r, k) => (k === first ? { ...r, count: r.count + d } : r));
    let next = { ...c, count: c.count + d, rows };
    if (c.id === LEVEL_CYCLE_ID) {
      const ratio = cycleRatio(tick % 4, c.ratio, settings.thresholds);
      const k = c.ratio ? ratio / c.ratio : 1;
      rows = rows.map((r) => (r.avgDwellMin == null ? r : { ...r, avgDwellMin: r.avgDwellMin * k, level: levelOf((r.avgDwellMin * k) / c.sla, settings.thresholds) }));
      next = { ...next, rows, ratio, avgDwellMin: ratio * c.sla, level: levelOf(ratio, settings.thresholds) };
    }
    return next;
  });

  const ci = base.heatmap.hours.indexOf(base.heatmap.currentHour);
  const heatmap = {
    ...base.heatmap,
    rows: base.heatmap.rows.map((r, j) => ({
      ...r,
      cells: r.cells.map((v, i) => (i === ci && v != null ? v * HEAT_FACTOR[(tick + j) % HEAT_FACTOR.length] : v)),
    })),
  };

  const demo = demoFeed(base, tick);
  const withVoc = addVoc(base.voc, clusters, demo.recent);

  return {
    ...base,
    settings,
    heatmap,
    asOf: iso(base.asOf),
    collector: { ...base.collector, lastPollAt: base.collector.lastPollAt && iso(base.collector.lastPollAt) },
    kpi: { ...base.kpi, inProcess: base.kpi.inProcess + total, delivered1h: base.kpi.delivered1h + DELIVERED_DELTA[tick % DELIVERED_DELTA.length] },
    clusters: withVoc.clusters,
    stages: base.stages.map((s) => ({ ...s, count: s.count + (stageDelta.get(s.stage) ?? 0) })),
    // 새 글이 피드 맨 위에 붙고, 집계(건수 · 평시 대비 · 연결 방식 · 구간별 · 연관 %)도 같은 글만큼 늘어난다 (상관 r은 그대로 — 데모)
    voc: { ...withVoc.voc, feed: [...demo.feed, ...base.voc.feed].slice(0, FEED_MAX) },
  };
}
