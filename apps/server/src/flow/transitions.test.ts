import { describe, expect, it } from 'vitest';
import { parseDbTime } from '@ax/shared';
import type { BillState, Segment } from '../store.js';
import { countTransitions, FlowAccumulator, flowRowOf, type FlowBillRow } from './transitions.js';

const MIN = 60_000;
const at = (hm: string) => parseDbTime(`20261216${hm.replace(':', '')}`);
const r = (key: string, nodes: FlowBillRow['nodes'], saleType: FlowBillRow['saleType'] = '대면', gate: FlowBillRow['gate'] = 'T1E'): FlowBillRow =>
  ({ key, nodes, saleType, gate });

describe('countTransitions — 직전 수집 행 → 이번 수집 행의 구간 이동 건수', () => {
  it('빌 3건 손계산: 한 칸 이동 · 여러 칸 건너 인도까지 · 새 빌', () => {
    // B1: shop → shopwh (대면, T1E) — 1건
    // B2: tcenter → t2g1 → gT1E → 인도 (전시통물, T1E) — 수집 사이에 세 번 움직였다 → 3건
    // B3: 직전에 없던 빌이 shop에 나타남 (대면, 인도장 모름) → start → shop 1건
    const prev = [r('B1', ['shop']), r('B2', ['tcenter'], '전시통물')];
    const next = [
      r('B1', ['shop', 'shopwh']),
      r('B2', ['tcenter', 't2g1', 'gT1E', 'delivered'], '전시통물'),
      r('B3', ['shop'], '대면', null),
    ];
    expect(countTransitions(prev, next)).toEqual([
      { from: 'start', to: 'shop', count: 1, bySaleType: { 대면: 1 }, byGate: { unknown: 1 } },
      { from: 'shop', to: 'shopwh', count: 1, bySaleType: { 대면: 1 }, byGate: { T1E: 1 } },
      { from: 'tcenter', to: 't2g1', count: 1, bySaleType: { 전시통물: 1 }, byGate: { T1E: 1 } },
      { from: 't2g1', to: 'gT1E', count: 1, bySaleType: { 전시통물: 1 }, byGate: { T1E: 1 } },
      { from: 'gT1E', to: 'delivered', count: 1, bySaleType: { 전시통물: 1 }, byGate: { T1E: 1 } },
    ]);
  });

  it('같은 이동은 합치고 판매형태 · 인도장별로 나눠 센다 (판매형태를 모르면 unknown)', () => {
    const prev = [r('B1', ['shop']), r('B2', ['shop']), r('B3', ['shop'])];
    const next = [r('B1', ['shop', 'shopwh']), r('B2', ['shop', 'shopwh'], '전시점', 'T2'), r('B3', ['shop', 'shopwh'], null, 'T2')];
    expect(countTransitions(prev, next)).toEqual([
      { from: 'shop', to: 'shopwh', count: 3, bySaleType: { 대면: 1, 전시점: 1, unknown: 1 }, byGate: { T1E: 1, T2: 2 } },
    ]);
  });

  it('구간 수가 그대로면 구간 이름이 바뀌어도(헤더를 늦게 받아 다시 판정) 이동이 아니다', () => {
    expect(countTransitions([r('B1', ['shop'])], [r('B1', ['tcenter'], '전시통물')])).toEqual([]);
  });

  it('구간을 모르는 칸(null)은 건너뛴다: shopwh → (인도장 모름) → gT2는 shopwh → gT2 1건', () => {
    const prev = [r('B1', ['shopwh', null])];
    const next = [r('B1', ['shopwh', null, 'gT2'], '대면', 'T2')];
    expect(countTransitions(prev, next)).toEqual([
      { from: 'shopwh', to: 'gT2', count: 1, bySaleType: { 대면: 1 }, byGate: { T2: 1 } },
    ]);
  });

  it('직전에 있던 빌이 구간을 모르는 칸뿐이었으면 처음 알게 된 구간은 start에서 온 것으로 센다', () => {
    expect(countTransitions([r('B1', [null])], [r('B1', [null, 'gT1E'])])).toEqual([
      { from: 'start', to: 'gT1E', count: 1, bySaleType: { 대면: 1 }, byGate: { T1E: 1 } },
    ]);
  });

  it('같은 구간으로 이어진 칸(구간 안 처리상태 변화)은 이동이 아니다. 이번에 없는 빌(정리됨)은 세지 않는다', () => {
    const prev = [r('B1', ['shopwh']), r('B9', ['gT1E', 'delivered'])];
    const next = [r('B1', ['shopwh', 'shopwh', 'shopwh'])];
    expect(countTransitions(prev, next)).toEqual([]);
  });
});

describe('flowRowOf — 빌 상태 → 흐름 행', () => {
  const seg = (bill: string, loc: string, cluster: Segment['cluster']): Segment => ({ start: 0, end: null, bill, loc, stateId: 'P', stage: 1, cluster });
  const bill = (segments: Segment[]): BillState => ({
    billNo: 'B1', saleType: '대면', saleTypeSource: 'header', gate: 'T1E', flightNo: null, dest: null, boardingGate: null,
    custNo: 'A0001', dep: null, saleAt: null, segments, lastTm: '', headerFetched: true,
  });

  it('구간마다 노드: 빌상태 04 인도 · 05 미인도 · 06/07/08 반입 · 취소, 그 밖에는 도면 구간', () => {
    const row = flowRowOf(bill([
      seg('00', '00', 'shop'), seg('02', '23', null), seg('02', '31', 'gT1E'), seg('05', '31', 'gT1E'), seg('06', '51', 'gT1E'),
    ]));
    expect(row).toEqual({ key: 'B1', nodes: ['shop', null, 'gT1E', 'undelivered', 'returned'], saleType: '대면', gate: 'T1E' });
    expect(flowRowOf(bill([seg('04', '41', 'gT1E')])).nodes).toEqual(['delivered']);
    expect(flowRowOf(bill([seg('07', '61', 'gT1E')])).nodes).toEqual(['returned']);
    expect(flowRowOf(bill([seg('08', '00', null)])).nodes).toEqual(['returned']);
  });

  it('행에는 고객번호가 없다', () => {
    expect(JSON.stringify(flowRowOf(bill([seg('00', '00', 'shop')])))).not.toContain('A0001');
  });
});

describe('FlowAccumulator — 시(KST)마다 1건으로 묶기', () => {
  it('첫 수집은 기준만 잡고 세지 않는다. 같은 시는 메모리에 누적하고, 시가 바뀌면 끝난 시를 1건으로 돌려준다', () => {
    const acc = new FlowAccumulator();
    expect(acc.observe([r('B1', ['shop']), r('B2', ['shop'])], at('09:50'))).toBeNull();
    expect(acc.pending()).toEqual({ kind: 'flows', t: at('09:00'), hour: 9, links: [] });

    expect(acc.observe([r('B1', ['shop', 'shopwh']), r('B2', ['shop'])], at('09:55'))).toBeNull();
    expect(acc.observe([r('B1', ['shop', 'shopwh']), r('B2', ['shop', 'shopwh'])], at('09:59'))).toBeNull();
    expect(acc.pending()!.links).toEqual([{ from: 'shop', to: 'shopwh', count: 2, bySaleType: { 대면: 2 }, byGate: { T1E: 2 } }]);

    // 10:02 — 9시를 닫아 돌려주고, 이번 수집의 이동(B1 shopwh → s2g)은 10시로 센다
    const out = acc.observe([r('B1', ['shop', 'shopwh', 's2g']), r('B2', ['shop', 'shopwh'])], at('10:02'));
    expect(out).toEqual({
      kind: 'flows', t: at('09:00'), hour: 9,
      links: [{ from: 'shop', to: 'shopwh', count: 2, bySaleType: { 대면: 2 }, byGate: { T1E: 2 } }],
    });
    expect(acc.pending()).toEqual({
      kind: 'flows', t: at('10:00'), hour: 10,
      links: [{ from: 'shopwh', to: 's2g', count: 1, bySaleType: { 대면: 1 }, byGate: { T1E: 1 } }],
    });
  });

  it('날이 바뀌면(23시 → 0시) 23시 기록의 t는 전날, 0시는 새 날이다', () => {
    const acc = new FlowAccumulator();
    acc.observe([r('B1', ['shop'])], at('23:58'));
    const out = acc.observe([r('B1', ['shop', 'shopwh'])], at('23:58') + 5 * MIN);
    expect(out).toMatchObject({ t: at('23:00'), hour: 23, links: [] });
    expect(acc.pending()).toMatchObject({ t: at('23:00') + 3600_000, hour: 0, links: [{ from: 'shop', to: 'shopwh', count: 1 }] });
  });

  it('수집이 여러 시를 건너뛰어도 끝난 시 1건만 돌려준다 (빈 시를 만들지 않는다)', () => {
    const acc = new FlowAccumulator();
    acc.observe([r('B1', ['shop'])], at('09:10'));
    expect(acc.observe([r('B1', ['shop'])], at('12:10'))).toMatchObject({ hour: 9 });
    expect(acc.pending()).toMatchObject({ hour: 12 });
  });

  it('돌려준 기록 · 누적에는 빌 키가 없다', () => {
    const acc = new FlowAccumulator();
    acc.observe([r('BILL-XYZ', ['shop'])], at('09:10'));
    acc.observe([r('BILL-XYZ', ['shop', 'shopwh'])], at('09:20'));
    const out = acc.observe([r('BILL-XYZ', ['shop', 'shopwh'])], at('10:00'));
    expect(JSON.stringify([out, acc.pending()])).not.toContain('BILL-XYZ');
  });
});

describe('countTransitions — 종료 뒤 움직임', () => {
  it('종료 노드에서 다시 움직인 것(미인도 → 반입)은 세지 않는다 (흐름의 출발은 구간 · start뿐)', () => {
    expect(countTransitions([r('B1', ['gT1E', 'undelivered'])], [r('B1', ['gT1E', 'undelivered', 'returned'])])).toEqual([]);
  });
});
