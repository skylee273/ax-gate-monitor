/**
 * 데모 스냅샷 진행 (순수 함수). 목업 · ?fixture 화면에서 FIXTURE_TICK_MS마다 수집이 새로 온 것처럼 숫자 · 등급 · 히트맵 현재 칸을 조금씩 바꿔
 * 바뀐 칸 하이라이트 · 숫자 굴리기를 볼 수 있게 한다. 무작위 없이 회차(tick)만으로 정해진다. 실제 집계가 아니다.
 * 회차마다 원본(tick 0)에서 다시 계산하므로 오래 켜 두어도 값이 한쪽으로 흘러가지 않는다.
 */
import { levelOf, toIsoKst, type ClusterId, type Settings, type Snapshot } from '@ax/shared';

export const FIXTURE_TICK_MS = 5000;
/** 체류 빌 증감표: (회차 + 구간 순번) % 6 */
const COUNT_DELTA = [0, 3, -2, 4, -1, 2];
/** 히트맵 현재 시각 칸 배율: (회차 + 행 순번) % 6 — 칸 하이라이트 · 색 전환을 볼 수 있게 */
const HEAT_FACTOR = [1, 1.15, 0.9, 1.25, 0.95, 1.1];
/** 1시간 인도 증감: 회차 % 4 */
const DELIVERED_DELTA = [0, 2, 5, 3];
/** 등급이 원활 → 주의 → 정체 → 주의 → 원활로 도는 구간 */
export const LEVEL_CYCLE_ID: ClusterId = 'gT1W';

/** 회차 % 4에 따른 등급 순환 구간의 비율. 0은 원래 값, 경계는 설정에서 */
function cycleRatio(phase: number, base: number, t: Settings['thresholds']): number {
  if (phase === 0) return base;
  const mid = (t.warn + t.jam) / 2;
  return phase === 2 ? t.jam + 0.15 : mid;
}

export function advanceFixture(base: Snapshot, tick: number, settings: Settings = base.settings): Snapshot {
  if (tick <= 0) return base;
  const shift = tick * FIXTURE_TICK_MS;
  const iso = (s: string) => toIsoKst(Date.parse(s) + shift);
  const stageDelta = new Map<number, number>();
  let total = 0;

  const clusters = base.clusters.map((c, i) => {
    const d = COUNT_DELTA[(tick + i) % COUNT_DELTA.length];
    total += d;
    stageDelta.set(c.stage, (stageDelta.get(c.stage) ?? 0) + d);
    // 첫 체류 행에 증감을 얹어 행 합과 구간 체류 빌이 맞게 둔다
    const first = c.rows.findIndex((r) => r.avgDwellMin != null);
    let rows = c.rows.map((r, k) => (k === first ? { ...r, count: r.count + d } : r));
    let next = { ...c, count: c.count + d, rows };
    if (c.id === LEVEL_CYCLE_ID) {
      const ratio = cycleRatio(tick % 4, c.ratio, settings.thresholds);
      const k = c.ratio ? ratio / c.ratio : 1;
      rows = rows.map((r) => (r.avgDwellMin == null ? r : { ...r, avgDwellMin: r.avgDwellMin * k, level: levelOf((r.avgDwellMin * k) / c.sla, settings.thresholds) }));
      next = { ...next, rows, ratio, avgDwellMin: ratio * c.sla, level: levelOf(ratio, settings.thresholds) };
    }
    return next;
  });

  const ci = base.heatmap.hours.indexOf(base.heatmap.currentHour);
  const heatmap = {
    ...base.heatmap,
    rows: base.heatmap.rows.map((r, j) => ({
      ...r,
      cells: r.cells.map((v, i) => (i === ci && v != null ? v * HEAT_FACTOR[(tick + j) % HEAT_FACTOR.length] : v)),
    })),
  };

  return {
    ...base,
    settings,
    heatmap,
    asOf: iso(base.asOf),
    collector: { ...base.collector, lastPollAt: base.collector.lastPollAt && iso(base.collector.lastPollAt) },
    kpi: { ...base.kpi, inProcess: base.kpi.inProcess + total, delivered1h: base.kpi.delivered1h + DELIVERED_DELTA[tick % DELIVERED_DELTA.length] },
    clusters,
    stages: base.stages.map((s) => ({ ...s, count: s.count + (stageDelta.get(s.stage) ?? 0) })),
  };
}
