import { describe, expect, it } from 'vitest';
import { formatDbTime, STANDARD_PATHS, type B00101HRow, type GateCode, type SaleBillHeader, type SaleType } from '@ax/shared';
import { BillStore } from '../store.js';
import { buildRemainingModel, expectedArrival, forecastArrivals, type RemainingModel } from './arrival.js';

const T0 = Date.parse('2026-12-14T09:00:00+09:00');
const MIN = 60_000;

const row = (bill: string, t: number, b: string, l: string): B00101HRow => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, CHG_HIST_TM: formatDbTime(t), REG_PGM_ID: null, FINA_REGR_ID: null,
  DATA_CHG_CLS_CD: 'U', BILL_BRCD: null, BILL_PROC_CLS_CD: b, GOOS_LOC_CLS_CD: l, BOND_RCEP_DT: null,
});
const header = (bill: string, type: SaleBillHeader['SALE_TYPE_CD'], gate: GateCode | null): SaleBillHeader => ({
  COMP_CD: '01', STOR_CD: '11', BILL_NO: bill, SALE_TYPE_CD: type, SALE_DTTM: formatDbTime(T0, 14), DPTR_DTTM: null,
  FLGT_NO: null, DEST_NM: null, DLV_GATE_CD: gate, BRDG_GATE_NO: null,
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
const fixedModel = (table: Record<string, number>): RemainingModel => ({
  medianMin: (stateId: string, saleType: SaleType | null) => table[saleType ? `${stateId}/${saleType}` : stateId] ?? null,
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
});

describe('forecastArrivals — 운송이 밀렸을 때 (최근 도착 속도로 제한)', () => {
  /*
   * 손계산. 처리시간 중앙값은 모두 20분, 구간 30분 × 6.
   * T1E:
   *  - 최근 60분 안에 운송(P12)을 거쳐 도착한 빌 8건 → 30분에 4건 (그보다 전에 온 5건, 직행으로 온 4건은 세지 않는다)
   *  - 운송 대기(P12) 50분째인 빌 10건 → 중앙값(20분)을 넘김. 10 > 4 → 운송 정체로 본다
   *  - 면장확정(P11) 5분째인 빌 3건 → 15 + 20 = 35분 뒤 (구간 1)
   *  - 직행(P07, 02/21) 10분째인 빌 2건 → 10분 뒤 (구간 0). 통물 운송을 거치지 않으므로 제한하지 않는다
   *  운송 경유: 구간 0에 10건이 몰리지만 4건만 도착(6 이월) → 구간 1: 3 + 6 = 9 중 4(5 이월) → 구간 2: 4(1 이월) → 구간 3: 1
   *  합계: [4 + 2, 4, 4, 1, 0, 0]
   * T2: 운송 대기 50분째 3건이 있지만 최근 도착이 없어 속도를 모른다 → 제한하지 않고 구간 0에 3
   */
  const NOW = T0 + 300 * MIN;
  const OPTS = { horizonMin: 180, bucketMin: 30 };
  const m = fixedModel({ P01: 20, P02: 20, P03: 20, P04: 20, P05: 20, P06: 20, P07: 20, P08: 20, P09: 20, P10: 20, P11: 20, P12: 20 });
  const add = (s: BillStore, id: string, path: (typeof PATHS)[keyof typeof PATHS], start: number, stays: number[], gate: GateCode) => {
    walk(s, id, path, start, stays);
    s.applyHeader(header(id, path === PATHS.통물 ? '3' : '1', gate));
  };
  const arrivedViaTransit = (s: BillStore, prefix: string, n: number, minAgo: number, gate: GateCode) => {
    for (let i = 0; i < n; i++) add(s, `${prefix}${i}`, PATHS.통물, NOW - (minAgo + 40) * MIN, [5, 5, 5, 5, 5, 5, 10], gate);
  };
  const waitingTransit = (s: BillStore, prefix: string, n: number, gate: GateCode) => {
    for (let i = 0; i < n; i++) add(s, `${prefix}${i}`, PATHS.통물, NOW - 80 * MIN, [5, 5, 5, 5, 5, 5], gate); // P12 50분째
  };

  it('밀린 빌이 한 구간 처리량보다 많으면 운송 경유 빌은 구간마다 최근 속도만큼만 도착한다', () => {
    const s = new BillStore();
    arrivedViaTransit(s, 'R', 8, 30, 'T1E');
    arrivedViaTransit(s, 'OLD', 5, 90, 'T1E');
    for (let i = 0; i < 4; i++) add(s, `DIR${i}`, PATHS.대면직행, NOW - 40 * MIN, [5, 5, 5, 5, 10], 'T1E'); // 직행으로 10분 전 도착
    waitingTransit(s, 'Q', 10, 'T1E');
    for (let i = 0; i < 3; i++) add(s, `N${i}`, PATHS.통물, NOW - 30 * MIN, [5, 5, 5, 5, 5], 'T1E'); // P11 5분째
    for (let i = 0; i < 2; i++) add(s, `D${i}`, PATHS.대면직행, NOW - 30 * MIN, [5, 5, 5, 5], 'T1E'); // P07 10분째
    waitingTransit(s, 'T', 3, 'T2');
    const f = forecastArrivals(s, m, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([6, 4, 4, 1, 0, 0]);
    expect(f.buckets.T2).toEqual([3, 0, 0, 0, 0, 0]);
    expect(f.throttled).toEqual(['T1E']);
  });

  it('밀린 빌이 한 구간 처리량 이하면 제한하지 않는다', () => {
    const s = new BillStore();
    arrivedViaTransit(s, 'R', 8, 30, 'T1E');
    waitingTransit(s, 'Q', 4, 'T1E'); // 4건 = 30분 처리량 4건 → 정체 아님
    const f = forecastArrivals(s, m, NOW, OPTS);
    expect(f.buckets.T1E).toEqual([4, 0, 0, 0, 0, 0]);
    expect(f.throttled).toEqual([]);
  });

  it('속도는 소수일 수 있고 건수는 소수 첫째 자리로 낸다. 예측 범위 끝까지 못 온 몫은 버린다', () => {
    const s = new BillStore();
    arrivedViaTransit(s, 'R', 5, 30, 'CON'); // 60분에 5건 → 30분에 2.5건
    waitingTransit(s, 'Q', 20, 'CON');
    const f = forecastArrivals(s, m, NOW, OPTS);
    expect(f.buckets.CON).toEqual([2.5, 2.5, 2.5, 2.5, 2.5, 2.5]); // 20건 중 15건만 범위 안
    expect(f.throttled).toEqual(['CON']);
  });

  it('기준 시각 뒤의 도착은 속도에 넣지 않는다', () => {
    const s = new BillStore();
    arrivedViaTransit(s, 'R', 8, -10, 'T1E'); // 10분 "뒤"에 도착하는 빌 (지금은 막 운송 대기에 들어옴 → 20분 뒤)
    const f = forecastArrivals(s, m, NOW, OPTS);
    expect(f.throttled).toEqual([]);
    expect(f.buckets.T1E).toEqual([8, 0, 0, 0, 0, 0]);
  });
});
