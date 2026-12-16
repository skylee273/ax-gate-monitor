/**
 * 흐름 분석 탭(`#/flow`)의 공유 선택 상태 (순수 함수). 타임라인 · 흐름도 · 연결망 · 히트맵 카드가 같은 선택을 본다.
 *
 * 규칙:
 * - 하루 축은 06:00 ~ 다음 날 00:00(KST). 시각 · 범위는 epoch ms.
 * - 손으로 옮긴 시각(seek · step)과 범위(brush)는 10분 칸(FLOW_STEP_MIN)에 맞춘다. 재생(tick)은 맞추지 않는다.
 * - 시각이 범위 밖으로 나가도 범위는 지우지 않는다 (범위는 brush · clearBrush · escape · date로만 바뀜).
 * - 끈 길이가 10분보다 짧은 brush는 "누르기만 한 것"으로 보고 범위를 지운다.
 * - escape는 범위 → 구간 순서로 하나씩 지운다.
 * - 값이 그대로면 같은 객체를 돌려준다 (React가 다시 그리지 않게).
 */
import { FLOW_STEP_MIN, kstHm, parseDbTime, type ClusterId } from '@ax/shared';

const MIN = 60_000;
export const STEP_MS = FLOW_STEP_MIN * MIN;
/** 타임라인 축의 시작 시(KST). 표시 범위일 뿐 운영 기준값이 아니다 */
export const AXIS_START_HOUR = 6;
/** 화면 재생 배속 (시뮬레이터 배속과 별개). 1× = 화면 1초에 1분 */
export const PLAY_SPEEDS = [1, 10, 60] as const;
export type PlaySpeed = (typeof PLAY_SPEEDS)[number];
/** 1×일 때 화면 1ms에 흐르는 하루 시각(ms) — 1초에 1분 */
const PLAY_RATE = 60;

export interface FlowSelection {
  /** YYYYMMDD */
  date: string;
  /** 재생 헤드 시각 (epoch ms) */
  time: number;
  /** 범위 브러시 [시작, 끝) — 없으면 하루 전체 */
  range: [number, number] | null;
  /** 고른 구간 (카드 간 강조) */
  cluster: ClusterId | null;
  /** 올려 둔 구간 · 시각 (카드 간 미리 보기) */
  hoverCluster: ClusterId | null;
  hoverTime: number | null;
}

export type FlowAction =
  | { type: 'date'; date: string; time: number }
  | { type: 'seek'; t: number }
  | { type: 'step'; delta: number }
  | { type: 'tick'; t: number }
  | { type: 'brush'; from: number; to: number }
  | { type: 'clearBrush' }
  | { type: 'escape' }
  | { type: 'cluster'; id: ClusterId }
  | { type: 'hover'; cluster: ClusterId | null; t: number | null }
  | { type: 'hoverEnd' };

export interface Span { from: number; to: number }

/** 그날 축: 06:00 ~ 다음 날 00:00 (KST) */
export function dayWindow(date: string): Span {
  const d0 = parseDbTime(date);
  return { from: d0 + AXIS_START_HOUR * 60 * MIN, to: d0 + 24 * 60 * MIN };
}

export const snapDown = (t: number) => Math.floor(t / STEP_MS) * STEP_MS;
const snapUp = (t: number) => Math.ceil(t / STEP_MS) * STEP_MS;
const clamp = (t: number, w: Span) => Math.min(w.to, Math.max(w.from, t));

export function initialSelection(date: string, time: number): FlowSelection {
  return { date, time: snapDown(clamp(time, dayWindow(date))), range: null, cluster: null, hoverCluster: null, hoverTime: null };
}

const withTime = (s: FlowSelection, t: number): FlowSelection => (t === s.time ? s : { ...s, time: t });

export function flowSelect(s: FlowSelection, a: FlowAction): FlowSelection {
  const w = dayWindow(s.date);
  switch (a.type) {
    case 'date': {
      const n = initialSelection(a.date, a.time);
      return { ...n, cluster: s.cluster };
    }
    case 'seek':
      return withTime(s, snapDown(clamp(a.t, w)));
    case 'step':
      return withTime(s, snapDown(clamp(snapDown(s.time) + a.delta * STEP_MS, w)));
    case 'tick':
      return withTime(s, clamp(a.t, w));
    case 'brush': {
      const from = snapDown(clamp(Math.min(a.from, a.to), w));
      const to = snapUp(clamp(Math.max(a.from, a.to), w));
      // 끈 길이(맞추기 전)가 10분보다 짧거나 축 밖에서만 끌었으면 범위 없음
      if (Math.abs(a.to - a.from) < STEP_MS || to - from < STEP_MS) return s.range ? { ...s, range: null } : s;
      if (s.range && s.range[0] === from && s.range[1] === to) return s;
      return { ...s, range: [from, to] };
    }
    case 'clearBrush':
      return s.range ? { ...s, range: null } : s;
    case 'escape':
      if (s.range) return { ...s, range: null };
      if (s.cluster) return { ...s, cluster: null };
      return s;
    case 'cluster':
      return { ...s, cluster: s.cluster === a.id ? null : a.id };
    case 'hover':
      return s.hoverCluster === a.cluster && s.hoverTime === a.t ? s : { ...s, hoverCluster: a.cluster, hoverTime: a.t };
    case 'hoverEnd':
      return s.hoverCluster === null && s.hoverTime === null ? s : { ...s, hoverCluster: null, hoverTime: null };
  }
}

/** 재생 구간: 범위가 있으면 범위, 없으면 하루 축 */
export function playBounds(s: FlowSelection): Span {
  return s.range ? { from: s.range[0], to: s.range[1] } : dayWindow(s.date);
}

/** ▶를 눌렀을 때 시작 시각: 지금 시각이 재생 구간 안이면 그대로, 밖이거나 끝이면 처음부터 */
export function playFrom(s: FlowSelection): number {
  const b = playBounds(s);
  return s.time >= b.from && s.time < b.to ? s.time : b.from;
}

/** 재생 한 프레임: 화면 경과 dtMs × 배속 × 60(1× = 1초에 1분). 끝을 넘으면 끝에서 멈춘다 */
export function advancePlayhead(t: number, dtMs: number, speed: number, b: Span): { t: number; ended: boolean } {
  const next = t + dtMs * speed * PLAY_RATE;
  return next >= b.to ? { t: b.to, ended: true } : { t: next, ended: false };
}

/** 재생 헤드에 보일 시각: 움직임 줄이기면 10분 칸 단위로만 옮긴다 */
export const shownTime = (t: number, reduce: boolean) => (reduce ? snapDown(t) : t);

/** API 쿼리용 범위 (HH:MM, 끝이 자정이면 24:00) */
export function rangeQuery(s: FlowSelection): { from: string; to: string } {
  const b = playBounds(s);
  const end = dayWindow(s.date).to;
  return { from: kstHm(b.from), to: b.to >= end ? '24:00' : kstHm(b.to) };
}
