/**
 * 화면 시계 (순수 함수): 마지막으로 받은 스냅샷 시각(asOf)에서 받은 뒤 지난 실제 시간만큼 늘린다.
 * mock 빨리 감기에서는 배속(collector.sim.speed)을 곱하고, 기간 끝을 넘지 않으며, 끝났으면 멈춘다 — 서버 simClock.clockNow와 같은 규칙.
 * 실제 Gateway · 시뮬레이터 정보 없음은 1배(지금과 같다).
 */
import { kstDayStart, type Snapshot } from '@ax/shared';

const DAY_MS = 86_400_000;

export interface ClockAnchor {
  /** 스냅샷 시각 (epoch ms) */
  asOfMs: number;
  /** 받은 실제 시각 (브라우저 시계) */
  at: number;
  /** null이면 1배 */
  sim: { speed: number; ended: boolean; endMs: number } | null;
}

type ClockSnap = Pick<Snapshot, 'asOf'> & { collector: Pick<Snapshot['collector'], 'mode' | 'sim'> };

/** 스냅샷과 받은 실제 시각으로 시계 기준을 만든다. 기간 끝 = 진행 중인 날 0시 + (days − dayIndex)일 */
export function clockAnchorOf(snap: ClockSnap, at: number): ClockAnchor {
  const asOfMs = Date.parse(snap.asOf);
  const s = snap.collector.mode === 'mock' ? snap.collector.sim : null;
  return {
    asOfMs,
    at,
    sim: s ? { speed: s.speed, ended: s.ended, endMs: kstDayStart(asOfMs) + (s.days - s.dayIndex) * DAY_MS } : null,
  };
}

/** wall(브라우저 시계) 시점의 화면 시각. 기준이 없으면 wall */
export function clockNow(a: ClockAnchor | null, wall: number): number {
  if (!a) return wall;
  if (!a.sim) return a.asOfMs + (wall - a.at);
  if (a.sim.ended) return a.asOfMs;
  return Math.min(a.asOfMs + Math.max(0, wall - a.at) * a.sim.speed, Math.max(a.asOfMs, a.sim.endMs));
}
