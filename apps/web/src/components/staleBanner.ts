import { kstHm, type Snapshot } from '@ax/shared';
import type { Conn } from '../api';

/** 수집 이상일 때 인도장 예측의 권고에 붙이는 문구 */
export const STALE_FORECAST_NOTE = '수집 지연으로 예측이 정확하지 않을 수 있습니다';

/**
 * 스냅샷 수치의 기준 시각(KST HH:MM) = 마지막 성공 수집 시각. 수집에 한 번도 성공하지 못했으면 null.
 * asOf는 수집이 멈춰도 흘러가므로 지연(lagSec)만큼 되돌린다.
 */
function dataTime(snap: Pick<Snapshot, 'asOf' | 'collector'>): string | null {
  if (snap.collector.lastPollAt === null) return null;
  const t = Date.parse(snap.asOf) - snap.collector.lagSec * 1000;
  return Number.isNaN(t) ? null : kstHm(t);
}

/**
 * 화면 상단 띠의 문구. 띠가 필요 없으면 null.
 * 수집 이상 판정은 서버가 한다 (`collector.stale`). 여기서는 문장으로 옮기기만 한다.
 */
export function staleBanner(snap: Pick<Snapshot, 'asOf' | 'collector'> | null, conn: Conn): string | null {
  const at = snap ? dataTime(snap) : null;
  if (conn === 'error') return at ? `서버와 연결이 끊겼습니다. 아래 수치는 ${at} 기준입니다.` : '서버와 연결이 끊겼습니다.';
  if (!snap?.collector.stale) return null;
  if (!at) return '데이터 수집에 아직 한 번도 성공하지 못했습니다. 아래 수치는 현재 상황이 아닙니다.';
  return `데이터 수집이 ${snap.collector.staleMin}분째 멈춰 있습니다. 아래 수치는 ${at} 기준입니다.`;
}
