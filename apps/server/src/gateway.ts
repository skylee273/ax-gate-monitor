import type { B00101HRow, FlightRow, Page, SaleBillHeader, VocRow } from '@ax/shared';

export interface GatewayOptions {
  baseUrl: string;
  /** 예: "Authorization: Bearer xxx" 또는 "x-api-key: xxx" */
  authHeader?: string;
  /** 시뮬레이터 전용: 평시 프로필 조회 */
  profile?: 'normal';
  pageSize?: number;
  timeoutMs?: number;
}

export class GatewayClient {
  constructor(private o: GatewayOptions) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.o.authHeader) {
      const i = this.o.authHeader.indexOf(':');
      if (i > 0) h[this.o.authHeader.slice(0, i).trim()] = this.o.authHeader.slice(i + 1).trim();
    }
    return h;
  }

  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const url = new URL(path, this.o.baseUrl);
    if (this.o.profile) url.searchParams.set('profile', this.o.profile);
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { ...init, headers: this.headers(), signal: AbortSignal.timeout(this.o.timeoutMs ?? 20_000) });
      if (res.status === 429 && attempt < 3) {
        const wait = Number(res.headers.get('retry-after') ?? 2) * 1000;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (!res.ok) throw new Error(`Gateway ${res.status} ${url.pathname}: ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as T;
    }
  }

  private pageQuery(cursor: { from?: string; cursor?: string }) {
    const q = new URLSearchParams({ limit: String(this.o.pageSize ?? 2000) });
    if (cursor.cursor) q.set('cursor', cursor.cursor);
    else if (cursor.from) q.set('from', cursor.from);
    return q.toString();
  }

  billLocHist(c: { from?: string; cursor?: string }) {
    return this.req<Page<B00101HRow>>(`/v1/bond/bill-loc-hist?${this.pageQuery(c)}`);
  }

  voc(c: { from?: string; cursor?: string }) {
    return this.req<Page<VocRow>>(`/v1/voc?${this.pageQuery(c)}`);
  }

  async billHeaders(billNos: string[]): Promise<SaleBillHeader[]> {
    const out: SaleBillHeader[] = [];
    for (let i = 0; i < billNos.length; i += 500) {
      out.push(...(await this.req<SaleBillHeader[]>('/v1/sales/bill-headers', { method: 'POST', body: JSON.stringify({ billNos: billNos.slice(i, i + 500) }) })));
    }
    return out;
  }

  /** 하루 운항 정보 (date: YYYYMMDD, KST). 페이지 없음 — ⚠ 가정 스키마 */
  flights(date: string): Promise<FlightRow[]> {
    return this.req<FlightRow[]>(`/v1/flights?${new URLSearchParams({ date })}`);
  }

  /** 커서가 끝날 때까지 페이지를 모두 읽는다 */
  async drain<T>(fetchPage: (c: { from?: string; cursor?: string }) => Promise<Page<T>>, start: { from?: string; cursor?: string }, onItems: (items: T[]) => void) {
    let c = start;
    let asOf = '';
    let pages = 0;
    for (;;) {
      const p = await fetchPage(c);
      onItems(p.items);
      asOf = p.asOf;
      c = { cursor: p.nextCursor };
      pages++;
      if (!p.hasMore) break;
    }
    return { cursor: c.cursor!, asOf, pages };
  }
}
