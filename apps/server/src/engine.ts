/**
 * 수집 → 상태 반영 → 집계 → 푸시 루프.
 * 60초(설정값)마다 Gateway에서 증분분만 받아오고, 받은 즉시 스냅샷을 다시 계산해 SSE로 내보낸다.
 */
import { EventEmitter } from 'node:events';
import {
  CLUSTER_BY_ID, formatDbTime, GATES, kstDayStart, kstHour, LEVEL_LABEL, toIsoKst,
  type ClusterId, type EventItem, type Insight, type Level, type Snapshot,
} from '@ax/shared';
import { aggregate, type Baseline } from './aggregate.js';
import type { GatewayClient } from './gateway.js';
import type { InsightService } from './insight.js';
import { computeProfile } from './profile.js';
import type { SettingsStore } from './settings.js';
import { computeSignals } from './signals.js';
import { BillStore } from './store.js';
import { mapVoc, type MappedVoc } from './voc.js';

export interface EngineConfig {
  gateway: GatewayClient;
  /** mock 모드에서 평시 기준선을 받아올 클라이언트 (profile=normal) */
  baselineGateway: GatewayClient | null;
  mode: 'mock' | 'gateway';
  pollMs: number;
  backfillFrom: string | null;
  settings: SettingsStore;
  insight: InsightService;
  insightIntervalMs: number;
}

interface RawEvent { t: number; tag: EventItem['tag']; billNo?: string; stateId?: string; loc?: string; text?: string }

export class Engine extends EventEmitter {
  readonly store = new BillStore();
  private vocs: MappedVoc[] = [];
  private rawEvents: RawEvent[] = [];
  private baselineStore: BillStore | null = null;
  private baseline: Baseline = { source: 'none', profile: null, vocByHour: new Map() };
  private billCursor: { from?: string; cursor?: string } = {};
  private vocCursor: { from?: string; cursor?: string } = {};
  private asOfMs = 0;
  private asOfAt = 0;
  private lastPollAt: number | null = null;
  private error: string | null = null;
  private levels = new Map<ClusterId, Level>();
  private timer: NodeJS.Timeout | null = null;
  snapshot: Snapshot | null = null;
  private insight: Insight | null = null;
  private insightRunning: Promise<Insight> | null = null;
  private lastInsightAt = 0;
  private lastJamKey = '';

  constructor(private cfg: EngineConfig) {
    super();
    this.store.onTransition((b, seg, prev) => {
      const tag: EventItem['tag'] | null =
        seg.stateId === 'P13' ? '도착' : seg.stateId === 'P14' ? '인도' : seg.stateId === 'P15' ? '미인도'
        : seg.stateId === 'P12' || (seg.stateId === 'P11' && prev?.stateId === 'P10') || (seg.stateId === 'P07' && seg.loc === '21') ? '이동' : null;
      if (!tag) return;
      this.rawEvents.push({ t: seg.start, tag, billNo: b.billNo, stateId: seg.stateId!, loc: seg.loc });
      if (this.rawEvents.length > 400) this.trimEvents();
    });
  }

  now() {
    return this.asOfMs ? this.asOfMs + (Date.now() - this.asOfAt) : Date.now();
  }

  async start() {
    const from = this.cfg.backfillFrom ?? `${formatDbTime(kstDayStart(Date.now()), 8)}06000000`;
    this.billCursor = { from };
    this.vocCursor = { from: from.slice(0, 14) };
    this.baselineFrom = this.cfg.baselineGateway ? from : null;
    await this.tick();
  }

  /** 평시 기준선을 아직 못 받았으면 받는다. Gateway가 늦게 뜨는 경우가 있어 수집 주기마다 다시 시도 */
  private baselineFrom: string | null = null;
  private async ensureBaseline() {
    if (!this.baselineFrom) return;
    try {
      await this.loadSimBaseline(this.baselineFrom);
      this.baselineFrom = null;
    } catch (e) {
      console.warn('[baseline] 평시 기준선 로드 실패 (다음 주기에 재시도):', e instanceof Error ? e.message : e);
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  private async tick() {
    await this.ensureBaseline();
    try {
      await this.poll();
      this.error = null;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      console.warn('[collector]', this.error);
    }
    this.rebuild();
    this.maybeInsight();
    this.timer = setTimeout(() => void this.tick(), this.cfg.pollMs);
  }

  /** Gateway 증분 수집 1회 */
  async poll() {
    const g = this.cfg.gateway;
    const t0 = Date.now();
    const bills = await g.drain((c) => g.billLocHist(c), this.billCursor, (items) => items.forEach((r) => this.store.apply(r)));
    this.billCursor = { cursor: bills.cursor };
    const pending = this.store.pendingHeaders();
    if (pending.length) for (const h of await g.billHeaders(pending)) this.store.applyHeader(h);
    const ratio = (id: ClusterId) => this.snapshot?.clusters.find((c) => c.id === id)?.ratio ?? 1;
    const vocs = await g.drain((c) => g.voc(c), this.vocCursor, (items) => items.forEach((r) => this.vocs.push(mapVoc(r, this.store, ratio))));
    this.vocCursor = { cursor: vocs.cursor };
    if (bills.asOf) {
      this.asOfMs = Date.parse(bills.asOf);
      this.asOfAt = Date.now();
    }
    this.lastPollAt = Date.now();
    const cutoff = this.now() - 26 * 3600_000;
    if (this.vocs.length > 5000) this.vocs = this.vocs.filter((v) => v.t > cutoff);
    this.store.prune(this.now());
    if (bills.pages > 1 || vocs.pages > 1) console.log(`[collector] ${this.store.bills.size} bills, ${this.vocs.length} voc · ${bills.pages + vocs.pages} pages in ${Date.now() - t0}ms`);
  }

  /** 시뮬레이터의 "평시" 하루를 같은 API로 받아 기준선 계산 (실운영: 4주 이력 배치로 대체) */
  private async loadSimBaseline(from: string) {
    const g = this.cfg.baselineGateway!;
    const store = new BillStore();
    const vocRows: Parameters<typeof mapVoc>[0][] = [];
    await g.drain((c) => g.billLocHist(c), { from }, (items) => items.forEach((r) => store.apply(r)));
    for (const h of await g.billHeaders(store.pendingHeaders())) store.applyHeader(h);
    await g.drain((c) => g.voc(c), { from: from.slice(0, 14) }, (items) => vocRows.push(...items));
    this.baselineStore = store;
    const vocByHour: Baseline['vocByHour'] = new Map();
    for (const r of vocRows) {
      const v = mapVoc(r, store, () => 1);
      const h = kstHour(v.t);
      const m = vocByHour.get(h) ?? new Map();
      const k = v.clusterId ?? 'none';
      m.set(k, (m.get(k) ?? 0) + 1);
      vocByHour.set(h, m);
    }
    this.baseline = { source: 'sim-normal', profile: null, vocByHour };
    this.recomputeBaselineProfile();
    console.log(`[baseline] 평시 기준선: bills=${store.bills.size} voc=${vocRows.length}`);
  }

  recomputeBaselineProfile() {
    if (!this.baselineStore) return;
    const day0 = kstDayStart(this.now());
    this.baseline.profile = computeProfile(this.baselineStore, day0 + 6 * 3600_000, day0 + 24 * 3600_000 - 1, this.cfg.settings.get());
  }

  /** 스냅샷 재계산 + 푸시 */
  rebuild() {
    const now = this.now();
    const settings = this.cfg.settings.get();
    const day0 = kstDayStart(now);
    const liveProfile = computeProfile(this.store, day0 + 6 * 3600_000, now, settings);
    const snap = aggregate({
      store: this.store, vocs: this.vocs, liveProfile, baseline: this.baseline, settings, now,
      events: [], insight: this.insight,
      collector: {
        lastPollAt: this.lastPollAt ? new Date(this.lastPollAt).toISOString() : null,
        lagSec: this.lastPollAt ? Math.round((Date.now() - this.lastPollAt) / 1000) : 0,
        mode: this.cfg.mode, error: this.error, billsTracked: this.store.bills.size,
      },
    });
    // 구간 상태 변화 이벤트
    for (const c of snap.clusters) {
      const prev = this.levels.get(c.id);
      if (prev && prev !== c.level) {
        const tag: EventItem['tag'] = c.level === 'jam' ? '정체' : c.level === 'warn' ? '주의' : '해소';
        this.rawEvents.push({ t: now, tag, text: `${c.name} ${LEVEL_LABEL[prev]} → ${LEVEL_LABEL[c.level]} · 평균 체류 ${c.avgDwellMin}분 (SLA ${c.sla}분) · ${c.count}건` });
      }
      this.levels.set(c.id, c.level);
    }
    this.trimEvents();
    snap.events = this.renderEvents(now);
    snap.asOf = toIsoKst(now);
    this.snapshot = snap;
    this.emit('snapshot', snap);
  }

  private trimEvents() {
    const level = this.rawEvents.filter((e) => e.text).sort((a, b) => b.t - a.t).slice(0, 20);
    const moves = this.rawEvents.filter((e) => !e.text).sort((a, b) => b.t - a.t).slice(0, 60);
    this.rawEvents = [...level, ...moves];
  }

  private renderEvents(now: number): EventItem[] {
    return this.rawEvents
      .filter((e) => e.t <= now)
      .sort((a, b) => b.t - a.t)
      .slice(0, 30)
      .map((e) => {
        if (e.text) return { at: toIsoKst(e.t), tag: e.tag, message: e.text };
        const b = e.billNo ? this.store.bills.get(e.billNo) : undefined;
        const gate = b?.gate ? GATES[b.gate] : '인도장';
        const msg =
          e.stateId === 'P13' ? `${e.billNo} ${gate} 접수·Rack (31)`
          : e.stateId === 'P14' ? `${e.billNo} 고객인도 완료 (04/41) · ${gate}`
          : e.stateId === 'P15' ? `${e.billNo} 미인도(05) 전환 · ${gate}${b?.flightNo ? ` · ${b.flightNo}` : ''}`
          : e.stateId === 'P11' ? `${e.billNo} 원패킹확정(13) → 면장등록(01)`
          : e.stateId === 'P12' ? `${e.billNo} 면장확정 · 23 통물→인도장 ${b?.gate === 'T2' ? 'T2' : 'T1'}`
          : `${e.billNo} 면장확정 · 21 점→인도장`;
        return { at: toIsoKst(e.t), tag: e.tag, message: msg };
      });
  }

  /* ───────── 인사이트 ───────── */
  private maybeInsight() {
    const snap = this.snapshot;
    if (!snap || this.insightRunning) return;
    const jamKey = snap.clusters.filter((c) => c.level === 'jam').map((c) => c.id).join(',');
    const since = Date.now() - this.lastInsightAt;
    const due = !this.insight || since >= this.cfg.insightIntervalMs || (jamKey !== this.lastJamKey && since >= 3 * 60_000);
    if (!due) return;
    this.lastJamKey = jamKey;
    void this.refreshInsight().catch(() => {});
  }

  async refreshInsight(): Promise<Insight> {
    if (this.insightRunning) return this.insightRunning;
    if (!this.snapshot) this.rebuild();
    const snap = this.snapshot!;
    this.lastInsightAt = Date.now();
    this.insightRunning = (async () => {
      try {
        const signals = computeSignals(this.store, this.baselineStore, this.now());
        const ins = await this.cfg.insight.generate(snap, signals);
        this.insight = ins;
        console.log(`[insight] ${ins.source}${ins.model ? ` (${ins.model})` : ''}: ${ins.headline.title}`);
        this.rebuild();
        return ins;
      } finally {
        this.insightRunning = null;
      }
    })();
    return this.insightRunning;
  }

  /** 설정 변경 시 기준선·스냅샷 재계산 */
  onSettingsChanged() {
    this.recomputeBaselineProfile();
    this.rebuild();
  }

  signals() {
    return computeSignals(this.store, this.baselineStore, this.now());
  }

  clusterName(id: ClusterId) {
    return CLUSTER_BY_ID[id].name;
  }
}
