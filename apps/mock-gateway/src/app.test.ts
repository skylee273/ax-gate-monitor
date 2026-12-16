import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, SIM_RANGE_DISCARDED, kstDayStart, toIsoKst, type B00101HRow, type SimConfig, type VocRow } from '@ax/shared';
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

describe('여러 날 이어 가기 (days > 1)', () => {
  const SEC = 1000;
  const NEXT = DAY + 24 * 60 * MIN; // 2026-12-15(화) 0시
  /** 2026-12-14(월)부터 days일, 시드 고정 */
  const multi = (patch: Partial<SimConfig>): SimConfig => ({ ...structuredClone(FIXED), seed: 1234, days: 2, ...patch });
  const get = async (app: ReturnType<typeof setup>['app'], url: string) => (await app.inject({ method: 'GET', url })).json();
  /** cursor부터 hasMore가 false일 때까지 이어 받는다 */
  async function drain<T>(app: ReturnType<typeof setup>['app'], path: string, start: string, extra = '') {
    const items: T[] = [];
    let q = start;
    for (;;) {
      const p = await get(app, `${path}?${q}&limit=1000${extra}`);
      items.push(...(p.items as T[]));
      q = `cursor=${p.nextCursor}`;
      if (!p.hasMore) return { items, cursor: p.nextCursor as string, asOf: p.asOf as string };
    }
  }
  const evKey = (r: B00101HRow) => `${r.CHG_HIST_TM}|${r.BILL_NO}`;
  const vocKey = (r: VocRow) => `${r.RCPT_DTTM}|${r.VOC_NO}`;

  it('기본(days 1) 응답에 dayIndex 0 · days 1 · ended false · today', async () => {
    const { app } = setup();
    apps.push(app);
    const cfg = await get(app, '/_sim/config');
    expect([cfg.dayIndex, cfg.days, cfg.ended, cfg.day]).toEqual([0, 1, false, '20261214']);
    expect(cfg.today).toEqual(cfg.totals);
    const info = await get(app, '/_sim/info');
    expect([info.dayIndex, info.days, info.ended, info.day]).toEqual([0, 1, false, '20261214']);
  });

  it('days 2 · 1440배 · 23:50 시작 → 실제 30초 뒤(= 다음 날 11:50) 다음 날 이벤트 · VOC가 커서 끊김 없이 이어진다, 세대 그대로', async () => {
    const { app, advance } = setup(multi({ speed: 1440, start: '23:50' }));
    apps.push(app);
    const ev0 = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121423000000');
    const voc0 = await drain<VocRow>(app, '/v1/voc', 'from=20261214200000');
    expect(ev0.items.length).toBeGreaterThan(0);
    expect(ev0.items.every((r) => r.BILL_NO.startsWith('B261214'))).toBe(true);
    expect(voc0.items.length).toBeGreaterThan(0);

    advance(30 * SEC); // 30초 × 1440 = 12시간 → 2026-12-15 11:50
    const cfg = await get(app, '/_sim/config');
    expect(cfg.simNow).toBe(toIsoKst(NEXT + (11 * 60 + 50) * MIN));
    expect([cfg.dayIndex, cfg.days, cfg.ended, cfg.day, cfg.generation]).toEqual([1, 2, false, '20261215', 1]);

    const ev1 = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', `cursor=${ev0.cursor}`);
    const voc1 = await drain<VocRow>(app, '/v1/voc', `cursor=${voc0.cursor}`);
    expect(ev1.asOf).toBe(cfg.simNow);
    expect(ev1.items.some((r) => r.BILL_NO.startsWith('B261215'))).toBe(true);
    expect(voc1.items.some((r) => r.VOC_NO.startsWith('V261215'))).toBe(true);
    // 끊김 · 중복 없음: 이어 받은 것 = 처음부터 한 번에 받은 것
    const allEv = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121423000000');
    expect([...ev0.items, ...ev1.items].map(evKey)).toEqual(allEv.items.map(evKey));
    // 이어 받은 첫 행은 앞 페이지의 마지막 행 뒤 (하루 안의 순서는 simulateDay 그대로라 여기서는 경계만 본다)
    expect(evKey(ev1.items[0]) > evKey(ev0.items[ev0.items.length - 1])).toBe(true);
    const allVoc = await drain<VocRow>(app, '/v1/voc', 'from=20261214200000');
    expect([...voc0.items, ...voc1.items].map(vocKey)).toEqual(allVoc.items.map(vocKey));
    // 안전 지연 30초: 11:49:30 이후 행은 아직 없다
    const lastEv = allEv.items[allEv.items.length - 1].CHG_HIST_TM;
    expect(lastEv <= '2026121511493000').toBe(true);
    expect(lastEv > '2026121511000000').toBe(true);

    // 헤더는 모든 만든 날에서 찾는다
    const day1Bill = ev1.items.find((r) => r.BILL_NO.startsWith('B261215'))!.BILL_NO;
    const day0Bill = ev0.items[0].BILL_NO;
    const hs = (await app.inject({ method: 'POST', url: '/v1/sales/bill-headers', payload: { billNos: [day0Bill, day1Bill] } })).json();
    expect(hs.map((h: { BILL_NO: string }) => h.BILL_NO)).toEqual([day0Bill, day1Bill]);

    // 날이 바뀌어도 세대 그대로, 설정 적용만 올린다
    expect((await get(app, '/_sim/info')).generation).toBe(1);
    const put = await app.inject({ method: 'PUT', url: '/_sim/config', payload: multi({ speed: 1440, start: '23:50' }) });
    expect(put.json().generation).toBe(2);
    expect(put.json().dayIndex).toBe(0);
  });

  it('게으르게 만든다: 다음 날은 전날 22:00(시뮬레이터 시각)부터 만들어 합계에 들어간다', async () => {
    const { app, advance } = setup(multi({ speed: 60, start: '21:00' }));
    apps.push(app);
    const a = await get(app, '/_sim/info');
    expect(a.totals).toEqual(a.today); // 날 0만
    advance(59 * SEC); // 21:59
    expect((await get(app, '/_sim/info')).totals).toEqual(a.totals);
    advance(1 * SEC); // 22:00
    const b = await get(app, '/_sim/info');
    expect(b.today).toEqual(a.today); // 진행 중인 날은 아직 날 0
    expect(b.dayIndex).toBe(0);
    expect(b.totals.bills).toBeGreaterThan(a.totals.bills * 1.8);
    expect(b.totals.events).toBeGreaterThan(a.totals.events);
  });

  it('요일 배율 2.0인 날(화)은 빌 수가 대략 두 배, 다른 날(월)은 그대로 (시드 고정)', async () => {
    const run = async (tue: number) => {
      const { app, advance } = setup(multi({ speed: 1440, start: '23:50', weekdayScale: { ...DEFAULT_SIM_CONFIG.weekdayScale, tue } }));
      apps.push(app);
      const mon = (await get(app, '/_sim/info')).today.bills;
      advance(30 * SEC);
      const info = await get(app, '/_sim/info');
      expect(info.day).toBe('20261215');
      return { mon, tue: info.today.bills };
    };
    const one = await run(1);
    const two = await run(2);
    expect(two.mon).toBe(one.mon);
    expect(two.tue / one.tue).toBeGreaterThan(1.85);
    expect(two.tue / one.tue).toBeLessThan(2.15);
  });

  it('기간 끝(마지막 날 24:00)에서 시뮬레이터 시각이 멈춘다', async () => {
    const { app, advance } = setup(multi({ speed: 1440, start: '23:50' }));
    apps.push(app);
    advance(30 * SEC);
    advance(10 * MIN); // 10분 × 1440 = 240시간 → 기간을 훨씬 넘는다
    const end = toIsoKst(NEXT + 24 * 60 * MIN); // 2026-12-16 00:00
    const a = await get(app, '/_sim/config');
    expect([a.simNow, a.ended, a.dayIndex, a.day, a.generation]).toEqual([end, true, 1, '20261215', 1]);
    advance(60 * MIN);
    const info = await get(app, '/_sim/info');
    expect([info.simNow, info.ended]).toEqual([end, true]);
    expect((await get(app, '/health')).simNow).toBe(end);
    const page = await get(app, '/v1/bond/bill-loc-hist?from=2026121523000000&limit=5000');
    expect(page.asOf).toBe(end);
  });

  it('days 1도 그날 24:00에 멈춘다 (기본 설정, 1440배로 1시간)', async () => {
    const { app, advance } = setup({ ...structuredClone(FIXED), speed: 1440 });
    apps.push(app);
    advance(60 * MIN);
    const a = await get(app, '/_sim/config');
    expect([a.simNow, a.ended, a.dayIndex, a.day]).toEqual([toIsoKst(NEXT), true, 0, '20261214']);
  });

  it('운항: 기간 안의 날은 만들기 전후 같은 편 목록(그날 시드), 만든 날은 그날 시뮬레이션 운항편', async () => {
    const { app, advance } = setup(multi({ speed: 60, start: '12:00' }));
    apps.push(app);
    const strip = (rows: { FLGT_NO: string; SCHD_DPTR_DTTM: string; ESTM_DPTR_DTTM: string | null }[]) =>
      rows.map((f) => [f.FLGT_NO, f.SCHD_DPTR_DTTM, f.ESTM_DPTR_DTTM]);
    const before = await get(app, '/v1/flights?date=20261215');
    advance(10 * 60 * SEC); // 12:00 + 10시간 = 22:00 → 다음 날을 만든다
    expect((await get(app, '/_sim/info')).totals.bills).toBeGreaterThan((await get(app, '/_sim/info')).today.bills);
    const after = await get(app, '/v1/flights?date=20261215');
    expect(after.length).toBeGreaterThan(0);
    expect(strip(after)).toEqual(strip(before));
    // 다른 시드(1234 그대로)면 편 목록이 다르다 → 날 1은 1235를 썼다
    const { app: other } = setup({ ...multi({}), days: 1 });
    apps.push(other);
    expect(strip(await get(other, '/v1/flights?date=20261215'))).not.toEqual(strip(after));
  });

  it('평시(profile=normal)는 만든 날 0시 전까지만 주고, 다음 날을 만들면 커서가 이어진다 (전날의 자정 넘은 행 포함)', async () => {
    const { app, advance } = setup(multi({ speed: 60, start: '12:00' }));
    apps.push(app);
    const a = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121400000000', '&profile=normal');
    expect(a.items.length).toBeGreaterThan(0);
    expect(a.items.every((r) => r.BILL_NO.startsWith('B261214'))).toBe(true);
    expect(a.items[a.items.length - 1].CHG_HIST_TM < '2026121500000000').toBe(true); // 아직 만들지 않은 날 0시 전까지
    advance(10 * 60 * SEC); // 22:00
    const b = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', `cursor=${a.cursor}`, '&profile=normal');
    expect(b.items.length).toBeGreaterThan(0);
    expect(b.items.some((r) => r.BILL_NO.startsWith('B261215'))).toBe(true);
    const key = (r: B00101HRow) => `${r.CHG_HIST_TM}|${r.BILL_NO}`;
    expect(key(b.items[0]) > key(a.items[a.items.length - 1])).toBe(true);
    // 날 0의 자정 넘은 행(평시도 01시대까지 있다)은 날 1을 만든 뒤에 이어서 나온다
    const spill = b.items.filter((r) => r.BILL_NO.startsWith('B261214'));
    expect(spill.length).toBeGreaterThan(0);
    expect(spill.every((r) => r.CHG_HIST_TM >= '2026121500000000')).toBe(true);
    // 날 경계 부근(23:00~02:00)은 한 번에 받은 것과 같다 (끊김 · 중복 없음)
    const near = (rows: B00101HRow[]) => rows.map(key).filter((k) => k >= '2026121423' && k < '2026121502');
    const all = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121423000000', '&profile=normal');
    expect(near([...a.items, ...b.items])).toEqual(near(all.items));
  });
});

describe('만든 날 보관: 어제 · 오늘 · 내일만 (days > 1)', () => {
  const SEC = 1000;
  const multi = (patch: Partial<SimConfig>): SimConfig => ({ ...structuredClone(FIXED), seed: 1234, days: 2, ...patch });
  type App = ReturnType<typeof createApp>;
  const get = async (app: App, url: string) => (await app.inject({ method: 'GET', url })).json();
  async function drain<T>(app: App, path: string, start: string, extra = '') {
    const items: T[] = [];
    let q = start;
    for (;;) {
      const p = await get(app, `${path}?${q}&limit=1000${extra}`);
      items.push(...(p.items as T[]));
      q = `cursor=${p.nextCursor}`;
      if (!p.hasMore) return { items, cursor: p.nextCursor as string };
    }
  }
  /** 로그를 모으는 앱 */
  function setupLog(config: SimConfig) {
    let now = REAL0;
    const logs: string[] = [];
    const app = createApp({ config, configFile: null, clock: () => now, warn: silent, log: (m) => logs.push(m) });
    apps.push(app);
    return { app, logs, advance: (ms: number) => (now += ms) };
  }
  const evKey = (r: B00101HRow) => `${r.CHG_HIST_TM}|${r.BILL_NO}`;

  it('days 3 · 1440배 · 23:50 시작 → 날 2(12-16)에 들어서면 날 0(12-14)을 버리고, 날 1 0시 이후(전날 자정 넘은 행 포함)는 그대로 준다', async () => {
    const { app, logs, advance } = setupLog(multi({ days: 3, speed: 1440, start: '23:50' }));
    const ev0 = await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121423000000');
    const voc0 = await drain<VocRow>(app, '/v1/voc', 'from=20261214200000');
    advance(30 * SEC); // 12-15 11:50 → 날 0 · 1 보관 (어제 · 오늘)
    const info1 = await get(app, '/_sim/info');
    expect(info1.dayIndex).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist?from=2026121423000000&limit=10' })).statusCode).toBe(200);
    // 날 1 0시~06시 (날 0의 자정 넘은 행 포함)를 버리기 전에 받아 둔다
    const early = (rows: B00101HRow[]) => rows.map(evKey).filter((k) => k < '2026121506');
    const before = early((await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121500000000')).items);
    expect(before.some((k) => k.includes('|B261214'))).toBe(true);
    expect(logs.some((m) => m.includes('버림'))).toBe(false);

    advance(60 * SEC); // +24시간 → 12-16 11:50, 날 2 (마지막 날)
    const info2 = await get(app, '/_sim/info');
    expect([info2.dayIndex, info2.day, info2.generation]).toEqual([2, '20261216', 1]);
    expect(logs.filter((m) => m.includes('버림')).length).toBe(1);
    // totals는 만든 날 전체(버린 날 포함) 합계 — 줄지 않는다
    expect(info2.totals.bills).toBeGreaterThan(info1.totals.bills);

    // 버린 범위 from · cursor → 400 (빈 페이지로 조용히 넘기지 않는다)
    for (const url of [
      '/v1/bond/bill-loc-hist?from=2026121423000000',
      `/v1/bond/bill-loc-hist?cursor=${ev0.cursor}`,
      '/v1/voc?from=20261214200000',
      `/v1/voc?cursor=${voc0.cursor}`,
      '/v1/bond/bill-loc-hist?from=2026121423000000&profile=normal',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
      // 받는 쪽(서버)은 문장이 아니라 이 코드로 알아본다
      expect(res.json().code).toBe(SIM_RANGE_DISCARDED);
      expect(SIM_RANGE_DISCARDED).toBe('SIM_RANGE_DISCARDED');
      expect(res.json().message).toMatch(/버린/);
      expect(res.json().message).toContain('20261215');
    }

    // 보관한 날 0시(12-15 00:00) 이후는 버리기 전과 같다 — 날 0의 자정 넘은 행도 남는다
    const after = early((await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121500000000')).items);
    expect(after).toEqual(before);
    const vocs = await drain<VocRow>(app, '/v1/voc', 'from=20261215000000');
    expect(vocs.items.length).toBeGreaterThan(0);
    expect(vocs.items.every((r) => r.RCPT_DTTM >= '20261215')).toBe(true);

    // 헤더: 날 0 빌 중 날 1에 행이 남은 빌은 찾고, 날 1 빌도 찾는다
    const spillBill = before.find((k) => k.includes('|B261214'))!.split('|')[1];
    const day1Bill = before.find((k) => k.includes('|B261215'))?.split('|')[1]
      ?? (await drain<B00101HRow>(app, '/v1/bond/bill-loc-hist', 'from=2026121510000000')).items.find((r) => r.BILL_NO.startsWith('B261215'))!.BILL_NO;
    const hs = (await app.inject({ method: 'POST', url: '/v1/sales/bill-headers', payload: { billNos: [spillBill, day1Bill] } })).json();
    expect(hs.map((h: { BILL_NO: string }) => h.BILL_NO)).toEqual([spillBill, day1Bill]);
  });

  it('여러 날을 한 번에 건너뛰면 그 사이 날은 만들지 않고, 버린 범위는 400', async () => {
    const { app, logs, advance } = setupLog(multi({ days: 5, speed: 1440, start: '12:00' }));
    advance(3 * 60 * SEC); // +3일 → 12-17 12:00, 날 3
    const info = await get(app, '/_sim/info');
    expect([info.dayIndex, info.day]).toEqual([3, '20261217']);
    const made = logs.filter((m) => m.startsWith('[sim]') && / 날 \d+\/5 /.test(m)).map((m) => m.match(/ 날 (\d+)\/5 /)![1]);
    // 날 0(기동) · 날 2(어제) · 날 3(오늘)만 만든다. 날 1은 건너뛴다
    expect(made).toEqual(['1', '3', '4']);
    const gone = await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist?from=2026121512000000' });
    expect([gone.statusCode, gone.json().code]).toEqual([400, SIM_RANGE_DISCARDED]);
    // 그 밖의 400(시작점 없음)은 지금처럼 BAD_REQUEST
    const noStart = await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist' });
    expect([noStart.statusCode, noStart.json().code]).toEqual([400, 'BAD_REQUEST']);
    const ok = await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist?from=2026121600000000&limit=5000' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().items.length).toBeGreaterThan(0);
    expect(ok.json().items.every((r: B00101HRow) => r.CHG_HIST_TM >= '20261216')).toBe(true);
  });

  it('아직 버린 날이 없으면 시작일 이전 from도 200 (days 2)', async () => {
    const { app } = setupLog(multi({ speed: 1440, start: '23:50' }));
    const res = await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist?from=2026121300000000&limit=10' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBe(10);
  });

  it('days 1은 그대로: 시작일 이전 from도 200, 버리는 로그 없음', async () => {
    const { app, logs, advance } = setupLog({ ...structuredClone(FIXED), speed: 1440 });
    advance(60 * MIN); // 기간 끝
    const res = await app.inject({ method: 'GET', url: '/v1/bond/bill-loc-hist?from=2026121300000000&limit=10' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.length).toBe(10);
    expect(logs.some((m) => m.includes('버림'))).toBe(false);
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
