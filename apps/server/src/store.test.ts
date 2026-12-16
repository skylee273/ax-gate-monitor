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

describe('BillStore.prune — 출국일이 지난 미인도 · 반입등록 빌 정리 (#6)', () => {
  /** now = 2026-12-15 00:30 KST. 출국일(헤더 DPTR_DTTM의 KST 날짜)이 2026-12-14 이전인 05 · 06 빌만 지운다 */
  const NOW = Date.parse('2026-12-15T00:30:00+09:00');
  const hdr = (bill: string, dptr: string | null): SaleBillHeader => ({ ...header(bill, null), DPTR_DTTM: dptr });

  it('어제 출국 05 · 06 빌은 지우고, 오늘 출국 · 헤더 없음 · 출국 시각 없음 · 진행 중 빌은 남긴다', () => {
    const s = new BillStore();
    s.apply(row('U_OLD', '2026121413000000', '02/31'));
    s.apply(row('U_OLD', '2026121416000000', '05/31'));
    s.applyHeader(hdr('U_OLD', '202612141500'));
    s.apply(row('R_OLD', '2026121416000000', '05/31'));
    s.apply(row('R_OLD', '2026121420000000', '06/51'));
    s.applyHeader(hdr('R_OLD', '202612142359'));
    s.apply(row('U_TODAY', '2026121423000000', '05/31'));
    s.applyHeader(hdr('U_TODAY', '202612150000')); // 출국일 = 오늘(15일) → 남긴다
    s.apply(row('U_NOHDR', '2026121410000000', '05/31')); // 헤더를 받지 못함 → 남긴다
    s.apply(row('U_NODEP', '2026121410000000', '05/31'));
    s.applyHeader(hdr('U_NODEP', null)); // 출국 시각 없음 → 남긴다
    s.apply(row('L_OLD', '2026121410000000', '02/31'));
    s.applyHeader(hdr('L_OLD', '202612141500')); // 진행 중(02) → 남긴다
    s.prune(NOW);
    expect([...s.bills.keys()].sort()).toEqual(['L_OLD', 'U_NODEP', 'U_NOHDR', 'U_TODAY']);
  });

  it('종료 빌(04 · 07 · 08)은 예전처럼 26시간이 지나야 지운다', () => {
    const s = new BillStore();
    s.apply(row('D_RECENT', '2026121410000000', '04/41')); // 14.5시간 전 → 남긴다
    s.apply(row('D_OLD', '2026121322000000', '04/41')); // 26.5시간 전 → 지운다
    s.prune(NOW);
    expect([...s.bills.keys()]).toEqual(['D_RECENT']);
  });
});
