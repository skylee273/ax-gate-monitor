/**
 * 빌 상태 저장소: B00101H 이력 행을 받아 빌별 구간(segment) 타임라인으로 유지한다.
 * 체류시간 = 현재 시각 - 현재 구간 진입 시각.
 */
import {
  clusterOf, GATES, inferSaleType, kstDayStart, parseDbTime, PROCESS_STATE_BY_ID, sequenceResolver, stageOf,
  type B00101HRow, type ClusterId, type GateCode, type ProcessStateDef, type ProcessStateResolver, type SaleBillHeader, type SaleType, type Stage,
} from '@ax/shared';

export interface Segment {
  start: number;
  end: number | null;
  bill: string;
  loc: string;
  stateId: string | null;
  stage: Stage;
  cluster: ClusterId | null;
}

export interface BillState {
  billNo: string;
  saleType: SaleType | null;
  saleTypeSource: 'header' | 'history' | null;
  gate: GateCode | null;
  flightNo: string | null;
  dest: string | null;
  boardingGate: string | null;
  /** 인도장 고객번호 (헤더의 DLV_CUST_NO — ⚠ 가정 스키마). 헤더를 받기 전이거나 Gateway가 주지 않으면 null */
  custNo: string | null;
  dep: number | null;
  saleAt: number | null;
  segments: Segment[];
  /** 마지막으로 반영한 CHG_HIST_TM (중복·역순 방지) */
  lastTm: string;
  headerFetched: boolean;
}

export type TransitionListener = (b: BillState, seg: Segment, prev: Segment | null) => void;

const FINAL_BILLS = new Set(['04', '07', '08']);
/** 미인도(05) · 반입등록(06): 종료가 아니지만 출국일이 지나면 저장소에서 정리한다 */
const STALE_IF_DEPARTED = new Set(['05', '06']);

export class BillStore {
  readonly bills = new Map<string, BillState>();
  private listeners: TransitionListener[] = [];
  constructor(private resolver: ProcessStateResolver = sequenceResolver) {}

  onTransition(fn: TransitionListener) {
    this.listeners.push(fn);
  }

  apply(row: B00101HRow) {
    let b = this.bills.get(row.BILL_NO);
    if (!b) {
      b = {
        billNo: row.BILL_NO, saleType: null, saleTypeSource: null, gate: null, flightNo: null, dest: null, boardingGate: null,
        custNo: null, dep: null, saleAt: null, segments: [], lastTm: '', headerFetched: false,
      };
      this.bills.set(row.BILL_NO, b);
    }
    if (row.CHG_HIST_TM <= b.lastTm) return; // 중복 또는 역순 (키셋 재조회 중첩분)
    b.lastTm = row.CHG_HIST_TM;
    const t = parseDbTime(row.CHG_HIST_TM);
    const bill = row.BILL_PROC_CLS_CD, loc = row.GOOS_LOC_CLS_CD;
    const prev = b.segments[b.segments.length - 1] ?? null;
    if (prev && prev.bill === bill && prev.loc === loc && bill !== '00' && bill !== '03') {
      // 같은 조합 반복은 처리상태가 바뀌는 조합(00/xx, 03/12)만 새 구간으로 본다. 그 외는 정정 행으로 간주
      return;
    }
    if (prev) prev.end = t;
    if (!b.saleType) {
      const st = inferSaleType([{ bill, loc }]);
      if (st) { b.saleType = st; b.saleTypeSource = 'history'; }
    }
    if (bill === '00' && b.saleAt === null && b.segments.length === 0) b.saleAt = t;
    const def = bill === '08' ? null : this.resolver.resolve({ saleType: b.saleType, bill, loc, prevStateId: prev?.stateId ?? null, regPgmId: row.REG_PGM_ID });
    const seg: Segment = {
      start: t, end: null, bill, loc, stateId: def?.id ?? null, stage: stageOf(bill, loc),
      cluster: def ? clusterOf(def.id, b.saleType, loc, b.gate) : null,
    };
    b.segments.push(seg);
    for (const l of this.listeners) l(b, seg, prev);
  }

  applyHeader(h: SaleBillHeader) {
    const b = this.bills.get(h.BILL_NO);
    if (!b) return;
    b.headerFetched = true;
    const st: SaleType = h.SALE_TYPE_CD === '1' ? '대면' : h.SALE_TYPE_CD === '2' ? '전시점' : '전시통물';
    b.saleType = st;
    b.saleTypeSource = 'header';
    b.gate = h.DLV_GATE_CD && h.DLV_GATE_CD in GATES ? h.DLV_GATE_CD : null;
    b.flightNo = h.FLGT_NO;
    b.dest = h.DEST_NM;
    b.boardingGate = h.BRDG_GATE_NO;
    b.custNo = h.DLV_CUST_NO ?? null;
    b.dep = h.DPTR_DTTM ? parseDbTime(h.DPTR_DTTM) : null;
    if (b.saleAt === null && h.SALE_DTTM) b.saleAt = parseDbTime(h.SALE_DTTM);
    // 헤더를 늦게 받은 경우 처리상태·구간 재계산
    let prevId: string | null = null;
    for (const s of b.segments) {
      const def: ProcessStateDef | null = s.bill === '08' ? null : this.resolver.resolve({ saleType: st, bill: s.bill, loc: s.loc, prevStateId: prevId });
      s.stateId = def?.id ?? null;
      s.cluster = def ? clusterOf(def.id, st, s.loc, b.gate) : null;
      prevId = s.stateId;
    }
  }

  pendingHeaders(): string[] {
    const out: string[] = [];
    for (const b of this.bills.values()) if (!b.headerFetched) out.push(b.billNo);
    return out;
  }

  /**
   * 정리:
   * - 하루 이상 지난 종료 빌(04 · 07 · 08)
   * - 출국일(헤더 DPTR_DTTM의 KST 날짜)이 now의 KST 날짜보다 앞선 미인도(05) · 반입등록(06) 빌 (결정 #6).
   *   헤더를 받지 못했거나 출국 시각이 없으면 지우지 않는다
   */
  prune(now: number, keepMs = 26 * 3600_000) {
    const today = kstDayStart(now);
    for (const [k, b] of this.bills) {
      const last = b.segments[b.segments.length - 1];
      if (!last) continue;
      if (FINAL_BILLS.has(last.bill) && now - last.start > keepMs) this.bills.delete(k);
      else if (STALE_IF_DEPARTED.has(last.bill) && b.headerFetched && b.dep !== null && kstDayStart(b.dep) < today) this.bills.delete(k);
    }
  }
}

export const current = (b: BillState) => b.segments[b.segments.length - 1];
export const isFinal = (b: BillState) => FINAL_BILLS.has(current(b).bill);
export const isTerminalState = (stateId: string | null) => !!stateId && !!PROCESS_STATE_BY_ID[stateId]?.terminal;

/** 시각 t에 빌이 있던 구간 */
export function segmentAt(b: BillState, t: number): Segment | null {
  for (let i = b.segments.length - 1; i >= 0; i--) {
    const s = b.segments[i];
    if (s.start <= t) return s.end === null || t < s.end ? s : null;
  }
  return null;
}
