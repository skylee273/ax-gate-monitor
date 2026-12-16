import { levelOf, type Insight, type InsightCause, type Level, type Settings, type Snapshot } from '@ax/shared';
import type { Conn } from '../api';
import { num, signed, timeHms } from '../format';

/** 관제 탭 · 머리의 판정 · 문구 (순수 함수). 결정표 docs/explain/decisions-58.md */

type Thresholds = Settings['thresholds'];
type Collector = Snapshot['collector'];

/** 평시 기준선이 없을 때의 표시 (결정 #7) */
export const NO_BASELINE = '— (평시 없음)';

/** 머리 LIVE 표시의 툴팁. 마지막 수집 시각은 KST HH:MM:SS (결정 #2) */
export function headerTip(col: Collector | undefined, disconnected: boolean): string {
  const last = col?.lastPollAt ? timeHms(col.lastPollAt) : '-';
  if (col?.error) return `수집 오류: ${col.error}`;
  if (col?.stale) return `마지막 수집 ${last} · 지연 ${col.lagSec}초`;
  if (disconnected) return '서버 스트림 재연결 중';
  return `마지막 수집 ${last} · 추적 빌 ${num(col?.billsTracked ?? 0)}건`;
}

/**
 * 리드타임 표시 (결정 #9 · #10). 서버는 집계한 빌이 0건이면 0을 보낸다 — 실제 평균이 0분일 수는 없으므로 0은 "—"로 쓴다
 */
export const leadText = (min: number) => (min > 0 ? `${num(min)}분` : '—');

/**
 * 히트맵 색 칸 (결정 #4): 0 = 100% 미만, 1 = 100%~주의 경계, 2 = 주의~정체 경계, 3 = 정체 경계 초과.
 * 경계값은 levelOf와 같이 아래 칸에 넣는다 (주의 경계와 같으면 원활 쪽). 주의 · 정체 판정이 100%보다 우선한다
 */
export function heatBin(r: number, t: Thresholds): 0 | 1 | 2 | 3 {
  if (r > t.jam) return 3;
  if (r > t.warn) return 2;
  return r >= 1 ? 1 : 0;
}

const pctLabel = (r: number) => `${Math.round(r * 1000) / 10}`;
/** 히트맵 범례 — heatBin과 같은 경계 숫자 */
export function heatLegend(t: Thresholds): [string, string, string, string] {
  const w = pctLabel(t.warn), j = pctLabel(t.jam);
  return ['100% 미만', `100~${w}%`, `${w}~${j}%`, `${j}% 초과`];
}

/** 미인도 · 반입 행: 체류가 아니라 건수를 평시와 견준 값이다 (결정 #5) */
const COUNT_ROWS = new Set(['P15', 'P16', 'P17']);
export const isCountRow = (processStateId: string) => COUNT_ROWS.has(processStateId);

/** 히트맵 칸 툴팁 */
export function heatCellTitle(processStateId: string, processState: string, hour: number, v: number | null, future: boolean): string {
  const val = v == null ? '데이터 없음' : `${isCountRow(processStateId) ? '평시 대비' : 'SLA'} ${Math.round(v * 100)}%`;
  return `${processState} ${hour}시 · ${val}${future ? ' (예측)' : ''}`;
}

/** VOC 평시 대비 증감 (결정 #7) */
export const vsBaselineText = (pct: number | null) => (pct == null ? NO_BASELINE : signed(pct, '%'));

/** 구간 VOC 막대의 평시 표시 */
export const vocBaselineTitle = (b: number | null) => (b == null ? '평시 없음' : `평시 ${b}건`);

/**
 * 단계별 체류 현재 vs 평시 (결정 #7 · #8). level = levelOf(현재 ÷ 평시, 설정 경계).
 * 평시가 없으면(null) 판정 없이 "— (평시 없음)", 평시 0분이면 비율이 없어 판정만 하지 않는다
 */
export function stageCompareView(c: { currentMin: number; baselineMin: number | null }, t: Thresholds): { level: Level | null; diffText: string } {
  if (c.baselineMin == null) return { level: null, diffText: NO_BASELINE };
  const level = c.baselineMin > 0 ? levelOf(c.currentMin / c.baselineMin, t) : null;
  // 먼저 반올림해 −0.03분이 "0분"(부호 없음)으로 보이지 않게 한다
  return { level, diffText: signed(Math.round(c.currentMin - c.baselineMin), '분') };
}

/** 원인 목록 한 줄 (결정 #11): 순위 + 근거 문장. 비율(%)은 단위가 다른 무게를 섞은 값이라 싣지 않는다 */
export interface CauseRow {
  rank: number;
  title: string;
  detail: string;
  /** 근거 수치 한 줄. 없으면(AI · 에이전트 원인) null — 근거는 detail에 있다 */
  evidence: string | null;
}
export const causeRows = (causes: InsightCause[]): CauseRow[] =>
  [...causes].sort((a, b) => a.rank - b.rank).map((c) => ({ rank: c.rank, title: c.title, detail: c.detail, evidence: c.evidence ?? null }));

/**
 * 화면에 보일 인사이트 (결정 #14). 스냅샷 인사이트가 에이전트 출처면(서버가 신선한 결과만 싣는다) 그것을 쓴다.
 * 그 밖에는 수동 "다시 분석" 결과와 받은 시각이 늦은 쪽 — 서버가 만든 인사이트는 generatedAt이 곧 만든(받은) 시각이다
 */
export function pickInsight(snapInsight: Insight | null, manual: Insight | null): Insight | null {
  if (!snapInsight) return manual;
  if (!manual || snapInsight.source === 'agents') return snapInsight;
  return Date.parse(manual.generatedAt) > Date.parse(snapInsight.generatedAt) ? manual : snapInsight;
}

/**
 * 이벤트 로그 · VOC 피드의 "수신 중" 표시 (결정 #20). 서버 스트림이 열려 있고 수집 지연(오류 포함)이 아닐 때만 live
 */
export function liveStatus(conn: Conn, col: Collector | undefined): { live: boolean; text: string } {
  if (conn === 'fixture') return { live: false, text: '데모 데이터' };
  if (conn === 'error') return { live: false, text: '연결 끊김' };
  if (conn === 'connecting' || !col) return { live: false, text: '연결 중' };
  if (col.stale || col.error) return { live: false, text: '수집 지연' };
  return { live: true, text: '수신 중' };
}
