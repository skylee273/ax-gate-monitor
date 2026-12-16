import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BSD3_TEXT, ISC_TEXT, NOTICES } from './licenses';

const ROOT = resolve(__dirname, '../../../..');

/** node_modules 아래 d3-* · internmap 패키지 (이름@판 → 라이선스), @types 제외 */
function installed(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, depth: number) => {
    if (!existsSync(dir) || depth > 3) return;
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.') || name.startsWith('@')) continue;
      const pkg = join(dir, name, 'package.json');
      if ((name.startsWith('d3-') || name === 'internmap') && existsSync(pkg)) {
        const p = JSON.parse(readFileSync(pkg, 'utf8')) as { name: string; version: string; license: string };
        out.set(`${p.name}@${p.version}`, p.license);
      }
      walk(join(dir, name, 'node_modules'), depth + 1);
    }
  };
  walk(join(ROOT, 'node_modules'), 0);
  walk(join(ROOT, 'apps/web/node_modules'), 0);
  return out;
}

describe('d3 라이선스 고지', () => {
  it('설치된 d3 모듈(웹이 끌어오는 것 전부)이 고지 목록과 판 · 라이선스까지 같다', () => {
    const got = installed();
    const listed = new Map(NOTICES.map((n) => [`${n.name}@${n.version}`, n.license]));
    expect(listed).toEqual(got);
  });

  it('BSD-3-Clause 본문은 d3-sankey LICENSE와 같다 (저작권 줄 다음부터)', () => {
    const lic = readFileSync(join(ROOT, 'node_modules/d3-sankey/LICENSE'), 'utf8').trim();
    expect(lic).toBe(`Copyright 2015, Mike Bostock\n${BSD3_TEXT}`);
    expect(BSD3_TEXT).toContain('Redistributions in binary form must reproduce the above copyright notice');
  });

  it('ISC 본문은 d3-force LICENSE와 같다', () => {
    const lic = readFileSync(join(ROOT, 'node_modules/d3-force/LICENSE'), 'utf8').trim();
    expect(lic).toBe(`Copyright 2010-2026 Mike Bostock\n\n${ISC_TEXT}`);
  });
});
