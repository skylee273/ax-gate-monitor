import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, kstDayStart, toIsoKst, type SimConfig } from '@ax/shared';
import { configFromEnv, createApp, loadSimConfig } from './app.js';

const MIN = 60_000;
/** 실제 시각(테스트가 정한다): 2026-12-16 10:00 KST */
const REAL0 = Date.parse('2026-12-16T10:00:00+09:00');
/** 시뮬레이션 날짜를 고정한 설정 (기본값 + 날짜만) */
const FIXED: SimConfig = { ...structuredClone(DEFAULT_SIM_CONFIG), date: '20261214' };
const DAY = Date.parse('2026-12-14T00:00:00+09:00');

const tmp = () => mkdtempSync(join(tmpdir(), 'ax-simcfg-'));
const silent = () => {};

function setup(config: SimConfig = FIXED, configFile: string | null = null) {
  let now = REAL0;
  const warns: string[] = [];
  const app = createApp({ config, configFile, clock: () => now, warn: (m) => warns.push(m), log: silent });
  return { app, warns, advance: (ms: number) => (now += ms) };
}

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('Mock Gateway 설정 (/_sim/config)', () => {
  it('파일 없이 띄우면 GET이 기본값 · generation 1', async () => {
    const { config } = loadSimConfig({ file: join(tmp(), 'none.json'), env: {}, warn: silent });
    expect(config).toEqual(DEFAULT_SIM_CONFIG);
    const { app } = setup(config);
    apps.push(app);
    const res = await app.inject({ method: 'GET', url: '/_sim/config' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.config).toEqual(DEFAULT_SIM_CONFIG);
    expect(body.defaults).toEqual(DEFAULT_SIM_CONFIG);
    expect(body.generation).toBe(1);
    expect(body.appliedAt).toBe(toIsoKst(REAL0));
    // 날짜 null → 띄운 날(KST), 시뮬레이터 시각 = 그날 15:20
    expect(body.day).toBe('20261216');
    expect(body.simNow).toBe(toIsoKst(kstDayStart(REAL0) + (15 * 60 + 20) * MIN));
    expect(body.totals.bills).toBeGreaterThan(0);
    expect(body.totals.events).toBeGreaterThan(body.totals.bills);
  });

  it('PUT 범위 밖 → 400과 오류 목록, 상태 그대로', async () => {
    const dir = tmp();
    const file = join(dir, 'sim-config.json');
    const { app } = setup(FIXED, file);
    apps.push(app);
    const before = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    const bad = { ...structuredClone(FIXED), salesScale: 99, speed: 0 };
    const res = await app.inject({ method: 'PUT', url: '/_sim/config', payload: bad });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe('BAD_REQUEST');
    expect(typeof body.message).toBe('string');
    expect(body.errors).toEqual(expect.arrayContaining([expect.stringMatching(/^salesScale: /), expect.stringMatching(/^speed: /)]));
    const after = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(after).toEqual(before);
    expect(() => readFileSync(file, 'utf8')).toThrow(); // 저장도 하지 않는다
  });

  it('PUT 본문이 객체가 아니면 400', async () => {
    const { app } = setup();
    apps.push(app);
    const res = await app.inject({ method: 'PUT', url: '/_sim/config', payload: [1, 2] });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors.length).toBeGreaterThan(0);
  });

  it('PUT salesScale 2 → 200, generation 2, bills 증가, 시계가 start로, 파일 저장, 그 뒤 GET이 같은 값', async () => {
    const dir = tmp();
    const file = join(dir, 'nested', 'sim-config.json'); // 폴더가 없어도 만든다
    const { app, advance } = setup(FIXED, file);
    apps.push(app);
    const before = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    // 기본 설정의 하루는 기존 시뮬레이터 하루와 같다 (sim.test.ts 고정값)
    expect(before.totals).toEqual({ bills: 2768, events: 24987, voc: 903 });
    advance(30 * MIN); // 시계가 흐른 뒤 적용
    const moved = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(moved.simNow).toBe(toIsoKst(DAY + (15 * 60 + 50) * MIN));

    const next: SimConfig = { ...structuredClone(FIXED), salesScale: 2, start: '14:00' };
    const res = await app.inject({ method: 'PUT', url: '/_sim/config', payload: next });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.generation).toBe(2);
    expect(body.config).toEqual(next);
    expect(body.appliedAt).toBe(toIsoKst(REAL0 + 30 * MIN));
    expect(body.simNow).toBe(toIsoKst(DAY + 14 * 60 * MIN));
    expect(body.totals.bills).toBeGreaterThan(before.totals.bills * 1.5);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(next);

    const again = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(again).toEqual(body);
    const info = (await app.inject({ method: 'GET', url: '/_sim/info' })).json();
    expect(info.generation).toBe(2);
    expect(info.appliedAt).toBe(body.appliedAt);
    expect(info.config).toEqual(next);
    expect(info.totals).toEqual(body.totals);
  });

  it('파일 쓰기에 실패해도 적용은 유지하고 경고만 남긴다', async () => {
    const dir = tmp();
    const blocker = join(dir, 'file');
    writeFileSync(blocker, 'x');
    const { app, warns } = setup(FIXED, join(blocker, 'sim-config.json')); // 파일 아래 경로 → 쓰기 실패
    apps.push(app);
    const res = await app.inject({ method: 'PUT', url: '/_sim/config', payload: { ...structuredClone(FIXED), seed: 42 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().generation).toBe(2);
    expect(res.json().config.seed).toBe(42);
    expect(warns.length).toBe(1);
  });

  it('저장된 파일로 다시 띄우면 그 설정, 깨진 파일이면 경고 1줄과 기본값', async () => {
    const dir = tmp();
    const file = join(dir, 'sim-config.json');
    const saved: SimConfig = { ...structuredClone(FIXED), salesScale: 1.5, seed: 1234 };
    {
      const { app } = setup(FIXED, file);
      apps.push(app);
      expect((await app.inject({ method: 'PUT', url: '/_sim/config', payload: saved })).statusCode).toBe(200);
    }
    const warns: string[] = [];
    const loaded = loadSimConfig({ file, env: { SIM_SPEED: '5' }, warn: (m) => warns.push(m) });
    expect(loaded.config).toEqual(saved); // 파일이 있으면 환경변수는 쓰지 않는다
    expect(loaded.source).toBe('file');
    const { app } = setup(loaded.config, file);
    apps.push(app);
    const body = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(body.config).toEqual(saved);
    expect(body.generation).toBe(1);

    for (const broken of ['{ not json', JSON.stringify({ ...saved, salesScale: 99 })]) {
      writeFileSync(file, broken);
      const w: string[] = [];
      const r = loadSimConfig({ file, env: {}, warn: (m) => w.push(m) });
      expect(r.config).toEqual(DEFAULT_SIM_CONFIG);
      expect(r.source).toBe('default');
      expect(w.length).toBe(1);
    }
    expect(warns).toEqual([]);
  });

  it('clock이 10분 앞으로 가면 /v1/bond/bill-loc-hist가 더 많은 행을 준다', async () => {
    const { app, advance } = setup();
    apps.push(app);
    const q = '/v1/bond/bill-loc-hist?from=2026121415000000&limit=5000';
    const a = (await app.inject({ method: 'GET', url: q })).json();
    advance(10 * MIN);
    const b = (await app.inject({ method: 'GET', url: q })).json();
    expect(a.items.length).toBeGreaterThan(0);
    expect(a.hasMore).toBe(false);
    expect(b.items.length).toBeGreaterThan(a.items.length);
    expect(b.asOf).toBe(toIsoKst(DAY + (15 * 60 + 30) * MIN));
  });

  it('배속이 시계에 반영된다', async () => {
    const { app, advance } = setup({ ...structuredClone(FIXED), speed: 6 });
    apps.push(app);
    advance(10 * MIN);
    const body = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(body.simNow).toBe(toIsoKst(DAY + (15 * 60 + 20 + 60) * MIN));
  });

  it('다시 만든 뒤 데이터 라우트는 새 하루를 준다', async () => {
    const { app } = setup();
    apps.push(app);
    const q = '/v1/bond/bill-loc-hist?from=2026121406000000&limit=5000';
    const a = (await app.inject({ method: 'GET', url: q })).json();
    await app.inject({ method: 'PUT', url: '/_sim/config', payload: { ...structuredClone(FIXED), salesScale: 2 } });
    const b = (await app.inject({ method: 'GET', url: q })).json();
    expect(b.items).not.toEqual(a.items);
    // 날짜를 바꾸면 운항 당일분도 새 날짜 기준
    await app.inject({ method: 'PUT', url: '/_sim/config', payload: { ...structuredClone(FIXED), date: '20261220' } });
    const cfg = (await app.inject({ method: 'GET', url: '/_sim/config' })).json();
    expect(cfg.day).toBe('20261220');
    expect(cfg.generation).toBe(3);
    const fl = await app.inject({ method: 'GET', url: '/v1/flights?date=20261220' });
    expect(fl.statusCode).toBe(200);
    expect(fl.json().length).toBeGreaterThan(0);
  });
});

describe('환경변수 → 기동 설정', () => {
  it('SIM_DATE · SIM_START · SIM_SPEED를 기본값에 덮는다 (빈 값은 없음)', () => {
    expect(configFromEnv({}, silent)).toEqual(DEFAULT_SIM_CONFIG);
    expect(configFromEnv({ SIM_DATE: '', SIM_START: '', SIM_SPEED: '' }, silent)).toEqual(DEFAULT_SIM_CONFIG);
    const c = configFromEnv({ SIM_DATE: '2026-12-14', SIM_START: '09:05', SIM_SPEED: '10' }, silent);
    expect(c).toEqual({ ...DEFAULT_SIM_CONFIG, date: '20261214', start: '09:05', speed: 10 });
    expect(configFromEnv({ SIM_DATE: '20261214' }, silent).date).toBe('20261214');
  });

  it('잘못된 환경변수는 경고 1줄과 기본값', () => {
    const w: string[] = [];
    expect(configFromEnv({ SIM_SPEED: 'abc', SIM_START: '25:00' }, (m) => w.push(m))).toEqual(DEFAULT_SIM_CONFIG);
    expect(w.length).toBe(1);
  });
});
