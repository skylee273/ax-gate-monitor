/**
 * 시뮬레이터(mock) 빨리 감기용 수집 주기 · 시계 (순수 함수). 시각은 인자로 받는다.
 * 실제 Gateway 모드는 시뮬레이터 정보(sim)가 null이라 지금 동작(간격 = pollMs, 시계 1배) 그대로다.
 */
import { parseDbTime } from '@ax/shared';

/** 수집 한 번에 건너뛰는 시뮬레이터 시간의 상한(분) */
export const SIM_STEP_MAX_MIN = 5;
/** 배속이 아주 높아도 이보다 자주 수집하지 않는다 (ms) */
export const SIM_POLL_MIN_MS = 250;

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;

/**
 * 실제 수집 간격(ms). 시뮬레이터가 돌고 있으면 `max(minMs, min(pollMs, stepMaxMin분 ÷ speed))`(내림),
 * 시뮬레이터 정보가 없거나(실제 Gateway) 기간이 끝나 시각이 멈췄으면 pollMs.
 */
export function pollIntervalMs(
  pollMs: number,
  sim: { speed: number; ended: boolean } | null,
  o: { stepMaxMin?: number; minMs?: number } = {},
): number {
  if (!sim || sim.ended || !(sim.speed > 0)) return pollMs;
  const step = Math.floor(((o.stepMaxMin ?? SIM_STEP_MAX_MIN) * MIN_MS) / sim.speed);
  return Math.max(o.minMs ?? SIM_POLL_MIN_MS, Math.min(pollMs, step));
}

/** 다음 tick까지 기다릴 시간: 간격에서 이번 tick이 걸린 시간을 뺀다. 넘었으면 0 (끝나자마자, 겹쳐 돌지 않는다) */
export function nextTickDelayMs(intervalMs: number, elapsedMs: number): number {
  return Math.max(0, intervalMs - elapsedMs);
}

/** 시뮬레이션 기간 끝 (시작일 0시 + days일). day는 진행 중인 날 YYYYMMDD, dayIndex는 그 순번(0부터) */
export function simEndMs(info: { day: string; dayIndex: number; days: number }): number {
  return parseDbTime(info.day) + (info.days - info.dayIndex) * DAY_MS;
}

/**
 * 수집 사이의 현재 시각: 마지막 수집의 asOf에서 서버 시계로 지난 시간만큼 늘린다.
 * 시뮬레이터면 배속을 곱하고 기간 끝을 넘지 않으며, 끝났으면 asOf에 멈춘다. 없으면(실제 Gateway) 1배.
 */
export function clockNow(
  asOfMs: number, asOfAt: number, wall: number,
  sim: { speed: number; ended: boolean; endMs: number } | null,
): number {
  if (!sim) return asOfMs + (wall - asOfAt);
  if (sim.ended) return asOfMs;
  return Math.min(asOfMs + Math.max(0, wall - asOfAt) * sim.speed, Math.max(asOfMs, sim.endMs));
}
