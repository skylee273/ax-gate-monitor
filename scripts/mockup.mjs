#!/usr/bin/env node
/**
 * 목업 HTML 한 파일 만들기: `npm run mockup` → docs/mockup/ax-gate-monitor-mockup.html
 * 웹을 목업 모드(`vite build --mode mockup`)로 임시 폴더에 빌드한 뒤 JS · CSS · 자산을 HTML 안에 넣는다.
 * 결과 파일은 서버 · 네트워크 없이 브라우저에서 바로 연다 (file://). 화면의 모든 수치는 데모 데이터다.
 * 외부 의존성 없음 (Node 표준 라이브러리 + 이미 쓰는 vite).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'apps/web');
const outFile = join(root, 'docs/mockup/ax-gate-monitor-mockup.html');
const tmp = mkdtempSync(join(tmpdir(), 'ax-mockup-'));

const MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

/** dir 아래 파일 목록 (상대 경로, '/' 구분) */
function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p, base) : [p.slice(base.length + 1).split('\\').join('/')];
  });
}

/** 인라인 <script> 안에서 HTML 파서가 스크립트를 끝내지 않게 한다 */
const safeScript = (js) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const safeStyle = (css) => css.replace(/<\/(style)/gi, '<\\/$1');

try {
  const r = spawnSync('npx', ['vite', 'build', '--mode', 'mockup', '--outDir', tmp, '--emptyOutDir'], { cwd: web, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`vite build 실패 (종료 코드 ${r.status})`);

  const files = walk(tmp);
  const read = (rel) => readFileSync(join(tmp, rel));
  let html = read('index.html').toString('utf8');

  // CSS 링크 → <style>
  html = html.replace(/<link\s+rel="stylesheet"[^>]*href="\.?\/?([^"]+)"[^>]*>/g, (_, href) => `<style>\n${safeStyle(read(href).toString('utf8'))}\n</style>`);
  // 모듈 스크립트 → 인라인 모듈 (한 덩어리로 빌드돼 동적 import가 없다)
  html = html.replace(/<script\s+type="module"[^>]*src="\.?\/?([^"]+)"[^>]*><\/script>/g, (_, src) => `<script type="module">\n${safeScript(read(src).toString('utf8'))}\n</script>`);
  // 남은 자산 참조(이미지 등) → data URI
  for (const rel of files.filter((f) => f !== 'index.html' && !/\.(js|css)$/.test(f))) {
    const mime = MIME[extname(rel).toLowerCase()] ?? 'application/octet-stream';
    const uri = `data:${mime};base64,${read(rel).toString('base64')}`;
    html = html.split(`./${rel}`).join(uri);
  }
  // 파비콘 요청이 나가지 않게 빈 아이콘을 넣는다
  html = html.replace('<head>', '<head>\n    <link rel="icon" href="data:," />');

  // 남은 파일 참조 검사는 태그 속성만 본다 (인라인 JS · CSS 본문 안의 문자열은 빼고)
  const markup = html.replace(/<script type="module">[\s\S]*?<\/script>/g, '').replace(/<style>[\s\S]*?<\/style>/g, '');
  const left = [...markup.matchAll(/(?:src|href)="(?!data:|#|https?:)([^"]+)"/g)].map((m) => m[1]);
  if (left.length) throw new Error(`HTML에 넣지 못한 파일 참조가 남았습니다: ${left.join(', ')}`);
  if (/import\(\s*["'`]\.\//.test(html)) throw new Error('동적 import가 남았습니다 (한 덩어리 빌드가 아님)');

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html);
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  console.log(`\n목업 파일: ${outFile.slice(root.length + 1)} (${kb} KB)`);
} finally {
  // 이 스크립트가 만든 임시 빌드 폴더만 지운다
  rmSync(tmp, { recursive: true, force: true });
}
