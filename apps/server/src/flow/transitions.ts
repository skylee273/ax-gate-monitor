/**
 * 구간 이동 건수 (흐름 분석 phase 9 step 0).
 *
 * 수집마다 빌별 "흐름 행"(구간마다의 노드)을 만들고, 직전 수집의 행과 비교해 구간 이동을 센다.
 * 센 건수는 KST 시(hour)마다 메모리에 누적했다가 시가 바뀌면 이력 `kind: 'flows'` 1건으로 내보낸다.
 *
 * - 빌 키(빌번호)는 이 메모리 안에서 직전 행을 찾는 데만 쓴다. 돌려주는 건수 · 기록에는 들어가지 않는다.
 * - 모두 I/O 없는 계산이다. 시각은 인자로 받는다.
 */
import {
  FLOW_TERMINALS, flowNodeIndex, kstHour,
  type FlowGateKey, type FlowTerminal, type FlowLinkCount, type FlowSaleKey, type FlowSource, type FlowTarget, type GateCode, type SaleType,
} from '@ax/shared';
import type { HistoryRecord } from '../history.js';
import type { BillState } from '../store.js';

/** 빌 하나의 흐름 행. nodes[i]는 i번째 구간(segment)의 노드 — 구간을 모르면 null (인도장 모름 등) */
export interface FlowBillRow {
  /** 메모리 안에서만 쓰는 빌 키. 기록 · 응답으로 나가지 않는다 */
  key: string;
  nodes: (FlowTarget | null)[];
  saleType: SaleType | null;
  gate: GateCode | null;
}

export type FlowsRecord = Extract<HistoryRecord, { kind: 'flows' }>;

/**
 * 빌상태 → 종료 노드. 04 인도(수령) · 05 미인도 · 06/07 반입 · 08 판매취소.
 * 반입 · 판매취소는 흐름도에서 한 노드('반입 · 취소')로 본다 (phase 9 step 0 결정).
 */
const TERMINAL_BY_BILL: Record<string, FlowTarget> = { '04': 'delivered', '05': 'undelivered', '06': 'returned', '07': 'returned', '08': 'returned' };

/** 빌 상태 → 흐름 행. 구간마다: 종료 빌상태면 종료 노드, 아니면 도면 구간(모르면 null) */
export function flowRowOf(b: BillState): FlowBillRow {
  return {
    key: b.billNo,
    nodes: b.segments.map((s) => TERMINAL_BY_BILL[s.bill] ?? s.cluster),
    saleType: b.saleType,
    gate: b.gate,
  };
}

const isTerminal = (n: FlowSource | FlowTarget): n is FlowTerminal => (FLOW_TERMINALS as readonly string[]).includes(n);

const linkKey = (from: FlowSource, to: FlowTarget) => `${from}>${to}`;

/** 이동 건수 묶음 (같은 출발 → 도착은 합친다) */
class LinkTally {
  private links = new Map<string, FlowLinkCount>();

  add(from: FlowSource, to: FlowTarget, saleType: SaleType | null, gate: GateCode | null, n = 1) {
    const k = linkKey(from, to);
    let l = this.links.get(k);
    if (!l) {
      l = { from, to, count: 0, bySaleType: {}, byGate: {} };
      this.links.set(k, l);
    }
    const sk: FlowSaleKey = saleType ?? 'unknown';
    const gk: FlowGateKey = gate ?? 'unknown';
    l.count += n;
    l.bySaleType[sk] = (l.bySaleType[sk] ?? 0) + n;
    l.byGate[gk] = (l.byGate[gk] ?? 0) + n;
  }

  merge(links: readonly FlowLinkCount[]) {
    for (const src of links) {
      const k = linkKey(src.from, src.to);
      let l = this.links.get(k);
      if (!l) {
        l = { from: src.from, to: src.to, count: 0, bySaleType: {}, byGate: {} };
        this.links.set(k, l);
      }
      l.count += src.count;
      for (const [sk, v] of Object.entries(src.bySaleType) as [FlowSaleKey, number][]) l.bySaleType[sk] = (l.bySaleType[sk] ?? 0) + v;
      for (const [gk, v] of Object.entries(src.byGate) as [FlowGateKey, number][]) l.byGate[gk] = (l.byGate[gk] ?? 0) + v;
    }
  }

  /** 노드 순서(출발 → 도착)로 정렬한 복사본 */
  list(): FlowLinkCount[] {
    return [...this.links.values()]
      .sort((a, b) => flowNodeIndex(a.from) - flowNodeIndex(b.from) || flowNodeIndex(a.to) - flowNodeIndex(b.to))
      .map((l) => ({ ...l, bySaleType: { ...l.bySaleType }, byGate: { ...l.byGate } }));
  }
}

/** 이동 건수 합치기 (같은 출발 → 도착은 더한다). 노드 순서로 정렬 */
export function mergeLinks(...groups: readonly (readonly FlowLinkCount[])[]): FlowLinkCount[] {
  const t = new LinkTally();
  for (const g of groups) t.merge(g);
  return t.list();
}

/**
 * 직전 수집 행 → 이번 수집 행 사이의 구간 이동 건수.
 *
 * - 직전에 있던 빌: 직전 마지막 구간(번호 = 직전 구간 수 − 1)부터 이번 마지막 구간까지 노드가 바뀔 때마다 1건.
 *   직전 마지막 구간의 노드는 **이번 행의 판정**을 쓴다 (헤더를 늦게 받아 구간을 다시 판정해도 가짜 이동이 생기지 않게).
 *   구간 수가 그대로면 이동이 아니다.
 * - 직전에 없던 빌: 'start'에서 첫 노드로, 그 뒤 노드가 바뀔 때마다 1건.
 * - 구간을 모르는 칸(null)은 건너뛴다. 그 앞에 아는 노드가 없으면 'start'에서 온 것으로 본다.
 * - 이번에 없는 빌(저장소에서 정리됨)은 세지 않는다.
 */
export function countTransitions(prevRows: readonly FlowBillRow[], nextRows: readonly FlowBillRow[]): FlowLinkCount[] {
  const prevLen = new Map<string, number>();
  for (const p of prevRows) prevLen.set(p.key, p.nodes.length);
  const tally = new LinkTally();
  for (const row of nextRows) {
    const before = prevLen.get(row.key);
    if (before !== undefined && row.nodes.length <= before) continue;
    // 출발 노드: 직전에 있던 빌이면 직전 마지막 구간까지 중 마지막으로 아는 노드
    let from: FlowSource | FlowTarget = 'start';
    let i = 0;
    if (before !== undefined) {
      for (let j = Math.min(before, row.nodes.length) - 1; j >= 0; j--) {
        const n = row.nodes[j];
        if (n) {
          from = n;
          break;
        }
      }
      i = before;
    }
    for (; i < row.nodes.length; i++) {
      const to = row.nodes[i];
      if (!to || to === from) continue;
      // 종료 노드에서 다시 움직인 것(미인도 → 반입 등)은 세지 않는다: 흐름의 출발은 구간 · 'start'뿐이다 (FlowLinkCount.from)
      if (!isTerminal(from)) tally.add(from, to, row.saleType, row.gate);
      from = to;
    }
  }
  return tally.list();
}

const HOUR_MS = 3600_000;
/** 시각 t가 속한 시의 시작 (KST는 정시 단위 차이라 UTC 정시와 같다) */
export const hourStartOf = (t: number) => Math.floor(t / HOUR_MS) * HOUR_MS;

/**
 * 시(KST)마다 이동 건수를 누적한다. 수집 주기마다 observe(이번 행, 지금)를 부른다.
 * - 첫 observe는 기준 행만 잡는다 (기동 · 초기화 직후 백필한 빌을 모두 '새로 들어옴'으로 세지 않게).
 * - 이번 수집의 이동은 지금 시각의 시에 넣는다 (수집 간격 안의 이동 시각은 따로 보지 않는다).
 * - 지금 시각의 시가 누적 중인 시와 다르면 누적 중인 시를 기록 1건으로 돌려준다 (날이 바뀔 때도 같다).
 */
export class FlowAccumulator {
  private prev: FlowBillRow[] | null = null;
  private bucket: { start: number; tally: LinkTally } | null = null;

  observe(rows: FlowBillRow[], now: number): FlowsRecord | null {
    const start = hourStartOf(now);
    let closed: FlowsRecord | null = null;
    if (this.bucket && this.bucket.start !== start) {
      closed = this.toRecord(this.bucket);
      this.bucket = null;
    }
    if (!this.bucket) this.bucket = { start, tally: new LinkTally() };
    if (this.prev) this.bucket.tally.merge(countTransitions(this.prev, rows));
    this.prev = rows;
    return closed;
  }

  /** 아직 끝나지 않은 시의 누적 (오늘 화면용). 없으면 null */
  pending(): FlowsRecord | null {
    return this.bucket ? this.toRecord(this.bucket) : null;
  }

  private toRecord(b: { start: number; tally: LinkTally }): FlowsRecord {
    return { kind: 'flows', t: b.start, hour: kstHour(b.start), links: b.tally.list() };
  }
}
