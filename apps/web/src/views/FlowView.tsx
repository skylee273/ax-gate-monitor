/**
 * 흐름 분석 탭(`#/flow`, phase 9) — 본사 분석 · 운영용 탐색 화면. App.tsx가 React.lazy로 불러와 다른 탭의 첫 로드에 들어가지 않는다.
 *
 * 맨 위 타임라인(날짜 · 재생 · 범위 브러시, flow/FlowTimeline.tsx) + 아래 카드 3개가 같은 선택(FlowSelection, flow/selection.ts)을 본다:
 * 흐름도(flow/FlowSankey.tsx — 단계적 펼침, 자기 요청) · 연결망(flow/FlowNetwork.tsx — 여기서 받아 넘김) · 히트맵(flow/FlowHeatmap.tsx — 칸 근거 E11).
 * 이 파일은 자료 받기(타임라인 · 연결망), 재생 루프(프레임당 한 번), 키보드(←/→ · Space · Esc)만 맡는다.
 * 자료는 집계(건수 · 비율)뿐이고 고객 단위 식별자는 없다. 연결망은 추정 연관이며 인과가 아니다.
 * 날짜는 해시 `#/flow?date=YYYYMMDD`, 없으면 오늘(스냅샷 today, 기록이 없으면 기록이 있는 마지막 날).
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { type FlowNetwork, type FlowTimeline, type Snapshot } from '@ax/shared';
import { flowApi } from '../flow/flowApi';
import { FlowHeatmap } from '../flow/FlowHeatmap';
import { FlowSankey } from '../flow/FlowSankey';
import { FlowNetworkCard } from '../flow/FlowNetwork';
import { FlowTimeline as Timeline } from '../flow/FlowTimeline';
import { BSD3_TEXT, ISC_TEXT, NOTICES } from '../flow/licenses';
import {
  advancePlayhead, dayWindow, flowSelect, initialSelection, playBounds, playFrom, rangeQuery, shownTime, type PlaySpeed,
} from '../flow/selection';
import { useReducedMotion } from '../motion/hooks';
import { useRoute } from './route';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** 연결망을 다시 받기 전 기다림 (브러시를 끄는 동안 요청이 쌓이지 않게) */
const SUMMARY_DEBOUNCE_MS = 300;
/** 오늘 타임라인을 다시 받는 간격 (화면 갱신 주기 — 운영 기준값 아님) */
const TIMELINE_REFRESH_MS = 60_000;

type Loaded<T> = { key: string; data: T | null; error: string | null };

export function FlowView({ snap }: { snap: Snapshot }) {
  const { params, go } = useRoute();
  const today = snap.today;
  const asOfMs = Date.parse(snap.asOf);
  const [days, setDays] = useState<string[] | null>(null);
  const date = /^\d{8}$/.test(params.date ?? '') ? params.date! : days && !days.includes(today) && days.length ? days.at(-1)! : today;
  /** 처음 시각: 오늘이면 지금(마지막 기록 칸), 지난 날이면 축 시작 */
  const startTime = useCallback((d: string) => (d === today ? asOfMs : dayWindow(d).from), [today, asOfMs]);

  const [sel, dispatch] = useReducer(flowSelect, null, () => initialSelection(date, startTime(date)));
  const [tl, setTl] = useState<Loaded<FlowTimeline> | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaySpeed>(10);
  const reduce = useReducedMotion();

  useEffect(() => {
    let closed = false;
    flowApi.days().then((d) => !closed && setDays(d)).catch(() => !closed && setDays([]));
    return () => {
      closed = true;
    };
  }, []);

  // 날짜가 바뀌면 선택을 새 날로 옮기고 그날 타임라인을 받는다
  useEffect(() => {
    if (sel.date !== date) {
      setPlaying(false);
      dispatch({ type: 'date', date, time: startTime(date) });
    }
    let closed = false;
    const load = () =>
      flowApi
        .timeline(date)
        .then((data) => !closed && setTl({ key: date, data, error: null }))
        .catch((e: unknown) => !closed && setTl((prev) => (prev?.key === date && prev.data ? prev : { key: date, data: null, error: errText(e) })));
    void load();
    // 오늘은 기록이 계속 쌓이므로 1분마다 다시 받는다 (실패하면 받아 둔 것을 그대로 둔다)
    const id = date === today ? setInterval(load, TIMELINE_REFRESH_MS) : undefined;
    return () => {
      closed = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, today]);
  const timeline = tl?.key === date ? tl.data : null;

  // ───── 재생 (requestAnimationFrame, 프레임당 한 번) ─────
  const selRef = useRef(sel);
  selRef.current = sel;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const reduceRef = useRef(reduce);
  reduceRef.current = reduce;

  useEffect(() => {
    if (!playing) return;
    let t = playFrom(selRef.current);
    let shown = shownTime(t, reduceRef.current);
    dispatch({ type: 'tick', t: shown });
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      // 재생 중 손으로 옮겼으면 거기서 이어 간다
      if (selRef.current.time !== shown) t = selRef.current.time;
      const dt = Math.min(100, now - last);
      last = now;
      const r = advancePlayhead(t, dt, speedRef.current, playBounds(selRef.current));
      t = r.t;
      shown = shownTime(t, reduceRef.current);
      dispatch({ type: 'tick', t: r.ended ? t : shown });
      if (r.ended) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const togglePlay = useCallback(() => setPlaying((p) => !p), []);

  // ───── 키보드: ←/→ 10분 · Space 재생/정지 · Esc 범위 → 구간 해제 ─────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const tg = e.target as HTMLElement | null;
      if (tg?.closest('input, select, textarea, [contenteditable], .drawer')) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        dispatch({ type: 'step', delta: e.key === 'ArrowLeft' ? -1 : 1 });
      } else if (e.key === ' ' || e.code === 'Space') {
        if (tg?.closest('button, a')) return;
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'Escape') {
        dispatch({ type: 'escape' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay]);

  // ───── 연결망 (날짜 · 범위가 바뀔 때만, 재생으로는 다시 받지 않음. 흐름도는 카드가 직접 받는다) ─────
  const q = rangeQuery(sel);
  const qKey = `${sel.date}|${q.from}|${q.to}`;
  const [network, setNetwork] = useState<Loaded<FlowNetwork> | null>(null);
  useEffect(() => {
    let closed = false;
    const id = setTimeout(() => {
      flowApi.network(sel.date, q.from, q.to).then((data) => !closed && setNetwork({ key: qKey, data, error: null }))
        .catch((e: unknown) => !closed && setNetwork({ key: qKey, data: null, error: errText(e) }));
    }, SUMMARY_DEBOUNCE_MS);
    return () => {
      closed = true;
      clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey]);

  return (
    <div className="fl full">
      <Timeline sel={sel} dispatch={dispatch} timeline={timeline} days={days ?? []} today={today} onDate={(d) => go('flow', { date: d })}
        playing={playing} onTogglePlay={togglePlay} speed={speed} onSpeed={setSpeed} />
      <div className="fl-cards">
        <FlowSankey sel={sel} dispatch={dispatch} playing={playing} timeline={timeline} />
        <FlowNetworkCard data={network?.data ?? null} error={network?.error ?? null} stale={network?.key !== qKey} timeline={timeline} sel={sel} dispatch={dispatch} />
      </div>
      <FlowHeatmap timeline={timeline} sel={sel} dispatch={dispatch} thresholds={snap.settings.thresholds} sla={snap.settings.sla} loading={tl?.key !== date} error={tl?.key === date ? tl.error : null} />
      <Notices />
    </div>
  );
}

/** d3 모듈 라이선스 고지 (ADR-011 — BSD-3-Clause는 배포물에 저작권 · 조건 · 면책 문구를 함께 둔다) */
function Notices() {
  return (
    <details className="fl-notice">
      <summary>오픈소스 고지 (흐름 분석 계산 모듈)</summary>
      <ul>
        {NOTICES.map((n) => <li key={`${n.name}@${n.version}`}><b>{n.name}</b> {n.version} — {n.license} · {n.copyright}</li>)}
      </ul>
      <p className="sub">BSD-3-Clause (d3-sankey · d3-array 2 · d3-shape 1 · d3-path 1)</p>
      <pre>{BSD3_TEXT}</pre>
      <p className="sub">ISC (그 밖의 d3 모듈 · internmap)</p>
      <pre>{ISC_TEXT}</pre>
    </details>
  );
}
