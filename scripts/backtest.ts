/**
 * 예측 정확도 검증: 시뮬레이터의 정답(`SimResult.truth`)과 예측(`buildForecast`)을 비교해 오차를 보고한다.
 *
 *   npm run backtest                  # 표 출력 (기본 시드 = 날짜 시드). 통과 / 실패 판정은 이것으로만 한다
 *   npm run backtest -- --json        # 같은 내용을 JSON으로
 *   npm run backtest -- --components  # 도착을 기준 시각의 상태별(운송 대기 · 그 앞 단계 · 아직 안 팔림)로 나눈 오차
 *   npm run backtest -- --seeds 20    # 같은 시나리오 · 다른 시드 20개의 평균 ± 표준편차, 성분별 오차, 잡음 바닥, 다른 단위 참고값
 *
 * - 서버 · HTTP 없이 함수를 직접 부른다. 정체 시나리오가 있는 하루(검증 대상)와 평시 하루(기준선)를 만든다.
 * - 기준 시각마다 그 시각까지의 이벤트 · 그때까지 등장한 빌의 헤더 · 그 시각의 운항 정보만 예측에 넣는다.
 *   정답(truth)은 비교에만 쓰고 예측 입력으로 쓰지 않는다.
 * - 오차 지표: 인도장 4곳 · 구간 6개를 합친 WAPE = Σ|예측 − 실제| ÷ Σ실제. 도착(물건)과 수령(고객)을 따로 낸다.
 * - 전체 WAPE가 도착 20% 또는 수령 20%를 넘으면 종료 코드 1. (`--seeds`를 주어도 판정은 기본 시드 결과로만 한다)
 * - 기준 시각 네 개는 하루 · 시드 하나뿐이라, 모델을 고칠 때는 여러 시드 평균으로 판단한다 (기본 시드에만 맞추지 않기 위해).
 */
import { pathToFileURL } from 'node:url';
import { DEFAULT_SETTINGS, GATES, kstDayStart, toIsoKst, type GateCode } from '@ax/shared';
import { flightsAsOf, simulateDay } from '../apps/mock-gateway/src/sim.js';
import { BillStore } from '../apps/server/src/store.js';
import { forecastArrivals } from '../apps/server/src/forecast/arrival.js';
import { buildForecast, buildForecastModels, FORECAST_BUCKET_MIN, FORECAST_HORIZON_MIN, forecastStart } from '../apps/server/src/forecast/index.js';
import { forecastUnsold } from '../apps/server/src/forecast/unsold.js';

const MIN = 60_000;
/** 기준 시각 (KST, 당일) */
export const BACKTEST_TIMES = ['11:00', '13:00', '15:20', '17:00'] as const;
/** 전체 WAPE 허용 한계 (도착 · 수령 각각). 인터뷰에서 정한 완료 기준 */
export const BACKTEST_LIMIT = 0.2;
/** 날짜를 주지 않았을 때 쓰는 시뮬레이션 날짜. 시뮬레이터 시드가 날짜에서 나오므로 고정해야 결과가 재현된다 */
export const BACKTEST_DATE = '2026-12-14';
/** 평시 하루의 시드 (mock-gateway main.ts와 같은 값) */
const NORMAL_SEED = 7_777_777;

/** WAPE = Σ|예측 − 실제| ÷ Σ실제. 실제 합이 0이면 null */
export function wape(forecast: number[], actual: number[]): number | null {
  if (forecast.length !== actual.length) throw new Error(`길이가 다릅니다: 예측 ${forecast.length} · 실제 ${actual.length}`);
  let err = 0, total = 0;
  for (let i = 0; i < actual.length; i++) {
    err += Math.abs(forecast[i] - actual[i]);
    total += actual[i];
  }
  return total > 0 ? err / total : null;
}

/** 시각 목록을 구간별 건수로 센다. 구간 i = [from + i·bucketMin, +bucketMin), 범위 밖은 버린다 */
export function countByBucket(times: number[], from: number, bucketMin: number, n: number): number[] {
  const out = new Array<number>(n).fill(0);
  for (const t of times) {
    const i = Math.floor((t - from) / (bucketMin * MIN));
    if (i >= 0 && i < n) out[i]++;
  }
  return out;
}

/** 인도장 하나 · 구간 하나의 예측(추정)과 실제 */
export interface BacktestCell {
  gate: GateCode;
  /** 구간 시작 (ISO, KST) */
  start: string;
  arrivalForecast: number;
  arrivalActual: number;
  pickupForecast: number;
  pickupActual: number;
  /** 도착을 기준 시각의 상태별로 나눈 값 (예측은 반올림 전 기댓값) */
  arrivalParts: Record<ArrivalPart, { forecast: number; actual: number }>;
}

/**
 * 도착 성분: 기준 시각에 빌이 어디 있었는가.
 * transit = 운송 대기 · 운송 중(P12, 차 출발은 이력에 없어 둘을 가를 수 없다), upstream = 그 앞 단계, unsold = 아직 팔리지 않음
 */
export type ArrivalPart = 'transit' | 'upstream' | 'unsold';
export const ARRIVAL_PARTS: readonly ArrivalPart[] = ['transit', 'upstream', 'unsold'];
/** 통물 → 인도장 운송 대기(P12)의 빌상태 / 상품위치 */
const TRANSIT_COMBO = '02/23';

export interface BacktestSums {
  /** 물건 도착 WAPE (0~1). 실제 합이 0이면 null */
  arrivalWape: number | null;
  /** 고객 수령 수요 WAPE (0~1) */
  pickupWape: number | null;
  arrivalActual: number;
  arrivalForecast: number;
  pickupActual: number;
  pickupForecast: number;
}

export interface BacktestRow extends BacktestSums {
  /** 기준 시각 HH:MM */
  time: string;
  cells: BacktestCell[];
}

export interface BacktestReport {
  /** 시뮬레이션 날짜 (ISO, KST 0시) */
  date: string;
  bucketMin: number;
  horizonMin: number;
  /** 허용 한계 (0.2) */
  limit: number;
  rows: BacktestRow[];
  total: BacktestSums;
  /** 전체 WAPE가 도착 · 수령 모두 한계 이하 */
  pass: boolean;
}

function sums(cells: BacktestCell[]): BacktestSums {
  const col = (k: 'arrivalForecast' | 'arrivalActual' | 'pickupForecast' | 'pickupActual') => cells.map((c) => c[k]);
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  return {
    arrivalWape: wape(col('arrivalForecast'), col('arrivalActual')),
    pickupWape: wape(col('pickupForecast'), col('pickupActual')),
    arrivalActual: sum(col('arrivalActual')),
    arrivalForecast: sum(col('arrivalForecast')),
    pickupActual: sum(col('pickupActual')),
    pickupForecast: sum(col('pickupForecast')),
  };
}

/** 도착 · 수령 어느 한쪽이라도 한계를 넘으면(또는 계산할 수 없으면) true */
export function overLimit(total: BacktestSums, limit = BACKTEST_LIMIT): boolean {
  const over = (v: number | null) => v === null || v > limit;
  return over(total.arrivalWape) || over(total.pickupWape);
}

/**
 * 하루치 검증. dayMs = 시뮬레이션 날짜 안의 아무 시각(epoch ms).
 * 순수 계산이다 (난수는 날짜 시드, 현재 시각을 읽지 않는다).
 */
export function runBacktest(opts: { dayMs: number; times?: readonly string[]; /** 당일 시뮬레이션 시드. 생략하면 날짜 시드 */ seed?: number }): BacktestReport {
  const day0 = kstDayStart(opts.dayMs);
  const times = opts.times ?? BACKTEST_TIMES;
  // mock-gateway main.ts와 같은 구성: 정체 시나리오가 있는 당일, 시나리오 없는 평시 하루(다른 시드)
  const live = simulateDay(day0, opts.seed === undefined ? {} : { seed: opts.seed });
  const normal = simulateDay(day0, { scenarios: [], seed: NORMAL_SEED });

  const baseline = new BillStore();
  for (const e of normal.events) baseline.apply(e.row);
  for (const no of baseline.pendingHeaders()) baseline.applyHeader(normal.headers.get(no)!);
  // 평시 운항편은 Gateway(profile=normal)가 주는 대로 지연 없는 스케줄
  const baselineFlights = flightsAsOf(normal.flights, day0, { noDelay: true });

  const gates = Object.keys(GATES) as GateCode[];
  const n = Math.ceil(FORECAST_HORIZON_MIN / FORECAST_BUCKET_MIN);
  // 빌별 이력 (정답 쪽 성분 분류용): 첫 이력 시각과 시각순 (시각, 빌상태/상품위치)
  const history = new Map<string, { t: number; combo: string }[]>();
  for (const e of live.events) {
    const h = history.get(e.row.BILL_NO);
    const item = { t: e.t, combo: `${e.row.BILL_PROC_CLS_CD}/${e.row.GOOS_LOC_CLS_CD}` };
    if (h) h.push(item);
    else history.set(e.row.BILL_NO, [item]);
  }
  const partAt = (billNo: string, now: number): ArrivalPart => {
    let last: string | null = null;
    for (const h of history.get(billNo) ?? []) if (h.t <= now) last = h.combo;
    return last === null ? 'unsold' : last === TRANSIT_COMBO ? 'transit' : 'upstream';
  };
  const rows: BacktestRow[] = times.map((time) => {
    const now = day0 + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))) * MIN;
    // 그 시각까지 Gateway로 받을 수 있는 것만: 이벤트, 그때까지 등장한 빌의 헤더, 그 시각의 운항 정보
    const store = new BillStore();
    for (const e of live.events) if (e.t <= now) store.apply(e.row);
    for (const no of store.pendingHeaders()) store.applyHeader(live.headers.get(no)!);
    const flightsToday = flightsAsOf(live.flights, now);
    const models = buildForecastModels({ store, baseline, baselineFlights, flightsToday, settings: DEFAULT_SETTINGS, now });
    const forecast = buildForecast({
      store, baseline, flightsToday, flightsTomorrow: null, baselineFlights, settings: DEFAULT_SETTINGS, now, models,
    });

    // 성분별 예측: buildForecast와 같은 입력으로 도착 계산만 다시 해서 나눈 값을 얻는다
    // 예측 구간은 now가 속한 30분 경계부터다 (결정 #33). 실제도 같은 구간으로 세되, 첫 구간은 now 뒤만 센다
    const start = forecastStart(now);
    const span = { horizonMin: FORECAST_HORIZON_MIN, bucketMin: FORECAST_BUCKET_MIN, startAt: start };
    const unsold = forecastUnsold({ store, flights: flightsToday, load: models.load, sales: models.sales, lead: models.lead, now, ...span });
    const parts = forecastArrivals(store, models.remaining, now, { ...span, inflow: unsold.inflow, sla: DEFAULT_SETTINGS.sla }).parts;
    const count = (times: number[]) => countByBucket(times.filter((t) => t >= now), start, FORECAST_BUCKET_MIN, n);
    const partForecast: Record<ArrivalPart, Record<GateCode, number[]>> = { transit: parts.transit, upstream: parts.upstream, unsold: parts.inflow };

    const cells: BacktestCell[] = [];
    for (const gate of gates) {
      const today = forecast.gates.find((g) => g.gate === gate)!.today;
      const arrived = live.truth.goodsArrivals.filter((a) => a.gate === gate);
      const goods = count(arrived.map((a) => a.t));
      const partActual = Object.fromEntries(ARRIVAL_PARTS.map((p) =>
        [p, count(arrived.filter((a) => partAt(a.billNo, now) === p).map((a) => a.t))])) as Record<ArrivalPart, number[]>;
      const customers = count(live.truth.customerArrivals.filter((a) => a.gate === gate).map((a) => a.t));
      for (let i = 0; i < n; i++) {
        cells.push({
          gate, start: toIsoKst(start + i * FORECAST_BUCKET_MIN * MIN),
          arrivalForecast: today[i].arrivals, arrivalActual: goods[i],
          pickupForecast: today[i].pickups, pickupActual: customers[i],
          arrivalParts: Object.fromEntries(ARRIVAL_PARTS.map((p) =>
            [p, { forecast: partForecast[p][gate][i], actual: partActual[p][i] }])) as BacktestCell['arrivalParts'],
        });
      }
    }
    return { time, cells, ...sums(cells) };
  });

  const total = sums(rows.flatMap((r) => r.cells));
  return {
    date: toIsoKst(day0), bucketMin: FORECAST_BUCKET_MIN, horizonMin: FORECAST_HORIZON_MIN,
    limit: BACKTEST_LIMIT, rows, total, pass: !overLimit(total),
  };
}

const pct = (v: number | null) => (v === null ? '-' : `${(v * 100).toFixed(1)}%`);
const num = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** 기준 시각 × (도착 WAPE · 수령 WAPE · 실제 합 · 예측 합) 표. 마지막 줄이 전체 */
export function formatTable(report: BacktestReport): string {
  const head = ['기준 시각', '도착 WAPE', '도착 실제', '도착 예측(추정)', '수령 WAPE', '수령 실제', '수령 예측(추정)'];
  const line = (label: string, s: BacktestSums) =>
    [label, pct(s.arrivalWape), num(s.arrivalActual), num(s.arrivalForecast), pct(s.pickupWape), num(s.pickupActual), num(s.pickupForecast)];
  const body = [...report.rows.map((r) => line(r.time, r)), line('전체', report.total)];
  // 한글은 두 칸 너비로 보고 맞춘다
  const width = (s: string) => [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);
  const w = head.map((h, i) => Math.max(width(h), ...body.map((r) => width(r[i]))));
  const fmt = (r: string[]) => r.map((c, i) => (i === 0 ? c + ' '.repeat(w[i] - width(c)) : ' '.repeat(w[i] - width(c)) + c)).join('  ').trimEnd();
  return [
    `예측 검증 ${report.date.slice(0, 10)} · 이후 ${report.horizonMin}분 · ${report.bucketMin}분 구간 · 인도장 4곳 합산 · WAPE = Σ|예측 − 실제| ÷ Σ실제`,
    fmt(head),
    ...body.map(fmt),
  ].join('\n');
}

/* ───────── 성분별 오차 ───────── */

export interface PartError {
  part: ArrivalPart;
  actual: number;
  forecast: number;
  /** Σ|성분 예측 − 성분 실제| ÷ Σ(도착 실제 전체). 성분끼리 오차가 상쇄될 수 있어 합이 전체 WAPE와 같지는 않다 */
  contribution: number | null;
}

/** 도착 오차를 성분별로 나눈다 */
export function partErrors(cells: BacktestCell[]): PartError[] {
  const total = cells.reduce((a, c) => a + c.arrivalActual, 0);
  return ARRIVAL_PARTS.map((part) => {
    let actual = 0, forecast = 0, err = 0;
    for (const c of cells) {
      actual += c.arrivalParts[part].actual;
      forecast += c.arrivalParts[part].forecast;
      err += Math.abs(c.arrivalParts[part].forecast - c.arrivalParts[part].actual);
    }
    return { part, actual, forecast, contribution: total > 0 ? err / total : null };
  });
}

const PART_LABEL: Record<ArrivalPart, string> = { transit: '운송 대기 · 운송 중', upstream: '그 앞 단계', unsold: '아직 안 팔림' };

export function formatParts(parts: PartError[]): string {
  return ['도착 성분별 (기준 시각의 상태) — 실제 · 예측(추정) · 오차 기여(Σ|예측 − 실제| ÷ 도착 실제 전체)',
    ...parts.map((p) => `  ${PART_LABEL[p.part]}: 실제 ${num(Math.round(p.actual * 10) / 10)} · 예측 ${p.forecast.toFixed(1)} · 기여 ${pct(p.contribution)}p`),
  ].join('\n');
}

/* ───────── 여러 시드 · 다른 단위 · 잡음 바닥 ───────── */

/** 비교 단위: 구간 너비(분)와 인도장을 따로 볼지 합칠지 */
export interface Unit { bucketMin: number; byGate: boolean }
export const UNITS: readonly Unit[] = [
  { bucketMin: 30, byGate: true }, // 완료 기준의 단위
  { bucketMin: 60, byGate: true },
  { bucketMin: 30, byGate: false },
  { bucketMin: 60, byGate: false },
];
export const unitLabel = (u: Unit) => `${u.bucketMin}분 × ${u.byGate ? '인도장 4곳' : '인도장 합산'}`;

/**
 * 한 기준 시각의 구간(인도장 × 30분)을 더 큰 단위로 합친다. 구간은 start 순, 60분이면 앞에서부터 두 개씩.
 * 결과 순서는 시드가 달라도 같다 (인도장 순 → 시간 순).
 */
export function aggregateCells(cells: BacktestCell[], unit: Unit, k: 'arrival' | 'pickup'): { forecast: number[]; actual: number[] } {
  const group = Math.max(1, Math.round(unit.bucketMin / FORECAST_BUCKET_MIN));
  const f = new Map<string, number>(), a = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const c of cells) {
    const i = seen.get(c.gate) ?? 0;
    seen.set(c.gate, i + 1);
    const key = `${unit.byGate ? c.gate : '*'}|${Math.floor(i / group)}`;
    f.set(key, (f.get(key) ?? 0) + (k === 'arrival' ? c.arrivalForecast : c.pickupForecast));
    a.set(key, (a.get(key) ?? 0) + (k === 'arrival' ? c.arrivalActual : c.pickupActual));
  }
  return { forecast: [...f.values()], actual: [...a.values()] };
}

export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
/** 표본 표준편차 (n − 1). 값이 하나면 0 */
export const stdev = (v: number[]) => {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
};

/**
 * 잡음 바닥: 칸마다 "다른 시드들의 평균"을 예측으로 썼을 때 각 시드의 WAPE.
 * actual[시드][칸]. 자기 시드를 빼고 평균을 내므로(leave-one-out) 정답을 본 예측이 아니다.
 */
export function seedMeanWape(actual: number[][]): number[] {
  const n = actual.length;
  if (n < 2) return [];
  const sums = actual[0].map((_, c) => actual.reduce((a, row) => a + row[c], 0));
  return actual.map((row) => wape(row.map((v, c) => (sums[c] - v) / (n - 1)), row) ?? NaN);
}

/**
 * 건수가 포아송 변동만 한다고 볼 때, 칸의 평균을 정확히 맞혀도 남는 WAPE: Σ√(2m/π) ÷ Σm (m = 칸별 시드 평균).
 * 평균 m인 포아송의 평균 절대편차를 정규 근사한 값이다.
 */
export function poissonWape(actual: number[][]): number | null {
  if (!actual.length) return null;
  let dev = 0, total = 0;
  for (let c = 0; c < actual[0].length; c++) {
    const m = actual.reduce((a, row) => a + row[c], 0) / actual.length;
    dev += Math.sqrt((2 * m) / Math.PI);
    total += m;
  }
  return total > 0 ? dev / total : null;
}

export interface Spread { mean: number; sd: number }
export interface SeedsReport {
  seeds: number[];
  /** 시드별 전체 WAPE의 평균 ± 표준편차 (완료 기준 단위) */
  arrival: Spread;
  pickup: Spread;
  /** 기준 시각별 WAPE의 시드 평균 */
  byTime: { time: string; arrival: number; pickup: number }[];
  /** 성분별 오차의 시드 평균 */
  parts: PartError[];
  /**
   * 단위별: 모델 WAPE, 칸별 "다른 시드 평균"을 예측으로 쓴 WAPE(seedMean), 포아송 변동만 남는 WAPE(poisson).
   * seedMean은 그날의 운항편 · 진행 상태를 모르는 대신, 시나리오(정체가 시작 · 끝나는 시각)가 시드마다 같아 그것은 아는 셈이다.
   */
  units: { unit: Unit; arrival: Spread; pickup: Spread; seedMeanArrival: Spread; seedMeanPickup: Spread; poissonArrival: number | null; poissonPickup: number | null }[];
}

/** i번째 시드. 고정된 목록이라 결과가 재현된다 (날짜 시드와 겹치지 않는 값) */
export const seedAt = (i: number) => 1000 + i * 7919;

/** 같은 시나리오 · 다른 시드 여러 개로 검증한다. 평시 기준(시드 고정)과 기준 시각은 runBacktest와 같다 */
export function runSeeds(opts: { dayMs: number; seeds: number[] }): SeedsReport {
  const reports = opts.seeds.map((seed) => runBacktest({ dayMs: opts.dayMs, seed }));
  const spread = (v: number[]): Spread => ({ mean: mean(v), sd: stdev(v) });
  const flat = (r: BacktestReport, unit: Unit, k: 'arrival' | 'pickup') => {
    const f: number[] = [], a: number[] = [];
    for (const row of r.rows) {
      const g = aggregateCells(row.cells, unit, k);
      f.push(...g.forecast);
      a.push(...g.actual);
    }
    return { forecast: f, actual: a };
  };
  const units = UNITS.map((unit) => {
    const arr = reports.map((r) => flat(r, unit, 'arrival'));
    const pick = reports.map((r) => flat(r, unit, 'pickup'));
    return {
      unit,
      arrival: spread(arr.map((x) => wape(x.forecast, x.actual) ?? NaN)),
      pickup: spread(pick.map((x) => wape(x.forecast, x.actual) ?? NaN)),
      seedMeanArrival: spread(seedMeanWape(arr.map((x) => x.actual))),
      seedMeanPickup: spread(seedMeanWape(pick.map((x) => x.actual))),
      poissonArrival: poissonWape(arr.map((x) => x.actual)),
      poissonPickup: poissonWape(pick.map((x) => x.actual)),
    };
  });
  const perSeedParts = reports.map((r) => partErrors(r.rows.flatMap((row) => row.cells)));
  return {
    seeds: opts.seeds,
    arrival: spread(reports.map((r) => r.total.arrivalWape ?? NaN)),
    pickup: spread(reports.map((r) => r.total.pickupWape ?? NaN)),
    byTime: reports[0].rows.map((row, i) => ({
      time: row.time,
      arrival: mean(reports.map((r) => r.rows[i].arrivalWape ?? NaN)),
      pickup: mean(reports.map((r) => r.rows[i].pickupWape ?? NaN)),
    })),
    parts: ARRIVAL_PARTS.map((part, i) => ({
      part,
      actual: mean(perSeedParts.map((p) => p[i].actual)),
      forecast: mean(perSeedParts.map((p) => p[i].forecast)),
      contribution: mean(perSeedParts.map((p) => p[i].contribution ?? NaN)),
    })),
    units,
  };
}

const pm = (s: Spread) => `${(s.mean * 100).toFixed(1)}% ± ${(s.sd * 100).toFixed(1)}`;

export function formatSeeds(r: SeedsReport): string {
  return [
    `여러 시드 (${r.seeds.length}개, 같은 시나리오 · 평시 기준은 그대로) — 전체 WAPE 평균 ± 표준편차: 도착 ${pm(r.arrival)} · 수령 ${pm(r.pickup)}`,
    `  기준 시각별 평균: ${r.byTime.map((t) => `${t.time} 도착 ${pct(t.arrival)} · 수령 ${pct(t.pickup)}`).join(' | ')}`,
    formatParts(r.parts),
    '단위별 WAPE (참고) — 모델 | 시드 평균(칸별 "다른 시드 평균"을 예측으로 쓴 값) | 포아송(칸 평균을 정확히 알아도 남는 우연 변동)',
    '  시드 평균은 그날의 운항편 · 진행 상태를 모르지만, 시나리오가 시드마다 같아 정체가 시작 · 끝나는 시각은 아는 셈이다 (실제 예측이 가질 수 없는 정보)',
    ...r.units.flatMap((u) => [
      `  ${unitLabel(u.unit)}`,
      `    도착: 모델 ${pm(u.arrival)} | 시드 평균 ${pm(u.seedMeanArrival)} | 포아송 ${pct(u.poissonArrival)}`,
      `    수령: 모델 ${pm(u.pickup)} | 시드 평균 ${pm(u.seedMeanPickup)} | 포아송 ${pct(u.poissonPickup)}`,
    ]),
  ].join('\n');
}

function main(argv: string[]): number {
  const dateArg = argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? BACKTEST_DATE;
  const dayMs = Date.parse(`${dateArg}T12:00:00+09:00`);
  const report = runBacktest({ dayMs });
  const seedsAt = argv.indexOf('--seeds');
  const seedCount = seedsAt >= 0 ? Math.floor(Number(argv[seedsAt + 1])) : 0;
  if (seedsAt >= 0 && !(seedCount >= 2)) {
    console.error('--seeds 뒤에는 2 이상의 시드 개수를 적는다 (예: --seeds 20)');
    return 2;
  }
  const seeds = seedCount ? runSeeds({ dayMs, seeds: Array.from({ length: seedCount }, (_, i) => seedAt(i)) }) : null;
  if (argv.includes('--json')) {
    console.log(JSON.stringify(seeds ? { ...report, seeds } : report, null, 2));
  } else {
    console.log(formatTable(report));
    console.log(report.pass
      ? `통과: 전체 WAPE가 도착 · 수령 모두 ${report.limit * 100}% 이하`
      : `기준 초과: 전체 WAPE가 ${report.limit * 100}%를 넘음 (도착 ${pct(report.total.arrivalWape)} · 수령 ${pct(report.total.pickupWape)})`);
    if (argv.includes('--components') || seeds) console.log(`\n[기본 시드] ${formatParts(partErrors(report.rows.flatMap((r) => r.cells)))}`);
    if (seeds) console.log(`\n${formatSeeds(seeds)}\n(통과 / 실패 판정은 기본 시드 결과로만 한다)`);
  }
  return report.pass ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
