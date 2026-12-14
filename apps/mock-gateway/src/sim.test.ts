import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { formatDbTime, parseDbTime, type GateCode } from '@ax/shared';
import { DEFAULT_GATE_OPS, flightsAsOf, scheduleFor, simulateDay, type GateOps, type SimResult } from './sim.js';

const MIN = 60_000;
const DAY = Date.parse('2026-12-14T12:00:00+09:00');
const NEXT = DAY + 86_400_000;

describe('시뮬레이터 운항편', () => {
  const sim = simulateDay(DAY);

  it('빌 수는 운항편 추가 전과 같고, 이벤트·VOC 수는 창구 대기열 도입 후 값으로 고정된다', () => {
    // 빌 수: 운항편 추가 전 같은 날짜로 돌려 확인한 값 (그대로).
    // 이벤트 · VOC 수: 인도 시각을 창구 대기열로 정하고 고객 선행시간을 바꾸면서 달라진 값
    // (이전: 당일 24945 · 501, 평시 24565 · 152). 인도장 접수(P13)까지는 아래 테스트가 따로 고정한다.
    expect([sim.bills, sim.events.length, sim.vocs.length]).toEqual([2768, 24927, 820]);
    const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
    expect([normal.bills, normal.events.length, normal.vocs.length]).toEqual([2754, 24565, 393]);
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
  return { p13, p14, p15, cust };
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

  it('인도장 접수(P13)까지의 이벤트는 창구 대기열 도입 전과 같다', () => {
    // 창구 대기열을 넣기 전 코드로 같은 조건을 돌려 구한 지문 (행 수, 행 내용 해시)
    expect(upToGateFingerprint(sim)).toEqual([21754, '0afe07519e5d7007']);
    expect(upToGateFingerprint(normal)).toEqual([21732, 'eb281be51a429832']);
    expect(upToGateFingerprint(simulateDay(DAY, { seed: 42, scale: 0.5 }))).toEqual([10795, '86706942a6590bdb']);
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
    const { p13, p14, cust } = gateTimes(wide);
    const goodsFirst = [...p14.keys()].filter((k) => p13.get(k)! < cust.get(k)!.t);
    expect(goodsFirst.length).toBeGreaterThan(500);
    for (const k of goodsFirst) {
      // 예: 물건 10:00 도착, 고객 10:20 도착, 1건 1.5분 → P14 10:21:30, P13→P14 = 21.5분
      expect((p14.get(k)! - p13.get(k)!) / MIN).toBeCloseTo((cust.get(k)!.t - p13.get(k)!) / MIN + 1.5, 6);
    }
    // 고객이 먼저 온 빌은 물건 도착 직후 줄에 서므로 P13→P14 = 처리 1건 시간
    const custFirst = [...p14.keys()].filter((k) => p13.get(k)! >= cust.get(k)!.t);
    expect(custFirst.length).toBeGreaterThan(0);
    for (const k of custFirst) expect((p14.get(k)! - p13.get(k)!) / MIN).toBeCloseTo(1.5, 6);
  });

  it('창구가 1개면 온 순서대로 1건씩 처리한다 (T2, 1건 3분)', () => {
    const one = simulateDay(DAY, { gateOps: { T2: { counters: 1, perCounterPerHour: 20 } } });
    const { p13, p14, cust } = gateTimes(one);
    const q = [...p14.keys()].filter((k) => cust.get(k)!.gate === 'T2')
      .map((k) => ({ join: Math.max(cust.get(k)!.t, p13.get(k)!), done: p14.get(k)! }))
      .sort((a, b) => a.join - b.join || a.done - b.done);
    expect(q.length).toBeGreaterThan(100);
    // 손 계산과 같은 점화식: 끝 = max(줄 선 시각, 앞사람 끝) + 3분
    let prev = -Infinity;
    for (const x of q) {
      expect(x.done).toBeCloseTo(Math.max(x.join, prev) + 3 * MIN, 3);
      prev = x.done;
    }
  });

  it('미인도(P15) 규칙 유지: 출발 25분 전까지 물건이 오지 않으면 인도되지 않는다', () => {
    const { p13, p14, p15, cust } = gateTimes(sim);
    const dep = actualDepOf(sim);
    let late = 0;
    for (const [billNo, t] of p13) {
      const d = dep.get(sim.headers.get(billNo)!.FLGT_NO!)!;
      expect(p14.has(billNo) !== p15.has(billNo), `${billNo}는 인도 또는 미인도 중 하나`).toBe(true);
      if (t > d - 25 * MIN) {
        late += 1;
        expect(p15.has(billNo)).toBe(true);
      } else if (p15.has(billNo)) {
        expect(cust.has(billNo)).toBe(false); // 물건은 제때 왔는데 미인도 = 고객이 오지 않음 (정답에도 없음)
      }
    }
    expect(late).toBeGreaterThan(0);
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
