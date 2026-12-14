import { describe, expect, it } from 'vitest';
import { formatDbTime, parseDbTime } from '@ax/shared';
import { flightsAsOf, scheduleFor, simulateDay } from './sim.js';

const MIN = 60_000;
const DAY = Date.parse('2026-12-14T12:00:00+09:00');
const NEXT = DAY + 86_400_000;

describe('시뮬레이터 운항편', () => {
  const sim = simulateDay(DAY);

  it('기존 빌·이벤트·VOC 수는 운항편 추가 전과 같다 (난수 호출 순서 유지)', () => {
    // 운항편 추가 전 같은 날짜로 돌려 확인한 값
    expect([sim.bills, sim.events.length, sim.vocs.length]).toEqual([2768, 24945, 501]);
    const normal = simulateDay(DAY, { scenarios: [], seed: 7_777_777 });
    expect([normal.bills, normal.events.length, normal.vocs.length]).toEqual([2754, 24565, 152]);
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
