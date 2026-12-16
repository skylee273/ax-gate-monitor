/**
 * 흐름 분석(`#/flow`, phase 9) — 서버와 웹이 함께 쓰는 타입 · 노드 순서 · 기준값.
 *
 * 흐름 · 연결망 자료는 모두 집계(건수 · 비율)다. 빌번호 · 고객번호 · 묶음 키 · VOC 본문은 들어가지 않는다.
 * 연결망의 상관 · 시차는 추정 연관이다 (인과가 아니다).
 */
import { CLUSTERS, type ClusterId, type GateCode } from './clusters.js';
import type { SaleType } from './codes.js';
import type { Level } from './types.js';

/** 흐름의 출발: 구간 또는 'start'(수집을 시작한 뒤 새로 나타난 빌) */
export type FlowSource = ClusterId | 'start';
/** 종료 상태: 인도(수령, 빌상태 04) · 미인도(05) · 반입 · 판매취소(06 · 07 · 08) */
export type FlowTerminal = 'delivered' | 'undelivered' | 'returned';
/** 흐름의 도착: 구간 또는 종료 상태 */
export type FlowTarget = ClusterId | FlowTerminal;
export type FlowNodeId = FlowSource | FlowTerminal;
/** 판매형태 분해의 키. 판매형태를 모르면 'unknown' */
export type FlowSaleKey = SaleType | 'unknown';
/** 인도장 분해의 키. 인도장을 모르면(헤더 미수신) 'unknown' */
export type FlowGateKey = GateCode | 'unknown';
export type FlowBy = 'saleType' | 'gate';

/** 한 시간 동안의 구간 이동 건수 (이력 `kind: 'flows'`의 links 한 줄) */
export interface FlowLinkCount {
  from: FlowSource;
  to: FlowTarget;
  count: number;
  bySaleType: Partial<Record<FlowSaleKey, number>>;
  byGate: Partial<Record<FlowGateKey, number>>;
}

export const FLOW_TERMINALS: readonly FlowTerminal[] = ['delivered', 'undelivered', 'returned'];

/** 노드 순서: 시작 → 구간(CLUSTERS 순서 = 처리 단계 순서) → 종료 상태. 흐름도의 방향과 연결망의 앞 · 뒤를 정한다 */
export const FLOW_NODE_ORDER: readonly FlowNodeId[] = ['start', ...CLUSTERS.map((c) => c.id), ...FLOW_TERMINALS];
const ORDER_INDEX = new Map<FlowNodeId, number>(FLOW_NODE_ORDER.map((id, i) => [id, i]));
export const flowNodeIndex = (id: FlowNodeId): number => ORDER_INDEX.get(id) ?? -1;

const SPECIAL_NAME: Record<'start' | FlowTerminal, string> = {
  start: '새로 들어옴',
  delivered: '인도(수령)',
  undelivered: '미인도',
  returned: '반입 · 취소',
};
/** 노드 이름 (화면 표시) */
export function flowNodeName(id: FlowNodeId): string {
  if (id in SPECIAL_NAME) return SPECIAL_NAME[id as keyof typeof SPECIAL_NAME];
  return CLUSTERS.find((c) => c.id === id)?.name ?? id;
}

/** 타임라인 · 연결망의 시간 간격(분) — 이력 clusters 기록 간격과 같다 */
export const FLOW_STEP_MIN = 10;

/**
 * 연결망 기준값의 기본값 · 허용 범위. Settings(gate)에 넣지 않고 API 쿼리 매개변수 기본값으로 두며,
 * 응답의 params에 실제로 쓴 값을 함께 보낸다 (phase 9 step 0 결정 — 운영 기준값이 아니라 탐색용 분석 조건).
 */
export const FLOW_NETWORK_DEFAULTS = { minR: 0.6, maxLagMin: 60, minSamples: 12 } as const;
export const FLOW_NETWORK_LIMITS = {
  minR: { min: 0, max: 1 },
  maxLagMin: { min: 0, max: 180 },
  minSamples: { min: 3, max: 144 },
} as const;
/** 연결망 선의 뜻 (화면 · API 공통 문구). 선은 |r| ≥ minR인 쌍이라 양(함께 막힘)과 음(반대로 움직임)이 모두 온다 */
export const FLOW_NETWORK_LABEL = '함께 막힘 · 반대로 움직임 정도(추정 연관, 인과 아님)';

/** GET /api/flow/timeline — 하루 구간 상태 시계열 (10분 칸) */
export interface FlowTimelinePoint {
  /** 10분 칸 시작 시각 (epoch ms) */
  t: number;
  items: { id: ClusterId; count: number; ratio: number; level: Level; voc1h: number }[];
}
export interface FlowTimeline {
  date: string;
  stepMin: number;
  /** 시간순. 수집 이상으로 기록이 없는 칸은 빠져 있다 */
  points: FlowTimelinePoint[];
}

/** GET /api/flow/sankey — 범위 안 구간 이동 건수 합 */
export interface FlowSankeyNode { id: FlowNodeId; name: string }
export interface FlowSankeyLink {
  source: FlowSource;
  target: FlowTarget;
  count: number;
  /** 노드 순서상 뒤로 가는 이동 (자료 정정 등). 흐름도 배치에서는 빼고 따로 센다 */
  backward: boolean;
  /** by가 있을 때만: 판매형태별 또는 인도장별 건수 */
  breakdown?: Record<string, number>;
  /** by가 있을 때만: 시(KST)별 건수, 시 순서. breakdown은 그 시의 판매형태별 또는 인도장별 건수 (흐름도 단계적 펼침 · 재생 누적용) */
  byHour?: { hour: number; count: number; breakdown?: Record<string, number> }[];
}
export interface FlowSankey {
  date: string;
  /** 요청 범위 (HH:MM, to는 포함하지 않음) */
  from: string;
  to: string;
  /** 합친 시(KST). 범위와 겹치는 시는 통째로 들어간다 (흐름 이력은 시 단위) */
  hours: number[];
  by: FlowBy | null;
  /** 오늘 아직 끝나지 않은 시(메모리 누적분)가 들어 있으면 true — 그 시의 값은 늘어날 수 있다 */
  includesLive: boolean;
  nodes: FlowSankeyNode[];
  links: FlowSankeyLink[];
}

/** GET /api/flow/network — 구간끼리 함께 막힘 (추정 연관) */
export interface FlowNetworkNode {
  id: ClusterId;
  name: string;
  /** 범위 안 평균 건수. 기록이 없으면 null */
  avgCount: number | null;
  /** 범위 안 마지막 등급. 기록이 없으면 null */
  level: Level | null;
}
export interface FlowNetworkLink {
  /** 앞 구간 (노드 순서 기준) */
  source: ClusterId;
  /** 뒤 구간 */
  target: ClusterId;
  /** 시차 상관 계수 (-1~1). 추정 연관 */
  r: number;
  /** 앞 구간 변화가 뒤 구간에 나타나기까지의 시차(분, 10분 단위) */
  lagMin: number;
  /** 상관을 계산한 표본 수 (10분 칸 수) */
  n: number;
}
export interface FlowNetwork {
  date: string;
  from: string;
  to: string;
  estimated: true;
  label: string;
  params: { minR: number; maxLagMin: number; minSamples: number; stepMin: number };
  /** 범위 안 기록이 있는 10분 칸 수 */
  samples: number;
  nodes: FlowNetworkNode[];
  links: FlowNetworkLink[];
}
