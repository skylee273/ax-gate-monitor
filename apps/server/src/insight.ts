/**
 * 정체 원인 · 해결 방안 인사이트.
 * - 기본: Claude(구조화 출력)로 생성. 근거 수치는 집계·파생 신호에서만 가져오도록 지시한다.
 * - AI 인증 정보가 없거나 오류·거절이면 같은 형식의 규칙 기반 인사이트로 대체한다.
 * - VOC 본문은 개인정보를 가린 뒤에만 보낸다 (ADR-006). 가리기는 buildAiInput 한 곳에서 한다.
 *   AI_SEND_VOC_TEXT=false이면 본문을 아예 보내지 않고 건수 · 키워드 집계만 보낸다.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { CLUSTER_BY_ID, CLUSTERS, LEVEL_LABEL, toIsoKst, type ClusterId, type Insight, type Snapshot } from '@ax/shared';
import { addMaskCounts, emptyMaskCounts, MASK_LABEL, maskPii, type MaskKind } from './mask.js';
import type { Signals } from './signals.js';

/** 처리상태 → 작업이 일어나는 구간 (원인 → 도면 위치) */
const STATE_CLUSTER: Record<string, ClusterId> = {
  P01: 'shop', P02: 'shop', P03: 'shop', P04: 'shopwh', P05: 'shopwh', P06: 'shopwh', P08: 'tcenter', P09: 'tcenter', P10: 'tcenter', P11: 'tcenter',
};

const CLUSTER_IDS = CLUSTERS.map((c) => c.id) as [ClusterId, ...ClusterId[]];

const InsightSchema = z.object({
  headline: z.object({ title: z.string(), clusterId: z.enum(CLUSTER_IDS).nullable() }),
  summary: z.string(),
  causes: z.array(z.object({ title: z.string(), detail: z.string(), sharePct: z.number().int() })),
  actions: z.array(z.object({ title: z.string(), expectedEffect: z.string() })),
  cards: z.array(z.object({ tone: z.enum(['jam', 'warn', 'info']), title: z.string(), metric: z.string(), body: z.string() })),
  clusterNotes: z.array(z.object({ clusterId: z.enum(CLUSTER_IDS), note: z.string() })),
});

const SYSTEM = `당신은 인천공항 면세점 인도 물류 관제 분석가입니다. 실시간 집계 수치를 보고 어디서 정체가 생겼는지, 왜 생겼는지, VOC(고객의 소리)와 어떻게 연결되는지, 무엇을 하면 해소되는지를 관제 담당자에게 짧고 정확하게 알려줍니다.

## 업무 흐름
판매빌은 주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령 5단계로 이동합니다.
- 판매형태: 대면(매장 판매), 전시점(점 창고 출고), 전시통물(통합물류센터 출고)
- 경로: 점 직행(점창고·점보세 → 점→인도장 운송 → T1 인도장 동/서·탑승동), 통물 경유(점→통물 이동 또는 통물 출고 → 원패킹 → 최초운송면장등록·확정 → 통물→T1/T2 보세운송 → 인도장)
- 빌상태(00 매출, 01 면장등록, 02 면장확정, 03 이동확정, 04 고객인도, 05 미인도, 06/07 반입면장등록/확정)와 상품위치(00 매장 … 31 인도장, 41 고객) 조합으로 17개 처리상태를 구분합니다.
- 물리 구간 10개: shop T1 면세매장, shopwh T1 점창고·점보세, tcenter 통합물류센터, s2g 점→인도장, t2g1 통물→T1, t2g2 통물→T2, gT1E T1 인도장 동, gT1W T1 인도장 서, gCon 탑승동 인도장, gT2 T2 인도장.
- 체류 = 현재 시각 − 현재 처리상태 진입 시각. 정체 판정: 체류/SLA 비율이 경계(warn, jam)를 넘으면 주의·정체.
- 인도장 대기 체류는 고객 방문 시각에 좌우되므로 길다고 바로 문제는 아닙니다. 상품이 늦게 도착해 고객이 기다리는 경우가 문제입니다.

## 입력
JSON으로 현재 스냅샷 요약이 옵니다: 구간별 체류·SLA·VOC, 단계별 현재 vs 평시, 파생 신호(보세운송 배차 간격·적재량 추정, 처리상태별 처리시간 vs 평시), 체류–VOC 시간 지연 계열(10분 단위), 최근 VOC 본문(매핑 방식·신뢰도 포함), 출국 임박 리스크, 미인도 현황.
VOC 매핑: bill=빌번호로 확정, inferred=편명·본문으로 추정(신뢰도 낮을 수 있음), none=매핑 불가.
VOC 본문의 [전화] · [이메일] · [여권] · [주민번호] · [카드] · [번호] · [이름]은 개인정보를 가린 자리입니다. recentVoc가 null이면 본문 없이 recentVocStats(건수 · 키워드 집계)만 옵니다.

## 작성 규칙
- 한국어, 관제 화면에 들어갈 짧은 문장. 숫자는 입력에 있는 값만 쓰고 새 수치를 지어내지 마세요. 추정이면 "추정", "예상"을 붙이세요.
- 근본 원인과 증상을 구분하세요. 예: 인도장 VOC 급증의 원인이 상류 보세운송 지연이면 그렇게 쓰세요.
- headline: 지금 가장 중요한 병목 한 줄(40자 이내)과 해당 구간 id.
- summary: 2~3문장. 무엇이 어디서 얼마나, 왜, 어디로 번지는지.
- causes: 기여 요인 3~4개, sharePct는 정수이고 합이 100. 파생 신호(배차 간격, 처리시간 배율 등)를 근거로 드세요.
- actions: 바로 실행할 조치 2~3개. expectedEffect에는 입력 수치로 계산 가능한 기대 효과(예: 대기 건수를 적재량으로 나눈 해소 시간)를 쓰세요.
- cards: 정확히 3개. ① tone=jam: 정체와 VOC의 시간 관계(지연 계열 근거, metric 예: "19건 · 평시 4건"), ② tone=warn: VOC가 실제로 어느 구간 문제에서 나오는지, ③ tone=info: 고객 안내·앱 표시 등 VOC를 줄일 개선 제안. metric은 짧게.
- clusterNotes: 주의·정체 구간과 VOC가 평시보다 많은 구간에 대해 1~2문장 분석.`;

export interface InsightOptions {
  mode: 'auto' | 'llm' | 'rule';
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** VOC 본문(가린 것)을 AI에 보낼지. 생략하면 환경변수 AI_SEND_VOC_TEXT를 따른다 (기본 true) */
  sendVocText?: boolean;
}

export class InsightService {
  private client: Anthropic | null = null;
  private llmDisabledUntil = 0;
  private lastError: string | null = null;
  constructor(private o: InsightOptions) {}

  async generate(snap: Snapshot, signals: Signals): Promise<Insight> {
    const now = Date.parse(snap.asOf);
    if (this.o.mode !== 'rule' && Date.now() >= this.llmDisabledUntil) {
      try {
        return await this.llm(snap, signals, now);
      } catch (e) {
        this.lastError = this.describe(e);
        console.warn(`[insight] AI 생성 실패 → 규칙 기반: ${this.lastError}`);
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || /credentials|api key|auth/i.test(String(e))) {
          this.llmDisabledUntil = Date.now() + 30 * 60_000; // 인증 문제는 30분간 재시도하지 않음
        }
        if (this.o.mode === 'llm') throw e;
      }
    }
    return { ...ruleInsight(snap, signals, now), error: this.o.mode === 'rule' ? undefined : this.lastError ?? undefined };
  }

  private describe(e: unknown) {
    if (e instanceof Anthropic.AuthenticationError) return 'Claude API 인증 정보 없음 (ANTHROPIC_API_KEY 또는 ant auth login 필요)';
    if (e instanceof Anthropic.RateLimitError) return 'Claude API 요청 한도 초과';
    if (e instanceof Anthropic.APIConnectionError) return 'Claude API 연결 실패';
    if (e instanceof Anthropic.APIError) return `Claude API 오류 ${e.status ?? ''}`.trim();
    return e instanceof Error ? e.message : String(e);
  }

  private async llm(snap: Snapshot, signals: Signals, now: number): Promise<Insight> {
    this.client ??= new Anthropic();
    // 전송 본문은 여기서 한 번만 만든다. VOC 본문은 buildAiInput 안에서 가려진다
    const input = buildAiInput(snap, signals, { sendVocText: this.o.sendVocText ?? sendVocTextFromEnv() });
    console.log(formatMaskLog(input)); // 건수만. 본문은 로그에 남기지 않는다
    const res = await this.client.beta.messages.parse({
      model: this.o.model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: this.o.effort, format: betaZodOutputFormat(InsightSchema) },
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: JSON.stringify(input.context) }],
    });
    if (res.stop_reason === 'refusal') throw new Error(`AI가 요청을 거절함 (${res.stop_details?.category ?? 'unknown'})`);
    const out = res.parsed_output;
    if (!out) throw new Error(`AI 응답 파싱 실패 (stop_reason=${res.stop_reason})`);
    this.lastError = null;
    return {
      generatedAt: toIsoKst(now), source: 'llm', model: res.model,
      // 순위는 AI가 낸 순서 (결정 #11: 모든 원인에 rank)
      headline: out.headline, summary: out.summary, causes: out.causes.map((c, i) => ({ ...c, rank: i + 1 })), actions: out.actions, cards: out.cards.slice(0, 3),
      clusterNotes: Object.fromEntries(out.clusterNotes.map((n) => [n.clusterId, n.note])),
    };
  }
}

/** 환경변수 AI_SEND_VOC_TEXT 해석: false · 0 · off · no이면 본문을 보내지 않는다 (기본은 가린 본문 전송) */
export function sendVocTextFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  return !['false', '0', 'off', 'no'].includes((env.AI_SEND_VOC_TEXT ?? '').trim().toLowerCase());
}

export interface AiInputOptions {
  /** false이면 VOC 본문을 넣지 않고 건수 · 키워드 집계만 넣는다. 생략하면 환경변수 AI_SEND_VOC_TEXT */
  sendVocText?: boolean;
}

/** AI에 본문을 보내는 최근 VOC 건수 상한 */
const RECENT_VOC_MAX = 15;

/**
 * AI로 보내는 내용과 가린 건수.
 * VOC 본문이 전송 내용에 들어가는 곳은 여기 하나다 — 모든 본문은 maskPii를 거친다.
 * vocTextSent: 본문을 보낸 VOC 건수 (본문을 보내지 않으면 null)
 */
export function buildAiInput(snap: Snapshot, signals: Signals, opts: AiInputOptions = {}) {
  const sendVocText = opts.sendVocText ?? sendVocTextFromEnv();
  const recent = snap.voc.feed.slice(0, RECENT_VOC_MAX);
  let maskCounts = emptyMaskCounts();
  const recentVoc = sendVocText
    ? recent.map((v) => {
        const masked = maskPii(v.text);
        maskCounts = addMaskCounts(maskCounts, masked.counts);
        return {
          at: v.at.slice(11, 16), channel: v.channel, sentiment: v.sentiment, text: masked.text,
          cluster: v.clusterId ? CLUSTER_BY_ID[v.clusterId].name : null, matchedBy: v.matchedBy, confidence: v.confidence,
        };
      })
    : null;
  // 본문을 보내지 않을 때: 건수와 표준 키워드(voc.ts의 고정 목록) 집계만
  const kw = new Map<string, number>();
  for (const v of recent) for (const k of v.keywords) kw.set(k, (kw.get(k) ?? 0) + 1);
  const recentVocStats = sendVocText
    ? null
    : { count: recent.length, keywords: [...kw].map(([keyword, count]) => ({ keyword, count })).sort((a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword, 'ko')) };

  const context = {
    asOf: snap.asOf,
    thresholds: snap.settings.thresholds,
    kpi: snap.kpi,
    clusters: snap.clusters.map((c) => ({
      id: c.id, name: c.name, stage: c.stage, level: LEVEL_LABEL[c.level], count: c.count, avgDwellMin: c.avgDwellMin, slaMin: c.sla, ratio: c.ratio,
      trendAvgDwellMin: c.trend.map((x) => x.avgDwellMin),
      voc1h: c.voc.count1h, vocBaseline: c.voc.baseline, vocKeywords: c.voc.keywords,
      topRows: c.rows.filter((r) => r.avgDwellMin !== null).sort((a, b) => b.count * b.avgDwellMin! - a.count * a.avgDwellMin!).slice(0, 4)
        .map((r) => ({ state: r.processState, saleType: r.saleType, code: `${r.bill}/${r.loc}`, count: r.count, avgDwellMin: r.avgDwellMin })),
    })),
    stagesNowVsBaseline: snap.delay.stageCompare,
    signals,
    vocSummary: {
      total1h: snap.voc.total1h, baseline1h: snap.voc.baseline1h, vsBaselinePct: snap.voc.vsBaselinePct,
      congestedSharePct: snap.voc.congestedSharePct, correlationR: snap.voc.correlationR, mapping: snap.voc.mapping,
    },
    lagSeries: { cluster: CLUSTER_BY_ID[snap.voc.lag.clusterId].name, buckets: snap.voc.lag.buckets },
    /** 가린 VOC 본문. 본문을 보내지 않으면 null */
    recentVoc,
    /** 본문을 보내지 않을 때의 건수 · 키워드 집계. 본문을 보내면 null */
    recentVocStats,
    departureRisk: { windowMin: snap.departureRisk.windowMin, total: snap.departureRisk.total, flights: snap.departureRisk.items.slice(0, 5) },
    undelivered: snap.undelivered,
  };
  return { context, vocTextSent: recentVoc ? recentVoc.length : null, maskCounts };
}

/** AI에 넘기는 입력: 스냅샷을 판단에 필요한 만큼만 줄인다 (VOC 본문은 가린 것만 들어간다) */
export function buildContext(snap: Snapshot, signals: Signals, opts: AiInputOptions = {}) {
  return buildAiInput(snap, signals, opts).context;
}

/** 요청 로그 한 줄: 가린 건수 합계만 담는다. 본문은 넣지 않는다 */
export function formatMaskLog(input: { vocTextSent: number | null; maskCounts: Record<MaskKind, number> }): string {
  if (input.vocTextSent === null) return '[insight] VOC 본문 미전송 (AI_SEND_VOC_TEXT=false), 건수 · 키워드 집계만 전송';
  const parts = (Object.keys(MASK_LABEL) as MaskKind[]).filter((k) => input.maskCounts[k] > 0).map((k) => `${MASK_LABEL[k]} ${input.maskCounts[k]}`);
  return `[insight] VOC ${input.vocTextSent}건 전송, 가림 ${parts.length ? parts.join(' · ') : '없음'}`;
}

/* ───────── 규칙 기반 인사이트 ───────── */
export function ruleInsight(snap: Snapshot, signals: Signals, now: number): Insight {
  const byId = new Map(snap.clusters.map((c) => [c.id, c]));
  // 헤드라인: 상류(창고·보세운송) 병목을 우선. 인도장 체류는 고객 방문 시각 영향이 커서 상류가 원활할 때만
  const ranked = [...snap.clusters].filter((c) => c.count > 0).sort((a, b) => b.ratio - a.ratio);
  const worst = ranked.find((c) => c.stage <= 2 && c.level !== 'ok') ?? ranked[0];
  // weight는 정렬에만 쓴다. 단위가 다른 무게(배차 · 처리시간 · VOC)를 섞으므로 비율(%)로 바꾸지 않는다 (결정 #11)
  const causes: { title: string; detail: string; evidence: string; weight: number; clusterId: ClusterId }[] = [];
  const times = (v: number) => `${v.toFixed(1)}배`;
  const actions: Insight['actions'] = [];

  for (const d of signals.dispatch) {
    if (d.recentMedianIntervalMin && d.baselineMedianIntervalMin && d.recentMedianIntervalMin > d.baselineMedianIntervalMin * 1.3) {
      const c = byId.get(d.clusterId)!;
      causes.push({
        title: `${d.route} 보세운송 배차 간격 확대`,
        detail: `도착 묶음 간격 평시 ${d.baselineMedianIntervalMin}분 → 최근 ${d.recentMedianIntervalMin}분(추정), 1회 적재 ${d.recentAvgLoad ?? '-'}건 · 현재 대기 ${d.waitingNow}건, 체류 ${c.avgDwellMin}분`,
        evidence: `배차 간격 평시의 ${times(d.recentMedianIntervalMin / d.baselineMedianIntervalMin)}`,
        weight: (d.recentMedianIntervalMin / d.baselineMedianIntervalMin - 1) * Math.max(d.waitingNow, 1),
        clusterId: d.clusterId,
      });
      const load = d.baselineAvgLoad ?? d.recentAvgLoad ?? 30;
      actions.push({ title: `${d.route} 보세운송 1회 추가 배차`, expectedEffect: `대기 ${d.waitingNow}건 중 약 ${Math.min(d.waitingNow, Math.round(load))}건 즉시 해소 예상 (평시 1회 적재 ${load}건 기준)` });
    }
  }
  // 보세운송 대기(P07·P12)는 배차 신호로, 인도장(P13)은 고객 방문 영향이라 처리시간 원인에서 제외
  const workStates = signals.processTime.filter((p) => !['P07', 'P12', 'P13'].includes(p.stateId));
  for (const p of workStates.slice(0, 4)) {
    if (!p.ratio || p.ratio < 1.3 || p.completed < 5) continue;
    causes.push({
      title: `${p.name} 처리시간 증가`,
      detail: `최근 1시간 평균 ${p.recentAvgMin}분 (평시 ${p.baselineAvgMin}분, ${Math.round(p.ratio * 100)}%) · 처리 ${p.completed}건`,
      evidence: `처리시간 평시의 ${times(p.ratio)} · 완료 ${p.completed}건`,
      weight: (p.ratio - 1) * p.completed,
      clusterId: STATE_CLUSTER[p.stateId] ?? 'tcenter',
    });
    if (actions.length < 3) actions.push({ title: `${p.name} 작업 인력 재배치`, expectedEffect: `처리시간 평시 수준(${p.baselineAvgMin}분) 회복 시 후속 구간 유입 정상화` });
  }
  const gateQueue = snap.clusters.filter((c) => c.stage === 3 && c.voc.keywords.includes('대기 줄') && c.voc.count1h >= snap.settings.vocBadgeMin);
  for (const g of gateQueue) {
    const base = g.voc.baseline;
    causes.push({
      title: `${g.name} 접수·인도 대기열`,
      detail: `VOC ${g.voc.count1h}건(평시 ${base === null ? '없음' : `${base}건`}) 중 '대기 줄' 키워드 다수`,
      evidence: base ? `'대기 줄' VOC 평시의 ${times(g.voc.count1h / base)}` : `'대기 줄' VOC ${g.voc.count1h}건 (평시 ${base === null ? '없음' : '0건'})`,
      weight: g.voc.count1h / Math.max(base ?? 0, 1),
      clusterId: g.id,
    });
    if (actions.length < 3) actions.push({ title: `${g.name} 접수·인도 인력 1명 추가`, expectedEffect: `대기 줄 관련 VOC 감소 예상` });
  }
  const top = causes.sort((a, b) => b.weight - a.weight).slice(0, 4);

  // 카드 ①: 정체 → VOC 시간 관계
  const lag = snap.voc.lag;
  const lagC = byId.get(lag.clusterId)!;
  const firstJam = lag.buckets.findIndex((b) => b.level === 'jam' || b.level === 'warn');
  let peak = 0;
  lag.buckets.forEach((b, i) => { if (b.voc > lag.buckets[peak].voc) peak = i; });
  const lagMin = firstJam >= 0 && peak > firstJam ? (peak - firstJam) * 10 : null;
  // 카드 ②: 최근 VOC(피드) 중 인도장 도착 전(단계 ≤ 2) 구간에 연결된 비중. 분모는 피드 전체 — 제목의 "최근 VOC N건 중"과 맞춘다 (결정 #15)
  const feedN = snap.voc.feed.length;
  const upstream = snap.voc.feed.filter((v) => v.clusterId && byId.get(v.clusterId)!.stage <= 2).length;
  const upstreamPct = feedN ? Math.round((upstream / feedN) * 100) : 0;
  // 카드 ③: 상태 표시 관련 문의
  const statusVoc = snap.voc.feed.filter((v) => v.keywords.includes('운송 중 표시') || v.keywords.includes('배송 상태 조회')).length;
  const statusPct = snap.voc.feed.length ? Math.round((statusVoc / snap.voc.feed.length) * 100) : 0;

  // 규칙 카드는 모두 추정 문장이다 (결정 #15: estimated)
  const cards: Insight['cards'] = [
    {
      tone: lagC.level === 'jam' ? 'jam' : 'warn',
      title: lagMin ? `정체 발생 약 ${lagMin}분 후 VOC 증가` : `${lagC.name} 체류와 VOC 추이`,
      metric: `${lagC.voc.count1h}건 · 평시 ${lagC.voc.baseline === null ? '없음' : `${lagC.voc.baseline}건`}`,
      body: `${lagC.name} 체류가 SLA ${lagC.sla}분 대비 ${Math.round(lagC.ratio * 100)}%입니다. 구간별 체류비와 VOC 배수의 상관계수는 ${snap.voc.correlationR ?? '-'}입니다.`,
      estimated: true,
    },
    {
      tone: 'warn',
      title: `최근 VOC ${feedN}건 중 ${upstreamPct}%가 인도장 도착 전 구간에 연결됨`,
      metric: `${upstream}/${feedN}건`,
      body: `인도장에서 접수된 불만이라도 빌을 추적하면 상류(창고·보세운송) 지연이 원인인 경우가 많습니다. 인도장 인력 증원보다 상류 해소가 VOC 감소에 더 효과적일 수 있습니다.`,
      estimated: true,
    },
  ];
  // 카드 ③: 상태 조회 문의가 없으면 만들지 않는다. 제목은 사실 서술 (결정 #15)
  if (statusPct > 0) {
    cards.push({
      tone: 'info',
      title: `'운송 중 표시' · '배송 상태 조회' 문의 ${statusPct}%`,
      metric: `문의 ${statusPct}%`,
      body: `면장확정(02)·보세운송 중인 빌이 앱에서 "운송 중"으로만 보입니다. 예상 도착 시각을 함께 보여주면 문의성 VOC 감소가 예상됩니다.`,
      estimated: true,
    });
  }

  return {
    generatedAt: toIsoKst(now), source: 'rule', model: null,
    headline: top[0]
      ? { title: top[0].title, clusterId: top[0].clusterId }
      : { title: worst ? `${worst.name} 체류 ${worst.avgDwellMin}분 (SLA ${worst.sla}분)` : '전 구간 원활', clusterId: worst?.id ?? null },
    summary: top[0]
      ? `${top[0].title}가 가장 큰 지연 요인으로 추정됩니다(${top[0].detail}). ${worst && worst.level !== 'ok' ? `현재 ${worst.name} ${worst.count}건이 평균 ${worst.avgDwellMin}분 체류 중입니다(SLA 대비 ${Math.round(worst.ratio * 100)}%).` : '아직 모든 구간이 SLA 경계 이내이지만 후속 구간으로 지연이 번질 수 있습니다.'}`
      : worst && worst.level !== 'ok'
        ? `${worst.name}에서 ${worst.count}건이 평균 ${worst.avgDwellMin}분 체류 중입니다(SLA 대비 ${Math.round(worst.ratio * 100)}%). 평시 대비 뚜렷한 처리 지연 신호는 없어 고객 방문 집중 등 수요 요인으로 보입니다.`
        : '모든 구간이 SLA 이내로 운영 중입니다.',
    causes: top.map((c, i) => ({ title: c.title, detail: c.detail, rank: i + 1, evidence: c.evidence })),
    actions: actions.slice(0, 3),
    cards,
    clusterNotes: {},
  };
}
