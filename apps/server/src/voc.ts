/**
 * VOC ↔ 정체 구간 매핑.
 * 1) 빌번호가 있으면: 접수 시각에 그 빌이 있던 구간 (확정, 신뢰도 1)
 * 2) 편명이 있으면: 같은 편 빌들이 접수 시각에 가장 많이 있던 구간 (추정)
 * 3) 본문 키워드: 인도장 단서 + 상태 단서 조합 (추정)
 */
import { parseDbTime, toIsoKst, type ClusterId, type VocItem, type VocRow } from '@ax/shared';
import { segmentAt, type BillStore } from './store.js';

const CHANNEL: Record<VocRow['CHNL_CD'], VocItem['channel']> = { APP: '앱 리뷰', CALL: '콜센터', BOT: '챗봇', GATE: '인도장 현장' };
const SENTIMENT: Record<VocRow['VOC_TYPE_CD'], VocItem['sentiment']> = { C: '부정', Q: '문의', P: '긍정' };
/** 화면용 분류 → 원본 코드(VOC_TYPE_CD). 에이전트용 자료에는 원본 코드를 낸다 (모르는 코드는 받을 때 '문의'로 두었으므로 Q) */
export const VOC_TYPE_CD_BY_SENTIMENT: Record<VocItem['sentiment'], VocRow['VOC_TYPE_CD']> = { 부정: 'C', 문의: 'Q', 긍정: 'P' };

/** 표준 키워드 ← 본문 패턴 */
const KEYWORDS: [string, RegExp][] = [
  ['상품 미도착', /안 ?왔|미도착|아직 안|준비 중이라/],
  ['운송 중 표시', /운송 ?중/],
  ['탑승 시간', /탑승 시간|비행기 놓칠|출발 \d+분/],
  ['탑승 임박', /임박|마감/],
  ['대기 줄', /줄이|대기 중|분째/],
  ['번호표', /번호표/],
  ['출고 지연', /출고/],
  ['배송 상태 조회', /상태 조회|배송 상태|상태가/],
  ['인도장 위치', /위치|못 찾/],
  ['운영 시간', /운영 시간/],
  ['반입 문의', /반입|재수령|미인도 상품/],
  ['결제 대기', /계산|결제/],
  ['여권 정보', /여권/],
];

const GATE_HINTS: [ClusterId, RegExp][] = [
  ['gT1E', /동편|동쪽/],
  ['gT1W', /서편|서쪽/],
  ['gCon', /탑승동/],
  ['gT2', /T2|2터미널|제2터미널/],
];

export function extractKeywords(text: string): string[] {
  return KEYWORDS.filter(([, re]) => re.test(text)).map(([k]) => k);
}

/**
 * 연결 방식 (서버 안에서만 쓴다. 화면 피드에는 싣지 않는다): bill 빌번호 · flight 편명 투표 · text 본문 단서 · none 연결 못 함.
 * VocItem.matchedBy는 flight와 text를 모두 inferred로 묶으므로, 상관 r(결정 #21)처럼 둘을 나눠야 할 때 이 값을 쓴다
 */
export type VocLinkedBy = 'bill' | 'flight' | 'text' | 'none';

export interface MappedVoc extends VocItem {
  t: number;
  linkedBy: VocLinkedBy;
}

export function mapVoc(row: VocRow, store: BillStore, clusterRatio: (id: ClusterId) => number): MappedVoc {
  const t = parseDbTime(row.RCPT_DTTM);
  const text = row.VOC_CONT;
  const keywords = extractKeywords(text);
  const base = {
    id: row.VOC_NO, t, at: toIsoKst(t), channel: CHANNEL[row.CHNL_CD] ?? '콜센터',
    sentiment: SENTIMENT[row.VOC_TYPE_CD] ?? '문의', text, billNo: row.BILL_NO, keywords,
  } as const;

  // 1) 빌번호
  if (row.BILL_NO) {
    const b = store.bills.get(row.BILL_NO);
    const seg = b ? segmentAt(b, t) ?? b.segments[b.segments.length - 1] : null;
    if (seg?.cluster) return { ...base, clusterId: seg.cluster, matchedBy: 'bill', linkedBy: 'bill', confidence: 1 };
  }

  // 2) 편명
  if (row.FLGT_NO) {
    const votes = new Map<ClusterId, number>();
    for (const b of store.bills.values()) {
      if (b.flightNo !== row.FLGT_NO) continue;
      const c = segmentAt(b, t)?.cluster;
      if (c) votes.set(c, (votes.get(c) ?? 0) + 1);
    }
    // 이미 인도장에 있는 빌보다 아직 오는 중인 빌이 불만의 원인일 가능성이 높다 → 비인도장 구간 가중
    let best: ClusterId | null = null, bestScore = 0, total = 0;
    for (const [c, n] of votes) {
      total += n;
      const score = n * (c.startsWith('g') ? 1 : 2);
      if (score > bestScore) { best = c; bestScore = score; }
    }
    if (best) return { ...base, clusterId: best, matchedBy: 'inferred', linkedBy: 'flight', confidence: Math.min(0.85, 0.5 + (votes.get(best)! / total) * 0.35) };
  }

  // 3) 본문
  const gate = GATE_HINTS.find(([, re]) => re.test(text))?.[0] ?? null;
  const transportWords = keywords.includes('상품 미도착') || keywords.includes('운송 중 표시') || keywords.includes('탑승 시간');
  if (transportWords) {
    const options: ClusterId[] = gate === 'gT2' ? ['t2g2'] : gate === 'gT1W' ? ['s2g'] : gate ? ['t2g1', 's2g'] : ['t2g1', 't2g2', 's2g'];
    const best = options.reduce((a, c) => (clusterRatio(c) > clusterRatio(a) ? c : a), options[0]);
    return { ...base, clusterId: best, matchedBy: 'inferred', linkedBy: 'text', confidence: gate ? (options.length === 1 ? 0.7 : 0.55) : 0.4 };
  }
  if (keywords.includes('출고 지연') || keywords.includes('배송 상태 조회')) {
    return { ...base, clusterId: 'tcenter', matchedBy: 'inferred', linkedBy: 'text', confidence: 0.45 };
  }
  if (gate && (keywords.includes('대기 줄') || keywords.includes('번호표') || keywords.includes('탑승 임박'))) {
    return { ...base, clusterId: gate, matchedBy: 'inferred', linkedBy: 'text', confidence: 0.75 };
  }
  if (gate) return { ...base, clusterId: gate, matchedBy: 'inferred', linkedBy: 'text', confidence: 0.6 };
  if (keywords.includes('결제 대기')) return { ...base, clusterId: 'shop', matchedBy: 'inferred', linkedBy: 'text', confidence: 0.5 };
  return { ...base, clusterId: null, matchedBy: 'none', linkedBy: 'none', confidence: 0 };
}
