import { useState } from 'react';
import type { EventItem, Insight, Snapshot } from '@ax/shared';
import { lvl, num, signed, timeHm, timeHms } from '../format';
import { C, LV } from '../theme';
import { SourceTag } from './SidePanel';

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
          const L = LV[lvl(c.baselineMin ? c.currentMin / c.baselineMin / 1.05 : 1, snap.settings)];
          const d = c.currentMin - (c.baselineMin ?? 0);
          return (
            <div key={c.stage} style={{ display: 'grid', gridTemplateColumns: '78px 1fr 64px', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5 }}>{c.name}</span>
              <div className="col" style={{ gap: 2 }}>
                <div style={{ height: 6, borderRadius: 2, width: `${(c.currentMin / cmax) * 100}%`, background: L.c }} title={`현재 ${Math.round(c.currentMin)}분`} />
                <div style={{ height: 6, borderRadius: 2, width: `${((c.baselineMin ?? 0) / cmax) * 100}%`, background: 'oklch(0.88 0.005 250)' }} title={`평시 ${Math.round(c.baselineMin ?? 0)}분`} />
              </div>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right', color: d > 3 ? L.tc : C.muted }}>{signed(d, '분')}</span>
            </div>
          );
        })}
      </div>
      {insight && insight.causes.length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          {/* 에이전트 분석은 기여 비율을 내지 않는다: 비율 칸을 비우고 확신 정도는 설명 문구에 있다 */}
          <span className="sub">{insight.source === 'agents' ? '추정 원인' : '기여 요인'}</span>
          {insight.causes.map((f, i) => (
            <div key={f.title + i} style={{ display: 'grid', gridTemplateColumns: insight.source === 'agents' ? '1fr' : '1fr 34px', gap: 8, alignItems: 'baseline', fontSize: 11.5 }}>
              <span>
                <b style={{ fontWeight: 600 }}>{f.title}</b> <span style={{ color: C.muted }}>· {f.detail}</span>
              </span>
              {insight.source !== 'agents' && f.sharePct != null && <span className="mono" style={{ fontWeight: 700, fontSize: 11.5, textAlign: 'right' }}>{Math.round(f.sharePct)}%</span>}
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
  const fastest = Math.min(...st.map((s) => s.avgLeadMin).filter((v) => v > 0), Infinity);
  const smax = Math.max(130, ...st.map((s) => s.avgLeadMin * 1.1));
  const u = snap.undelivered;
  const umax = Math.max(1, ...u.byGate.map((g) => g.count));
  return (
    <div className="stack">
      <div className="card col" style={{ gap: 9 }}>
        <div className="hd">
          <span className="ttl">판매형태별 비교</span>
          <span className="sub">주문→인도장 리드타임</span>
        </div>
        {st.map((s) => {
          const L = LV[lvl(Number.isFinite(fastest) && s.avgLeadMin ? s.avgLeadMin / fastest : 1, snap.settings)];
          return (
            <div key={s.saleType} className="col" style={{ gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ fontWeight: 600 }}>{s.saleType}</span>
                <span style={{ color: 'oklch(0.5 0.012 250)' }}>
                  처리 중 <b className="mono" style={{ color: 'oklch(0.25 0.015 250)' }}>{num(s.inProcess)}</b> · <b className="mono" style={{ color: L.tc }}>{num(s.avgLeadMin)}분</b>
                </span>
              </div>
              <div className="track"><div className="fill" style={{ width: `${(s.avgLeadMin / smax) * 100}%`, background: L.c }} /></div>
            </div>
          );
        })}
      </div>
      <div className="card col" style={{ gap: 9, flex: 1 }}>
        <div className="hd">
          <span className="ttl">미인도 현황</span>
          <span className="mono" style={{ fontWeight: 700, fontSize: 13, color: LV.jam.tc }}>{num(u.total)}건</span>
        </div>
        {u.byGate.map((g) => (
          <div key={g.clusterId} style={{ display: 'grid', gridTemplateColumns: '86px 1fr 26px', gap: 8, alignItems: 'center', fontSize: 11.5 }}>
            <span>{g.name}</span>
            <div className="track"><div className="fill" style={{ width: `${(g.count / umax) * 100}%`, background: LV.jam.c }} /></div>
            <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right' }}>{g.count}</span>
          </div>
        ))}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', paddingTop: 8, borderTop: '1px solid var(--line2)', fontSize: 10.5, color: 'oklch(0.5 0.012 250)' }}>
          <span>반입면장 처리 중 · 06 등록 {u.returnRegistered} / 07 확정 {u.returnConfirmed}</span>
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
        <span style={{ fontSize: 11, fontWeight: 700, color: LV.jam.tc }}>{risk.windowMin}분 내 미도착 {num(risk.total)}건</span>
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
            <span className="mono" style={{ fontWeight: 700, fontSize: 12, textAlign: 'right', color: tc }}>{f.count}</span>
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

export function EventLog({ events }: { events: EventItem[] }) {
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="hd">
        <span className="ttl">실시간 이벤트 로그</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: C.muted }}><span className="dot-live" />수신 중</span>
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
