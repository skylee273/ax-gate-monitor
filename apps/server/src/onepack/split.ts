/**
 * 원패킹 분할 도착 지표 (순수 함수 — I/O 없음, 현재 시각을 쓰지 않는다).
 *
 * 용어 (사용자 결정 2026-12-15, docs/plan.md 5단계):
 * - 고객 묶음: 같은 인도장 · 같은 출국일 · 같은 고객번호(DLV_CUST_NO — ⚠ 가정 스키마)의 빌들.
 * - 접수일시: 빌이 인도장접수(P13)가 된 시각을 KST 분 단위로 자른 값.
 * - 회차: 한 고객 묶음에서 서로 다른 접수일시의 수. 둘 이상이면 "분할", 하나면 "원패킹".
 *   간격 기준값(몇 분 이내는 같은 회차)은 두지 않는다 — 1분만 달라도 분할이다.
 * - 늦은 빌: 가장 이른 접수일시가 아닌 빌 (인도장이 다시 합쳐야 하는 대상).
 */
import { formatDbTime, parseDbTime, type GateCode } from '@ax/shared';
import type { BillState } from '../store.js';

const MIN = 60_000;

export interface CustomerBill {
  billNo: string;
  /** 인도장접수(P13) 시각(ms). 두 번 거쳤으면 첫 시각 */
  receivedAt: number | null;
  /** 고객인도(P14) 시각 */
  deliveredAt: number | null;
  /** 미인도(P15) 여부 */
  undelivered: boolean;
}

export interface CustomerGroup {
  /** `${인도장}|${출국일 YYYYMMDD}|${고객번호}` */
  key: string;
  gate: GateCode;
  custNo: string;
  depAt: number | null;
  bills: CustomerBill[];
}

export interface SplitInfo {
  key: string;
  gate: GateCode;
  /** 출국 시각(ms). 묶음의 첫 빌 값 — 모르면 null */
  depAt: number | null;
  billCount: number;
  receivedCount: number;
  /** 서로 다른 접수일시(분)의 수. 접수된 빌이 없으면 0 */
  batches: number;
  /** batches ≥ 2 */
  split: boolean;
  /** 가장 이른 접수 시각(ms, 초까지 그대로). 접수된 빌이 없으면 null */
  firstAt: number | null;
  /** 가장 늦은 접수 시각(ms, 초까지 그대로) */
  lastAt: number | null;
  /** 첫 접수일시 ~ 마지막 접수일시(분). 분 단위로 자른 값의 차이라 정수다 */
  spreadMin: number;
  /** 가장 이른 접수일시가 아닌 빌 수 — 인도장이 다시 합쳐야 하는 대상 */
  lateBills: number;
  /** 늦은 빌 각각의 접수 시각(ms, 시간순). 길이는 lateBills와 같다 */
  lateAt: number[];
  /** 모든 빌이 접수됐는가 (빌이 0건이면 false) */
  complete: boolean;
  /** 한 건이라도 미인도면 true */
  undelivered: boolean;
  /** 모든 빌이 인도됐으면 마지막 인도 시각 */
  deliveredAt: number | null;
  /**
   * 마지막 접수 → 마지막 인도(분, 소수 1자리). 전부 접수 · 전부 인도된 경우에만 값이 있다.
   * 고객이 기다린 시간이 아니다 (고객이 온 시각을 모른다) — 물건이 다 모인 뒤 나갈 때까지의 시간이다.
   */
  handoverMin: number | null;
}

/** 접수일시: KST 분 단위로 자른 시각(ms). 변환은 shared/time.ts만 쓴다 */
const minuteOf = (ms: number) => parseDbTime(formatDbTime(ms, 12));

/** 접수 시각(ms) 목록을 접수일시(분)별로 묶는다. 시간순 */
export function batchesOf(times: number[]): number[][] {
  const out: number[][] = [];
  let curMinute: number | null = null;
  for (const t of [...times].sort((a, b) => a - b)) {
    const m = minuteOf(t);
    if (m !== curMinute) {
      out.push([]);
      curMinute = m;
    }
    out[out.length - 1].push(t);
  }
  return out;
}

export function splitInfo(g: CustomerGroup): SplitInfo {
  const received: number[] = [];
  for (const b of g.bills) if (b.receivedAt !== null) received.push(b.receivedAt);
  const batches = batchesOf(received);
  const firstBatch = batches[0] ?? [];
  const lastBatch = batches[batches.length - 1] ?? [];
  const firstAt = firstBatch.length ? firstBatch[0] : null;
  const lastAt = lastBatch.length ? lastBatch[lastBatch.length - 1] : null;
  const spreadMin = firstAt !== null && lastAt !== null ? Math.round((minuteOf(lastAt) - minuteOf(firstAt)) / MIN) : 0;
  const billCount = g.bills.length;
  const complete = billCount > 0 && received.length === billCount;

  let deliveredAt: number | null = billCount > 0 ? -Infinity : null;
  for (const b of g.bills) {
    if (b.deliveredAt === null) {
      deliveredAt = null;
      break;
    }
    deliveredAt = Math.max(deliveredAt as number, b.deliveredAt);
  }
  const handoverMin =
    complete && deliveredAt !== null && lastAt !== null ? Math.round(((deliveredAt - lastAt) / MIN) * 10) / 10 : null;

  return {
    key: g.key,
    gate: g.gate,
    depAt: g.depAt,
    billCount,
    receivedCount: received.length,
    batches: batches.length,
    split: batches.length >= 2,
    firstAt,
    lastAt,
    spreadMin,
    lateBills: received.length - firstBatch.length,
    lateAt: batches.slice(1).flat(),
    complete,
    undelivered: g.bills.some((b) => b.undelivered),
    deliveredAt,
    handoverMin,
  };
}

/** 스토어의 빌 중 이 계산이 읽는 부분 (헤더 값은 BillStore.applyHeader가 빌에 합쳐 둔다) */
export type GroupableBill = Pick<BillState, 'billNo' | 'gate' | 'custNo' | 'dep' | 'segments'>;

/** 처리상태 stateId에 처음 들어간 시각. 거치지 않았으면 null */
function firstEnter(b: GroupableBill, stateId: string): number | null {
  for (const s of b.segments) if (s.stateId === stateId) return s.start;
  return null;
}

/**
 * 스토어의 빌(이력 + 헤더 값)에서 고객 묶음을 만든다.
 * - 고객번호가 없는 빌은 묶지 않고 noKey로 센다. 고객번호가 있어도 인도장이나 출국 시각을 몰라 키를 만들 수 없는 빌도 noKey다.
 * - 판매취소(빌상태 08)로 끝난 빌은 묶음에 넣지 않고 canceled로 센다 (접수될 일이 없어 묶음이 영영 미완으로 남는다).
 * - 묶음과 묶음 안의 빌은 입력 순서(스토어에 들어온 순서)를 따른다.
 */
export function groupCustomers(bills: Iterable<GroupableBill>): { groups: CustomerGroup[]; noKey: number; canceled: number } {
  const byKey = new Map<string, CustomerGroup>();
  let noKey = 0, canceled = 0;
  for (const b of bills) {
    const last = b.segments[b.segments.length - 1];
    if (last && last.bill === '08') {
      canceled++;
      continue;
    }
    if (!b.custNo || !b.gate || b.dep === null) {
      noKey++;
      continue;
    }
    const key = `${b.gate}|${formatDbTime(b.dep, 8)}|${b.custNo}`;
    let g = byKey.get(key);
    if (!g) {
      g = { key, gate: b.gate, custNo: b.custNo, depAt: b.dep, bills: [] };
      byKey.set(key, g);
    }
    g.bills.push({
      billNo: b.billNo,
      receivedAt: firstEnter(b, 'P13'),
      deliveredAt: firstEnter(b, 'P14'),
      undelivered: firstEnter(b, 'P15') !== null,
    });
  }
  return { groups: [...byKey.values()], noKey, canceled };
}
