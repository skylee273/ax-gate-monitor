import { useCallback, useState } from 'react';
import { GATES, type Forecast, type ForecastBucket, type GateForecast, type Settings, type Snapshot } from '@ax/shared';
import { cx, timeHm } from '../format';
import { C, LV } from '../theme';
import { STALE_FORECAST_NOTE } from '../components/staleBanner';
import { NumCell } from '../motion/NumCell';
import { hoverClass, hoverMatch, toggleOpen } from '../motion/explore';
import { hoverHandlers, useEscapeClose, useHover } from '../motion/HoverContext';
import { TipCell } from '../components/TipCell';
import { xpId } from '../components/Expand';
import { FORECAST_POLARITY as P } from '../motion/tablePolarity';
import { cellTone, shortTone } from '../motion/tone';
import { ForecastEvidence } from './ForecastEvidence';
import { accuracyText, bucketHeads, counterGap, firstBucketNote, horizonText, longestWait, nowQueueText, pickGate, recommendation, targetText, waitBasisText } from './forecastText';
import { toHash, useRoute } from './route';

/** 건수 기댓값: 소수 첫째 자리까지 */
const cnt = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
/** 대기시간: 분 단위 반올림 (권고 문장과 같은 자릿수) */
const wait = (n: number) => Math.round(n);
/** 표 칸 표시용 (굴리는 중간 값도 정수로) */
const intText = (n: number) => String(Math.round(n));

/** ① 인도장 선택 카드 */
function GateCard({ g, on }: { g: GateForecast; on: boolean }) {
  const top = longestWait(g);
  const lv = LV[top?.level ?? 'ok'];
  return (
    <a className={cx('fc-gate', on && 'on')} href={toHash('gate', { g: g.gate })} aria-current={on ? 'true' : undefined}>
      <span className="fc-gate-hd">
        <span className="fc-gate-nm">{GATES[g.gate]}</span>
        <span className="badge" style={{ background: lv.bg, color: lv.tc }}>{lv.t} 예상</span>
      </span>
      {/* 결정 #24: 지금 기다리는 고객을 창구 앞 줄과 물건 기다리는 고객으로 나눈다 (대기열 계산의 시작값은 창구 앞 줄) */}
      <span className="fc-gate-kv">
        <span className="l">창구 앞 줄 (추정)</span>
        <span className="v mono">{cnt(g.counterQueueNow)}<small>건</small></span>
      </span>
      <span className="fc-gate-kv">
        <span className="l">물건 기다리는 고객 (추정)</span>
        <span className="v mono">{cnt(g.waitingGoodsNow)}<small>건</small></span>
      </span>
      <span className="fc-gate-kv">
        <span className="l">{horizonText(g)} 최대 대기 (추정)</span>
        {top ? (
          <span className="v mono" style={{ color: lv.tc }}>
            {wait(top.waitMin)}<small>분</small>
            {top.waitMin > 0 && <small className="at">{timeHm(top.start)}</small>}
          </span>
        ) : (
          <span className="v mono">–</span>
        )}
      </span>
    </a>
  );
}

/** ② 권고 한 줄 */
function Recommend({ g, targetWaitMin }: { g: GateForecast; targetWaitMin: number }) {
  const r = recommendation(g, targetWaitMin);
  const lv = LV[r.tone];
  const at = r.emphasis ? r.text.indexOf(r.emphasis) : -1;
  return (
    <section className={cx('card fc-rec', g.stale && 'stale')} style={{ borderLeftColor: g.stale ? undefined : lv.c }}>
      <div className="fc-rec-hd">
        <span className="ttl">{GATES[g.gate]}</span>
        <span className="badge" style={{ background: lv.bg, color: lv.tc }}>{lv.t} 예상</span>
        <span className="chip">추정</span>
      </div>
      <p className="fc-rec-text">
        {at < 0 || !r.emphasis ? r.text : (
          <>
            {r.text.slice(0, at)}
            <b style={{ color: lv.tc }}>{r.emphasis}</b>
            {r.text.slice(at + r.emphasis.length)}
          </>
        )}
      </p>
      {g.stale && <p className="fc-rec-stale">{STALE_FORECAST_NOTE}</p>}
      <p className="sub">
        지금 {nowQueueText(g)}. 예상 대기는 창구 앞 줄에서 시작해 계산하며, 물건 기다리는 고객은 대기열에 넣지 않았습니다.
      </p>
      <p className="sub">
        목표 대기 {targetText(targetWaitMin)}분 기준 예측값입니다.
        {g.peak && ` 최대 대기와 필요 창구 수는 대기가 가장 긴 ${timeHm(g.peak.start)} 구간의 값이고, 필요 창구 수는 그 구간부터 창구를 늘렸을 때 기준입니다 (구간마다 따로 계산).`}
      </p>
    </section>
  );
}

/** ③ 30분 단위 타임라인 표. 시간 칸에 올리면 같은 시간의 막대(④)와 열이 함께 강조, 열 머리 · 칸을 누르면 그 구간 근거가 표 아래에 열린다 */
function Timeline({ g, bucketMin, generatedAt, thresholds, targetWaitMin }: { g: GateForecast; bucketMin: number; generatedAt: string; thresholds: Settings['thresholds']; targetWaitMin: number }) {
  const heads = bucketHeads(g, generatedAt);
  const partial = firstBucketNote(g, generatedAt, bucketMin);
  const { hover, setHover } = useHover();
  const [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEscapeClose(open != null, close);
  const detailId = xpId('fc-tl', g.gate);
  /** 한 칸의 연동 · 펼침: 같은 구간 시작이면 강조, 누르면 그 구간 근거 */
  const col = (b: ForecastBucket) => {
    const t = Date.parse(b.start);
    return {
      className: cx('hv', hoverClass(hoverMatch(hover, { bucketStart: t })), open === b.start && 'xp-on'),
      onClick: () => setOpen((o) => toggleOpen(o, b.start)),
      ...hoverHandlers(setHover, { gate: g.gate, bucketStart: t }),
    };
  };
  const openIdx = g.today.findIndex((b) => b.start === open);
  const ob = openIdx >= 0 ? g.today[openIdx] : null;
  return (
    <section className="card">
      <div className="hd">
        <span className="fc-ttl">{bucketMin}분 단위 예측 <span className="chip">추정</span></span>
        <span className="sub">열 = 구간 시작 시각 (:00 · :30){partial && ` · ${partial}`} · 현재 창구 {g.counters}개 · 시각을 누르면 그 구간 근거</span>
      </div>
      <div className="scroll-x">
        <table className="tbl fc-tl xp-cols">
          <thead>
            <tr>
              <th scope="col">구간 시작</th>
              {g.today.map((b, i) => {
                const c = col(b);
                return (
                  <th key={b.start} scope="col" className={cx('mono', c.className)} onPointerEnter={c.onPointerEnter} onPointerLeave={c.onPointerLeave} onPointerDown={c.onPointerDown}>
                    <button type="button" className={cx('xp-btn xp-col', open === b.start && 'open')} aria-expanded={open === b.start} aria-controls={detailId}
                      onClick={c.onClick} onFocus={c.onFocus} onBlur={c.onBlur}>{heads[i]}</button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">물건 도착 <small>건</small></th>
              {g.today.map((b) => <NumCell key={b.start} value={b.arrivals} polarity={P.arrivals} format={cnt} {...col(b)} />)}
            </tr>
            <tr>
              <th scope="row">고객 수령 <small>건</small></th>
              {g.today.map((b) => <NumCell key={b.start} value={b.pickups} polarity={P.pickups} format={cnt} {...col(b)} />)}
            </tr>
            <tr>
              <th scope="row">대기 건수 <small>건 · 구간 끝</small></th>
              {g.today.map((b) => <NumCell key={b.start} value={b.backlog} polarity={P.backlog} format={cnt} {...col(b)} />)}
            </tr>
            <tr>
              <th scope="row">예상 대기 <small>분 · 구간 끝</small></th>
              {/* 주의 · 정체 구간만 칸 색 + 굵게 (원활은 흑백). 올리면 목표 대기 대비 툴팁 (E15) */}
              {g.today.map((b, i) => (
                <TipCell key={b.start} value={b.waitMin} polarity={P.waitMin} format={intText} tone={cellTone(b.level, thresholds)} {...col(b)}
                  tip={{ title: `${heads[i]} 예상 대기`, value: b.waitMin, unit: '분', base: { label: '목표 대기', value: targetWaitMin }, level: b.level, estimate: true, notes: [waitBasisText(b, g)] }} />
              ))}
            </tr>
            <tr>
              <th scope="row">필요 창구 수 <small>개</small></th>
              {g.today.map((b, i) => {
                const gap = counterGap(b.requiredCounters, g.counters);
                return (
                  <TipCell key={b.start} value={b.requiredCounters} polarity={P.requiredCounters} format={intText} tone={shortTone(b.requiredCounters, g.counters)} {...col(b)}
                    tip={{ title: `${heads[i]} 필요 창구 수`, value: b.requiredCounters, unit: '개', base: { label: '현재 창구', value: g.counters }, level: b.requiredCounters > g.counters ? 'warn' : null, estimate: true, notes: ['그 구간부터 창구를 늘렸을 때 기준 (구간마다 따로 계산)'] }}>
                    {gap && <small>{gap}</small>}
                  </TipCell>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
      {/* 누른 구간의 근거: 표에 있는 값과 계산 설명만 다시 보여 준다 (새 계산 없음) */}
      <div className={cx('xp-panel', ob && 'open')} id={detailId} aria-hidden={!ob} inert={!ob}>
        <div className="xp-in">
          {ob && (
            <div className="xp-body" role="group" aria-label={`${heads[openIdx]} 구간 근거`}>
              <div className="xp-hd">
                <b className="mono">{heads[openIdx]} 구간</b>
                <span className="badge" style={{ background: LV[ob.level].bg, color: LV[ob.level].tc }}>{LV[ob.level].t} 예상</span>
                <span className="chip">추정</span>
                <button type="button" className="heat-pop-x" onClick={close} aria-label="구간 근거 닫기">✕</button>
              </div>
              <dl className="xp-dl">
                <div><dt>물건 도착</dt><dd className="num">{cnt(ob.arrivals)}건</dd></div>
                <div><dt>고객 수령</dt><dd className="num">{cnt(ob.pickups)}건</dd></div>
                <div><dt>대기 건수 (구간 끝)</dt><dd className="num">{cnt(ob.backlog)}건</dd></div>
                <div><dt>예상 대기</dt><dd className="num">{wait(ob.waitMin)}분 · 목표 {targetText(targetWaitMin)}분</dd></div>
                <div><dt>필요 창구 수</dt><dd className="num">{ob.requiredCounters}개 · 현재 {g.counters}개{counterGap(ob.requiredCounters, g.counters) ? ` (${counterGap(ob.requiredCounters, g.counters)})` : ''}</dd></div>
              </dl>
              <p className="sub">{waitBasisText(ob, g)}. 필요 창구 수는 그 구간부터 늘렸을 때의 값입니다 (구간마다 따로 계산).</p>
            </div>
          )}
        </div>
      </div>
      <p className="sub fc-foot">필요 창구 수는 그 구간부터 늘렸을 때의 값입니다 (구간마다 따로 계산). 건수는 기댓값이라 소수로 나올 수 있습니다.</p>
    </section>
  );
}

/** ④ 구간별 고객 수령(막대)과 처리 가능량(점선). 예측이라 막대는 옅은 채움 + 점선 테두리. 표의 시간 칸에 올리면 같은 시간 막대가 강조된다 */
function PickupBars({ g, bucketMin, generatedAt }: { g: GateForecast; bucketMin: number; generatedAt: string }) {
  const heads = bucketHeads(g, generatedAt);
  const { hover, setHover } = useHover();
  // 처리 가능량 = 창구 수 × 창구당 시간당 처리 건수 × 구간 길이(시간). 설정값의 단위 환산일 뿐 예측 계산이 아니다. 식은 예측 근거의 '계산 기준'에만 적는다
  const capacity = g.counters * g.perCounterPerHour * (bucketMin / 60);
  const W = 460, H = 210, L = 8, R = 8, T = 22, B = 24;
  const n = Math.max(1, g.today.length);
  const max = Math.max(capacity, ...g.today.map((b) => b.pickups), 1) * 1.12;
  const slot = (W - L - R) / n;
  const bw = Math.min(46, slot * 0.6);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const capY = y(capacity);
  return (
    <section className="card">
      <div className="hd">
        <span className="fc-ttl">고객 수령과 처리 가능량 <span className="chip">추정</span></span>
        <span className="sub">{bucketMin}분당 건수</span>
      </div>
      <svg className="fc-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`구간별 고객 수령 예상과 처리 가능량 ${cnt(capacity)}건`}>
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke={C.text3} strokeWidth="1" />
        {g.today.map((b, i) => {
          const cxm = L + slot * (i + 0.5);
          const top = y(b.pickups);
          const t = Date.parse(b.start);
          const h = hoverHandlers(setHover, { gate: g.gate, bucketStart: t });
          return (
            <g key={b.start} className={cx('hv', hoverClass(hoverMatch(hover, { bucketStart: t })))} onPointerEnter={h.onPointerEnter} onPointerLeave={h.onPointerLeave} onPointerDown={h.onPointerDown}>
              <rect x={L + slot * i} y={T - 18} width={slot} height={H - B - T + 18} fill="transparent" />
              <rect className="fc-bar" x={cxm - bw / 2} y={top} width={bw} height={Math.max(0, H - B - top)} rx="2" fill={C.track} stroke={C.text2} strokeWidth="1.2" strokeDasharray="4 3" />
              <text x={cxm} y={top - 5} textAnchor="middle" fontSize="11" fontWeight="600" fontFamily="var(--mono)" fill={C.text}>{cnt(b.pickups)}</text>
              <text x={cxm} y={H - 8} textAnchor="middle" fontSize="10.5" fontFamily="var(--mono)" fill={C.text2}>{heads[i]}</text>
            </g>
          );
        })}
        <line x1={L} x2={W - R} y1={capY} y2={capY} stroke={C.dark} strokeWidth="1.4" strokeDasharray="1.5 4" strokeLinecap="round" />
      </svg>
      <div className="fc-legend">
        <span><i className="sw-bar" />고객 수령 예상 (추정)</span>
        <span><i className="sw-line" />처리 가능량 <b className="mono">{cnt(capacity)}</b>건 (계산식은 아래 예측 근거의 계산 기준)</span>
      </div>
    </section>
  );
}

/**
 * ⑤ 안내 문구: 예측의 한계(caveats)와 입력 자료 상태, 지난 예측이 얼마나 맞았는지(정확도) 한 줄.
 * 선행시간 출처는 예측 근거(ForecastEvidence)에서 보여 준다
 */
function Notes({ f }: { f: Forecast }) {
  // 결정 #26: '운항 변경 정보 없음'은 서버 caveats에 이미 있어 화면에서 덧붙이지 않는다
  const lines = [...f.caveats, accuracyText(f.accuracy)];
  return (
    <section className="card fc-notes">
      <span className="fc-ttl">예측을 읽을 때</span>
      <ul>
        {lines.map((s) => <li key={s}>{s}</li>)}
      </ul>
    </section>
  );
}

/** 인도장 예측 화면. 입력은 스냅샷의 forecast뿐이며 화면에서 예측을 다시 계산하지 않는다 */
export function GateForecastView({ snap }: { snap: Snapshot }) {
  const { params } = useRoute();
  const f = snap.forecast;
  const sel = f ? pickGate(f.gates, params.g) : null;
  if (!f || !sel) {
    return (
      <section className="card full view-ph">
        <h2 className="view-title">인도장 예측</h2>
        <p className="empty">예측을 계산하지 못했습니다</p>
      </section>
    );
  }
  return (
    <div className="full fc">
      <div className="hd">
        <h2 className="view-title">인도장 예측</h2>
        <span className="sub">{timeHm(f.generatedAt)} 기준 · {horizonText(sel)} · 화면의 건수 · 대기시간 · 창구 수는 모두 추정값입니다</span>
      </div>
      <nav className="fc-gates" aria-label="인도장 선택">
        {f.gates.map((g) => <GateCard key={g.gate} g={g} on={g.gate === sel.gate} />)}
      </nav>
      <Recommend g={sel} targetWaitMin={f.targetWaitMin} />
      <div className="fc-row">
        {/* 인도장을 바꾸면 표를 새로 그린다 (다른 인도장 값으로 바뀐 것을 '바뀜'으로 빛내지 않게) */}
        <Timeline key={sel.gate} g={sel} bucketMin={f.bucketMin} generatedAt={f.generatedAt} thresholds={snap.settings.thresholds} targetWaitMin={f.targetWaitMin} />
        <PickupBars g={sel} bucketMin={f.bucketMin} generatedAt={f.generatedAt} />
      </div>
      <ForecastEvidence key={sel.gate} f={f} g={sel} />
      <Notes f={f} />
    </div>
  );
}
