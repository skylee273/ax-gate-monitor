import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { CLUSTERS, DEFAULT_SETTINGS, GATES, SETTINGS_RANGE, type ClusterId, type GateCode, type SettingRange, type Settings } from '@ax/shared';

/** 범위는 화면과 함께 쓰는 SETTINGS_RANGE(packages/shared) 한 곳에서 온다 */
const R = SETTINGS_RANGE;
const num = (r: SettingRange) => (r.int ? z.number().int() : z.number()).min(r.min).max(r.max);

const GateOpsSchema = z.object({ counters: num(R.counters), perCounterPerHour: num(R.perCounterPerHour) });
const GATE_CODES = Object.keys(GATES) as GateCode[];

const BaseSchema = z.object({
    sla: z.object(Object.fromEntries(CLUSTERS.map((c) => [c.id, num(R.sla)])) as Record<ClusterId, z.ZodNumber>),
    thresholds: z.object({ warn: num(R.threshold), jam: num(R.threshold) }),
    vocBadgeMin: num(R.vocBadgeMin),
    vocSpikeRatio: num(R.vocSpikeRatio),
    riskWindowMin: num(R.riskWindowMin),
    gates: z.object(Object.fromEntries(GATE_CODES.map((g) => [g, GateOpsSchema])) as Record<GateCode, typeof GateOpsSchema>),
    targetWaitMin: num(R.targetWaitMin),
    pickupLead: z.object({ medianMin: num(R.leadMedianMin), spreadMin: num(R.leadSpreadMin) }),
  onePack: z.object({ minSample: num(R.onePackMinSample), mergeMinPerBill: num(R.onePackMergeMinPerBill) }),
});

const SettingsSchema = BaseSchema.refine((s) => s.thresholds.warn < s.thresholds.jam, {
  message: '주의 경계는 정체 경계보다 작아야 합니다',
  path: ['thresholds'],
});

/** 파일 전체를 쓸 수 없을 때(JSON이 깨졌거나 객체가 아님)의 경고 경로 */
export const SETTINGS_WHOLE_FILE = '(전체)';

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * 스키마를 따라 내려가며 항목마다 고른다 (결정 #53): 맞으면 파일 값, 범위 밖 · 형식이 틀리면 기본값 + 경고, 없으면 기본값(경고 없음 —
 * 이전 형식 파일의 새 항목), 스키마에 없는 항목은 버리고 경고. 경고 순서는 객체마다 아는 항목(정의 순서, 안쪽 먼저) 다음 모르는 항목.
 */
function pick(schema: z.ZodType, def: unknown, raw: unknown, path: string[], warnings: string[]): unknown {
  if (raw === undefined) return structuredClone(def);
  if (schema instanceof z.ZodObject) {
    if (!isPlainObject(raw)) {
      warnings.push(path.join('.'));
      return structuredClone(def);
    }
    const shape = schema.shape as Record<string, z.ZodType>;
    const d = def as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(shape)) out[k] = pick(shape[k]!, d[k], raw[k], [...path, k], warnings);
    for (const k of Object.keys(raw)) if (!(k in shape)) warnings.push([...path, k].join('.'));
    return out;
  }
  if (schema.safeParse(raw).success) return raw;
  warnings.push(path.join('.'));
  return structuredClone(def);
}

/**
 * 파일에서 읽은 값을 설정으로 고친다 (순수 함수). 범위 밖 · 형식이 틀린 · 모르는 항목만 기본값으로 바꾸거나 버리고 나머지는 살린다 (결정 #53).
 * 주의 경계 ≥ 정체 경계면 경계 둘을 기본값으로 (경로 thresholds). 값이 객체가 아니면 전체 기본값.
 * 경고는 항목 경로만 담는다 — 값은 담지 않는다.
 */
export function repairSettings(raw: unknown): { value: Settings; warnings: string[] } {
  if (!isPlainObject(raw)) return { value: structuredClone(DEFAULT_SETTINGS), warnings: [SETTINGS_WHOLE_FILE] };
  const warnings: string[] = [];
  const value = pick(BaseSchema, DEFAULT_SETTINGS, raw, [], warnings) as Settings;
  if (!(value.thresholds.warn < value.thresholds.jam)) {
    // 개별 항목을 기본값으로 바꾼 뒤에도 어긋날 수 있으므로 경로가 이미 있어도 둘 다 기본값으로 되돌린다
    value.thresholds = structuredClone(DEFAULT_SETTINGS.thresholds);
    for (const p of ['thresholds.warn', 'thresholds.jam']) if (warnings.includes(p)) warnings.splice(warnings.indexOf(p), 1);
    warnings.push('thresholds');
  }
  return { value: SettingsSchema.parse(value), warnings };
}

export class SettingsStore {
  private value: Settings = structuredClone(DEFAULT_SETTINGS);
  /** 마지막으로 읽은 파일에서 기본값으로 바꾸거나 버린 항목 경로 (결정 #53). 저장에 성공하면 비운다 */
  private loadWarnings: string[] = [];
  constructor(private file: string) {}

  async load() {
    let text: string | null = null;
    try {
      text = await readFile(this.file, 'utf8');
    } catch {
      // 파일이 없으면(처음 실행) 경고 없이 기본값
    }
    let raw: unknown = undefined;
    if (text !== null) {
      try {
        raw = JSON.parse(text);
      } catch {
        raw = null; // 깨진 파일: 전체 기본값 + 경고
      }
    }
    if (raw === undefined) {
      this.value = structuredClone(DEFAULT_SETTINGS);
      this.loadWarnings = [];
    } else {
      const r = repairSettings(raw);
      this.value = r.value;
      this.loadWarnings = r.warnings;
      // 항목 경로만 남긴다 — 값은 로그에 남기지 않는다
      if (r.warnings.length) console.warn(`[settings] 설정 파일의 다음 항목을 기본값으로 바꿨거나 버렸습니다: ${r.warnings.join(', ')}`);
    }
    return this.value;
  }

  get() {
    return this.value;
  }

  /** 마지막으로 읽은 설정 파일에서 기본값으로 바꾸거나 버린 항목 경로 목록 (화면 알림용, 결정 #53) */
  warnings(): string[] {
    return [...this.loadWarnings];
  }

  /** 검증 실패 시 ZodError를 던진다 */
  async save(next: unknown) {
    const parsed = SettingsSchema.parse(next);
    this.value = parsed;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(parsed, null, 2));
    this.loadWarnings = [];
    return parsed;
  }
}
