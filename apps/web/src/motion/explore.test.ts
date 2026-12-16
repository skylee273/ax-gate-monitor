import { describe, expect, it } from 'vitest';
import { closeOnKey, hoverClass, hoverMatch, isExpandKey, isHighlighted, linkedClusters, sameHover, toggleOpen } from './explore';

describe('hoverMatch — 호버 연동 강조 판단 (E14)', () => {
  it('호버가 없으면 아무것도 강조 · 흐림 없음', () => {
    expect(hoverMatch(null, { cluster: 'shop' })).toBe('idle');
  });
  it('지도 마커(구간)에 올리면 같은 구간은 강조, 다른 구간은 흐림', () => {
    const h = { cluster: 'gT1E' as const };
    expect(hoverMatch(h, { cluster: 'gT1E' })).toBe('on');
    expect(hoverMatch(h, { cluster: 'gT2' })).toBe('dim');
  });
  it('히트맵 행(처리상태 P13 → 구간 gT1E · gT1W)과 마커: 구간 목록에 들어 있으면 강조', () => {
    const row = { state: 'P13', clusters: ['gT1E', 'gT1W'] as const };
    expect(hoverMatch(row, { cluster: 'gT1W' })).toBe('on');
    expect(hoverMatch(row, { cluster: 'shop' })).toBe('dim');
    // 마커에 올렸을 때 히트맵 행: 행의 구간 목록에 마커 구간이 있으면 강조
    expect(hoverMatch({ cluster: 'gT1E' }, row)).toBe('on');
    expect(hoverMatch({ cluster: 'shop' }, row)).toBe('dim');
  });
  it('히트맵 행끼리: 처리상태가 다르면 구간이 겹쳐도 흐림 (공통 차원은 모두 맞아야 강조)', () => {
    const p13 = { state: 'P13', clusters: ['gT1E'] as const };
    expect(hoverMatch(p13, { state: 'P14', clusters: ['gT1E'] })).toBe('dim');
    expect(hoverMatch(p13, { state: 'P13', clusters: ['gT1E'] })).toBe('on');
  });
  it('인도장 예측: 같은 시간 칸(구간 시작 ms)만 강조, 겹치는 차원이 없으면 idle', () => {
    const t = Date.UTC(2026, 11, 16, 5, 30);
    const h = { gate: 'T1E' as const, bucketStart: t };
    expect(hoverMatch(h, { bucketStart: t })).toBe('on');
    expect(hoverMatch(h, { bucketStart: t + 30 * 60_000 })).toBe('dim');
    expect(hoverMatch(h, { cluster: 'shop' })).toBe('idle');
    expect(hoverMatch(h, {})).toBe('idle');
  });
  it('다음 날: 칸(인도장 × 시)에 올리면 같은 인도장 요약 행 강조, 다른 인도장 흐림, 시간 머리는 같은 시만', () => {
    const h = { gate: 'T2' as const, hour: 14 };
    expect(hoverMatch(h, { gate: 'T2' })).toBe('on');
    expect(hoverMatch(h, { gate: 'CON' })).toBe('dim');
    expect(hoverMatch(h, { hour: 14 })).toBe('on');
    expect(hoverMatch(h, { hour: 9 })).toBe('dim');
    expect(hoverMatch(h, { gate: 'T2', hour: 9 })).toBe('dim');
  });
  it('bucketStart 0 · hour 0도 값으로 본다 (자정)', () => {
    expect(hoverMatch({ hour: 0 }, { hour: 0 })).toBe('on');
    expect(hoverMatch({ hour: 0 }, { hour: 1 })).toBe('dim');
  });
  it('isHighlighted = on일 때만', () => {
    expect(isHighlighted({ cluster: 'shop' }, { cluster: 'shop' })).toBe(true);
    expect(isHighlighted({ cluster: 'shop' }, { cluster: 's2g' })).toBe(false);
    expect(isHighlighted(null, { cluster: 'shop' })).toBe(false);
  });
  it('hoverClass: on → hv-on, dim → hv-dim, idle → null', () => {
    expect(hoverClass('on')).toBe('hv-on');
    expect(hoverClass('dim')).toBe('hv-dim');
    expect(hoverClass('idle')).toBeNull();
  });
  it('sameHover: 같은 내용이면 같다 (상태를 다시 세우지 않으려고)', () => {
    expect(sameHover(null, null)).toBe(true);
    expect(sameHover({ cluster: 'shop' }, { cluster: 'shop' })).toBe(true);
    expect(sameHover({ cluster: 'shop' }, { cluster: 'shopwh' })).toBe(false);
    expect(sameHover({ state: 'P01', clusters: ['shop', 'tcenter'] }, { state: 'P01', clusters: ['shop', 'tcenter'] })).toBe(true);
    expect(sameHover({ state: 'P01', clusters: ['shop'] }, { state: 'P01', clusters: ['shop', 'tcenter'] })).toBe(false);
    expect(sameHover({ hour: 1 }, null)).toBe(false);
  });
});

describe('linkedClusters — 히트맵 처리상태 행과 이어진 구간 (구간 표의 행에 그 처리상태가 있는 구간)', () => {
  const clusters = [
    { id: 'shop' as const, rows: [{ processStateId: 'P01' }, { processStateId: 'P02' }] },
    { id: 'tcenter' as const, rows: [{ processStateId: 'P01' }, { processStateId: 'P08' }] },
    { id: 'gT1E' as const, rows: [] },
  ];
  it('P01 → shop · tcenter (구간 순서대로), P08 → tcenter, 없는 상태 → 빈 목록', () => {
    expect(linkedClusters('P01', clusters)).toEqual(['shop', 'tcenter']);
    expect(linkedClusters('P08', clusters)).toEqual(['tcenter']);
    expect(linkedClusters('P13', clusters)).toEqual([]);
  });
});

describe('펼침 상태 — 한 번에 하나만 열림', () => {
  it('닫힌 상태에서 누르면 열림, 같은 것을 다시 누르면 닫힘, 다른 것을 누르면 그것만 열림', () => {
    expect(toggleOpen(null, 'T1E')).toBe('T1E');
    expect(toggleOpen('T1E', 'T1E')).toBeNull();
    expect(toggleOpen('T1E', 'T2')).toBe('T2');
  });
  it('Enter · Space(" ")로 펼침, 그 밖의 키는 아님', () => {
    expect(isExpandKey('Enter')).toBe(true);
    expect(isExpandKey(' ')).toBe(true);
    expect(isExpandKey('Tab')).toBe(false);
    expect(isExpandKey('Escape')).toBe(false);
  });
  it('Esc는 열린 것을 닫고, 다른 키는 그대로', () => {
    expect(closeOnKey('P01-14', 'Escape')).toBeNull();
    expect(closeOnKey('P01-14', 'Enter')).toBe('P01-14');
    expect(closeOnKey(null, 'Escape')).toBeNull();
  });
});
