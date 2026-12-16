import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { toIsoKst, type ClusterId, type Insight } from '@ax/shared';
import { api, isFixture, isMockup, useServerClock, useSnapshot } from './api';
import { AirportMap, useEscape } from './components/AirportMap';
import { DelayCause, DepartureRisk, EventLog, SaleTypesUndelivered } from './components/BottomPanels';
import { Header } from './components/Header';
import { Heatmap, Matrix } from './components/HeatMatrix';
import { pickInsight } from './components/monitorText';
import { SettingsDrawer } from './components/SettingsDrawer';
import { SidePanel } from './components/SidePanel';
import { staleBanner } from './components/staleBanner';
import { VocInsight } from './components/VocInsight';
import { DataCatalogView } from './views/DataCatalogView';
import { GateForecastView } from './views/GateForecastView';
import { NextDayView } from './views/NextDayView';
import { OnePackView } from './views/OnePackView';
import { SimView } from './views/SimView';
import { SummaryView } from './views/SummaryView';
import { LV } from './theme';
import { HoverProvider, HoverReset } from './motion/HoverContext';
import { TooltipLayer } from './components/RichTooltip';
import { useRoute } from './views/route';

/** 흐름 분석 탭(phase 9)은 따로 나눠 불러온다 — 다른 탭의 첫 로드에 d3 · 흐름 코드가 들어가지 않게 (ADR-011) */
const FlowView = lazy(() => import('./views/FlowView').then((m) => ({ default: m.FlowView })));

export function App() {
  const { snap, setSnap, conn, demo, clockRef } = useSnapshot();
  const now = useServerClock(clockRef, snap?.asOf ?? null);
  const { view } = useRoute();
  const [selId, setSelId] = useState<ClusterId | null>(null);
  const [mapH, setMapH] = useState(560);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [insightOverride, setInsightOverride] = useState<Insight | null>(null);

  const clear = useCallback(() => setSelId(null), []);
  useEscape(clear);
  const select = useCallback((id: ClusterId) => {
    setSelId(id);
    // 모바일·태블릿에서는 도면이 화면 밖일 수 있으므로 도면으로 스크롤
    if (window.innerWidth < 1280) document.querySelector('.map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // 신선한 에이전트 분석이 스냅샷에 있으면 수동 "다시 분석" 결과로 덮지 않는다 (결정 #14)
  const insight = useMemo(() => pickInsight(snap?.insight ?? null, insightOverride), [snap?.insight, insightOverride]);
  const selected = snap?.clusters.find((c) => c.id === selId) ?? null;
  const staleText = staleBanner(snap, conn);

  const refreshInsight = useCallback(async () => {
    if (isFixture()) {
      if (insight) setInsightOverride({ ...insight, generatedAt: toIsoKst(now) });
      return;
    }
    setInsightOverride(await api.refreshInsight());
  }, [insight, now]);

  return (
    // 호버 연동(같은 구간 · 인도장 · 시간 함께 강조)과 공용 툴팁 층 (step 8-3)
    <HoverProvider>
    <TooltipLayer>
    <HoverReset view={view} />
    <div className="app" style={{ ['--map-h' as string]: `${mapH}px` }}>
      <Header snap={snap} now={now} conn={conn} view={view} onSettings={() => setSettingsOpen(true)} />
      {staleText && <div className="banner stale" role="alert" style={{ background: LV.jam.bg, color: LV.jam.tc }}>{staleText}</div>}
      {demo && (
        <div className="banner">
          {isMockup() ? '서버 없이 여는 목업 파일입니다. 데모 데이터(디자인 시안 목업)를 표시하며 실제 집계가 아닙니다. 설정 · 더미 데이터 저장은 이 창에서만 유지됩니다.' : '백엔드에 연결되지 않아 데모 데이터(디자인 시안 목업)를 표시합니다. 실제 집계가 아닙니다.'}
        </div>
      )}
      {isMockup() && <div className="mockup-tag" role="note">목업 · 데모 데이터 (실제 운영 값 아님)</div>}
      {/* 탭 전환: 본문이 짧게 페이드 + 위로 떠오름 (step 8-7, .view-body는 display: contents — 배치는 그대로) */}
      <div className="view-body" key={view}>
      {view === 'data' ? (
        <DataCatalogView />
      ) : view === 'sim' ? (
        <SimView snap={snap} />
      ) : !snap ? (
        <div className="card full" style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
          {conn === 'error' ? '서버에 연결할 수 없습니다. 분석 서버(:4000)가 실행 중인지 확인하세요.' : '실시간 집계를 불러오는 중…'}
        </div>
      ) : view === 'gate' ? (
        <GateForecastView snap={snap} />
      ) : view === 'nextday' ? (
        <NextDayView snap={snap} />
      ) : view === 'summary' ? (
        <SummaryView snap={snap} />
      ) : view === 'onepack' ? (
        <OnePackView snap={snap} />
      ) : view === 'flow' ? (
        <Suspense fallback={<div className="card full empty" style={{ padding: 40, textAlign: 'center' }}>흐름 분석 화면을 불러오는 중…</div>}>
          <FlowView snap={snap} />
        </Suspense>
      ) : (
        <>
          <AirportMap clusters={snap.clusters} settings={snap.settings} forecast={snap.forecast} selectedId={selId} onSelect={select} onClear={clear} onHeight={setMapH} />
          <SidePanel snap={snap} insight={insight} selected={selected} onSelect={select} onClear={clear} />
          <div className="row2">
            <Heatmap heat={snap.heatmap} thresholds={snap.settings.thresholds} clusters={snap.clusters} />
            <Matrix mx={snap.matrix} />
          </div>
          <VocInsight snap={snap} insight={insight} conn={conn} onSelect={select} />
          <div className="row4">
            <DelayCause snap={snap} insight={insight} onRefresh={refreshInsight} />
            <SaleTypesUndelivered snap={snap} />
            <DepartureRisk risk={snap.departureRisk} />
            <EventLog events={snap.events} conn={conn} collector={snap.collector} />
          </div>
        </>
      )}
      </div>
      {settingsOpen && snap && (
        <SettingsDrawer initial={snap.settings} warnings={snap.settingsWarnings} onClose={() => setSettingsOpen(false)}
          onSaved={(s, settingsWarnings) => setSnap({ ...snap, settings: s, settingsWarnings })} />
      )}
    </div>
    </TooltipLayer>
    </HoverProvider>
  );
}
