import { describe, expect, it } from 'vitest';
import type { B00101HRow, SaleBillHeader } from '@ax/shared';
import { BillStore } from './store.js';

const row = (bill: string, tm: string, combo: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: tm,
  REG_PGM_ID: null, FINA_REGR_ID: null, DATA_CHG_CLS_CD: 'I', BILL_BRCD: null,
  BILL_PROC_CLS_CD: combo.slice(0, 2), GOOS_LOC_CLS_CD: combo.slice(3, 5), BOND_RCEP_DT: null,
});
const header = (bill: string, custNo: string | null): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: '1', SALE_DTTM: '20261214100000', DPTR_DTTM: '202612141500',
  FLGT_NO: 'KE081', DEST_NM: '뉴욕', DLV_GATE_CD: 'T1E', BRDG_GATE_NO: 'T1 32', DLV_CUST_NO: custNo,
});

describe('BillStore.applyHeader — 인도장 고객번호', () => {
  it('헤더의 DLV_CUST_NO를 버리지 않고 빌에 담는다', () => {
    const store = new BillStore();
    store.apply(row('B1', '2026121410000000', '00/00'));
    store.apply(row('B2', '2026121410010000', '00/00'));
    expect(store.bills.get('B1')!.custNo).toBeNull(); // 헤더를 받기 전
    store.applyHeader(header('B1', 'A0024'));
    store.applyHeader(header('B2', null));
    expect(store.bills.get('B1')!.custNo).toBe('A0024');
    expect(store.bills.get('B1')!.flightNo).toBe('KE081');
    // 고객번호가 없는 헤더(실제 Gateway가 아직 주지 않는 경우)는 null — 원패킹 분할 분석 대상에서 빠진다
    expect(store.bills.get('B2')!.custNo).toBeNull();
  });

  it('고객번호 필드가 아예 없는 헤더(예전 Gateway 응답)도 null로 다룬다', () => {
    const store = new BillStore();
    store.apply(row('B3', '2026121410000000', '00/00'));
    const { DLV_CUST_NO: _, ...old } = header('B3', 'A0001');
    store.applyHeader(old as SaleBillHeader);
    expect(store.bills.get('B3')!.custNo).toBeNull();
  });
});
