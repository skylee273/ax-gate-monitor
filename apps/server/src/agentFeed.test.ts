import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, toIsoKst,
  type B00101HRow, type Forecast, type SaleBillHeader, type Settings, type Snapshot, type VocRow,
} from '@ax/shared';
import { baselineRatiosAt, buildAgentFeed, type AgentFeedVoc } from './agentFeed.js';
import { aggregate } from './aggregate.js';
import { computeProfile, type Profile } from './profile.js';
import { computeSignals } from './signals.js';
import { BillStore } from './store.js';
import { mapVoc, VOC_TYPE_CD_BY_SENTIMENT } from './voc.js';

const MIN = 60_000;
const NOW = Date.parse('2026-12-14T15:20:00+09:00');
/** 실제 빌번호 꼴 (영문 1자 + 숫자 12자) */
const BILLS = ['B261214000101', 'B261214000102', 'B261214000103'];

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(NOW - 200 * MIN, 14), DPTR_DTTM: formatDbTime(NOW + 100 * MIN, 12),
  FLGT_NO: 'KE081', DEST_NM: '뉴욕', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
});
const vocRow = (no: string, minAgo: number, over: Partial<VocRow>): VocRow => ({
  VOC_NO: no, RCPT_DTTM: formatDbTime(NOW - minAgo * MIN, 14), CHNL_CD: 'APP', VOC_TYPE_CD: 'C', VOC_CONT: '', BILL_NO: null, FLGT_NO: null, ...over,
});

/** 손으로 만든 예측 (값은 그대로 옮겨지는지만 본다) */
const FORECAST: Forecast = {
  generatedAt: toIsoKst(NOW), estimated: true, bucketMin: 30, horizonMin: 180, targetWaitMin: 10, leadSource: 'default',
  tomorrow: null, flightsMissing: true, arrivalBasis: { unknownGate: 2, fallbackUsed: 1 }, caveats: ['운항 정보를 받지 못해 헤더의 출국 시각만 썼습니다'], accuracy: null,
  gates: [{
    gate: 'T1E', clusterId: 'gT1E', counters: 6, perCounterPerHour: 40, backlogNow: 3, counterQueueNow: 1, waitingGoodsNow: 2,
    today: [{ start: toIsoKst(NOW), arrivals: 1.5, pickups: 2.5, backlog: 0, waitMin: 0, requiredCounters: 1, level: 'ok' }],
    peak: null, drivers: [{ flightNo: 'KE081', depTime: toIsoKst(NOW + 100 * MIN), delayed: false, count: 3 }], tomorrow: [],
  }],
};

/**
 * 빌 3건이 T1 인도장 동(gT1E, SLA 60분)에 90분째 있다 → 평균 체류 90분, 비율 90 ÷ 60 = 1.5 > 1.4 → 정체(jam).
 * VOC 4건: 20분 전(전화 · 이름 · 빌번호가 든 본문), 50분 전(칭찬), 119분 전, 121분 전.
 */
function fixture(over: { settings?: Settings; collector?: Partial<Snapshot['collector']>; forecast?: Forecast | null } = {}) {
  const settings = over.settings ?? DEFAULT_SETTINGS;
  const store = new BillStore();
  for (const b of BILLS) {
    store.apply(row(b, NOW - 150 * MIN, '02', '23'));
    store.apply(row(b, NOW - 90 * MIN, '02', '31'));
    store.applyHeader(header(b));
  }
  const rows: VocRow[] = [
    vocRow('VOC-99000121', 121, { VOC_CONT: '서편 인도장 위치를 못 찾겠어요', CHNL_CD: 'BOT', VOC_TYPE_CD: 'Q' }),
    vocRow('VOC-99000119', 119, { VOC_CONT: '탑승동 인도장 줄이 너무 길어요', CHNL_CD: 'GATE' }),
    vocRow('VOC-99000050', 50, { VOC_CONT: '동편 직원분이 친절했어요', VOC_TYPE_CD: 'P' }),
    vocRow('VOC-99000020', 20, {
      VOC_CONT: `홍길동 고객입니다. 동편 인도장 줄이 40분째예요. 주문번호 ${BILLS[0]} 확인하고 010-1234-5678로 연락 주세요.`,
      CHNL_CD: 'CALL', BILL_NO: BILLS[0], FLGT_NO: 'KE081',
    }),
  ];
  const mapped = rows.map((r) => mapVoc(r, store, () => 1));
  const snapshot = aggregate({
    store, vocs: mapped, liveProfile: computeProfile(store, NOW - 8 * 60 * MIN, NOW, settings),
    baseline: { source: 'none', profile: null, vocs: [] }, settings, now: NOW, events: [], insight: null,
    collector: { lastPollAt: toIsoKst(NOW - 20_000), lagSec: 20, stale: false, staleMin: 0, mode: 'gateway', error: null, billsTracked: store.bills.size, ...over.collector },
  });
  snapshot.asOf = toIsoKst(NOW);
  snapshot.forecast = over.forecast === undefined ? FORECAST : over.forecast;
  const vocs: AgentFeedVoc[] = mapped.map((v) => ({ t: v.t, channel: v.channel, type: VOC_TYPE_CD_BY_SENTIMENT[v.sentiment], text: v.text }));
  return { snapshot, signals: computeSignals(store, null, NOW), vocs, now: NOW, windowMin: 120 };
}

describe('buildAgentFeed — 개인정보', () => {
  it('전화번호 · 이름이 든 VOC 본문이 원문으로 남지 않는다', () => {
    const feed = buildAgentFeed(fixture());
    const json = JSON.stringify(feed);
    expect(json).not.toContain('010-1234-5678');
    expect(json).not.toContain('홍길동');
    const last = feed.voc[feed.voc.length - 1];
    expect(last.text).toBe('[이름] 고객입니다. 동편 인도장 줄이 40분째예요. 주문번호 [번호] 확인하고 [전화]로 연락 주세요.');
  });

  it('응답을 JSON 문자열로 만들었을 때 입력 빌번호와 VOC 번호가 어디에도 없다', () => {
    const json = JSON.stringify(buildAgentFeed(fixture()));
    for (const b of BILLS) expect(json).not.toContain(b);
    expect(json).not.toContain('VOC-99000');
    expect(json).not.toContain('billNo');
  });

  it('voc 항목에는 seq · receivedAt · channel · type · text만 있고, 구간에는 VOC 키워드가 없다', () => {
    const feed = buildAgentFeed(fixture());
    for (const v of feed.voc) expect(Object.keys(v).sort()).toEqual(['channel', 'receivedAt', 'seq', 'text', 'type']);
    for (const c of feed.congestion.clusters) expect(Object.keys(c.voc).sort()).toEqual(['baseline', 'count1h']);
    expect(JSON.stringify(feed.congestion)).not.toContain('keywords');
  });
});

describe('buildAgentFeed — VOC 범위', () => {
  it('windowMin 밖의 VOC가 빠지고, 시간순으로 1부터 순번을 붙인다', () => {
    const feed = buildAgentFeed(fixture());
    // 121분 전은 빠지고 119 · 50 · 20분 전 3건이 남는다
    expect(feed.voc.map((v) => [v.seq, v.receivedAt])).toEqual([
      [1, toIsoKst(NOW - 119 * MIN)], [2, toIsoKst(NOW - 50 * MIN)], [3, toIsoKst(NOW - 20 * MIN)],
    ]);
    expect(buildAgentFeed({ ...fixture(), windowMin: 30 }).voc.map((v) => v.seq)).toEqual([1]);
    expect(buildAgentFeed({ ...fixture(), windowMin: 121 }).voc).toHaveLength(3); // 정확히 121분 전은 경계 밖 (now − window 초과만)
    expect(buildAgentFeed({ ...fixture(), windowMin: 122 }).voc).toHaveLength(4);
  });

  it('입력 순서가 뒤섞여 있어도 시간순이고, 기준 시각 뒤의 VOC는 넣지 않는다', () => {
    const f = fixture();
    const future: AgentFeedVoc = { t: NOW + MIN, channel: '챗봇', type: 'Q', text: '나중 것' };
    const feed = buildAgentFeed({ ...f, vocs: [future, ...[...f.vocs].reverse()] });
    expect(feed.voc.map((v) => v.receivedAt)).toEqual([toIsoKst(NOW - 119 * MIN), toIsoKst(NOW - 50 * MIN), toIsoKst(NOW - 20 * MIN)]);
  });

  it('채널은 이름, 접수 분류(type)는 원본 코드(C · Q · P)로 낸다', () => {
    const feed = buildAgentFeed(fixture());
    expect(feed.voc.map((v) => [v.channel, v.type])).toEqual([['인도장 현장', 'C'], ['앱 리뷰', 'P'], ['콜센터', 'C']]);
  });
});

describe('buildAgentFeed — 스냅샷 값을 그대로 옮긴다', () => {
  it('구간 등급 · 비율이 스냅샷과 같다 (90분 ÷ SLA 60분 = 1.5 → 정체)', () => {
    const f = fixture();
    const feed = buildAgentFeed(f);
    const g = feed.congestion.clusters.find((c) => c.id === 'gT1E')!;
    expect(g).toMatchObject({ name: 'T1 인도장 동', stage: 3, count: 3, avgDwellMin: 90, sla: 60, ratio: 1.5, level: 'jam' });
    for (const c of f.snapshot.clusters) {
      const out = feed.congestion.clusters.find((x) => x.id === c.id)!;
      expect([out.level, out.ratio, out.count, out.avgDwellMin, out.sla]).toEqual([c.level, c.ratio, c.count, c.avgDwellMin, c.sla]);
      expect(out.trend).toEqual(c.trend);
      expect(out.voc).toEqual({ count1h: c.voc.count1h, baseline: c.voc.baseline });
    }
    expect(feed.congestion.clusters).toHaveLength(10);
    expect(feed.congestion.stages).toEqual(f.snapshot.stages);
    expect(feed.congestion.departureRiskTotal).toBe(f.snapshot.departureRisk.total);
  });

  it('기준 시각 · 설정값 · 구간 목록은 스냅샷에서 온다', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, thresholds: { warn: 1.2, jam: 1.6 }, targetWaitMin: 7, vocBadgeMin: 3, vocSpikeRatio: 4 };
    const feed = buildAgentFeed(fixture({ settings }));
    expect(feed.asOf).toBe('2026-12-14T15:20:00+09:00');
    expect(feed.context).toMatchObject({ thresholds: { warn: 1.2, jam: 1.6 }, targetWaitMin: 7, vocBadgeMin: 3, vocSpikeRatio: 4 });
    expect(feed.context.clusters).toHaveLength(10);
    expect(feed.context.clusters.find((c) => c.id === 'gT1E')).toEqual({ id: 'gT1E', name: 'T1 인도장 동', stage: 3, sla: 60 });
    // 경계가 1.6으로 올라가면 1.5는 주의다 — 서버가 판정한 등급을 그대로 낸다
    expect(feed.congestion.clusters.find((c) => c.id === 'gT1E')!.level).toBe('warn');
  });

  it('빌 요약은 단계 · 구간별 건수만 담는다', () => {
    const feed = buildAgentFeed(fixture());
    expect(feed.billsSummary.stages).toEqual([
      { stage: 0, name: '주문', count: 0 }, { stage: 1, name: '창고작업', count: 0 }, { stage: 2, name: '보세운송신고', count: 0 },
      { stage: 3, name: '인도장 대기', count: 3 }, { stage: 4, name: '수령', count: 0 },
    ]);
    expect(feed.billsSummary.clusters.find((c) => c.id === 'gT1E')).toEqual({ id: 'gT1E', count: 3 });
    expect(feed.billsSummary.clusters).toHaveLength(10);
  });

  it('원인 신호와 예측은 받은 값을 그대로 낸다 (예측은 추정 표시 · 근거 · 한계 포함)', () => {
    const f = fixture();
    const feed = buildAgentFeed(f);
    expect(feed.signals).toEqual(f.signals);
    expect(feed.forecast).toEqual(FORECAST);
    expect(feed.forecast).toMatchObject({ estimated: true, arrivalBasis: { unknownGate: 2, fallbackUsed: 1 } });
    expect(feed.forecast!.caveats).toHaveLength(1);
  });

  it('예측이 없으면 forecast는 null이다', () => {
    expect(buildAgentFeed(fixture({ forecast: null })).forecast).toBeNull();
  });
});

describe('buildAgentFeed — 수집 지연', () => {
  it('직전 수집이 실패했거나 스냅샷이 수집 이상(collector.stale)이면 stale이다', () => {
    expect(buildAgentFeed(fixture()).stale).toBe(false);
    // 기준(수집 주기의 3배)은 health.ts 한 곳에서 판정한다. 여기서는 그 결과만 옮긴다
    expect(buildAgentFeed(fixture({ collector: { lagSec: 170, staleMin: 2 } })).stale).toBe(false);
    expect(buildAgentFeed(fixture({ collector: { lagSec: 240, stale: true, staleMin: 4 } })).stale).toBe(true);
    expect(buildAgentFeed(fixture({ collector: { error: 'Gateway 503' } })).stale).toBe(true);
  });
});

describe('평시 비율 (baselineRatio)', () => {
  it('평시 값이 없으면 모든 구간이 null이다 (0으로 채우지 않는다)', () => {
    const feed = buildAgentFeed(fixture());
    expect(feed.congestion.clusters.every((c) => c.baselineRatio === null)).toBe(true);
    expect(baselineRatiosAt(null, NOW)).toEqual({});
  });

  it('평시 프로필에서 기준 시각과 같은 시간대의 구간 평균 비율을 꺼낸다', () => {
    // 15시대(KST) gT1E: 표본 4개의 비율 합 3.0 → 평균 0.75. t2g1: 표본 3개, 합 1.0 → 0.333… → 0.33
    const acc = (ratioSum: number, n: number) => ({ sum: 0, ratioSum, n, samples: 6 });
    const hour = (entries: [string, ReturnType<typeof acc>][]) =>
      ({ byState: new Map(), byStage: new Map(), byCluster: new Map(entries), entries: new Map() }) as unknown as Profile extends Map<number, infer H> ? H : never;
    const profile: Profile = new Map([
      [14, hour([['gT1E', acc(8, 4)]])],
      [15, hour([['gT1E', acc(3, 4)], ['t2g1', acc(1, 3)], ['gT2', acc(0, 0)]])],
    ]);
    const ratios = baselineRatiosAt(profile, NOW);
    expect(ratios).toEqual({ gT1E: 0.75, t2g1: 0.33 });
    const feed = buildAgentFeed({ ...fixture(), baselineRatio: ratios });
    expect(feed.congestion.clusters.find((c) => c.id === 'gT1E')!.baselineRatio).toBe(0.75);
    expect(feed.congestion.clusters.find((c) => c.id === 't2g1')!.baselineRatio).toBe(0.33);
    expect(feed.congestion.clusters.find((c) => c.id === 'gT2')!.baselineRatio).toBeNull();
  });
});
