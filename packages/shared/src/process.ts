import type { BillStatus, GoodsLoc, SaleType, Stage } from './codes.js';

/**
 * 5단계 분류 (디자인 핸드오프 stageOf 그대로)
 * ※ 05 미인도, 06/07 반입은 규칙상 "창고작업"(1)으로 분류되며 UI에서는 미인도 패널로 따로 본다.
 */
export function stageOf(bill: string, loc: string): Stage {
  if (bill === '00' && (loc === '00' || loc === '01' || loc === '02')) return 0;
  if (bill === '02' && (loc === '21' || loc === '23')) return 2;
  if (bill === '02' && loc === '31') return 3;
  if (bill === '04' && loc === '41') return 4;
  return 1;
}

type Combo = `${BillStatus}/${GoodsLoc}`;

export interface ProcessStateDef {
  id: string;
  name: string;
  /** 히트맵 행 앞 단계 색 (디자인 STATE_ST) */
  stage: Stage;
  /** 판매형태별 (빌상태/상품위치) 조합. 여러 개면 경로 분기(직행/통물 경유) */
  combos: Partial<Record<SaleType, Combo[]>>;
  /** 체류시간 계산에서 제외 (인도·미인도·반입: 대기열이 아님) */
  terminal?: boolean;
}

/** 원천: 「각 처리별 Bill 상태 및 상품위치」 표 (docs/domain-rules.md) */
export const PROCESS_STATES: ProcessStateDef[] = [
  { id: 'P01', name: '판매', stage: 0, combos: { 대면: ['00/00'], 전시점: ['00/01'], 전시통물: ['00/02'] } },
  { id: 'P02', name: 'Picking', stage: 0, combos: { 전시점: ['00/01'], 전시통물: ['00/02'] } },
  { id: 'P03', name: 'Picking 검수', stage: 0, combos: { 전시점: ['00/11'], 전시통물: ['00/12'] } },
  { id: 'P04', name: '상품보세접수', stage: 1, combos: { 대면: ['00/11'] } },
  { id: 'P05', name: '미래보세 Rack(점)', stage: 1, combos: { 대면: ['00/11'], 전시점: ['00/11'] } },
  { id: 'P06', name: '최초운송면장등록(점)', stage: 1, combos: { 대면: ['01/11'], 전시점: ['01/11'] } },
  { id: 'P07', name: '최초운송면장확정(점)', stage: 2, combos: { 대면: ['02/21', '02/22'], 전시점: ['02/21', '02/22'] } },
  { id: 'P08', name: '점보세운송반입(통물)', stage: 1, combos: { 대면: ['03/12'], 전시점: ['03/12'] } },
  { id: 'P09', name: '미래보세 Rack(통물)', stage: 1, combos: { 대면: ['03/12'], 전시점: ['03/12'], 전시통물: ['00/12'] } },
  { id: 'P10', name: '원패킹(통물)', stage: 1, combos: { 대면: ['03/13'], 전시점: ['03/13'], 전시통물: ['00/13'] } },
  { id: 'P11', name: '최초운송면장등록(통물)', stage: 1, combos: { 대면: ['01/13'], 전시점: ['01/13'], 전시통물: ['01/13'] } },
  { id: 'P12', name: '최초운송면장확정(통물)', stage: 2, combos: { 대면: ['02/23'], 전시점: ['02/23'], 전시통물: ['02/23'] } },
  { id: 'P13', name: '인도장접수및 Rack', stage: 3, combos: { 대면: ['02/31'], 전시점: ['02/31'], 전시통물: ['02/31'] } },
  { id: 'P14', name: '인도', stage: 4, terminal: true, combos: { 대면: ['04/41'], 전시점: ['04/41'], 전시통물: ['04/41'] } },
  { id: 'P15', name: '미인도', stage: 1, terminal: true, combos: { 대면: ['05/31'], 전시점: ['05/31'], 전시통물: ['05/31'] } },
  { id: 'P16', name: '인도장면장등록', stage: 1, terminal: true, combos: { 대면: ['06/51'], 전시점: ['06/51'], 전시통물: ['06/52'] } },
  { id: 'P17', name: '인도장면장확정', stage: 1, terminal: true, combos: { 대면: ['07/61'], 전시점: ['07/61'], 전시통물: ['07/62'] } },
];

export const PROCESS_STATE_BY_ID = Object.fromEntries(PROCESS_STATES.map((p) => [p.id, p])) as Record<string, ProcessStateDef>;
const ORDER = Object.fromEntries(PROCESS_STATES.map((p, i) => [p.id, i])) as Record<string, number>;

/**
 * 판매(P01) 행의 상품위치로 판매형태를 확정한다: 00 매장=대면, 01 점창고=전시점, 02 통물창고=전시통물.
 * 판매 행이 수집 범위 밖이면 이후 이력으로 최대한 좁힌다. 끝내 모르면 null.
 * (판매빌 헤더 테이블을 받으면 그 값을 우선 사용)
 */
export function inferSaleType(history: { bill: string; loc: string }[]): SaleType | null {
  for (const h of history) {
    if (h.bill === '00' && h.loc === '00') return '대면';
    if (h.bill === '00' && h.loc === '01') return '전시점';
    if (h.bill === '00' && (h.loc === '02' || h.loc === '12' || h.loc === '13')) return '전시통물';
    if (h.bill === '06' && h.loc === '52') return '전시통물';
  }
  return null;
}

/**
 * 처리상태 판정기. (빌상태, 상품위치) 조합이 둘 이상의 처리상태에 해당하면
 * 직전 처리상태 이후 순서의 후보를 고른다 (사용자 확인 전 임시 규칙 — interview.md).
 * REG_PGM_ID 매핑표를 받으면 이 인터페이스의 다른 구현으로 교체한다.
 */
export interface ProcessStateResolver {
  resolve(input: { saleType: SaleType | null; bill: string; loc: string; prevStateId: string | null; regPgmId?: string | null }): ProcessStateDef | null;
}

export const sequenceResolver: ProcessStateResolver = {
  resolve({ saleType, bill, loc, prevStateId }) {
    const combo = `${bill}/${loc}` as Combo;
    const types: SaleType[] = saleType ? [saleType] : ['대면', '전시점', '전시통물'];
    const candidates = PROCESS_STATES.filter((p) => types.some((t) => p.combos[t]?.includes(combo)));
    if (candidates.length <= 1) return candidates[0] ?? null;
    if (prevStateId) {
      const prev = ORDER[prevStateId];
      // 같은 조합이 연속되면 직전 상태보다 뒤의 첫 후보 (예: 00/11 보세접수 → Rack(점))
      const next = candidates.find((c) => ORDER[c.id] > prev);
      if (next) return next;
      return candidates.find((c) => c.id === prevStateId) ?? candidates[candidates.length - 1];
    }
    return candidates[0];
  },
};

/** 판매형태·경로별 표준 처리 순서 (시뮬레이터와 테스트에서 사용) */
export type Route = 'direct' | 'viaCenter';
export const STANDARD_PATHS: Record<SaleType, Partial<Record<Route, [string, Combo][]>>> = {
  대면: {
    direct: [['P01', '00/00'], ['P04', '00/11'], ['P05', '00/11'], ['P06', '01/11'], ['P07', '02/21'], ['P13', '02/31']],
    viaCenter: [['P01', '00/00'], ['P04', '00/11'], ['P05', '00/11'], ['P06', '01/11'], ['P07', '02/22'], ['P08', '03/12'], ['P09', '03/12'], ['P10', '03/13'], ['P11', '01/13'], ['P12', '02/23'], ['P13', '02/31']],
  },
  전시점: {
    direct: [['P01', '00/01'], ['P02', '00/01'], ['P03', '00/11'], ['P05', '00/11'], ['P06', '01/11'], ['P07', '02/21'], ['P13', '02/31']],
    viaCenter: [['P01', '00/01'], ['P02', '00/01'], ['P03', '00/11'], ['P05', '00/11'], ['P06', '01/11'], ['P07', '02/22'], ['P08', '03/12'], ['P09', '03/12'], ['P10', '03/13'], ['P11', '01/13'], ['P12', '02/23'], ['P13', '02/31']],
  },
  전시통물: {
    viaCenter: [['P01', '00/02'], ['P02', '00/02'], ['P03', '00/12'], ['P09', '00/12'], ['P10', '00/13'], ['P11', '01/13'], ['P12', '02/23'], ['P13', '02/31']],
  },
};
