import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contentTypeFor, hasWebDist, registerStaticRoutes, resolveStaticPath } from './static.js';

describe('contentTypeFor', () => {
  it('확장자별 Content-Type (대소문자 무시)', () => {
    expect(contentTypeFor('index.html')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('assets/index-abc123.js')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('assets/index-abc123.css')).toBe('text/css; charset=utf-8');
    expect(contentTypeFor('a/b.SVG')).toBe('image/svg+xml');
    expect(contentTypeFor('x.png')).toBe('image/png');
    expect(contentTypeFor('x.json')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('x.woff2')).toBe('font/woff2');
    expect(contentTypeFor('favicon.ico')).toBe('image/x-icon');
  });
  it('모르는 확장자 · 확장자 없음은 application/octet-stream', () => {
    expect(contentTypeFor('x.unknown')).toBe('application/octet-stream');
    expect(contentTypeFor('LICENSE')).toBe('application/octet-stream');
  });
});

describe('resolveStaticPath', () => {
  const root = resolve('/srv/web');
  it('루트 안의 경로는 절대 경로로 (쿼리 · 해시는 뗀다)', () => {
    expect(resolveStaticPath(root, '/')).toBe(root);
    expect(resolveStaticPath(root, '/index.html')).toBe(join(root, 'index.html'));
    expect(resolveStaticPath(root, '/assets/a.js?v=1')).toBe(join(root, 'assets', 'a.js'));
    expect(resolveStaticPath(root, '/a%20b.txt')).toBe(join(root, 'a b.txt'));
  });
  it('.. 조각이 있으면 null (그대로 · 퍼센트 인코딩 · 역슬래시)', () => {
    expect(resolveStaticPath(root, '/../etc/passwd')).toBeNull();
    expect(resolveStaticPath(root, '/assets/../../etc/passwd')).toBeNull();
    expect(resolveStaticPath(root, '/%2e%2e/etc/passwd')).toBeNull();
    expect(resolveStaticPath(root, '/..%2fetc%2fpasswd')).toBeNull();
    expect(resolveStaticPath(root, '/assets/..\\..\\secret')).toBeNull();
    expect(resolveStaticPath(root, '/assets/..')).toBeNull();
  });
  it('NUL 문자 · 잘못된 퍼센트 인코딩은 null', () => {
    expect(resolveStaticPath(root, '/a%00.html')).toBeNull();
    expect(resolveStaticPath(root, '/%E0%A4%A')).toBeNull();
  });
});

describe('registerStaticRoutes', () => {
  let dir: string;
  let app: FastifyInstance;
  const INDEX = '<!doctype html><html lang="ko"><body><div id="root"></div></body></html>';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ax-static-'));
    const dist = join(dir, 'dist');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), INDEX);
    await writeFile(join(dist, 'assets', 'index-abc.js'), 'console.log(1);');
    await writeFile(join(dist, 'assets', 'index-abc.css'), 'body{}');
    await writeFile(join(dir, 'secret.txt'), 'TOP-SECRET');
    app = Fastify({ logger: false });
    app.get('/api/health', async () => ({ ok: true }));
    registerStaticRoutes(app, { dir: dist });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('hasWebDist: index.html이 있는 폴더만 true', async () => {
    expect(await hasWebDist(join(dir, 'dist'))).toBe(true);
    expect(await hasWebDist(dir)).toBe(false);
    expect(await hasWebDist(join(dir, 'none'))).toBe(false);
  });

  it('/ 는 index.html (캐시하지 않음)', async () => {
    const r = await app.inject({ method: 'GET', url: '/' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(r.headers['cache-control']).toBe('no-cache');
    expect(r.body).toBe(INDEX);
  });

  it('assets 파일은 확장자에 맞는 Content-Type과 긴 캐시', async () => {
    const js = await app.inject({ method: 'GET', url: '/assets/index-abc.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.body).toBe('console.log(1);');
    const css = await app.inject({ method: 'GET', url: '/assets/index-abc.css?x=1' });
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
  });

  it('HEAD는 본문 없이 같은 머리말', async () => {
    const r = await app.inject({ method: 'HEAD', url: '/assets/index-abc.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(r.headers['content-length']).toBe('15');
    expect(r.body).toBe('');
  });

  it('/api 외의 없는 경로는 index.html로 돌린다', async () => {
    for (const url of ['/summary', '/gate/T1', '/assets']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(r.body).toBe(INDEX);
    }
  });

  it('확장자가 있는 없는 파일은 404 (스크립트 자리에 HTML을 주지 않는다)', async () => {
    const r = await app.inject({ method: 'GET', url: '/assets/old-hash.js' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ message: '찾을 수 없습니다' });
  });

  it('기존 /api 라우트는 그대로, 없는 /api 경로는 404 JSON (index.html 아님)', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
    for (const url of ['/api/nope', '/api', '/api?x=1']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(404);
      expect(r.headers['content-type']).toContain('application/json');
    }
  });

  it('GET · HEAD가 아닌 요청은 404', async () => {
    const r = await app.inject({ method: 'POST', url: '/' });
    expect(r.statusCode).toBe(404);
  });

  it('경로 탈출은 막는다 — 폴더 밖 파일을 주지 않는다', async () => {
    for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/..%5csecret.txt']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(404);
      expect(r.body).not.toContain('TOP-SECRET');
    }
  });
});
