/**
 * 수집 상태 판정 (순수 함수). 시각은 인자로 받는다.
 * 수집 지연 기준은 여기 한 곳에만 둔다: 화면(머리말 · 띠)과 에이전트용 자료는 `Snapshot.collector.stale`을 그대로 쓴다.
 */

/** 마지막 성공 수집이 수집 주기의 이 배수보다 오래됐으면 수집 이상으로 본다 (주기 60초 → 180초) */
export const STALE_POLL_MULTIPLE = 3;

const MIN_MS = 60_000;

/**
 * @param lastOkAt 마지막으로 수집에 성공한 시각 (epoch ms). 한 번도 성공하지 못했으면 null
 * @param now 현재 시각 (epoch ms, lastOkAt과 같은 시계)
 * @param pollMs 수집 주기 (ms)
 * @returns stale: 수집 이상 여부 · staleMin: 마지막 성공 수집 이후 지난 분(내림).
 *          한 번도 성공하지 못했으면 stale이고, 멈춘 시간을 잴 수 없어 staleMin은 0이다
 */
export function isStale(lastOkAt: number | null, now: number, pollMs: number): { stale: boolean; staleMin: number } {
  if (lastOkAt === null) return { stale: true, staleMin: 0 };
  const elapsed = Math.max(0, now - lastOkAt);
  return { stale: elapsed > pollMs * STALE_POLL_MULTIPLE, staleMin: Math.floor(elapsed / MIN_MS) };
}
