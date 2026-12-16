import { describe, expect, it } from 'vitest';
import type { Insight, Snapshot } from '@ax/shared';
import {
  causeRows, headerTip, heatBin, heatCellTitle, heatLegend, leadText, liveStatus, pickInsight, stageCompareView, vocBaselineTitle, vsBaselineText,
} from './monitorText';

const T = { warn: 1.1, jam: 1.4 };
type Col = Snapshot['collector'];
const col = (over: Partial<Col> = {}): Col => ({
  lastPollAt: '2026-12-14T15:32:05+09:00', lagSec: 20, stale: false, staleMin: 0, mode: 'mock', error: null, billsTracked: 1105, ...over,
});

describe('headerTip — 머리 LIVE 툴팁 (결정 #2)', () => {
  it('마지막 수집 시각을 KST HH:MM:SS로 쓴다 (UTC 원문으로 와도)', () => {
    expect(headerTip(col(), false)).toBe('마지막 수집 15:32:05 · 추적 빌 1,105건');
    // 06:32:05Z = 15:32:05 KST
    expect(headerTip(col({ lastPollAt: '2026-12-14T06:32:05Z' }), false)).toBe('마지막 수집 15:32:05 · 추적 빌 1,105건');
  });

  it('수집 지연이면 지연 초를, 수집 오류면 오류 문장을, 한 번도 못 받았으면 "-"를 쓴다', () => {
    expect(headerTip(col({ stale: true, lagSec: 420 }), false)).toBe('마지막 수집 15:32:05 · 지연 420초');
    expect(headerTip(col({ error: 'Gateway 503' }), false)).toBe('수집 오류: Gateway 503');
    expect(headerTip(col({ lastPollAt: null, stale: true, lagSec: 0 }), false)).toBe('마지막 수집 - · 지연 0초');
    expect(headerTip(col(), true)).toBe('서버 스트림 재연결 중');
    expect(headerTip(undefined, false)).toBe('마지막 수집 - · 추적 빌 0건');
  });
});

describe('leadText — 리드타임 (결정 #9 · #10)', () => {
  it('0이면 집계한 빌이 없다는 뜻이라 "—", 아니면 반올림한 분', () => {
    expect(leadText(0)).toBe('—');
    expect(leadText(52.4)).toBe('52분');
    expect(leadText(1234)).toBe('1,234분');
  });
});

describe('heatBin · heatLegend — 히트맵 색 경계 (결정 #4)', () => {
  it('100% 미만 / 100%~주의 / 주의~정체 / 정체 초과 (경계값은 levelOf와 같이 아래 칸)', () => {
    expect([0.4, 0.99, 1.0, 1.1, 1.11, 1.4, 1.41, 3].map((r) => heatBin(r, T))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it('설정 경계를 바꾸면 색 경계도 따라간다', () => {
    const t = { warn: 1.2, jam: 1.5 };
    expect([1.15, 1.3, 1.5, 1.6].map((r) => heatBin(r, t))).toEqual([1, 2, 2, 3]);
  });

  it('범례는 같은 경계 숫자를 쓴다 (소수 1자리까지)', () => {
    expect(heatLegend(T)).toEqual(['100% 미만', '100~110%', '110~140%', '140% 초과']);
    expect(heatLegend({ warn: 1.125, jam: 1.5 })).toEqual(['100% 미만', '100~112.5%', '112.5~150%', '150% 초과']);
  });
});

describe('heatCellTitle — 히트맵 칸 툴팁 (결정 #5)', () => {
  it('미인도 · 반입(P15 · P16 · P17) 행은 평시 대비 건수, 그 밖에는 SLA 대비 체류', () => {
    expect(heatCellTitle('P15', '미인도', 14, 1.5, false)).toBe('미인도 14시 · 평시 대비 150%');
    expect(heatCellTitle('P16', '인도장면장등록', 9, 0.67, false)).toBe('인도장면장등록 9시 · 평시 대비 67%');
    expect(heatCellTitle('P17', '인도장면장확정', 10, 2, false)).toBe('인도장면장확정 10시 · 평시 대비 200%');
    expect(heatCellTitle('P03', '원패킹', 14, 1.234, false)).toBe('원패킹 14시 · SLA 123%');
  });

  it('값이 없으면 "데이터 없음", 현재 이후 시간대는 "(예측)"을 붙인다', () => {
    expect(heatCellTitle('P03', '원패킹', 15, null, false)).toBe('원패킹 15시 · 데이터 없음');
    expect(heatCellTitle('P03', '원패킹', 16, 1.1, true)).toBe('원패킹 16시 · SLA 110% (예측)');
  });
});

describe('평시 없음 표시 (결정 #7)', () => {
  it('VOC 평시 대비: null이면 "— (평시 없음)", 아니면 부호를 붙인 %', () => {
    expect(vsBaselineText(null)).toBe('— (평시 없음)');
    expect(vsBaselineText(25)).toBe('+25%');
    expect(vsBaselineText(0)).toBe('+0%');
    expect(vsBaselineText(-10)).toBe('-10%');
  });

  it('구간 VOC 평시 표시', () => {
    expect(vocBaselineTitle(null)).toBe('평시 없음');
    expect(vocBaselineTitle(4)).toBe('평시 4건');
    expect(vocBaselineTitle(0)).toBe('평시 0건');
  });
});

describe('stageCompareView — 현재 vs 평시 (결정 #7 · #8)', () => {
  it('색은 현재 ÷ 평시를 설정 경계로 판정한다 (1.05 보정 없음)', () => {
    // 68 ÷ 33 = 2.06 > 1.4 → 정체, 차이 +35분
    expect(stageCompareView({ currentMin: 68, baselineMin: 33 }, T)).toEqual({ level: 'jam', diffText: '+35분' });
    // 37 ÷ 33 = 1.121 > 1.1 → 주의 (예전에는 ÷1.05 = 1.068로 원활)
    expect(stageCompareView({ currentMin: 37, baselineMin: 33 }, T)).toEqual({ level: 'warn', diffText: '+4분' });
    // 8 ÷ 7 = 1.143 → 주의. 차이 1분이어도 판정은 비율로 (3분 강조 기준 없음)
    expect(stageCompareView({ currentMin: 8, baselineMin: 7 }, T)).toEqual({ level: 'warn', diffText: '+1분' });
    // 36 ÷ 33 = 1.091 ≤ 1.1 → 원활
    expect(stageCompareView({ currentMin: 36, baselineMin: 33 }, T)).toEqual({ level: 'ok', diffText: '+3분' });
    // 30 ÷ 33 = 0.91 → 원활, 차이 −3분
    expect(stageCompareView({ currentMin: 30, baselineMin: 33 }, T)).toEqual({ level: 'ok', diffText: '-3분' });
    // 44.9 − 44.93 = −0.03 → 반올림 0분은 "+0분" ("-0" · 부호 없는 "0"이 아니게)
    expect(stageCompareView({ currentMin: 44.9, baselineMin: 44.93 }, T)).toEqual({ level: 'ok', diffText: '+0분' });
  });

  it('평시가 없으면 판정하지 않고 "— (평시 없음)", 평시 0분이면 비율을 낼 수 없어 판정만 하지 않는다', () => {
    expect(stageCompareView({ currentMin: 20, baselineMin: null }, T)).toEqual({ level: null, diffText: '— (평시 없음)' });
    expect(stageCompareView({ currentMin: 5, baselineMin: 0 }, T)).toEqual({ level: null, diffText: '+5분' });
  });
});

describe('causeRows — 원인 목록 (결정 #11)', () => {
  it('순위 순으로 늘어놓고 근거 문장을 붙인다. % 값은 싣지 않는다', () => {
    const rows = causeRows([
      { title: '처리 지연', detail: '원패킹 처리시간 증가', rank: 2, evidence: '처리시간 평시의 1.5배 · 완료 12건' },
      { title: '배차 간격 확대', detail: '통물→T1', rank: 1, evidence: '배차 간격 평시의 1.8배', sharePct: 41 },
      { title: '출발편 집중', detail: '16:00 예상 대기 24분', rank: 3, sharePct: 0 },
    ]);
    expect(rows).toEqual([
      { rank: 1, title: '배차 간격 확대', detail: '통물→T1', evidence: '배차 간격 평시의 1.8배' },
      { rank: 2, title: '처리 지연', detail: '원패킹 처리시간 증가', evidence: '처리시간 평시의 1.5배 · 완료 12건' },
      { rank: 3, title: '출발편 집중', detail: '16:00 예상 대기 24분', evidence: null },
    ]);
  });
});

describe('pickInsight — 인사이트 고르기 (결정 #14)', () => {
  const ins = (source: Insight['source'], generatedAt: string, receivedAt?: string): Insight => ({
    generatedAt, source, model: null, headline: { title: source, clusterId: null }, summary: '', causes: [], actions: [], cards: [], clusterNotes: {},
    ...(receivedAt ? { agentRun: { runId: 'r', gate: [], hq: [], receivedAt } } : {}),
  });

  it('스냅샷 인사이트가 에이전트 출처면 그 뒤에 받은 수동 결과가 있어도 에이전트를 쓴다', () => {
    // 에이전트: 기준 15:30, 받음 15:34 · 수동: 15:40 생성
    const agent = ins('agents', '2026-12-14T15:30:00+09:00', '2026-12-14T15:34:00+09:00');
    const manual = ins('rule', '2026-12-14T15:40:00+09:00');
    expect(pickInsight(agent, manual)).toBe(agent);
  });

  it('에이전트가 아니면 받은 시각이 늦은 쪽을 쓴다', () => {
    const snap = ins('rule', '2026-12-14T15:30:00+09:00');
    const manual = ins('llm', '2026-12-14T15:35:00+09:00');
    expect(pickInsight(snap, manual)).toBe(manual);
    const later = ins('rule', '2026-12-14T15:40:00+09:00');
    expect(pickInsight(later, manual)).toBe(later);
  });

  it('한쪽이 없으면 있는 쪽', () => {
    const a = ins('rule', '2026-12-14T15:30:00+09:00');
    expect(pickInsight(null, a)).toBe(a);
    expect(pickInsight(a, null)).toBe(a);
    expect(pickInsight(null, null)).toBeNull();
  });
});

describe('liveStatus — "수신 중" 점 (결정 #20)', () => {
  it('연결이 열려 있고 수집 지연이 아닐 때만 수신 중', () => {
    expect(liveStatus('open', col())).toEqual({ live: true, text: '수신 중' });
  });

  it('그 밖에는 점 없이 상태를 글자로', () => {
    expect(liveStatus('open', col({ stale: true }))).toEqual({ live: false, text: '수집 지연' });
    expect(liveStatus('open', col({ error: 'Gateway 503' }))).toEqual({ live: false, text: '수집 지연' });
    expect(liveStatus('connecting', col())).toEqual({ live: false, text: '연결 중' });
    expect(liveStatus('error', col())).toEqual({ live: false, text: '연결 끊김' });
    expect(liveStatus('fixture', col())).toEqual({ live: false, text: '데모 데이터' });
    expect(liveStatus('open', undefined)).toEqual({ live: false, text: '연결 중' });
  });
});
