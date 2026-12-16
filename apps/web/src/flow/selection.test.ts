import { describe, expect, it } from 'vitest';
import {
  advancePlayhead, dayWindow, flowSelect, initialSelection, playBounds, playFrom, rangeQuery, shownTime, snapDown, type FlowSelection,
} from './selection';

const MIN = 60_000;
/** 2026-12-14 06:00 KST · 다음 날 00:00 KST (손으로 확인한 epoch ms) */
const T0 = Date.parse('2026-12-14T06:00:00+09:00');
const END = Date.parse('2026-12-15T00:00:00+09:00');
const at = (hm: string) => Date.parse(`2026-12-14T${hm}:00+09:00`);

const base: FlowSelection = initialSelection('20261214', at('09:00'));

describe('dayWindow', () => {
  it('하루 축은 06:00 ~ 다음 날 00:00 (18시간)', () => {
    const w = dayWindow('20261214');
    expect(w).toEqual({ from: T0, to: END });
    expect(T0).toBe(1797195600000);
    expect((w.to - w.from) / MIN).toBe(18 * 60);
  });
});

describe('snapDown', () => {
  it('10분 칸 시작으로 내린다', () => {
    expect(snapDown(at('09:07'))).toBe(at('09:00'));
    expect(snapDown(at('09:10'))).toBe(at('09:10'));
    expect(snapDown(at('09:19') + 59_999)).toBe(at('09:10'));
  });
});

describe('initialSelection', () => {
  it('시각을 축 안으로 넣고 10분 칸에 맞춘다. 범위 · 구간 · 호버는 없다', () => {
    expect(base).toEqual({ date: '20261214', time: at('09:00'), range: null, cluster: null, hoverCluster: null, hoverTime: null });
    expect(initialSelection('20261214', at('03:00')).time).toBe(T0);
    expect(initialSelection('20261214', at('14:32')).time).toBe(at('14:30'));
  });
});

describe('flowSelect', () => {
  it('seek: 10분 칸에 맞추고 축 양끝으로 자른다', () => {
    expect(flowSelect(base, { type: 'seek', t: at('11:44') }).time).toBe(at('11:40'));
    expect(flowSelect(base, { type: 'seek', t: at('05:00') }).time).toBe(T0);
    expect(flowSelect(base, { type: 'seek', t: END + 30 * MIN }).time).toBe(END);
  });

  it('step: 10분씩 앞뒤로 (←/→)', () => {
    expect(flowSelect(base, { type: 'step', delta: 1 }).time).toBe(at('09:10'));
    expect(flowSelect(base, { type: 'step', delta: -3 }).time).toBe(at('08:30'));
    expect(flowSelect({ ...base, time: T0 }, { type: 'step', delta: -1 }).time).toBe(T0);
  });

  it('tick: 재생 중 시각은 칸에 맞추지 않고 축 안으로만 자른다', () => {
    expect(flowSelect(base, { type: 'tick', t: at('09:03') + 500 }).time).toBe(at('09:03') + 500);
    expect(flowSelect(base, { type: 'tick', t: END + 1 }).time).toBe(END);
  });

  it('brush: 순서를 맞추고 시작은 칸 아래로, 끝은 칸 위로 맞춘다', () => {
    const s = flowSelect(base, { type: 'brush', from: at('12:25'), to: at('10:05') });
    expect(s.range).toEqual([at('10:00'), at('12:30')]);
  });

  it('brush: 10분보다 짧으면 범위를 지운다 (누르기만 한 것)', () => {
    const withRange = { ...base, range: [at('10:00'), at('11:00')] as [number, number] };
    expect(flowSelect(withRange, { type: 'brush', from: at('10:01'), to: at('10:05') }).range).toBeNull();
  });

  it('brush: 축 밖은 잘라 낸다', () => {
    expect(flowSelect(base, { type: 'brush', from: at('04:00'), to: at('07:00') }).range).toEqual([T0, at('07:00')]);
  });

  it('brush는 시각을 바꾸지 않는다', () => {
    expect(flowSelect(base, { type: 'brush', from: at('12:00'), to: at('13:00') }).time).toBe(at('09:00'));
  });

  it('시각이 범위 밖으로 나가도 범위는 그대로 둔다', () => {
    const s = flowSelect(base, { type: 'brush', from: at('10:00'), to: at('11:00') });
    const moved = flowSelect(flowSelect(s, { type: 'seek', t: at('15:00') }), { type: 'step', delta: 1 });
    expect(moved.time).toBe(at('15:10'));
    expect(moved.range).toEqual([at('10:00'), at('11:00')]);
  });

  it('clearBrush: 범위만 지운다', () => {
    const s = { ...base, range: [at('10:00'), at('11:00')] as [number, number], cluster: 'shop' as const };
    expect(flowSelect(s, { type: 'clearBrush' })).toEqual({ ...s, range: null });
  });

  it('escape: 범위 → 구간 → 아무것도 순서로 하나씩 지운다', () => {
    const s = { ...base, range: [at('10:00'), at('11:00')] as [number, number], cluster: 'gT1E' as const };
    const e1 = flowSelect(s, { type: 'escape' });
    expect(e1.range).toBeNull();
    expect(e1.cluster).toBe('gT1E');
    const e2 = flowSelect(e1, { type: 'escape' });
    expect(e2.cluster).toBeNull();
    expect(flowSelect(e2, { type: 'escape' })).toBe(e2);
  });

  it('cluster: 같은 구간을 다시 누르면 풀린다', () => {
    const s = flowSelect(base, { type: 'cluster', id: 'tcenter' });
    expect(s.cluster).toBe('tcenter');
    expect(flowSelect(s, { type: 'cluster', id: 'tcenter' }).cluster).toBeNull();
    expect(flowSelect(s, { type: 'cluster', id: 'gT2' }).cluster).toBe('gT2');
  });

  it('hover · hoverEnd: 구간과 시각을 함께 공유하고 선택(시각 · 범위)은 바꾸지 않는다', () => {
    const h = flowSelect(base, { type: 'hover', cluster: 's2g', t: at('13:10') });
    expect(h).toEqual({ ...base, hoverCluster: 's2g', hoverTime: at('13:10') });
    expect(flowSelect(h, { type: 'hoverEnd' })).toEqual(base);
  });

  it('date: 날짜를 바꾸면 범위 · 호버를 지우고 시각을 새 날 안으로 넣는다. 구간 선택은 남긴다', () => {
    const s = { ...base, range: [at('10:00'), at('11:00')] as [number, number], cluster: 'shop' as const, hoverCluster: 'shop' as const, hoverTime: at('10:00') };
    const n = flowSelect(s, { type: 'date', date: '20261213', time: Date.parse('2026-12-13T08:15:00+09:00') });
    expect(n).toEqual({ date: '20261213', time: Date.parse('2026-12-13T08:10:00+09:00'), range: null, cluster: 'shop', hoverCluster: null, hoverTime: null });
  });

  it('값이 그대로면 같은 객체를 돌려준다 (다시 그리지 않게)', () => {
    expect(flowSelect(base, { type: 'seek', t: at('09:05') })).toBe(base);
    expect(flowSelect(base, { type: 'clearBrush' })).toBe(base);
    expect(flowSelect(base, { type: 'hoverEnd' })).toBe(base);
  });
});

describe('재생', () => {
  it('playBounds: 범위가 있으면 범위, 없으면 하루 축', () => {
    expect(playBounds(base)).toEqual({ from: T0, to: END });
    expect(playBounds({ ...base, range: [at('10:00'), at('11:00')] })).toEqual({ from: at('10:00'), to: at('11:00') });
  });

  it('playFrom: 시각이 재생 구간 안이면 그대로, 밖이거나 끝이면 처음부터', () => {
    expect(playFrom(base)).toBe(at('09:00'));
    expect(playFrom({ ...base, time: END })).toBe(T0);
    const r = { ...base, range: [at('10:00'), at('11:00')] as [number, number] };
    expect(playFrom(r)).toBe(at('10:00'));
    expect(playFrom({ ...r, time: at('10:30') })).toBe(at('10:30'));
    expect(playFrom({ ...r, time: at('11:00') })).toBe(at('10:00'));
  });

  it('advancePlayhead: 1× = 화면 1초에 1분, 10× = 10분, 60× = 1시간', () => {
    const b = { from: T0, to: END };
    expect(advancePlayhead(at('09:00'), 1000, 1, b)).toEqual({ t: at('09:01'), ended: false });
    expect(advancePlayhead(at('09:00'), 1000, 10, b)).toEqual({ t: at('09:10'), ended: false });
    expect(advancePlayhead(at('09:00'), 500, 60, b)).toEqual({ t: at('09:30'), ended: false });
    // 16ms 프레임, 60×: 16 × 60 × 60 = 57,600ms = 57.6초
    expect(advancePlayhead(at('09:00'), 16, 60, b).t).toBe(at('09:00') + 57_600);
  });

  it('advancePlayhead: 끝을 넘으면 끝에서 멈춘다', () => {
    expect(advancePlayhead(at('23:59'), 1000, 60, { from: T0, to: END })).toEqual({ t: END, ended: true });
  });

  it('shownTime: 움직임 줄이기면 재생 헤드를 10분 칸 단위로만 옮긴다 (재생 시계는 그대로 흐름)', () => {
    expect(shownTime(at('09:01'), true)).toBe(at('09:00'));
    expect(shownTime(at('09:10'), true)).toBe(at('09:10'));
    expect(shownTime(at('09:01'), false)).toBe(at('09:01'));
  });
});

describe('rangeQuery', () => {
  it('범위가 없으면 하루 축 06:00 ~ 24:00', () => {
    expect(rangeQuery(base)).toEqual({ from: '06:00', to: '24:00' });
  });
  it('범위를 HH:MM으로 (끝이 자정이면 24:00)', () => {
    expect(rangeQuery({ ...base, range: [at('10:00'), at('12:30')] })).toEqual({ from: '10:00', to: '12:30' });
    expect(rangeQuery({ ...base, range: [at('22:00'), END] })).toEqual({ from: '22:00', to: '24:00' });
  });
});
