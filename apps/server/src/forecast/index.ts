/**
 * 예측 묶기: 도착(arrival) · 수령 수요(pickup) · 대기열(queue) · 다음 날(nextday) 계산을 호출해 `Forecast` 하나로 만든다.
 * I/O 없는 순수 함수이고 현재 시각은 인자로만 받는다. 운항 정보 수집 · 모델 재사용 · 예외 처리는 engine.ts가 한다.
 *
 * 결과는 모두 추정값이다. 추정임과 근거는 `estimated` · `leadSource` · `flightsMissing` · `arrivalBasis` ·
 * `tomorrow.knownShare` · `caveats`로 드러낸다.
 *
 * 도착 · 수령 건수 = 진행 중인 빌(arrival · pickup) + 아직 팔리지 않은 물량(unsold, 평시 판매 속도를 당일 운항편에 나눔).
 * 도착은 두 물량이 같은 흐름 계산(arrival.ts: 단계별 평시 체류시간 분포 + 보세운송 배차)을 탄다.
 * 근거 편(`drivers`)은 이미 팔린 빌만 센다.
 *
 * 구간은 30분 경계(:00 · :30)에 맞춘다 (결정 #33): 첫 구간은 now가 속한 경계 칸이고 now 뒤 남은 부분의 수요만 담으며,
 * 대기열도 첫 구간은 남은 시간만큼만 처리한다. 범위 끝 = 경계 + 180분.
 *
 * 지금 대기(결정 #24): `counterQueueNow`(창구 앞 줄, 물건이 접수된 빌) + `waitingGoodsNow`(물건 기다리는 고객) = `backlogNow`.
 * 대기열의 시작 잔량은 창구 앞 줄만 쓴다.
 *
 * 한계 (caveats에도 적는다):
 * - 대기열은 고객이 오면 창구 처리량만큼 바로 인도한다고 본다. 물건이 아직 도착하지 않아 인도하지 못하는 경우는
 *   반영하지 않는다 (도착 예측 `arrivals`는 참고용으로 나란히 낼 뿐 대기열 계산에 넣지 않는다).
 * - 지금 물건을 기다리는 고객은 대기열 시작 잔량에 넣지 않고, 물건이 도착한 뒤 줄에 다시 들어오는 것도 계산하지 않는다.
 * - `requiredCounters`는 현재 창구 수로 넘어온 잔량 기준이라 구간마다 독립된 값이다 ("그 구간부터 늘렸을 때").
 */
import {
  GATES, GATE_CLUSTER, formatDbTime, kstDayStart, toIsoKst,
  type FlightRow, type Forecast, type ForecastBucket, type GateCode, type GateForecast, type Level, type Settings,
} from '@ax/shared';
import { BillStore } from '../store.js';
import { bucketFloor } from './accuracy.js';
import { buildRemainingModel, forecastArrivals, type RemainingModel } from './arrival.js';
import { buildFlightLoadModel, forecastNextDay, type FlightLoadModel } from './nextday.js';
import { buildLeadModel, forecastPickups, type LeadModel } from './pickup.js';
import { simulateQueue } from './queue.js';
import { buildSalesModel, forecastUnsold, type SalesModel } from './unsold.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const round1 = (v: number) => Math.round(v * 10) / 10;
/** 당일 예측 구간 너비 · 범위(분) */
export const FORECAST_BUCKET_MIN = 30;
export const FORECAST_HORIZON_MIN = 180;

/** 당일 예측의 첫 구간 시작: now가 속한 30분 경계 (결정 #33) */
export const forecastStart = (now: number) => bucketFloor(now, FORECAST_BUCKET_MIN);

/** 평시 이력에서 만들어 두고 재사용하는 모델 */
export interface ForecastModels {
  remaining: RemainingModel;
  lead: LeadModel;
  load: FlightLoadModel;
  /** 평시 판매 속도 · 종류 비율 · 편별 판매 시점 (아직 팔리지 않은 물량 추정용). 평시 스토어나 평시 운항편이 없으면 빈 모델 */
  sales: SalesModel;
}

export interface ForecastInput {
  /** 현재 스토어 */
  store: BillStore;
  /** 평시 스토어. 없으면 null */
  baseline: BillStore | null;
  /** 당일 운항편. 한 번도 받지 못했으면 null (헤더의 출국 시각만 쓴다) */
  flightsToday: FlightRow[] | null;
  /** 다음 날 운항편. 받지 못했으면 null (다음 날 예측을 내지 않는다) */
  flightsTomorrow: FlightRow[] | null;
  /** 평시 스토어와 같은 날의 운항편 (편당 평시 물량 계산용). `models`를 주면 쓰지 않는다 */
  baselineFlights: FlightRow[] | null;
  settings: Settings;
  /** 현재 시각 (epoch ms) */
  now: number;
  /** 미리 만든 모델. 없으면 이 호출 안에서 `buildForecastModels`로 만든다 */
  models?: ForecastModels;
}

/** 대기시간 등급: 목표 이하 ok · 목표의 2배 이하 warn · 그보다 크면 jam */
export function waitLevel(waitMin: number, targetWaitMin: number): Level {
  if (waitMin <= targetWaitMin) return 'ok';
  return waitMin <= targetWaitMin * 2 ? 'warn' : 'jam';
}

/**
 * 예측에 쓰는 모델을 만든다.
 * - 평시 스토어가 있으면: 처리시간(중앙값 · 같은 시각대 표본 · 배차) · 선행시간 분포는 평시 스토어 전체에서,
 *   편당 물량은 평시 스토어 + 평시 운항편에서 만든다 (평시 운항편이 없으면 현재 스토어 + 당일 운항편).
 * - 평시 스토어가 없으면: 처리시간 · 편당 물량은 현재 스토어(now까지 끝난 구간)에서 만들고,
 *   선행시간은 설정 기본값을 쓴다 (`lead.source = 'default'`). 정체가 있을 수 있는 당일 이력으로는 선행시간을 구하지 않는다.
 *   판매 패턴(`sales`)도 만들지 않는다 — 아직 팔리지 않은 물량은 예측에 넣지 못한다. 평시 스토어가 있어도 평시 운항편이 없으면 마찬가지다
 *   (판매를 편 단위로 나누려면 평시 편 수가 필요하다).
 */
export function buildForecastModels(inp: {
  store: BillStore;
  baseline: BillStore | null;
  baselineFlights: FlightRow[] | null;
  flightsToday: FlightRow[] | null;
  settings: Pick<Settings, 'pickupLead' | 'gates'>;
  now: number;
}): ForecastModels {
  const { baseline } = inp;
  return {
    remaining: baseline ? buildRemainingModel(baseline, -Infinity, Infinity) : buildRemainingModel(inp.store, -Infinity, inp.now),
    lead: buildLeadModel(baseline, inp.settings.pickupLead, inp.settings.gates),
    load: baseline && inp.baselineFlights
      ? buildFlightLoadModel(baseline, inp.baselineFlights)
      : buildFlightLoadModel(inp.store, inp.flightsToday ?? []),
    sales: baseline && inp.baselineFlights ? buildSalesModel(baseline, inp.baselineFlights) : buildSalesModel(new BillStore(), []),
  };
}

export function buildForecast(inp: ForecastInput): Forecast {
  const { store, settings, now } = inp;
  const models = inp.models ?? buildForecastModels(inp);
  const startAt = forecastStart(now);
  const opts = { horizonMin: FORECAST_HORIZON_MIN, bucketMin: FORECAST_BUCKET_MIN, startAt };
  /** 첫 구간 중 now 뒤 남은 분 (대기열의 첫 구간 처리량) */
  const firstBucketMin = FORECAST_BUCKET_MIN - (now - startAt) / MIN;

  const pickups = forecastPickups(store, inp.flightsToday ?? [], models.lead, now, { ...opts, gates: settings.gates });
  // 아직 팔리지 않은 물량: 운항 정보와 평시 판매 패턴이 있어야 낼 수 있다.
  // 예측 범위가 자정을 넘으면 다음 날 운항편(새벽 편)에 팔릴 물량도 넣는다 (결정 #32). 편 사이 배분은 평시 판매→출발 간격이 정한다
  const crossesMidnight = startAt + FORECAST_HORIZON_MIN * MIN > kstDayStart(now) + DAY;
  const unsoldFlights = inp.flightsToday && crossesMidnight && inp.flightsTomorrow
    ? [...inp.flightsToday, ...inp.flightsTomorrow]
    : inp.flightsToday;
  const unsold = unsoldFlights && models.sales.sampled > 0
    ? forecastUnsold({ store, flights: unsoldFlights, load: models.load, sales: models.sales, lead: models.lead, now, ...opts })
    : null;
  // 도착: 진행 중인 빌 + 아직 팔리지 않은 물량이 같은 흐름(단계별 평시 체류시간, 보세운송 배차)을 탄다.
  // 평시 표본이 없는 단계의 대체값은 설정 SLA (결정 #35)
  const arrivals = forecastArrivals(store, models.remaining, now, { ...opts, inflow: unsold?.inflow, sla: settings.sla });
  const tomorrowDate = formatDbTime(kstDayStart(now) + DAY, 8);
  const nextDay = inp.flightsTomorrow
    ? forecastNextDay({ date: tomorrowDate, flights: inp.flightsTomorrow, load: models.load, lead: models.lead, store, settings })
    : null;

  const gates: GateForecast[] = (Object.keys(GATES) as GateCode[]).map((gate) => {
    const { counters, perCounterPerHour } = settings.gates[gate];
    const queue = simulateQueue({
      // 시작 잔량은 창구 앞 줄만 (물건 기다리는 고객은 아직 인도할 수 없다 — 결정 #24)
      backlog: pickups.counterQueue[gate],
      demand: pickups.buckets[gate].map((v, i) => round1(v + (unsold?.pickups[gate][i] ?? 0))),
      counters, perCounterPerHour,
      bucketMin: FORECAST_BUCKET_MIN, firstBucketMin, targetWaitMin: settings.targetWaitMin,
    });
    const today: ForecastBucket[] = queue.map((q, i) => ({
      start: toIsoKst(startAt + i * FORECAST_BUCKET_MIN * MIN),
      arrivals: arrivals.buckets[gate][i] ?? 0,
      pickups: q.demand,
      backlog: q.backlogEnd,
      waitMin: q.waitMin,
      requiredCounters: q.requiredCounters,
      level: waitLevel(q.waitMin, settings.targetWaitMin),
    }));
    let peak: GateForecast['peak'] = null;
    if (today.some((b) => b.level !== 'ok')) {
      const top = today.reduce((a, b) => (b.waitMin > a.waitMin ? b : a));
      peak = { start: top.start, waitMin: top.waitMin, requiredCounters: top.requiredCounters, level: top.level };
    }
    return {
      gate, clusterId: GATE_CLUSTER[gate], counters, perCounterPerHour,
      backlogNow: pickups.backlog[gate],
      counterQueueNow: pickups.counterQueue[gate],
      waitingGoodsNow: pickups.waitingGoods[gate],
      today, peak,
      drivers: pickups.drivers[gate].map((d) => ({ flightNo: d.flightNo, depTime: toIsoKst(d.depTime), delayed: d.delayed, count: d.count })),
      tomorrow: nextDay ? nextDay.gates[gate].map((h) => ({ hour: h.hour, pickups: h.pickups, requiredCounters: h.requiredCounters, waitMin: h.waitMin })) : [],
    };
  });

  const flightsMissing = inp.flightsToday === null;
  const caveats = [
    '모든 건수 · 대기시간 · 필요 창구 수는 추정값이다',
    '구간은 30분 경계에 맞춘다 — 첫 구간은 지금 시각 뒤 남은 부분만 센다',
    '지금 대기는 창구 앞 줄(물건이 인도장에 접수된 빌)과 물건 기다리는 고객(아직 미접수)으로 나누어 추정한다. 창구 앞 줄은 줄 대기시간 안에 왔다고 볼 고객만 센다',
    '대기시간은 지금 창구 앞 줄에서 시작하고, 앞으로 오는 고객은 물건이 이미 도착해 있다고 보고 계산한다 (지금 물건 기다리는 고객 · 물건 미도착으로 인도하지 못하는 경우는 반영하지 않음)',
    '필요 창구 수는 그 구간부터 늘렸을 때 기준이다 (구간마다 독립된 값)',
  ];
  caveats.push('도착 건수는 평시 같은 시각대의 단계별 처리시간 분포로 구간에 나눈 기댓값이다 (소수일 수 있음). 지금부터 시작되는 정체는 반영하지 못한다');
  caveats.push(unsold
    ? `도착 · 수령 건수에는 아직 팔리지 않은 물량이 들어 있다 (평시 같은 시각대 판매 속도를 ${unsoldFlights !== inp.flightsToday ? '당일 · 다음 날 새벽' : '당일'} 운항편에 나누어 추정)`
    : '아직 팔리지 않은 물량은 넣지 못함 (평시 이력 또는 운항 정보 없음) — 뒤쪽 구간이 실제보다 적게 나올 수 있다');
  if (crossesMidnight && unsold && !inp.flightsTomorrow) caveats.push('다음 날 운항 정보가 없어 자정 뒤 새벽 편에 팔릴 물량은 넣지 못함');
  if (models.lead.source === 'default') caveats.push('선행시간은 기본값 기준');
  if (flightsMissing) caveats.push('운항 변경 정보 없음 — 판매 시 출국 시각 기준');
  if (!nextDay) caveats.push('다음 날 운항 정보를 받지 못해 다음 날 예측 없음');
  const dispatches = Object.values(arrivals.dispatch);
  if (dispatches.length) caveats.push('통물 → 인도장 보세운송 도착은 인도장 도착 묶음에서 추정한 배차 간격 · 적재량으로 계산 (배차 시각표를 받은 것이 아님)');
  for (const d of dispatches) {
    if (d.intervalSource === 'today') caveats.push(`보세운송 배차 간격이 평시와 달라 당일 최근 간격(약 ${Math.round(d.intervalMin)}분)이 이어진다고 보고 계산`);
  }
  if (arrivals.throttled.length) {
    const cap = dispatches.filter((d) => d.full).map((d) => `${d.capacity}건`).join(' · ');
    caveats.push(`운송이 밀린 인도장(${arrivals.throttled.map((g) => GATES[g]).join(' · ')})의 도착은 직전 차의 적재량(${cap})이 한도로 이어진다고 보고 계산`);
  }
  if (arrivals.unknownGate > 0) caveats.push('인도장을 모르는 빌은 도착 예측에서 제외');
  if (arrivals.fallbackUsed > 0) caveats.push('평시 처리시간이 없는 처리상태는 설정의 구간 SLA로 계산');

  return {
    generatedAt: toIsoKst(now),
    estimated: true,
    bucketMin: FORECAST_BUCKET_MIN,
    horizonMin: FORECAST_HORIZON_MIN,
    targetWaitMin: settings.targetWaitMin,
    leadSource: models.lead.source,
    tomorrow: nextDay ? { date: nextDay.date, knownShare: nextDay.knownShare } : null,
    flightsMissing,
    arrivalBasis: { unknownGate: arrivals.unknownGate, fallbackUsed: arrivals.fallbackUsed },
    caveats,
    gates,
    // 정확도는 이력 파일에서 구하므로 여기서(순수 계산)는 비워 두고 engine.ts가 채운다
    accuracy: null,
  };
}
