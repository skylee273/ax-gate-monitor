import { describe, expect, it } from 'vitest';
import { toIsoKst } from '@ax/shared';
import { FIXTURE_AS_OF_MS, makeFixture } from './fixture';
import { advanceFixture, FIXTURE_TICK_MS, LEVEL_CYCLE_ID } from './fixtureTick';

const base = makeFixture();
const cl = (s: ReturnType<typeof makeFixture>, id: string) => s.clusters.find((c) => c.id === id)!;

describe('데모 스냅샷 진행 — 목업에서 수집이 새로 온 것처럼 (결정적)', () => {
  it('5초마다 한 번', () => {
    expect(FIXTURE_TICK_MS).toBe(5000);
  });
  it('0회째는 원래 데모 스냅샷 그대로', () => {
    expect(advanceFixture(base, 0)).toEqual(base);
  });
  it('같은 회차는 같은 결과, 원본은 바꾸지 않는다', () => {
    const before = JSON.stringify(base);
    expect(advanceFixture(base, 3)).toEqual(advanceFixture(base, 3));
    expect(JSON.stringify(base)).toBe(before);
  });
  it('기준 시각: 14:32:07 + 2회 × 5초 = 14:32:17', () => {
    const s = advanceFixture(base, 2);
    expect(s.asOf).toBe(toIsoKst(FIXTURE_AS_OF_MS + 10_000));
    expect(s.asOf).toContain('14:32:17');
    expect(s.collector.lastPollAt).toBe(toIsoKst(FIXTURE_AS_OF_MS + 10_000 - 20_000));
  });
  it('체류 빌: 증감표 [0, +3, −2, +4, −1, +2]를 (회차 + 구간 순번) % 6으로 — 1회째 판매점(0번) 56 + 3 = 59, 통합물류(2번) 232 + 4 = 236', () => {
    const s = advanceFixture(base, 1);
    expect(cl(s, 'shop').count).toBe(59);
    expect(cl(s, 'tcenter').count).toBe(236);
    // 행 합도 같이 바뀐다 (첫 체류 행 22 → 25)
    expect(cl(s, 'shop').rows[0].count).toBe(25);
  });
  it('처리 중 빌: 1회째 증감 합 3 − 2 + 4 − 1 + 2 + 0 + 3 − 2 + 4 − 1 = 10 → 920 + 10 = 930. 단계별 합도 같은 만큼', () => {
    const s = advanceFixture(base, 1);
    expect(s.kpi.inProcess).toBe(930);
    const stageSum = (x: typeof s) => x.stages.reduce((a, st) => a + st.count, 0);
    expect(stageSum(s) - stageSum(base)).toBe(10);
  });
  it('1시간 인도: 182 + [0, 2, 5, 3][회차 % 4] — 1회째 184, 2회째 187', () => {
    expect(advanceFixture(base, 1).kpi.delivered1h).toBe(184);
    expect(advanceFixture(base, 2).kpi.delivered1h).toBe(187);
  });
  it('T1 서편(gT1W) 등급 순환: 원활(0.88) → 주의((1.1 + 1.4) ÷ 2 = 1.25) → 정체(1.4 + 0.15 = 1.55) → 주의 → 원활', () => {
    expect(LEVEL_CYCLE_ID).toBe('gT1W');
    expect(cl(base, 'gT1W').level).toBe('ok');
    const lv = [1, 2, 3, 4].map((t) => cl(advanceFixture(base, t), 'gT1W'));
    expect(lv.map((c) => c.level)).toEqual(['warn', 'jam', 'warn', 'ok']);
    expect(lv[0].ratio).toBeCloseTo(1.25, 10);
    expect(lv[0].avgDwellMin).toBeCloseTo(75, 10); // 1.25 × SLA 60분
    expect(lv[1].avgDwellMin).toBeCloseTo(93, 10); // 1.55 × 60
  });
  it('등급 경계는 넘겨받은 설정을 따른다: 주의 1.3 · 정체 1.6이면 1회째 비율 1.45 → 주의, 2회째 1.75 → 정체', () => {
    const settings = { ...base.settings, thresholds: { warn: 1.3, jam: 1.6 } };
    const s1 = advanceFixture(base, 1, settings);
    expect(cl(s1, 'gT1W').ratio).toBeCloseTo(1.45, 10);
    expect(cl(s1, 'gT1W').level).toBe('warn');
    expect(cl(advanceFixture(base, 2, settings), 'gT1W').level).toBe('jam');
    expect(s1.settings).toBe(settings);
  });
  it('히트맵: 현재 시각 칸만 [1, 1.15, 0.9, 1.25, 0.95, 1.1][(회차 + 행 순번) % 6]배 — 다른 시각 칸 · 빈 칸은 그대로', () => {
    const ci = base.heatmap.hours.indexOf(base.heatmap.currentHour);
    const s1 = advanceFixture(base, 1);
    const r0 = base.heatmap.rows[0].cells[ci]!;
    expect(s1.heatmap.rows[0].cells[ci]).toBeCloseTo(r0 * 1.15, 10);
    const r1 = base.heatmap.rows[1].cells[ci]!;
    expect(s1.heatmap.rows[1].cells[ci]).toBeCloseTo(r1 * 0.9, 10);
    s1.heatmap.rows.forEach((r, j) => r.cells.forEach((v, i) => i !== ci && expect(v).toBe(base.heatmap.rows[j].cells[i])));
    expect(base.heatmap.rows[0].cells[ci]).toBe(r0);
  });
});
