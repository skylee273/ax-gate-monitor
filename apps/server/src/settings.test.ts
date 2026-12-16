import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { DEFAULT_SETTINGS, SETTINGS_RANGE, type Settings } from '@ax/shared';
import { SettingsStore } from './settings.js';

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ax-settings-'));
  file = join(dir, 'settings.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const clone = (): Settings => structuredClone(DEFAULT_SETTINGS);

describe('예측 설정 기본값', () => {
  it('인도장 창구 · 목표 대기시간 · 선행시간 기본값(확인 전 임시값)', () => {
    expect(DEFAULT_SETTINGS.gates).toEqual({
      T1E: { counters: 6, perCounterPerHour: 40 },
      T1W: { counters: 4, perCounterPerHour: 40 },
      CON: { counters: 3, perCounterPerHour: 40 },
      T2: { counters: 5, perCounterPerHour: 40 },
    });
    expect(DEFAULT_SETTINGS.targetWaitMin).toBe(10);
    expect(DEFAULT_SETTINGS.pickupLead).toEqual({ medianMin: 100, spreadMin: 30 });
  });

  it('원패킹 분할 분석 기준 기본값(임시값)과 범위', () => {
    expect(DEFAULT_SETTINGS.onePack).toEqual({ minSample: 30, mergeMinPerBill: 4 });
    expect(SETTINGS_RANGE.onePackMinSample).toEqual({ min: 5, max: 1000, int: true });
    expect(SETTINGS_RANGE.onePackMergeMinPerBill).toEqual({ min: 0.5, max: 60, int: false });
  });
});

describe('SettingsStore.load', () => {
  it('파일이 없으면 기본값', async () => {
    const store = new SettingsStore(file);
    expect(await store.load()).toEqual(DEFAULT_SETTINGS);
  });

  it('새 항목이 없는 이전 형식 파일을 읽으면 기존 값은 유지하고 새 항목은 기본값으로 채운다', async () => {
    const old = {
      sla: { ...DEFAULT_SETTINGS.sla, shop: 33 },
      thresholds: { warn: 1.2, jam: 1.6 },
      vocBadgeMin: 7,
      vocSpikeRatio: 3,
      riskWindowMin: 90,
    };
    await writeFile(file, JSON.stringify(old));
    const store = new SettingsStore(file);
    const s = await store.load();
    expect(s.sla.shop).toBe(33);
    expect(s.thresholds).toEqual({ warn: 1.2, jam: 1.6 });
    expect(s.vocBadgeMin).toBe(7);
    expect(s.vocSpikeRatio).toBe(3);
    expect(s.riskWindowMin).toBe(90);
    expect(s.gates).toEqual(DEFAULT_SETTINGS.gates);
    expect(s.targetWaitMin).toBe(DEFAULT_SETTINGS.targetWaitMin);
    expect(s.pickupLead).toEqual(DEFAULT_SETTINGS.pickupLead);
    expect(s.onePack).toEqual(DEFAULT_SETTINGS.onePack);
    expect(store.get()).toEqual(s);
  });

  it('원패킹 기준(onePack)이 없는 예전 파일은 기본값으로 채우고, 일부만 있으면 빠진 값만 채운다', async () => {
    const { onePack: _dropped, ...old } = clone();
    old.targetWaitMin = 15;
    await writeFile(file, JSON.stringify(old));
    const a = await new SettingsStore(file).load();
    expect(a.targetWaitMin).toBe(15);
    expect(a.onePack).toEqual({ minSample: 30, mergeMinPerBill: 4 });
    expect(a.onePack).not.toBe(DEFAULT_SETTINGS.onePack);

    await writeFile(file, JSON.stringify({ ...old, onePack: { mergeMinPerBill: 6.5 } }));
    const b = await new SettingsStore(file).load();
    expect(b.targetWaitMin).toBe(15);
    expect(b.onePack).toEqual({ minSample: 30, mergeMinPerBill: 6.5 });
  });

  it('저장된 원패킹 기준이 범위 밖이면 파일 전체를 버리고 기본값으로 돌아간다 (기존 보정 방식)', async () => {
    await writeFile(file, JSON.stringify({ ...clone(), targetWaitMin: 15, onePack: { minSample: 4, mergeMinPerBill: 4 } }));
    expect(await new SettingsStore(file).load()).toEqual(DEFAULT_SETTINGS);
  });

  it('인도장 일부 · 선행시간 일부만 있는 파일도 빠진 부분만 기본값으로 채운다', async () => {
    await writeFile(file, JSON.stringify({ gates: { T1E: { counters: 9 } }, pickupLead: { medianMin: 80 } }));
    const s = await new SettingsStore(file).load();
    expect(s.gates.T1E).toEqual({ counters: 9, perCounterPerHour: 40 });
    expect(s.gates.T2).toEqual(DEFAULT_SETTINGS.gates.T2);
    expect(s.pickupLead).toEqual({ medianMin: 80, spreadMin: 30 });
  });

  it('읽은 값이 기본값 객체를 공유하지 않는다', async () => {
    await writeFile(file, JSON.stringify({ vocBadgeMin: 7 }));
    const s = await new SettingsStore(file).load();
    expect(s.gates).not.toBe(DEFAULT_SETTINGS.gates);
    expect(s.gates.T1E).not.toBe(DEFAULT_SETTINGS.gates.T1E);
  });
});

describe('SettingsStore.save', () => {
  const bad: [string, (s: Settings) => void][] = [
    ['counters 0', (s) => { s.gates.T1E.counters = 0; }],
    ['counters 51', (s) => { s.gates.T1W.counters = 51; }],
    ['counters 소수', (s) => { s.gates.CON.counters = 2.5; }],
    ['perCounterPerHour 0', (s) => { s.gates.T2.perCounterPerHour = 0; }],
    ['perCounterPerHour 301', (s) => { s.gates.T2.perCounterPerHour = 301; }],
    ['targetWaitMin 0', (s) => { s.targetWaitMin = 0; }],
    ['targetWaitMin 121', (s) => { s.targetWaitMin = 121; }],
    ['medianMin 9', (s) => { s.pickupLead.medianMin = 9; }],
    ['medianMin 601', (s) => { s.pickupLead.medianMin = 601; }],
    ['spreadMin 0', (s) => { s.pickupLead.spreadMin = 0; }],
    ['spreadMin 301', (s) => { s.pickupLead.spreadMin = 301; }],
    ['sla 0.5', (s) => { s.sla.gCon = 0.5; }],
    ['sla 601', (s) => { s.sla.gCon = 601; }],
    ['warn 0.49', (s) => { s.thresholds.warn = 0.49; }],
    ['jam 5.01', (s) => { s.thresholds.jam = 5.01; }],
    ['warn ≥ jam', (s) => { s.thresholds = { warn: 1.4, jam: 1.4 }; }],
    ['vocBadgeMin 0', (s) => { s.vocBadgeMin = 0; }],
    ['vocBadgeMin 101', (s) => { s.vocBadgeMin = 101; }],
    ['vocBadgeMin 소수', (s) => { s.vocBadgeMin = 2.5; }],
    ['vocSpikeRatio 0.9', (s) => { s.vocSpikeRatio = 0.9; }],
    ['vocSpikeRatio 20.1', (s) => { s.vocSpikeRatio = 20.1; }],
    ['riskWindowMin 14', (s) => { s.riskWindowMin = 14; }],
    ['riskWindowMin 481', (s) => { s.riskWindowMin = 481; }],
    ['onePack.minSample 4', (s) => { s.onePack.minSample = 4; }],
    ['onePack.minSample 1001', (s) => { s.onePack.minSample = 1001; }],
    ['onePack.minSample 소수', (s) => { s.onePack.minSample = 30.5; }],
    ['onePack.mergeMinPerBill 0.4', (s) => { s.onePack.mergeMinPerBill = 0.4; }],
    ['onePack.mergeMinPerBill 60.1', (s) => { s.onePack.mergeMinPerBill = 60.1; }],
  ];
  it.each(bad)('범위를 벗어난 값은 거절하고 기존 값 · 파일을 바꾸지 않는다: %s', async (_name, mutate) => {
    const store = new SettingsStore(file);
    await store.load();
    const next = clone();
    mutate(next);
    await expect(store.save(next)).rejects.toBeInstanceOf(ZodError);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    await expect(readFile(file, 'utf8')).rejects.toThrow();
  });

  it('인도장이 하나 빠지면 거절한다', async () => {
    const store = new SettingsStore(file);
    const next = clone() as unknown as { gates: Record<string, unknown> };
    delete next.gates.CON;
    await expect(store.save(next)).rejects.toBeInstanceOf(ZodError);
  });

  it('원패킹 기준(onePack)이 빠진 값은 저장을 거절한다 (기본값으로 채우는 것은 파일을 읽을 때만)', async () => {
    const store = new SettingsStore(file);
    const { onePack: _dropped, ...next } = clone();
    await expect(store.save(next)).rejects.toBeInstanceOf(ZodError);
  });

  it('원패킹 기준의 경계값은 받아들이고, 저장 후 다시 읽으면 유지된다', async () => {
    const store = new SettingsStore(file);
    const lo = clone();
    lo.onePack = { minSample: 5, mergeMinPerBill: 0.5 };
    await expect(store.save(lo)).resolves.toEqual(lo);
    const hi = clone();
    hi.onePack = { minSample: 1000, mergeMinPerBill: 60 };
    await expect(store.save(hi)).resolves.toEqual(hi);
    expect(await new SettingsStore(file).load()).toEqual(hi);
  });

  it('경계값은 받아들인다', async () => {
    const store = new SettingsStore(file);
    const next = clone();
    next.gates.T1E = { counters: 1, perCounterPerHour: 1 };
    next.gates.T2 = { counters: 50, perCounterPerHour: 300 };
    next.targetWaitMin = 120;
    next.pickupLead = { medianMin: 600, spreadMin: 300 };
    await expect(store.save(next)).resolves.toEqual(next);
  });

  it('기존 항목(SLA · 경계 · VOC · 출국 임박)의 경계값도 받아들인다 — 화면과 함께 쓰는 SETTINGS_RANGE', async () => {
    expect(SETTINGS_RANGE.sla).toEqual({ min: 1, max: 600, int: false });
    expect(SETTINGS_RANGE.threshold).toEqual({ min: 0.5, max: 5, int: false });
    expect(SETTINGS_RANGE.vocBadgeMin).toEqual({ min: 1, max: 100, int: true });
    expect(SETTINGS_RANGE.vocSpikeRatio).toEqual({ min: 1, max: 20, int: false });
    expect(SETTINGS_RANGE.riskWindowMin).toEqual({ min: 15, max: 480, int: true });
    const store = new SettingsStore(file);
    const lo = clone();
    lo.sla.gCon = 1;
    lo.thresholds = { warn: 0.5, jam: 5 };
    lo.vocBadgeMin = 1;
    lo.vocSpikeRatio = 1;
    lo.riskWindowMin = 15;
    await expect(store.save(lo)).resolves.toEqual(lo);
    const hi = clone();
    hi.sla.gCon = 600;
    hi.vocBadgeMin = 100;
    hi.vocSpikeRatio = 20;
    hi.riskWindowMin = 480;
    await expect(store.save(hi)).resolves.toEqual(hi);
  });

  it('저장 후 다시 읽으면 값이 유지된다', async () => {
    const next = clone();
    next.gates.T1E = { counters: 8, perCounterPerHour: 45 };
    next.gates.CON.counters = 2;
    next.targetWaitMin = 15;
    next.pickupLead = { medianMin: 110, spreadMin: 25 };
    next.riskWindowMin = 90;
    const a = new SettingsStore(file);
    await a.save(next);
    expect(a.get()).toEqual(next);

    const b = new SettingsStore(file);
    expect(await b.load()).toEqual(next);
  });
});
