import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CLUSTERS, DEFAULT_SETTINGS, type ClusterId, type Settings } from '@ax/shared';

const SettingsSchema = z
  .object({
    sla: z.object(Object.fromEntries(CLUSTERS.map((c) => [c.id, z.number().min(1).max(600)])) as Record<ClusterId, z.ZodNumber>),
    thresholds: z.object({ warn: z.number().min(0.5).max(5), jam: z.number().min(0.5).max(5) }),
    vocBadgeMin: z.number().int().min(1).max(100),
    vocSpikeRatio: z.number().min(1).max(20),
    riskWindowMin: z.number().int().min(15).max(480),
  })
  .refine((s) => s.thresholds.warn < s.thresholds.jam, { message: '주의 경계는 정체 경계보다 작아야 합니다', path: ['thresholds'] });

export class SettingsStore {
  private value: Settings = structuredClone(DEFAULT_SETTINGS);
  constructor(private file: string) {}

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      this.value = SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...raw, sla: { ...DEFAULT_SETTINGS.sla, ...raw.sla } });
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
