import { mkdtemp, readdir, readFile, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HistoryStore } from '../history.js';

const ms = (iso: string) => Date.parse(iso);
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'hist-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('이력 파일 저장소', () => {
  it('없는 폴더를 만들고 KST 날짜별 파일에 쓴다', async () => {
    const dir = join(root, 'a', 'b');
    const s = new HistoryStore(dir);
    await s.append({ kind: 'clusters', t: ms('2026-12-14T23:59:30+09:00'), n: 1 });
    await s.append({ kind: 'clusters', t: ms('2026-12-14T15:30:00Z'), n: 2 }); // KST 12-15 00:30
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(['20261214.jsonl', '20261215.jsonl']);
    const lines = (await readFile(join(dir, '20261215.jsonl'), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ kind: 'clusters', n: 2 });
  });
  it('여러 날을 시간순으로 읽고 종류로 거른다', async () => {
    const s = new HistoryStore(root);
    await s.append({ kind: 'insight', t: ms('2026-12-15T09:00:00+09:00'), h: 'c' });
    await s.append({ kind: 'clusters', t: ms('2026-12-14T10:00:00+09:00'), h: 'a' });
    await s.append({ kind: 'insight', t: ms('2026-12-14T12:00:00+09:00'), h: 'b' });
    await s.append({ kind: 'clusters', t: ms('2026-12-14T08:00:00+09:00'), h: 'z' });
    const all = await s.read('20261214', '20261215');
    expect(all.map((r) => r.h)).toEqual(['z', 'a', 'b', 'c']);
    expect((await s.read('20261214', '20261215', 'insight')).map((r) => r.h)).toEqual(['b', 'c']);
    expect((await s.read('20261215', '20261215')).map((r) => r.h)).toEqual(['c']);
  });
  it('깨진 줄과 빈 줄은 건너뛴다', async () => {
    const s = new HistoryStore(root);
    await s.append({ kind: 'k', t: ms('2026-12-14T10:00:00+09:00'), v: 1 });
    await appendFile(join(root, '20261214.jsonl'), '{"kind":"k","t":\n\n이건 JSON이 아님\n');
    await s.append({ kind: 'k', t: ms('2026-12-14T11:00:00+09:00'), v: 2 });
    expect((await s.read('20261214', '20261214')).map((r) => r.v)).toEqual([1, 2]);
  });
  it('없는 날짜는 빈 결과', async () => {
    expect(await new HistoryStore(join(root, 'none')).read('20260101', '20260103')).toEqual([]);
  });
  it('보관 기간보다 오래된 날짜 파일만 지운다', async () => {
    const s = new HistoryStore(root);
    for (const d of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']) {
      await s.append({ kind: 'k', t: ms(`${d}T12:00:00+09:00`) });
    }
    await writeFile(join(root, 'settings.json'), '{}');
    await writeFile(join(root, 'notes.jsonl'), 'x');
    const removed = await s.prune(ms('2026-12-14T03:00:00+09:00'), 3);
    expect(removed).toBe(2);
    expect((await readdir(root)).sort()).toEqual(['20261212.jsonl', '20261213.jsonl', '20261214.jsonl', 'notes.jsonl', 'settings.json']);
  });
  it('동시에 추가해도 줄이 섞이지 않는다', async () => {
    const s = new HistoryStore(root);
    const t0 = ms('2026-12-14T10:00:00+09:00');
    await Promise.all(Array.from({ length: 40 }, (_, i) => s.append({ kind: 'k', t: t0 + i * 1000, i, pad: 'x'.repeat(200) })));
    const rows = await s.read('20261214', '20261214');
    expect(rows).toHaveLength(40);
    expect(rows.map((r) => r.i)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });
});
