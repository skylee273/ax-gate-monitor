import { useEffect, useState } from 'react';
import { GATES, formatDbTime, type OnePackAnalysis, type OnePackRangeRow, type Snapshot } from '@ax/shared';
import { api } from '../api';
import { cx } from '../format';
import { nextDayDateText } from './forecastText';
import { barPct, bucketDiffText, bucketLabel, minText, pct, pickDate, trendRange, verdictLine, workloadLine } from './onePackText';
import { useRoute } from './route';

const num = (n: number) => n.toLocaleString('ko-KR');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 추이 표가 보여 주는 기간 (고른 날짜까지, 양끝 포함) */
const TREND_DAYS = 14;
const BATCH_LABEL = { '1': '1회 (원패킹)', '2': '2회', '3+': '3회 이상' } as const;

type Loaded = { date: string; data: OnePackAnalysis | null; error: string | null };
type Trend = { date: string; rows: OnePackRangeRow[] | null; error: string | null };

/**
 * 원패킹 분석 화면 (별도 분석 화면, 인쇄 가능한 장표). 가설 "한 번에 도착한 고객은 나뉘어 도착한 고객보다 미인도가 적다"를 보는 자료다.
 * 수치는 서버(`GET /api/onepack` · `/range`)가 준 집계를 그대로 보여 주고 화면에서 다시 계산하지 않는다. 고객번호 같은 식별자는 응답에 없다.
 * 날짜는 해시 `#/onepack?date=YYYYMMDD`(출국일), 없으면 오늘(스냅샷 시각의 KST 날짜).
 */
export function OnePackView({ snap }: { snap: Snapshot }) {
  const { params, go } = useRoute();
  const today = formatDbTime(Date.parse(snap.asOf), 8);
  const date = pickDate(params.date, today);
  const [days, setDays] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [trend, setTrend] = useState<Trend | null>(null);

  useEffect(() => {
    let closed = false;
    // 목록을 받지 못해도 화면은 쓸 수 있다 (오늘과 주소의 날짜는 고를 수 있다)
    api.onePackDays().then((d) => !closed && setDays(d)).catch(() => undefined);
    return () => {
      closed = true;
    };
  }, []);

  useEffect(() => {
    let closed = false;
    api
      .onePack(date)
      .then((data) => !closed && setLoaded({ date, data, error: null }))
      .catch((e: unknown) => !closed && setLoaded({ date, data: null, error: errText(e) }));
    const r = trendRange(date, TREND_DAYS);
    api
      .onePackRange(r.from, r.to)
      .then((rows) => !closed && setTrend({ date, rows, error: null }))
      .catch((e: unknown) => !closed && setTrend({ date, rows: null, error: errText(e) }));
    return () => {
      closed = true;
    };
  }, [date]);

  const current = loaded && loaded.date === date ? loaded : null;
  const currentTrend = trend && trend.date === date ? trend : null;
  // 선택 상자: 기록이 있는 날짜 + 오늘(첫 기록 전에는 목록에 없다) + 주소로 들어온 날짜, 최근 것부터
  const options = [...new Set([...days, today, date])].sort().reverse();

  return (
    <div className="full fc op">
      <div className="hd">
        <div className="nd-head">
          <h2 className="view-title">원패킹 분석 · {nextDayDateText(date)}</h2>
          {date === today && <span className="chip">오늘 · 진행 중</span>}
        </div>
        <div className="sm-ctl">
          <label className="sm-pick">
            출국일
            <select value={date} onChange={(e) => go('onepack', { date: e.target.value })}>
              {options.map((d) => (
                <option key={d} value={d}>{nextDayDateText(d)}{d === today ? ' · 오늘' : ''}</option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" disabled={!current?.data} onClick={() => window.print()}>인쇄</button>
        </div>
      </div>
      <p className="nd-note">
        출국일 기준 · 빌 2건 이상 고객 · 접수일시(분 단위)가 다르면 분할, 하나면 원패킹.
        {date === today
          ? ' 오늘 값은 이 화면을 연 시점의 계산이며 하루가 끝날 때까지 바뀝니다.'
          : ' 지난 날짜 값은 그날 마지막 기록(23:50 전후) 기준입니다.'}
      </p>

      {!current ? (
        <section className="card view-ph"><p className="empty">분석을 불러오는 중…</p></section>
      ) : !current.data ? (
        <section className="card view-ph">
          <p className="empty">
            분석을 불러오지 못했습니다: {current.error}
            {date === today && ' (오늘 자료에 고객번호가 있는 빌이 아직 없으면 분석할 수 없습니다. 다른 날짜를 골라 보세요.)'}
          </p>
        </section>
      ) : (
        <OnePackBody a={current.data} minSample={snap.settings.onePack.minSample} trend={currentTrend} simulated={snap.collector.mode === 'mock'} />
      )}
    </div>
  );
}

function OnePackBody({ a, minSample, trend, simulated }: { a: OnePackAnalysis; minSample: number; trend: Trend | null; simulated: boolean }) {
  const occ = a.occurrence;
  const maxHour = Math.max(0, ...occ.byHour.map((h) => h.lateBills));
  const gateMin = new Map(a.workload.byGate.map((g) => [g.gate, g.totalMin]));
  const decided = a.verdict !== 'insufficient' && a.undeliveredDiff !== null;

  return (
    <>
      {a.noKey > 0 && (
        <p className="nd-note op-nokey" role="note">
          고객 묶음을 만들지 못한 빌 {num(a.noKey)}건은 뺐습니다 (고객번호가 없거나 인도장 · 출국 시각을 모르는 빌).
          이 건수는 이 출국일만의 값이 아니라 조회 시점에 서버가 가진 빌 전체 기준입니다.
        </p>
      )}

      <section className="card op-card" data-section="occurrence">
        <div className="hd">
          <span className="fc-ttl">발생 현황</span>
          <span className="sub">물건이 한 건이라도 접수된 빌 2건 이상 고객 전체 (출국 전 고객 포함)</span>
        </div>
        <div className="op-kpis">
          <div className="sm-kpi">
            <span className="l">분할 고객 비율</span>
            <span className="v mono op-big">{pct(occ.splitRate)}</span>
            <span className="sub">분할 {num(occ.splitCustomers)}명 / 대상 {num(occ.customers)}명</span>
          </div>
          <div className="sm-kpi">
            <span className="l">다시 합친 물건 (늦은 빌)</span>
            <span className="v mono">{num(occ.lateBills)}<small>건</small></span>
            <span className="sub">그 고객의 가장 이른 접수일시보다 늦게 접수된 빌</span>
          </div>
          <div className="sm-kpi">
            <span className="l">회차 수 분포</span>
            <ul className="op-batches">
              {occ.byBatches.map((b) => (
                <li key={b.batches}><span>{BATCH_LABEL[b.batches]}</span><b className="mono">{num(b.customers)}명</b></li>
              ))}
            </ul>
          </div>
        </div>
        <div className="op-row">
          <div className="scroll-x">
            <table className="fc-tbl op-tbl">
              <thead>
                <tr>
                  <th scope="col">인도장</th>
                  <th scope="col">대상 고객</th>
                  <th scope="col">분할 고객</th>
                  <th scope="col">늦은 빌</th>
                </tr>
              </thead>
              <tbody>
                {occ.byGate.map((g) => (
                  <tr key={g.gate}>
                    <th scope="row">{GATES[g.gate]}</th>
                    <td>{num(g.customers)}</td>
                    <td>{num(g.splitCustomers)}</td>
                    <td>{num(g.lateBills)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="op-hours-wrap">
            <span className="sub">시간대별 늦은 빌 수 (접수된 시각 기준, 0~23시)</span>
            <ol className="op-hours" aria-label="시간대별 늦은 빌 수">
              {occ.byHour.map((h) => (
                <li key={h.hour} className={cx(h.lateBills === 0 && 'zero')} title={`${h.hour}시 늦은 빌 ${h.lateBills}건`}>
                  <span className="h mono">{String(h.hour).padStart(2, '0')}</span>
                  <span className="bar"><i style={{ width: `${barPct(h.lateBills, maxHour)}%` }} /></span>
                  <span className="n mono">{h.lateBills > 0 ? h.lateBills : ''}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="card op-card" data-section="compare">
        <div className="hd">
          <span className="fc-ttl">원패킹 vs 분할</span>
          <span className="sub">출국이 지난 고객만 비교 · 미인도 비율 = 빌이 한 건이라도 미인도인 고객 ÷ 고객</span>
        </div>
        <div className="scroll-x">
          <table className="fc-tbl op-tbl">
            <thead>
              <tr>
                <th scope="col">집단</th>
                <th scope="col">고객 수</th>
                <th scope="col">미인도 비율</th>
                <th scope="col">다 모인 뒤 인도까지 <small>중앙값</small></th>
                <th scope="col">다 모인 뒤 인도까지 <small>90% 값</small></th>
              </tr>
            </thead>
            <tbody>
              {([['원패킹', a.onePack], ['분할', a.split]] as const).map(([name, g]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{num(g.customers)}<small>명</small></td>
                  <td>{pct(g.undeliveredRate)}</td>
                  <td>{minText(g.handoverMedianMin)}</td>
                  <td>{minText(g.handoverP90Min)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={cx('op-verdict', !decided && 'short')} data-testid="op-verdict">{verdictLine(a, minSample)}</p>
        <p className="sub fc-foot">
          {decided
            ? '차이는 분할 − 원패킹이고 구간은 정규 근사로 낸 95% 범위(추정)입니다. 두 집단의 비율이 다른지만 말하는 상관관계이며, 분할이 미인도의 원인이라는 뜻이 아닙니다.'
            : `집단별 고객이 ${minSample}명 미만이면 비율 차이를 판정하지 않습니다. 위 표의 비율은 표본이 적어 크게 흔들릴 수 있으니 두 값을 견주어 결론을 내리지 마세요.`}
        </p>

        <span className="op-sub-ttl">빌 수가 비슷한 고객끼리</span>
        <div className="scroll-x">
          <table className="fc-tbl op-tbl">
            <thead>
              <tr>
                <th scope="col">빌 수</th>
                <th scope="col">원패킹 <small>고객</small></th>
                <th scope="col">원패킹 <small>미인도</small></th>
                <th scope="col">분할 <small>고객</small></th>
                <th scope="col">분할 <small>미인도</small></th>
                <th scope="col">차이 <small>분할 − 원패킹 (추정)</small></th>
              </tr>
            </thead>
            <tbody>
              {a.byBillCount.map((b) => {
                const d = bucketDiffText(b, minSample);
                return (
                  <tr key={b.bucket}>
                    <th scope="row">{bucketLabel(b.bucket)}</th>
                    <td>{num(b.onePack.customers)}<small>명</small></td>
                    <td>{pct(b.onePack.undeliveredRate)}</td>
                    <td>{num(b.split.customers)}<small>명</small></td>
                    <td>{pct(b.split.undeliveredRate)}</td>
                    <td className={cx(d.short && 'op-short')}>{d.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="sub fc-foot">
          빌 수별 값에는 판정이 없습니다. 원패킹 · 분할 중 한 집단이라도 {minSample}명 미만이면 차이와 구간을 숨기고 "표본 부족"으로 적습니다. 그런 줄의 미인도 비율은 참고만 하세요.
        </p>
      </section>

      <section className="card op-card" data-section="workload">
        <div className="hd">
          <span className="fc-ttl">합치기 작업량 <span className="chip">추정</span></span>
          <span className="sub">실제로 잰 작업시간이 아닙니다</span>
        </div>
        <p className="op-work" data-testid="op-workload">{workloadLine(a.workload)}</p>
        <ul className="op-gates">
          {occ.byGate.map((g) => (
            <li key={g.gate}><span>{GATES[g.gate]}</span><b className="mono">약 {gateMin.get(g.gate) ?? 0}분</b></li>
          ))}
        </ul>
        <p className="sub fc-foot">
          늦은 물건 수 × 건당 작업시간으로 낸 추정값입니다. 건당 {a.workload.minPerBill}분은 설정의 임시값이며 현장에서 확인한 값이 아닙니다.
          지난 날짜는 그날 기록할 때의 설정값으로 계산돼 있습니다.
        </p>
      </section>

      <section className="card op-card" data-section="trend">
        <div className="hd">
          <span className="fc-ttl">최근 추이</span>
          <span className="sub">고른 날짜까지 {TREND_DAYS}일 · 자료가 있는 날만</span>
        </div>
        {!trend ? (
          <p className="empty">추이를 불러오는 중…</p>
        ) : !trend.rows ? (
          <p className="empty">추이를 불러오지 못했습니다: {trend.error}</p>
        ) : trend.rows.length <= 1 ? (
          <p className="empty">자료가 쌓이면 표시됩니다 (지금은 {trend.rows.length}일치).</p>
        ) : (
          <>
            <div className="scroll-x">
              <table className="fc-tbl op-tbl">
                <thead>
                  <tr>
                    <th scope="col">출국일</th>
                    <th scope="col">분할 비율</th>
                    <th scope="col">늦은 빌</th>
                    <th scope="col">원패킹 <small>미인도 비율</small></th>
                    <th scope="col">분할 <small>미인도 비율</small></th>
                  </tr>
                </thead>
                <tbody>
                  {trend.rows.map((r) => (
                    <tr key={r.date}>
                      <th scope="row">{nextDayDateText(r.date)}</th>
                      <td>{pct(r.splitRate)}</td>
                      <td>{num(r.lateBills)}</td>
                      <td>{pct(r.onePackUndeliveredRate)}</td>
                      <td>{pct(r.splitUndeliveredRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="sub fc-foot">
              추이 표에는 날짜별 고객 수가 없어 표본이 적은 날을 가려내지 못합니다. 분할 고객이 적은 날의 미인도 비율은 크게 흔들리니 날짜끼리 견주어 결론을 내리지 마세요.
            </p>
          </>
        )}
      </section>

      <section className="card fc-notes op-notes" data-section="notes">
        <span className="fc-ttl">읽을 때 주의할 점</span>
        <ul>
          <li>상관관계이지 인과가 아닙니다. 빌이 많은 고객이나 출국 직전에 산 고객은 분할도 미인도도 많을 수 있습니다.</li>
          <li>"다 모인 뒤 인도까지" 시간은 물건이 다 모인 뒤 인도까지의 시간이며 고객 대기시간이 아닙니다 (고객이 온 시각 자료 없음).</li>
          <li>지난 날짜 값은 그날 마지막 기록(23:50 전후) 기준이라 자정 뒤의 인도 · 미인도는 빠져 있습니다.</li>
          <li>서버를 그날 다시 시작했다면 그 전에 접수된 기록이 빠져 분할이 실제보다 적게 잡힐 수 있습니다.</li>
          <li>물건이 일부만 접수된 고객은 접수된 물건만으로 원패킹 · 분할을 나눕니다. 접수일시가 1분만 달라도 분할로 셉니다.</li>
          <li>합치기 작업량은 추정이며 건당 작업시간은 설정의 임시값입니다.</li>
          {simulated && (
            <li>
              지금 자료 출처는 시뮬레이터입니다. 분할 발생은 가정값으로 만든 것이며 실제 현장 수치가 아닙니다. 시뮬레이터 자료로는 계산과 화면이 맞는지만 볼 수 있고 가설을 검증하지 못합니다.
            </li>
          )}
        </ul>
      </section>
    </>
  );
}
