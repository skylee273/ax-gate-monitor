/**
 * 규칙 기반 인사이트 — 화면 계산 점검 결정 #11(기여 요인: 순위 + 근거) · #15(규칙 카드 추정 표시 · ③ 사실 서술).
 * 기대값은 아래 손으로 만든 신호 · 스냅샷에서 손으로 계산했다.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, toIsoKst, type Snapshot, type VocItem } from '@ax/shared';
import { aggregate } from './aggregate.js';
import { ruleInsight } from './insight.js';
import type { Signals } from './signals.js';
import { BillStore } from './store.js';

const NOW = Date.parse('2026-12-14T14:05:00+09:00');

function baseSnap(): Snapshot {
  const store = new BillStore();
  return aggregate({
    store, vocs: [], liveProfile: new Map(), baseline: { source: 'none', profile: null, vocs: [] }, flightsToday: null,
    settings: DEFAULT_SETTINGS, now: NOW, events: [], insight: null,
    collector: { lastPollAt: toIsoKst(NOW), lagSec: 0, stale: false, staleMin: 0, mode: 'mock', error: null, billsTracked: 0 },
  });
}

const feedItem = (id: string, clusterId: VocItem['clusterId'], keywords: string[]): VocItem => ({
  id, at: toIsoKst(NOW), channel: '앱 리뷰', sentiment: '문의', text: '', billNo: null, clusterId,
  matchedBy: clusterId ? 'inferred' : 'none', confidence: clusterId ? 0.5 : 0, keywords,
});

/**
 * 신호
 * - 배차: 통물→T1 평시 20분 → 최근 36분 = 1.8배, 대기 10건 → 무게 (1.8 − 1) × 10 = 8
 * - 처리시간: 원패킹(통물) 평시 10분 → 최근 14분 = 1.4배, 완료 12건 → 무게 0.4 × 12 = 4.8
 * - 인도장 대기열: T1 인도장 동 '대기 줄' VOC 6건, 평시 2건 → 무게 6 ÷ 2 = 3.0
 */
const SIGNALS: Signals = {
  dispatch: [{ clusterId: 't2g1', route: '통물→T1', recentMedianIntervalMin: 36, baselineMedianIntervalMin: 20, recentAvgLoad: 12, baselineAvgLoad: 30, waitingNow: 10 }],
  processTime: [{ stateId: 'P10', name: '원패킹(통물)', recentAvgMin: 14, baselineAvgMin: 10, ratio: 1.4, completed: 12, baselineCompleted: 20 }],
} as Signals;

function snapWithQueue(feed: VocItem[]): Snapshot {
  const s = baseSnap();
  const g = s.clusters.find((c) => c.id === 'gT1E')!;
  g.voc = { count1h: 6, baseline: 2, keywords: ['대기 줄'] };
  s.voc.feed = feed;
  return s;
}

describe('#11 기여 요인: 비율(%) 대신 순위 + 근거 수치', () => {
  const ins = ruleInsight(snapWithQueue([]), SIGNALS, NOW);

  it('무게 순(8 > 4.8 > 3.0)으로 1 · 2 · 3위, sharePct는 싣지 않는다', () => {
    expect(ins.causes.map((c) => [c.rank, c.title])).toEqual([
      [1, '통물→T1 보세운송 배차 간격 확대'],
      [2, '원패킹(통물) 처리시간 증가'],
      [3, 'T1 인도장 동 접수·인도 대기열'],
    ]);
    for (const c of ins.causes) expect(c).not.toHaveProperty('sharePct');
  });

  it('근거: 배차 간격 36 ÷ 20 = 1.8배 · 처리시간 1.4배와 완료 12건 · 대기 줄 VOC 6 ÷ 2 = 3.0배', () => {
    expect(ins.causes.map((c) => c.evidence)).toEqual([
      '배차 간격 평시의 1.8배',
      '처리시간 평시의 1.4배 · 완료 12건',
      "'대기 줄' VOC 평시의 3.0배",
    ]);
  });

  it('평시 VOC가 없으면(null) 배수 대신 건수와 "평시 없음"', () => {
    const s = snapWithQueue([]);
    s.clusters.find((c) => c.id === 'gT1E')!.voc.baseline = null;
    const c = ruleInsight(s, { dispatch: [], processTime: [] } as unknown as Signals, NOW).causes[0];
    expect(c.evidence).toBe("'대기 줄' VOC 6건 (평시 없음)");
    expect(c.detail).not.toContain('null');
  });
});

describe('#15 규칙 카드', () => {
  /*
   * 피드 4건: t2g1(보세운송, '운송 중 표시') · gT1E(인도장, '대기 줄') · tcenter(창고, '배송 상태 조회') · 미매핑
   * ② 인도장 도착 전(단계 ≤ 2) 구간에 연결: t2g1 · tcenter = 2건 ÷ 4건 = 50%
   * ③ '운송 중 표시' · '배송 상태 조회' 문의: 2건 ÷ 4건 = 50%
   */
  const feed = [
    feedItem('V1', 't2g1', ['운송 중 표시']),
    feedItem('V2', 'gT1E', ['대기 줄']),
    feedItem('V3', 'tcenter', ['배송 상태 조회']),
    feedItem('V4', null, []),
  ];

  it('규칙 카드는 모두 추정 표시(estimated: true)', () => {
    const ins = ruleInsight(snapWithQueue(feed), SIGNALS, NOW);
    expect(ins.cards).toHaveLength(3);
    for (const c of ins.cards) expect(c.estimated).toBe(true);
  });

  it('② 제목이 근거 범위를 드러낸다: 최근 VOC 4건 중 50%', () => {
    const ins = ruleInsight(snapWithQueue(feed), SIGNALS, NOW);
    expect(ins.cards[1].title).toBe('최근 VOC 4건 중 50%가 인도장 도착 전 구간에 연결됨');
    expect(ins.cards[1].metric).toBe('2/4건');
  });

  it('③ 제목은 사실 서술: 상태 조회 문의 50%', () => {
    const ins = ruleInsight(snapWithQueue(feed), SIGNALS, NOW);
    expect(ins.cards[2].title).toBe("'운송 중 표시' · '배송 상태 조회' 문의 50%");
  });

  it('③ 비율이 0이면 만들지 않는다', () => {
    const ins = ruleInsight(snapWithQueue([feed[1], feed[3]]), SIGNALS, NOW);
    expect(ins.cards).toHaveLength(2);
    expect(ins.cards.every((c) => c.tone !== 'info')).toBe(true);
  });
});
