import type { SaleType, Stage } from './codes.js';

/** 인도장 코드 (판매빌 헤더 DLV_GATE_CD — 가정, 테이블 확인 필요) */
export const GATES = { T1E: 'T1 인도장 동', T1W: 'T1 인도장 서', CON: '탑승동 인도장', T2: 'T2 인도장' } as const;
export type GateCode = keyof typeof GATES;

export type ClusterId = 'shop' | 'shopwh' | 'tcenter' | 's2g' | 't2g1' | 't2g2' | 'gT1E' | 'gT1W' | 'gCon' | 'gT2';

export interface ClusterDef {
  id: ClusterId;
  name: string;
  place: string;
  stage: Stage;
  /** 도면 좌표 (960×560 지도형 스키매틱 기준, 북쪽이 위: T2 북 · 탑승동 중앙 · T1 남 · 물류단지 동) */
  x: number;
  y: number;
  /** 라벨 칩 위치: 음수=마커 위, 양수=아래 */
  labelOffset: number;
  defaultSla: number;
  diamond?: boolean;
  gate?: GateCode;
}

export const CLUSTERS: ClusterDef[] = [
  { id: 'shop', name: 'T1 면세매장', place: '제1여객터미널 면세구역', stage: 0, x: 330, y: 353, labelOffset: -44, defaultSla: 15 },
  { id: 'shopwh', name: 'T1 점창고·점보세', place: '제1여객터미널 후방', stage: 1, x: 258, y: 396, labelOffset: 22, defaultSla: 22 },
  { id: 'tcenter', name: '통합물류센터', place: '공항물류단지', stage: 1, x: 780, y: 428, labelOffset: -44, defaultSla: 22 },
  { id: 's2g', name: '점→인도장', place: '터미널 내부 보세운송', stage: 2, x: 402, y: 396, labelOffset: 22, defaultSla: 35, diamond: true },
  { id: 't2g1', name: '통물→T1', place: '공항 내부도로 보세운송', stage: 2, x: 610, y: 479, labelOffset: 22, defaultSla: 35, diamond: true },
  { id: 't2g2', name: '통물→T2', place: '공항 내부도로 보세운송', stage: 2, x: 705, y: 205, labelOffset: 22, defaultSla: 35, diamond: true },
  { id: 'gT1E', name: 'T1 인도장 동', place: '제1여객터미널 동측', stage: 3, x: 488, y: 459, labelOffset: 22, defaultSla: 60, gate: 'T1E' },
  { id: 'gT1W', name: 'T1 인도장 서', place: '제1여객터미널 서측', stage: 3, x: 172, y: 459, labelOffset: 22, defaultSla: 60, gate: 'T1W' },
  { id: 'gCon', name: '탑승동 인도장', place: '탑승동', stage: 3, x: 420, y: 250, labelOffset: -44, defaultSla: 60, gate: 'CON' },
  { id: 'gT2', name: 'T2 인도장', place: '제2여객터미널', stage: 3, x: 418, y: 108, labelOffset: 22, defaultSla: 60, gate: 'T2' },
];
export const CLUSTER_BY_ID = Object.fromEntries(CLUSTERS.map((c) => [c.id, c])) as Record<ClusterId, ClusterDef>;
export const GATE_CLUSTER: Record<GateCode, ClusterId> = { T1E: 'gT1E', T1W: 'gT1W', CON: 'gCon', T2: 'gT2' };

/** 도면 흐름 경로 (출발 → 도착). 선 색은 도착 구간 상태색 */
export const FLOW_LINKS: [ClusterId, ClusterId][] = [
  ['shop', 'shopwh'], ['shopwh', 's2g'], ['s2g', 'gT1E'], ['shopwh', 'gT1W'], ['s2g', 'gCon'],
  ['shopwh', 'tcenter'], ['tcenter', 't2g1'], ['t2g1', 'gT1E'], ['tcenter', 't2g2'], ['t2g2', 'gT2'],
];

/**
 * 처리상태 + 판매형태 + 인도장 → 물리 구간.
 * 인도장을 모르면(헤더 미수신) 보세운송·인도장 단계는 null (도면 미표시, 단계 집계에는 포함).
 */
export function clusterOf(stateId: string, saleType: SaleType | null, loc: string, gate: GateCode | null): ClusterId | null {
  switch (stateId) {
    case 'P01':
    case 'P02':
    case 'P03':
      return saleType === '전시통물' ? 'tcenter' : 'shop';
    case 'P04':
    case 'P05':
    case 'P06':
      return 'shopwh';
    case 'P07':
      return loc === '22' ? 'shopwh' : 's2g';
    case 'P08':
    case 'P09':
    case 'P10':
    case 'P11':
      return 'tcenter';
    case 'P12':
      if (!gate) return null;
      return gate === 'T2' ? 't2g2' : 't2g1';
    default:
      return gate ? GATE_CLUSTER[gate] : null;
  }
}
