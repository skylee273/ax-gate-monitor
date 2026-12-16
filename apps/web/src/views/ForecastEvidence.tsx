import { GATES, type Forecast, type GateForecast } from '@ax/shared';
import { timeHm } from '../format';
import { NumCell } from '../motion/NumCell';
import { FORECAST_POLARITY as P } from '../motion/tablePolarity';
import { capacityText, horizonText } from './forecastText';

/** 건수 기댓값: 소수 첫째 자리까지 (예측 화면의 다른 건수와 같은 자릿수) */
const cnt = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 });

/** 선행시간 분포 출처 문구 */
const LEAD_SOURCE: Record<Forecast['leadSource'], string> = { history: '평시 이력 기준', default: '기본값 기준' };

/**
 * 예측 근거: 수요가 큰 편(편명 · 출발 시각 · 건수)과 계산 기준(처리량 · 목표 대기 · 선행시간 출처).
 * 값은 모두 스냅샷에서 가져오며 편명과 건수까지만 보여 준다 (빌번호 · 고객 정보 없음).
 */
export function ForecastEvidence({ f, g }: { f: Forecast; g: GateForecast }) {
  return (
    <section className="card fc-ev">
      <div className="hd">
        <span className="fc-ttl">예측 근거</span>
        <span className="sub">{GATES[g.gate]} · 왜 이 숫자인지</span>
      </div>
      <div className="fc-ev-row">
        <div className="fc-ev-col">
          <div className="hd">
            <span className="fc-ev-ttl">수요가 큰 편 <span className="chip">추정</span></span>
            <span className="sub">이미 팔린 빌 기준 · 지금 기다리는 건수 + {horizonText(g)} 수요</span>
          </div>
          {g.drivers.length === 0 ? (
            <p className="empty">수요가 큰 편이 없습니다</p>
          ) : (
            <table className="tbl fc-ev-tbl">
              <thead>
                <tr>
                  <th scope="col">편명</th>
                  <th scope="col">출발 시각</th>
                  <th scope="col">건수 <small>(추정)</small></th>
                </tr>
              </thead>
              <tbody>
                {g.drivers.map((d) => (
                  <tr key={`${d.flightNo}-${d.depTime}`}>
                    <th scope="row" className="mono">{d.flightNo}</th>
                    <td>
                      {d.delayed && <span className="chip fc-ev-delay">지연</span>}
                      {timeHm(d.depTime)}
                    </td>
                    <NumCell value={d.count} polarity={P.driverCount} format={cnt}><small>건</small></NumCell>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="fc-ev-col">
          <div className="hd">
            <span className="fc-ev-ttl">계산 기준</span>
            <span className="sub">설정값 · 설정에서 바꿀 수 있습니다</span>
          </div>
          <dl className="fc-ev-basis">
            <div>
              <dt>처리 가능량</dt>
              <dd>{capacityText(g, f.bucketMin)}</dd>
            </div>
            <div>
              <dt>대기 목표</dt>
              <dd>목표 대기 {f.targetWaitMin}분</dd>
            </div>
            <div>
              <dt>선행시간 <span className="chip">추정</span></dt>
              <dd>{LEAD_SOURCE[f.leadSource]}</dd>
            </div>
          </dl>
          <p className="sub fc-foot">예상 대기 = 대기 건수 ÷ 분당 처리량. 표의 예상 대기 칸에 마우스를 올리면 실제 숫자가 보입니다.</p>
        </div>
      </div>
    </section>
  );
}
