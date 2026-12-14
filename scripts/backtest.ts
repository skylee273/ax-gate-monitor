/**
 * 예측 정확도 검증: 시뮬레이터의 정답(`SimResult.truth`)과 예측(`buildForecast`)을 비교해 오차를 보고한다.
 *
 *   npm run backtest            # 표 출력
 *   npm run backtest -- --json  # 같은 내용을 JSON으로
 *
 * - 서버 · HTTP 없이 함수를 직접 부른다. 정체 시나리오가 있는 하루(검증 대상)와 평시 하루(기준선)를 만든다.
 * - 기준 시각마다 그 시각까지의 이벤트 · 그때까지 등장한 빌의 헤더 · 그 시각의 운항 정보만 예측에 넣는다.
 *   정답(truth)은 비교에만 쓰고 예측 입력으로 쓰지 않는다.
 * - 오차 지표: 인도장 4곳 · 구간 6개를 합친 WAPE = Σ|예측 − 실제| ÷ Σ실제. 도착(물건)과 수령(고객)을 따로 낸다.
 * - 전체 WAPE가 도착 20% 또는 수령 20%를 넘으면 종료 코드 1.
 */
import { pathToFileURL } from 'node:url';
import { DEFAULT_SETTINGS, GATES, kstDayStart, toIsoKst, type GateCode } from '@ax/shared';
import { flightsAsOf, simulateDay } from '../apps/mock-gateway/src/sim.js';
import { BillStore } from '../apps/server/src/store.js';
import { buildForecast, buildForecastModels, FORECAST_BUCKET_MIN, FORECAST_HORIZON_MIN } from '../apps/server/src/forecast/index.js';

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
}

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
export function runBacktest(opts: { dayMs: number; times?: readonly string[] }): BacktestReport {
  const day0 = kstDayStart(opts.dayMs);
  const times = opts.times ?? BACKTEST_TIMES;
  // mock-gateway main.ts와 같은 구성: 정체 시나리오가 있는 당일, 시나리오 없는 평시 하루(다른 시드)
  const live = simulateDay(day0);
  const normal = simulateDay(day0, { scenarios: [], seed: NORMAL_SEED });

  const baseline = new BillStore();
  for (const e of normal.events) baseline.apply(e.row);
  for (const no of baseline.pendingHeaders()) baseline.applyHeader(normal.headers.get(no)!);
  // 평시 운항편은 Gateway(profile=normal)가 주는 대로 지연 없는 스케줄
  const baselineFlights = flightsAsOf(normal.flights, day0, { noDelay: true });

  const gates = Object.keys(GATES) as GateCode[];
  const n = Math.ceil(FORECAST_HORIZON_MIN / FORECAST_BUCKET_MIN);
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

    const cells: BacktestCell[] = [];
    for (const gate of gates) {
      const today = forecast.gates.find((g) => g.gate === gate)!.today;
      const goods = countByBucket(live.truth.goodsArrivals.filter((a) => a.gate === gate).map((a) => a.t), now, FORECAST_BUCKET_MIN, n);
      const customers = countByBucket(live.truth.customerArrivals.filter((a) => a.gate === gate).map((a) => a.t), now, FORECAST_BUCKET_MIN, n);
      for (let i = 0; i < n; i++) {
        cells.push({
          gate, start: toIsoKst(now + i * FORECAST_BUCKET_MIN * MIN),
          arrivalForecast: today[i].arrivals, arrivalActual: goods[i],
          pickupForecast: today[i].pickups, pickupActual: customers[i],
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

function main(argv: string[]): number {
  const dateArg = argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? BACKTEST_DATE;
  const report = runBacktest({ dayMs: Date.parse(`${dateArg}T12:00:00+09:00`) });
  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
    console.log(report.pass
      ? `통과: 전체 WAPE가 도착 · 수령 모두 ${report.limit * 100}% 이하`
      : `기준 초과: 전체 WAPE가 ${report.limit * 100}%를 넘음 (도착 ${pct(report.total.arrivalWape)} · 수령 ${pct(report.total.pickupWape)})`);
  }
  return report.pass ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
