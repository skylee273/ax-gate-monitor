import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GroupStat } from '@ax/shared';
import { bucketDiffText, extraGroups, LATE_BILLS_LABEL, ONEPACK_TERMS, workloadLine } from './onePackText';
import { HELP_FIGURES, ONEPACK_HELP_KEY, readHelpOpen, writeHelpOpen } from './onePackHelp';

/** localStorage 대역 */
function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('원패킹 설명 카드 펼침 기억 (ax.onepackHelp)', () => {
  it('키 이름', () => {
    expect(ONEPACK_HELP_KEY).toBe('ax.onepackHelp');
  });
  it('처음 방문(값 없음)은 펼침', () => {
    expect(readHelpOpen(mem())).toBe(true);
  });
  it("접어 두면 '0' → 접힘, '1' → 펼침, 모르는 값은 펼침", () => {
    expect(readHelpOpen(mem({ 'ax.onepackHelp': '0' }))).toBe(false);
    expect(readHelpOpen(mem({ 'ax.onepackHelp': '1' }))).toBe(true);
    expect(readHelpOpen(mem({ 'ax.onepackHelp': 'x' }))).toBe(true);
  });
  it("접으면 '0', 펼치면 '1'로 적는다", () => {
    const s = mem();
    writeHelpOpen(false, s);
    expect(s.m.get('ax.onepackHelp')).toBe('0');
    expect(readHelpOpen(s)).toBe(false);
    writeHelpOpen(true, s);
    expect(s.m.get('ax.onepackHelp')).toBe('1');
    expect(readHelpOpen(s)).toBe(true);
  });
  it('저장소가 없거나 막혀 있으면 펼침 · 쓰기는 조용히 넘어감', () => {
    expect(readHelpOpen(null)).toBe(true);
    const broken = { getItem: () => { throw new Error('막힘'); }, setItem: () => { throw new Error('막힘'); }, removeItem: () => undefined };
    expect(readHelpOpen(broken)).toBe(true);
    expect(() => writeHelpOpen(false, broken)).not.toThrow();
  });
});

const stat = (customers: number, undeliveredRate: number | null = null): GroupStat => ({
  customers, bills: customers * 2, undeliveredRate, handoverMedianMin: null, handoverP90Min: null,
});

describe('설명 카드와 화면이 같은 용어 문자열을 쓴다', () => {
  it('늦게 도착한 빌 = LATE_BILLS_LABEL (작업량 문장에도 같은 말)', () => {
    expect(ONEPACK_TERMS.lateBills).toBe(LATE_BILLS_LABEL);
    expect(workloadLine({ estimated: true, lateBills: 53, minPerBill: 4, totalMin: 212, personHours: 3.5, byGate: [] })).toContain(ONEPACK_TERMS.lateBills);
  });
  it("빌 수별 표의 '표본 부족'은 ONEPACK_TERMS.shortSample", () => {
    const row = { onePack: stat(10, 0.1), split: stat(40, 0.2), undeliveredDiff: { value: 0.1, low: 0, high: 0.2 } };
    expect(bucketDiffText(row, 30).text).toBe(ONEPACK_TERMS.shortSample);
  });
  it("비교 밖 행 이름은 ONEPACK_TERMS.partial · noneReceived", () => {
    const names = extraGroups({ partial: stat(12, 0.25), noneReceived: 3 }).map((g) => g.name);
    expect(names).toEqual([ONEPACK_TERMS.partial, ONEPACK_TERMS.noneReceived]);
  });
  it('화면(OnePackView)이 나머지 용어를 상수로 쓴다', () => {
    const src = readFileSync(new URL('./OnePackView.tsx', import.meta.url), 'utf8');
    // 상수 참조(ONEPACK_TERMS.k) 또는 같은 글자 그대로 — 표 머리 줄은 다른 step(표 정리)과 겹치지 않게 글자로 둔다
    for (const k of ['splitRate', 'undeliveredRate', 'diff', 'workload'] as const) {
      expect(src.includes(`ONEPACK_TERMS.${k}`) || src.includes(ONEPACK_TERMS[k]), k).toBe(true);
    }
    expect(src).toContain('ONEPACK_TERMS.splitRate');
    expect(src).toContain('ONEPACK_TERMS.workload');
  });
  it('그림 3의 화살표 이름표는 모두 ONEPACK_TERMS의 값이다 (설명에만 있는 말이 없다)', () => {
    const terms = new Set<string>(Object.values(ONEPACK_TERMS));
    const labels = HELP_FIGURES.read.labels;
    expect(labels.length).toBeGreaterThanOrEqual(5);
    for (const l of labels) expect(terms.has(l.term)).toBe(true);
    // 추정 · 대용값인 용어는 그림에서도 밝힌다
    const late = labels.find((l) => l.term === ONEPACK_TERMS.lateBills);
    expect(late?.note).toContain('실제로 합친 건수 아님');
    const work = labels.find((l) => l.term === ONEPACK_TERMS.workload);
    expect(work?.note).toContain('추정');
  });
  it('세 그림 모두 제목 · 설명 문장(2~3문장)이 있다', () => {
    for (const f of [HELP_FIGURES.onePack, HELP_FIGURES.split, HELP_FIGURES.read]) {
      expect(f.title.length).toBeGreaterThan(0);
      const n = f.text.split(/(?<=\.)\s+/).filter(Boolean).length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(3);
    }
  });
});
