import { describe, expect, it } from 'vitest';
import { heatCellDetail } from './heatDetail';

const thresholds = { warn: 1.2, jam: 1.5 };
const heat = { hours: [13, 14, 15, 16], currentHour: 14 };
const clusters = [
  { id: 'gT1E' as const, name: 'T1 인도장 동', rows: [{ processStateId: 'P13', count: 12 }, { processStateId: 'P15', count: 4 }] },
  { id: 'gT1W' as const, name: 'T1 인도장 서', rows: [{ processStateId: 'P13', count: 5 }] },
  { id: 'shop' as const, name: 'T1 면세매장', rows: [{ processStateId: 'P01', count: 30 }] },
];
const rowP13 = { processStateId: 'P13', processState: '인도장 대기', cells: [0.9, 1.35, 1.6, null] };
const rowP15 = { processStateId: 'P15', processState: '미인도', cells: [1.1, 2, null, null] };

describe('heatCellDetail — 히트맵 칸 근거 (E11)', () => {
  it('지금 칸(14시) 체류 행: SLA 대비 135% → 주의(1.2 초과 1.5 이하), 체류 빌 = 이어진 구간 행 합 12 + 5 = 17건', () => {
    const d = heatCellDetail(rowP13, 1, heat, thresholds, clusters);
    expect(d.title).toBe('인도장 대기 · 14시');
    expect(d.ratio).toBe(1.35);
    expect(d.basis).toBe('SLA');
    expect(d.tone).toBe('warn');
    expect(d.when).toBe('now');
    expect(d.lines).toEqual([
      ['SLA 대비', '135%'],
      ['체류 빌', '17건 (지금 · 구간 표 합)'],
      ['평시 대비', '— (이 칸은 SLA 기준)'],
      ['구간', 'T1 인도장 동 · T1 인도장 서'],
    ]);
  });
  it('15시 이후 칸은 예측(추정): 160% → 정체, 체류 빌은 시간대별 자료 없음', () => {
    const d = heatCellDetail(rowP13, 2, heat, thresholds, clusters);
    expect(d.when).toBe('future');
    expect(d.tone).toBe('crit');
    expect(d.lines[0]).toEqual(['SLA 대비 (예측)', '160%']);
    expect(d.lines[1]).toEqual(['체류 빌', '— (시간대별 건수 자료 없음)']);
  });
  it('지난 칸(13시): 90% → 강조 없음', () => {
    const d = heatCellDetail(rowP13, 0, heat, thresholds, clusters);
    expect(d.when).toBe('past');
    expect(d.tone).toBe('none');
    expect(d.lines[0]).toEqual(['SLA 대비', '90%']);
  });
  it('미인도(건수 행)는 평시 대비 건수: 지금 200% → 정체, 건수 4건, SLA 대비 칸 없음', () => {
    const d = heatCellDetail(rowP15, 1, heat, thresholds, clusters);
    expect(d.basis).toBe('평시');
    expect(d.tone).toBe('crit');
    expect(d.lines).toEqual([
      ['평시 대비 건수', '200%'],
      ['건수', '4건 (지금 · 구간 표 합)'],
      ['SLA 대비', '— (건수 행)'],
      ['구간', 'T1 인도장 동'],
    ]);
  });
  it('값 없는 칸: 데이터 없음 · 강조 없음 · 이어진 구간 없으면 "—"', () => {
    const d = heatCellDetail({ processStateId: 'P20', processState: '기타', cells: [null, null, null, null] }, 3, heat, thresholds, clusters);
    expect(d.ratio).toBeNull();
    expect(d.tone).toBe('none');
    expect(d.lines[0]).toEqual(['SLA 대비 (예측)', '데이터 없음']);
    expect(d.lines[1]).toEqual(['체류 빌', '— (시간대별 건수 자료 없음)']);
    expect(d.lines[3]).toEqual(['구간', '—']);
  });
});
