/**
 * 히트맵 칸 근거 (E11, 순수 함수): 처리상태 × 시각 칸을 누르면 칸 옆 카드에 보여 줄 줄.
 * 칸 값(비율)은 스냅샷 그대로이며, 체류 빌은 지금 칸에서만 구간 상세 표(clusters[].rows)의 같은 처리상태 건수를 더해 보여 준다
 * (히트맵에는 시간대별 건수가 없다). 지금 시각 이후 칸은 예측(추정).
 */
import type { ClusterId, Settings } from '@ax/shared';
import { cellTone, type Tone } from '../motion/tone';
import { linkedClusters } from '../motion/explore';
import { isCountRow } from './monitorText';

export interface HeatCellDetail {
  title: string;
  ratio: number | null;
  /** 비율의 기준: 체류 행 = SLA, 미인도 · 반입 행 = 평시 건수 (결정 #5) */
  basis: 'SLA' | '평시';
  tone: Tone;
  when: 'past' | 'now' | 'future';
  /** [이름, 값] */
  lines: [string, string][];
  clusters: ClusterId[];
}

type Row = { processStateId: string; processState: string; cells: (number | null)[] };
type HeatAxis = { hours: number[]; currentHour: number };
type ClusterLite = { id: ClusterId; name: string; rows: readonly { processStateId: string; count: number }[] };

export function heatCellDetail(row: Row, col: number, heat: HeatAxis, t: Settings['thresholds'], clusters: readonly ClusterLite[]): HeatCellDetail {
  const h = heat.hours[col];
  const v = row.cells[col] ?? null;
  const when = h > heat.currentHour ? 'future' : h === heat.currentHour ? 'now' : 'past';
  const count = isCountRow(row.processStateId);
  const basis = count ? '평시' : 'SLA';
  const ids = linkedClusters(row.processStateId, clusters);
  const names = clusters.filter((c) => ids.includes(c.id)).map((c) => c.name);
  const sum = clusters.reduce((s, c) => s + c.rows.filter((r) => r.processStateId === row.processStateId).reduce((a, r) => a + r.count, 0), 0);
  const fut = when === 'future' ? ' (예측)' : '';
  const valueText = v == null ? '데이터 없음' : `${Math.round(v * 100)}%`;
  const countText = when === 'now' ? `${sum.toLocaleString('ko-KR')}건 (지금 · 구간 표 합)` : '— (시간대별 건수 자료 없음)';
  const lines: [string, string][] = count
    ? [[`평시 대비 건수${fut}`, valueText], ['건수', countText], ['SLA 대비', '— (건수 행)']]
    : [[`SLA 대비${fut}`, valueText], ['체류 빌', countText], ['평시 대비', '— (이 칸은 SLA 기준)']];
  lines.push(['구간', names.length ? names.join(' · ') : '—']);
  return { title: `${row.processState} · ${h}시`, ratio: v, basis, tone: cellTone(v, t), when, lines, clusters: ids };
}
