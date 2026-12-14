import { Fragment } from 'react';
import { GATES, type Snapshot } from '@ax/shared';
import { cx, timeHm } from '../format';
import { LV } from '../theme';
import { counterGap, knownShareText, nextDayDateText, nextDayRows, nextDaySummary } from './forecastText';

/** 건수 기댓값: 소수 첫째 자리까지 (인도장 예측 화면과 같은 규칙) */
const cnt = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
const hh = (h: number) => `${String(h).padStart(2, '0')}시`;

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
  const share = knownShareText(f.tomorrow.knownShare);
  const rows = nextDayRows(f.gates);
  const warn = LV.warn;
  return (
    <div className="full fc nd">
      <div className="hd">
        <div className="nd-head">
          <h2 className="view-title">다음 날 계획 · {nextDayDateText(f.tomorrow.date)}</h2>
          <span className="nd-share mono">{share.label}</span>
          <span className="chip">추정</span>
        </div>
        <button type="button" className="btn nd-print" onClick={() => window.print()}>인쇄</button>
      </div>
      <p className="nd-note">
        {share.note} {timeHm(f.generatedAt)} 기준 · 목표 대기 {f.targetWaitMin}분 · 건수와 권고 창구 수는 모두 추정값입니다.
      </p>

      <section className="card nd-card">
        <div className="hd">
          <span className="fc-ttl">시간대별 수령 예상과 권고 창구 수 <span className="chip">추정</span></span>
          <span className="sub nd-key">
            <i className="nd-sw" style={{ background: warn.bg }} />
            <b>굵게 +N</b> = 권고 창구 수가 현재 설정 창구 수보다 큼
          </span>
        </div>
        {rows.length === 0 ? (
          <p className="empty">다음 날 수령 예상 물량이 없습니다</p>
        ) : (
          <div className="scroll-x">
            <table className="fc-tbl nd-tbl">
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
                {rows.map((r) => (
                  <tr key={r.hour}>
                    <th scope="row" className="mono">{hh(r.hour)}</th>
                    {f.gates.map((g) => {
                      const c = r.cells[g.gate];
                      const gap = counterGap(c.required, g.counters);
                      return (
                        <Fragment key={g.gate}>
                          <td>{cnt(c.pickups)}</td>
                          <td className={cx(c.over && 'nd-over')} style={c.over ? { background: warn.bg, color: warn.tc } : undefined}>
                            {c.required}
                            {gap && <small>{gap}</small>}
                          </td>
                        </Fragment>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card nd-card">
        <span className="fc-ttl">인도장별 하루 요약 <span className="chip">추정</span></span>
        <table className="fc-tbl nd-sum">
          <thead>
            <tr>
              <th scope="col">인도장</th>
              <th scope="col">하루 합계 <small>건</small></th>
              <th scope="col">가장 바쁜 시간대</th>
              <th scope="col">그때 수령 예상 <small>건</small></th>
              <th scope="col">그때 권고 창구 <small>개</small></th>
              <th scope="col">현재 창구 <small>개</small></th>
            </tr>
          </thead>
          <tbody>
            {f.gates.map((g) => {
              const s = nextDaySummary(g);
              const peak = s.peakHour == null ? null : g.tomorrow.find((h) => h.hour === s.peakHour);
              const over = s.peakRequired > g.counters;
              return (
                <tr key={g.gate}>
                  <th scope="row">{GATES[g.gate]}</th>
                  <td>{cnt(s.total)}</td>
                  <td>{s.peakHour == null ? '–' : hh(s.peakHour)}</td>
                  <td>{peak ? cnt(peak.pickups) : '–'}</td>
                  <td className={cx(over && 'nd-over')} style={over ? { background: warn.bg, color: warn.tc } : undefined}>
                    {s.peakHour == null ? '–' : s.peakRequired}
                    {over && <small>{counterGap(s.peakRequired, g.counters)}</small>}
                  </td>
                  <td>{g.counters}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="sub fc-foot">
          가장 바쁜 시간대는 수령 예상 건수가 가장 많은 시간입니다. 요일 · 계절 차이는 반영하지 않았고, 심야 시간대는 자정을 넘겨 출발하는 편의 수요가 빠져 실제보다 적게 나올 수 있습니다.
        </p>
      </section>
    </div>
  );
}
