/** 빌상태 (B00101H.BILL_PROC_CLS_CD) */
export const BILL_STATUS = {
  '00': '매출',
  '01': '면장등록',
  '02': '면장확정',
  '03': '이동확정',
  '04': '고객인도',
  '05': '미인도',
  '06': '반입면장등록',
  '07': '반입면장확정',
  '08': '판매취소',
} as const;
export type BillStatus = keyof typeof BILL_STATUS;

/** 상품위치 (B00101H.GOOS_LOC_CLS_CD) */
export const GOODS_LOC = {
  '00': '매장',
  '01': '점창고',
  '02': '통물창고',
  '11': '점미래보세',
  '12': '통물미래보세',
  '13': '원패킹확정',
  '21': '점→인도장',
  '22': '점→통물',
  '23': '통물→인도장',
  '31': '인도장',
  '41': '고객',
  '51': '점보세반입중',
  '52': '통물보세반입중',
  '61': '점보세반입',
  '62': '통물보세반입',
} as const;
export type GoodsLoc = keyof typeof GOODS_LOC;

/** 매트릭스 축 약칭 (디자인 시안 표기) */
export const BILL_STATUS_SHORT: [BillStatus, string][] = [
  ['00', '매출'], ['01', '면장등록'], ['02', '면장확정'], ['03', '이동확정'],
  ['04', '고객인도'], ['05', '미인도'], ['06', '반입등록'], ['07', '반입확정'],
];
export const GOODS_LOC_SHORT: [GoodsLoc, string][] = [
  ['00', '매장'], ['01', '점창고'], ['02', '통물'], ['11', '점보세'], ['12', '통보세'],
  ['13', '원패킹'], ['21', '점→인'], ['22', '점→통'], ['23', '통→인'], ['31', '인도장'],
  ['41', '고객'], ['51', '점반입중'], ['52', '통반입중'], ['61', '점반입'], ['62', '통반입'],
];

export const SALE_TYPES = ['대면', '전시점', '전시통물'] as const;
export type SaleType = (typeof SALE_TYPES)[number];

export const STAGES = ['주문', '창고작업', '보세운송신고', '인도장 대기', '수령'] as const;
export type Stage = 0 | 1 | 2 | 3 | 4;
export const STAGE_SHORT = ['주문', '창고', '보세', '대기', '수령'] as const;

export const billLabel = (c: string) => `${c} ${(BILL_STATUS as Record<string, string>)[c] ?? '?'}`;
export const locLabel = (c: string) => `${c} ${(GOODS_LOC as Record<string, string>)[c] ?? '?'}`;
