import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@ax/shared';
import { SettingsStore } from '../settings.js';

let dir: string;
let file: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'set-')); file = join(dir, 'settings.json'); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const OLD = { sla: { shop: 18, gT1E: 45 }, thresholds: { warn: 1.2, jam: 1.6 }, vocBadgeMin: 7, vocSpikeRatio: 3, riskWindowMin: 90 };

describe('설정 확장과 이전 파일 호환', () => {
  it('기본값', () => {
    const s = DEFAULT_SETTINGS as any;
    expect(s.gates).toEqual({
      T1E: { counters: 6, perCounterPerHour: 40 }, T1W: { counters: 4, perCounterPerHour: 40 },
      CON: { counters: 3, perCounterPerHour: 40 }, T2: { counters: 5, perCounterPerHour: 40 },
    });
    expect(s.targetWaitMin).toBe(10);
  });
  it('이전 형식 파일: 기존 값 유지 + 새 항목 기본값', async () => {
    await writeFile(file, JSON.stringify(OLD));
    const s = (await new SettingsStore(file).load()) as any;
    expect(s.sla.shop).toBe(18);
    expect(s.sla.gT1E).toBe(45);
    expect(s.sla.tcenter).toBe(DEFAULT_SETTINGS.sla.tcenter);
    expect(s.thresholds).toEqual({ warn: 1.2, jam: 1.6 });
    expect(s.vocBadgeMin).toBe(7);
    expect(s.riskWindowMin).toBe(90);
    expect(s.gates).toEqual((DEFAULT_SETTINGS as any).gates);
    expect(s.targetWaitMin).toBe(10);
  });
  it('일부 인도장만 있으면 나머지는 기본값', async () => {
    await writeFile(file, JSON.stringify({ ...OLD, gates: { T1E: { counters: 9, perCounterPerHour: 55 } }, targetWaitMin: 15 }));
    const s = (await new SettingsStore(file).load()) as any;
    expect(s.gates.T1E).toEqual({ counters: 9, perCounterPerHour: 55 });
    expect(s.gates.T1W).toEqual({ counters: 4, perCounterPerHour: 40 });
    expect(s.gates.T2).toEqual({ counters: 5, perCounterPerHour: 40 });
    expect(s.targetWaitMin).toBe(15);
    expect(s.vocBadgeMin).toBe(7);
  });
  it('범위를 벗어난 값은 저장 거절', async () => {
    const store = new SettingsStore(file);
    const good = structuredClone(await store.load()) as any;
    const bad = (patch: (s: any) => void) => { const s = structuredClone(good); patch(s); return s; };
    await expect(store.save(bad((s) => { s.gates.T1E.counters = 0; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { s.gates.T2.counters = 51; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { s.gates.CON.counters = 2.5; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { s.gates.T1W.perCounterPerHour = 301; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { s.targetWaitMin = 0; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { s.targetWaitMin = 121; }))).rejects.toThrow();
    await expect(store.save(bad((s) => { delete s.gates.T2; }))).rejects.toThrow();
  });
  it('저장 후 다시 읽으면 유지된다', async () => {
    const store = new SettingsStore(file);
    const next = structuredClone(await store.load()) as any;
    next.gates.T1E = { counters: 8, perCounterPerHour: 36 };
    next.targetWaitMin = 12;
    await store.save(next);
    expect(JSON.parse(await readFile(file, 'utf8')).gates.T1E.counters).toBe(8);
    const again = (await new SettingsStore(file).load()) as any;
    expect(again.gates.T1E).toEqual({ counters: 8, perCounterPerHour: 36 });
    expect(again.targetWaitMin).toBe(12);
  });
  it('깨진 파일은 기본값', async () => {
    await writeFile(file, '{ not json');
    expect(await new SettingsStore(file).load()).toEqual(DEFAULT_SETTINGS);
  });
  it('기본값 객체가 오염되지 않는다', async () => {
    await writeFile(file, JSON.stringify({ ...OLD, gates: { T1E: { counters: 9, perCounterPerHour: 55 } } }));
    await new SettingsStore(file).load();
    expect((DEFAULT_SETTINGS as any).gates.T1E).toEqual({ counters: 6, perCounterPerHour: 40 });
  });
});
