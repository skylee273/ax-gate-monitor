import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CLUSTERS, DEFAULT_SETTINGS, GATES, SETTINGS_RANGE, type ClusterId, type GateCode, type SettingRange, type Settings } from '@ax/shared';

/** 범위는 화면과 함께 쓰는 SETTINGS_RANGE(packages/shared) 한 곳에서 온다 */
const R = SETTINGS_RANGE;
const num = (r: SettingRange) => (r.int ? z.number().int() : z.number()).min(r.min).max(r.max);

const GateOpsSchema = z.object({ counters: num(R.counters), perCounterPerHour: num(R.perCounterPerHour) });
const GATE_CODES = Object.keys(GATES) as GateCode[];

const SettingsSchema = z
  .object({
    sla: z.object(Object.fromEntries(CLUSTERS.map((c) => [c.id, num(R.sla)])) as Record<ClusterId, z.ZodNumber>),
    thresholds: z.object({ warn: num(R.threshold), jam: num(R.threshold) }),
    vocBadgeMin: num(R.vocBadgeMin),
    vocSpikeRatio: num(R.vocSpikeRatio),
    riskWindowMin: num(R.riskWindowMin),
    gates: z.object(Object.fromEntries(GATE_CODES.map((g) => [g, GateOpsSchema])) as Record<GateCode, typeof GateOpsSchema>),
    targetWaitMin: num(R.targetWaitMin),
    pickupLead: z.object({ medianMin: num(R.leadMedianMin), spreadMin: num(R.leadSpreadMin) }),
    onePack: z.object({ minSample: num(R.onePackMinSample), mergeMinPerBill: num(R.onePackMergeMinPerBill) }),
  })
  .refine((s) => s.thresholds.warn < s.thresholds.jam, { message: '주의 경계는 정체 경계보다 작아야 합니다', path: ['thresholds'] });

/** 파일에 없는 항목을 기본값으로 채운다. 이전 형식(예측 항목 · 원패킹 기준 없음)의 settings.json도 읽을 수 있게 한다 */
function withDefaults(raw: Partial<Settings>): unknown {
  const d = DEFAULT_SETTINGS;
  return {
    ...d,
    ...raw,
    sla: { ...d.sla, ...raw.sla },
    gates: Object.fromEntries(GATE_CODES.map((g) => [g, { ...d.gates[g], ...raw.gates?.[g] }])),
    pickupLead: { ...d.pickupLead, ...raw.pickupLead },
    onePack: { ...d.onePack, ...raw.onePack },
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
