/**
 * 흐름 분석 탭(`#/flow`, phase 9) — 본사 분석 · 운영용 탐색 화면. App.tsx가 React.lazy로 불러와 다른 탭의 첫 로드에 들어가지 않는다.
 *
 * 맨 위 타임라인(날짜 · 재생 · 범위 브러시) + 아래 카드 3개(흐름도 · 연결망 · 히트맵)가 같은 선택(FlowSelection)을 본다.
 * 이 step(9-2)에서는 히트맵 카드만 그린다. 흐름도 · 연결망 카드는 자리와 요약(건수 · 추정 연관 수)만 — step 3 · 4에서 그림을 붙인다.
 * 자료는 집계(건수 · 비율)뿐이고 고객 단위 식별자는 없다. 연결망은 추정 연관이며 인과가 아니다.
 * 날짜는 해시 `#/flow?date=YYYYMMDD`, 없으면 오늘(스냅샷 today, 기록이 없으면 기록이 있는 마지막 날).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { CLUSTER_BY_ID, FLOW_NETWORK_DEFAULTS, type FlowNetwork, type FlowSankey, type FlowTimeline, type Snapshot } from '@ax/shared';
import { flowApi } from '../flow/flowApi';
import { cx } from '../format';
import { FlowHeatmap } from '../flow/FlowHeatmap';
import { FlowTimeline as Timeline } from '../flow/FlowTimeline';
import { BSD3_TEXT, ISC_TEXT, NOTICES } from '../flow/licenses';
import {
  advancePlayhead, dayWindow, flowSelect, initialSelection, playBounds, playFrom, rangeQuery, shownTime, type PlaySpeed,
} from '../flow/selection';
import { networkRelation, networkSummary } from '../flow/timelineView';
import { useReducedMotion } from '../motion/hooks';
import { useRoute } from './route';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const num = (n: number) => n.toLocaleString('ko-KR');
/** 흐름도 · 연결망 요약을 다시 받기 전 기다림 (브러시를 끄는 동안 요청이 쌓이지 않게) */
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

  // ───── 흐름도 · 연결망 요약 (날짜 · 범위가 바뀔 때만, 재생으로는 다시 받지 않음) ─────
  const q = rangeQuery(sel);
  const qKey = `${sel.date}|${q.from}|${q.to}`;
  const [sankey, setSankey] = useState<Loaded<FlowSankey> | null>(null);
  const [network, setNetwork] = useState<Loaded<FlowNetwork> | null>(null);
  useEffect(() => {
    let closed = false;
    const id = setTimeout(() => {
      flowApi.sankey(sel.date, q.from, q.to).then((data) => !closed && setSankey({ key: qKey, data, error: null }))
        .catch((e: unknown) => !closed && setSankey({ key: qKey, data: null, error: errText(e) }));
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
        <SankeyStub data={sankey} stale={sankey?.key !== qKey} />
        <NetworkStub data={network} stale={network?.key !== qKey} sel={sel} />
      </div>
      <FlowHeatmap timeline={timeline} sel={sel} dispatch={dispatch} thresholds={snap.settings.thresholds} loading={tl?.key !== date} error={tl?.key === date ? tl.error : null} />
      <Notices />
    </div>
  );
}

function SankeyStub({ data, stale }: { data: Loaded<FlowSankey> | null; stale: boolean }) {
  const s = data?.data;
  const forward = s?.links.filter((l) => !l.backward) ?? [];
  const total = forward.reduce((a, l) => a + l.count, 0);
  const delivered = forward.filter((l) => l.target === 'delivered').reduce((a, l) => a + l.count, 0);
  const backward = s?.links.filter((l) => l.backward).reduce((a, l) => a + l.count, 0) ?? 0;
  return (
    <div className={cx('card fl-stub', stale && 'stale')}>
      <div className="hd"><span className="ttl">흐름도</span><span className="sub">구간 사이 이동 건수 (시 단위 이력)</span></div>
      {data?.error ? <div className="empty">불러오지 못했습니다: {data.error}</div> : !s ? <div className="empty">불러오는 중…</div> : (
        <div className="fl-stub-body">
          <div className="fl-stat"><b className="mono">{num(total)}</b><span>건 이동 · {s.from}~{s.to}</span></div>
          <div className="sub">인도(수령)로 간 이동 {num(delivered)}건 · 합친 시 {s.hours.length ? `${s.hours[0]}~${s.hours.at(-1)}시` : '없음'}
            {backward > 0 && ` · 뒤로 간 이동 ${num(backward)}건(자료 정정 등, 그림에서 따로 셈)`}</div>
          {s.includesLive && <div className="sub">진행 중인 시가 들어 있어 값이 늘어날 수 있습니다.</div>}
        </div>
      )}
      <div className="fl-soon">흐름도 그림은 다음 단계에서 붙입니다.</div>
    </div>
  );
}

function NetworkStub({ data, stale, sel }: { data: Loaded<FlowNetwork> | null; stale: boolean; sel: { cluster: string | null; hoverCluster: string | null } }) {
  const n = data?.data;
  const sum = n ? networkSummary(n) : null;
  const focus = sel.hoverCluster ?? sel.cluster;
  // |r| 큰 순 5개. 반대로 움직임(음의 상관)이 있는데 5개 안에 없으면 가장 센 것 하나를 마지막 자리에 넣는다 (따로 보이게)
  const top = useMemo(() => {
    if (!n) return [];
    const sorted = [...n.links].sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    const pick = sorted.slice(0, 5);
    const opp = sorted.find((l) => l.r < 0);
    if (opp && !pick.includes(opp)) pick[pick.length - 1] = opp;
    return pick;
  }, [n]);
  const p = n?.params ?? { ...FLOW_NETWORK_DEFAULTS, stepMin: 10 };
  return (
    <div className={cx('card fl-stub', stale && 'stale')}>
      <div className="hd">
        <span className="ttl">연결망 <span className="badge fl-est">추정</span></span>
        <span className="sub">추정 연관 · 인과 아님</span>
      </div>
      {data?.error ? <div className="empty">불러오지 못했습니다: {data.error}</div> : !n || !sum ? <div className="empty">불러오는 중…</div> : (
        <div className="fl-stub-body">
          <div className="fl-stat">
            <b className="mono">{sum.together}</b><span>쌍 함께 막힘</span>
            <b className="mono">{sum.opposite}</b><span>쌍 반대로 움직임</span>
          </div>
          <div className="sub">표본 {num(sum.samples)}칸(10분) · 기준 |r| ≥ {p.minR} · 시차 ≤ {p.maxLagMin}분 · 표본 ≥ {p.minSamples}칸</div>
          {top.length > 0 ? (
            <ul className="fl-links">
              {top.map((l) => {
                const rel = networkRelation(l.r);
                const on = !focus || l.source === focus || l.target === focus;
                return (
                  <li key={`${l.source}>${l.target}`} className={cx(rel.kind, !on && 'dim')}>
                    <span>{CLUSTER_BY_ID[l.source].name} → {CLUSTER_BY_ID[l.target].name}</span>
                    <span className="fl-rel">{rel.label}</span>
                    <span className="mono">r {l.r.toFixed(2)} · {l.lagMin ? `${l.lagMin}분 뒤` : '같은 때'} · n {l.n}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="sub">기준을 넘는 쌍이 없습니다{sum.samples < p.minSamples ? ` (표본 ${sum.samples}칸 < ${p.minSamples}칸 — 범위를 넓혀 보세요)` : ''}.</div>
          )}
        </div>
      )}
      <div className="fl-soon">연결망 그림은 다음 단계에서 붙입니다. 상관 · 시차는 함께 오르내린 정도일 뿐 원인이 아닙니다.</div>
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
