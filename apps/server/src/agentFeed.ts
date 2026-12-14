/**
 * 에이전트 파이프라인(① 수집·정제 · ② 정체 판정 · ③ 예측)이 쓸 자료를 같은 시점 기준으로 한 번에 묶는다.
 * 형식의 기준은 `phases/3-agent-pipeline/step1.md`이고, 받는 쪽은 `scripts/agents/export_inputs.py` · `watch.py`다.
 *
 * - 순수 함수다. 스냅샷 · 원인 신호 · VOC 목록 · 기준 시각을 받아 값을 돌려준다.
 * - 등급 · 비율 · 건수 · 예측은 스냅샷 값을 그대로 옮긴다. 다시 계산하지 않는다 (화면과 분석이 어긋나지 않게).
 * - VOC 본문은 가리기(`maskPii`)를 거친 것만 넣는다. VOC 번호 · 빌번호는 어느 자리에도 넣지 않는다.
 * - 구간의 `voc`는 건수 둘(`count1h`, `baseline`)만 낸다. 키워드는 VOC 본문에서 나온 값이라 ②의 출력에 섞지 않는다.
 */
import { kstHour, toIsoKst, type ClusterId, type ClusterSnapshot, type Forecast, type Settings, type Snapshot, type Stage, type StageSummary } from '@ax/shared';
import { maskPii } from './mask.js';
import { avgRatio, type Profile } from './profile.js';
import type { Signals } from './signals.js';

const MIN = 60_000;

/** VOC를 최근 몇 분까지 넣을지 (기본) */
export const AGENT_FEED_WINDOW_MIN = 120;
/** 수집 지연으로 보는 기준(초). 화면 머리말의 "수집 지연" 표시(apps/web Header)와 같은 값이다 */
export const AGENT_FEED_STALE_LAG_SEC = 180;

/** 입력 VOC 한 건. `text`는 원문이어도 된다 (여기서 가린다) */
export interface AgentFeedVoc {
  /** 접수 시각 (epoch ms) */
  t: number;
  /** 채널 이름: 앱 리뷰 · 콜센터 · 챗봇 · 인도장 현장 */
  channel: string;
  /** 접수 분류 원본 코드(VOC_TYPE_CD): C 불만 · Q 문의 · P 칭찬 */
  type: string;
  text: string;
}

export interface AgentFeedCluster {
  id: ClusterId;
  name: string;
  stage: Stage;
  count: number;
  avgDwellMin: number;
  sla: number;
  ratio: number;
  level: ClusterSnapshot['level'];
  /** 최근 8시간 시간대별 평균 체류(분), 오래된 것부터 (스냅샷과 같다) */
  trend: ClusterSnapshot['trend'];
  /** 평시 같은 시간대의 체류 ÷ SLA 비율. 평시 값이 없으면 null */
  baselineRatio: number | null;
  /** 이 구간으로 매핑된 VOC의 최근 1시간 건수와 평시 건수 (VOC 급증 판단용). 매핑은 규칙 기반 추정이다 */
  voc: { count1h: number; baseline: number };
}

export interface AgentFeed {
  /** 기준 시각 ISO (KST) = 스냅샷의 asOf */
  asOf: string;
  /** 수집 지연 상태 (수집 오류가 있거나 마지막 수집이 기준보다 오래됨) */
  stale: boolean;
  context: {
    thresholds: Settings['thresholds'];
    targetWaitMin: number;
    /** VOC 급증 판단 기준 (Settings의 같은 이름) */
    vocBadgeMin: number;
    vocSpikeRatio: number;
    clusters: { id: ClusterId; name: string; stage: Stage; sla: number }[];
  };
  billsSummary: { stages: { stage: Stage; name: string; count: number }[]; clusters: { id: ClusterId; count: number }[] };
  congestion: { clusters: AgentFeedCluster[]; stages: StageSummary[]; departureRiskTotal: number };
  signals: Signals;
  /** 서버의 예측 그대로 (모든 값은 추정값 — estimated · arrivalBasis · caveats 포함). 계산하지 못했으면 null */
  forecast: Forecast | null;
  /** 최근 windowMin분의 VOC, 시간순. seq는 응답 안에서의 순번(1부터), text는 가린 본문 */
  voc: { seq: number; receivedAt: string; channel: string; type: string; text: string }[];
}

export interface AgentFeedInput {
  snapshot: Snapshot;
  signals: Signals;
  vocs: AgentFeedVoc[];
  /** 기준 시각 (epoch ms). VOC 범위는 (now − windowMin, now] */
  now: number;
  windowMin: number;
  /** 구간별 평시 비율 (`baselineRatiosAt`). 없는 구간은 null로 나간다 */
  baselineRatio?: Partial<Record<ClusterId, number>>;
  /** 수집 지연 기준(초). 기본 AGENT_FEED_STALE_LAG_SEC */
  staleLagSec?: number;
}

/**
 * 평시 프로필에서 기준 시각과 같은 시간대(KST)의 구간별 평균 체류 ÷ SLA 비율 (소수 둘째 자리).
 * 평시 프로필이 없거나 그 시간대 표본이 없는 구간은 넣지 않는다 (0으로 채우지 않는다).
 */
export function baselineRatiosAt(profile: Profile | null, now: number): Partial<Record<ClusterId, number>> {
  const out: Partial<Record<ClusterId, number>> = {};
  const hour = profile?.get(kstHour(now));
  if (!hour) return out;
  for (const [id, acc] of hour.byCluster) {
    const r = avgRatio(acc);
    if (r !== null) out[id] = Math.round(r * 100) / 100;
  }
  return out;
}

export function buildAgentFeed(input: AgentFeedInput): AgentFeed {
  const { snapshot: snap, now } = input;
  const s = snap.settings;
  const from = now - input.windowMin * MIN;
  const staleLagSec = input.staleLagSec ?? AGENT_FEED_STALE_LAG_SEC;

  const voc = input.vocs
    .filter((v) => v.t > from && v.t <= now)
    .sort((a, b) => a.t - b.t)
    .map((v, i) => ({ seq: i + 1, receivedAt: toIsoKst(v.t), channel: v.channel, type: v.type, text: maskPii(v.text).text }));

  return {
    asOf: snap.asOf,
    stale: snap.collector.error !== null || snap.collector.lagSec > staleLagSec,
    context: {
      thresholds: { warn: s.thresholds.warn, jam: s.thresholds.jam },
      targetWaitMin: s.targetWaitMin,
      vocBadgeMin: s.vocBadgeMin,
      vocSpikeRatio: s.vocSpikeRatio,
      clusters: snap.clusters.map((c) => ({ id: c.id, name: c.name, stage: c.stage, sla: c.sla })),
    },
    billsSummary: {
      stages: snap.stages.map((st) => ({ stage: st.stage, name: st.name, count: st.count })),
      clusters: snap.clusters.map((c) => ({ id: c.id, count: c.count })),
    },
    congestion: {
      // 필요한 항목만 하나씩 옮긴다 (rows · note · 키워드처럼 화면용이거나 VOC 본문에서 나온 값은 넣지 않는다)
      clusters: snap.clusters.map((c) => ({
        id: c.id, name: c.name, stage: c.stage, count: c.count, avgDwellMin: c.avgDwellMin, sla: c.sla, ratio: c.ratio, level: c.level,
        trend: c.trend, baselineRatio: input.baselineRatio?.[c.id] ?? null,
        voc: { count1h: c.voc.count1h, baseline: c.voc.baseline },
      })),
      stages: snap.stages,
      departureRiskTotal: snap.departureRisk.total,
    },
    signals: input.signals,
    forecast: snap.forecast,
    voc,
  };
}
