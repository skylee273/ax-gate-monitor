import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DIM_OPACITY, DUR_BASE_MS, DUR_FAST_MS, DUR_FLASH_MS, DUR_RING_MS, EASE_OUT } from './tokens';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
/** :root 첫 블록에서 토큰 값 꺼내기 */
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
const token = (name: string) => rootBlock.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
const sec = (v: string | undefined) => (v?.endsWith('ms') ? Number(v.slice(0, -2)) : Number(v?.replace(/s$/, '')) * 1000);

describe('모션 토큰 — styles.css :root와 tokens.ts가 같은 값', () => {
  it('지속: --dur-fast 0.2s = 200ms, --dur-base 0.4s = 400ms, --dur-flash 1.4s = 1400ms', () => {
    expect(sec(token('--dur-fast'))).toBe(200);
    expect(sec(token('--dur-base'))).toBe(400);
    expect(sec(token('--dur-flash'))).toBe(1400);
    expect([DUR_FAST_MS, DUR_BASE_MS, DUR_FLASH_MS]).toEqual([200, 400, 1400]);
  });
  it('마커 고리: --dur-ring 0.9s = 900ms (8-2 관제 모션 블록)', () => {
    expect(sec(css.match(/--dur-ring:\s*([^;]+);/)?.[1].trim())).toBe(900);
    expect(DUR_RING_MS).toBe(900);
  });
  it('정체 마커의 끝없는 맥박(pulse infinite)이 없다 — 나빠진 순간 한 번만', () => {
    expect(css).not.toMatch(/@keyframes pulse\b/);
    expect(css).toMatch(/\.marker \.ring\.ring-worse\.ring-a\s*\{[^}]*animation:[^;}]*var\(--dur-ring\)/);
  });
  it('호버 · 선택 때 나머지 투명도: --dim-opacity 0.4 (8-3 탐색 블록) = DIM_OPACITY, 흐림 클래스가 그 값을 쓴다', () => {
    expect(Number(css.match(/--dim-opacity:\s*([^;]+);/)?.[1].trim())).toBe(0.4);
    expect(DIM_OPACITY).toBe(0.4);
    expect(css).toMatch(/\.hv-dim, \.marker-wrap\.hv-dim \{ opacity: var\(--dim-opacity\); \}/);
  });
  it('감속 곡선 --ease-out = cubic-bezier(0.25, 0.1, 0.25, 1)', () => {
    expect(token('--ease-out')).toBe('cubic-bezier(0.25, 0.1, 0.25, 1)');
    expect(EASE_OUT).toBe('cubic-bezier(0.25, 0.1, 0.25, 1)');
  });
  it('하이라이트 · 강조 · 구분선 토큰이 있다', () => {
    for (const n of ['--accent', '--flash-worse', '--flash-better', '--hairline']) expect(token(n), n).toBeTruthy();
  });
  it('움직임 줄이기: OS 미디어쿼리와 data-reduce-motion이 함께 애니메이션 · 전환을 끈다', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*[^{]*\{\s*animation: none !important; transition: none !important;/);
    expect(css).toMatch(/:root\[data-reduce-motion\] \*[^{]*\{\s*animation: none !important; transition: none !important;/);
  });
  it('숫자는 .num { font-variant-numeric: tabular-nums }', () => {
    expect(css).toMatch(/\.num\s*\{[^}]*font-variant-numeric: tabular-nums/);
  });
});
