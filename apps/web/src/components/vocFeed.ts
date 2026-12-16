/**
 * VOC 피드 판단 (순수 함수). 새 글 찾기 · 태그 거르기 · "N분 전" — 화면(VocFeed.tsx)은 이 결과만 그린다.
 * 시각은 인자로 받는다(서버 시계 = 스냅샷 asOf). 본문은 서버가 이미 가린(maskPii) 문장이며 여기서 다루지 않는다.
 */
import { CLUSTER_BY_ID, formatDbTime, type ClusterId, type VocItem } from '@ax/shared';

const MIN = 60_000;
const HOUR = 3_600_000;

/** 피드 태그: 구간 또는 유형(부정 · 문의 · 긍정) */
export type FeedTag = { kind: 'cluster'; clusterId: ClusterId } | { kind: 'sentiment'; sentiment: VocItem['sentiment'] };

/**
 * 이전 스냅샷에 없던 VOC id (피드 순서 그대로, 맨 위부터).
 * prevIds가 null(처음 받은 피드)이면 새 글로 치지 않는다 — 첫 화면에서 모두 튀어나오지 않게.
 */
export function newItems(prevIds: ReadonlySet<string> | null, items: readonly VocItem[]): string[] {
  if (!prevIds) return [];
  return items.filter((v) => !prevIds.has(v.id)).map((v) => v.id);
}

/** 태그에 맞는 글만. 태그가 없으면 받은 배열 그대로 */
export function filterFeed<T extends VocItem>(items: T[], tag: FeedTag | null): T[] {
  if (!tag) return items;
  return tag.kind === 'cluster' ? items.filter((v) => v.clusterId === tag.clusterId) : items.filter((v) => v.sentiment === tag.sentiment);
}

export function tagLabel(tag: FeedTag): string {
  return tag.kind === 'cluster' ? CLUSTER_BY_ID[tag.clusterId]?.name ?? tag.clusterId : tag.sentiment;
}

export function sameTag(a: FeedTag | null, b: FeedTag | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'cluster' ? a.clusterId === (b as typeof a).clusterId : a.sentiment === (b as typeof a).sentiment;
}

/**
 * 접수 시각 t를 서버 시계 now 기준으로: 1분 안(또는 시계 차로 미래) '방금' · 'N분 전' · 'N시간 전'(내림) · 24시간 넘으면 'MM/DD HH:MM'(KST)
 */
export function relativeTime(t: number, now: number): string {
  if (!Number.isFinite(t) || !Number.isFinite(now)) return '';
  const d = now - t;
  if (d < MIN) return '방금';
  if (d < HOUR) return `${Math.floor(d / MIN)}분 전`;
  if (d < 24 * HOUR) return `${Math.floor(d / HOUR)}시간 전`;
  const s = formatDbTime(t, 12);
  return `${s.slice(4, 6)}/${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
}

/** 채널 아이콘 글자 (작은 원 안, 사진 · 아바타 없음) */
export const CHANNEL_ICON: Record<VocItem['channel'], string> = { '앱 리뷰': '앱', 콜센터: '콜', 챗봇: '챗', '인도장 현장': '현' };

/** 새 글 배경 하이라이트: 부정은 주황(나빠짐), 문의 · 긍정은 회색 — phase 8 flash 클래스 */
export function enterFlash(sentiment: VocItem['sentiment']): 'flash-worse' | 'flash-better' {
  return sentiment === '부정' ? 'flash-worse' : 'flash-better';
}
