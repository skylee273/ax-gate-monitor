import { useLayoutEffect, useRef, useState } from 'react';
import type { Snapshot } from '@ax/shared';
import type { Conn } from '../api';
import { MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { tabIndicator } from '../motion/polish';
import { headerTip, leadText } from './monitorText';
import { tabsFor, toHash, type ViewId } from '../views/route';
import { headerClockText, simBadgeText } from '../views/simForm';
import { settingsWarningText } from './SettingsDrawer';

export function Header({ snap, now, conn, view, onSettings }: { snap: Snapshot | null; now: number; conn: Conn; view: ViewId; onSettings: () => void }) {
  const col = snap?.collector;
  // 수집 지연 기준은 서버가 판정한다 (collector.stale). 수집이 한 번 실패한 것도 LIVE로 보이지 않게 한다
  const stale = !!col && (!!col.error || col.stale);
  const disconnected = conn === 'error' || conn === 'connecting';
  const live = !!snap && !stale && !disconnected;
  /** mock 빨리 감기 배지: "×1440 · 3/7일째(수)" · "기간 끝" */
  const fast = col?.mode === 'mock' && snap ? simBadgeText(col.sim, snap.today) : null;
  const ended = !!col?.sim?.ended;
  const tip = headerTip(col, disconnected);
  // 결정 #53: 설정 파일의 일부 항목이 범위를 벗어나 서버가 기본값을 썼다
  const warnText = snap ? settingsWarningText(snap.settingsWarnings ?? []) : null;
  const tabs = tabsFor(col?.mode);
  const ind = useTabIndicator(view, tabs.map((t) => t.id).join(','));

  return (
    <header className="header">
      <div className="col" style={{ gap: 2 }}>
        <div className="title">
          인천공항 면세 인도 흐름
          {col?.mode === 'mock' && (
            <span className="badge" style={{ background: 'oklch(0.95 0.03 295)', color: 'oklch(0.45 0.12 295)' }}>
              시뮬레이터
            </span>
          )}
          {col?.mode === 'mock' && col.sim?.isDefault === false && (
            <a className="badge sim-custom" href={toHash('sim')} title={`더미 데이터를 사용자 설정으로 만들고 있습니다 (적용 ${col.sim.appliedAt.slice(11, 16)}, ${col.sim.generation}세대)`}>
              사용자 설정
            </a>
          )}
          {warnText && (
            <button type="button" className="badge set-warn-badge" onClick={onSettings} data-testid="header-settings-warning"
              title={`기본값을 쓴 항목: ${snap!.settingsWarnings.join(', ')} · 눌러서 설정 열기`}>
              {warnText}
            </button>
          )}
          {fast && (
            <a className={ended ? 'badge sim-fast ended' : 'badge sim-fast'} href={toHash('sim')}
              title={ended ? '더미 데이터 기간이 끝나 시뮬레이터 시각이 멈췄습니다 (마지막 날 24:00)' : '더미 데이터를 빨리 감는 중입니다 (배속 · 진행 중인 날 / 기간)'}>
              {fast}
            </a>
          )}
        </div>
        <div className="subtitle">주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령 · 빌상태 × 상품위치 기준 실시간 집계</div>
      </div>
      <div className="kpis">
        <div className="kpi"><span>처리 중 빌</span><span><Num value={snap?.kpi.inProcess ?? null} polarity={P.inProcess} /></span></div>
        <div className="kpi"><span>주문→인도 리드타임</span><span><Num value={snap?.kpi.avgLeadMin ?? null} polarity={P.avgLeadMin} format={leadText} /></span></div>
        <div className="kpi"><span>1시간 인도</span><span><Num value={snap?.kpi.delivered1h ?? null} polarity={P.delivered1h} /></span></div>
        <div className="live" title={tip}>
          <span className="led" style={{ background: live ? 'var(--jam)' : 'oklch(0.7 0.01 250)', animation: live ? 'blink 1.4s infinite' : 'none' }} />
          <span className="mono" style={{ fontWeight: 600, fontSize: 11, letterSpacing: 1, color: live ? 'var(--jam-t)' : 'var(--muted)' }}>
            {live ? 'LIVE' : stale ? `수집 지연 ${col?.lagSec ?? '?'}초` : col?.error ? '수집 오류' : '연결 중'}
          </span>
          <span className="mono" style={{ fontWeight: 500, fontSize: 13 }}>
            {headerClockText(now, col?.mode === 'mock' && ended)}
          </span>
        </div>
        <button className="gear" onClick={onSettings} aria-label="설정" title="정체 기준 · SLA 설정">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
      {/* 선택 탭 밑줄(.tab-ind)이 이전 탭에서 새 탭으로 미끄러진다 (E29, step 8-7). 탭 목록은 tabsFor가 정한다 */}
      <nav className={ind.cls} aria-label="화면" ref={ind.ref}>
        {tabs.map((v) => (
          <a key={v.id} href={toHash(v.id)} className={v.id === view ? 'tab on' : 'tab'} aria-current={v.id === view ? 'page' : undefined}>
            {v.label}
          </a>
        ))}
        {ind.pos && <span className="tab-ind" aria-hidden style={{ width: ind.pos.w, transform: `translateX(${ind.pos.x}px)` }} />}
      </nav>
    </header>
  );
}

/**
 * 선택 탭 밑줄 위치를 잰다: 선택 탭([aria-current=page])의 화면 좌표 → 탭 줄 안 좌표 (motion/polish.ts tabIndicator, 순수).
 * 처음 잰 뒤에만 'ready'를 붙여 첫 화면에서 왼쪽 끝부터 미끄러져 오지 않게 한다. 글꼴 · 창 크기가 바뀌면 다시 잰다.
 * 밑줄을 그리면(has-ind) 탭 자체의 밑줄은 감춘다.
 */
function useTabIndicator(view: string, tabKey: string) {
  const ref = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const measure = () => {
      const on = nav.querySelector<HTMLElement>('[aria-current="page"]');
      const r = on?.getBoundingClientRect();
      const next = tabIndicator(r ? { left: r.left, width: r.width } : null, nav.getBoundingClientRect(), nav.scrollLeft);
      setPos((p) => (p && next && p.x === next.x && p.w === next.w ? p : next));
    };
    measure();
    const raf = requestAnimationFrame(() => setReady(true));
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(nav);
    nav.querySelectorAll('.tab').forEach((t) => ro?.observe(t));
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [view, tabKey]);
  return { ref, pos, cls: ['tabs', pos && 'has-ind', ready && 'ind-ready'].filter(Boolean).join(' ') };
}
