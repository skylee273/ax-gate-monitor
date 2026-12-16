import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, formatDbTime, parseDbTime, type GateCode, type SimConfig } from '@ax/shared';
import {
  DEFAULT_GATE_OPS, DEFAULT_SCENARIOS, DEFAULT_SPLIT_PROB, flightsAsOf, scheduleFor, simDayOptionsOf, simOptionsOf, simulateDay, type GateOps, type SimResult,
} from './sim.js';

const MIN = 60_000;
const DAY = Date.parse('2026-12-14T12:00:00+09:00');
const NEXT = DAY + 86_400_000;

describe('시뮬레이터 운항편', () => {
  const sim = simulateDay(DAY);

  it('빌 수는 운항편 추가 전과 같고, 이벤트·VOC 수는 창구 대기열 도입 후 값으로 고정된다', () => {
    // 빌 수: 운항편 추가 전 같은 날짜로 돌려 확인한 값 (그대로).
    // 이벤트 · VOC 수: 인도 시각을 창구 대기열로 정하고 고객 선행시간을 바꾸면서 달라진 값
    // (이전: 당일 24945 · 501, 평시 24565 · 152). 인도장 접수(P13)까지는 아래 테스트가 따로 고정한다.
    // 고객 묶음 · 분할 도착을 넣으면서 다시 달라진 값 (이전: 당일 24927 · 820, 평시 24565 · 393 — bundle: false로 돌리면 그대로 나온다).
    // 고객은 자기 빌이 모두 접수되어야 받을 수 있어 미인도(빌마다 이벤트 2개 추가: 당일 206 → 236건, 평시 43 → 53건)와
    // "상품 미도착" VOC가 조금 늘었다. 빌 수는 그대로.
    expect([sim.bills, sim.events.length, sim.vocs.length]).toEqual([2768, 24987, 903]);
    const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
    expect([normal.bills, normal.events.length, normal.vocs.length]).toEqual([2754, 24585, 502]);
  });

  it('헤더의 모든 FLGT_NO가 flights에 있고 출발시각이 일치한다', () => {
    for (const s of [sim, simulateDay(DAY, { scenarios: [], seed: 7_777_777 })]) {
      const byNo = new Map(s.flights.map((f) => [f.FLGT_NO, f]));
      expect(byNo.size).toBe(s.flights.length); // 하루 안에서 편명은 겹치지 않는다
      expect(s.headers.size).toBeGreaterThan(0);
      for (const h of s.headers.values()) {
        const f = byNo.get(h.FLGT_NO!);
        expect(f, `${h.FLGT_NO} 없음`).toBeDefined();
        expect(f!.SCHD_DPTR_DTTM).toBe(h.DPTR_DTTM);
        expect(f!.DEST_NM).toBe(h.DEST_NM);
        expect(f!.BRDG_GATE_NO).toBe(h.BRDG_GATE_NO);
        expect(f!.TMNL_CD).toBe(h.DLV_GATE_CD === 'T2' ? 'T2' : h.DLV_GATE_CD === 'CON' ? 'CON' : 'T1');
      }
    }
  });

  it('행 형식: 출발 예정일은 계획 출발시각의 날짜, 계획 출발시각 순서', () => {
    for (const f of sim.flights) {
      expect(f.SCHD_DPTR_DTTM).toMatch(/^\d{12}$/);
      expect(f.DPTR_DT).toBe(f.SCHD_DPTR_DTTM.slice(0, 8));
      expect(f.DPTR_DT).toBe('20261214');
    }
    const times = sim.flights.map((f) => f.SCHD_DPTR_DTTM);
    expect(times).toEqual([...times].sort());
  });

  it('약 10%는 15~60분 지연(DLY)이고 나머지는 변경 출발시각이 없다', () => {
    const delayed = sim.flights.filter((f) => f.ESTM_DPTR_DTTM !== null);
    const ratio = delayed.length / sim.flights.length;
    expect(ratio).toBeGreaterThan(0.04);
    expect(ratio).toBeLessThan(0.18);
    for (const f of sim.flights) {
      if (f.ESTM_DPTR_DTTM === null) {
        expect(f.FLGT_STAT_CD).toBe('SCH');
        continue;
      }
      expect(f.FLGT_STAT_CD).toBe('DLY');
      const lateMin = (parseDbTime(f.ESTM_DPTR_DTTM) - parseDbTime(f.SCHD_DPTR_DTTM)) / MIN;
      expect(lateMin).toBeGreaterThanOrEqual(15);
      expect(lateMin).toBeLessThanOrEqual(60);
    }
  });

  it('같은 시드로 두 번 만들면 결과가 같다', () => {
    expect(simulateDay(DAY).flights).toEqual(sim.flights);
    expect(simulateDay(DAY, { seed: 42 }).flights).toEqual(simulateDay(DAY, { seed: 42 }).flights);
    expect(scheduleFor(NEXT)).toEqual(scheduleFor(NEXT));
    expect(scheduleFor(NEXT, 42)).toEqual(scheduleFor(NEXT, 42));
  });

  it('scheduleFor는 시뮬레이션 당일에는 SimResult.flights와 같은 스케줄을 준다', () => {
    expect(scheduleFor(DAY)).toEqual(sim.flights);
    expect(scheduleFor(DAY, 7_777_777)).toEqual(simulateDay(DAY, { scenarios: [], seed: 7_777_777 }).flights);
  });

  it('scheduleFor는 다른 날짜에 같은 규모의 비어 있지 않은 스케줄을 준다', () => {
    const next = scheduleFor(NEXT);
    expect(next.length).toBeGreaterThan(sim.flights.length * 0.7);
    expect(next.length).toBeLessThan(sim.flights.length * 1.3);
    expect(next.every((f) => f.DPTR_DT === '20261215')).toBe(true);
    expect(new Set(next.map((f) => f.FLGT_NO)).size).toBe(next.length);
    // 날짜 시드가 달라 당일과 다른 스케줄
    expect(next.map((f) => f.FLGT_NO)).not.toEqual(sim.flights.map((f) => f.FLGT_NO));
  });
});

describe('flightsAsOf — 조회 시각 기준 운항 상태', () => {
  const row = (over: Partial<ReturnType<typeof scheduleFor>[number]>) => ({
    FLGT_NO: 'KE081', DPTR_DT: '20261214', SCHD_DPTR_DTTM: '202612141500', ESTM_DPTR_DTTM: null,
    TMNL_CD: 'T2' as const, BRDG_GATE_NO: 'T2 250', FLGT_STAT_CD: 'SCH' as const, DEST_NM: '뉴욕', ...over,
  });
  const at = (s: string) => parseDbTime(s);

  it('출발시각이 지나면 DEP, 그 전에는 SCH', () => {
    const rows = [row({})];
    expect(flightsAsOf(rows, at('202612141459'))[0].FLGT_STAT_CD).toBe('SCH');
    expect(flightsAsOf(rows, at('202612141500'))[0].FLGT_STAT_CD).toBe('DEP');
  });

  it('지연편은 변경 출발시각까지 DLY, 그 뒤 DEP', () => {
    const rows = [row({ ESTM_DPTR_DTTM: '202612141540', FLGT_STAT_CD: 'DLY' })];
    expect(flightsAsOf(rows, at('202612141520'))[0].FLGT_STAT_CD).toBe('DLY'); // 계획 시각은 지났지만 아직 출발 전
    expect(flightsAsOf(rows, at('202612141540'))[0].FLGT_STAT_CD).toBe('DEP');
    expect(flightsAsOf(rows, at('202612141540'))[0].ESTM_DPTR_DTTM).toBe('202612141540');
  });

  it('결항편은 시각과 무관하게 CNL', () => {
    expect(flightsAsOf([row({ FLGT_STAT_CD: 'CNL' })], at('202612141800'))[0].FLGT_STAT_CD).toBe('CNL');
  });

  it('noDelay면 변경 출발시각을 지우고 계획 시각으로 판정한다 (평시 프로필)', () => {
    const rows = [row({ ESTM_DPTR_DTTM: '202612141540', FLGT_STAT_CD: 'DLY' })];
    const before = flightsAsOf(rows, at('202612141459'), { noDelay: true })[0];
    expect([before.ESTM_DPTR_DTTM, before.FLGT_STAT_CD]).toEqual([null, 'SCH']);
    expect(flightsAsOf(rows, at('202612141520'), { noDelay: true })[0].FLGT_STAT_CD).toBe('DEP');
    expect(rows[0].ESTM_DPTR_DTTM).toBe('202612141540'); // 입력은 바꾸지 않는다
  });

  it('다음 날 스케줄은 오늘 시각 기준으로 모두 출발 전', () => {
    const next = flightsAsOf(scheduleFor(Date.parse('2026-12-15T12:00:00+09:00')), at('202612141520'));
    expect(next.every((f) => f.FLGT_STAT_CD === 'SCH' || f.FLGT_STAT_CD === 'DLY')).toBe(true);
    expect(formatDbTime(at('202612141520'), 12)).toBe('202612141520');
  });
});

/* ───────── 인도장: 고객 수령 행동과 창구 대기열 ───────── */
/** 인도장 접수(P13) 뒤에 생기는 이벤트의 등록 프로그램: 인도, 미인도, 반입면장 등록 · 확정 */
const AFTER_GATE = new Set(['DL_CUST_DLV', 'DL_UNDLV', 'BO_RETN_DECL_REG', 'BO_RETN_DECL_CNFM']);
const SERVICE = (60 / 40) * MIN; // 기본 창구당 40건/시간 → 1건 1.5분

/** 빌 생성 · 창고 · 보세운송 · 인도장 접수(P13)까지의 이벤트 행 지문 */
function upToGateFingerprint(s: SimResult): [number, string] {
  const rows = s.events.filter((e) => !AFTER_GATE.has(e.row.REG_PGM_ID ?? '')).map((e) => JSON.stringify(e.row)).sort();
  return [rows.length, createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16)];
}

/** 빌별 P13 · P14 시각과 고객이 온 시각 */
function gateTimes(s: SimResult) {
  const p13 = new Map<string, number>();
  const p14 = new Map<string, number>();
  const p15 = new Set<string>();
  for (const e of s.events) {
    if (e.row.REG_PGM_ID === 'DL_GATE_RCEP') p13.set(e.row.BILL_NO, e.t);
    else if (e.row.REG_PGM_ID === 'DL_CUST_DLV') p14.set(e.row.BILL_NO, e.t);
    else if (e.row.REG_PGM_ID === 'DL_UNDLV') p15.add(e.row.BILL_NO);
  }
  const cust = new Map(s.truth.customerArrivals.map((c) => [c.billNo, c]));
  // 같은 고객(인도장 · 출국일 · 고객번호)의 마지막 접수 시각: 고객은 자기 빌이 모두 접수되어야 줄에 설 수 있다
  const lastOfCust = new Map<string, number>();
  const keyOf = (billNo: string) => {
    const h = s.headers.get(billNo)!;
    return `${h.DLV_GATE_CD}|${h.DPTR_DTTM!.slice(0, 8)}|${h.DLV_CUST_NO}`;
  };
  for (const [billNo, t] of p13) lastOfCust.set(keyOf(billNo), Math.max(lastOfCust.get(keyOf(billNo)) ?? -Infinity, t));
  /** 빌번호 → 그 고객의 마지막 빌이 접수된 시각 */
  const allIn = new Map([...p13.keys()].map((billNo) => [billNo, lastOfCust.get(keyOf(billNo))!]));
  return { p13, p14, p15, cust, allIn };
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
/** P13→P14 시간(분) 목록 */
const gateStayMin = (s: SimResult, only?: (billNo: string) => boolean) => {
  const { p13, p14 } = gateTimes(s);
  return [...p14].filter(([k]) => !only || only(k)).map(([k, t]) => (t - p13.get(k)!) / MIN);
};
const scaleCounters = (f: (o: GateOps) => number) =>
  Object.fromEntries(Object.entries(DEFAULT_GATE_OPS).map(([g, o]) => [g, { ...o, counters: f(o) }])) as Record<GateCode, GateOps>;
const actualDepOf = (s: SimResult) => new Map(s.flights.map((f) => [f.FLGT_NO, parseDbTime(f.ESTM_DPTR_DTTM ?? f.SCHD_DPTR_DTTM)]));

describe('시뮬레이터 인도장 — 고객 수령과 창구 대기열', () => {
  const sim = simulateDay(DAY);
  const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });

  it('인도장 접수(P13)까지의 이벤트는 창구 대기열 도입 전과 같다 (빌 1건 = 고객 1명일 때)', () => {
    // 창구 대기열을 넣기 전 코드로 같은 조건을 돌려 구한 지문 (행 수, 행 내용 해시).
    // 고객 묶음은 원패킹 뒤의 시각을 바꾸므로 bundle: false로 비교한다. 행 수는 묶음이 있어도 같다.
    expect(upToGateFingerprint(simulateDay(DAY, { bundle: false }))).toEqual([21754, '0afe07519e5d7007']);
    expect(upToGateFingerprint(simulateDay(DAY, { bundle: false, scenarios: [], seed: 7_777_777 }))).toEqual([21732, 'eb281be51a429832']);
    expect(upToGateFingerprint(simulateDay(DAY, { bundle: false, seed: 42, scale: 0.5 }))).toEqual([10795, '86706942a6590bdb']);
    expect(upToGateFingerprint(sim)[0]).toBe(21754);
    expect(upToGateFingerprint(normal)[0]).toBe(21732);
  });

  it('창구 설정을 바꿔도 인도장 접수(P13)까지의 이벤트와 고객이 오는 시각은 달라지지 않는다', () => {
    const half = simulateDay(DAY, { gateOps: scaleCounters((o) => Math.ceil(o.counters / 2)) });
    expect(upToGateFingerprint(half)).toEqual(upToGateFingerprint(sim));
    expect(half.truth.customerArrivals).toEqual(sim.truth.customerArrivals);
    expect(half.truth.goodsArrivals).toEqual(sim.truth.goodsArrivals);
  });

  it('기본 창구 운영값과 truth.gateOps', () => {
    expect(DEFAULT_GATE_OPS).toEqual({
      T1E: { counters: 6, perCounterPerHour: 40 }, T1W: { counters: 4, perCounterPerHour: 40 },
      CON: { counters: 3, perCounterPerHour: 40 }, T2: { counters: 5, perCounterPerHour: 40 },
    });
    expect(sim.truth.gateOps).toEqual(DEFAULT_GATE_OPS);
    // 일부 인도장만 주면 나머지는 기본값
    const one = simulateDay(DAY, { gateOps: { T2: { counters: 2, perCounterPerHour: 30 } } });
    expect(one.truth.gateOps).toEqual({ ...DEFAULT_GATE_OPS, T2: { counters: 2, perCounterPerHour: 30 } });
  });

  it('truth.goodsArrivals는 P13 이벤트와 일치하고 시각 순이다', () => {
    const { p13 } = gateTimes(sim);
    expect(sim.truth.goodsArrivals.length).toBe(p13.size);
    for (const g of sim.truth.goodsArrivals) {
      expect(g.t).toBe(p13.get(g.billNo));
      expect(g.gate).toBe(sim.headers.get(g.billNo)!.DLV_GATE_CD);
    }
    const ts = sim.truth.goodsArrivals.map((g) => g.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
  });

  it('고객이 오는 시각 = 실제 출발시각(지연 반영) − 선행시간: 중앙값 약 100분, 대부분 60~150분', () => {
    const dep = actualDepOf(sim);
    const sched = new Map(sim.flights.map((f) => [f.FLGT_NO, parseDbTime(f.SCHD_DPTR_DTTM)]));
    const leads = sim.truth.customerArrivals.map((c) => (dep.get(c.flightNo)! - c.t) / MIN).sort((a, b) => a - b);
    expect(leads.length).toBeGreaterThan(2000);
    // 분포 범위 40~165분 (실제 출발시각 기준). 지연을 반영하지 않으면 지연편 고객이 165분을 넘는다
    expect(leads[0]).toBeGreaterThanOrEqual(40);
    expect(leads[leads.length - 1]).toBeLessThanOrEqual(165);
    const median = leads[Math.floor(leads.length / 2)];
    expect(median).toBeGreaterThan(92);
    expect(median).toBeLessThan(108);
    expect(leads.filter((l) => l >= 60 && l <= 150).length / leads.length).toBeGreaterThan(0.85);
    // 지연편 고객은 계획 출발시각 기준으로 보면 그만큼 늦게 온다
    const delayed = sim.truth.customerArrivals.filter((c) => dep.get(c.flightNo)! > sched.get(c.flightNo)!);
    expect(delayed.length).toBeGreaterThan(50);
    const byActual = mean(delayed.map((c) => (dep.get(c.flightNo)! - c.t) / MIN));
    const bySched = mean(delayed.map((c) => (sched.get(c.flightNo)! - c.t) / MIN));
    expect(byActual).toBeGreaterThan(90);
    expect(byActual).toBeLessThan(112);
    expect(byActual - bySched).toBeGreaterThanOrEqual(15);
    // 헤더와 일치, 판매 전에는 오지 않는다
    for (const c of sim.truth.customerArrivals) {
      const h = sim.headers.get(c.billNo)!;
      expect(c.flightNo).toBe(h.FLGT_NO);
      expect(c.gate).toBe(h.DLV_GATE_CD);
      expect(c.t).toBeGreaterThanOrEqual(parseDbTime(h.SALE_DTTM) + 15 * MIN - 1000);
    }
  });

  it('인도(P14)는 고객과 물건이 모두 온 뒤 처리 1건 시간 이상 지나서 일어나고, 출발 전에 끝난다', () => {
    const { p13, p14, cust } = gateTimes(sim);
    const dep = actualDepOf(sim);
    expect(p14.size).toBeGreaterThan(2000);
    for (const [billNo, t] of p14) {
      const c = cust.get(billNo)!;
      expect(t - Math.max(c.t, p13.get(billNo)!)).toBeGreaterThanOrEqual(SERVICE - 1);
      expect(t).toBeLessThan(dep.get(c.flightNo)!);
    }
  });

  it('창구 처리량을 넘지 않는다: 한 인도장에서 처리 1건 시간 안에 끝나는 인도는 창구 수 이하', () => {
    const tight = simulateDay(DAY, { gateOps: scaleCounters((o) => Math.ceil(o.counters / 2)) });
    for (const s of [sim, tight]) {
      const { p14, cust } = gateTimes(s);
      for (const gate of ['T1E', 'T1W', 'CON', 'T2'] as const) {
        const done = [...p14].filter(([k]) => cust.get(k)!.gate === gate).map(([, t]) => t).sort((a, b) => a - b);
        // 평시(시나리오 없음) 창구 수 기준. T1E 인력 부족 시간대에는 더 적게 열리므로 이 한도보다 느슨할 수 없다
        const n = s.truth.gateOps[gate].counters;
        for (let i = 0; i + n < done.length; i++) expect(done[i + n] - done[i]).toBeGreaterThanOrEqual(SERVICE - 1);
      }
    }
  });

  it('모든 인도장의 창구를 절반으로 줄이면 P13→P14 평균 시간이 늘어난다', () => {
    const half = simulateDay(DAY, { gateOps: scaleCounters((o) => Math.ceil(o.counters / 2)) });
    const base = mean(gateStayMin(sim));
    const slow = mean(gateStayMin(half));
    expect(gateStayMin(half).length).toBe(gateStayMin(sim).length);
    expect(slow).toBeGreaterThan(base + 0.5); // 평균 30초 이상 증가
    // 빌 하나하나도 더 빨라지지는 않는다 (같은 순서, 더 적은 창구)
    const a = gateTimes(sim).p14, b = gateTimes(half).p14;
    for (const [k, t] of a) expect(b.get(k)!).toBeGreaterThanOrEqual(t);
  });

  it('창구가 충분하면(50개) 물건이 먼저 도착한 빌의 P13→P14 = 고객이 올 때까지의 시간 + 처리 1건 시간', () => {
    const wide = simulateDay(DAY, { gateOps: scaleCounters(() => 50) });
    const { p13, p14, cust, allIn } = gateTimes(wide);
    // 물건 도착 = 그 고객의 마지막 빌 접수 (빌 1건 고객은 자기 빌의 접수)
    const goodsFirst = [...p14.keys()].filter((k) => allIn.get(k)! < cust.get(k)!.t);
    expect(goodsFirst.length).toBeGreaterThan(500);
    for (const k of goodsFirst) {
      // 예: 물건 10:00 도착, 고객 10:20 도착, 1건 1.5분 → P14 10:21:30, P13→P14 = 21.5분
      expect((p14.get(k)! - p13.get(k)!) / MIN).toBeCloseTo((cust.get(k)!.t - p13.get(k)!) / MIN + 1.5, 6);
    }
    // 고객이 먼저 온 빌은 마지막 물건 도착 직후 줄에 서므로 마지막 접수 → P14 = 처리 1건 시간
    const custFirst = [...p14.keys()].filter((k) => allIn.get(k)! >= cust.get(k)!.t);
    expect(custFirst.length).toBeGreaterThan(0);
    for (const k of custFirst) expect((p14.get(k)! - allIn.get(k)!) / MIN).toBeCloseTo(1.5, 6);
    // 예: 같은 고객의 빌 2건이 10:00 · 10:40에 접수, 고객은 10:20 도착 → 둘 다 10:41:30 인도 (먼저 온 빌은 P13→P14 41.5분)
    expect(custFirst.filter((k) => p13.get(k)! < allIn.get(k)!).length).toBeGreaterThan(0);
  });

  it('창구가 1개면 온 순서대로 1건씩 처리한다 (T2, 1건 3분)', () => {
    const one = simulateDay(DAY, { gateOps: { T2: { counters: 1, perCounterPerHour: 20 } } });
    const { p14, cust, allIn } = gateTimes(one);
    const q = [...p14.keys()].filter((k) => cust.get(k)!.gate === 'T2')
      .map((k) => ({ join: Math.max(cust.get(k)!.t, allIn.get(k)!), done: p14.get(k)! }))
      .sort((a, b) => a.join - b.join || a.done - b.done);
    expect(q.length).toBeGreaterThan(100);
    // 손 계산과 같은 점화식: 끝 = max(줄 선 시각, 앞사람 끝) + 3분
    let prev = -Infinity;
    for (const x of q) {
      expect(x.done).toBeCloseTo(Math.max(x.join, prev) + 3 * MIN, 3);
      prev = x.done;
    }
  });

  it('미인도(P15) 규칙 유지: 출발 25분 전까지 물건(그 고객의 마지막 빌)이 오지 않으면 인도되지 않는다', () => {
    const { p13, p14, p15, cust, allIn } = gateTimes(sim);
    const dep = actualDepOf(sim);
    let late = 0, lateByOther = 0;
    for (const [billNo, own] of p13) {
      const d = dep.get(sim.headers.get(billNo)!.FLGT_NO!)!;
      const t = allIn.get(billNo)!;
      expect(p14.has(billNo) !== p15.has(billNo), `${billNo}는 인도 또는 미인도 중 하나`).toBe(true);
      if (t > d - 25 * MIN) {
        late += 1;
        if (own <= d - 25 * MIN) lateByOther += 1; // 이 빌은 제때 왔지만 같은 고객의 다른 빌이 늦음
        expect(p15.has(billNo)).toBe(true);
      } else if (p15.has(billNo)) {
        expect(cust.has(billNo)).toBe(false); // 물건은 제때 왔는데 미인도 = 고객이 오지 않음 (정답에도 없음)
      }
    }
    expect(late).toBeGreaterThan(0);
    expect(lateByOther).toBeGreaterThan(0);
  });

  it('시나리오 gateT1EStaff는 그 시간대 T1E 창구를 절반(올림)으로 줄인다 — 다른 인도장은 그대로', () => {
    // 줄이 생기도록 T1E 창구를 2개로 잡는다 → 시나리오 시간대(14:30~16:00)에는 1개
    const gateOps = { T1E: { counters: 2, perCounterPerHour: 40 } };
    const staff = [{ id: 'gateT1EStaff', label: '', from: '14:30', to: '16:00', enabled: true }];
    const off = simulateDay(DAY, { scenarios: [], gateOps });
    const on = simulateDay(DAY, { scenarios: staff, gateOps });
    expect(upToGateFingerprint(on)).toEqual(upToGateFingerprint(off));
    const a = gateTimes(off), b = gateTimes(on);
    const from = parseDbTime('202612141430'), to = parseDbTime('202612141600');
    let slower = 0;
    for (const [k, t] of a.p14) {
      const gate = a.cust.get(k)!.gate;
      if (gate !== 'T1E') expect(b.p14.get(k)).toBe(t);
      else {
        expect(b.p14.get(k)!).toBeGreaterThanOrEqual(t);
        if (b.p14.get(k)! > t) slower += 1;
        if (t < from) expect(b.p14.get(k)).toBe(t); // 시간대 전에 끝난 인도는 영향 없음
      }
    }
    expect(slower).toBeGreaterThan(10);
    // 시간대 안에서는 창구 1개만 일한다: 연속한 두 인도 사이가 처리 1건 시간(1.5분) 이상
    const inWindow = [...b.p14].filter(([k, t]) => b.cust.get(k)!.gate === 'T1E' && t - SERVICE >= from && t - SERVICE < to)
      .map(([, t]) => t).sort((x, y) => x - y);
    expect(inWindow.length).toBeGreaterThan(10);
    for (let i = 1; i < inWindow.length; i++) expect(inWindow[i] - inWindow[i - 1]).toBeGreaterThanOrEqual(SERVICE - 1);
  });

  it('같은 시드로 두 번 만들면 이벤트와 정답이 같다', () => {
    const again = simulateDay(DAY);
    expect(again.truth).toEqual(sim.truth);
    expect(again.events).toEqual(sim.events);
  });
});

/* ───────── 고객 묶음(인도장 고객번호)과 분할 도착 ───────── */
const hashOf = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
/** 고객 묶음 키: 인도장 · 출국일 · 고객번호 */
const custKeyOf = (s: SimResult, billNo: string) => {
  const h = s.headers.get(billNo)!;
  return `${h.DLV_GATE_CD}|${h.DPTR_DTTM!.slice(0, 8)}|${h.DLV_CUST_NO}`;
};
/** 고객 묶음 키 → 빌번호 목록 */
function customersOf(s: SimResult): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const billNo of s.headers.keys()) {
    const k = custKeyOf(s, billNo);
    m.set(k, [...(m.get(k) ?? []), billNo]);
  }
  return m;
}
/** 빌 2건 이상이 접수된 고객 수와, 그중 접수일시(분 단위)가 두 가지 이상인 고객 수 */
function splitStats(s: SimResult) {
  const minuteOf = new Map<string, string>();
  for (const e of s.events) if (e.row.REG_PGM_ID === 'DL_GATE_RCEP') minuteOf.set(e.row.BILL_NO, e.row.CHG_HIST_TM.slice(0, 12));
  let multi = 0, split = 0;
  for (const bills of customersOf(s).values()) {
    const minutes = bills.filter((b) => minuteOf.has(b)).map((b) => minuteOf.get(b)!);
    if (minutes.length < 2) continue;
    multi += 1;
    if (new Set(minutes).size >= 2) split += 1;
  }
  return { multi, split, ratio: split / multi };
}

describe('시뮬레이터 고객 묶음 — 인도장 고객번호', () => {
  const sim = simulateDay(DAY);
  const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });

  it('모든 헤더에 고객번호가 있다 (영문 1자 + 4자리 순번)', () => {
    for (const s of [sim, normal]) {
      expect(s.headers.size).toBe(s.bills);
      for (const h of s.headers.values()) expect(h.DLV_CUST_NO, h.BILL_NO).toMatch(/^[A-Z]\d{4}$/);
    }
    // 인도장 · 출국일별로 A0001부터 빈 번호 없이 붙는다
    for (const gate of ['T1E', 'T1W', 'CON', 'T2']) {
      const nos = [...new Set([...sim.headers.values()].filter((h) => h.DLV_GATE_CD === gate).map((h) => h.DLV_CUST_NO!))].sort();
      expect(nos.length).toBeGreaterThan(50);
      expect(nos[0]).toBe('A0001');
      expect(nos[nos.length - 1]).toBe(`A${String(nos.length).padStart(4, '0')}`);
    }
  });

  it('같은 고객(인도장 · 출국일 · 고객번호)의 빌은 편명과 고객이 오는 시각이 같다', () => {
    for (const s of [sim, normal]) {
      const custAt = new Map(s.truth.customerArrivals.map((c) => [c.billNo, c.t]));
      let multi = 0, compared = 0;
      for (const bills of customersOf(s).values()) {
        if (bills.length < 2) continue;
        multi += 1;
        expect(new Set(bills.map((b) => s.headers.get(b)!.FLGT_NO)).size).toBe(1);
        const ts = bills.filter((b) => custAt.has(b)).map((b) => custAt.get(b)!);
        if (ts.length >= 2) compared += 1;
        expect(new Set(ts).size).toBeLessThanOrEqual(1);
      }
      expect(multi).toBeGreaterThan(200);
      expect(compared).toBeGreaterThan(200); // 비교할 것이 없어서 통과하는 일이 없게
    }
  });

  it('같은 고객의 빌은 판매형태가 같고 판매 시각이 30분 안에 모여 있다 (한 번의 쇼핑)', () => {
    for (const s of [sim, normal]) {
      let multi = 0;
      for (const bills of customersOf(s).values()) {
        if (bills.length < 2) continue;
        multi += 1;
        const hs = bills.map((b) => s.headers.get(b)!);
        expect(new Set(hs.map((h) => h.SALE_TYPE_CD)).size).toBe(1);
        const ts = hs.map((h) => parseDbTime(h.SALE_DTTM));
        expect(Math.max(...ts) - Math.min(...ts)).toBeLessThanOrEqual(30 * MIN);
      }
      expect(multi).toBeGreaterThan(200);
    }
  });

  it('묶음 크기: 1건 묶음에 든 빌이 전체 빌의 30~60% (고객 수로는 60~80%), 가장 큰 묶음은 15건 이하', () => {
    for (const s of [sim, normal]) {
      const sizes = [...customersOf(s).values()].map((b) => b.length);
      const singles = sizes.filter((n) => n === 1).length;
      // 빌 기준. 2026-12-14 기본 시드: 1474 ÷ 2768 = 53.3%, 평시 1455 ÷ 2754 = 52.8%
      expect(singles / s.bills).toBeGreaterThanOrEqual(0.3);
      expect(singles / s.bills).toBeLessThanOrEqual(0.6);
      // 고객 기준. 뽑는 분포는 1건 45%지만 판매 시각이 가까운 이웃이 없으면 1건이 되므로 더 높다 (73.5% · 72.8%)
      expect(singles / sizes.length).toBeGreaterThanOrEqual(0.6);
      expect(singles / sizes.length).toBeLessThanOrEqual(0.8);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(15);
      expect(sizes.filter((n) => n >= 4).length).toBeGreaterThan(0);
    }
  });

  it('고객이 오는 시각은 그 고객의 모든 빌 판매 15분 뒤 이후다', () => {
    const custAt = new Map(sim.truth.customerArrivals.map((c) => [c.billNo, c.t]));
    for (const [billNo, t] of custAt) expect(t).toBeGreaterThanOrEqual(parseDbTime(sim.headers.get(billNo)!.SALE_DTTM) + 15 * MIN - 1000);
  });

  it('같은 시드로 두 번 만들면 고객번호도 같다', () => {
    expect([...simulateDay(DAY).headers.values()]).toEqual([...sim.headers.values()]);
    const a = simulateDay(DAY, { seed: 42 }), b = simulateDay(DAY, { seed: 42 });
    expect([...a.headers.values()]).toEqual([...b.headers.values()]);
    expect(a.events).toEqual(b.events);
  });

  it('고객 묶음은 별도 난수 흐름을 쓴다: 빌 · 헤더(고객번호 제외)는 묶음 도입 전과 같다', () => {
    // 고객 묶음을 넣기 전 코드로 같은 조건을 돌려 구한 값 (헤더에서 DLV_CUST_NO를 뺀 해시)
    const bare = (s: SimResult) => hashOf([...s.headers.values()].map(({ DLV_CUST_NO: _, ...rest }) => rest));
    expect(bare(sim)).toBe('98b7cc6bbf6b2e49');
    expect(bare(normal)).toBe('8d2b31a12bbee5a3');
    expect(bare(simulateDay(DAY, { seed: 42, scale: 0.5 }))).toBe('d8f075ea42160fff');
  });

  it('bundle: false(빌 1건 = 고객 1명)면 이력 · 정답 · VOC가 묶음 도입 전과 완전히 같다', () => {
    // 고객 묶음을 넣기 전 코드로 같은 조건을 돌려 구한 값: [빌 수, 이벤트 수, VOC 수, 이벤트 해시, 정답 해시, VOC 해시]
    const fp = (s: SimResult) => [s.bills, s.events.length, s.vocs.length, hashOf(s.events), hashOf(s.truth), hashOf(s.vocs)];
    expect(fp(simulateDay(DAY, { bundle: false }))).toEqual([2768, 24927, 820, 'c5b11afb5025d5ba', 'b63cd8a2585c6ed0', '6e7bd79e48d9f6e7']);
    expect(fp(simulateDay(DAY, { bundle: false, scenarios: [], seed: 7_777_777 }))).toEqual([2754, 24565, 393, 'c38d664ef997a38c', '773f80e49a8bf8d4', '8e61de3324210d54']);
    expect(fp(simulateDay(DAY, { bundle: false, seed: 42, scale: 0.5 }))).toEqual([1356, 12222, 284, '6eed4db903a49875', '96d8f4f6ed05e6a3', '792de5b0ed070c9b']);
    const solo = simulateDay(DAY, { bundle: false });
    expect(new Set([...solo.headers.keys()].map((b) => custKeyOf(solo, b))).size).toBe(solo.bills);
  });
});

describe('시뮬레이터 분할 도착 — 같은 고객의 빌이 인도장에 나뉘어 접수된다', () => {
  const sim = simulateDay(DAY);
  const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
  const NO_SPLIT = { onePackBatch: 0, other: 0 };

  it('빌 2건 이상 고객 중 접수일시(분)가 두 가지 이상인 고객은 5~40%', () => {
    // 당일(정체 시나리오 있음): 42 ÷ 530 = 7.9%
    const st = splitStats(sim);
    expect(st.multi).toBeGreaterThan(200);
    expect(st.ratio).toBeGreaterThanOrEqual(0.05);
    expect(st.ratio).toBeLessThanOrEqual(0.4);
    // 평시(시나리오 없음)에는 '그 밖' 확률 5%만 남는다: 22 ÷ 542 = 4.1%
    const base = splitStats(normal);
    expect(base.multi).toBeGreaterThan(200);
    expect(base.ratio).toBeGreaterThanOrEqual(0.02);
    expect(base.ratio).toBeLessThanOrEqual(0.1);
  });

  it('분할 확률을 0으로 둬도 미인도 건수는 묶음 도입 전에서 크게 벗어나지 않는다 (당일 206 → 239건, 평시 43 → 45건)', () => {
    const undelivered = (s: SimResult) => s.events.filter((e) => e.row.REG_PGM_ID === 'DL_UNDLV').length;
    // 고정값: 묶는 방식을 바꾸면 이 수가 달라진다. 크게 늘면 일찍 팔린 빌이 늦게 팔린 빌을 오래 기다리는 묶음이 생긴 것이다
    expect(undelivered(simulateDay(DAY, { bundle: false }))).toBe(206);
    expect(undelivered(simulateDay(DAY, { split: NO_SPLIT }))).toBe(239);
    expect(undelivered(sim)).toBe(236);
    expect(undelivered(simulateDay(DAY, { bundle: false, scenarios: [], seed: 7_777_777 }))).toBe(43);
    expect(undelivered(simulateDay(DAY, { split: NO_SPLIT, scenarios: [], seed: 7_777_777 }))).toBe(45);
    expect(undelivered(normal)).toBe(53);
  });

  it('분할 확률을 모두 0으로 두면 분할 고객이 없다 (같은 고객의 빌은 같은 분에 접수)', () => {
    for (const o of [{}, { scenarios: [], seed: 7_777_777 }]) {
      const st = splitStats(simulateDay(DAY, { ...o, split: NO_SPLIT }));
      expect(st.multi).toBeGreaterThan(200);
      expect(st.split).toBe(0);
    }
  });

  it('원패킹 일괄 처리 시나리오가 있으면 없을 때보다 분할 고객이 많다', () => {
    const off = simulateDay(DAY, { scenarios: [] });
    const on = simulateDay(DAY, { scenarios: [{ id: 'onePackBatch', label: '', from: '13:50', to: '15:10', enabled: true }] });
    expect(splitStats(on).split).toBeGreaterThan(splitStats(off).split);
  });

  it('분할 확률은 고객 묶음 구성(고객번호)을 바꾸지 않는다', () => {
    const none = simulateDay(DAY, { split: NO_SPLIT });
    expect([...none.headers.values()]).toEqual([...sim.headers.values()]);
  });

  it('고객 묶음은 모든 빌이 접수된 뒤에 인도된다: 인도(P14)는 그 고객의 마지막 접수 뒤', () => {
    const { p13, p14 } = gateTimes(sim);
    let checked = 0;
    for (const bills of customersOf(sim).values()) {
      const arrived = bills.filter((b) => p13.has(b));
      if (arrived.length < 2) continue;
      const last = Math.max(...arrived.map((b) => p13.get(b)!));
      for (const b of arrived) {
        if (!p14.has(b)) continue;
        checked += 1;
        expect(p14.get(b)!).toBeGreaterThanOrEqual(last + SERVICE - 1);
      }
      // 한 고객의 빌은 모두 인도되거나 모두 미인도다
      expect(new Set(arrived.map((b) => p14.has(b))).size).toBe(1);
    }
    expect(checked).toBeGreaterThan(300);
  });
});

describe('시뮬레이터 설정(SimConfig) — 기본 설정은 지금 하루와 같다', () => {
  const sim = simulateDay(DAY);
  const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
  const full = (s: SimResult) => [s.bills, hashOf(s.events), hashOf([...s.headers.values()]), hashOf(s.vocs), hashOf(s.flights), hashOf(s.truth)];
  const withConfig = (f: (c: SimConfig) => void): SimConfig => {
    const c: SimConfig = JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG));
    f(c);
    return c;
  };

  it('기존 상수 이름과 값이 그대로다 (shared 기본값에서 만든다)', () => {
    expect(DEFAULT_SCENARIOS.map((s) => [s.id, s.from, s.to, s.enabled])).toEqual(DEFAULT_SIM_CONFIG.scenarios.map((s) => [s.id, s.from, s.to, s.enabled]));
    expect(DEFAULT_SCENARIOS[0]).toEqual({ id: 'dispatchT1', label: '통물→T1 보세운송 배차 간격 20분 → 45분 (소형 차량 대체, 적재 34 → 16건)', from: '13:20', to: '15:40', enabled: true });
    expect(DEFAULT_SPLIT_PROB).toEqual({ onePackBatch: 0.3, other: 0.05 });
    expect(DEFAULT_GATE_OPS).toEqual(DEFAULT_SIM_CONFIG.gateOps);
    // 사본이다: 내보낸 상수를 바꿔도 shared 기본값은 그대로
    expect(DEFAULT_GATE_OPS).not.toBe(DEFAULT_SIM_CONFIG.gateOps);
    expect(DEFAULT_SCENARIOS).not.toBe(DEFAULT_SIM_CONFIG.scenarios);
  });

  it('기본 설정의 실황 = simulateDay(day) (빌 · 이벤트 · 헤더 · VOC · 운항 · 정답 모두)', () => {
    const { live } = simOptionsOf(DEFAULT_SIM_CONFIG);
    expect(full(simulateDay(DAY, live))).toEqual(full(sim));
    // 설정을 넣기 전 코드(5-sim-settings step 0 이전)로 구한 고정값: [빌 수, 이벤트 · 헤더 · VOC · 운항 · 정답 해시]
    expect(full(sim)).toEqual([2768, 'ed6c52cbafd679ea', 'dcd98d86d9ff4826', '1a227ad1ce4c0263', 'e04e257df917aedf', '106bbaf72c2cee45']);
  });

  it('기본 설정의 평시 = simulateDay(day, { scenarios: [], seed: 7_777_777 })', () => {
    const { normal: n } = simOptionsOf(DEFAULT_SIM_CONFIG);
    expect(n.seed).toBe(7_777_777);
    expect(n.scenarios).toEqual([]);
    expect(full(simulateDay(DAY, n))).toEqual(full(normal));
    expect(full(normal)).toEqual([2754, '0d9ebc86f602cab9', '27609fb9f01d8aea', 'fef4459e6ac7b095', 'cb3d667e834bde15', '932f0e83ab5b5d2a']);
  });

  it('평시는 시나리오만 끄고 시드를 고정하며, 나머지(판매량 · 지연 · 창구 · 분할 · 묶음)는 실황과 같다', () => {
    const c = withConfig((c) => {
      c.seed = 42; c.salesScale = 1.5; c.flightDelayRate = 0.2;
      c.gateOps.T2 = { counters: 2, perCounterPerHour: 30 };
      c.split = { onePackBatch: 0.5, other: 0.1 };
      c.bundleSize = { one: 60, twoToThree: 30, fourToEight: 10, ninePlus: 0 };
    });
    const { live, normal: n } = simOptionsOf(c);
    expect(live.seed).toBe(42);
    expect(live.scenarios).toEqual(c.scenarios);
    expect(n.seed).toBe(7_777_777);
    expect(n.scenarios).toEqual([]);
    const { seed: _a, scenarios: _b, ...liveRest } = live;
    const { seed: _c, scenarios: _d, ...normalRest } = n;
    expect(normalRest).toEqual(liveRest);
    expect(liveRest).toEqual({
      scale: 1.5, flightDelayRate: 0.2, gateOps: c.gateOps, split: c.split, bundleSize: c.bundleSize,
    });
  });

  it('seedFor: 시드가 null이면 날짜 시드(YYYYMMDD), 있으면 그 값', () => {
    expect(simOptionsOf(DEFAULT_SIM_CONFIG).seedFor(DAY)).toBe(20261214);
    expect(simOptionsOf(withConfig((c) => { c.seed = 42; })).seedFor(DAY)).toBe(42);
    expect(full(simulateDay(DAY, simOptionsOf(withConfig((c) => { c.seed = 42; })).live))).toEqual(full(simulateDay(DAY, { seed: 42 })));
  });

  it('판매량 배율 2면 빌이 늘어난다', () => {
    const big = simulateDay(DAY, simOptionsOf(withConfig((c) => { c.salesScale = 2; })).live);
    expect(big.bills).toBeGreaterThan(sim.bills * 1.8);
  });

  it('시나리오를 모두 끄면 정체 시나리오 시간대(13:00~16:00)의 단계 체류가 줄어든다', () => {
    const off = simulateDay(DAY, simOptionsOf(withConfig((c) => { for (const s of c.scenarios) s.enabled = false; })).live);
    /** 13:00~16:00에 시작한 단계의 평균 체류(분): 같은 빌의 다음 이력까지 */
    const meanStay = (s: SimResult) => {
      const byBill = new Map<string, number[]>();
      for (const e of s.events) byBill.set(e.row.BILL_NO, [...(byBill.get(e.row.BILL_NO) ?? []), e.t]);
      const from = parseDbTime('202612141300'), to = parseDbTime('202612141600');
      const stays: number[] = [];
      for (const ts of byBill.values()) for (let i = 0; i + 1 < ts.length; i++) if (ts[i] >= from && ts[i] < to) stays.push((ts[i + 1] - ts[i]) / MIN);
      return { n: stays.length, mean: mean(stays) };
    };
    const a = meanStay(sim), b = meanStay(off);
    expect(a.n).toBeGreaterThan(1000);
    expect(b.n).toBeGreaterThan(1000);
    expect(b.mean).toBeLessThan(a.mean);
  });

  it('운항 지연 비율 0이면 지연 편이 없다 (scheduleFor도 같다)', () => {
    const c = withConfig((c) => { c.flightDelayRate = 0; });
    const none = simulateDay(DAY, simOptionsOf(c).live);
    expect(none.flights.length).toBe(sim.flights.length);
    expect(none.flights.filter((f) => f.ESTM_DPTR_DTTM !== null || f.FLGT_STAT_CD === 'DLY')).toHaveLength(0);
    expect(sim.flights.filter((f) => f.ESTM_DPTR_DTTM !== null).length).toBeGreaterThan(0);
    expect(scheduleFor(NEXT, undefined, { flightDelayRate: 0 }).filter((f) => f.ESTM_DPTR_DTTM !== null)).toHaveLength(0);
    expect(scheduleFor(DAY, undefined, { flightDelayRate: 0 })).toEqual(none.flights);
    // 지연 비율을 주지 않으면 지금과 같다
    expect(scheduleFor(DAY, undefined, { flightDelayRate: 0.1 })).toEqual(scheduleFor(DAY));
    expect(scheduleFor(DAY, undefined, {})).toEqual(sim.flights);
    expect(hashOf(scheduleFor(NEXT))).toBe('cffe888c74b6bad8'); // 설정을 넣기 전 코드로 구한 다음 날 스케줄
  });

  it('운항 지연 비율을 바꿔도 편 목록(편명 · 계획 출발)과 빌 · 헤더는 그대로다', () => {
    const more = simulateDay(DAY, { flightDelayRate: 0.4 });
    expect(more.flights.map((f) => [f.FLGT_NO, f.SCHD_DPTR_DTTM])).toEqual(sim.flights.map((f) => [f.FLGT_NO, f.SCHD_DPTR_DTTM]));
    expect(more.flights.filter((f) => f.ESTM_DPTR_DTTM !== null).length).toBeGreaterThan(sim.flights.filter((f) => f.ESTM_DPTR_DTTM !== null).length);
    expect(more.bills).toBe(sim.bills);
  });

  it('분할 확률 0이면 분할 고객이 없다', () => {
    const st = splitStats(simulateDay(DAY, simOptionsOf(withConfig((c) => { c.split = { onePackBatch: 0, other: 0 }; })).live));
    expect(st.multi).toBeGreaterThan(200);
    expect(st.split).toBe(0);
    expect(splitStats(sim).split).toBeGreaterThan(0);
  });

  it('묶음 분포 1건 100%면 고객 수 = 빌 수', () => {
    const solo = simulateDay(DAY, simOptionsOf(withConfig((c) => { c.bundleSize = { one: 100, twoToThree: 0, fourToEight: 0, ninePlus: 0 }; })).live);
    expect(solo.bills).toBe(sim.bills);
    expect(customersOf(solo).size).toBe(solo.bills);
    expect(customersOf(sim).size).toBeLessThan(sim.bills); // 기본은 묶음이 있다
  });

  it('묶음 분포를 큰 쪽으로 옮기면 고객 수가 줄어든다', () => {
    const big = simulateDay(DAY, { bundleSize: { one: 0, twoToThree: 0, fourToEight: 50, ninePlus: 50 } });
    expect(customersOf(big).size).toBeLessThan(customersOf(sim).size);
  });
});

describe('여러 날 시뮬레이션 — 날 i의 옵션 (simDayOptionsOf)', () => {
  /** 2026-12-14(월) 0시 */
  const MON = Date.parse('2026-12-14T00:00:00+09:00');
  const withConfig = (f: (c: SimConfig) => void): SimConfig => {
    const c: SimConfig = JSON.parse(JSON.stringify(DEFAULT_SIM_CONFIG));
    f(c);
    return c;
  };

  it('기본 설정 날 0 = simOptionsOf와 같다 (배율 1 × 1 = 1, 시드 없음 → 날짜 시드)', () => {
    const d = simDayOptionsOf(DEFAULT_SIM_CONFIG, MON + 15 * 60 * MIN, 0); // day0은 그날 아무 시각이어도 된다
    const o = simOptionsOf(DEFAULT_SIM_CONFIG);
    expect(d.dayMs).toBe(MON);
    expect(d.seed).toBe(20261214);
    expect(d.live).toEqual(o.live);
    expect(d.normal).toEqual(o.normal);
  });

  it('날 2(수): 시드 1234 + 2 = 1236, 배율 1.5 × 수 2 = 3, 평시는 시드 고정 · 배율 같음', () => {
    const c = withConfig((c) => { c.seed = 1234; c.salesScale = 1.5; c.weekdayScale.wed = 2; c.weekdayScale.mon = 0.5; });
    const d = simDayOptionsOf(c, MON, 2);
    expect(d.dayMs).toBe(MON + 2 * 86_400_000);
    expect(formatDbTime(d.dayMs, 8)).toBe('20261216');
    expect(d.seed).toBe(1236);
    expect(d.live.seed).toBe(1236);
    expect(d.live.scale).toBe(3);
    expect(d.normal.seed).toBe(7_777_777);
    expect(d.normal.scale).toBe(3);
    expect(d.normal.scenarios).toEqual([]);
    // 날 0(월): 1234, 1.5 × 0.5 = 0.75
    const d0 = simDayOptionsOf(c, MON, 0);
    expect([d0.seed, d0.live.scale, d0.normal.scale]).toEqual([1234, 0.75, 0.75]);
  });

  it('시드가 null이면 그날 날짜 시드 (live.seed는 넣지 않는다)', () => {
    const d = simDayOptionsOf(DEFAULT_SIM_CONFIG, MON, 1);
    expect(d.seed).toBe(20261215);
    expect('seed' in d.live).toBe(false);
    // 그날 운항편 = scheduleFor(그날, 그 시드)
    expect(simulateDay(d.dayMs, d.live).flights).toEqual(scheduleFor(d.dayMs, d.seed, { flightDelayRate: 0.1 }));
  });
});
