import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, formatDbTime, STANDARD_PATHS, type B00101HRow, type GateCode, type SaleBillHeader, type SaleType } from '@ax/shared';
import { BillStore } from '../store.js';
import { buildRemainingModel, expectedArrival, forecastArrivals, transitBursts, type DispatchModel, type RemainingModel } from './arrival.js';

const T0 = Date.parse('2026-12-14T09:00:00+09:00');
const MIN = 60_000;
const SLA_DEFAULT = DEFAULT_SETTINGS.sla;

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string, type: SaleBillHeader['SALE_TYPE_CD'], gate: GateCode | null): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: type, SALE_DTTM: formatDbTime(T0, 14), DPTR_DTTM: null,
  FLGT_NO: null, DEST_NM: null, DLV_GATE_CD: gate, BRDG_GATE_NO: null, DLV_CUST_NO: null,
});

const PATHS = {
  통물: STANDARD_PATHS.전시통물.viaCenter!, // P01 P02 P03 P09 P10 P11 P12 P13
  대면직행: STANDARD_PATHS.대면.direct!, // P01 P04 P05 P06 P07 P13
  대면경유: STANDARD_PATHS.대면.viaCenter!, // P01 P04 P05 P06 P07 P08 P09 P10 P11 P12 P13
};

/**
 * 표준 경로를 따라 이력을 넣는다. stays[i] = i번째 처리상태에 머문 시간(분).
 * stays 길이만큼 상태를 끝내고 그다음 상태에 들어간 채로 둔다 (stays가 비면 첫 상태에 머무는 중).
 */
function walk(store: BillStore, billNo: string, path: (typeof PATHS)[keyof typeof PATHS], start: number, stays: number[]) {
  let t = start;
  for (let i = 0; i <= stays.length; i++) {
    const [b, l] = path[i][1].split('/');
    store.apply(row(billNo, t, b, l));
    t += (stays[i] ?? 0) * MIN;
  }
}

/** 정해 둔 값만 돌려주는 모델. 키: 'P10' (전체) 또는 'P10/전시통물' */
const fixedModel = (table: Record<string, number>, extra: Partial<RemainingModel> = {}): RemainingModel => ({
  medianMin: (stateId: string, saleType: SaleType | null) => table[saleType ? `${stateId}/${saleType}` : stateId] ?? null,
  // 같은 시각대 표본 · 평시 통물 경유 비율 · 배차 모델이 없는 경우 (중앙값 한 점으로 계산)
  stay: () => null,
  viaCenterShare: () => null,
  dispatch: () => null,
  ...extra,
});

describe('buildRemainingModel', () => {
  // 전시통물 5건. P01~P09는 모두 5분씩, P10 · P11은 빌마다 다르게, P12는 4건만 끝남
  const p10 = [10, 20, 30, 40, 50];
  const p11 = [10, 20, 30, 20, 20];
  const build = () => {
    const s = new BillStore();
    for (let i = 0; i < 5; i++) {
      const stays = [5, 5, 5, 5, p10[i], p11[i]];
      if (i < 4) stays.push(7); // P12를 끝내고 P13에 들어감. 다섯 번째 빌은 P12에 머무는 중
      walk(s, `B${i}`, PATHS.통물, T0, stays);
    }
    return s;
  };

  it('처리상태에 머문 시간의 중앙값이 손계산과 같다', () => {
    const m = buildRemainingModel(build(), T0, T0 + 600 * MIN);
    expect(m.medianMin('P10', '전시통물')).toBe(30); // 10 · 20 · 30 · 40 · 50 → 30
    expect(m.medianMin('P11', '전시통물')).toBe(20); // 10 · 20 · 20 · 20 · 30 → 20
    expect(m.medianMin('P01', '전시통물')).toBe(5);
  });

  it('표본이 5건 미만이면 null', () => {
    const m = buildRemainingModel(build(), T0, T0 + 600 * MIN);
    expect(m.medianMin('P12', '전시통물')).toBeNull(); // 끝난 구간 4건
    expect(m.medianMin('P12', null)).toBeNull();
    expect(m.medianMin('P10', '대면')).toBeNull(); // 대면 표본 없음
    expect(m.medianMin('P99', null)).toBeNull();
  });

  it('판매형태를 주지 않으면 전체 판매형태의 중앙값', () => {
    const s = build();
    // 대면(통물 경유) 3건이 P10에 60 · 70 · 80분 → 전체 10 · 20 · 30 · 40 · 50 · 60 · 70 · 80 → (40 + 50) / 2 = 45
    [60, 70, 80].forEach((d, i) => walk(s, `F${i}`, PATHS.대면경유, T0, [5, 5, 5, 5, 5, 5, 5, d]));
    const m = buildRemainingModel(s, T0, T0 + 600 * MIN);
    expect(m.medianMin('P10', null)).toBe(45);
    expect(m.medianMin('P10', '전시통물')).toBe(30);
    expect(m.medianMin('P10', '대면')).toBeNull(); // 3건
  });

  it('from~to 사이에 끝난 구간만 센다', () => {
    // P10은 T0+20분에 시작해 T0+30 · 40 · 50 · 60 · 70분에 끝난다. T0+60분까지만 보면 4건
    const m = buildRemainingModel(build(), T0, T0 + 60 * MIN);
    expect(m.medianMin('P10', '전시통물')).toBeNull();
    expect(m.medianMin('P01', '전시통물')).toBe(5);
  });

  it('인도 · 미인도 등 종료 상태는 처리시간으로 세지 않는다', () => {
    const s = new BillStore();
    for (let i = 0; i < 5; i++) {
      walk(s, `B${i}`, PATHS.통물, T0, [5, 5, 5, 5, 5, 5, 5]); // T0+35분에 P13 진입, 인도까지 30분
      s.apply(row(`B${i}`, T0 + 65 * MIN, '04', '41')); // 인도
      s.apply(row(`B${i}`, T0 + 75 * MIN, '08', '41')); // 이후 행이 와서 인도 구간이 닫혀도
    }
    const m = buildRemainingModel(s, T0, T0 + 600 * MIN);
    expect(m.medianMin('P14', null)).toBeNull();
    expect(m.medianMin('P13', null)).toBe(30);
  });
});

describe('expectedArrival', () => {
  const model = fixedModel({ 'P10/전시통물': 20, 'P11/전시통물': 15, 'P12/전시통물': 30 });

  it('상태 2개가 남은 빌: 현재 상태의 남은 시간 + 남은 상태 중앙값의 합', () => {
    const s = new BillStore();
    walk(s, 'B1', PATHS.통물, T0, [5, 5, 5, 5]); // T0+20분에 P10 진입
    s.applyHeader(header('B1', '3', 'T1E'));
    const now = T0 + 28 * MIN; // P10에서 8분 지남
    // (20 − 8) + P11 15 + P12 30 = 57분 뒤
    expect(expectedArrival(s.bills.get('B1')!, model, now)).toBe(now + 57 * MIN);
  });

  it('현재 상태에서 중앙값을 이미 넘겼으면 그 상태의 남은 시간은 0', () => {
    const s = new BillStore();
    walk(s, 'B1', PATHS.통물, T0, [5, 5, 5, 5]);
    s.applyHeader(header('B1', '3', 'T1E'));
    const now = T0 + 70 * MIN; // P10에서 50분 (중앙값 20분)
    expect(expectedArrival(s.bills.get('B1')!, model, now)).toBe(now + 45 * MIN); // 0 + 15 + 30
    walk(s, 'B2', PATHS.통물, T0, [5, 5, 5, 5, 5, 5]); // T0+30분에 P12 진입, 40분 지남(중앙값 30분)
    expect(expectedArrival(s.bills.get('B2')!, model, now)).toBe(now);
  });

  it('이미 도착했거나 종료된 빌은 null', () => {
    const s = new BillStore();
    walk(s, 'ARR', PATHS.통물, T0, [5, 5, 5, 5, 5, 5, 5]); // P13
    walk(s, 'DLV', PATHS.통물, T0, [5, 5, 5, 5, 5, 5, 5]);
    s.apply(row('DLV', T0 + 60 * MIN, '04', '41')); // 인도
    walk(s, 'CNL', PATHS.통물, T0, [5, 5]);
    s.apply(row('CNL', T0 + 12 * MIN, '08', '02')); // 판매취소
    const now = T0 + 90 * MIN;
    for (const id of ['ARR', 'DLV', 'CNL']) expect(expectedArrival(s.bills.get(id)!, model, now)).toBeNull();
  });

  it('판매형태별 중앙값이 없으면 전체 중앙값, 그것도 없으면 구간 SLA 기본값', () => {
    const s = new BillStore();
    walk(s, 'B1', PATHS.통물, T0, [5, 5, 5, 5, 5]); // T0+25분에 P11 진입
    s.applyHeader(header('B1', '3', 'T1E'));
    const b = s.bills.get('B1')!;
    const now = T0 + 27 * MIN; // P11에서 2분
    // P11: 판매형태별 없음 → 전체 12분, P12: 판매형태별 25분 → (12 − 2) + 25 = 35
    expect(expectedArrival(b, fixedModel({ P11: 12, 'P12/전시통물': 25, P12: 99 }), now)).toBe(now + 35 * MIN);
    // 아무것도 없으면 P11 = 통합물류센터 SLA 22분, P12 = 통물→T1 SLA 35분 → (22 − 2) + 35 = 55
    expect(expectedArrival(b, fixedModel({}), now)).toBe(now + 55 * MIN);
  });

  it('대면 · 전시점은 지나온 상태로 직행 / 통물 경유를 가린다', () => {
    const m = fixedModel({ P05: 10, P06: 4, P07: 30, P08: 6, P09: 10, P10: 20, P11: 15, P12: 30 });
    const s = new BillStore();
    walk(s, 'D', PATHS.대면직행, T0, [5, 5, 5, 5]); // T0+20분에 P07(02/21) 진입
    s.applyHeader(header('D', '1', 'T1E'));
    walk(s, 'V', PATHS.대면경유, T0, [5, 5, 5, 5]); // T0+20분에 P07(02/22) 진입
    s.applyHeader(header('V', '1', 'T1E'));
    const now = T0 + 30 * MIN; // P07에서 10분
    expect(expectedArrival(s.bills.get('D')!, m, now)).toBe(now + 20 * MIN); // 30 − 10
    expect(expectedArrival(s.bills.get('V')!, m, now)).toBe(now + (20 + 6 + 10 + 20 + 15 + 30) * MIN);
  });

  it('아직 갈림길 전이면 직행으로 보되, T2 인도장은 통물 경유로 본다', () => {
    const m = fixedModel({ P05: 10, P06: 4, P07: 30, P08: 6, P09: 10, P10: 20, P11: 15, P12: 30 });
    const s = new BillStore();
    walk(s, 'A', PATHS.대면직행, T0, [5, 5]); // T0+10분에 P05 진입
    s.applyHeader(header('A', '1', 'T1W'));
    walk(s, 'B', PATHS.대면직행, T0, [5, 5]);
    s.applyHeader(header('B', '1', 'T2'));
    const now = T0 + 13 * MIN; // P05에서 3분
    expect(expectedArrival(s.bills.get('A')!, m, now)).toBe(now + (7 + 4 + 30) * MIN);
    expect(expectedArrival(s.bills.get('B')!, m, now)).toBe(now + (7 + 4 + 30 + 6 + 10 + 20 + 15 + 30) * MIN);
  });

  it('now 이후의 이력은 보지 않는다 (지난 시각으로 다시 계산)', () => {
    const s = new BillStore();
    walk(s, 'B1', PATHS.통물, T0, [5, 5, 5, 5, 5, 5, 5]); // 결국 T0+35분에 P13 도착
    s.applyHeader(header('B1', '3', 'T1E'));
    const now = T0 + 28 * MIN; // 이때는 P11(T0+25분 진입)에서 3분
    expect(expectedArrival(s.bills.get('B1')!, model, now)).toBe(now + (12 + 30) * MIN);
    expect(expectedArrival(s.bills.get('B1')!, model, T0 - MIN)).toBeNull(); // 아직 팔리지 않음
  });
});

describe('forecastArrivals', () => {
  const model = fixedModel({ 'P10/전시통물': 20, 'P11/전시통물': 15, 'P12/전시통물': 30 });
  const opts = { horizonMin: 120, bucketMin: 30 };
  const now = T0 + 28 * MIN;

  it('인도장별 · 구간별로 묶는다', () => {
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, T0, [5, 5, 5, 5]); // P10 8분째 → 57분 뒤 → 구간 1
    s.applyHeader(header('A', '3', 'T1E'));
    walk(s, 'B', PATHS.통물, T0, [5, 5, 5, 5, 5]); // P11 3분째 → 12 + 30 = 42분 뒤 → 구간 1
    s.applyHeader(header('B', '3', 'T1E'));
    walk(s, 'C', PATHS.통물, T0, [5, 5, 5, 5, 5, 1]); // P12 2분째 → 28분 뒤 → 구간 0
    s.applyHeader(header('C', '3', 'T2'));
    walk(s, 'D', PATHS.통물, T0 - 60 * MIN, [5, 5, 5, 5, 5, 5]); // P12 58분째(중앙값 30분) → 곧 도착 → 구간 0
    s.applyHeader(header('D', '3', 'T2'));
    const f = forecastArrivals(s, model, now, opts);
    expect(f.buckets).toEqual({ T1E: [0, 2, 0, 0], T1W: [0, 0, 0, 0], CON: [0, 0, 0, 0], T2: [2, 0, 0, 0] });
    expect(f.unknownGate).toBe(0);
    expect(f.fallbackUsed).toBe(0);
  });

  it('인도장을 모르는 빌은 unknownGate로 세고 제외한다', () => {
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, T0, [5, 5, 5, 5]);
    s.applyHeader(header('A', '3', 'CON'));
    walk(s, 'NOHDR', PATHS.통물, T0, [5, 5, 5, 5]); // 헤더를 아직 못 받음
    walk(s, 'NOGATE', PATHS.통물, T0, [5, 5, 5, 5]);
    s.applyHeader(header('NOGATE', '3', null)); // 헤더에 인도장이 없음
    const f = forecastArrivals(s, model, now, opts);
    expect(f.unknownGate).toBe(2);
    expect(f.buckets.CON).toEqual([0, 1, 0, 0]);
    expect(Object.values(f.buckets).flat().reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('이미 도착했거나 종료된 빌은 대상에서 빠진다 (인도장을 몰라도 unknownGate에 넣지 않는다)', () => {
    const s = new BillStore();
    walk(s, 'ARR', PATHS.통물, T0 - 60 * MIN, [5, 5, 5, 5, 5, 5, 5]); // P13
    s.applyHeader(header('ARR', '3', 'T1E'));
    walk(s, 'ARR2', PATHS.통물, T0 - 60 * MIN, [5, 5, 5, 5, 5, 5, 5]); // P13, 헤더 없음
    walk(s, 'DLV', PATHS.통물, T0 - 60 * MIN, [5, 5, 5, 5, 5, 5, 5]);
    s.apply(row('DLV', T0, '04', '41'));
    walk(s, 'CNL', PATHS.통물, T0, [5, 5]);
    s.apply(row('CNL', T0 + 12 * MIN, '08', '02'));
    const f = forecastArrivals(s, model, now, opts);
    expect(Object.values(f.buckets).flat().reduce((a, b) => a + b, 0)).toBe(0);
    expect(f.unknownGate).toBe(0);
  });

  it('예상 도착이 예측 범위를 넘으면 버린다', () => {
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, T0, [5, 5, 5, 5]); // 57분 뒤
    s.applyHeader(header('A', '3', 'T1E'));
    expect(forecastArrivals(s, model, now, { horizonMin: 50, bucketMin: 10 }).buckets.T1E).toEqual([0, 0, 0, 0, 0]);
    expect(forecastArrivals(s, model, now, { horizonMin: 60, bucketMin: 10 }).buckets.T1E).toEqual([0, 0, 0, 0, 0, 1]);
    // 범위 끝과 정확히 같으면 마지막 구간
    expect(forecastArrivals(s, model, now, { horizonMin: 57, bucketMin: 19 }).buckets.T1E).toEqual([0, 0, 1]);
    // 범위가 구간 길이로 나누어떨어지지 않으면 마지막 구간이 짧다
    expect(forecastArrivals(s, model, now, { horizonMin: 70, bucketMin: 30 }).buckets.T1E).toEqual([0, 1, 0]);
  });

  it('기본값을 쓴 빌 수를 센다', () => {
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, T0, [5, 5, 5, 5]); // P10 → P10 · P11 · P12 모두 모델에 있음
    s.applyHeader(header('A', '3', 'T1E'));
    walk(s, 'B', PATHS.통물, T0, [5, 5]); // T0+10분에 P03 진입, 18분째. P03 · P09는 모델에 없음
    s.applyHeader(header('B', '3', 'T1E'));
    const f = forecastArrivals(s, model, now, { horizonMin: 240, bucketMin: 60 });
    // B: P03 SLA 22 − 18 = 4, P09 22, P10 20, P11 15, P12 30 → 91분 뒤 → 구간 1
    expect(f.buckets.T1E).toEqual([1, 1, 0, 0]);
    expect(f.fallbackUsed).toBe(1);
  });

  it('평시 표본이 없을 때 대체값은 설정 SLA(opts.sla)를 쓴다 (결정 #35)', () => {
    const s = new BillStore();
    walk(s, 'B', PATHS.통물, T0, [5, 5]); // T0+10분에 P03(통합물류센터) 진입, 18분째. P03 · P09는 모델에 없음
    s.applyHeader(header('B', '3', 'T1E'));
    // 통합물류센터 SLA를 50분으로 바꾸면: P03 50 − 18 = 32, P09 50, P10 20, P11 15, P12 30 → 147분 뒤 → 구간 2
    const sla = { ...SLA_DEFAULT, tcenter: 50 };
    const f = forecastArrivals(s, model, now, { horizonMin: 240, bucketMin: 60, sla });
    expect(f.buckets.T1E).toEqual([0, 0, 1, 0]);
    expect(f.fallbackUsed).toBe(1);
    // 기본 설정 SLA면 상수(defaultSla)와 값이 같아 결과가 같다: 91분 뒤 → 구간 1
    expect(forecastArrivals(s, model, now, { horizonMin: 240, bucketMin: 60, sla: SLA_DEFAULT }).buckets.T1E).toEqual([0, 1, 0, 0]);
  });

  it('30분 경계에 맞춘 구간 (startAt, 결정 #33): 구간 i = [startAt + i·30, …), 범위 끝 = startAt + horizonMin', () => {
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, T0, [5, 5, 5, 5]); // now(09:28)에서 57분 뒤 = 10:25
    s.applyHeader(header('A', '3', 'T1E'));
    walk(s, 'C', PATHS.통물, T0, [5, 5, 5, 5, 5, 1]); // 28분 뒤 = 09:56
    s.applyHeader(header('C', '3', 'T1E'));
    walk(s, 'D', PATHS.통물, T0 - 60 * MIN, [5, 5, 5, 5, 5, 5]); // 곧 도착 = 09:28
    s.applyHeader(header('D', '3', 'T1E'));
    // 첫 구간 09:00~09:30: D, 09:30~10:00: C, 10:00~10:30: A
    expect(forecastArrivals(s, model, now, { horizonMin: 120, bucketMin: 30, startAt: T0 }).buckets.T1E).toEqual([1, 1, 1, 0]);
    // 범위 끝 = 09:00 + 60분 = 10:00 → A(10:25)는 버린다
    expect(forecastArrivals(s, model, now, { horizonMin: 60, bucketMin: 30, startAt: T0 }).buckets.T1E).toEqual([1, 1]);
  });
});

describe('buildRemainingModel — 같은 시각대 체류시간 · 통물 경유 비율', () => {
  const at = (h: number, m = 0) => Date.parse('2026-12-14T00:00:00+09:00') + (h * 60 + m) * MIN;

  it('stay: 진입 시각이 앞뒤 3분 안인 평시 표본, 5건이 안 되면 하루 전체 표본', () => {
    const s = new BillStore();
    // 원패킹(P10, 00/13)에 10:00~10:02에 들어온 5건은 10분, 14:00~14:02에 들어온 5건은 40분 머묾
    for (let i = 0; i < 5; i++) walk(s, `AM${i}`, PATHS.통물, at(10, 0) - 20 * MIN + i * 30_000, [5, 5, 5, 5, 10]);
    for (let i = 0; i < 5; i++) walk(s, `PM${i}`, PATHS.통물, at(14, 0) - 20 * MIN + i * 30_000, [5, 5, 5, 5, 40]);
    const m = buildRemainingModel(s, -Infinity, Infinity);
    const day2 = 24 * 60 * MIN; // 다른 날이어도 하루 중 시각으로 찾는다
    expect(m.stay('P10:00/13', at(10, 1) + day2)).toEqual([10, 10, 10, 10, 10]);
    expect(m.stay('P10:00/13', at(14, 2) + day2)).toEqual([40, 40, 40, 40, 40]); // 13:59~14:05 → 5건 모두
    expect(m.stay('P10:00/13', at(14, 4))).toEqual([10, 10, 10, 10, 10, 40, 40, 40, 40, 40]); // 14:01~14:07에는 3건뿐 → 전체
    expect(m.stay('P10:00/13', at(14, 6))).toEqual([10, 10, 10, 10, 10, 40, 40, 40, 40, 40]); // 14:03~14:09에는 표본 없음 → 전체
    expect(m.stay('P10:00/13', at(12, 0))).toEqual([10, 10, 10, 10, 10, 40, 40, 40, 40, 40]);
    expect(m.stay('P11:01/13', at(12, 0))).toBeNull(); // 끝난 표본 없음
  });

  it('viaCenterShare: 갈림길(P07)을 지난 평시 빌 중 통물 경유(상품위치 22) 비율', () => {
    const s = new BillStore();
    const add = (id: string, path: (typeof PATHS)[keyof typeof PATHS], gate: GateCode) => {
      walk(s, id, path, T0, [5, 5, 5, 5]); // P07에 들어감
      s.applyHeader(header(id, '1', gate));
    };
    for (let i = 0; i < 3; i++) add(`D${i}`, PATHS.대면직행, 'T1E');
    add('V0', PATHS.대면경유, 'T1E');
    add('T2V', PATHS.대면경유, 'T2');
    const m = buildRemainingModel(s, -Infinity, Infinity);
    expect(m.viaCenterShare('대면', 'T1E')).toBe(0.25);
    expect(m.viaCenterShare('대면', 'T2')).toBe(1);
    expect(m.viaCenterShare('전시점', 'T1E')).toBeNull();
  });
});

/** 전시통물 빌: entry에 운송 대기(P12)에 들어가고, arrive를 주면 그때 인도장에 도착(P13) */
function transit(s: BillStore, id: string, gate: GateCode, entry: number, arrive?: number) {
  walk(s, id, PATHS.통물, entry - 30 * MIN, arrive === undefined ? [5, 5, 5, 5, 5, 5] : [5, 5, 5, 5, 5, 5, (arrive - entry) / MIN]);
  s.applyHeader(header(id, '3', gate));
}

describe('transitBursts · 평시 배차 모델', () => {
  /*
   * 손계산. T1E로 가는 차 4대 (시각은 T0 기준 분):
   *   도착 100 · 101 · 102 (운송 대기 진입 80 · 82 · 84)
   *   도착 120 · 121       (95 · 104)
   *   도착 140 · 141 · 143 (110 · 115 · 124)
   *   도착 160 · 160 · 161 · 162 (130 · 135 · 140 · 144)
   * 묶음 첫 도착 100 · 120 · 140 · 160 → 간격 20 · 20 · 20, 중앙값 20, 편차 0. 적재량 3 · 2 · 3 · 4 → 최대 4.
   * 마감 → 도착 = 첫 도착 − 마지막으로 실린 빌의 진입: 적재량이 중앙값(3) 이상이고 최대(4) 미만인 차는 2대뿐이라 모든 차로 낸다 → 16 · 16 · 16 · 16.
   * 묶음 안 지연 = (0+1+2) + (0+1) + (0+1+3) + (0+0+1+2) = 11 ÷ 12건, 가장 큰 값 3.
   */
  const s = new BillStore();
  const rows: [number, number][] = [
    [80, 100], [82, 101], [84, 102], [95, 120], [104, 121], [110, 140], [115, 141], [124, 143], [130, 160], [135, 160], [140, 161], [144, 162],
  ];
  rows.forEach(([entry, arrive], i) => transit(s, `B${i}`, 'T1E', T0 + entry * MIN, T0 + arrive * MIN));
  transit(s, 'T2A', 'T2', T0 + 50 * MIN, T0 + 70 * MIN); // 다른 운송 구간
  transit(s, 'WAIT', 'T1E', T0 + 150 * MIN); // 아직 도착 전

  it('도착 시각이 6분 안에 몰린 빌을 차 한 대로 묶는다', () => {
    expect(transitBursts(s, 't2g1', Infinity).map((b) => [(b.at - T0) / MIN, b.n, (b.firstEntry - T0) / MIN, (b.lastEntry - T0) / MIN]))
      .toEqual([[100, 3, 80, 84], [120, 2, 95, 104], [140, 3, 110, 124], [160, 4, 130, 144]]);
    expect(transitBursts(s, 't2g2', Infinity).map((b) => b.n)).toEqual([1]);
    // upTo까지의 도착만 본다
    expect(transitBursts(s, 't2g1', T0 + 141 * MIN).map((b) => b.n)).toEqual([3, 2, 2]);
  });

  it('간격 · 적재량 · 마감에서 도착까지 걸리는 시간', () => {
    const d = buildRemainingModel(s, -Infinity, Infinity).dispatch('t2g1')!;
    expect(d.intervalMin).toBe(20);
    expect(d.intervalTolMin).toBe(0);
    expect(d.maxLoad).toBe(4);
    expect(d.lagMin).toEqual([16, 16, 16, 16]);
    expect(d.offsetMin).toBeCloseTo(11 / 12, 12);
    expect(d.spreadMin).toBe(3);
    expect(d.burstTodMin).toEqual([9 * 60 + 100, 9 * 60 + 120, 9 * 60 + 140, 9 * 60 + 160]); // T0 = 09:00
  });

  it('묶음이 3개 미만이면 배차 모델이 없다', () => {
    expect(buildRemainingModel(s, -Infinity, Infinity).dispatch('t2g2')).toBeNull();
  });
});

describe('forecastArrivals — 남은 시간을 분포로', () => {
  const NOW = T0 + 300 * MIN;
  const OPTS = { horizonMin: 180, bucketMin: 30 };

  it('현재 단계: 이미 지난 시간보다 긴 표본만 남겨 몫을 나눈다. 그런 표본이 없으면 곧 끝난다고 본다', () => {
    /*
     * 면장확정(P11, 01/13) 평시 표본 10 · 20 · 40분, 운송(P12)은 10분 한 점.
     * A: P11 15분째 → 남은 표본 20 · 40 → 5분 · 25분 뒤에 끝남(각 0.5) → 운송 10분 → 15분 뒤(구간 0) 0.5, 35분 뒤(구간 1) 0.5
     * B: P11 50분째 → 남은 표본 없음 → 0분 뒤 끝남 → 10분 뒤(구간 0) 1
     */
    const model = fixedModel({ P12: 10 }, { stay: (key) => (key === 'P11:01/13' ? [10, 20, 40] : null) });
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, NOW - 40 * MIN, [5, 5, 5, 5, 5]);
    s.applyHeader(header('A', '3', 'T1E'));
    walk(s, 'B', PATHS.통물, NOW - 75 * MIN, [5, 5, 5, 5, 5]);
    s.applyHeader(header('B', '3', 'T1E'));
    const f = forecastArrivals(s, model, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([1.5, 0.5, 0, 0, 0, 0]);
    expect(f.parts.upstream.T1E).toEqual([1.5, 0.5, 0, 0, 0, 0]);
    expect(f.fallbackUsed).toBe(0);
  });

  it('다음 단계: 그 단계에 들어갈 시각의 표본을 차례로 더한다', () => {
    /*
     * 원패킹(P10) 12분째, P10은 20분 한 점 → 8분 뒤 P11 진입.
     * P11 표본은 진입 시각이 now+8분일 때 5 · 45분, 운송(P12)은 10분 한 점
     * → 8 + 5 + 10 = 23분 뒤(구간 0) 0.5, 8 + 45 + 10 = 63분 뒤(구간 2) 0.5
     */
    const seen: number[] = [];
    const model = fixedModel({ P10: 20, P12: 10 }, {
      stay: (key, entryAt) => {
        if (key !== 'P11:01/13') return null;
        seen.push((entryAt - NOW) / MIN);
        return [5, 45];
      },
    });
    const s = new BillStore();
    walk(s, 'A', PATHS.통물, NOW - 32 * MIN, [5, 5, 5, 5]);
    s.applyHeader(header('A', '3', 'CON'));
    const f = forecastArrivals(s, model, NOW, OPTS);
    expect(f.buckets.CON).toEqual([0.5, 0, 0.5, 0, 0, 0]);
    expect(seen).toContain(8);
  });

  it('갈림길 전인 대면 빌은 평시 통물 경유 비율로 두 경로에 나눈다', () => {
    /*
     * 처리시간은 모두 10분. 반입(P04)에 막 들어온 대면 빌 4건, T1E의 평시 통물 경유 비율 0.25.
     * 직행: P04 · P05 · P06 · P07 = 40분 뒤 → 구간 1에 4 × 0.75 = 3
     * 통물 경유: 위 40분 + P08 · P09 · P10 · P11 · P12 50분 = 90분 뒤 → 구간 3에 4 × 0.25 = 1
     */
    const all10 = Object.fromEntries(['P01', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10', 'P11', 'P12'].map((k) => [k, 10]));
    const s = new BillStore();
    for (let i = 0; i < 4; i++) {
      walk(s, `F${i}`, PATHS.대면직행, NOW - 5 * MIN, [5]);
      s.applyHeader(header(`F${i}`, '1', 'T1E'));
    }
    const split = forecastArrivals(s, fixedModel(all10, { viaCenterShare: () => 0.25 }), NOW, OPTS);
    expect(split.buckets.T1E).toEqual([0, 3, 0, 1, 0, 0]);
    // 평시 비율이 없으면 예전처럼 직행으로 본다
    expect(forecastArrivals(s, fixedModel(all10), NOW, OPTS).buckets.T1E).toEqual([0, 4, 0, 0, 0, 0]);
  });

  it('inflow(아직 팔리지 않은 물량)는 판매 시각에 첫 단계로 들어와 같은 흐름을 탄다', () => {
    // 처리시간 모두 10분. now+10분에 전시통물 4건 판매 → P01 · P02 · P03 · P09 · P10 · P11 · P12 70분 → 80분 뒤(구간 2)
    const all10 = Object.fromEntries(['P01', 'P02', 'P03', 'P09', 'P10', 'P11', 'P12'].map((k) => [k, 10]));
    const f = forecastArrivals(new BillStore(), fixedModel(all10), NOW, {
      ...OPTS, inflow: [{ at: NOW + 10 * MIN, saleType: '전시통물', route: 'viaCenter', gate: 'T2', amount: 4 }],
    });
    expect(f.buckets.T2).toEqual([0, 0, 4, 0, 0, 0]);
    expect(f.parts.inflow.T2).toEqual([0, 0, 4, 0, 0, 0]);
    expect(f.parts.upstream.T2).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('forecastArrivals — 보세운송은 차 단위로 도착한다', () => {
  /*
   * 평시 배차(통물 → T1): 간격 20분, 마감 → 도착 15분, 묶음 안 평균 지연 1분, 묶음 폭 3분.
   * 그래서 "마지막 묶음의 첫 도착 − 15분"이 그 차의 마감이고, 다음 마감은 20분 뒤, 도착은 마감 + 16분.
   */
  const NOW = T0 + 300 * MIN; // 14:00
  const OPTS = { horizonMin: 180, bucketMin: 30 };
  const DM: DispatchModel = { intervalMin: 20, intervalTolMin: 3, maxLoad: 30, lagMin: [15], offsetMin: 1, spreadMin: 3, burstTodMin: [] };
  const model = (dm: DispatchModel = DM) => fixedModel({ P11: 20 }, { dispatch: (c) => (c === 't2g1' ? dm : null) });
  /** 과거 도착 묶음: now − minAgo에 n건 도착 (운송 대기에는 그 20분 전에 들어옴) */
  const burst = (s: BillStore, prefix: string, minAgo: number, n: number) => {
    for (let i = 0; i < n; i++) transit(s, `${prefix}${i}`, 'T1E', NOW - (minAgo + 20) * MIN, NOW - minAgo * MIN);
  };

  it('마감 전에 운송 대기에 들어온 빌이 그 차로 온다 (앞 단계 빌도 들어갈 시각으로 차를 정한다)', () => {
    /*
     * 당일 묶음: 50 · 30 · 10분 전 (간격 20분 = 평시). 마지막 묶음의 마감 = 25분 전.
     * 다음 마감: 5분 전(도착 11분 뒤, 구간 0), 15분 뒤(도착 31분 뒤, 구간 1), 35분 뒤 …
     * 운송 대기: T1E 2건(20분 전 진입) → 5분 전 마감 차 → 구간 0. T1W 1건(3분 전 진입) → 15분 뒤 마감 차 → 구간 1.
     * 면장확정(P11, 중앙값 20분) 5분째인 T1E 1건 → 15분 뒤 운송 대기 진입 → 15분 뒤 마감 차 → 구간 1.
     * 남겨진 빌(마지막 묶음 마감 전에 들어온 빌)이 없으므로 적재 한도는 걸지 않는다.
     */
    const s = new BillStore();
    burst(s, 'X', 50, 2); burst(s, 'Y', 30, 2); burst(s, 'Z', 10, 2);
    transit(s, 'W0', 'T1E', NOW - 20 * MIN); transit(s, 'W1', 'T1E', NOW - 20 * MIN);
    transit(s, 'W2', 'T1W', NOW - 3 * MIN);
    walk(s, 'U', PATHS.통물, NOW - 30 * MIN, [5, 5, 5, 5, 5]);
    s.applyHeader(header('U', '3', 'T1E'));
    const f = forecastArrivals(s, model(), NOW, OPTS);
    expect(f.buckets.T1E).toEqual([2, 1, 0, 0, 0, 0]);
    expect(f.buckets.T1W).toEqual([0, 1, 0, 0, 0, 0]);
    expect(f.parts.transit.T1E).toEqual([2, 0, 0, 0, 0, 0]);
    expect(f.parts.upstream.T1E).toEqual([0, 1, 0, 0, 0, 0]);
    expect(f.dispatch.t2g1).toEqual({ intervalMin: 20, intervalSource: 'baseline', capacity: null, full: false, waiting: 3 });
    expect(f.throttled).toEqual([]);
  });

  it('직전 차의 마감 전에 들어온 빌이 남아 있으면 가득 찼던 것 → 그 적재량을 한도로 건다', () => {
    /*
     * 마지막 묶음(10분 전)은 2건. 60분 전에 운송 대기에 들어온 T1E 5건이 아직 남아 있다 (마감 25분 전보다 앞) → 한도 2건.
     * 차: 도착 11분 뒤(구간 0) 2건, 31분 뒤(구간 1) 2건, 51분 뒤(구간 1) 1건
     */
    const s = new BillStore();
    burst(s, 'X', 50, 2); burst(s, 'Y', 30, 2); burst(s, 'Z', 10, 2);
    for (let i = 0; i < 5; i++) transit(s, `Q${i}`, 'T1E', NOW - 60 * MIN);
    const f = forecastArrivals(s, model(), NOW, OPTS);
    expect(f.buckets.T1E).toEqual([2, 3, 0, 0, 0, 0]);
    expect(f.dispatch.t2g1).toEqual({ intervalMin: 20, intervalSource: 'baseline', capacity: 2, full: true, waiting: 5 });
    expect(f.throttled).toEqual(['T1E']);
  });

  it('당일 최근 간격이 평시의 1.5배 이상이면 당일 간격을 쓴다', () => {
    /*
     * 당일 묶음: 100 · 55 · 10분 전 → 최근 간격 45 · 45분 (평시 20분의 1.5배 = 30분 이상) → 45분.
     * 다음 마감: −10 − 15 + 45 = 20분 뒤(도착 36분 뒤, 구간 1), 65분 뒤(도착 81분 뒤, 구간 2)
     * 운송 대기 1건(5분 전 진입) → 구간 1. 면장확정(P11, 20분)에 막 들어온 1건 → 20분 뒤 진입 → 20분 뒤 마감 차(같은 시각이면 실린다) → 구간 1.
     */
    const s = new BillStore();
    burst(s, 'X', 100, 2); burst(s, 'Y', 55, 2); burst(s, 'Z', 10, 2);
    transit(s, 'W', 'T1E', NOW - 5 * MIN);
    walk(s, 'U', PATHS.통물, NOW - 25 * MIN, [5, 5, 5, 5, 5]);
    s.applyHeader(header('U', '3', 'T1E'));
    const f = forecastArrivals(s, model(), NOW, OPTS);
    expect(f.dispatch.t2g1).toMatchObject({ intervalMin: 45, intervalSource: 'today', full: false });
    expect(f.buckets.T1E).toEqual([0, 2, 0, 0, 0, 0]);
  });

  it('간격이 평시의 배수이고 그 사이 마감 때 기다리던 빌이 없었으면 빈 차가 지나간 것 → 평시 간격 그대로', () => {
    // 묶음 50분 전 · 10분 전 (간격 40분 = 20분 × 2). 마지막 묶음의 빌은 30분 전에 들어왔고, 지나간 마감은 −50 − 15 + 20 = 45분 전 → 그때 기다리던 빌 없음
    const s = new BillStore();
    burst(s, 'X', 70, 2); burst(s, 'Y', 50, 2); burst(s, 'Z', 10, 2);
    expect(forecastArrivals(s, model(), NOW, OPTS).dispatch.t2g1).toMatchObject({ intervalMin: 20, intervalSource: 'baseline' });
  });

  it('당일 도착 묶음이 아직 없으면 평시 같은 시각의 묶음을 시각표로 쓴다', () => {
    // 평시 13:52(지금 14:00의 8분 전)에 묶음 → 그 마감 23분 전, 다음 마감 3분 전 → 도착 13분 뒤(구간 0)
    const s = new BillStore();
    transit(s, 'W', 'CON', NOW - 10 * MIN);
    const f = forecastArrivals(s, model({ ...DM, burstTodMin: [13 * 60 + 52] }), NOW, OPTS);
    expect(f.buckets.CON).toEqual([1, 0, 0, 0, 0, 0]);
  });

  it('마지막 묶음이 아직 내리는 중이면 같은 차의 나머지 빌은 지금 도착한다고 본다', () => {
    // 1분 전에 첫 빌이 도착(묶음 폭 3분 안). 30분 전에 들어온 빌이 아직 운송 대기로 보이지만 같은 차다 → 구간 0, 가득 찬 것으로 보지 않는다
    const s = new BillStore();
    burst(s, 'X', 41, 2); burst(s, 'Y', 21, 2); burst(s, 'Z', 1, 1);
    transit(s, 'W', 'T1E', NOW - 30 * MIN);
    const f = forecastArrivals(s, model(), NOW, OPTS);
    expect(f.buckets.T1E).toEqual([1, 0, 0, 0, 0, 0]);
    expect(f.dispatch.t2g1).toMatchObject({ capacity: null, full: false });
  });

  it('배차 모델이 없는 운송 구간(T2)은 체류시간으로 계산한다', () => {
    const s = new BillStore();
    transit(s, 'W', 'T2', NOW - 5 * MIN);
    const f = forecastArrivals(s, fixedModel({ P12: 40 }, { dispatch: (c) => (c === 't2g1' ? DM : null) }), NOW, OPTS);
    expect(f.buckets.T2).toEqual([0, 1, 0, 0, 0, 0]); // 40 − 5 = 35분 뒤
    expect(f.dispatch.t2g2).toBeUndefined();
  });
});
