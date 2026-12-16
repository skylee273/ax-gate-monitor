/**
 * aggregate() — 화면 계산 점검 결정(docs/explain/decisions-58.md) #3 · #6 · #7 · #17 · #19 · #21 · #22 · #23 · #56.
 * 모든 기대값은 아래 손으로 만든 빌 · VOC에서 손으로 계산한 값이다.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, formatDbTime, toIsoKst,
  type B00101HRow, type FlightRow, type SaleBillHeader, type Snapshot, type VocRow,
} from '@ax/shared';
import { aggregate, type Baseline, type BaselineVoc } from './aggregate.js';
import { computeProfile } from './profile.js';
import { BillStore } from './store.js';
import { mapVoc } from './voc.js';
import { vocFeedKey } from './vocKey.js';

const MIN = 60_000;
/** 2026-12-14 14:05 KST */
const NOW = Date.parse('2026-12-14T14:05:00+09:00');

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string, gate: SaleBillHeader['DLV_GATE_CD'], flight: string, dep: number | null): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(NOW - 400 * MIN, 14),
  DPTR_DTTM: dep === null ? null : formatDbTime(dep, 12), FLGT_NO: flight, DEST_NM: '뉴욕', DLV_GATE_CD: gate, BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
});
const vocRow = (no: string, t: number, over: Partial<VocRow>): VocRow => ({
  VOC_NO: no, RCPT_DTTM: formatDbTime(t, 14), CHNL_CD: 'APP', VOC_TYPE_CD: 'C', VOC_CONT: '', BILL_NO: null, FLGT_NO: null, ...over,
});
const flight = (no: string, schd: number, estm: number | null, stat: FlightRow['FLGT_STAT_CD']): FlightRow => ({
  FLGT_NO: no, DPTR_DT: formatDbTime(schd, 8), SCHD_DPTR_DTTM: formatDbTime(schd, 12), ESTM_DPTR_DTTM: estm === null ? null : formatDbTime(estm, 12),
  TMNL_CD: 'T1', BRDG_GATE_NO: 'T1 30', FLGT_STAT_CD: stat, DEST_NM: '뉴욕',
});

/**
 * 빌 (T1 인도장 동 gT1E SLA 60분, 통물→T1 t2g1 SLA 35분)
 * - G1: 인도장 접수(02/31) 30분째 → P13 gT1E, 체류 30
 * - G2: 인도장 접수 g2Min분째 → P13 gT1E (기본 90 → 평균 (30+90)/2 = 60, 비율 1.00)
 * - U1: 미인도(05/31) → P15 gT1E (진행 중이 아님)
 * - R1: 반입등록(06/52) → P16 gT1E (진행 중이 아님)
 * - C1: 반입확정(07/62) 30분 전 → P17 gT1E (최근 1시간 반입확정)
 * - D1: 20분 전 인도(04/41) → P14 gT1E
 * - D2: 20분 전 인도 → P14 gT1W (T1 인도장 서에는 인도 행만 있다)
 * - T1: 통물→T1(02/23) 28분째, KE081 (헤더 출국 NOW+60)
 * - T2: 통물→T1 10분째, OZ123 (헤더 출국 NOW+50)
 * - T3: 통물→T1 10분째, 7C101 (헤더 출국 NOW+40, 운항 정보 없음)
 *   → t2g1 평균 (28+10+10)/3 = 16분, 비율 16/35 = 0.457 → 0.46
 */
function buildStore(g2Min = 90) {
  const s = new BillStore();
  const put = (bill: string, gate: SaleBillHeader['DLV_GATE_CD'], fl: string, dep: number | null, rows: [number, string, string][]) => {
    for (const [minAgo, b, l] of rows) s.apply(row(bill, NOW - minAgo * MIN, b, l));
    s.applyHeader(header(bill, gate, fl, dep));
  };
  put('G1', 'T1E', 'LJ001', NOW + 300 * MIN, [[30, '02', '31']]);
  put('G2', 'T1E', 'LJ002', NOW + 300 * MIN, [[g2Min, '02', '31']]);
  put('U1', 'T1E', 'LJ003', NOW - 60 * MIN, [[300, '02', '31'], [120, '05', '31']]);
  put('R1', 'T1E', 'LJ004', NOW - 600 * MIN, [[300, '05', '31'], [100, '06', '52']]);
  put('C1', 'T1E', 'LJ005', NOW - 600 * MIN, [[300, '06', '52'], [30, '07', '62']]);
  put('D1', 'T1E', 'LJ006', NOW + 100 * MIN, [[100, '02', '31'], [20, '04', '41']]);
  put('D2', 'T1W', 'LJ007', NOW + 100 * MIN, [[100, '02', '31'], [20, '04', '41']]);
  put('T1', 'T1E', 'KE081', NOW + 60 * MIN, [[28, '02', '23']]);
  put('T2', 'T1E', 'OZ123', NOW + 50 * MIN, [[10, '02', '23']]);
  put('T3', 'T1E', '7C101', NOW + 40 * MIN, [[10, '02', '23']]);
  return s;
}

/**
 * 최근 1시간 VOC (14:05 기준 13:05 초과 ~ 14:05)
 * - V1 14:00 빌번호 G2 → gT1E (bill)
 * - V2 13:50 편명 KE081 → 같은 편 T1이 13:50에 t2g1 → t2g1 (편명 추정)
 * - V3 13:40 본문 "탑승동 … 대기 중" → gCon (본문 추정)
 * - V4 13:30 전화 · 여권번호가 든 본문, 단서 없음 → 미매핑
 * - V5 12:30 → 1시간 밖
 */
function buildVocs(store: BillStore) {
  const at = (hm: string) => Date.parse(`2026-12-14T${hm}:00+09:00`);
  const rows = [
    vocRow('V5', at('12:30'), { VOC_CONT: '감사합니다' }),
    vocRow('V4', at('13:30'), { VOC_CONT: '연락 부탁드려요 010-1234-5678, 여권 M12345678 입니다', CHNL_CD: 'CALL' }),
    vocRow('V3', at('13:40'), { VOC_CONT: '탑승동 인도장 줄이 너무 길어요, 20분째 대기 중', CHNL_CD: 'GATE' }),
    vocRow('V2', at('13:50'), { VOC_CONT: '언제 도착하나요', FLGT_NO: 'KE081' }),
    vocRow('V1', at('14:00'), { VOC_CONT: '물건이 어디 있나요', BILL_NO: 'G2' }),
  ];
  return rows.map((r) => mapVoc(r, store, () => 1));
}

/**
 * 평시 VOC (평시 하루 — 날짜는 하루 전으로 둔다. 시각만 본다)
 * 평시 창 13:05 초과 ~ 14:05:
 *  gT1E 13:06(bill) · 14:05(bill) = 2건 / 13:05(text)는 창 밖(시작 미포함) / 14:06(bill)은 창 밖
 *  t2g1 13:30(flight) = 1건, gCon 13:20(text) = 1건, 미매핑 13:59 = 1건, shop 12:00 창 밖
 *  → 합계 5건. 예전 방식(정시 14시대)이면 gT1E 14:05 · 14:06 = 2건 · 합계 2건이 나온다
 */
const BASE_VOCS: BaselineVoc[] = (() => {
  const at = (hm: string) => Date.parse(`2026-12-13T${hm}:00+09:00`);
  return [
    { t: at('12:00'), clusterId: 'shop', linkedBy: 'text' },
    { t: at('13:05'), clusterId: 'gT1E', linkedBy: 'text' },
    { t: at('13:06'), clusterId: 'gT1E', linkedBy: 'bill' },
    { t: at('13:20'), clusterId: 'gCon', linkedBy: 'text' },
    { t: at('13:30'), clusterId: 't2g1', linkedBy: 'flight' },
    { t: at('13:59'), clusterId: null, linkedBy: 'none' },
    { t: at('14:05'), clusterId: 'gT1E', linkedBy: 'bill' },
    { t: at('14:06'), clusterId: 'gT1E', linkedBy: 'bill' },
  ];
})();

function snap(over: { baseline?: Baseline; g2Min?: number; now?: number; flightsToday?: FlightRow[] | null; settingsWarnings?: string[] } = {}): Snapshot {
  const store = buildStore(over.g2Min);
  const now = over.now ?? NOW;
  return aggregate({
    store, vocs: buildVocs(store), liveProfile: computeProfile(store, NOW - 8 * 60 * MIN, now, DEFAULT_SETTINGS),
    baseline: over.baseline ?? { source: 'sim-normal', profile: null, vocs: BASE_VOCS },
    flightsToday: over.flightsToday ?? null,
    ...(over.settingsWarnings ? { settingsWarnings: over.settingsWarnings } : {}),
    settings: DEFAULT_SETTINGS, now, events: [], insight: null,
    collector: { lastPollAt: toIsoKst(now), lagSec: 0, stale: false, staleMin: 0, mode: 'mock', error: null, billsTracked: store.bills.size },
  });
}
const NONE: Baseline = { source: 'none', profile: null, vocs: [] };
const cl = (s: Snapshot, id: string) => s.clusters.find((c) => c.id === id)!;

describe('#53 설정 파일 경고', () => {
  it('스냅샷 settingsWarnings는 입력 경로 목록 그대로, 없으면 []', () => {
    expect(snap().settingsWarnings).toEqual([]);
    expect(snap({ settingsWarnings: ['gates.T1W.counters', 'oldThing'] }).settingsWarnings).toEqual(['gates.T1W.counters', 'oldThing']);
  });
});

describe('#6 처리 중 · 체류 빌에서 미인도 · 반입 제외', () => {
  it('kpi.inProcess는 진행 중 빌만 센다: G1 · G2 · T1 · T2 · T3 = 5 (U1 미인도 · R1 반입등록 제외)', () => {
    expect(snap().kpi.inProcess).toBe(5);
  });
  it('구간 count(체류 빌)는 P15 · P16 · P17 · P14를 빼고 센다: gT1E = G1 · G2 = 2', () => {
    const s = snap();
    expect(cl(s, 'gT1E').count).toBe(2);
    expect(cl(s, 't2g1').count).toBe(3);
    expect(cl(s, 'gT1W').count).toBe(0);
  });
  it('구간 행(rows)과 미인도 현황 패널은 그대로 센다', () => {
    const s = snap();
    const ids = cl(s, 'gT1E').rows.map((r) => r.processStateId).sort();
    expect(ids).toEqual(['P13', 'P14', 'P15', 'P16', 'P17']);
    expect(s.undelivered.total).toBe(1);
    expect(s.undelivered.returnRegistered).toBe(1);
  });
});

describe('#3 규칙 문구 (구간 분석 기본 문구)', () => {
  it('비율 1.00 (평균 60분, SLA 60분) → SLA 이내', () => {
    expect(cl(snap(), 'gT1E').note).toBe('평균 체류 60분으로 SLA 60분 이내입니다.');
  });
  it('비율 1.05 (G2 96분 → 평균 63분) → SLA를 조금 넘었지만 원활 범위', () => {
    const c = cl(snap({ g2Min: 96 }), 'gT1E');
    expect(c.level).toBe('ok');
    expect(c.note).toBe('평균 체류 63분으로 SLA를 조금 넘었지만 원활 범위입니다 (105%).');
  });
  it('행이 전부 종료 상태(인도 행만)이면 평균 체류를 낼 빌이 없다고 쓴다', () => {
    expect(cl(snap(), 'gT1W').note).toBe('평균 체류를 낼 빌이 없습니다 (인도 · 미인도 · 반입 빌만 있습니다).');
  });
  it('행이 하나도 없으면 체류 중인 빌이 없다', () => {
    expect(cl(snap(), 'gT2').note).toBe('현재 체류 중인 빌이 없습니다.');
  });
});

describe('#17 평시 VOC = 평시 하루의 같은 직전 60분 창', () => {
  it('14:05면 평시 13:05 초과 ~ 14:05 창으로 센다', () => {
    const s = snap();
    expect(s.voc.baseline1h).toBe(5);
    expect(cl(s, 'gT1E').voc.baseline).toBe(2);
    expect(cl(s, 't2g1').voc.baseline).toBe(1);
    expect(cl(s, 'gCon').voc.baseline).toBe(1);
    expect(cl(s, 'shop').voc.baseline).toBe(0);
  });
  it('vsBaselinePct = (4 ÷ 5 − 1) × 100 = −20', () => {
    const s = snap();
    expect(s.voc.total1h).toBe(4);
    expect(s.voc.vsBaselinePct).toBe(-20);
  });
  it('자정 직후(00:20)면 창이 전날 23:20 초과 ~ 00:20으로 넘어간다', () => {
    const now = Date.parse('2026-12-15T00:20:00+09:00');
    const at = (d: string, hm: string) => Date.parse(`2026-12-${d}T${hm}:00+09:00`);
    const vocs: BaselineVoc[] = [
      { t: at('13', '23:30'), clusterId: 'gT2', linkedBy: 'bill' }, // 창 안 (23:20 초과)
      { t: at('13', '00:10'), clusterId: 'gT2', linkedBy: 'bill' }, // 창 안
      { t: at('13', '23:10'), clusterId: 'gT2', linkedBy: 'bill' }, // 창 밖
      { t: at('13', '00:30'), clusterId: 'gT2', linkedBy: 'bill' }, // 창 밖
    ];
    const s = snap({ now, baseline: { source: 'sim-normal', profile: null, vocs } });
    expect(cl(s, 'gT2').voc.baseline).toBe(2);
  });
});

describe('#7 평시가 없으면 0 대신 null', () => {
  it('baseline.source = none → vsBaselinePct · stageCompare.baselineMin · 구간 voc.baseline이 null', () => {
    const s = snap({ baseline: NONE });
    expect(s.voc.vsBaselinePct).toBeNull();
    expect(s.delay.stageCompare.every((x) => x.baselineMin === null)).toBe(true);
    expect(s.clusters.every((c) => c.voc.baseline === null)).toBe(true);
    expect(s.voc.byCluster.every((c) => c.baseline === null)).toBe(true);
  });
  it('평시 프로필이 없으면 평시 있음 모드에서도 stageCompare.baselineMin은 null (0분처럼 보이지 않게)', () => {
    expect(snap().delay.stageCompare.map((x) => x.baselineMin)).toEqual([null, null, null, null]);
  });
});

describe('#19 VOC 표에서 0건 구간 빼기', () => {
  it('최근 1시간 0건이고 평시도 0인 구간은 뺀다: gT1E · t2g1 · gCon만 (건수 같으면 비율 큰 순)', () => {
    expect(snap().voc.byCluster.map((c) => c.clusterId)).toEqual(['gT1E', 't2g1', 'gCon']);
  });
  it('평시가 null이어도 0건 구간은 뺀다', () => {
    expect(snap({ baseline: NONE }).voc.byCluster.map((c) => c.clusterId)).toEqual(['gT1E', 't2g1', 'gCon']);
  });
  it('평시만 있는(최근 0건) 구간은 남긴다', () => {
    const vocs: BaselineVoc[] = [...BASE_VOCS, { t: Date.parse('2026-12-13T13:40:00+09:00'), clusterId: 'gT2', linkedBy: 'bill' }];
    const ids = snap({ baseline: { source: 'sim-normal', profile: null, vocs } }).voc.byCluster.map((c) => c.clusterId);
    expect(ids).toContain('gT2');
  });
});

describe('#21 상관 r은 빌 · 편명으로 연결된 VOC만', () => {
  it('mapVoc가 연결 방식을 구분한다 (bill · flight · text · none)', () => {
    const store = buildStore();
    const byId = Object.fromEntries(buildVocs(store).map((v) => [v.id, v.linkedBy]));
    expect(byId).toEqual({ V1: 'bill', V2: 'flight', V3: 'text', V4: 'none', V5: 'none' });
  });
  /*
   * x = 구간 비율: gT1E 1.00, t2g1 0.46, 나머지 8구간 0
   * y = 연결 VOC ÷ max(연결 평시, 0.5): gT1E 1/2 = 0.5, t2g1 1/1 = 1, gCon(본문 추정)은 빠져 0, 나머지 0
   * n=10, x̄=0.146, ȳ=0.15
   * Sxy = (0.5 + 0.46) − 10·0.146·0.15 = 0.741
   * Sxx = (1 + 0.2116) − 10·0.146² = 0.99844
   * Syy = (0.25 + 1) − 10·0.15² = 1.025
   * r = 0.741 / √(0.99844 · 1.025) = 0.741 / 1.01163 = 0.7325 → 0.73
   * (본문 추정 VOC까지 넣으면 gCon y = 1이 되어 r = 0.47)
   */
  it('손계산 r = 0.73', () => {
    expect(snap().voc.correlationR).toBe(0.73);
  });
  it('평시가 없으면 VOC 배수를 낼 수 없어 null', () => {
    expect(snap({ baseline: NONE }).voc.correlationR).toBeNull();
  });
});

describe('#22 출국 임박 리스크: 운항 정보의 변경 출발 · 결항 제외', () => {
  it('운항 정보가 없으면 헤더 출국 시각: 7C101 40분 · OZ123 50분 · KE081 60분', () => {
    const r = snap().departureRisk;
    expect(r.items.map((i) => [i.flightNo, i.remainMin])).toEqual([['7C101', 40], ['OZ123', 50], ['KE081', 60]]);
    expect(r.total).toBe(3);
  });
  it('KE081 변경 출발 NOW+100(15:45) · OZ123 결항 → 7C101 40분(헤더) · KE081 100분', () => {
    const flights = [
      flight('KE081', NOW + 60 * MIN, NOW + 100 * MIN, 'DLY'),
      flight('OZ123', NOW + 50 * MIN, null, 'CNL'),
    ];
    const r = snap({ flightsToday: flights }).departureRisk;
    expect(r.items.map((i) => [i.flightNo, i.remainMin, i.depTime])).toEqual([['7C101', 40, '14:45'], ['KE081', 100, '15:45']]);
    expect(r.total).toBe(2);
  });
  it('변경 출발이 창(120분) 밖으로 밀리면 뺀다', () => {
    const r = snap({ flightsToday: [flight('KE081', NOW + 60 * MIN, NOW + 130 * MIN, 'DLY')] }).departureRisk;
    expect(r.items.map((i) => i.flightNo)).toEqual(['7C101', 'OZ123']);
  });
});

describe('#23 VOC 피드 본문 가리기', () => {
  it('전화번호 · 여권번호 형태가 피드에 남지 않는다', () => {
    const feed = snap().voc.feed;
    const json = JSON.stringify(feed);
    expect(json).not.toContain('010-1234-5678');
    expect(json).not.toContain('M12345678');
    expect(feed.find((v) => v.id === vocFeedKey(Date.parse('2026-12-14T13:30:00+09:00'), 'V4'))!.text).toBe('연락 부탁드려요 [전화], 여권 [여권] 입니다');
  });
  it('피드 id는 원본 VOC_NO가 아니라 해시 키 (V1~V5가 그대로 나가지 않는다)', () => {
    const ids = snap().voc.feed.map((v) => v.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(/^v[0-9a-f]{12}$/);
    expect(JSON.stringify(ids)).not.toMatch(/"V\d"/);
  });
  it('피드에 서버 내부 값(t · linkedBy)을 싣지 않는다', () => {
    for (const v of snap().voc.feed) {
      expect(v).not.toHaveProperty('t');
      expect(v).not.toHaveProperty('linkedBy');
    }
  });
});

describe('#56 서버가 판단한 오늘', () => {
  it('today = now의 KST 날짜 (YYYYMMDD)', () => {
    expect(snap().today).toBe('20261214');
  });
  it('자정 직후(KST 00:20, UTC로는 전날 15:20)에도 KST 날짜', () => {
    expect(snap({ now: Date.parse('2026-12-15T00:20:00+09:00') }).today).toBe('20261215');
  });
});
