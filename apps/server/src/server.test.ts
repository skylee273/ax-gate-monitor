import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDbTime, type B00101HRow, type OnePackAnalysis, type SaleBillHeader, type VocRow } from '@ax/shared';
import type { HistoryRecord } from './history.js';
import { analyzeOnePack } from './onepack/analysis.js';
import { ONEPACK_RANGE_MAX_DAYS, registerOnePackRoutes } from './onepack/routes.js';
import type { SplitInfo } from './onepack/split.js';
import { computeSignals } from './signals.js';
import { BillStore, current, segmentAt } from './store.js';
import { extractKeywords, mapVoc } from './voc.js';

const T0 = Date.parse('2026-12-14T13:00:00+09:00');
const MIN = 60_000;
const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string, gate: SaleBillHeader['DLV_GATE_CD'], flight = 'KE081'): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '3', SALE_DTTM: formatDbTime(T0, 14), DPTR_DTTM: formatDbTime(T0 + 300 * MIN, 12),
  FLGT_NO: flight, DEST_NM: '뉴욕', DLV_GATE_CD: gate, BRDG_GATE_NO: 'T1 30', DLV_CUST_NO: null,
});

describe('BillStore', () => {
  it('이력을 구간으로 바꾸고 판매형태·처리상태·도면 구간을 판정한다', () => {
    const s = new BillStore();
    s.apply(row('B1', T0, '00', '02'));
    s.apply(row('B1', T0 + 5 * MIN, '00', '02')); // 판매 → Picking (같은 조합 연속)
    s.apply(row('B1', T0 + 15 * MIN, '00', '12'));
    s.apply(row('B1', T0 + 25 * MIN, '00', '12')); // 검수 → Rack(통물)
    const b = s.bills.get('B1')!;
    expect(b.saleType).toBe('전시통물');
    expect(b.segments.map((x) => x.stateId)).toEqual(['P01', 'P02', 'P03', 'P09']);
    expect(current(b).cluster).toBe('tcenter');
  });

  it('중복·역순 행은 무시한다 (키셋 재조회 중첩)', () => {
    const s = new BillStore();
    s.apply(row('B1', T0, '00', '02'));
    s.apply(row('B1', T0 + 10 * MIN, '00', '02'));
    s.apply(row('B1', T0 + 10 * MIN, '00', '02'));
    s.apply(row('B1', T0 + 5 * MIN, '00', '12'));
    expect(s.bills.get('B1')!.segments).toHaveLength(2);
  });

  it('헤더를 늦게 받아도 인도장 기준으로 구간을 다시 계산한다', () => {
    const s = new BillStore();
    s.apply(row('B2', T0, '02', '23'));
    expect(current(s.bills.get('B2')!).cluster).toBeNull();
    s.applyHeader(header('B2', 'T2'));
    expect(current(s.bills.get('B2')!).cluster).toBe('t2g2');
    expect(segmentAt(s.bills.get('B2')!, T0 + MIN)?.stateId).toBe('P12');
  });
});

describe('VOC 매핑', () => {
  const store = new BillStore();
  store.apply(row('B3', T0, '02', '23'));
  store.applyHeader(header('B3', 'T1E', 'OZ123'));
  const voc = (over: Partial<VocRow>): VocRow => ({
    VOC_NO: 'V1', RCPT_DTTM: formatDbTime(T0 + 20 * MIN, 14), CHNL_CD: 'APP', VOC_TYPE_CD: 'C', VOC_CONT: '', BILL_NO: null, FLGT_NO: null, ...over,
  });

  it('빌번호가 있으면 접수 시각의 빌 위치로 확정 매핑', () => {
    const v = mapVoc(voc({ BILL_NO: 'B3', VOC_CONT: '언제 와요' }), store, () => 1);
    expect(v).toMatchObject({ clusterId: 't2g1', matchedBy: 'bill', confidence: 1 });
  });
  it('편명이 있으면 같은 편 빌의 위치로 추정', () => {
    const v = mapVoc(voc({ FLGT_NO: 'OZ123', VOC_CONT: '문의' }), store, () => 1);
    expect(v.matchedBy).toBe('inferred');
    expect(v.clusterId).toBe('t2g1');
  });
  it('본문 단서: 인도장 + 대기 줄 → 해당 인도장', () => {
    const v = mapVoc(voc({ VOC_CONT: '탑승동 인도장 줄이 너무 길어요, 20분째 대기 중' }), store, () => 1);
    expect(v).toMatchObject({ clusterId: 'gCon', matchedBy: 'inferred' });
    expect(v.keywords).toContain('대기 줄');
  });
  it('본문 단서: 상품 미도착 + T2 → 통물→T2', () => {
    expect(mapVoc(voc({ VOC_CONT: 'T2 인도장 왔는데 상품이 아직 안 왔대요' }), store, () => 1).clusterId).toBe('t2g2');
  });
  it('단서가 없으면 미매핑', () => {
    expect(mapVoc(voc({ VOC_CONT: '감사합니다' }), store, () => 1).matchedBy).toBe('none');
  });
  it('키워드 추출', () => {
    expect(extractKeywords('주문 상태가 1시간째 "출고 준비"에서 안 바뀌어요')).toEqual(expect.arrayContaining(['출고 지연', '배송 상태 조회']));
  });
});

describe('배차 간격 추정', () => {
  it('인도장 도착 묶음 간격으로 배차 간격을 추정한다', () => {
    const s = new BillStore();
    let n = 0;
    // 45분마다 차량 1대, 1회 10건 도착 (도착 편차 0~2분)
    for (let k = 0; k < 4; k++) {
      for (let i = 0; i < 10; i++) {
        const bill = `B${n++}`;
        const enter = T0 + k * 45 * MIN - 30 * MIN + i * MIN;
        s.apply(row(bill, enter, '02', '23'));
        s.apply(row(bill, T0 + k * 45 * MIN + (i % 3) * 40_000, '02', '31'));
        s.applyHeader(header(bill, 'T1E'));
      }
    }
    const sig = computeSignals(s, null, T0 + 3 * 45 * MIN + 5 * MIN);
    const t2g1 = sig.dispatch.find((d) => d.clusterId === 't2g1')!;
    expect(t2g1.recentMedianIntervalMin).toBe(45);
    expect(t2g1.recentAvgLoad).toBe(10);
  });
});

describe('GET /api/onepack · /api/onepack/days · /api/onepack/range', () => {
  let app: FastifyInstance;
  afterEach(() => app.close());

  const at = (hms: string, day = '2026-12-14') => Date.parse(`${day}T${hms}+09:00`);
  const TODAY = '20261214';

  /** 빌 2건 고객 n명(그중 split명은 분할 · 늦은 빌 1건씩, bad명은 미인도)으로 만든 그날의 집계 */
  function analysis(date: string, n: number, split: number, bad = 0): OnePackAnalysis {
    const day = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
    const infos: SplitInfo[] = Array.from({ length: n }, (_, i) => {
      const isSplit = i < split;
      const firstAt = at('10:00:00', day);
      const lastAt = isSplit ? at('11:00:00', day) : firstAt;
      return {
        key: `T1E|${date}|A${String(i).padStart(4, '0')}`, gate: 'T1E', depAt: at('12:00:00', day), departAt: at('12:00:00', day),
        billCount: 2, receivedCount: 2, canceledBills: 0,
        batches: isSplit ? 2 : 1, split: isSplit, firstAt, lastAt, spreadMin: isSplit ? 60 : 0,
        lateBills: isSplit ? 1 : 0, lateAt: isSplit ? [lastAt] : [], complete: true,
        undelivered: i < bad, deliveredAt: i < bad ? null : at('11:30:00', day), handoverMin: i < bad ? null : 30,
      };
    });
    return analyzeOnePack(date, infos, at('23:59:00', day), { minSample: 30, mergeMinPerBill: 4 }, 0);
  }
  const rec = (t: number, a: OnePackAnalysis): HistoryRecord => ({ kind: 'onepack', t, analysis: a });
  const clusters = (t: number): HistoryRecord => ({ kind: 'clusters', t, items: [] });

  /** 날짜별 파일을 흉내 낸 가짜 이력: 기록의 t가 속한 KST 날짜로 나눈다 */
  function setup(records: HistoryRecord[], opts: { now?: number; current?: (date: string) => OnePackAnalysis | null } = {}) {
    const calls: [string, string, string | undefined][] = [];
    const asked: string[] = [];
    app = Fastify();
    registerOnePackRoutes(app, {
      history: {
        days: async () => [...new Set(records.map((r) => formatDbTime(r.t, 8)))].sort(),
        read: async (from, to, kind) => {
          calls.push([from, to, kind]);
          return records
            .filter((r) => formatDbTime(r.t, 8) >= from && formatDbTime(r.t, 8) <= to && (!kind || r.kind === kind))
            .sort((a, b) => a.t - b.t);
        },
      },
      now: () => opts.now ?? at('15:20:00'),
      current: (date) => (asked.push(date), (opts.current ?? (() => null))(date)),
    });
    return { calls, asked };
  }
  const get = (url: string) => app.inject({ method: 'GET', url });

  /** 12일: 10:00에 10명 중 1명, 23:50에 10명 중 4명 분할(1명 미인도). 13일: 20명 중 5명 분할. 14일(오늘)에도 기록 1건 */
  const D12_EARLY = analysis('20261212', 10, 1);
  const D12_LAST = analysis('20261212', 10, 4, 1);
  const D13 = analysis('20261213', 20, 5);
  const D14_REC = analysis(TODAY, 8, 1);
  const D14_LIVE = analysis(TODAY, 8, 2);
  const RECORDS = [
    rec(at('23:50:00', '2026-12-12'), D12_LAST),
    rec(at('10:00:00', '2026-12-12'), D12_EARLY),
    clusters(at('23:55:00', '2026-12-12')),
    rec(at('23:50:00', '2026-12-13'), D13),
    rec(at('15:10:00'), D14_REC),
    clusters(at('12:00:00', '2026-12-11')),
  ];

  it('date가 없거나 오늘이면 엔진의 현재 계산을 그대로 준다 (이력을 읽지 않는다)', async () => {
    const { calls, asked } = setup(RECORDS, { current: () => D14_LIVE });
    for (const url of ['/api/onepack', `/api/onepack?date=${TODAY}`]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.json(), url).toEqual(D14_LIVE);
    }
    expect(asked).toEqual([TODAY, TODAY]);
    expect(calls).toEqual([]);
  });

  it('오늘인데 엔진이 계산하지 못하면(고객번호 없음 · 수집 전) 404 — 오늘의 이력 기록으로 대신하지 않는다', async () => {
    setup(RECORDS);
    const res = await get('/api/onepack');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ message: `${TODAY} 원패킹 분석 자료가 없습니다` });
  });

  it('지난 날짜면 그날의 마지막 onepack 기록을 준다 (엔진에 묻지 않는다)', async () => {
    const { calls, asked } = setup(RECORDS, { current: () => D14_LIVE });
    const res = await get('/api/onepack?date=20261212');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(D12_LAST);
    expect(res.json().occurrence.splitCustomers).toBe(4);
    expect(calls).toEqual([['20261212', '20261212', 'onepack']]);
    expect(asked).toEqual([]);
  });

  it('결정 #40 · #45 등 이전에 쓴 옛 기록은 새 필드를 채워 준다: 계산 시각 = 기록 시각, 건당 시간 = workload 값, 나머지 null', async () => {
    // 옛 형식: 새 필드(computedAt · minSample · mergeMinPerBill · canceledBills · partlyCanceledCustomers · partial · noneReceived · byHourPrevDay)가 없다
    const { computedAt: _c, minSample: _m, mergeMinPerBill: _p, canceledBills: _x, partlyCanceledCustomers: _y, partial: _z, noneReceived: _n, ...old } = D12_LAST;
    const { byHourPrevDay: _h, ...oldOcc } = old.occurrence;
    const legacy = { ...old, occurrence: oldOcc } as unknown as OnePackAnalysis;
    setup([rec(at('23:40:00', '2026-12-12'), legacy)]);
    const res = await get('/api/onepack?date=20261212');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ...D12_LAST,
      computedAt: '2026-12-12T23:40:00+09:00',
      minSample: null,
      mergeMinPerBill: 4,
      canceledBills: null,
      partlyCanceledCustomers: null,
      partial: null,
      noneReceived: null,
      occurrence: { ...D12_LAST.occurrence, byHourPrevDay: null },
    });
  });

  it('새 기록은 기록에 실린 계산 조건 · 계산 시각을 그대로 준다 (지금 설정이 아니다)', async () => {
    const a = { ...D12_LAST, minSample: 12, mergeMinPerBill: 2.5 };
    setup([rec(at('23:40:00', '2026-12-12'), a)]);
    expect((await get('/api/onepack?date=20261212')).json()).toEqual(a);
  });

  it('그날 onepack 기록이 없으면 404 (다른 종류의 기록만 있어도, 앞으로 올 날짜여도)', async () => {
    setup(RECORDS, { current: () => D14_LIVE });
    for (const d of ['20261211', '20261201', '20261215']) {
      const res = await get(`/api/onepack?date=${d}`);
      expect(res.statusCode, d).toBe(404);
      expect(res.json(), d).toEqual({ message: `${d} 원패킹 분석 자료가 없습니다` });
    }
  });

  it('날짜 형식이 틀리거나 없는 날짜면 400', async () => {
    setup(RECORDS, { current: () => D14_LIVE });
    for (const bad of ['2026-12-14', '2026121', '20261314', '20260230', 'today', '']) {
      const res = await get(`/api/onepack?date=${bad}`);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json(), bad).toEqual({ message: 'date는 YYYYMMDD 형식의 날짜여야 합니다' });
    }
  });

  it('깨진 onepack 기록(analysis가 없거나 모양이 다름)은 건너뛴다', async () => {
    const broken = [
      { kind: 'onepack', t: at('23:55:00', '2026-12-12') } as unknown as HistoryRecord,
      { kind: 'onepack', t: at('23:56:00', '2026-12-12'), analysis: { date: '20261212' } } as unknown as HistoryRecord,
    ];
    setup([...RECORDS, ...broken]);
    expect((await get('/api/onepack?date=20261212')).json()).toEqual(D12_LAST);
    expect((await get('/api/onepack/days')).json()).toEqual(['20261212', '20261213', TODAY]);
  });

  it('/api/onepack/days는 onepack 기록이 있는 날짜만, 오래된 것부터', async () => {
    const { calls } = setup(RECORDS);
    const res = await get('/api/onepack/days');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(['20261212', '20261213', TODAY]); // 11일은 clusters 기록뿐이라 없다
    expect(calls).toEqual([['20261211', TODAY, 'onepack']]);
  });

  it('/api/onepack/days는 이력이 없으면 빈 목록', async () => {
    setup([]);
    const res = await get('/api/onepack/days');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('/api/onepack/range는 날짜별 마지막 기록에서 뽑은 행을 날짜순으로 준다. 자료가 없는 날짜는 행이 없다', async () => {
    const { calls, asked } = setup(RECORDS, { now: at('12:00:00', '2026-12-20') });
    const res = await get('/api/onepack/range?from=20261210&to=20261213');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      // 12일: 23:50 기록(10명 중 4명 분할, 분할 4명 중 1명 미인도) — 10:00 기록(1명 분할)이 아니다
      { date: '20261212', splitRate: 0.4, lateBills: 4, onePackUndeliveredRate: 0, splitUndeliveredRate: 0.25 },
      { date: '20261213', splitRate: 0.25, lateBills: 5, onePackUndeliveredRate: 0, splitUndeliveredRate: 0 },
    ]);
    expect(calls).toEqual([['20261210', '20261213', 'onepack']]);
    expect(asked).toEqual([]);
  });

  it('/api/onepack/range에 오늘이 들어 있으면 오늘 행은 엔진의 현재 계산이다 (계산하지 못하면 오늘 행은 없다)', async () => {
    setup(RECORDS, { current: () => D14_LIVE });
    const res = await get(`/api/onepack/range?from=20261213&to=${TODAY}`);
    expect(res.json()).toEqual([
      { date: '20261213', splitRate: 0.25, lateBills: 5, onePackUndeliveredRate: 0, splitUndeliveredRate: 0 },
      { date: TODAY, splitRate: 0.25, lateBills: 2, onePackUndeliveredRate: 0, splitUndeliveredRate: 0 },
    ]);
    await app.close();
    setup(RECORDS);
    expect((await get(`/api/onepack/range?from=20261213&to=${TODAY}`)).json().map((r: { date: string }) => r.date)).toEqual(['20261213']);
  });

  it('/api/onepack/range: 한 집단이 비어 있으면 그 비율은 null이다 (0으로 보이지 않게)', async () => {
    setup([rec(at('23:50:00', '2026-12-12'), analysis('20261212', 3, 0))], { now: at('12:00:00', '2026-12-20') });
    expect((await get('/api/onepack/range?from=20261212&to=20261212')).json()).toEqual([
      { date: '20261212', splitRate: 0, lateBills: 0, onePackUndeliveredRate: 0, splitUndeliveredRate: null },
    ]);
  });

  it('/api/onepack/range: 자료가 하나도 없으면 빈 목록 (404가 아니다)', async () => {
    setup([]);
    const res = await get('/api/onepack/range?from=20261101&to=20261110');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('/api/onepack/range: from · to가 없거나 형식이 틀리면 400, 순서가 뒤집혔으면 400', async () => {
    setup(RECORDS);
    for (const q of ['', '?from=20261212', '?to=20261212', '?from=2026-12-12&to=20261213', '?from=20261212&to=20260230']) {
      const res = await get(`/api/onepack/range${q}`);
      expect(res.statusCode, q).toBe(400);
      expect(res.json(), q).toEqual({ message: 'from · to는 YYYYMMDD 형식의 날짜여야 합니다' });
    }
    const res = await get('/api/onepack/range?from=20261213&to=20261212');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ message: 'from은 to보다 늦을 수 없습니다' });
  });

  it('/api/onepack/range: 최대 31일 (양끝 포함). 32일이면 400', async () => {
    expect(ONEPACK_RANGE_MAX_DAYS).toBe(31);
    const { calls } = setup(RECORDS);
    expect((await get('/api/onepack/range?from=20261201&to=20261231')).statusCode).toBe(200); // 31일
    const res = await get('/api/onepack/range?from=20261130&to=20261231'); // 32일
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ message: '기간은 최대 31일입니다' });
    expect(calls).toHaveLength(1);
  });

  it('응답에는 집계만 있다 — 고객번호 · 묶음 키는 없다', async () => {
    setup(RECORDS, { current: () => D14_LIVE });
    for (const url of ['/api/onepack', '/api/onepack?date=20261212', '/api/onepack/days', `/api/onepack/range?from=20261212&to=${TODAY}`]) {
      expect((await get(url)).body, url).not.toMatch(/A\d{4}|\|/);
    }
  });
});
