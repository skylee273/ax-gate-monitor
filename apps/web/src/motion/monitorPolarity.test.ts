import { describe, expect, it } from 'vitest';
import { changeOf } from './change';
import { levelCountPolarity, MONITOR_POLARITY as P, stagePolarity } from './monitorPolarity';

describe('관제 탭 극성 표 — 늘면 나쁜가 · 좋은가 · 방향 없음', () => {
  it('체류 · 대기 · 정체 쪽 값은 늘면 나쁨(higherWorse)', () => {
    for (const k of ['inProcess', 'avgLeadMin', 'dwellCount', 'avgDwellMin', 'slaRatio', 'heatCell', 'vocCount', 'vocVsBaselinePct', 'vocCongestedSharePct', 'undelivered', 'returnPending', 'departureRisk', 'saleInProcess', 'saleLeadMin'] as const)
      expect(P[k], k).toBe('higherWorse');
  });
  it('인도 · 수령은 늘면 좋음(higherBetter)', () => {
    expect(P.delivered1h).toBe('higherBetter');
    expect(P.receivedCount).toBe('higherBetter');
  });
  it('상관 r · 매핑 방식별 건수 · 빌상태×상품위치 칸(처리 중 + 최근 1시간 인도가 섞임)은 방향 없음(neutral)', () => {
    expect(P.correlationR).toBe('neutral');
    expect(P.vocMapping).toBe('neutral');
    expect(P.matrixCount).toBe('neutral');
  });
  it('체류 빌 56 → 59(+3): higherWorse → worse(주황)', () => {
    expect(changeOf(56, 59, P.dwellCount)).toBe('worse');
  });
  it('1시간 인도 182 → 184: higherBetter → better(회색), 187 → 184 → worse', () => {
    expect(changeOf(182, 184, P.delivered1h)).toBe('better');
    expect(changeOf(187, 184, P.delivered1h)).toBe('worse');
  });
  it('VOC 12 → 15건: worse. 상관 r 0.31 → 0.52: 방향 없음이라 회색(better)', () => {
    expect(changeOf(12, 15, P.vocCount)).toBe('worse');
    expect(changeOf(0.31, 0.52, P.correlationR)).toBe('better');
    expect(changeOf(0.52, 0.31, P.correlationR)).toBe('better');
  });
  it('히트맵 칸 SLA 대비 0.88 → 1.25: worse, 1.55 → 1.25: better', () => {
    expect(changeOf(0.88, 1.25, P.heatCell)).toBe('worse');
    expect(changeOf(1.55, 1.25, P.heatCell)).toBe('better');
  });
});

describe('stagePolarity — 단계별 현황', () => {
  it('0~3단계(주문 · 창고작업 · 보세운송신고 · 인도장 대기)는 체류 빌: 늘면 나쁨', () => {
    expect([0, 1, 2, 3].map(stagePolarity)).toEqual(['higherWorse', 'higherWorse', 'higherWorse', 'higherWorse']);
  });
  it('4단계(수령)는 최근 1시간 고객인도: 늘면 좋음 — 30 → 28이면 worse', () => {
    expect(stagePolarity(4)).toBe('higherBetter');
    expect(changeOf(30, 28, stagePolarity(4))).toBe('worse');
  });
});

describe('levelCountPolarity — 도면 등급별 구간 수', () => {
  it('정체 · 주의 구간 수는 늘면 나쁨, 원활 구간 수는 늘면 좋음', () => {
    expect(levelCountPolarity('jam')).toBe('higherWorse');
    expect(levelCountPolarity('warn')).toBe('higherWorse');
    expect(levelCountPolarity('ok')).toBe('higherBetter');
  });
  it('정체 1 → 2: worse, 원활 9 → 8: worse', () => {
    expect(changeOf(1, 2, levelCountPolarity('jam'))).toBe('worse');
    expect(changeOf(9, 8, levelCountPolarity('ok'))).toBe('worse');
  });
});
