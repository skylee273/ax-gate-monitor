/**
 * 실시간 VOC 피드 (소셜 피드형). 판단(새 글 · 거르기 · N분 전)은 vocFeed.ts 순수 함수, 여기는 스크롤 · 타이머 · 그리기만.
 * - 새 글: 맨 위에 높이 0 → 제 높이로 펼쳐지며 살짝 내려오고 배경이 잔잔히 빛남. 한 스냅샷의 새 글은 함께 등장.
 * - 피드를 내려 보는 중이면 위치를 그대로 두고 "새 VOC N건 ↑" 알약.
 * - 태그(구간 · 유형)를 누르면 그 태그만. 본문은 서버가 가린(maskPii) 문장 그대로.
 * - 움직임 줄이기: 등장 효과 없이 색 하이라이트만 (CSS 공통 규칙).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CLUSTER_BY_ID, type Level, type Snapshot, type VocItem } from '@ax/shared';
import type { Conn } from '../api';
import { timeHms } from '../format';
import { useReducedMotion } from '../motion/hooks';
import { DUR_FLASH_MS } from '../motion/tokens';
import { C, LV } from '../theme';
import { LiveDot } from './BottomPanels';
import { CHANNEL_ICON, enterFlash, filterFeed, newItems, relativeTime, sameTag, tagLabel, type FeedTag } from './vocFeed';

/** 이만큼(px) 내려가 있으면 '보는 중'으로 보고 위치를 지킨다 */
const AT_TOP_PX = 4;

type Props = {
  feed: VocItem[];
  asOf: string;
  lvById: Partial<Record<string, Level>>;
  conn: Conn;
  collector: Snapshot['collector'];
};

type Highlight = { enter: ReadonlySet<string>; flash: ReadonlySet<string>; gen: number };
const NONE: ReadonlySet<string> = new Set();

export function VocFeed({ feed, asOf, lvById, conn, collector }: Props) {
  const reduce = useReducedMotion();
  const listRef = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);
  /** 지난 그리기에서 맨 위 글의 위치 — 새 글이 위에 붙어도 보던 글이 제자리에 있게 */
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const [hl, setHl] = useState<Highlight>({ enter: NONE, flash: NONE, gen: 0 });
  const [pending, setPending] = useState<ReadonlySet<string>>(NONE);
  const [tag, setTag] = useState<FeedTag | null>(null);
  const now = Date.parse(asOf);
  const shown = filterFeed(feed, tag);

  // 새 스냅샷: 새 글을 찾고, 맨 위를 보는 중이면 등장 · 내려 보는 중이면 위치 유지 + 알약
  useLayoutEffect(() => {
    const ids = newItems(seen.current, feed);
    seen.current = new Set(feed.map((v) => v.id));
    const el = listRef.current;
    if (!ids.length || !el) return;
    const a = anchor.current;
    const scrolled = el.scrollTop > AT_TOP_PX;
    if (scrolled) {
      const node = a && el.querySelector<HTMLElement>(`[data-vid="${a.id}"]`);
      if (a && node) el.scrollTop += node.offsetTop - a.top;
      setPending((p) => new Set([...p, ...ids]));
    } else {
      setHl((h) => ({ enter: new Set(ids), flash: new Set(ids), gen: h.gen + 1 }));
    }
  }, [feed]);

  // 그린 뒤 맨 위 글 위치를 기억한다 (다음 스냅샷의 위치 보정용)
  useLayoutEffect(() => {
    const el = listRef.current;
    const first = el?.querySelector<HTMLElement>('[data-vid]');
    anchor.current = first ? { id: first.dataset.vid!, top: first.offsetTop } : null;
  });

  // 하이라이트는 --dur-flash 뒤 뗀다. 진행 중 새 글이 오면 새로 시작 (쌓지 않음)
  useEffect(() => {
    if (!hl.flash.size && !hl.enter.size) return;
    const t = setTimeout(() => setHl((h) => ({ enter: NONE, flash: NONE, gen: h.gen })), DUR_FLASH_MS);
    return () => clearTimeout(t);
  }, [hl.gen, hl.flash, hl.enter]);

  const onScroll = () => {
    const el = listRef.current;
    if (el && el.scrollTop <= AT_TOP_PX && pending.size) {
      setHl((h) => ({ enter: NONE, flash: pending, gen: h.gen + 1 }));
      setPending(NONE);
    }
  };
  const toTop = () => {
    listRef.current?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  };
  const pick = (t: FeedTag) => setTag((cur) => (sameTag(cur, t) ? null : t));

  const pendingN = shown.filter((v) => pending.has(v.id)).length;

  return (
    <div className="col vf">
      <div className="vf-hd">
        <span style={{ fontSize: 11, fontWeight: 700 }}>실시간 VOC 피드</span>
        <LiveDot conn={conn} collector={collector} />
      </div>
      {tag && (
        <div className="vf-filter">
          <button type="button" className="vf-chip-on" onClick={() => setTag(null)} aria-label={`${tagLabel(tag)} 거르기 해제`}>
            {tagLabel(tag)} <span aria-hidden="true">×</span>
          </button>
          <span className="vf-count">{shown.length}건</span>
        </div>
      )}
      <div className="vf-wrap">
        {pendingN > 0 && (
          <button type="button" className="vf-pill" onClick={toTop}>
            새 VOC {pendingN}건 ↑
          </button>
        )}
        <div className="vf-list" ref={listRef} onScroll={onScroll}>
          {feed.length === 0 && <div className="empty">수신된 VOC가 없습니다.</div>}
          {feed.length > 0 && shown.length === 0 && <div className="empty">이 태그의 VOC가 없습니다.</div>}
          {shown.map((f) => (
            <FeedCard
              key={f.id}
              f={f}
              now={now}
              level={f.clusterId ? lvById[f.clusterId] : undefined}
              enter={hl.enter.has(f.id)}
              flash={hl.flash.has(f.id) ? `${enterFlash(f.sentiment)} ${hl.gen % 2 ? 'flash-a' : 'flash-b'}` : ''}
              tag={tag}
              onTag={pick}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const SENT_C: Record<VocItem['sentiment'], string> = { 부정: LV.jam.tc, 문의: C.infoText, 긍정: LV.ok.tc };

function FeedCard({ f, now, level, enter, flash, tag, onTag }: {
  f: VocItem; now: number; level?: Level; enter: boolean; flash: string; tag: FeedTag | null; onTag: (t: FeedTag) => void;
}) {
  const L = level ? LV[level] : null;
  const textRef = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  // 3줄을 넘는지: 본문 · 펼침이 바뀔 때와 폭이 바뀔 때 다시 잰다
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || open) return;
    const measure = () => setOver(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [f.text, open]);

  const match =
    f.matchedBy === 'bill' ? { t: '빌 매핑', cls: 'vf-m-bill' }
    : f.matchedBy === 'inferred' ? { t: `추정 ${Math.round(f.confidence * 100)}%`, cls: 'vf-m-inf' }
    : { t: '미매핑', cls: 'vf-m-none' };
  const cTag: FeedTag | null = f.clusterId ? { kind: 'cluster', clusterId: f.clusterId } : null;
  const sTag: FeedTag = { kind: 'sentiment', sentiment: f.sentiment };
  const textId = `vf-t-${f.id}`;

  return (
    <article className={`vf-item${enter ? ' vf-enter' : ''}`} data-vid={f.id}>
      <div className="vf-in">
        <div className={`vf-card ${flash}`}>
          <div className="vf-top">
            <span className="vf-ch" title={f.channel} aria-label={f.channel}>{CHANNEL_ICON[f.channel]}</span>
            <span className="vf-chname">{f.channel}</span>
            <span style={{ fontWeight: 700, color: SENT_C[f.sentiment] }}>{f.sentiment}</span>
            {/* ⚠ 기존 기록 사항: 빌 매핑 툴팁이 빌번호 원본을 보여 준다 (이 step에서 늘리지 않음) */}
            <span className={`vf-match ${match.cls}`} title={f.billNo ? `빌번호 ${f.billNo}` : undefined}>{match.t}</span>
            <time className="vf-time" dateTime={f.at} title={timeHms(f.at)}>{relativeTime(Date.parse(f.at), now)}</time>
          </div>
          <p ref={textRef} id={textId} className={`vf-text${open ? ' open' : ''}`}>{f.text}</p>
          {(over || open) && (
            <button type="button" className="vf-more" aria-expanded={open} aria-controls={textId} onClick={() => setOpen((o) => !o)}>
              {open ? '접기' : '더 보기'}
            </button>
          )}
          <div className="vf-tags">
            {cTag ? (
              <button type="button" className="vf-tag" aria-pressed={sameTag(tag, cTag)} onClick={() => onTag(cTag)} title="이 구간만 보기">
                {CLUSTER_BY_ID[f.clusterId!]?.name}
                {L && <b style={{ color: L.tc }}> · {L.t}</b>}
              </button>
            ) : (
              <span className="vf-tag vf-tag-none">구간 미상</span>
            )}
            <button type="button" className="vf-tag" aria-pressed={sameTag(tag, sTag)} onClick={() => onTag(sTag)} title="이 유형만 보기">
              {f.sentiment}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}
