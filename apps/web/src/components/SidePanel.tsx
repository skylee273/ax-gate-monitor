import { BILL_STATUS, GATE_CLUSTER, GOODS_LOC, STAGES, type ClusterId, type GateCode, type ClusterSnapshot, type Insight, type Snapshot } from '@ax/shared';
import type { ReactNode } from 'react';
import { cx, pct } from '../format';
import { isExpandKey } from '../motion/explore';
import { useHoverItem } from '../motion/HoverContext';
import { MONITOR_POLARITY as P, stagePolarity } from '../motion/monitorPolarity';
import { Num } from '../motion/Num';

/** 반올림 정수 (쉼표 없음 — 분 · 표의 분 칸) */
const int = (n: number) => String(Math.round(n));
const minText = (n: number) => `${Math.round(n)}분`;
import { C, LV, STAGE_C } from '../theme';
import { toHash } from '../views/route';
import { insightSource } from './insightSource';

type Props = { snap: Snapshot; insight: Insight | null; selected: ClusterSnapshot | null; onSelect: (id: ClusterId) => void; onClear: () => void };

export function SidePanel({ snap, insight, selected, onSelect, onClear }: Props) {
  // 마커를 누르면 구간 상세가 오른쪽에서 미끄러지듯 들어온다 (.side-in, 움직임 줄이기 중에는 바로). 닫기는 Esc · 전체 보기
  return (
    <aside className="side">
      {selected ? (
        <div className="side-in" key={selected.id}><Detail c={selected} insight={insight} onClear={onClear} /></div>
      ) : (
        <Overview snap={snap} onSelect={onSelect} />
      )}
    </aside>
  );
}

function Overview({ snap, onSelect }: { snap: Snapshot; onSelect: (id: ClusterId) => void }) {
  const maxCnt = Math.max(1, ...snap.stages.filter((s) => s.stage < 4).map((s) => s.count));
  const top5 = [...snap.clusters].sort((a, b) => b.ratio - a.ratio).slice(0, 5);
  const scale = Math.max(90, ...top5.map((c) => c.avgDwellMin * 1.1), ...top5.map((c) => c.sla * 1.2));
  return (
    <>
      <div className="sec">
        <div className="hd">
          <span className="ttl">단계별 현황</span>
          <span className="sub">체류 빌 · SLA 대비</span>
        </div>
        {snap.stages.map((s) => {
          const recv = s.stage === 4;
          const L = LV[recv ? 'ok' : s.level];
          return (
            <div key={s.stage} className="stage-row" title={recv ? '최근 1시간 고객인도' : `평균 체류 ${Math.round(s.avgDwellMin)}분`}>
              <span className="mono" style={{ fontWeight: 600, fontSize: 10.5, color: C.text3 }}>0{s.stage + 1}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>{s.name}</span>
              <div className="track"><div className="fill" style={{ width: `${recv ? 100 : (s.count / maxCnt) * 100}%`, background: L.c }} /></div>
              <span className="mono" style={{ fontWeight: 600, fontSize: 12, textAlign: 'right' }}><Num value={s.count} polarity={stagePolarity(s.stage)} /></span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11, textAlign: 'right', color: recv ? C.muted : L.tc }}>{recv ? '1h' : <Num value={s.ratio} polarity={P.slaRatio} format={pct} />}</span>
            </div>
          );
        })}
      </div>
      <div className="sec" style={{ gap: 6, flex: 1 }}>
        <div className="hd">
          <span className="ttl">정체 구간 TOP 5</span>
          <span className="sub">평균 체류 / SLA(분)</span>
        </div>
        {top5.map((c, i) => {
          const L = LV[c.level];
          return (
            <TopRow key={c.id} id={c.id} onSelect={onSelect}>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11, color: C.text3 }}>{i + 1}</span>
              <div className="col" style={{ gap: 1 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{c.name}</span>
                <span style={{ fontSize: 10.5, color: 'oklch(0.58 0.01 250)' }}>{STAGES[c.stage]} · <Num value={c.count} polarity={P.dwellCount} />건</span>
              </div>
              <div className="track">
                <div className="fill" style={{ width: `${Math.min(100, (c.avgDwellMin / scale) * 100)}%`, background: L.c }} />
                <div className="mark" style={{ left: `${(c.sla / scale) * 100}%` }} />
              </div>
              <span className="mono" style={{ fontWeight: 500, fontSize: 11.5, textAlign: 'right' }}>
                <span style={{ fontWeight: 700, color: L.tc }}><Num value={c.avgDwellMin} polarity={P.avgDwellMin} format={int} /></span> / {c.sla}
              </span>
            </TopRow>
          );
        })}
        <span style={{ marginTop: 'auto', fontSize: 11, color: 'oklch(0.58 0.01 250)', paddingTop: 6 }}>
          도면의 구간 또는 목록을 클릭하면 해당 구간이 확대되고 상세 데이터가 표시됩니다.
        </span>
      </div>
    </>
  );
}

/** TOP 5 한 줄: 누르면(Enter · Space) 구간 선택, 올리면 도면 마커 · 히트맵 행과 같은 구간 연동 강조 */
function TopRow({ id, onSelect, children }: { id: ClusterId; onSelect: (id: ClusterId) => void; children: ReactNode }) {
  const [hv, on] = useHoverItem({ cluster: id });
  return (
    <div className={cx('top-row clickable hv', hv)} role="button" tabIndex={0} {...on} onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        if (!isExpandKey(e.key)) return;
        e.preventDefault();
        onSelect(id);
      }}>
      {children}
    </div>
  );
}

/** 구간 → 인도장 코드. 인도장 구간이 아니면 null */
const gateOf = (id: ClusterId): GateCode | null => (Object.keys(GATE_CLUSTER) as GateCode[]).find((g) => GATE_CLUSTER[g] === id) ?? null;

function Detail({ c, insight, onClear }: { c: ClusterSnapshot; insight: Insight | null; onClear: () => void }) {
  const L = LV[c.level];
  const gate = gateOf(c.id);
  const tmax = Math.max(1, c.sla * 1.5, ...c.trend.map((t) => t.avgDwellMin ?? 0));
  const note = insight?.clusterNotes?.[c.id] ?? c.note;
  const first = c.trend[0]?.hour;
  const last = c.trend[c.trend.length - 1]?.hour;
  return (
    <>
      <div className="sec">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: C.muted }}>{STAGES[c.stage]} · {c.place}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="badge" style={{ fontSize: 11, padding: '2px 9px', background: L.bg, color: L.tc }}>{L.t}</span>
            <button className="btn" onClick={onClear}>전체 보기 ✕</button>
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 19, fontWeight: 700, letterSpacing: -0.3 }}>{c.name}</span>
          {gate && <a className="fc-go" href={toHash('gate', { g: gate })}>예측 보기 →</a>}
        </div>
        <div className="kpi4">
          <div><span className="l">체류 빌</span><span className="v"><Num value={c.count} polarity={P.dwellCount} /></span></div>
          <div><span className="l">평균 체류</span><span className="v"><Num value={c.avgDwellMin} polarity={P.avgDwellMin} format={minText} /></span></div>
          <div><span className="l">SLA</span><span className="v">{c.sla}분</span></div>
          <div><span className="l">SLA 대비</span><span className="v" style={{ color: L.tc }}><Num value={c.ratio} polarity={P.slaRatio} format={pct} /></span></div>
        </div>
        <div className="col" style={{ gap: 5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: C.muted }}>
            <span>최근 8시간 평균 체류 추이</span>
            {first != null && <span>{first}–{last}시</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 34, position: 'relative' }}>
            <div style={{ position: 'absolute', left: 0, right: 0, bottom: `${(c.sla / tmax) * 100}%`, borderTop: '1px dashed oklch(0.75 0.01 250)' }} title={`SLA ${c.sla}분`} />
            {c.trend.map((t, i) => (
              <div
                key={t.hour}
                title={`${t.hour}시 · ${t.avgDwellMin == null ? '데이터 없음' : `${Math.round(t.avgDwellMin)}분`}`}
                style={{
                  flex: 1,
                  height: `${t.avgDwellMin == null ? 4 : Math.max(4, (t.avgDwellMin / tmax) * 100)}%`,
                  borderRadius: 2,
                  background: i === c.trend.length - 1 ? L.c : 'oklch(0.88 0.006 250)',
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="detail-tbl">
        <div className="dt-row dt-head">
          <span>처리상태</span><span>판매형태</span><span>빌<span className="nm">상태</span></span><span><span className="nm">상품</span>위치</span><span style={{ textAlign: 'right' }}>건</span><span style={{ textAlign: 'right' }}>분</span>
        </div>
        {c.rows.length === 0 && <div className="empty">체류 중인 빌이 없습니다.</div>}
        {c.rows.map((r) => {
          const rl = r.level ? LV[r.level] : null;
          return (
            <div key={`${r.processStateId}-${r.saleType}-${r.bill}-${r.loc}`} className="dt-row">
              <span className="col" style={{ gap: 1 }}>
                <span style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.processState}>{r.processState}</span>
                <span style={{ fontSize: 9.5, color: STAGE_C[r.stage] }}>{STAGES[r.stage]}</span>
              </span>
              <span style={{ color: 'oklch(0.45 0.012 250)' }}>{r.saleType}</span>
              <span className="mono" style={{ fontSize: 10.5, fontWeight: 500 }}>{r.bill}<span className="nm"> {(BILL_STATUS as Record<string, string>)[r.bill]}</span></span>
              <span className="mono" style={{ fontSize: 10.5, fontWeight: 500 }}>{r.loc}<span className="nm"> {(GOODS_LOC as Record<string, string>)[r.loc]}</span></span>
              <span className="mono" style={{ fontSize: 11, fontWeight: 600, textAlign: 'right' }}><Num value={r.count} polarity={P.dwellCount} /></span>
              <span className="mono" style={{ fontSize: 11, fontWeight: 700, textAlign: 'right', color: rl ? rl.tc : C.text3 }}><Num value={r.avgDwellMin} polarity={P.avgDwellMin} format={int} /></span>
            </div>
          );
        })}
      </div>
      <div className="note">
        <span style={{ fontSize: 10.5, fontWeight: 700, color: 'oklch(0.45 0.012 250)', display: 'flex', gap: 6, alignItems: 'center' }}>
          구간 분석
          {insight?.clusterNotes?.[c.id] && <SourceTag insight={insight} />}
        </span>
        <span style={{ fontSize: 12, lineHeight: 1.55, color: 'oklch(0.3 0.015 250)', textWrap: 'pretty' }}>{note || '분석 대기 중'}</span>
      </div>
    </>
  );
}

export function SourceTag({ insight }: { insight: Insight }) {
  const src = insightSource(insight);
  // AI가 쓴 문구(직접 호출 · 에이전트 파이프라인)는 같은 색으로, 규칙 기반은 회색으로 밝힌다
  const ai = src.kind !== 'rule';
  return (
    <span
      className="badge"
      title={src.title ?? undefined}
      style={{ fontSize: 9.5, padding: '1px 6px', whiteSpace: 'nowrap', background: ai ? 'oklch(0.95 0.03 295)' : 'var(--chip)', color: ai ? 'oklch(0.45 0.12 295)' : C.muted }}
    >
      {src.text}
    </span>
  );
}
