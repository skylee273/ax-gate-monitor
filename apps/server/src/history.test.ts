import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clustersSlot, HISTORY_CLUSTERS_EVERY_MIN, HistoryStore, type HistoryRecord } from './history.js';
import { analyzeOnePack } from './onepack/analysis.js';

const MIN = 60_000;
const kst = (s: string) => Date.parse(`${s}+09:00`);

const clusters = (t: number, count = 3): HistoryRecord => ({
  kind: 'clusters', t, items: [{ id: 't2g1', count, avgDwellMin: 42.5, ratio: 1.21, level: 'warn', voc1h: 2 }],
});
const insight = (t: number, headline = '운송 대기 정체'): HistoryRecord => ({ kind: 'insight', t, headline, source: 'rule' });
const forecast = (t: number): HistoryRecord => ({
  kind: 'forecast', t, gate: 'T1E', bucketStart: t + 60 * MIN, arrivals: 31.4, pickups: 28.2, waitMin: 4.5, requiredCounters: 5, counters: 6,
});
const actual = (t: number): HistoryRecord => ({ kind: 'actual', t, gate: 'T1E', bucketStart: t - 30 * MIN, arrivals: 29, delivered: 27, avgWaitMin: null });

describe('HistoryStore', () => {
  let dir = '';
  let store: HistoryStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ax-history-'));
    store = new HistoryStore(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('자정(KST)을 넘는 기록은 날짜별 파일로 나뉜다', async () => {
    // 23:50, 23:59:59.999는 14일 파일, 00:00 정각과 00:10은 15일 파일
    const recs = [
      clusters(kst('2026-12-14T23:50:00')),
      clusters(kst('2026-12-14T23:59:59.999')),
      clusters(kst('2026-12-15T00:00:00')),
      clusters(kst('2026-12-15T00:10:00')),
    ];
    for (const r of recs) await store.append(r);
    expect((await readdir(dir)).sort()).toEqual(['20261214.jsonl', '20261215.jsonl']);
    const lines = (f: string) => readFile(join(dir, f), 'utf8').then((s) => s.trimEnd().split('\n'));
    expect(await lines('20261214.jsonl')).toHaveLength(2);
    expect(await lines('20261215.jsonl')).toHaveLength(2);
    // UTC로는 모두 14일(14:50Z~15:10Z)이지만 파일은 KST 날짜를 따른다
    expect(await store.read('20261214', '20261214')).toEqual(recs.slice(0, 2));
    expect(await store.read('20261215', '20261215')).toEqual(recs.slice(2));
    expect(await store.read('20261214', '20261215')).toEqual(recs);
  });

  it('없는 폴더는 append 때 만들고, 읽을 때는 빈 배열이다', async () => {
    const nested = new HistoryStore(join(dir, 'a', 'b'));
    expect(await nested.read('20261201', '20261231')).toEqual([]);
    expect(await nested.prune(kst('2026-12-14T12:00:00'), 35)).toBe(0);
    await nested.append(insight(kst('2026-12-14T12:00:00')));
    expect(await nested.read('20261214', '20261214')).toHaveLength(1);
  });

  it('깨진 줄이 섞여 있어도 나머지를 읽는다', async () => {
    const t = kst('2026-12-14T10:00:00');
    await store.append(clusters(t));
    await appendFile(join(dir, '20261214.jsonl'), [
      '{"kind":"clusters","t":17657', // 쓰다가 끊긴 줄
      '',
      'null',
      '[1,2]',
      '{"kind":"unknown","t":1}', // 모르는 종류
      '{"kind":"insight","t":"어제"}', // t가 숫자가 아님
      '',
    ].join('\n'));
    await store.append(insight(t + 5 * MIN));
    expect(await store.read('20261214', '20261214')).toEqual([clusters(t), insight(t + 5 * MIN)]);
  });

  it('시간순으로 돌려준다 (파일 안에서 순서가 뒤바뀌어 있어도)', async () => {
    const t = kst('2026-12-14T10:00:00');
    await store.append(insight(t + 20 * MIN, '나중'));
    await store.append(insight(t, '먼저'));
    await store.append(clusters(t + 10 * MIN));
    expect((await store.read('20261214', '20261214')).map((r) => r.t)).toEqual([t, t + 10 * MIN, t + 20 * MIN]);
  });

  it('동시에 여러 건을 써도 줄이 섞이지 않고 부른 순서대로 쌓인다', async () => {
    const t = kst('2026-12-14T10:00:00');
    await Promise.all(Array.from({ length: 30 }, (_, i) => store.append(clusters(t, i))));
    const got = await store.read('20261214', '20261214', 'clusters');
    expect(got.map((r) => (r.kind === 'clusters' ? r.items[0]!.count : -1))).toEqual(Array.from({ length: 30 }, (_, i) => i));
  });

  it('kind로 거른다', async () => {
    const t = kst('2026-12-14T10:00:00');
    const recs = [clusters(t), forecast(t + MIN), actual(t + 2 * MIN), insight(t + 3 * MIN), forecast(t + 4 * MIN)];
    for (const r of recs) await store.append(r);
    expect(await store.read('20261214', '20261214')).toEqual(recs);
    expect(await store.read('20261214', '20261214', 'forecast')).toEqual([recs[1], recs[4]]);
    expect(await store.read('20261214', '20261214', 'actual')).toEqual([recs[2]]);
    expect(await store.read('20261214', '20261214', 'insight')).toEqual([recs[3]]);
    expect(await store.read('20261214', '20261214', 'clusters')).toEqual([recs[0]]);
  });

  it('onepack 기록(원패킹 분석 집계)을 쓰고 kind로 골라 읽는다', async () => {
    const t = kst('2026-12-14T10:00:00');
    const analysis = analyzeOnePack('20261214', [], t, { minSample: 30, mergeMinPerBill: 4 }, 0);
    const rec: HistoryRecord = { kind: 'onepack', t: t + MIN, analysis };
    await store.append(clusters(t));
    await store.append(rec);
    expect(await store.read('20261214', '20261214', 'onepack')).toEqual([rec]);
    expect(await store.read('20261214', '20261214')).toEqual([clusters(t), rec]);
  });

  it('sim-change 기록(시뮬레이터 설정 적용)을 쓰고 kind로 골라 읽는다', async () => {
    const t = kst('2026-12-14T15:20:00');
    const rec: HistoryRecord = { kind: 'sim-change', t, generation: 2, changes: ['판매량 배율 1 → 1.5'] };
    await store.append(clusters(t - MIN));
    await store.append(rec);
    expect(await store.read('20261214', '20261214', 'sim-change')).toEqual([rec]);
    expect(await store.read('20261214', '20261214')).toHaveLength(2);
  });

  it('날짜 범위 밖 파일과 이력 파일이 아닌 것은 읽지 않는다', async () => {
    for (const d of ['12', '13', '14', '15']) await store.append(insight(kst(`2026-12-${d}T09:00:00`), d));
    await writeFile(join(dir, 'notes.txt'), '{"kind":"insight","t":1,"headline":"x","source":"rule"}\n');
    await writeFile(join(dir, '2026121.jsonl'), '{"kind":"insight","t":1,"headline":"x","source":"rule"}\n');
    const heads = (rs: HistoryRecord[]) => rs.map((r) => (r.kind === 'insight' ? r.headline : ''));
    expect(heads(await store.read('20261213', '20261214'))).toEqual(['13', '14']);
    expect(heads(await store.read('20260101', '20261231'))).toEqual(['12', '13', '14', '15']);
    expect(await store.read('20261215', '20261213')).toEqual([]); // 거꾸로 된 범위
  });

  it('prune은 keepDays보다 오래된 파일만 지운다', async () => {
    // 손계산: 지금 12월 14일, 보관 3일 → 11 · 12 · 13 · 14일(오늘과 지난 3일)은 남고 10일 이전이 지워진다
    for (const d of ['08', '09', '10', '11', '12', '13', '14']) await store.append(insight(kst(`2026-12-${d}T09:00:00`)));
    await writeFile(join(dir, 'notes.txt'), '이력 파일 아님');
    const removed = await store.prune(kst('2026-12-14T15:20:00'), 3);
    expect(removed).toBe(3);
    expect((await readdir(dir)).sort()).toEqual(['20261211.jsonl', '20261212.jsonl', '20261213.jsonl', '20261214.jsonl', 'notes.txt']);
    // 한 번 더 불러도 더 지우지 않는다
    expect(await store.prune(kst('2026-12-14T23:59:00'), 3)).toBe(0);
    // 자정이 지나면 하루치가 더 지워진다
    expect(await store.prune(kst('2026-12-15T00:00:00'), 3)).toBe(1);
    expect((await readdir(dir)).sort()[0]).toBe('20261212.jsonl');
  });

  it('prune은 잘못된 보관 일수면 아무것도 지우지 않는다', async () => {
    await store.append(insight(kst('2026-12-01T09:00:00')));
    expect(await store.prune(kst('2026-12-14T15:20:00'), -1)).toBe(0);
    expect(await store.prune(kst('2026-12-14T15:20:00'), Number.NaN)).toBe(0);
    expect(await store.prune(Number.NaN, 3)).toBe(0);
    expect(await readdir(dir)).toEqual(['20261201.jsonl']);
  });

  it('t가 시각이 아니면 쓰지 않고 실패한다', async () => {
    await expect(store.append(insight(Number.NaN))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('days: 이력 파일이 있는 날짜 목록 (오래된 것부터). 다른 파일은 무시, 폴더가 없으면 빈 목록', async () => {
    await store.append(clusters(kst('2026-12-15T10:00:00')));
    await store.append(clusters(kst('2026-12-13T10:00:00')));
    await writeFile(join(dir, 'notes.txt'), 'x', 'utf8');
    expect(await store.days()).toEqual(['20261213', '20261215']);
    expect(await new HistoryStore(join(dir, 'none')).days()).toEqual([]);
  });
});

describe('clustersSlot', () => {
  it('10분 칸 번호: 같은 칸이면 같고 경계를 넘으면 1 늘어난다 (KST 시계 기준 정각)', () => {
    expect(HISTORY_CLUSTERS_EVERY_MIN).toBe(10);
    const a = clustersSlot(kst('2026-12-14T15:20:00'));
    expect(clustersSlot(kst('2026-12-14T15:29:59.999'))).toBe(a);
    expect(clustersSlot(kst('2026-12-14T15:30:00'))).toBe(a + 1);
    expect(clustersSlot(kst('2026-12-14T15:19:59.999'))).toBe(a - 1);
    // 손계산: 하루 = 144칸
    expect(clustersSlot(kst('2026-12-15T15:20:00'))).toBe(a + 144);
  });
});
