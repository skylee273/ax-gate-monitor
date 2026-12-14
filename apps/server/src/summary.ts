/**
 * 일일 요약: 본사 운영 · CS가 하루를 돌아볼 때 쓰는 요약을 이력 기록에서 만든다.
 *
 * - `buildDailySummary`는 I/O가 없는 순수 함수다 (입력: 날짜 · 기록 배열 · 구간 이름 · 목표 대기시간). 같은 기록이면 항상 같은 결과가 나온다.
 * - 문장을 새로 만들지 않는다. 기록된 수치와 그날 이미 만들어진 인사이트 헤드라인(가리기를 거친 제목)만 쓴다.
 * - 시간은 모두 10분 간격 기록(`clusters`)에서 센 것이라 10분 단위다. 기록이 없는 시간(수집이 멈췄거나 서버가 꺼져 있던 시간)은
 *   원활 · 주의 · 정체 어느 쪽으로도 세지 않고 `gapMin`으로만 알린다.
 */
import type { FastifyInstance } from 'fastify';
import { CLUSTERS, formatDbTime, kstDayStart, kstHour, parseDbTime, toIsoKst, type AccuracySummary, type ClusterId } from '@ax/shared';
import { summarizeAccuracy } from './forecast/accuracy.js';
import { clustersSlot, HISTORY_CLUSTERS_EVERY_MIN, type HistoryRecord } from './history.js';

const MIN = 60_000;
const DAY_MS = 24 * 60 * MIN;
const SLOT_MIN = HISTORY_CLUSTERS_EVERY_MIN;
/** 1시간에 들어가는 10분 칸 수: VOC 표본은 이만큼 떨어진 것만 더한다 */
const SLOTS_PER_HOUR = 60 / SLOT_MIN;

export interface DailySummary {
  /** YYYYMMDD (KST) */
  date: string;
  /** 도면 순서대로 모든 구간. 기록이 없던 구간도 0 · null로 나온다 */
  clusters: {
    id: ClusterId; name: string;
    /** 주의 · 정체였던 시간(분). 10분 간격 기록 수 × 10 (기록이 없던 시간은 세지 않으므로 실제보다 짧을 수 있다) */
    warnMin: number; jamMin: number;
    /** 가장 나빴던(SLA 대비 비율이 가장 높았던) 기록의 시각과 그때의 평균 체류 · 비율. 기록이 없거나 비율이 줄곧 0이면 null */
    worst: { at: string; avgDwellMin: number; ratio: number } | null;
    /** 정체 구간 [시작, 끝] 목록 (ISO). 10분 칸 경계 시각이고, 기록이 빈 칸을 사이에 둔 정체는 잇지 않는다 */
    jamSpans: [string, string][];
    /**
     * 그날 이 구간에 연결된 VOC 건수 (근사값). 기록의 "최근 1시간 건수"를 1시간 간격으로 뽑아 더한 것이라
     * 표본 사이가 1시간보다 벌어진 때(기록 공백, 하루의 마지막 몇 분)의 VOC는 빠지고, 첫 표본에는 전날 끝의 몇 분이 섞일 수 있다
     */
    vocTotal: number;
  }[];
  /** 그날의 인사이트 헤드라인 (시간순, 연속 중복 제거). 개인정보 가리기를 거쳐 기록된 제목 */
  headlines: { at: string; text: string }[];
  /**
   * 예측 정확도: 구간 시작이 그날인 (인도장 × 30분 구간)의 예측과 실제 비교. 비교한 구간이 하나도 없으면 null.
   * 표본 수(`n`)가 적으면 값이 크게 흔들리므로 `n`과 함께 읽는다
   */
  accuracy: AccuracySummary | null;
  /**
   * 이력이 비어 있는 시간(분): 그날 첫 기록과 마지막 기록 사이에 구간 기록이 없는 10분 칸 수 × 10.
   * 서버가 꺼져 있던 시간뿐 아니라 수집이 멈춰 있던 시간(오래된 자료라 기록하지 않음)도 포함한다.
   * 첫 기록 이전 · 마지막 기록 이후는 세지 않는다
   */
  gapMin: number;
}

type ClustersRec = Extract<HistoryRecord, { kind: 'clusters' }>;
type Item = ClustersRec['items'][number];

/** YYYYMMDD가 실제로 있는 날짜인가 (20260230 같은 값은 거절) */
export function isHistoryDay(s: string): boolean {
  return /^\d{8}$/.test(s) && formatDbTime(parseDbTime(s), 8) === s;
}

/**
 * 하루치 요약을 만든다.
 * `records`에는 다른 날짜 기록이 섞여 있어도 된다: 구간 기록 · 헤드라인은 기록 시각(t)이 그날(KST)인 것만,
 * 정확도는 예측 구간의 시작이 그날인 것만 쓴다 (새벽 구간의 예측은 전날에, 밤 구간의 실제 값은 다음 날에 기록되므로
 * 정확도까지 제대로 내려면 앞뒤 하루의 기록을 함께 넘긴다).
 * `targetWaitMin`은 정체 예고 적중을 판정하는 목표 대기시간(분, Settings)이다.
 */
export function buildDailySummary(date: string, records: HistoryRecord[], names: Record<ClusterId, string>, targetWaitMin: number): DailySummary {
  const dayStart = parseDbTime(date);
  const dayEnd = dayStart + DAY_MS;
  const inDay = (t: number) => t >= dayStart && t < dayEnd;

  // 10분 칸마다 기록 하나: 재시작으로 같은 칸에 두 번 쓰였으면 뒤의 것 (시각순으로 넣으므로 Map의 값이 뒤의 것으로 바뀐다)
  const bySlot = new Map<number, ClustersRec>();
  const sorted = [...records].sort((a, b) => a.t - b.t);
  for (const r of sorted) if (r.kind === 'clusters' && inDay(r.t)) bySlot.set(clustersSlot(r.t), r);
  const slots = [...bySlot.keys()].sort((a, b) => a - b);

  const gapMin = slots.length > 0 ? (slots[slots.length - 1]! - slots[0]! + 1 - slots.length) * SLOT_MIN : 0;

  const clusters = CLUSTERS.filter((c) => c.id in names).map((c) => {
    const seen: { slot: number; t: number; item: Item }[] = [];
    for (const slot of slots) {
      const rec = bySlot.get(slot)!;
      const item = rec.items.find((i) => i.id === c.id);
      if (item) seen.push({ slot, t: rec.t, item });
    }

    let worst: (typeof seen)[number] | null = null;
    const spans: [number, number][] = []; // [첫 칸, 마지막 칸]
    for (const s of seen) {
      if (s.item.ratio > 0 && (!worst || s.item.ratio > worst.item.ratio)) worst = s;
      if (s.item.level !== 'jam') continue;
      const last = spans[spans.length - 1];
      if (last && last[1] === s.slot - 1) last[1] = s.slot;
      else spans.push([s.slot, s.slot]);
    }

    // VOC: 시(時)마다 마지막 기록을 표본으로, 직전 표본과 1시간 이상 떨어진 것만 더한다 (최근 1시간 창이 겹치지 않게)
    const lastOfHour = new Map<number, (typeof seen)[number]>();
    for (const s of seen) lastOfHour.set(kstHour(s.t), s);
    let vocTotal = 0;
    let prevSlot: number | null = null;
    for (const s of lastOfHour.values()) {
      if (prevSlot !== null && s.slot - prevSlot < SLOTS_PER_HOUR) continue;
      vocTotal += s.item.voc1h;
      prevSlot = s.slot;
    }

    const slotStart = (slot: number) => toIsoKst(slot * SLOT_MIN * MIN);
    return {
      id: c.id,
      name: names[c.id],
      warnMin: seen.filter((s) => s.item.level === 'warn').length * SLOT_MIN,
      jamMin: seen.filter((s) => s.item.level === 'jam').length * SLOT_MIN,
      worst: worst ? { at: toIsoKst(worst.t), avgDwellMin: worst.item.avgDwellMin, ratio: worst.item.ratio } : null,
      jamSpans: spans.map(([a, b]): [string, string] => [slotStart(a), slotStart(b + 1)]),
      vocTotal,
    };
  });

  const headlines: DailySummary['headlines'] = [];
  for (const r of sorted) {
    if (r.kind !== 'insight' || !inDay(r.t)) continue;
    if (headlines[headlines.length - 1]?.text === r.headline) continue;
    headlines.push({ at: toIsoKst(r.t), text: r.headline });
  }

  const accuracy = summarizeAccuracy(records, targetWaitMin, dayStart, dayEnd - 1);

  return { date, clusters, headlines, accuracy: accuracy.n > 0 ? accuracy : null, gapMin };
}

export interface SummaryRouteDeps {
  history: {
    read(fromDay: string, toDay: string): Promise<HistoryRecord[]>;
    days(): Promise<string[]>;
  };
  /** 현재 시각 (시뮬레이터 · Gateway 시각 기준, epoch ms). date가 없을 때의 "오늘"을 정한다 */
  now: () => number;
  /** 목표 대기시간(분, Settings). 지난 날짜의 요약에도 지금 설정값을 쓴다 */
  targetWaitMin: () => number;
}

/** 일일 요약 라우트. 이력 읽기와 현재 시각은 주입받는다 */
export function registerSummaryRoutes(app: FastifyInstance, { history, now, targetWaitMin }: SummaryRouteDeps) {
  const names = Object.fromEntries(CLUSTERS.map((c) => [c.id, c.name])) as Record<ClusterId, string>;

  /** 이력이 있는 날짜(YYYYMMDD) 목록, 오래된 것부터 */
  app.get('/api/summary/days', async () => history.days());

  /** 하루 요약. date(YYYYMMDD)가 없으면 오늘. 그날 기록이 하나도 없으면 404 */
  app.get('/api/summary', async (req, reply) => {
    const q = (req.query ?? {}) as { date?: unknown };
    const date = q.date === undefined ? formatDbTime(now(), 8) : q.date;
    if (typeof date !== 'string' || !isHistoryDay(date)) return reply.status(400).send({ message: 'date는 YYYYMMDD 형식의 날짜여야 합니다' });

    // 새벽 구간의 예측은 전날 파일에, 밤 구간의 실제 값은 다음 날 파일에 있으므로 앞뒤 하루를 함께 읽는다
    const dayStart = parseDbTime(date);
    const records = await history.read(formatDbTime(dayStart - DAY_MS, 8), formatDbTime(dayStart + DAY_MS, 8));
    if (!records.some((r) => kstDayStart(r.t) === dayStart)) return reply.status(404).send({ message: `${date} 기록이 없습니다` });
    return buildDailySummary(date, records, names, targetWaitMin());
  });
}
