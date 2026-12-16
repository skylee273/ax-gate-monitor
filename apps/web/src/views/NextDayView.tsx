import { Fragment, useCallback, useState } from 'react';
import { GATES, type Snapshot } from '@ax/shared';
import { cx, timeHm } from '../format';
import { STALE_FORECAST_NOTE } from '../components/staleBanner';
import { NumCell } from '../motion/NumCell';
import { TipCell } from '../components/TipCell';
import { hoverClass, hoverMatch, toggleOpen } from '../motion/explore';
import { hoverHandlers, useEscapeClose, useHover } from '../motion/HoverContext';
import { ExpandButton, ExpandRow, xpId } from '../components/Expand';
import { NEXT_DAY_POLARITY as P } from '../motion/tablePolarity';
import { presenceTone, shortTone } from '../motion/tone';
import { counterGap, knownShareText, nextDayDateText, nextDayRows, nextDayStale, nextDaySummary } from './forecastText';

/** 건수 기댓값: 소수 첫째 자리까지 (인도장 예측 화면과 같은 규칙) */
const cnt = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
const hh = (h: number) => `${String(h).padStart(2, '0')}시`;
/** 물량이 없는 칸 · 값 (결정 #31) */
const NONE = '—';
/** 표 칸 표시용 정수 (굴리는 중간 값도 정수로) */
const intText = (n: number) => String(Math.round(n));

/**
 * 다음 날 계획 화면 (전날에 다음 날 근무를 짤 때 쓴다, 인쇄 가능).
 * 입력은 스냅샷의 forecast뿐이며 화면에서 예측을 다시 계산하지 않는다. 모든 건수 · 창구 수는 추정값이다.
 */
export function NextDayView({ snap }: { snap: Snapshot }) {
  const f = snap.forecast;
  if (!f || !f.tomorrow) {
    return (
      <section className="card full view-ph">
        <h2 className="view-title">다음 날 계획</h2>
        <p className="empty">다음 날 운항 정보를 받지 못했습니다</p>
      </section>
    );
  }
  return <NextDayBody f={f} tomorrow={f.tomorrow} />;
}

type F = NonNullable<Snapshot['forecast']>;

/**
 * 표 탐색 (step 8-3): 시간대 칸에 올리면 같은 인도장의 하루 요약 행 · 같은 시각이 함께 강조되고,
 * 행을 누르면(Enter · Space) 그 행 아래에 화면에 있는 값 · 설명이 열린다 (한 번에 한 행, Esc로 닫힘)
 */
function NextDayBody({ f, tomorrow }: { f: F; tomorrow: NonNullable<F['tomorrow']> }) {
  const { hover, setHover } = useHover();
  const [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEscapeClose(open != null, close);
  const hv = (item: Parameters<typeof hoverMatch>[1]) => cx('hv', hoverClass(hoverMatch(hover, item)));
  const share = knownShareText(tomorrow.knownShare);
  const rows = nextDayRows(f.gates);
  // 결정 #38: 인도장 예측 탭과 같은 흐림 · 문구 (수집 이상 중 오래된 자료로 낸 예측)
  const stale = nextDayStale(f.gates);
  return (
    <div className={cx('full fc nd', stale && 'stale')}>
      <div className="hd">
        <div className="nd-head">
          <h2 className="view-title">다음 날 계획 · {nextDayDateText(tomorrow.date)}</h2>
          <span className="nd-share mono">{share.label}</span>
          <span className="chip">추정</span>
        </div>
        <button type="button" className="btn nd-print" onClick={() => window.print()}>인쇄</button>
      </div>
      <p className="nd-note">
        {share.note} {timeHm(f.generatedAt)} 기준 · 목표 대기 {f.targetWaitMin}분 · 건수와 권고 창구 수는 모두 추정값입니다.
      </p>
      {stale && <p className="fc-rec-stale">{STALE_FORECAST_NOTE}</p>}

      <section className="card nd-card">
        <div className="hd">
          <span className="fc-ttl">시간대별 수령 예상과 권고 창구 수 <span className="chip">추정</span></span>
          <span className="sub nd-key">
            <i className="nd-sw tone-warn" />
            <b>굵게 +N</b> = 권고 창구 수가 현재 설정 창구 수보다 큼
          </span>
        </div>
        {rows.length === 0 ? (
          <p className="empty">다음 날 수령 예상 물량이 없습니다</p>
        ) : (
          <div className="scroll-x">
            <table className="tbl tbl-compact nd-tbl">
              <thead>
                <tr>
                  <th scope="col" rowSpan={2}>시간대</th>
                  {f.gates.map((g) => (
                    <th key={g.gate} scope="colgroup" colSpan={2} className="nd-gate">
                      {GATES[g.gate]} <small>현재 창구 {g.counters}개</small>
                    </th>
                  ))}
                </tr>
                <tr>
                  {f.gates.map((g) => (
                    <Fragment key={g.gate}>
                      <th scope="col">수령 예상 <small>건</small></th>
                      <th scope="col">권고 창구 <small>개</small></th>
                    </Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const key = `h-${r.hour}`;
                  const id = xpId('nd', key);
                  const isOpen = open === key;
                  return (
                    <Fragment key={r.hour}>
                      <tr className={cx('xp-row', isOpen && 'xp-on')} onClick={() => setOpen((o) => toggleOpen(o, key))}>
                        <th scope="row" className={cx('mono', hv({ hour: r.hour }))} {...hoverHandlers(setHover, { hour: r.hour })}>
                          <ExpandButton open={isOpen} controls={id}>{hh(r.hour)}</ExpandButton>
                        </th>
                        {f.gates.map((g) => {
                          const c = r.cells[g.gate];
                          const gap = counterGap(c.required, g.counters);
                          const on = { className: hv({ gate: g.gate, hour: r.hour }), ...hoverHandlers(setHover, { gate: g.gate, hour: r.hour }) };
                          return (
                            <Fragment key={g.gate}>
                              {/* 숫자 칸에 올리면 공용 툴팁(E15): 값 · 현재 창구 대비 · 추정 (step 8-7). 물량 없는 칸은 툴팁 없이 — */}
                              {c.none ? (
                                <>
                                  <NumCell value={null} polarity={P.pickups} format={cnt} empty={NONE} {...on} />
                                  <NumCell value={null} polarity={P.required} format={intText} empty={NONE} tone="none" {...on} />
                                </>
                              ) : (
                                <>
                                  <TipCell value={c.pickups} polarity={P.pickups} format={cnt} {...on}
                                    tip={{ title: `${hh(r.hour)} ${GATES[g.gate]} 수령 예상`, value: c.pickups, unit: '건', format: cnt, estimate: true, notes: ['60분 칸 기준 · 이미 팔린 물량 + 아직 안 팔린 몫(평시 편당 평균)'] }} />
                                  <TipCell value={c.required} polarity={P.required} format={intText}
                                    tone={shortTone(c.required, g.counters)} {...on} className={cx(on.className, c.over && 'nd-over')}
                                    tip={{ title: `${hh(r.hour)} ${GATES[g.gate]} 권고 창구`, value: c.required, unit: '개', base: { label: '현재 창구', value: g.counters }, level: c.required > g.counters ? 'warn' : null, estimate: true, notes: ['그 시간부터 늘렸을 때의 값 (앞 시간에서 넘어온 줄 포함)'] }}>
                                    {gap && <small>{gap}</small>}
                                  </TipCell>
                                </>
                              )}
                            </Fragment>
                          );
                        })}
                      </tr>
                      <ExpandRow id={id} open={isOpen} colSpan={1 + f.gates.length * 2}>
                        <ul className="xp-list">
                          {f.gates.map((g) => {
                            const c = r.cells[g.gate];
                            const gap = counterGap(c.required, g.counters);
                            return (
                              <li key={g.gate}>
                                <b>{GATES[g.gate]}</b>
                                {c.none ? <span className="aux">물량 없음 ({NONE})</span> : (
                                  <span className="num">수령 예상 {cnt(c.pickups)}건 · 권고 창구 {intText(c.required)}개 · 현재 {g.counters}개{gap ? ` (${gap})` : ''}</span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        <p className="sub">{hh(r.hour)} 60분 칸 기준 추정값입니다. 권고 창구 수는 그 시간부터 늘렸을 때의 값(앞 시간에서 넘어온 줄 포함)입니다.</p>
                      </ExpandRow>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="sub fc-foot">60분 칸 기준 · 권고 창구 수는 그 시간부터 늘렸을 때의 값(앞 시간에서 넘어온 줄 포함)입니다. 물량이 없는 칸은 {NONE}.</p>
      </section>

      <section className="card nd-card">
        <span className="fc-ttl">인도장별 하루 요약 <span className="chip">추정</span></span>
        <table className="tbl nd-sum">
          <thead>
            <tr>
              <th scope="col">인도장</th>
              <th scope="col">하루 합계 <small>건</small></th>
              <th scope="col">가장 바쁜 시간대</th>
              <th scope="col">그때 수령 예상 <small>건</small></th>
              <th scope="col">그때 권고 창구 <small>개</small></th>
              <th scope="col">권고 창구가 가장 큰 시간</th>
              <th scope="col">그 권고 창구 <small>개</small></th>
              <th scope="col">현재 창구 <small>개</small></th>
            </tr>
          </thead>
          <tbody>
            {f.gates.map((g) => {
              const s = nextDaySummary(g);
              const peak = s.peakHour == null ? null : g.tomorrow.find((h) => h.hour === s.peakHour);
              // 결정 #29: 부족 표시는 하루 중 최대 부족(권고 창구가 가장 큰 시간) 기준
              const over = s.shortBy > 0;
              const key = `g-${g.gate}`;
              const id = xpId('nd', key);
              const isOpen = open === key;
              const hours = g.tomorrow.filter((h) => h.pickups > 0);
              return (
                <Fragment key={g.gate}>
                <tr className={cx('xp-row', isOpen && 'xp-on', hv({ gate: g.gate }))} onClick={() => setOpen((o) => toggleOpen(o, key))} {...hoverHandlers(setHover, { gate: g.gate })}>
                  <th scope="row"><ExpandButton open={isOpen} controls={id}>{GATES[g.gate]}</ExpandButton></th>
                  <NumCell value={s.total} polarity={P.pickups} format={cnt} />
                  <td>{s.peakHour == null ? <span className="aux">–</span> : hh(s.peakHour)}</td>
                  <NumCell value={peak ? peak.pickups : null} polarity={P.pickups} format={cnt} empty="–" />
                  <NumCell value={s.peakHour == null ? null : s.peakRequired} polarity={P.required} format={intText} empty="–" />
                  <td>{s.maxHour == null ? <span className="aux">–</span> : hh(s.maxHour)}</td>
                  {s.maxHour == null ? (
                    <NumCell value={null} polarity={P.required} format={intText} empty="–" />
                  ) : (
                    <TipCell value={s.maxRequired} polarity={P.required} format={intText} tone={presenceTone(s.shortBy, 'warn')} className={cx(over && 'nd-over')}
                      tip={{ title: `${GATES[g.gate]} ${hh(s.maxHour)} 권고 창구 (하루 최대)`, value: s.maxRequired, unit: '개', base: { label: '현재 창구', value: g.counters }, level: over ? 'warn' : null, estimate: true, notes: ['권고 창구가 가장 큰 시간의 값 · 부족 표시(+N)는 하루 중 최대 부족'] }}>
                      {over && <small>+{s.shortBy}</small>}
                    </TipCell>
                  )}
                  <td className="num">{g.counters}</td>
                </tr>
                <ExpandRow id={id} open={isOpen} colSpan={8}>
                  {hours.length === 0 ? <p className="empty">다음 날 수령 예상 물량이 없습니다</p> : (
                    <ul className="xp-list xp-hours">
                      {hours.map((h) => (
                        <li key={h.hour} className={cx(h.hour === s.peakHour && 'peak', h.requiredCounters > g.counters && 'short')}>
                          <b className="mono">{hh(h.hour)}</b>
                          <span className="num">{cnt(h.pickups)}건 · 창구 {h.requiredCounters}개{h.hour === s.peakHour ? ' · 가장 바쁨' : ''}{h.hour === s.maxHour ? ' · 권고 최대' : ''}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="sub">{GATES[g.gate]} 시간대별 수령 예상과 권고 창구 수 (추정) · 현재 창구 {g.counters}개. 위 표와 같은 값입니다.</p>
                </ExpandRow>
                </Fragment>
              );
            })}
          </tbody>
        </table>
        <p className="sub fc-foot">
          가장 바쁜 시간대는 수령 예상 건수가 가장 많은 시간이고, 앞 시간에서 넘어온 줄 때문에 권고 창구가 가장 큰 시간과 다를 수 있습니다. +N은 하루 중 최대 부족입니다. 요일 · 계절 차이는 반영하지 않았고, 심야 시간대는 자정을 넘겨 출발하는 편의 수요가 빠져 실제보다 적게 나올 수 있습니다.
        </p>
      </section>
    </div>
  );
}
