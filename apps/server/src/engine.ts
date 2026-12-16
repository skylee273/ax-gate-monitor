/**
 * 수집 → 상태 반영 → 집계 → 푸시 루프.
 * 60초(설정값)마다 Gateway에서 증분분만 받아오고, 받은 즉시 스냅샷을 다시 계산해 SSE로 내보낸다.
 */
import { EventEmitter } from 'node:events';
import {
  CLUSTER_BY_ID, formatDbTime, GATES, isDefaultSimConfig, kstDayStart, LEVEL_LABEL, SIM_RANGE_DISCARDED, toIsoKst,
  type ClusterId, type EventItem, type FlightRow, type Forecast, type ForecastAccuracy, type Insight, type Level, type OnePackAnalysis, type Snapshot,
} from '@ax/shared';
import { agentResultTiming, isFresh, toInsight, type AgentResult, type AgentResultOutcome } from './agentResult.js';
import { AGENT_FEED_WINDOW_MIN, baselineRatiosAt, buildAgentFeed, type AgentFeed } from './agentFeed.js';
import { aggregate, type Baseline } from './aggregate.js';
import {
  ACCURACY_REFRESH_MIN, ACCURACY_WINDOW_HOURS, actualHistoryRecords, bucketFloor, forecastAccuracy, forecastHistoryRecords,
} from './forecast/accuracy.js';
import { buildForecast, buildForecastModels, FORECAST_BUCKET_MIN, type ForecastModels } from './forecast/index.js';
import { FlowAccumulator, flowRowOf, type FlowsRecord } from './flow/transitions.js';
import { GatewayHttpError, type GatewayClient, type SimInfo } from './gateway.js';
import { isStale } from './health.js';
import { clustersSlot, type HistoryRecord, type HistoryStore } from './history.js';
import type { InsightService } from './insight.js';
import { maskPii } from './mask.js';
import { analyzeOnePack } from './onepack/analysis.js';
import { groupCustomers, splitInfo } from './onepack/split.js';
import { computeProfile } from './profile.js';
import type { SettingsStore } from './settings.js';
import { computeSignals } from './signals.js';
import { clockNow, nextTickDelayMs, pollIntervalMs, SIM_POLL_MIN_MS, SIM_STEP_MAX_MIN, simEndMs } from './simClock.js';
import { BillStore } from './store.js';
import { mapVoc, VOC_TYPE_CD_BY_SENTIMENT, type MappedVoc } from './voc.js';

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
  /** 이력 저장소 (HISTORY_DIR). 없으면 이력을 남기지 않는다 */
  history?: (Pick<HistoryStore, 'append' | 'prune'> & Partial<Pick<HistoryStore, 'read'>>) | null;
  /** 이력 보관 일수 (HISTORY_KEEP_DAYS). 기본 35일 */
  historyKeepDays?: number;
  /** mock 모드: 수집 한 번에 건너뛰는 시뮬레이터 시간 상한(분). 기본 SIM_STEP_MAX_MIN(5) */
  simStepMaxMin?: number;
  /** mock 모드: 가장 짧은 수집 간격(ms). 기본 SIM_POLL_MIN_MS(250) */
  simPollMinMs?: number;
}

/** 이력 보관 일수 기본값 */
export const DEFAULT_HISTORY_KEEP_DAYS = 35;

/** 운항 정보를 다시 받는 주기: 당일분 5분, 다음 날분 30분 (수집 주기마다 받지 않는다) */
const FLIGHTS_TODAY_MS = 5 * 60_000;
const FLIGHTS_TOMORROW_MS = 30 * 60_000;
const DAY_MS = 24 * 3600_000;
const MIN_MS = 60_000;
/**
 * 예측 기록은 30분 경계를 지난 첫 수집 때 남긴다. 그 수집이 경계보다 이만큼(분) 넘게 늦었으면 남기지 않는다:
 * 예측 구간이 경계에서 그만큼 어긋나 실제 구간과 비교할 수 없다 (수집 중단 · 배속 시뮬레이터).
 */
export const FORECAST_RECORD_MAX_LATE_MIN = 5;
/** 수집이 멈췄다 돌아왔을 때 한 번에 채워 쓰는 실제 기록의 구간 수 (3시간) */
const ACTUAL_BACKFILL_BUCKETS = 6;

/** 받아 둔 하루치 운항 정보 */
interface FlightCache { date: string; rows: FlightRow[]; fetchedAt: number }

interface RawEvent { t: number; tag: EventItem['tag']; billNo?: string; stateId?: string; loc?: string; text?: string }

/** 스냅샷 collector.sim */
type SimStatus = NonNullable<Snapshot['collector']['sim']>;

export class Engine extends EventEmitter {
  /** 받은 빌 상태. 시뮬레이터 설정을 적용하면(resetForSim) 새 저장소로 바뀐다 */
  store = this.newStore();
  private vocs: MappedVoc[] = [];
  private rawEvents: RawEvent[] = [];
  private baselineStore: BillStore | null = null;
  private baseline: Baseline = { source: 'none', profile: null, vocs: [] };
  private billCursor: { from?: string; cursor?: string } = {};
  private vocCursor: { from?: string; cursor?: string } = {};
  private asOfMs = 0;
  private asOfAt = 0;
  private lastPollAt: number | null = null;
  /** 직전 수집 주기(tick)가 걸린 서버 시간(ms). 수집 지연 판정의 실제 간격에 쓴다 */
  private lastTickMs = 0;
  private error: string | null = null;
  private levels = new Map<ClusterId, Level>();
  private timer: NodeJS.Timeout | null = null;
  snapshot: Snapshot | null = null;
  /** 서버가 직접 만든 인사이트 (AI 호출 또는 규칙 기반). 에이전트 결과가 없거나 오래됐을 때 쓴다 */
  private insight: Insight | null = null;
  /** 에이전트 파이프라인이 보낸 결과. 받은 시각 · 기준 시각은 Gateway 시각(this.now())이고, 기한이 지나면 버린다 */
  private agent: { insight: Insight; receivedAt: number; asOf: number } | null = null;
  private insightRunning: Promise<Insight> | null = null;
  private lastInsightAt = 0;
  private lastJamKey = '';
  /** 운항 정보: 한 번도 못 받았으면 null (예측은 flightsMissing으로 계산) */
  private flightsToday: FlightCache | null = null;
  private flightsTomorrow: FlightCache | null = null;
  /** 평시 기준선과 같은 날의 운항편 (편당 평시 물량 계산용) */
  private baselineFlights: FlightRow[] | null = null;
  /** 평시 기준선에서 만든 예측 모델. 평시 기준선이 없으면 만들지 않고 매번 현재 스토어에서 계산한다 */
  private forecastModels: ForecastModels | null = null;
  /** 마지막으로 구간 요약 이력을 쓴 10분 칸. 재시작하면 첫 수집 때 1건 쓴다 */
  private historySlot: number | null = null;
  /** 마지막으로 오래된 이력을 정리한 KST 날짜 (YYYYMMDD) */
  private historyPrunedDay: string | null = null;
  /** 구간 이동 건수의 시(KST)별 누적 (흐름 분석). 시가 바뀌면 이력 flows 1건으로 쓴다. 빌 키는 메모리 안에서만 */
  private flows = new FlowAccumulator();
  /** 마지막으로 본 30분 구간 번호 (예측 · 실제 기록용). 기동 뒤 첫 수집에서는 번호만 잡는다 */
  private accuracyBucket: number | null = null;
  /** 마지막으로 정확도를 다시 계산한 10분 칸 */
  private accuracySlot: number | null = null;
  /** 최근 24시간 예측 정확도. 비교한 구간이 모자라거나 이력을 읽을 수 없으면 null (집계 중) */
  private accuracy: ForecastAccuracy | null = null;
  /** mock 모드: 마지막으로 받은 /_sim/info (시뮬레이터 날짜 · 세대). 실제 Gateway 모드는 늘 null */
  private simInfo: SimInfo | null = null;
  private simStatus: SimStatus | null = null;
  /** 초기화할 때마다 +1. 초기화 전에 시작한 비동기 작업(인사이트 · 정확도)의 결과를 버리는 데 쓴다 */
  private epoch = 0;
  /** 진행 중인 수집 주기 (초기화가 겹치지 않게 기다린다) */
  private running: Promise<void> | null = null;
  /** 초기화를 한 줄로 세운다 (동시에 두 번 적용해도 차례로) */
  private resetQueue: Promise<void> = Promise.resolve();

  constructor(private cfg: EngineConfig) {
    super();
  }

  private newStore(): BillStore {
    const store = new BillStore();
    store.onTransition((b, seg, prev) => {
      const tag: EventItem['tag'] | null =
        seg.stateId === 'P13' ? '도착' : seg.stateId === 'P14' ? '인도' : seg.stateId === 'P15' ? '미인도'
        : seg.stateId === 'P12' || (seg.stateId === 'P11' && prev?.stateId === 'P10') || (seg.stateId === 'P07' && seg.loc === '21') ? '이동' : null;
      if (!tag) return;
      this.rawEvents.push({ t: seg.start, tag, billNo: b.billNo, stateId: seg.stateId!, loc: seg.loc });
      if (this.rawEvents.length > 400) this.trimEvents();
    });
    return store;
  }

  /**
   * 지금 시각(Gateway/시뮬레이터 시계): 마지막 수집의 asOf에서 서버 시계로 지난 시간만큼 늘린다.
   * mock 모드는 배속을 곱하고 기간 끝에서 멈춘다. 실제 Gateway는 1배.
   */
  now() {
    if (!this.asOfMs) return Date.now();
    const info = this.cfg.mode === 'mock' ? this.simInfo : null;
    return clockNow(this.asOfMs, this.asOfAt, Date.now(), info ? { speed: info.speed, ended: info.ended, endMs: simEndMs(info) } : null);
  }

  /** 실제 수집 간격(ms): mock 모드는 배속을 따르고(시뮬레이터 시간 한 번에 5분 이하, 최소 250ms), 실제 Gateway는 pollMs */
  pollIntervalMs() {
    const info = this.cfg.mode === 'mock' ? this.simInfo : null;
    return pollIntervalMs(this.cfg.pollMs, info, { stepMaxMin: this.cfg.simStepMaxMin ?? SIM_STEP_MAX_MIN, minMs: this.cfg.simPollMinMs ?? SIM_POLL_MIN_MS });
  }

  /** 수집 지연(stale) 판정의 기준 간격: 실제 Gateway는 pollMs, mock은 실제 수집 간격(tick이 더 오래 걸리면 그 시간) */
  private staleBaseMs() {
    return this.cfg.mode === 'mock' ? Math.max(this.pollIntervalMs(), this.lastTickMs) : this.cfg.pollMs;
  }

  /** 수집을 시작한다. 첫 수집 시작점은 첫 주기에 정한다 (ensureCursor) */
  async start() {
    await this.tick();
  }

  /**
   * 첫 수집 시작점(커서가 비었을 때만): BACKFILL_FROM이 있으면 그 값, 없으면
   * mock 모드는 시뮬레이터 날짜(/_sim/info의 day) 06:00, 실제 Gateway 모드는 실제 오늘(KST) 06:00.
   * skipBackfill: 버린 날에서 다시 받을 때 — BACKFILL_FROM도 이미 버린 날일 수 있어 진행 중인 날 06:00부터 받는다.
   */
  private ensureCursor(skipBackfill = false) {
    if (this.billCursor.from || this.billCursor.cursor) return;
    const day = this.cfg.mode === 'mock' && this.simInfo ? this.simInfo.day : formatDbTime(kstDayStart(Date.now()), 8);
    const from = (skipBackfill ? null : this.cfg.backfillFrom) ?? `${day}06000000`;
    this.billCursor = { from };
    this.vocCursor = { from: from.slice(0, 14) };
    this.baselineFrom = this.cfg.baselineGateway ? from : null;
  }

  /**
   * mock 모드: 시뮬레이터 상태를 받는다. 세대 · 적용 시각이 바뀌었으면(서버를 거치지 않은 적용 · Mock Gateway 재기동)
   * 예전 커서는 새 하루 기준으로 이어지므로 받은 자료를 비우고 처음부터 다시 받는다.
   */
  private async syncSim() {
    if (this.cfg.mode !== 'mock') return;
    const info = await this.cfg.gateway.simInfo();
    const prev = this.simInfo;
    if (prev && (prev.generation !== info.generation || prev.appliedAt !== info.appliedAt)) {
      console.log(`[sim] 시뮬레이터 설정이 바뀌어(세대 ${prev.generation} → ${info.generation}) 받은 자료를 비우고 ${info.day} 06:00부터 다시 받습니다`);
      this.clearCollected();
    } else if (prev && prev.day !== info.day) {
      // 날이 바뀌었다(같은 세대): 받은 자료는 이어 간다. 평시 하루는 날마다 다르므로(시드 · 요일 배율) 새 날의 평시를 다시 받는다
      console.log(`[sim] 날 넘어감: ${prev.day} → ${info.day} (${info.dayIndex + 1}/${info.days}일) — 받은 자료는 이어 가고 평시 기준선만 새 날로 다시 받습니다`);
      if (this.cfg.baselineGateway) this.baselineFrom = `${info.day}06000000`;
    }
    this.simInfo = info;
    this.simStatus = {
      generation: info.generation, appliedAt: info.appliedAt, isDefault: isDefaultSimConfig(info.config),
      speed: info.speed, dayIndex: info.dayIndex, days: info.days, ended: info.ended,
    };
  }

  /**
   * mock 모드: Mock Gateway가 이미 버린 날 범위라고 400을 줬는가 (어제 · 오늘 · 내일만 보관 — 서버가 하루 넘게 수집하지 못했다).
   * 이 커서로는 다시 받을 수 없으므로 처음부터 다시 받는다. 실제 Gateway 모드는 해당 없음.
   * 문장이 아니라 고정 오류 코드(SIM_RANGE_DISCARDED)로 알아본다 — 문장은 바뀔 수 있다.
   */
  private isDiscardedRange(e: unknown) {
    if (this.cfg.mode !== 'mock' || !(e instanceof GatewayHttpError) || e.status !== 400) return false;
    try {
      return (JSON.parse(e.body) as { code?: unknown } | null)?.code === SIM_RANGE_DISCARDED;
    } catch {
      return false;
    }
  }

  /**
   * 시뮬레이터 설정을 적용한 뒤(PUT /api/sim/config) 받은 자료를 모두 비우고 처음부터 다시 받는다.
   * 수집 타이머를 멈추고, 진행 중인 수집이 있으면 끝난 뒤 비운다. 다시 시작한 첫 수집이 끝나면 돌아온다.
   */
  resetForSim(): Promise<void> {
    const run = async () => {
      this.stop();
      while (this.running) await this.running;
      this.stop(); // 기다린 수집이 다음 주기를 예약했으면 취소
      this.clearCollected();
      this.simInfo = null; // 새 세대를 처음 보는 것으로 다시 받는다
      this.simStatus = null;
      console.log('[sim] 시뮬레이터 설정 적용: 받은 자료를 비우고 처음부터 다시 받습니다');
      await this.start();
    };
    const done = this.resetQueue.then(run);
    this.resetQueue = done.catch(() => {});
    return done;
  }

  /** 받은 자료와 거기서 나온 상태를 모두 비운다 (설정 · 이력 파일은 그대로) */
  private clearCollected() {
    this.epoch++;
    this.rawEvents = [];
    this.store = this.newStore();
    this.vocs = [];
    this.baselineStore = null;
    this.baseline = { source: 'none', profile: null, vocs: [] };
    this.baselineFrom = null;
    this.billCursor = {};
    this.vocCursor = {};
    this.asOfMs = 0;
    this.asOfAt = 0;
    this.lastPollAt = null;
    this.lastTickMs = 0;
    this.error = null;
    this.levels = new Map();
    this.snapshot = null;
    this.insight = null;
    this.agent = null;
    this.lastInsightAt = 0;
    this.lastJamKey = '';
    this.flightsToday = null;
    this.flightsTomorrow = null;
    this.baselineFlights = null;
    this.forecastModels = null;
    this.historySlot = null;
    this.historyPrunedDay = null;
    // 누적 중인 시는 쓰지 않고 버린다: 초기화 전후 자료가 같은 시에 섞이지 않게 (phase 9 step 0 결정)
    this.flows = new FlowAccumulator();
    this.accuracyBucket = null;
    this.accuracySlot = null;
    this.accuracy = null;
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
    this.timer = null;
  }

  private async tick() {
    const p = this.runTick();
    this.running = p;
    try {
      await p;
    } finally {
      if (this.running === p) this.running = null;
    }
  }

  private async runTick() {
    const started = Date.now();
    try {
      await this.syncSim();
      this.ensureCursor();
      try {
        await this.poll();
      } catch (e) {
        if (!this.isDiscardedRange(e)) throw e;
        console.log(`[sim] Mock Gateway가 이미 버린 날 범위입니다 — 받은 자료를 비우고 ${this.simInfo?.day ?? ''} 06:00부터 다시 받습니다`);
        this.clearCollected(); // 시뮬레이터 정보(simInfo)는 그대로 — 같은 세대의 진행 중인 날부터 받는다
        this.ensureCursor(true);
        await this.poll();
      }
      this.error = null;
      // 수집 뒤에 받는다: 기준선 프로필의 날짜(this.now())가 시뮬레이터 날짜가 되도록. 실패는 안에서 경고만 남긴다
      await this.ensureBaseline();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      console.warn('[collector]', this.error);
    }
    // 수집 뒤에 받는다: 시뮬레이터 날짜는 첫 수집의 asOf로 알게 되므로 그 전에는 날짜가 어긋날 수 있다
    await this.refreshFlights();
    this.rebuild();
    this.trackFlows();
    this.recordHistory();
    this.maybeInsight();
    this.lastTickMs = Date.now() - started;
    // 실제 Gateway: 지금처럼 끝난 뒤 pollMs. mock: 시작 기준 실제 수집 간격(늦었으면 끝나자마자, 겹쳐 돌지 않는다)
    const delay = this.cfg.mode === 'mock' ? nextTickDelayMs(this.pollIntervalMs(), this.lastTickMs) : this.cfg.pollMs;
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  /** 스냅샷 collector.sim: mock 모드에서 /_sim/info를 받았으면 그 값, 아니면 null */
  private simCollector(): SimStatus | null {
    return this.cfg.mode === 'mock' ? this.simStatus : null;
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
    this.baselineFlights = null;
    this.forecastModels = null;
    // 평시 VOC는 시각 · 연결 구간 · 연결 방식만 남긴다 (본문은 버린다). 평시 건수는 aggregate가 직전 60분 창으로 센다 (결정 #17)
    const vocs: Baseline['vocs'] = vocRows.map((r) => {
      const v = mapVoc(r, store, () => 1);
      return { t: v.t, clusterId: v.clusterId, linkedBy: v.linkedBy };
    });
    this.baseline = { source: 'sim-normal', profile: null, vocs };
    this.recomputeBaselineProfile();
    console.log(`[baseline] 평시 기준선: bills=${store.bills.size} voc=${vocRows.length}`);
  }

  /**
   * 운항 정보를 주기가 됐을 때만 다시 받는다. 실패하면 직전 값(같은 날짜분)을 그대로 쓰고 다음 수집 주기에 다시 시도한다.
   * 날짜가 바뀌면 어제 받아 둔 '다음 날'분을 당일분으로 넘겨 쓴다.
   */
  private async refreshFlights() {
    const g = this.cfg.gateway;
    const day0 = kstDayStart(this.now());
    const today = formatDbTime(day0, 8);
    const tomorrow = formatDbTime(day0 + DAY_MS, 8);
    if (this.flightsToday && this.flightsToday.date !== today) {
      // 넘겨받은 값은 오래된 것이므로 fetchedAt을 0으로 두어 바로 다시 받게 한다
      this.flightsToday = this.flightsTomorrow?.date === today ? { ...this.flightsTomorrow, fetchedAt: 0 } : null;
    }
    if (this.flightsTomorrow && this.flightsTomorrow.date !== tomorrow) this.flightsTomorrow = null;
    // 다시 받는 주기는 운항 상태가 바뀌는 시계로 잰다: mock은 시뮬레이터 시각(빨리 감기에서 상태가 늦지 않게), 실제 Gateway는 서버 시계
    const clock = () => (this.cfg.mode === 'mock' ? this.now() : Date.now());
    // 시계가 받은 시각보다 이르면(첫 수집 전 서버 시계로 받았다) 바로 다시 받는다
    const due = (c: FlightCache | null, everyMs: number) => !c || clock() - c.fetchedAt >= everyMs || (this.cfg.mode === 'mock' && clock() < c.fetchedAt);
    const fetch = async (date: string, label: string): Promise<FlightCache | null> => {
      try {
        return { date, rows: await g.flights(date), fetchedAt: clock() };
      } catch (e) {
        console.warn(`[flights] ${label} 운항 정보 수신 실패 (직전 값 사용, 다음 주기에 재시도):`, e instanceof Error ? e.message : e);
        return null;
      }
    };
    if (due(this.flightsToday, FLIGHTS_TODAY_MS)) this.flightsToday = (await fetch(today, '당일')) ?? this.flightsToday;
    if (due(this.flightsTomorrow, FLIGHTS_TOMORROW_MS)) this.flightsTomorrow = (await fetch(tomorrow, '다음 날')) ?? this.flightsTomorrow;
    // 평시 운항편(편당 평시 물량 계산용)은 한 번만 받는다. 시뮬레이터의 평시 하루는 당일과 같은 날짜다 (recomputeBaselineProfile과 같은 전제)
    if (this.baselineStore && !this.baselineFlights && this.cfg.baselineGateway) {
      try {
        this.baselineFlights = await this.cfg.baselineGateway.flights(today);
        this.forecastModels = null;
      } catch (e) {
        console.warn('[flights] 평시 운항 정보 수신 실패 (다음 주기에 재시도):', e instanceof Error ? e.message : e);
      }
    }
  }

  /** 예측 계산. 예외가 나도 스냅샷은 나가야 하므로 null을 돌려주고 경고만 남긴다 */
  private computeForecast(now: number): Forecast | null {
    try {
      const settings = this.cfg.settings.get();
      const input = {
        store: this.store, baseline: this.baselineStore,
        flightsToday: this.flightsToday?.rows ?? null, flightsTomorrow: this.flightsTomorrow?.rows ?? null,
        baselineFlights: this.baselineFlights, settings, now,
      };
      // 평시 모델은 평시 기준선을 받은 뒤 한 번 만들어 재사용한다. 기준선이 없으면 buildForecast가 현재 스토어에서 만든다
      if (this.baselineStore && !this.forecastModels) this.forecastModels = buildForecastModels(input);
      return buildForecast({ ...input, models: this.baselineStore ? this.forecastModels ?? undefined : undefined });
    } catch (e) {
      console.warn('[forecast] 예측 계산 실패 (forecast: null로 내보냄):', e instanceof Error ? e.message : e);
      return null;
    }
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
    // 수집 상태는 서버 시계로 잰다 (lastPollAt이 서버 시계다). 수집이 실패해도 스냅샷은 계속 만들어 내보낸다
    const wall = Date.now();
    const health = isStale(this.lastPollAt, wall, this.staleBaseMs());
    const snap = aggregate({
      store: this.store, vocs: this.vocs, liveProfile, baseline: this.baseline, settings, now,
      flightsToday: this.flightsToday?.rows ?? null,
      // 테스트용 가짜 설정 저장소에는 warnings가 없을 수 있다
      settingsWarnings: this.cfg.settings.warnings?.() ?? [],
      events: [], insight: this.currentInsight(now),
      collector: {
        lastPollAt: this.lastPollAt ? new Date(this.lastPollAt).toISOString() : null,
        lagSec: this.lastPollAt ? Math.round((wall - this.lastPollAt) / 1000) : 0,
        stale: health.stale, staleMin: health.staleMin,
        mode: this.cfg.mode, error: this.error, billsTracked: this.store.bills.size, sim: this.simCollector(),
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
    snap.forecast = this.computeForecast(now);
    if (snap.forecast) {
      snap.forecast.accuracy = this.accuracy;
      // 오래된 자료로 낸 예측은 인도장마다 표시한다 (화면 · 보고가 사실처럼 쓰지 않게)
      if (health.stale) for (const g of snap.forecast.gates) g.stale = true;
    }
    this.snapshot = snap;
    this.emit('snapshot', snap);
  }

  /* ───────── 이력 ───────── */
  /**
   * 구간 이동 건수: 수집마다 빌별 흐름 행을 직전 수집과 비교해 지금 시(KST, Gateway/시뮬레이터 시각)에 누적하고,
   * 시가 바뀌면 끝난 시를 이력 flows 1건으로 쓴다 (날이 바뀔 때도). 기동 · 초기화 뒤 첫 수집은 기준만 잡는다.
   * 기록 · 로그에는 건수만 나간다 (빌번호 · 고객번호 없음).
   */
  private trackFlows() {
    const snap = this.snapshot;
    if (!snap || !this.asOfMs) return;
    const rows = [];
    for (const b of this.store.bills.values()) rows.push(flowRowOf(b));
    const closed = this.flows.observe(rows, Date.parse(snap.asOf));
    if (closed) this.writeHistory(closed);
  }

  /** 아직 이력에 쓰지 않은 지금 시의 구간 이동 누적 (흐름 분석 API의 오늘 자료). 없으면 null */
  pendingFlows(): FlowsRecord | null {
    return this.flows.pending();
  }

  /** 이력 쓰기. 실패해도 수집은 계속해야 하므로 기다리지 않고 경고만 남긴다 (기록 내용은 로그에 남기지 않는다) */
  private writeHistory(rec: HistoryRecord) {
    const h = this.cfg.history;
    if (!h) return;
    // append가 동기적으로 던지는 구현이어도 잡히도록 Promise 안에서 부른다
    void Promise.resolve().then(() => h.append(rec)).catch((e) => {
      console.warn(`[history] ${rec.kind} 기록 쓰기 실패 (수집은 계속):`, e instanceof Error ? e.message : e);
    });
  }

  /**
   * 수집 주기마다 불리지만 구간 요약은 시뮬레이터/Gateway 시각으로 10분 칸이 바뀔 때만 1건 쓰고,
   * 오래된 파일 정리는 그 시각의 날짜가 바뀔 때 한 번 한다.
   * Gateway 시각을 아직 모르면(첫 수집 실패) 서버 시계로 쓰거나 지우지 않는다: 시뮬레이터 날짜와 달라 엉뚱한 파일을 건드릴 수 있다.
   *
   * 수집 이상(`collector.stale`)인 동안은 구간 요약을 쓰지 않는다: 직전 자료로 만든 수치라 그 시각의 현황이 아니다.
   * 이력에는 그 시간이 빈 칸으로 남고, 수집이 돌아온 첫 주기에 바로 1건 쓴다.
   * 직전 수집이 실패했으면 예측 · 실제 기록도 미룬다: 끝난 구간의 실제 값이 덜 세어진 채 굳지 않게, 수집이 돌아온 뒤 채워 쓴다.
   */
  private recordHistory() {
    const h = this.cfg.history;
    const snap = this.snapshot;
    if (!h || !snap || !this.asOfMs) return;
    const now = Date.parse(snap.asOf);
    const slot = clustersSlot(now);
    if (slot !== this.historySlot && !snap.collector.stale) {
      this.historySlot = slot;
      // 스냅샷 전체가 아니라 구간별 요약 수치만 남긴다
      this.writeHistory({
        kind: 'clusters', t: now,
        items: snap.clusters.map((c) => ({ id: c.id, count: c.count, avgDwellMin: c.avgDwellMin, ratio: c.ratio, level: c.level, voc1h: c.voc.count1h })),
      });
      this.recordOnePack(now);
    }
    if (this.error === null) this.recordForecastAndActual(now, snap.forecast);
    const accuracySlot = Math.floor(now / (ACCURACY_REFRESH_MIN * MIN_MS));
    if (accuracySlot !== this.accuracySlot) {
      this.accuracySlot = accuracySlot;
      void this.refreshAccuracy(now);
    }
    // 이력 정리 기준 시각: 시뮬레이터(mock)는 서버 시계. 화면에서 먼 미래 날짜를 적용해도 그날을 "오늘"로 보고
    // 쌓인 이력을 지우지 않게 한다 (사용자 결정, 2026-12-16). 실제 Gateway는 Gateway 시각 그대로.
    const pruneAt = this.cfg.mode === 'mock' ? Date.now() : now;
    const day = formatDbTime(pruneAt, 8);
    if (day !== this.historyPrunedDay) {
      this.historyPrunedDay = day;
      const keepDays = this.cfg.historyKeepDays ?? DEFAULT_HISTORY_KEEP_DAYS;
      void Promise.resolve().then(() => h.prune(pruneAt, keepDays)).then((n) => {
        if (n > 0) console.log(`[history] ${keepDays}일보다 오래된 이력 파일 ${n}개 삭제`);
      }).catch((e) => {
        console.warn('[history] 오래된 이력 정리 실패 (수집은 계속):', e instanceof Error ? e.message : e);
      });
    }
  }

  /**
   * 원패킹 분석(오늘 출국분)의 집계를 구간 요약과 같은 10분 칸에 1건 남긴다. 고객번호가 있는 빌이 없으면 쓰지 않는다.
   * 계산이 실패해도 수집은 계속해야 하므로 경고만 남긴다 (고객번호 · 빌번호는 기록에도 로그에도 남기지 않는다).
   */
  private recordOnePack(now: number) {
    try {
      const analysis = this.onePack(undefined, now);
      if (analysis) this.writeHistory({ kind: 'onepack', t: now, analysis });
    } catch (e) {
      // 예외 메시지는 남기지 않는다 — 고객번호 · 묶음 키가 메시지에 섞여 로그로 나갈 길을 막는다. 종류만 남긴다
      console.warn('[onepack] 원패킹 분석 계산 실패 (기록하지 않음, 수집은 계속):', e instanceof Error ? e.name : '알 수 없는 오류');
    }
  }

  /**
   * 30분 경계(시뮬레이터/Gateway 시각)를 지난 첫 수집 때:
   * - 방금 끝난 구간의 실제 값(도착 · 인도 건수, 도착→인도 평균 시간)을 인도장별로 남긴다.
   *   수집이 멈췄다 돌아와 여러 구간을 건너뛰었으면 최근 3시간분까지 채워 쓴다.
   * - 그때의 예측에서 60분 뒤 · 120분 뒤에 시작하는 구간만 남긴다 (추정값).
   * 기동 뒤 첫 수집에서는 쓰지 않는다 (경계가 아니다). 재시작으로 같은 구간이 두 번 쓰이면 정확도 계산이 뒤의 것을 쓴다.
   */
  private recordForecastAndActual(now: number, forecast: Forecast | null) {
    const bucketMs = FORECAST_BUCKET_MIN * MIN_MS;
    const boundary = bucketFloor(now, FORECAST_BUCKET_MIN);
    const bucket = boundary / bucketMs;
    const prev = this.accuracyBucket;
    if (bucket === prev) return;
    this.accuracyBucket = bucket;
    if (prev === null || bucket < prev) return;
    for (let b = Math.max(prev, bucket - ACTUAL_BACKFILL_BUCKETS); b < bucket; b++) {
      for (const rec of actualHistoryRecords(this.store, b * bucketMs, FORECAST_BUCKET_MIN, now)) this.writeHistory(rec);
    }
    if (forecast && now - boundary <= FORECAST_RECORD_MAX_LATE_MIN * MIN_MS) {
      for (const rec of forecastHistoryRecords(forecast, now)) this.writeHistory(rec);
    }
  }

  /**
   * 최근 24시간의 예측 · 실제 기록을 읽어 정확도를 다시 계산한다 (10분마다, 설정이 바뀌었을 때).
   * 결과는 다음 스냅샷부터 `forecast.accuracy`에 실린다. 읽지 못하면 직전 값을 그대로 둔다.
   * 정체 판정은 예측 기록에 남은 그때의 목표 대기로 하고, 지금 설정값은 그 값이 없는 옛 기록에만 쓴다 (결정 #50).
   */
  async refreshAccuracy(now: number): Promise<void> {
    const h = this.cfg.history;
    if (!h?.read) return;
    const from = now - ACCURACY_WINDOW_HOURS * 3600_000;
    try {
      const [fromDay, toDay] = [formatDbTime(from - 2 * 3600_000, 8), formatDbTime(now, 8)];
      // 2시간 전 예측은 범위 시작보다 2시간 앞서 쓰였으므로 그 날짜 파일부터 읽는다
      const epoch = this.epoch;
      const [forecasts, actuals] = await Promise.all([h.read(fromDay, toDay, 'forecast'), h.read(fromDay, toDay, 'actual')]);
      if (epoch !== this.epoch) return; // 읽는 사이에 시뮬레이터 설정이 적용됐다
      this.accuracy = forecastAccuracy([...forecasts, ...actuals], this.cfg.settings.get().targetWaitMin, from, now);
    } catch (e) {
      console.warn('[history] 예측 정확도 계산 실패 (직전 값 유지):', e instanceof Error ? e.message : e);
    }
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
  /**
   * 스냅샷에 실을 인사이트: 신선한 에이전트 결과가 있으면 그것을, 없거나 오래됐으면 서버가 직접 만든 것을 쓴다.
   * 받은 지 45분이 넘었거나 기준 시각이 45분보다 오래된 결과는 버린다 (최신 분석처럼 보이지 않게).
   */
  private currentInsight(now: number): Insight | null {
    const a = this.agent;
    if (a && !(isFresh(a.receivedAt, now) && isFresh(a.asOf, now))) {
      this.agent = null;
      this.lastInsightAt = 0; // 갖고 있던 인사이트는 에이전트 결과보다 오래됐으므로 다음 주기에 바로 새로 만든다
      console.log(`[agents] 결과 ${a.insight.agentRun?.runId ?? ''} 기한이 지나 기존 방식 인사이트로 돌아갑니다`);
    }
    return this.agent?.insight ?? this.insight;
  }

  /**
   * 에이전트 결과(형식 검사를 통과한 것)를 받아 바로 스냅샷을 다시 만들어 내보낸다 (POST /api/agents/result).
   * 문장은 고치지 않는다. 이력에는 기존 인사이트와 같이 머리 문장만(가리기를 거쳐) 남긴다.
   * 아직 수집 전이거나 기준 시각이 오래됐거나 어긋나면 받지 않는다.
   */
  acceptAgentResult(r: AgentResult): AgentResultOutcome {
    if (!this.asOfMs || !this.snapshot) return { ok: false, reason: 'not_ready', message: '초기 수집 중입니다' };
    const now = this.now();
    const problem = agentResultTiming(r, now, this.agent?.asOf ?? null);
    if (problem) {
      console.warn(`[agents] 결과 ${r.runId} 받지 않음: ${problem}`);
      return { ok: false, reason: 'timing', message: problem };
    }
    const insight = toInsight(r, now);
    this.agent = { insight, receivedAt: now, asOf: Date.parse(r.asOf) };
    this.writeHistory({ kind: 'insight', t: now, headline: maskPii(insight.headline.title).text, source: insight.source });
    console.log(`[agents] 결과 ${r.runId} 받음 (기준 ${insight.generatedAt})`); // 문장은 로그에 남기지 않는다
    this.rebuild();
    return { ok: true, insight };
  }

  private maybeInsight() {
    const snap = this.snapshot;
    if (!snap || this.insightRunning) return;
    // 신선한 에이전트 결과를 내보내는 동안에는 따로 만들지 않는다. 기한이 지나면 다음 주기에 바로 만든다
    if (this.agent) return;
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
    const epoch = this.epoch;
    this.insightRunning = (async () => {
      try {
        const signals = computeSignals(this.store, this.baselineStore, this.now());
        const ins = await this.cfg.insight.generate(snap, signals);
        // 만드는 사이에 시뮬레이터 설정이 적용됐으면 예전 자료로 만든 문구이므로 쓰지 않는다
        if (epoch !== this.epoch) return ins;
        this.insight = ins;
        // 이력은 장기 보관되므로 머리 문장도 가리기를 거친다 (AI 문구에 번호 · 이름이 섞였을 때 대비)
        this.writeHistory({ kind: 'insight', t: this.now(), headline: maskPii(ins.headline.title).text, source: ins.source });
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
    // 선행시간 기본값(pickupLead)이 모델에 들어가므로 모델도 다시 만든다
    this.forecastModels = null;
    this.rebuild();
    // 목표 대기시간이 바뀌면 정체 예고 적중 판정도 달라진다
    if (this.asOfMs && this.snapshot) void this.refreshAccuracy(Date.parse(this.snapshot.asOf));
  }

  signals() {
    return computeSignals(this.store, this.baselineStore, this.now());
  }

  /**
   * 원패킹 분석 (GET /api/onepack): 스토어의 빌을 고객 묶음으로 나눠 출국일이 `date`(YYYYMMDD)인 고객을 집계한다.
   * `date`가 없으면 `now`의 KST 날짜(오늘). `now`의 기본값은 Gateway 시각이고, 이력 기록은 스냅샷 시각을 넘긴다.
   * 고객번호가 있는 빌이 하나도 없으면 null (Gateway가 고객번호를 주지 않거나 아직 수집 전).
   * 기준값(집단별 최소 고객 수 · 건당 작업시간)은 설정에서 오고 결과에 함께 싣는다 (결정 #40). 결과는 집계뿐이다 — 고객번호 · 묶음 키 · 빌번호는 없다.
   * 스토어 정리(BillStore.prune)는 출국일이 오늘보다 앞선 미인도 · 반입 빌만 지우므로 오늘 출국분 계산에는 영향이 없다.
   * 지난 날짜는 이 계산이 아니라 그날 이력 기록(정리 전, 그날 안에 쓴 값)을 쓴다 (onepack/routes.ts).
   */
  onePack(date?: string, now: number = this.now()): OnePackAnalysis | null {
    let hasCustNo = false;
    for (const b of this.store.bills.values()) {
      if (b.custNo) {
        hasCustNo = true;
        break;
      }
    }
    if (!hasCustNo) return null;
    const { minSample, mergeMinPerBill } = this.cfg.settings.get().onePack;
    // 출국 판정은 운항 정보의 변경 출발(ESTM → SCHD), 없으면 헤더 (결정 #44). 오늘 · 내일 운항 정보를 함께 넘긴다 (편명 중복은 헤더 출국에 가까운 편)
    const flights = [...(this.flightsToday?.rows ?? []), ...(this.flightsTomorrow?.rows ?? [])];
    const { groups, noKey, canceledByDate } = groupCustomers(this.store.bills.values(), flights);
    const day = date ?? formatDbTime(now, 8);
    return analyzeOnePack(day, groups.map(splitInfo), now, { minSample, mergeMinPerBill }, noKey, canceledByDate.get(day) ?? 0);
  }

  /**
   * 에이전트 파이프라인용 자료 (GET /api/agents/feed). 스냅샷이 아직 없으면 null.
   * 기준 시각은 지금이 아니라 마지막 스냅샷의 시각이다: 신호 · VOC 범위 · 평시 비율을 스냅샷과 같은 시점으로 맞춘다.
   * VOC 본문은 buildAgentFeed 안에서 가린 뒤에만 나간다.
   */
  agentFeed(windowMin: number = AGENT_FEED_WINDOW_MIN): AgentFeed | null {
    const snapshot = this.snapshot;
    if (!snapshot) return null;
    const now = Date.parse(snapshot.asOf);
    return buildAgentFeed({
      snapshot, now, windowMin,
      signals: computeSignals(this.store, this.baselineStore, now),
      vocs: this.vocs.map((v) => ({ t: v.t, channel: v.channel, type: VOC_TYPE_CD_BY_SENTIMENT[v.sentiment], text: v.text })),
      baselineRatio: baselineRatiosAt(this.baseline.profile, now),
    });
  }

  clusterName(id: ClusterId) {
    return CLUSTER_BY_ID[id].name;
  }
}
