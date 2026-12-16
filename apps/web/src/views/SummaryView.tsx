import { Fragment, useCallback, useEffect, useState } from 'react';
import type { DailySummary, Settings, Snapshot } from '@ax/shared';
import { api } from '../api';
import { cx, timeHm } from '../format';
import { cellTone, presenceTone, toneClass } from '../motion/tone';
import { hoverClass, hoverMatch, toggleOpen } from '../motion/explore';
import { hoverHandlers, useEscapeClose, useHover } from '../motion/HoverContext';
import { ExpandButton, ExpandRow, xpId } from '../components/Expand';
import { LV } from '../theme';
import { nextDayDateText } from './forecastText';
import { useRoute } from './route';
import {
  BAND_HOURS, bandBars, bandNow, durationText, gapText, pickDay, summaryAccuracyText, summaryRows, vocMissingCell, vocMissingNote, worstNoteText, worstText,
} from './summaryText';

const num = (n: number) => n.toLocaleString('ko-KR');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Loaded = { date: string; data: DailySummary | null; error: string | null };

/**
 * 일일 요약 화면 (본사 운영 · CS가 하루를 돌아볼 때 쓴다, 인쇄 가능).
 * 수치는 서버(`GET /api/summary`)가 이력에서 집계한 값을 그대로 보여 주고 화면에서 다시 집계하지 않는다.
 * 날짜는 해시 `#/summary?d=YYYYMMDD`, 없으면 기록이 있는 가장 최근 날짜.
 */
export function SummaryView({ snap }: { snap: Snapshot }) {
  const { params, go } = useRoute();
  const [days, setDays] = useState<string[] | null>(null);
  const [daysError, setDaysError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let closed = false;
    api
      .summaryDays()
      .then((d) => !closed && setDays(d))
      .catch((e: unknown) => !closed && setDaysError(errText(e)));
    return () => {
      closed = true;
    };
  }, []);

  // 주소에 날짜가 있으면 목록을 기다리지 않고 바로 받는다
  const date = pickDay(days ?? [], params.d);

  useEffect(() => {
    if (!date) return;
    let closed = false;
    api
      .summary(date)
      .then((data) => !closed && setLoaded({ date, data, error: null }))
      .catch((e: unknown) => !closed && setLoaded({ date, data: null, error: errText(e) }));
    return () => {
      closed = true;
    };
  }, [date]);

  const current = loaded && loaded.date === date ? loaded : null;
  // 선택 상자: 기록이 있는 날짜(최근 것부터) + 주소로 직접 들어온 날짜
  const options = [...(days ?? [])].reverse();
  if (date && !options.includes(date)) options.unshift(date);

  return (
    <div className="full fc sm">
      <div className="hd">
        <div className="nd-head">
          <h2 className="view-title">일일 요약{date ? ` · ${nextDayDateText(date)}` : ''}</h2>
        </div>
        <div className="sm-ctl">
          <label className="sm-pick">
            날짜
            <select value={date ?? ''} disabled={options.length === 0} onChange={(e) => go('summary', { d: e.target.value })}>
              {options.length === 0 && <option value="">기록 없음</option>}
              {options.map((d) => (
                <option key={d} value={d}>{nextDayDateText(d)}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" disabled={!current?.data} onClick={() => window.print()}>인쇄</button>
        </div>
      </div>

      {!date ? (
        <section className="card view-ph">
          <p className="empty">
            {daysError ? `날짜 목록을 불러오지 못했습니다: ${daysError}` : days === null ? '날짜 목록을 불러오는 중…' : '아직 쌓인 기록이 없습니다. 기록은 수집이 시작된 뒤 10분 간격으로 쌓입니다.'}
          </p>
        </section>
      ) : !current ? (
        <section className="card view-ph"><p className="empty">요약을 불러오는 중…</p></section>
      ) : !current.data ? (
        <section className="card view-ph"><p className="empty">요약을 불러오지 못했습니다: {current.error}</p></section>
      ) : (
        <SummaryBody s={current.data} now={Date.parse(snap.asOf)} isToday={current.data.date === snap.today} thresholds={snap.settings.thresholds} />
      )}
    </div>
  );
}

/**
 * now: 스냅샷 기준 시각 (띠에서 지금이 어디인지 판단하는 데만 쓴다).
 * isToday: 이 요약이 서버가 판단한 오늘(스냅샷 today, 결정 #56)인가 — 공백 · 빠진 시간의 끝이 지금인지 24시인지 (결정 #51)
 * thresholds: 표의 'SLA 대비 가장 높았던' 칸 강조 경계 (지금 설정값 — 칸 색만 고르고 값은 바꾸지 않는다)
 */
function SummaryBody({ s, now, isToday, thresholds }: { s: DailySummary; now: number; isToday: boolean; thresholds: Settings['thresholds'] }) {
  const rows = summaryRows(s.clusters);
  const gap = gapText(s.gapMin, isToday);
  const vocMissing = vocMissingNote(s.totals.vocMissingHours, isToday);
  const acc = summaryAccuracyText(s.accuracy);
  const nowAt = bandNow(s.date, now, BAND_HOURS.from, BAND_HOURS.to);
  const bands = rows.map((c) => ({ c, ...bandBars(s.date, c.jamSpans, BAND_HOURS.from, BAND_HOURS.to) }));
  const anyBefore = bands.some((b) => b.before);
  const jam = LV.jam;
  const hours: number[] = [];
  for (let h = BAND_HOURS.from; h <= BAND_HOURS.to; h += 3) hours.push(h);
  const hourX = (h: number) => (h - BAND_HOURS.from) / (BAND_HOURS.to - BAND_HOURS.from);
  // 탐색 (step 8-3): 표 행 ↔ 정체 시간 띠 같은 구간 연동 강조, 행을 누르면 그 구간의 띠 · 기록 근거가 행 아래에 열림 (한 번에 하나, Esc)
  const { hover, setHover } = useHover();
  const [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  useEscapeClose(open != null, close);
  const barsOf = new Map(bands.map((b) => [b.c.id, b]));

  return (
    <>
      <p className="nd-note">
        구간 상태를 10분 간격으로 남긴 기록에서 센 값이라 시간은 10분 단위입니다.
        {nowAt !== null && ' 오늘은 아직 진행 중이라 지금까지의 기록만 들어 있습니다.'}
      </p>
      {gap && <p className="sm-gap" role="note">{gap}</p>}

      <section className="card sm-kpis">
        <div className="sm-kpi">
          <span className="l">정체가 있었던 구간</span>
          <span className="v mono" style={s.totals.jamClusters > 0 ? { color: jam.tc } : undefined}>
            {s.totals.jamClusters}<small>개</small>
          </span>
          <span className="sub">전체 {s.clusters.length}개 구간 중</span>
        </div>
        <div className="sm-kpi">
          <span className="l">총 정체 시간</span>
          <span className="v mono">{durationText(s.totals.jamMin)}</span>
          <span className="sub">구간별 정체 시간을 더한 값 (같은 시각의 정체는 구간마다 따로 셈)</span>
        </div>
        <div className="sm-kpi">
          <span className="l">VOC 합계</span>
          <span className="v mono"><small className="pre">약</small>{num(s.totals.vocTotal)}<small>건</small></span>
          <span className="sub">구간에 연결된 건수를 시마다 그 시의 마지막 기록으로 더한 근사값</span>
          {vocMissing && <span className="sub sm-miss" data-testid="sm-voc-missing">{vocMissing}</span>}
        </div>
        <div className="sm-kpi sm-acc">
          <span className="l">예측 적중</span>
          <span className="t">{acc.text}</span>
          {acc.basis && <span className="sub">{acc.basis} · 비교 구간이 적으면 값이 크게 흔들립니다</span>}
        </div>
      </section>

      <div className="fc-row sm-row">
        <section className="card">
          <span className="fc-ttl">구간별 요약</span>
          <div className="scroll-x">
            <table className="tbl sm-tbl">
              <thead>
                <tr>
                  <th scope="col">구간</th>
                  <th scope="col">주의 시간</th>
                  <th scope="col">정체 시간</th>
                  <th scope="col">SLA 대비 가장 높았던 시각 <small>평균 체류 / SLA 대비</small></th>
                  <th scope="col">VOC <small>약, 건 · 빠진 시간</small></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const w = worstText(c.worst);
                  const miss = vocMissingCell(c.vocMissingHours);
                  const id = xpId('sm', c.id);
                  const isOpen = open === c.id;
                  const band = barsOf.get(c.id);
                  return (
                    <Fragment key={c.id}>
                    <tr className={cx('xp-row hv', isOpen && 'xp-on', hoverClass(hoverMatch(hover, { cluster: c.id })))} onClick={() => setOpen((o) => toggleOpen(o, c.id))} {...hoverHandlers(setHover, { cluster: c.id })}>
                      <th scope="row"><ExpandButton open={isOpen} controls={id}>{c.name}</ExpandButton></th>
                      {/* 주의 · 정체 시간이 있는 칸, SLA 대비가 설정 경계를 넘은 칸만 색 + 굵게 */}
                      <td className={cx('num', c.warnMin === 0 ? 'sm-zero' : toneClass(presenceTone(c.warnMin, 'warn')))}>{durationText(c.warnMin)}</td>
                      <td className={cx('num', c.jamMin === 0 ? 'sm-zero' : cx('sm-jam', toneClass(presenceTone(c.jamMin, 'crit'))))}>{durationText(c.jamMin)}</td>
                      <td className={cx('num', c.worst && toneClass(cellTone(c.worst.ratio, thresholds)))}>
                        {w ? <>{w.at}<span className="sm-w">{w.dwell}분 / {w.pct}%</span></> : <span className="sm-zero">{worstNoteText(c.worstNote)}</span>}
                      </td>
                      <td className="num">{num(c.vocTotal)}{miss && <span className="sm-w sm-miss">{miss}</span>}</td>
                    </tr>
                    <ExpandRow id={id} open={isOpen} colSpan={5}>
                      <dl className="xp-dl">
                        <div><dt>주의 · 정체 시간</dt><dd className="num">{durationText(c.warnMin)} · {durationText(c.jamMin)}</dd></div>
                        <div><dt>정체 시간대 (띠)</dt><dd className="num">{!band || band.bars.length === 0 ? '없음' : band.bars.map((b) => `${b.from}~${b.to}`).join(', ')}{band?.before ? ` · ${String(BAND_HOURS.from).padStart(2, '0')}시 전에도 정체` : ''}</dd></div>
                        <div><dt>SLA 대비 가장 높았던 시각</dt><dd className="num">{w ? `${w.at} · 평균 체류 ${w.dwell}분 / SLA 대비 ${w.pct}%` : worstNoteText(c.worstNote)}</dd></div>
                        <div><dt>VOC (약)</dt><dd className="num">{num(c.vocTotal)}건{miss ? ` · ${miss}` : ''}</dd></div>
                      </dl>
                      <p className="sub">10분 간격 기록에서 센 값입니다. 오른쪽 정체 시간 띠의 같은 구간 줄과 같은 기록입니다.</p>
                    </ExpandRow>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="sub fc-foot">
            정체 시간이 긴 순입니다. 가장 높았던 시각은 정체가 아니었던 구간에도 그날의 최고값으로 나옵니다 (SLA 대비 100% 아래면 SLA 안).
            "기록 없음"은 그날 이 구간 기록이 없던 것, "체류 빌 없음"은 기록은 있으나 체류 빌이 줄곧 없던 것입니다.
            VOC의 빠진 시간은 06시부터 그 구간 기록이 없던 시간이라 0건이 아니라 알 수 없는 시간입니다.
          </p>
        </section>

        <section className="card">
          <div className="hd">
            <span className="fc-ttl">정체 시간 띠</span>
            <span className="sub nd-key">
              <i className="nd-sw" style={{ background: jam.c }} />
              정체 · {String(BAND_HOURS.from).padStart(2, '0')}~{BAND_HOURS.to}시
            </span>
          </div>
          <div className="sm-bands">
            {bands.map(({ c, bars, before }) => (
              <div className={cx('sm-band hv', hoverClass(hoverMatch(hover, { cluster: c.id })))} key={c.id} {...hoverHandlers(setHover, { cluster: c.id })}>
                <span className="nm">{c.name}{before && <sup>*</sup>}</span>
                <svg viewBox="0 0 1000 14" preserveAspectRatio="none" role="img"
                  aria-label={`${c.name} 정체 구간: ${bars.length === 0 ? '없음' : bars.map((b) => `${b.from}~${b.to}`).join(', ')}`}>
                  <rect x={0} y={0} width={(nowAt ?? 1) * 1000} height={14} fill="var(--track)" />
                  {hours.slice(1, -1).map((h) => (
                    <line key={h} x1={hourX(h) * 1000} x2={hourX(h) * 1000} y1={0} y2={14} stroke="var(--panel)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  ))}
                  {bars.map((b) => (
                    <rect key={b.from} x={b.x * 1000} y={0} width={b.w * 1000} height={14} fill={jam.c}>
                      <title>{`${c.name} 정체 ${b.from}~${b.to}`}</title>
                    </rect>
                  ))}
                </svg>
              </div>
            ))}
            <div className="sm-band sm-axis" aria-hidden="true">
              <span className="nm" />
              <div className="ax">
                {hours.map((h) => (
                  <span key={h} className="mono" style={{ left: `${hourX(h) * 100}%` }}>{String(h).padStart(2, '0')}</span>
                ))}
              </div>
            </div>
          </div>
          <p className="sub fc-foot">
            칠하지 않은 시간은 정체 기록이 없는 시간입니다 (원활 · 주의였거나 기록이 비어 있던 시간). 기록이 빈 칸을 사이에 둔 정체는 이어 그리지 않습니다.
            {anyBefore && ` * 표시 구간은 ${String(BAND_HOURS.from).padStart(2, '0')}시 전에도 정체가 있었습니다 (띠에는 없고 구간별 요약 표의 정체 시간에는 들어 있음).`}
            {nowAt !== null && ' 띠가 끊긴 뒤는 아직 오지 않은 시간입니다.'}
          </p>
        </section>
      </div>

      <section className="card sm-heads">
        <div className="hd">
          <span className="fc-ttl">그날의 헤드라인</span>
          <span className="sub">그 시각에 만들어진 인사이트 제목 (개인정보를 가린 문장)</span>
        </div>
        {s.headlines.length === 0 ? (
          <p className="empty">이 날 기록된 헤드라인이 없습니다</p>
        ) : (
          <ol>
            {s.headlines.map((h) => (
              <li key={h.at}>
                <span className="mono at">{timeHm(h.at)}</span>
                <span>{h.text}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}
