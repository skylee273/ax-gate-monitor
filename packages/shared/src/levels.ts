import { CLUSTERS, type ClusterId } from './clusters.js';
import type { Level, Settings } from './types.js';

export function levelOf(ratio: number, t: Settings['thresholds']): Level {
  if (ratio > t.jam) return 'jam';
  if (ratio > t.warn) return 'warn';
  return 'ok';
}

export const DEFAULT_SETTINGS: Settings = {
  sla: Object.fromEntries(CLUSTERS.map((c) => [c.id, c.defaultSla])) as Record<ClusterId, number>,
  thresholds: { warn: 1.1, jam: 1.4 },
  vocBadgeMin: 5,
  vocSpikeRatio: 2.5,
  riskWindowMin: 120,
};

export const LEVEL_LABEL: Record<Level, string> = { ok: '원활', warn: '주의', jam: '정체' };
