import { describe, expect, it } from 'vitest';
import { CLUSTERS, DEFAULT_SETTINGS, FLOW_NETWORK_DEFAULTS, FLOW_NETWORK_LABEL, flowNodeIndex, levelOf } from '@ax/shared';
import { fixtureFlowDays, fixtureFlowNetwork, fixtureFlowSankey, fixtureFlowTimeline } from './flowFixture';
import { FIXTURE_AS_OF_MS } from './fixture';

const at = (hm: string, d = '14') => Date.parse(`2026-12-${d}T${hm}:00+09:00`);
const NET = { ...FLOW_NETWORK_DEFAULTS };

describe('흐름 데모 자료 — 날짜', () => {
  it('12 · 13 · 14일 (오래된 것부터)', () => {
    expect(fixtureFlowDays()).toEqual(['20261212', '20261213', '20261214']);
  });
});

describe('흐름 데모 자료 — 타임라인', () => {
  it('지난 날은 00:00 ~ 23:50 10분 칸 144개, 칸마다 구간 10개', () => {
    const tl = fixtureFlowTimeline('20261213');
    expect(tl.stepMin).toBe(10);
    expect(tl.points.length).toBe(144);
    expect(tl.points[0].t).toBe(at('00:00', '13'));
    expect(tl.points.at(-1)!.t).toBe(at('23:50', '13'));
    for (const p of tl.points) expect(p.items.map((i) => i.id)).toEqual(CLUSTERS.map((c) => c.id));
  });

  it('오늘(14일)은 데모 기준 시각(14:32)이 든 칸(14:30)까지만', () => {
    const tl = fixtureFlowTimeline('20261214');
    expect(FIXTURE_AS_OF_MS).toBe(at('14:32') + 7000);
    expect(tl.points.at(-1)!.t).toBe(at('14:30'));
    expect(tl.points.length).toBe(14 * 6 + 4);
  });

  it('등급은 설정 기본 경계로 비율에서 나온다 (서버 levelOf와 같은 규칙)', () => {
    for (const p of fixtureFlowTimeline('20261212').points)
      for (const i of p.items) expect(i.level).toBe(levelOf(i.ratio, DEFAULT_SETTINGS.thresholds));
  });

  it('하루 안에 정체 · 주의 · 원활이 모두 나온다 (화면 확인용)', () => {
    const lv = new Set(fixtureFlowTimeline('20261213').points.flatMap((p) => p.items.map((i) => i.level)));
    expect([...lv].sort()).toEqual(['jam', 'ok', 'warn']);
  });

  it('결정적이다 (같은 날 같은 값)', () => {
    expect(fixtureFlowTimeline('20261212')).toEqual(fixtureFlowTimeline('20261212'));
    expect(fixtureFlowTimeline('20261212')).not.toEqual({ ...fixtureFlowTimeline('20261213'), date: '20261212' });
  });

  it('기록이 없는 날은 빈 점 목록 (서버와 같음)', () => {
    expect(fixtureFlowTimeline('20261201')).toEqual({ date: '20261201', stepMin: 10, points: [] });
  });
});

describe('흐름 데모 자료 — 흐름도', () => {
  it('범위와 겹치는 시만 합친다. 0건 링크는 없다', () => {
    const s = fixtureFlowSankey('20261213', '09:30', '11:00', null);
    expect(s.hours).toEqual([9, 10]);
    expect(s.from).toBe('09:30');
    expect(s.to).toBe('11:00');
    expect(s.includesLive).toBe(false);
    expect(s.links.length).toBeGreaterThan(10);
    for (const l of s.links) expect(l.count).toBeGreaterThan(0);
    expect(s.links.every((l) => l.breakdown === undefined && l.byHour === undefined)).toBe(true);
  });

  it('뒤로 가는 이동은 backward로 표시된다 (노드 순서 기준)', () => {
    const s = fixtureFlowSankey('20261213', '00:00', '24:00', null);
    for (const l of s.links) expect(l.backward).toBe(flowNodeIndex(l.target) <= flowNodeIndex(l.source));
    expect(s.links.some((l) => l.backward)).toBe(true);
  });

  it('노드는 링크에 나온 것만, 노드 순서대로', () => {
    const s = fixtureFlowSankey('20261213', '06:00', '24:00', null);
    const ids = s.nodes.map((n) => n.id);
    expect(ids).toEqual([...ids].sort((a, b) => flowNodeIndex(a) - flowNodeIndex(b)));
    expect(new Set(ids)).toEqual(new Set(s.links.flatMap((l) => [l.source, l.target])));
  });

  it('by가 있으면 분해 합 = 건수, 시별 합 = 건수', () => {
    for (const by of ['saleType', 'gate'] as const) {
      const s = fixtureFlowSankey('20261212', '08:00', '20:00', by);
      expect(s.by).toBe(by);
      for (const l of s.links) {
        expect(Object.values(l.breakdown!).reduce((a, b) => a + b, 0)).toBe(l.count);
        expect(l.byHour!.reduce((a, b) => a + b.count, 0)).toBe(l.count);
        // 시마다 분해 합 = 그 시 건수, 시별 분해를 모으면 링크 분해
        const sum: Record<string, number> = {};
        for (const h of l.byHour!) {
          expect(Object.values(h.breakdown!).reduce((a, b) => a + b, 0)).toBe(h.count);
          for (const [k, v] of Object.entries(h.breakdown!)) sum[k] = (sum[k] ?? 0) + v;
        }
        expect(sum).toEqual(l.breakdown);
      }
    }
  });

  it('오늘 범위에 진행 중인 시(14시)가 들면 includesLive, 그 뒤 시는 없다', () => {
    const s = fixtureFlowSankey('20261214', '06:00', '24:00', null);
    expect(s.includesLive).toBe(true);
    expect(s.hours.at(-1)).toBe(14);
    expect(fixtureFlowSankey('20261214', '06:00', '12:00', null).includesLive).toBe(false);
  });
});

describe('흐름 데모 자료 — 연결망', () => {
  it('추정 표시 · 쓴 기준값 · 표본 수를 함께 준다', () => {
    const n = fixtureFlowNetwork('20261213', '06:00', '24:00', NET);
    expect(n.estimated).toBe(true);
    expect(n.label).toBe(FLOW_NETWORK_LABEL);
    expect(n.params).toEqual({ ...NET, stepMin: 10 });
    expect(n.samples).toBe(108);
    expect(n.nodes.map((x) => x.id)).toEqual(CLUSTERS.map((c) => c.id));
  });

  it('|r| ≥ minR · 시차 ≤ maxLagMin · n ≥ minSamples만, 음의 상관도 들어 있다', () => {
    const n = fixtureFlowNetwork('20261213', '06:00', '24:00', NET);
    expect(n.links.length).toBeGreaterThan(3);
    for (const l of n.links) {
      expect(Math.abs(l.r)).toBeGreaterThanOrEqual(NET.minR);
      expect(l.lagMin).toBeLessThanOrEqual(NET.maxLagMin);
      expect(l.n).toBeGreaterThanOrEqual(NET.minSamples);
      expect(flowNodeIndex(l.source)).toBeLessThan(flowNodeIndex(l.target));
    }
    expect(n.links.some((l) => l.r < 0)).toBe(true);
    const strict = fixtureFlowNetwork('20261213', '06:00', '24:00', { ...NET, minR: 0.8, maxLagMin: 10 });
    for (const l of strict.links) expect(Math.abs(l.r) >= 0.8 && l.lagMin <= 10).toBe(true);
    expect(strict.links.length).toBeLessThan(n.links.length);
  });

  it('표본이 minSamples보다 적으면 선이 없다', () => {
    const n = fixtureFlowNetwork('20261213', '10:00', '11:00', NET);
    expect(n.samples).toBe(6);
    expect(n.links).toEqual([]);
  });
});

describe('흐름 데모 자료 — 개인정보', () => {
  it('빌번호 · 고객번호 · 묶음 키 같은 식별자 필드가 없다 (집계만)', () => {
    const all = JSON.stringify([
      fixtureFlowTimeline('20261214'),
      fixtureFlowSankey('20261214', '06:00', '24:00', 'saleType'),
      fixtureFlowSankey('20261214', '06:00', '24:00', 'gate'),
      fixtureFlowNetwork('20261214', '06:00', '24:00', NET),
    ]);
    expect(all).not.toMatch(/BILL|CUST|bill|cust|packKey|voc(Text|Body)/i);
  });
});
