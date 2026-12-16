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

  describe('VOC 피드: 회차마다 가린 데모 VOC가 맨 위에 붙는다 (회차 % 4 = 3이면 2건 함께)', () => {
    it('건수: 1회째 1 · 2회째 2 · 3회째 4(1 + 1 + 2) · 4회째 5 — 원본 6건 뒤에 그대로 이어지고 20건에서 자른다', () => {
      const n = (t: number) => advanceFixture(base, t).voc.feed.length;
      expect(base.voc.feed.length).toBe(6);
      expect([1, 2, 3, 4].map(n)).toEqual([7, 8, 10, 11]);
      expect(n(40)).toBe(20);
      const s = advanceFixture(base, 3);
      expect(s.voc.feed.slice(4).map((v) => v.id)).toEqual(base.voc.feed.map((v) => v.id));
    });
    it('맨 위가 가장 최근: 3회째 [F3, F2, F1, F0], 접수 시각 = 그 회차 asOf (F2 · F3은 3회째, F0은 1회째)', () => {
      const s = advanceFixture(base, 3);
      expect(s.voc.feed.slice(0, 4).map((v) => v.id)).toEqual(['F3', 'F2', 'F1', 'F0']);
      expect(s.voc.feed[0].at).toBe(toIsoKst(FIXTURE_AS_OF_MS + 15_000));
      expect(s.voc.feed[1].at).toBe(toIsoKst(FIXTURE_AS_OF_MS + 15_000));
      expect(s.voc.feed[3].at).toBe(toIsoKst(FIXTURE_AS_OF_MS + 5_000));
    });
    it('앞 회차의 글은 다음 회차에도 같은 id · 같은 내용 (화면이 새 글만 알아보게)', () => {
      const a = advanceFixture(base, 2).voc.feed;
      const b = advanceFixture(base, 3).voc.feed;
      expect(b.slice(2, 4)).toEqual(a.slice(0, 2));
    });
    it('개인정보 없음: 빌번호는 **** 또는 없음, 본문에 숫자 번호 · 전화 형태가 없다', () => {
      const feed = advanceFixture(base, 12).voc.feed;
      for (const v of feed.filter((x) => x.id.startsWith('F'))) {
        expect(v.billNo === null || v.billNo === '****').toBe(true);
        expect(v.text).not.toMatch(/\d{3,}/);
        expect(v.billNo != null).toBe(v.matchedBy === 'bill');
      }
    });

    it('VOC 집계도 붙은 글과 맞춘다 (step 8-7): 1회째 F0(T1 인도장 동 · 추정) 1건 → 최근 1시간 85 + 1 = 86, 평시 37 대비 round((86 ÷ 37 − 1) × 100) = 132%', () => {
      const s = advanceFixture(base, 1);
      expect(base.voc.total1h).toBe(85);
      expect(base.voc.baseline1h).toBe(37);
      expect(s.voc.total1h).toBe(86);
      expect(s.voc.vsBaselinePct).toBe(132);
      expect(s.voc.mapping).toEqual({ bill: 31, inferred: 43, none: 12 });
      expect(s.voc.byCluster.find((b) => b.clusterId === 'gT1E')!.count).toBe(25);
      expect(cl(s, 'gT1E').voc.count1h).toBe(25);
      // 주의 · 정체 구간 연관: 1회째 T1 서편이 주의로 바뀜 → 통합물류 6 + T2 보세 1 19 + T2 보세 2 7 + T1 동 25 + T1 서 5 = 62, 62 ÷ 86 = 72.09% → 72
      expect(s.voc.congestedSharePct).toBe(72);
      expect(s.voc.byCluster.find((b) => b.clusterId === 'gT1W')!.level).toBe('warn');
    });
    it('3회째 F0~F3(추정 · 빌 · 추정 · 빌) 4건 → 89건, 빌 33 · 추정 44 · 미매핑 12, 평시 대비 141%, 구간별 합 = 연결 방식 합 = 전체', () => {
      const s = advanceFixture(base, 3);
      expect(s.voc.total1h).toBe(89);
      expect(s.voc.mapping).toEqual({ bill: 33, inferred: 44, none: 12 });
      expect(s.voc.vsBaselinePct).toBe(141);
      expect(s.voc.byCluster.reduce((a, b) => a + b.count, 0)).toBe(89);
      expect(s.voc.congestedSharePct).toBe(72); // (7 + 20 + 7 + 25 + 5) ÷ 89 = 71.9%
    });
    it('최근 1시간 창: 800회째는 81~800회째(720회 × 5초 = 60분)에 붙은 글만 — 720회 중 회차 % 4 = 3인 180회가 2건 → 900건 + 85 = 985', () => {
      expect(advanceFixture(base, 800).voc.total1h).toBe(985);
      expect(advanceFixture(base, 720).voc.total1h).toBe(85 + 900);
    });
  });
});

