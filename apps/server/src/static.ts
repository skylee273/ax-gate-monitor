/**
 * 웹 빌드 결과(apps/web/dist) 정적 서빙 — 배포할 때 서버 하나로 화면과 API를 함께 내려 준다.
 * node:fs와 Fastify 기본 기능만 쓴다 (@fastify/static 없음, ADR-010).
 *
 * - `/api`로 시작하지 않는 GET · HEAD 요청만 다룬다. 등록된 라우트(`/api/*`)가 먼저 잡고, 남은 요청이 여기로 온다.
 * - 폴더 안에 파일이 있으면 그 파일, 없으면 index.html (단, 확장자가 있는 없는 파일은 404).
 * - 경로 탈출(`..`)은 404.
 */
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** 확장자별 Content-Type. 모르는 확장자는 application/octet-stream */
export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 요청 URL을 root 안의 절대 경로로 바꾼다. root 밖으로 나가려 하거나(`..`) 해석할 수 없으면 null.
 * 쿼리 · 해시는 뗀다. 파일이 실제로 있는지는 보지 않는다 (순수 함수).
 */
export function resolveStaticPath(root: string, url: string): string | null {
  const raw = url.split(/[?#]/, 1)[0] ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const parts = decoded.split(/[\\/]+/).filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) return null;
  const base = resolve(root);
  const abs = resolve(base, ...parts);
  if (abs !== base && !abs.startsWith(base + sep)) return null;
  return abs;
}

/** dir에 index.html이 있는가 (웹을 빌드했는가) */
export async function hasWebDist(dir: string): Promise<boolean> {
  return isFile(join(dir, 'index.html'));
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** 이름에 해시가 들어가는 빌드 산출물(assets/)은 오래 캐시하고, 그 밖(index.html 등)은 매번 확인하게 한다 */
function cacheControl(root: string, abs: string): string {
  return abs.startsWith(join(resolve(root), 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

async function sendFile(reply: FastifyReply, root: string, abs: string, head: boolean): Promise<FastifyReply> {
  const body = await readFile(abs);
  reply
    .status(200)
    .header('content-type', contentTypeFor(abs))
    .header('content-length', body.length)
    .header('cache-control', cacheControl(root, abs))
    .header('x-content-type-options', 'nosniff');
  return reply.send(head ? '' : body);
}

/**
 * 등록된 라우트에 잡히지 않은 요청을 받아 dir의 정적 파일을 내려 준다 (Fastify notFound 처리기 하나).
 * 다른 라우트를 모두 등록한 뒤든 앞이든 상관없지만, 앱에 notFound 처리기는 이것 하나여야 한다.
 */
export function registerStaticRoutes(app: FastifyInstance, opts: { dir: string }): void {
  const root = resolve(opts.dir);
  const index = join(root, 'index.html');

  app.setNotFoundHandler(async (req, reply) => {
    const notFound = () => reply.status(404).send({ message: '찾을 수 없습니다' });
    const head = req.method === 'HEAD';
    if (req.method !== 'GET' && !head) return notFound();
    const path = req.url.split(/[?#]/, 1)[0] ?? '';
    if (path === '/api' || path.startsWith('/api/')) return notFound();

    const abs = resolveStaticPath(root, req.url);
    if (abs === null) return notFound();
    if (abs !== root && (await isFile(abs))) return sendFile(reply, root, abs, head);
    // 없는 파일: 확장자가 있으면(예: 지난 빌드의 assets/*.js) 404, 화면 경로면 index.html
    if (extname(abs) !== '') return notFound();
    if (!(await isFile(index))) return notFound();
    return sendFile(reply, root, index, head);
  });
}
