import { describe, expect, it } from 'vitest';
import type { VocItem } from '@ax/shared';
import { CHANNEL_ICON, enterFlash, filterFeed, newItems, relativeTime, sameTag, tagLabel, type FeedTag } from './vocFeed';

const item = (id: string, clusterId: VocItem['clusterId'], sentiment: VocItem['sentiment'] = '부정'): VocItem => ({
  id, at: '2026-12-16T14:32:07+09:00', channel: '앱 리뷰', sentiment, text: '가린 본문', billNo: null, clusterId,
  matchedBy: clusterId ? 'inferred' : 'none', confidence: clusterId ? 0.7 : 0, keywords: [],
});

describe('newItems — 이번 스냅샷에서 처음 보는 VOC', () => {
  it('처음 받은 피드(이전 없음)는 새 글로 치지 않는다 — 첫 화면에서 튀지 않게', () => {
    expect(newItems(null, [item('a', 'gT1E'), item('b', null)])).toEqual([]);
  });
  it('이전 {a, b} → 지금 [c, d, a, b]: 새 글은 c, d (피드 순서 그대로, 맨 위부터)', () => {
    const items = [item('c', 'gT1E'), item('d', 'gT2'), item('a', 'gT1E'), item('b', null)];
    expect(newItems(new Set(['a', 'b']), items)).toEqual(['c', 'd']);
  });
  it('끝에서 밀려난 글(b)은 새 글이 아니고, 바뀐 것이 없으면 빈 목록', () => {
    expect(newItems(new Set(['a', 'b']), [item('a', 'gT1E')])).toEqual([]);
  });
});

describe('filterFeed — 태그(구간 · 유형)로 거르기', () => {
  const items = [item('1', 'gT1E', '부정'), item('2', 'gT2', '문의'), item('3', 'gT1E', '문의'), item('4', null, '부정')];
  it('태그 없음 → 전체 4건 그대로', () => {
    expect(filterFeed(items, null)).toBe(items);
  });
  it('구간 gT1E → 1, 3 (2건)', () => {
    expect(filterFeed(items, { kind: 'cluster', clusterId: 'gT1E' }).map((v) => v.id)).toEqual(['1', '3']);
  });
  it('유형 문의 → 2, 3 (2건) · 유형 부정 → 1, 4 (구간 미상도 포함)', () => {
    expect(filterFeed(items, { kind: 'sentiment', sentiment: '문의' }).map((v) => v.id)).toEqual(['2', '3']);
    expect(filterFeed(items, { kind: 'sentiment', sentiment: '부정' }).map((v) => v.id)).toEqual(['1', '4']);
  });
  it('맞는 글이 없는 구간 → 빈 목록', () => {
    expect(filterFeed(items, { kind: 'cluster', clusterId: 'shop' })).toEqual([]);
  });
});

describe('태그 이름 · 같은 태그인가', () => {
  it('구간 태그는 구간명, 유형 태그는 유형 글자', () => {
    expect(tagLabel({ kind: 'cluster', clusterId: 'gT1E' })).toBe('T1 인도장 동');
    expect(tagLabel({ kind: 'sentiment', sentiment: '문의' })).toBe('문의');
  });
  it('같은 태그를 다시 누르면 해제하려고 같은지 본다', () => {
    const a: FeedTag = { kind: 'cluster', clusterId: 'gT1E' };
    expect(sameTag(a, { kind: 'cluster', clusterId: 'gT1E' })).toBe(true);
    expect(sameTag(a, { kind: 'cluster', clusterId: 'gT2' })).toBe(false);
    expect(sameTag(a, { kind: 'sentiment', sentiment: '부정' })).toBe(false);
    expect(sameTag(null, a)).toBe(false);
  });
});

describe('relativeTime — 서버 시계(스냅샷 asOf) 기준 "N분 전"', () => {
  const now = Date.parse('2026-12-16T14:32:07+09:00');
  const ago = (ms: number) => now - ms;
  it('1분 안(0 · 59초) → 방금', () => {
    expect(relativeTime(ago(0), now)).toBe('방금');
    expect(relativeTime(ago(59_000), now)).toBe('방금');
  });
  it('서버 시계보다 늦은 접수(시계 차) → 방금', () => {
    expect(relativeTime(now + 30_000, now), '미래').toBe('방금');
  });
  it('60초 → 1분 전, 41초 × 5 = 205초 → 3분 전 (내림), 59분 59초 → 59분 전', () => {
    expect(relativeTime(ago(60_000), now)).toBe('1분 전');
    expect(relativeTime(ago(205_000), now)).toBe('3분 전');
    expect(relativeTime(ago(3_599_000), now)).toBe('59분 전');
  });
  it('60분 → 1시간 전, 5시간 10분 → 5시간 전', () => {
    expect(relativeTime(ago(3_600_000), now)).toBe('1시간 전');
    expect(relativeTime(ago(5 * 3_600_000 + 600_000), now)).toBe('5시간 전');
  });
  it('24시간 넘으면 날짜 · 시각(KST): 25시간 전 = 12/15 13:32', () => {
    expect(relativeTime(ago(25 * 3_600_000), now)).toBe('12/15 13:32');
  });
  it('시각을 읽지 못하면(NaN) 빈 글자', () => {
    expect(relativeTime(Number.NaN, now)).toBe('');
  });
});

describe('채널 아이콘 · 새 글 하이라이트', () => {
  it('채널마다 글자 하나(사진 · 아바타 없음)', () => {
    expect(CHANNEL_ICON).toEqual({ '앱 리뷰': '앱', 콜센터: '콜', 챗봇: '챗', '인도장 현장': '현' });
  });
  it('부정 VOC는 주황(나빠짐), 문의 · 긍정은 회색', () => {
    expect(enterFlash('부정')).toBe('flash-worse');
    expect(enterFlash('문의')).toBe('flash-better');
    expect(enterFlash('긍정')).toBe('flash-better');
  });
});
