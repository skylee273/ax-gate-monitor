import { CLUSTER_BY_ID, type ClusterId, type Insight, type Snapshot, type VocItem } from '@ax/shared';
import type { Conn } from '../api';
import { pct, timeHm, timeHms } from '../format';
import { MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { C, CARD_TONE, LV } from '../theme';

/** 상관 r: 소수 둘째 자리 */
const r2 = (n: number) => n.toFixed(2);
const pctInt = (n: number) => `${Math.round(n)}%`;
import { LiveDot } from './BottomPanels';
import { vocBaselineTitle, vsBaselineText } from './monitorText';
import { SourceTag } from './SidePanel';

type Props = { snap: Snapshot; insight: Insight | null; conn: Conn; onSelect: (id: ClusterId) => void };

export function VocInsight({ snap, insight, conn, onSelect }: Props) {
  const v = snap.voc;
  const s = snap.settings;
  const lvById = Object.fromEntries(snap.clusters.map((c) => [c.id, c.level]));
  const rows = [...v.byCluster].sort((a, b) => b.count - a.count).slice(0, 8);
  const vmax = Math.max(1, ...rows.map((r) => Math.max(r.count, r.baseline ?? 0)));
  const lag = v.lag;
  const dmax = Math.max(2.2, ...lag.buckets.map((b) => b.dwellRatio ?? 0));
  const vocMax = Math.max(4, ...lag.buckets.map((b) => b.voc)) * 1.15;
  const lagName = CLUSTER_BY_ID[lag.clusterId]?.name ?? lag.clusterId;
  const step = Math.max(1, Math.round(lag.buckets.length / 4));

  return (
    <div className="card full col" style={{ gap: 12 }}>
      <div className="hd">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 15, fontWeight: 700 }}>VOC × 정체 연계 인사이트</span>
          <span style={{ fontSize: 11, color: C.muted }}>앱 리뷰 · 콜센터 · 챗봇 · 인도장 현장 VOC · 최근 1시간</span>
        </div>
        <div className="voc-kpis">
          <span>VOC <b><Num value={v.total1h} polarity={P.vocCount} /></b>건</span>
          {/* 평시 기준선이 없으면 "+0%"가 아니라 평시 없음 (결정 #7) */}
          <span>평시 대비 <b style={{ color: v.vsBaselinePct == null ? C.muted : v.vsBaselinePct > 0 ? LV.jam.tc : LV.ok.tc }}><Num value={v.vsBaselinePct} polarity={P.vocVsBaselinePct} format={vsBaselineText} empty={vsBaselineText(null)} /></b></span>
          <span>주의 · 정체 구간 연관 (현재 등급 기준) <b><Num value={v.congestedSharePct} polarity={P.vocCongestedSharePct} format={pctInt} /></b></span>
          <span title="구간별 (체류/SLA) 와 (VOC/평시) 의 Pearson 상관계수">체류–VOC 상관 r <b><Num value={v.correlationR} polarity={P.correlationR} format={r2} /></b></span>
          <span style={{ fontSize: 10.5 }} title="VOC → 구간 매핑 방식별 건수">
            매핑 · 빌 <Num value={v.mapping.bill} polarity={P.vocMapping} /> · 추정 <Num value={v.mapping.inferred} polarity={P.vocMapping} /> · 미매핑 <Num value={v.mapping.none} polarity={P.vocMapping} />
          </span>
        </div>
      </div>

      <div className="voc-grid">
        <div className="col">
          <div className="voc-row voc-head" style={{ margin: 0, padding: '0 0 6px', borderRadius: 0 }}>
            <span>구간</span><span>상태</span><span>VOC 1h · 평시</span><span style={{ textAlign: 'right' }}>SLA 대비</span><span className="kw">주요 키워드</span>
          </div>
          {rows.length === 0 && <div className="empty">최근 1시간 VOC가 없습니다.</div>}
          {rows.map((r) => {
            const L = LV[r.level];
            const spike = r.baseline != null && r.baseline > 0 && r.count / r.baseline > s.vocSpikeRatio;
            return (
              <div key={r.clusterId} className="voc-row clickable" role="button" tabIndex={0} onClick={() => onSelect(r.clusterId)} onKeyDown={(e) => e.key === 'Enter' && onSelect(r.clusterId)}>
                <span style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{CLUSTER_BY_ID[r.clusterId]?.name}</span>
                <span style={{ fontSize: 10.5, fontWeight: 700, color: L.tc }}>{L.t}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }} title={`최근 1시간 ${r.count}건 · ${vocBaselineTitle(r.baseline)}`}>
                  <span className="track" style={{ flex: 1 }}>
                    <span className="fill" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(r.count / vmax) * 100}%`, background: spike ? LV.jam.c : 'oklch(0.55 0.015 250)' }} />
                    {r.baseline != null && <span className="mark" style={{ left: `${(r.baseline / vmax) * 100}%` }} title={vocBaselineTitle(r.baseline)} />}
                  </span>
                  <span className="mono" style={{ fontWeight: 700, fontSize: 11, minWidth: 18, textAlign: 'right' }}><Num value={r.count} polarity={P.vocCount} /></span>
                </span>
                <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right', color: L.tc }}><Num value={r.ratio} polarity={P.slaRatio} format={pct} /></span>
                <span className="kw">
                  {r.keywords.slice(0, 3).map((k) => <span key={k} className="chip">{k}</span>)}
                </span>
              </div>
            );
          })}
        </div>

        <div className="col" style={{ gap: 10 }}>
          <div className="col" style={{ gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: C.muted, gap: 8 }}>
              <span>{lagName} 체류 vs VOC · 10분 단위</span>
              <span style={{ display: 'flex', gap: 10 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: 'oklch(0.85 0.03 25)' }} />체류</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 2, background: C.dark }} />VOC</span>
              </span>
            </div>
            <div className="lag">
              {lag.buckets.map((b, i) => (
                <div key={b.label + i} title={`${b.label} · 체류 ${b.dwellRatio == null ? '—' : pct(b.dwellRatio)} · VOC ${b.voc}건`}>
                  <div
                    style={{
                      width: '100%',
                      height: `${b.dwellRatio == null ? 0 : Math.min(100, (b.dwellRatio / dmax) * 100)}%`,
                      borderRadius: '2px 2px 0 0',
                      background: b.level === 'jam' ? 'oklch(0.85 0.06 25)' : b.level === 'warn' ? 'oklch(0.9 0.06 80)' : 'oklch(0.9 0.04 160)',
                    }}
                  />
                  <div style={{ position: 'absolute', left: '50%', bottom: `${Math.min(100, (b.voc / vocMax) * 100)}%`, width: 6, height: 6, marginLeft: -3, marginBottom: -3, borderRadius: '50%', background: C.dark }} />
                  <span className="mono" style={{ position: 'absolute', left: '50%', bottom: -14, transform: 'translateX(-50%)', fontSize: 8.5, color: C.text3, whiteSpace: 'nowrap' }}>
                    {i % step === 0 ? b.label : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
          {insight ? (
            <>
              {insight.cards.slice(0, 3).map((card, i) => {
                const T = CARD_TONE[card.tone] ?? CARD_TONE.info;
                return (
                  <div key={i} className="icard" style={{ background: T.bg }}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, fontWeight: 700, color: T.tc }}>
                      <span>
                        {card.title}
                        {/* 규칙 기반 카드는 추정 문장이다 (결정 #15) */}
                        {card.estimated && <span className="chip" style={{ marginLeft: 6, fontWeight: 600 }} title="규칙으로 만든 추정 문장입니다">추정</span>}
                      </span>
                      <span className="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{card.metric}</span>
                    </span>
                    <span style={{ fontSize: 11.5, lineHeight: 1.5, color: 'oklch(0.32 0.015 250)', textWrap: 'pretty' }}>{card.body}</span>
                  </div>
                );
              })}
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: C.text3 }}>
                <SourceTag insight={insight} />{' '}
                {insight.source === 'agents' ? (insight.agentRun ? `${timeHm(insight.agentRun.receivedAt)} 받음` : '') : `${timeHms(insight.generatedAt)} 생성`}
              </span>
            </>
          ) : (
            <div className="icard" style={{ background: CARD_TONE.info.bg, fontSize: 11.5, color: C.muted }}>AI 인사이트 분석 대기 중</div>
          )}
        </div>

        <div className="col">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingBottom: 6, borderBottom: '1px solid oklch(0.92 0.004 250)' }}>
            <span style={{ fontSize: 11, fontWeight: 700 }}>실시간 VOC 피드</span>
            <LiveDot conn={conn} collector={snap.collector} />
          </div>
          {v.feed.length === 0 && <div className="empty">수신된 VOC가 없습니다.</div>}
          {v.feed.slice(0, 6).map((f) => (
            <FeedItem key={f.id} f={f} level={f.clusterId ? lvById[f.clusterId] : undefined} />
          ))}
        </div>
      </div>
    </div>
  );
}

const SENT_C: Record<VocItem['sentiment'], string> = { 부정: LV.jam.tc, 문의: C.infoText, 긍정: LV.ok.tc };

function FeedItem({ f, level }: { f: VocItem; level?: 'ok' | 'warn' | 'jam' }) {
  const L = level ? LV[level] : null;
  const match =
    f.matchedBy === 'bill' ? { t: '빌 매핑', c: 'oklch(0.45 0.12 160)', bg: 'oklch(0.95 0.04 160)' }
    : f.matchedBy === 'inferred' ? { t: `추정 ${Math.round(f.confidence * 100)}%`, c: 'oklch(0.48 0.1 245)', bg: 'oklch(0.96 0.02 245)' }
    : { t: '미매핑', c: C.muted, bg: 'var(--chip)' };
  return (
    <div className="col" style={{ gap: 3, padding: '7px 0', borderBottom: '1px solid var(--line3)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 10, color: C.muted }}>{timeHms(f.at)}</span>
        <span style={{ padding: '1px 5px', borderRadius: 3, background: 'var(--chip)', color: 'oklch(0.4 0.012 250)' }}>{f.channel}</span>
        <span style={{ fontWeight: 700, color: SENT_C[f.sentiment] }}>{f.sentiment}</span>
        <span style={{ padding: '1px 5px', borderRadius: 3, background: match.bg, color: match.c, fontWeight: 600 }} title={f.billNo ? `빌번호 ${f.billNo}` : undefined}>{match.t}</span>
        <span style={{ marginLeft: 'auto', fontWeight: 600, color: L ? L.tc : C.muted }}>
          {f.clusterId ? `${CLUSTER_BY_ID[f.clusterId]?.name}${L ? ` · ${L.t}` : ''}` : '구간 미상'}
        </span>
      </div>
      <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'oklch(0.28 0.015 250)' }}>{f.text}</span>
    </div>
  );
}
