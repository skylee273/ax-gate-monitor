import { describe, expect, it } from 'vitest';
import { formatDbTime, type B00101HRow, type SaleBillHeader, type VocRow } from '@ax/shared';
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
