import { useState } from 'react';
import type { EventItem, Insight, Snapshot } from '@ax/shared';
import type { Conn } from '../api';
import { timeHm, timeHms } from '../format';
import { MONITOR_POLARITY as P } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';
import { C, LV } from '../theme';
import { causeRows, leadText, liveStatus, stageCompareView } from './monitorText';
import { SourceTag } from './SidePanel';

/** 이벤트 로그 · VOC 피드 머리의 수신 상태 (결정 #20): 스트림이 열려 있고 수집 지연이 아닐 때만 깜박이는 점 */
export function LiveDot({ conn, collector }: { conn: Conn; collector: Snapshot['collector'] | undefined }) {
  const st = liveStatus(conn, collector);
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: C.muted }}>
      {st.live && <span className="dot-live" />}
      {st.text}
    </span>
  );
}

/** 평시가 없거나 판정하지 않는 막대 색 */
const NEUTRAL = 'oklch(0.55 0.015 250)';

export function DelayCause({ snap, insight, onRefresh }: { snap: Snapshot; insight: Insight | null; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cmp = snap.delay.stageCompare;
  const cmax = Math.max(90, ...cmp.map((c) => Math.max(c.currentMin, c.baselineMin ?? 0) * 1.1));
  const refresh = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card col" style={{ gap: 12 }}>
      <div className="hd">
        <span className="ttl">지연 원인 분석</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {insight && <SourceTag insight={insight} />}
          {/* 에이전트 분석은 출처 표기에 기준 시각이 들어 있다 ("에이전트 분석 · 15:32") */}
          {insight && insight.source !== 'agents' && <span className="sub">{timeHm(insight.generatedAt)}</span>}
          <button className="btn" onClick={refresh} disabled={busy} title="현재 집계로 원인 분석을 다시 생성">
            {busy ? '분석 중…' : '다시 분석'}
          </button>
        </span>
      </div>
      {err && <span className="err">분석 실패: {err}</span>}
      {insight?.error && <span className="err" title={insight.error}>AI 호출 실패로 규칙 기반 분석을 표시합니다.</span>}
      {insight ? (
        <div className="col" style={{ gap: 3 }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'oklch(0.5 0.19 25)' }}>{insight.headline.title}</span>
          <span style={{ fontSize: 12, lineHeight: 1.55, color: 'oklch(0.35 0.015 250)', textWrap: 'pretty' }}>{insight.summary}</span>
        </div>
      ) : (
        <span className="empty">분석 대기 중 — 첫 집계 후 AI 분석이 생성됩니다.</span>
      )}
      <div className="col" style={{ gap: 7 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: C.muted, gap: 8 }}>
          <span>단계별 체류 · 현재 vs 평시 동시간대</span>
          <span style={{ display: 'flex', gap: 10 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: C.dark }} />현재</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: 'oklch(0.85 0.006 250)' }} />평시</span>
          </span>
        </div>
        {cmp.map((c) => {
          // 색 = levelOf(현재 ÷ 평시, 설정 경계) — 보정 배수 · 3분 강조 없음 (결정 #8). 평시가 없으면 판정하지 않는다 (결정 #7)
          const v = stageCompareView(c, snap.settings.thresholds);
          const L = v.level ? LV[v.level] : null;
          return (
            <div key={c.stage} style={{ display: 'grid', gridTemplateColumns: '78px 1fr 84px', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5 }}>{c.name}</span>
              <div className="col" style={{ gap: 2 }}>
                <div style={{ height: 6, borderRadius: 2, width: `${(c.currentMin / cmax) * 100}%`, background: L ? L.c : NEUTRAL }} title={`현재 ${Math.round(c.currentMin)}분`} />
                {c.baselineMin != null && (
                  <div style={{ height: 6, borderRadius: 2, width: `${(c.baselineMin / cmax) * 100}%`, background: 'oklch(0.88 0.005 250)' }} title={`평시 ${Math.round(c.baselineMin)}분`} />
                )}
              </div>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right', color: L ? L.tc : C.muted, whiteSpace: 'nowrap' }}>{v.diffText}</span>
            </div>
          );
        })}
      </div>
      {insight && insight.causes.length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          {/* 순위와 근거 문장 (결정 #11). 비율(%)은 단위가 다른 무게를 섞은 값이라 보이지 않는다. 에이전트 분석의 확신 정도는 설명 문구에 있다 */}
          <span className="sub">{insight.source === 'agents' ? '추정 원인' : '기여 요인'}</span>
          {causeRows(insight.causes).map((f, i) => (
            <div key={f.title + i} style={{ display: 'grid', gridTemplateColumns: '16px 1fr', gap: 6, alignItems: 'baseline', fontSize: 11.5 }}>
              <span className="mono" style={{ fontWeight: 700, fontSize: 11, color: C.text3 }}>{f.rank}</span>
              <span className="col" style={{ gap: 1 }}>
                <span>
                  <b style={{ fontWeight: 600 }}>{f.title}</b> <span style={{ color: C.muted }}>· {f.detail}</span>
                </span>
                {f.evidence && <span style={{ fontSize: 10.5, color: 'oklch(0.42 0.012 250)' }}>근거: {f.evidence}</span>}
              </span>
            </div>
          ))}
        </div>
      )}
      {insight && insight.actions.length > 0 && (
        <div className="col" style={{ gap: 4, padding: '10px 12px', borderRadius: 8, background: 'oklch(0.97 0.012 245)' }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, color: 'oklch(0.45 0.13 245)' }}>권고 조치</span>
          {insight.actions.map((a, i) => (
            <span key={a.title + i} style={{ fontSize: 11.5, lineHeight: 1.5 }}>
              {a.title}
              {a.expectedEffect && <span style={{ color: C.muted }}> · {a.expectedEffect}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function SaleTypesUndelivered({ snap }: { snap: Snapshot }) {
  const st = snap.saleTypes;
  const smax = Math.max(130, ...st.map((s) => s.avgLeadMin * 1.1));
  const u = snap.undelivered;
  const umax = Math.max(1, ...u.byGate.map((g) => g.count));
  return (
    <div className="stack">
      <div className="card col" style={{ gap: 9 }}>
        <div className="hd">
          <span className="ttl">판매형태별 비교</span>
          <span className="sub">주문→인도장 도착</span>
        </div>
        {/* 판매형태끼리의 상대 비교라 등급 색을 쓰지 않고 숫자만 (결정 #9). 리드타임 0건은 "—" (결정 #10) */}
        {st.map((s) => (
          <div key={s.saleType} className="col" style={{ gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span style={{ fontWeight: 600 }}>{s.saleType}</span>
              <span style={{ color: 'oklch(0.5 0.012 250)' }}>
                처리 중 <b className="mono" style={{ color: 'oklch(0.25 0.015 250)' }}><Num value={s.inProcess} polarity={P.saleInProcess} /></b> · <b className="mono" style={{ color: 'oklch(0.25 0.015 250)' }}><Num value={s.avgLeadMin} polarity={P.saleLeadMin} format={leadText} /></b>
              </span>
            </div>
            <div className="track"><div className="fill" style={{ width: `${(s.avgLeadMin / smax) * 100}%`, background: NEUTRAL }} /></div>
          </div>
        ))}
      </div>
      <div className="card col" style={{ gap: 9, flex: 1 }}>
        <div className="hd">
          <span className="ttl">미인도 현황</span>
          <span className="mono" style={{ fontWeight: 700, fontSize: 13, color: LV.jam.tc }}><Num value={u.total} polarity={P.undelivered} />건</span>
        </div>
        {u.byGate.map((g) => (
          <div key={g.clusterId} style={{ display: 'grid', gridTemplateColumns: '86px 1fr 26px', gap: 8, alignItems: 'center', fontSize: 11.5 }}>
            <span>{g.name}</span>
            <div className="track"><div className="fill" style={{ width: `${(g.count / umax) * 100}%`, background: LV.jam.c }} /></div>
            <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right' }}><Num value={g.count} polarity={P.undelivered} /></span>
          </div>
        ))}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', paddingTop: 8, borderTop: '1px solid var(--line2)', fontSize: 10.5, color: 'oklch(0.5 0.012 250)' }}>
          <span>반입면장 처리 중 · 06 등록 <Num value={u.returnRegistered} polarity={P.returnPending} /> / 07 확정 <Num value={u.returnConfirmed} polarity={P.returnPending} /></span>
        </div>
      </div>
    </div>
  );
}

export function DepartureRisk({ risk }: { risk: Snapshot['departureRisk'] }) {
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="hd">
        <span className="ttl">출국 임박 리스크</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: LV.jam.tc }}>{risk.windowMin}분 내 미도착 <Num value={risk.total} polarity={P.departureRisk} />건</span>
      </div>
      {risk.items.length === 0 && <div className="empty">출국 임박 미도착 빌이 없습니다.</div>}
      {risk.items.map((f) => {
        const tc = f.remainMin <= risk.windowMin * 0.75 ? LV.jam.tc : LV.warn.tc;
        return (
          <div key={f.flightNo + f.depTime} style={{ display: 'grid', gridTemplateColumns: '84px minmax(0,1fr) 28px', gap: 8, alignItems: 'center', padding: '7px 0', borderTop: '1px solid var(--line2)' }}>
            <div className="col" style={{ gap: 1 }}>
              <span className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>{f.flightNo}</span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 10.5, color: tc }}>{timeHm(f.depTime)} · {Math.round(f.remainMin)}분</span>
            </div>
            <div className="col" style={{ gap: 1 }}>
              <span style={{ fontSize: 11.5, fontWeight: 600 }}>{f.dest} · {f.gate}</span>
              <span style={{ fontSize: 10.5, color: C.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>현재 {f.location}</span>
            </div>
            <span className="mono" style={{ fontWeight: 700, fontSize: 12, textAlign: 'right', color: tc }}><Num value={f.count} polarity={P.departureRisk} /></span>
          </div>
        );
      })}
    </div>
  );
}

const TAG_C: Record<EventItem['tag'], string> = {
  정체: LV.jam.tc,
  주의: LV.warn.tc,
  해소: LV.ok.tc,
  이동: C.infoText,
  도착: C.infoText,
  인도: LV.ok.tc,
  미인도: LV.jam.tc,
};

export function EventLog({ events, conn, collector }: { events: EventItem[]; conn: Conn; collector: Snapshot['collector'] }) {
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="hd">
        <span className="ttl">실시간 이벤트 로그</span>
        <LiveDot conn={conn} collector={collector} />
      </div>
      {events.length === 0 && <div className="empty">이벤트 대기 중</div>}
      {events.slice(0, 8).map((e, i) => (
        <div key={e.at + i} style={{ display: 'grid', gridTemplateColumns: '56px 38px minmax(0,1fr)', gap: 8, alignItems: 'baseline', padding: '6px 0', borderTop: '1px solid var(--line2)', fontSize: 11 }}>
          <span className="mono" style={{ fontSize: 10.5, color: C.muted }}>{timeHms(e.at)}</span>
          <span style={{ fontSize: 10, fontWeight: 700, color: TAG_C[e.tag] ?? C.muted }}>{e.tag}</span>
          <span style={{ lineHeight: 1.4 }}>{e.message}</span>
        </div>
      ))}
    </div>
  );
}
