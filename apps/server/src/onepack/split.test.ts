import { describe, expect, it } from 'vitest';
import { parseDbTime, type B00101HRow, type FlightRow, type SaleBillHeader } from '@ax/shared';
import { BillStore } from '../store.js';
import { batchesOf, groupCustomers, splitInfo, type CustomerBill, type CustomerGroup } from './split.js';

/** KST 'YYYYMMDDHHMISS' → ms */
const at = (s: string) => parseDbTime(s);
const bill = (billNo: string, receivedAt: string | null, deliveredAt: string | null = null, undelivered = false): CustomerBill => ({
  billNo, receivedAt: receivedAt ? at(receivedAt) : null, deliveredAt: deliveredAt ? at(deliveredAt) : null, undelivered,
});
const group = (bills: CustomerBill[]): CustomerGroup => ({
  key: 'T1E|20261215|A0024', gate: 'T1E', custNo: 'A0024', depAt: at('20261215090000'), departAt: at('20261215090000'), canceledBills: 0, bills,
});

describe('batchesOf — 접수일시(분)별 묶기', () => {
  it('같은 분은 한 묶음, 분이 다르면 다른 묶음 (시간순)', () => {
    const a = at('20261214100055'), b = at('20261214100010'), c = at('20261214100105');
    expect(batchesOf([a, c, b])).toEqual([[b, a], [c]]);
  });
  it('빈 목록은 빈 배열', () => {
    expect(batchesOf([])).toEqual([]);
  });
  it('자정을 넘겨도 날짜가 다르면 다른 묶음이다 (KST 기준 분)', () => {
    const a = at('20261214235959'), b = at('20261215000000');
    expect(batchesOf([a, b])).toEqual([[a], [b]]);
  });
});

describe('splitInfo — 손계산 예제', () => {
  it('1. 12-14 20:54 접수 7건 + 12-15 00:23 접수 6건 → 2회 분할, 늦은 빌 6건, 209분', () => {
    // 초는 제각각이지만 접수일시(분)는 20:54 하나
    const secs = ['03', '11', '19', '27', '35', '43', '51'];
    const first = secs.map((s, i) => bill(`F${i}`, `202612142054${s}`));
    const late = ['02', '10', '20', '30', '40', '50'].map((s, i) => bill(`L${i}`, `202612150023${s}`));
    const r = splitInfo(group([...late.slice(0, 3), ...first, ...late.slice(3)])); // 순서가 섞여 있어도 같다
    expect(r.billCount).toBe(13);
    expect(r.receivedCount).toBe(13);
    expect(r.batches).toBe(2);
    expect(r.split).toBe(true);
    expect(r.lateBills).toBe(6);
    // 20:54 → 다음 날 00:23 = 3시간 29분 = 209분
    expect(r.spreadMin).toBe(209);
    expect(r.firstAt).toBe(at('20261214205403'));
    expect(r.lastAt).toBe(at('20261215002350'));
    expect(r.complete).toBe(true);
    expect(r.key).toBe('T1E|20261215|A0024');
    expect(r.gate).toBe('T1E');
    // 출국 시각은 묶음 값을 그대로, 늦은 빌의 접수 시각은 시간순으로 6건 (모두 00:23)
    expect(r.depAt).toBe(at('20261215090000'));
    expect(r.lateAt).toEqual(['02', '10', '20', '30', '40', '50'].map((s) => at(`202612150023${s}`)));
  });

  it('2. 10:00:10, 10:00:55 → 같은 분이라 1회 (원패킹)', () => {
    const r = splitInfo(group([bill('B1', '20261214100010'), bill('B2', '20261214100055')]));
    expect(r.batches).toBe(1);
    expect(r.split).toBe(false);
    expect(r.lateBills).toBe(0);
    expect(r.lateAt).toEqual([]);
    expect(r.spreadMin).toBe(0);
  });

  it('3. 10:00:55, 10:01:05 → 10초 차이지만 접수일시가 달라 2회 (사용자 결정 그대로)', () => {
    const r = splitInfo(group([bill('B1', '20261214100055'), bill('B2', '20261214100105')]));
    expect(r.batches).toBe(2);
    expect(r.split).toBe(true);
    expect(r.lateBills).toBe(1);
    expect(r.spreadMin).toBe(1);
  });

  it('4. 빌 3건 중 2건만 접수 → 미완, 인도까지 시간 없음', () => {
    const r = splitInfo(group([
      bill('B1', '20261214100000', '20261214103000'), bill('B2', '20261214100020', '20261214103000'), bill('B3', null),
    ]));
    expect(r.billCount).toBe(3);
    expect(r.receivedCount).toBe(2);
    expect(r.complete).toBe(false);
    expect(r.batches).toBe(1);
    expect(r.deliveredAt).toBeNull();
    expect(r.handoverMin).toBeNull();
  });

  it('5. 전부 접수(마지막 11:00), 전부 인도(마지막 11:40) → 40분', () => {
    const r = splitInfo(group([
      bill('B1', '20261214103000', '20261214113500'), bill('B2', '20261214110000', '20261214114000'),
    ]));
    expect(r.complete).toBe(true);
    expect(r.undelivered).toBe(false);
    expect(r.deliveredAt).toBe(at('20261214114000'));
    expect(r.handoverMin).toBe(40);
    expect(r.split).toBe(true);
    expect(r.spreadMin).toBe(30);
  });

  it('전부 접수됐지만 인도 전이면 인도까지 시간은 null', () => {
    const r = splitInfo(group([bill('B1', '20261214103000', '20261214113500'), bill('B2', '20261214110000')]));
    expect(r.complete).toBe(true);
    expect(r.deliveredAt).toBeNull();
    expect(r.handoverMin).toBeNull();
  });

  it('한 건이라도 미인도면 undelivered', () => {
    const r = splitInfo(group([bill('B1', '20261214103000', '20261214113500'), bill('B2', '20261214103010', null, true)]));
    expect(r.undelivered).toBe(true);
    expect(r.deliveredAt).toBeNull();
    expect(r.handoverMin).toBeNull();
  });

  it('접수된 빌이 없으면 0회, 분할 아님', () => {
    const r = splitInfo(group([bill('B1', null), bill('B2', null)]));
    expect(r).toMatchObject({
      billCount: 2, receivedCount: 0, batches: 0, split: false, firstAt: null, lastAt: null, spreadMin: 0, lateBills: 0,
      complete: false, undelivered: false, deliveredAt: null, handoverMin: null,
    });
  });
});

const row = (billNo: string, tm: string, combo: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, CHG_HIST_TM: `${tm}00`,
  REG_PGM_ID: null, FINA_REGR_ID: null, DATA_CHG_CLS_CD: 'I', BILL_BRCD: null,
  BILL_PROC_CLS_CD: combo.slice(0, 2), GOOS_LOC_CLS_CD: combo.slice(3, 5), BOND_RCEP_DT: null,
});
const header = (billNo: string, custNo: string | null, over: Partial<SaleBillHeader> = {}): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: billNo, SALE_TYPE_CD: '1', SALE_DTTM: '20261214090000', DPTR_DTTM: '202612150900',
  FLGT_NO: 'KE081', DEST_NM: '뉴욕', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 32', DLV_CUST_NO: custNo, ...over,
});
/** 판매 → (주어진 조합들) 순으로 이력을 넣는다 */
function feed(store: BillStore, billNo: string, steps: [tm: string, combo: string][]) {
  store.apply(row(billNo, '20261214090000', '00/00'));
  for (const [tm, combo] of steps) store.apply(row(billNo, tm, combo));
}

describe('groupCustomers — 스토어의 빌에서 고객 묶음 만들기', () => {
  it('같은 인도장 · 출국일 · 고객번호의 빌을 묶고, 접수 · 인도 · 미인도를 처리상태(P13 · P14 · P15)로 읽는다', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214205403', '02/31'], ['20261215080000', '04/41']]);
    feed(store, 'B2', [['20261215002310', '02/31'], ['20261215083500', '05/31']]);
    feed(store, 'B3', [['20261214100000', '01/11']]); // 아직 접수 전
    feed(store, 'C1', [['20261214120000', '02/31']]); // 다른 고객
    for (const b of ['B1', 'B2', 'B3']) store.applyHeader(header(b, 'A0024'));
    store.applyHeader(header('C1', 'A0025'));

    const { groups, noKey, canceled } = groupCustomers(store.bills.values());
    expect(noKey).toBe(0);
    expect(canceled).toBe(0);
    expect(groups.map((g) => g.key)).toEqual(['T1E|20261215|A0024', 'T1E|20261215|A0025']);
    const g = groups[0];
    expect(g.gate).toBe('T1E');
    expect(g.custNo).toBe('A0024');
    expect(g.depAt).toBe(at('20261215090000'));
    expect(g.bills).toEqual([
      { billNo: 'B1', receivedAt: at('20261214205403'), deliveredAt: at('20261215080000'), undelivered: false },
      { billNo: 'B2', receivedAt: at('20261215002310'), deliveredAt: null, undelivered: true },
      { billNo: 'B3', receivedAt: null, deliveredAt: null, undelivered: false },
    ]);
    const info = splitInfo(g);
    expect(info).toMatchObject({ billCount: 3, receivedCount: 2, batches: 2, split: true, lateBills: 1, spreadMin: 209, complete: false, undelivered: true });
  });

  it('6. 고객번호가 null인 빌 2건 → groups에 없고 noKey 2', () => {
    const store = new BillStore();
    feed(store, 'N1', [['20261214100000', '02/31']]);
    feed(store, 'N2', [['20261214100000', '02/31']]);
    feed(store, 'B1', [['20261214100000', '02/31']]);
    store.applyHeader(header('N1', null));
    // N2는 헤더를 아직 받지 못했다 (custNo null)
    store.applyHeader(header('B1', 'A0001'));
    const { groups, noKey } = groupCustomers(store.bills.values());
    expect(noKey).toBe(2);
    expect(groups).toHaveLength(1);
    expect(groups[0].bills.map((b) => b.billNo)).toEqual(['B1']);
  });

  it('고객번호가 같아도 인도장이나 출국일이 다르면 다른 묶음이다', () => {
    const store = new BillStore();
    for (const b of ['B1', 'B2', 'B3']) feed(store, b, [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001'));
    store.applyHeader(header('B2', 'A0001', { DLV_GATE_CD: 'T2' }));
    store.applyHeader(header('B3', 'A0001', { DPTR_DTTM: '202612160030' }));
    const { groups } = groupCustomers(store.bills.values());
    expect(groups.map((g) => g.key).sort()).toEqual(['T1E|20261215|A0001', 'T1E|20261216|A0001', 'T2|20261215|A0001']);
  });

  it('출국일은 KST 날짜다 (00:30 출발은 그 날짜)', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001', { DPTR_DTTM: '202612150030' }));
    expect(groupCustomers(store.bills.values()).groups[0].key).toBe('T1E|20261215|A0001');
  });

  it('고객번호가 있어도 인도장이나 출국 시각을 모르면 키를 만들 수 없어 noKey로 센다', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    feed(store, 'B2', [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001', { DLV_GATE_CD: null }));
    store.applyHeader(header('B2', 'A0001', { DPTR_DTTM: null }));
    expect(groupCustomers(store.bills.values())).toMatchObject({ groups: [], noKey: 2 });
  });

  it('같은 빌이 P13을 두 번 거치면 첫 시각을 쓴다', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31'], ['20261214101000', '02/23'], ['20261214103000', '02/31']]);
    store.applyHeader(header('B1', 'A0001'));
    const { groups } = groupCustomers(store.bills.values());
    expect(groups[0].bills[0].receivedAt).toBe(at('20261214100000'));
  });

  it('판매취소 빌은 묶음에 넣지 않고 canceled로 센다 (접수될 일이 없어 묶음을 영영 미완으로 만든다)', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    feed(store, 'B2', [['20261214093000', '08/00']]);
    store.applyHeader(header('B1', 'A0001'));
    store.applyHeader(header('B2', 'A0001'));
    const { groups, noKey, canceled } = groupCustomers(store.bills.values());
    expect(canceled).toBe(1);
    expect(noKey).toBe(0);
    expect(groups[0].bills.map((b) => b.billNo)).toEqual(['B1']);
    expect(splitInfo(groups[0]).complete).toBe(true);
  });

  it('이력이 없는 빌(구간 0개)도 넘어지지 않는다', () => {
    const store = new BillStore();
    feed(store, 'B1', []);
    store.applyHeader(header('B1', 'A0001'));
    store.bills.get('B1')!.segments = [];
    const { groups } = groupCustomers(store.bills.values());
    expect(groups[0].bills).toEqual([{ billNo: 'B1', receivedAt: null, deliveredAt: null, undelivered: false }]);
  });
});

const flight = (no: string, schd: string, estm: string | null, over: Partial<FlightRow> = {}): FlightRow => ({
  FLGT_NO: no, DPTR_DT: schd.slice(0, 8), SCHD_DPTR_DTTM: schd, ESTM_DPTR_DTTM: estm, TMNL_CD: 'T1', BRDG_GATE_NO: null,
  FLGT_STAT_CD: estm ? 'DLY' : 'SCH', DEST_NM: null, ...over,
});

describe('groupCustomers — 출국 판정 시각 (결정 #44)', () => {
  it('운항 정보가 있으면 변경 출발(ESTM), 없으면 계획 출발(SCHD). 키의 출국일은 헤더 그대로', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    feed(store, 'C1', [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001')); // KE081, 헤더 12-15 09:00
    store.applyHeader(header('C1', 'A0002', { FLGT_NO: 'OZ202' }));
    // KE081: 계획 09:00 → 변경 12-16 01:30 (자정을 넘겨 지연). OZ202: 계획 08:40, 변경 없음
    const flights = [flight('KE081', '202612150900', '202612160130'), flight('OZ202', '202612150840', null)];
    const { groups } = groupCustomers(store.bills.values(), flights);
    expect(groups.map((g) => [g.key, g.depAt, g.departAt])).toEqual([
      ['T1E|20261215|A0001', at('20261215090000'), at('20261216013000')],
      ['T1E|20261215|A0002', at('20261215090000'), at('20261215084000')],
    ]);
    expect(splitInfo(groups[0]).departAt).toBe(at('20261216013000'));
  });

  it('운항 정보가 없거나 편이 없으면 헤더 DPTR_DTTM. 같은 편명이 여러 날이면 계획 출발이 헤더와 가장 가까운 편', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001'));
    expect(groupCustomers(store.bills.values()).groups[0].departAt).toBe(at('20261215090000'));
    expect(groupCustomers(store.bills.values(), [flight('ZZ999', '202612151000', null)]).groups[0].departAt).toBe(at('20261215090000'));
    // 12-14 09:00 편(헤더와 24시간 차이)과 12-15 09:00 편(0분 차이) → 12-15 편의 변경 출발 10:10
    const twoDays = [flight('KE081', '202612140900', '202612141500'), flight('KE081', '202612150900', '202612151010')];
    expect(groupCustomers(store.bills.values(), twoDays).groups[0].departAt).toBe(at('20261215101000'));
  });

  it('묶음의 출국 판정 시각은 첫 빌의 편으로 정한다', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261214100000', '02/31']]);
    feed(store, 'B2', [['20261214100000', '02/31']]);
    store.applyHeader(header('B1', 'A0001'));
    store.applyHeader(header('B2', 'A0001', { FLGT_NO: 'OZ202' }));
    const flights = [flight('KE081', '202612150900', '202612151100'), flight('OZ202', '202612150900', '202612151300')];
    expect(groupCustomers(store.bills.values(), flights).groups[0].departAt).toBe(at('20261215110000'));
  });
});

describe('groupCustomers — 판매취소 빌 수 (결정 #41)', () => {
  it('취소 빌은 묶음 키(출국일)별로 세고, 남은 빌이 있는 묶음에는 canceledBills로 붙인다', () => {
    const store = new BillStore();
    // A0001: 3건 중 1건 취소 (일부 취소). A0002: 2건 모두 취소 (묶음 없음). B9: 12-16 출국 취소. N1: 출국 시각 모름 취소
    feed(store, 'X1', [['20261214093000', '08/00']]); // 살아 있는 빌보다 먼저 들어와도 붙는다
    feed(store, 'B1', [['20261214100000', '02/31']]);
    feed(store, 'B2', [['20261214100000', '02/31']]);
    feed(store, 'Y1', [['20261214093000', '08/00']]);
    feed(store, 'Y2', [['20261214093000', '08/00']]);
    feed(store, 'B9', [['20261214093000', '08/00']]);
    feed(store, 'N1', [['20261214093000', '08/00']]);
    for (const b of ['X1', 'B1', 'B2']) store.applyHeader(header(b, 'A0001'));
    for (const b of ['Y1', 'Y2']) store.applyHeader(header(b, 'A0002'));
    store.applyHeader(header('B9', 'A0003', { DPTR_DTTM: '202612161000' }));
    store.applyHeader(header('N1', 'A0004', { DPTR_DTTM: null }));
    const { groups, canceled, canceledByDate } = groupCustomers(store.bills.values());
    expect(canceled).toBe(5);
    // 출국일별: 12-15 → X1 · Y1 · Y2 = 3, 12-16 → B9 = 1. 출국 시각을 모르는 N1은 날짜로 나눌 수 없어 빠진다
    expect(Object.fromEntries(canceledByDate)).toEqual({ '20261215': 3, '20261216': 1 });
    expect(groups.map((g) => [g.key, g.bills.length, g.canceledBills])).toEqual([['T1E|20261215|A0001', 2, 1]]);
    expect(splitInfo(groups[0])).toMatchObject({ billCount: 2, canceledBills: 1, complete: true });
  });
});

describe('스토어 정리(BillStore.prune)와 원패킹 분석', () => {
  it('출국일 당일에는 미인도(05) 빌이 지워지지 않아 오늘 분석의 미인도 수가 줄지 않는다. 다음 날 정리되면 지난 날짜는 이력 기록을 쓴다', () => {
    const store = new BillStore();
    feed(store, 'B1', [['20261215080000', '02/31'], ['20261215100000', '05/31']]); // 09:00 출국 뒤 미인도
    feed(store, 'B2', [['20261215080000', '02/31'], ['20261215083000', '04/41']]);
    for (const b of ['B1', 'B2']) store.applyHeader(header(b, 'A0001'));
    store.prune(at('20261215235900')); // 출국일 당일 23:59
    const sameDay = groupCustomers(store.bills.values()).groups.map(splitInfo);
    expect(sameDay).toHaveLength(1);
    expect(sameDay[0]).toMatchObject({ billCount: 2, undelivered: true });
    // 다음 날 0시가 지나면 05 빌은 지워진다 (결정 #6) — 그래서 지난 날짜는 스토어로 다시 계산하지 않는다
    store.prune(at('20261216000100'));
    expect(groupCustomers(store.bills.values()).groups.map(splitInfo)[0]).toMatchObject({ billCount: 1, undelivered: false });
  });
});
