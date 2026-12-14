import { describe, expect, it } from 'vitest';
import { clusterOf, formatDbTime, inferSaleType, parseDbTime, PROCESS_STATES, sequenceResolver, stageOf, STANDARD_PATHS, type SaleType } from './index.js';

describe('stageOf', () => {
  it('디자인 규칙과 일치', () => {
    expect(stageOf('00', '01')).toBe(0);
    expect(stageOf('02', '23')).toBe(2);
    expect(stageOf('02', '31')).toBe(3);
    expect(stageOf('04', '41')).toBe(4);
    expect(stageOf('05', '31')).toBe(1);
    expect(stageOf('03', '13')).toBe(1);
  });
});

describe('sequenceResolver', () => {
  it('표준 경로를 순서대로 따라가면 모든 처리상태를 정확히 판정한다', () => {
    for (const [saleType, routes] of Object.entries(STANDARD_PATHS)) {
      for (const path of Object.values(routes)) {
        let prev: string | null = null;
        for (const [expected, combo] of path!) {
          const [bill, loc] = combo.split('/');
          const got = sequenceResolver.resolve({ saleType: saleType as SaleType, bill, loc, prevStateId: prev });
          expect(got?.id, `${saleType} ${combo}`).toBe(expected);
          prev = got!.id;
        }
      }
    }
  });

  it('표준 경로의 조합은 모두 처리상태 표에 존재한다', () => {
    for (const [saleType, routes] of Object.entries(STANDARD_PATHS)) {
      for (const path of Object.values(routes)) {
        for (const [id, combo] of path!) {
          const def = PROCESS_STATES.find((p) => p.id === id)!;
          expect(def.combos[saleType as SaleType]).toContain(combo);
        }
      }
    }
  });
});

describe('inferSaleType', () => {
  it('판매 행의 상품위치로 판매형태를 정한다', () => {
    expect(inferSaleType([{ bill: '00', loc: '00' }])).toBe('대면');
    expect(inferSaleType([{ bill: '00', loc: '01' }])).toBe('전시점');
    expect(inferSaleType([{ bill: '00', loc: '02' }])).toBe('전시통물');
    expect(inferSaleType([{ bill: '02', loc: '31' }])).toBeNull();
  });
});

describe('clusterOf', () => {
  it('보세운송·인도장은 인도장 코드로 나뉜다', () => {
    expect(clusterOf('P12', '전시통물', '23', 'T2')).toBe('t2g2');
    expect(clusterOf('P12', '대면', '23', 'CON')).toBe('t2g1');
    expect(clusterOf('P07', '대면', '22', 'T1E')).toBe('shopwh');
    expect(clusterOf('P07', '대면', '21', 'T1E')).toBe('s2g');
    expect(clusterOf('P13', '대면', '31', null)).toBeNull();
    expect(clusterOf('P01', '전시통물', '02', null)).toBe('tcenter');
  });
});

describe('time', () => {
  it('DB 시각 문자열 왕복 변환 (KST)', () => {
    const s = '2026121414320712';
    expect(formatDbTime(parseDbTime(s))).toBe(s);
    expect(new Date(parseDbTime('20261214000000')).toISOString()).toBe('2026-12-13T15:00:00.000Z');
  });
});
