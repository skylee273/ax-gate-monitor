import type { B00101HRow, FlightRow, Page, SaleBillHeader, SimConfig, SimConfigState, VocRow } from '@ax/shared';

/** Gateway가 2xx가 아닌 응답을 줬다. 메시지 형식은 `Gateway {상태} {경로}: {본문 앞 200자}` */
export class GatewayHttpError extends Error {
  constructor(readonly status: number, readonly path: string, readonly body: string) {
    super(`Gateway ${status} ${path}: ${body.slice(0, 200)}`);
    this.name = 'GatewayHttpError';
  }
}

/** 시뮬레이터가 설정을 받지 않았다 (Mock Gateway PUT /_sim/config 400). errors는 '필드 경로: 이유' 목록 */
export class SimConfigRejectedError extends Error {
  constructor(message: string, readonly errors: string[]) {
    super(message);
    this.name = 'SimConfigRejectedError';
  }
}

/** 시뮬레이터 상태 (Mock Gateway GET /_sim/info, 실제 Gateway에는 없음). 서버가 쓰는 필드만 */
export interface SimInfo {
  simNow: string;
  /** 진행 중인 시뮬레이션 날짜 YYYYMMDD (기간이 끝났으면 마지막 날) */
  day: string;
  generation: number;
  /** 적용(또는 기동) 시각 ISO KST */
  appliedAt: string;
  config: SimConfig;
  /** 배속 (config.speed와 같다) */
  speed: number;
  /** 진행 중인 날 순번 (0부터, 기간이 끝났으면 days − 1). day가 그날이다 */
  dayIndex: number;
  /** 기간(일) */
  days: number;
  /** 기간이 끝나 시뮬레이터 시각이 멈췄는가 */
  ended: boolean;
  /** 진행 중인 날(실황)만의 합계 */
  today: { bills: number; events: number; voc: number };
}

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
      if (!res.ok) throw new GatewayHttpError(res.status, url.pathname, await res.text());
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

  /* 시뮬레이터 전용 (Mock Gateway만. 실제 Gateway 모드에서는 부르지 않는다) */

  simInfo(): Promise<SimInfo> {
    return this.req<SimInfo>('/_sim/info');
  }

  simConfig(): Promise<SimConfigState> {
    return this.req<SimConfigState>('/_sim/config');
  }

  /** 설정 적용. 시뮬레이터가 400을 주면 SimConfigRejectedError(메시지 · errors) */
  async putSimConfig(config: unknown): Promise<SimConfigState> {
    try {
      return await this.req<SimConfigState>('/_sim/config', { method: 'PUT', body: JSON.stringify(config ?? null) });
    } catch (e) {
      if (!(e instanceof GatewayHttpError) || e.status !== 400) throw e;
      let body: { message?: unknown; errors?: unknown } = {};
      try {
        body = JSON.parse(e.body) as typeof body;
      } catch {
        // 본문이 JSON이 아니면 기본 문구
      }
      const errors = Array.isArray(body.errors) ? body.errors.filter((x): x is string => typeof x === 'string') : [];
      throw new SimConfigRejectedError(typeof body.message === 'string' ? body.message : '시뮬레이터 설정이 올바르지 않습니다', errors);
    }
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
