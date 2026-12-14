import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CLUSTERS, DEFAULT_SETTINGS, GATES, type ClusterId, type GateCode, type Settings } from '@ax/shared';

const GateOpsSchema = z.object({ counters: z.number().int().min(1).max(50), perCounterPerHour: z.number().min(1).max(300) });
const GATE_CODES = Object.keys(GATES) as GateCode[];

const SettingsSchema = z
  .object({
    sla: z.object(Object.fromEntries(CLUSTERS.map((c) => [c.id, z.number().min(1).max(600)])) as Record<ClusterId, z.ZodNumber>),
    thresholds: z.object({ warn: z.number().min(0.5).max(5), jam: z.number().min(0.5).max(5) }),
    vocBadgeMin: z.number().int().min(1).max(100),
    vocSpikeRatio: z.number().min(1).max(20),
    riskWindowMin: z.number().int().min(15).max(480),
    gates: z.object(Object.fromEntries(GATE_CODES.map((g) => [g, GateOpsSchema])) as Record<GateCode, typeof GateOpsSchema>),
    targetWaitMin: z.number().min(1).max(120),
    pickupLead: z.object({ medianMin: z.number().min(10).max(600), spreadMin: z.number().min(1).max(300) }),
  })
  .refine((s) => s.thresholds.warn < s.thresholds.jam, { message: '주의 경계는 정체 경계보다 작아야 합니다', path: ['thresholds'] });

/** 파일에 없는 항목을 기본값으로 채운다. 이전 형식(예측 항목 없음)의 settings.json도 읽을 수 있게 한다 */
function withDefaults(raw: Partial<Settings>): unknown {
  const d = DEFAULT_SETTINGS;
  return {
    ...d,
    ...raw,
    sla: { ...d.sla, ...raw.sla },
    gates: Object.fromEntries(GATE_CODES.map((g) => [g, { ...d.gates[g], ...raw.gates?.[g] }])),
    pickupLead: { ...d.pickupLead, ...raw.pickupLead },
  };
}

export class SettingsStore {
  private value: Settings = structuredClone(DEFAULT_SETTINGS);
  constructor(private file: string) {}

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      this.value = SettingsSchema.parse(withDefaults(raw));
    } catch {
      this.value = structuredClone(DEFAULT_SETTINGS);
    }
    return this.value;
  }

  get() {
    return this.value;
  }

  /** 검증 실패 시 ZodError를 던진다 */
  async save(next: unknown) {
    const parsed = SettingsSchema.parse(next);
    this.value = parsed;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(parsed, null, 2));
    return parsed;
  }
}
