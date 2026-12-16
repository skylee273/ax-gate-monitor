/**
 * 일일 요약: 본사 운영 · CS가 하루를 돌아볼 때 쓰는 요약을 이력 기록에서 만든다.
 *
 * - `buildDailySummary`는 I/O가 없는 순수 함수다 (입력: 날짜 · 기록 배열 · 구간 이름 · 목표 대기시간 · 현재 시각). 같은 입력이면 항상 같은 결과가 나온다.
 * - 문장을 새로 만들지 않는다. 기록된 수치와 그날 이미 만들어진 인사이트 헤드라인(가리기를 거친 제목)만 쓴다.
 * - 시간은 모두 10분 간격 기록(`clusters`)에서 센 것이라 10분 단위다. 기록이 없는 시간(수집이 멈췄거나 서버가 꺼져 있던 시간)은
 *   원활 · 주의 · 정체 어느 쪽으로도 세지 않고 `gapMin`으로만 알린다 (06:00부터, 끝은 오늘이면 지금 · 지난 날짜면 24:00 — 결정 #51).
 */
import type { FastifyInstance } from 'fastify';
import { CLUSTERS, formatDbTime, kstDayStart, kstHour, parseDbTime, toIsoKst, type ClusterId, type DailySummary } from '@ax/shared';
import { summarizeAccuracy, withMinBuckets } from './forecast/accuracy.js';
import { clustersSlot, HISTORY_CLUSTERS_EVERY_MIN, type HistoryRecord } from './history.js';

const MIN = 60_000;
const DAY_MS = 24 * 60 * MIN;
const HOUR = 60 * MIN;
const SLOT_MIN = HISTORY_CLUSTERS_EVERY_MIN;
/** 기록 공백 · VOC 빠진 시간을 세기 시작하는 시각 (KST 06:00, 결정 #51 · #49) */
const COUNT_FROM_MS = 6 * HOUR;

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
 * 정체 예고 적중은 예측 기록에 남은 그때의 목표 대기로 판정한다 (결정 #50). `targetWaitMin`(지금 설정, 분)은
 * 그 값이 없는 옛 기록에만 쓰고, 그랬으면 `accuracy.targetFromSettings`가 true다.
 * 비교 구간이 6개(스냅샷과 같은 최소 표본) 미만이면 비율은 null이고 표본 수만 준다 (결정 #58).
 * `now`(현재 시각, epoch ms)는 기록 공백 · VOC 빠진 시간을 셀 끝을 정한다: 그날이 오늘이면 now, 지난 날짜면 24:00 (결정 #51).
 */
export function buildDailySummary(
  date: string, records: HistoryRecord[], names: Record<ClusterId, string>, targetWaitMin: number, now: number,
): DailySummary {
  const dayStart = parseDbTime(date);
  const dayEnd = dayStart + DAY_MS;
  const inDay = (t: number) => t >= dayStart && t < dayEnd;
  // 셀 범위 [countFrom, countTo): 06:00 ~ (오늘이면 지금, 지난 날짜면 24:00). 06:00 전이면 빈 범위
  const countFrom = dayStart + COUNT_FROM_MS;
  const countTo = Math.max(countFrom, Math.min(now, dayEnd));
  /** 범위에 걸치는 시(KST 0~23). 오늘이면 지금이 속한 시까지 */
  const countHours: number[] = [];
  for (let h = countFrom; h < countTo; h += HOUR) countHours.push(kstHour(h));

  // 10분 칸마다 기록 하나: 재시작으로 같은 칸에 두 번 쓰였으면 뒤의 것 (시각순으로 넣으므로 Map의 값이 뒤의 것으로 바뀐다)
  const bySlot = new Map<number, ClustersRec>();
  const sorted = [...records].sort((a, b) => a.t - b.t);
  for (const r of sorted) if (r.kind === 'clusters' && inDay(r.t)) bySlot.set(clustersSlot(r.t), r);
  const slots = [...bySlot.keys()].sort((a, b) => a - b);

  // 기록 공백: 셀 범위에서 기록 칸(10분)이 덮은 시간을 뺀다. 오늘의 마지막 칸은 지금까지만 덮는다
  let coveredMs = 0;
  for (const slot of slots) {
    const a = slot * SLOT_MIN * MIN;
    coveredMs += Math.max(0, Math.min(a + SLOT_MIN * MIN, countTo) - Math.max(a, countFrom));
  }
  const gapMin = Math.floor((countTo - countFrom - coveredMs) / MIN);
  const recordHours = new Set(slots.map((slot) => kstHour(slot * SLOT_MIN * MIN)));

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

    // VOC: 시(時)마다 그 시의 마지막 기록의 voc1h를 더한다 (결정 #49). 표본이 없는 시는 0이 아니라 빠짐으로 센다
    const lastOfHour = new Map<number, (typeof seen)[number]>();
    for (const s of seen) lastOfHour.set(kstHour(s.t), s);
    let vocTotal = 0;
    for (const s of lastOfHour.values()) vocTotal += s.item.voc1h;
    const vocMissingHours = countHours.filter((h) => !lastOfHour.has(h)).length;

    const slotStart = (slot: number) => toIsoKst(slot * SLOT_MIN * MIN);
    return {
      id: c.id,
      name: names[c.id],
      warnMin: seen.filter((s) => s.item.level === 'warn').length * SLOT_MIN,
      jamMin: seen.filter((s) => s.item.level === 'jam').length * SLOT_MIN,
      worst: worst ? { at: toIsoKst(worst.t), avgDwellMin: worst.item.avgDwellMin, ratio: worst.item.ratio } : null,
      // worst가 없는 이유 (결정 #48): 이 구간 기록이 없음 / 기록은 있으나 체류 빌이 줄곧 0
      worstNote: worst ? null : seen.length === 0 ? ('no-record' as const) : ('no-dwell' as const),
      jamSpans: spans.map(([a, b]): [string, string] => [slotStart(a), slotStart(b + 1)]),
      vocTotal,
      vocMissingHours,
    };
  });

  const headlines: DailySummary['headlines'] = [];
  for (const r of sorted) {
    if (r.kind !== 'insight' || !inDay(r.t)) continue;
    if (headlines[headlines.length - 1]?.text === r.headline) continue;
    headlines.push({ at: toIsoKst(r.t), text: r.headline });
  }

  const accuracy = withMinBuckets(summarizeAccuracy(records, targetWaitMin, dayStart, dayEnd - 1));

  // 합계는 여기 한 곳에서만 낸다 (화면은 다시 더하지 않는다)
  const totals = {
    jamClusters: clusters.filter((c) => c.jamMin > 0).length,
    jamMin: clusters.reduce((n, c) => n + c.jamMin, 0),
    vocTotal: clusters.reduce((n, c) => n + c.vocTotal, 0),
    // 구간 기록이 하나도 없는 시의 수 (구간별 값의 합이 아니다)
    vocMissingHours: countHours.filter((h) => !recordHours.has(h)).length,
  };

  return { date, clusters, totals, headlines, accuracy: accuracy.n > 0 ? accuracy : null, gapMin };
}

export interface SummaryRouteDeps {
  history: {
    read(fromDay: string, toDay: string): Promise<HistoryRecord[]>;
    days(): Promise<string[]>;
  };
  /** 현재 시각 (시뮬레이터 · Gateway 시각 기준, epoch ms). date가 없을 때의 "오늘"을 정한다 */
  now: () => number;
  /** 목표 대기시간(분, Settings). 정확도 판정은 기록에 남은 그때 값을 쓰고, 그 값이 없는 옛 기록에만 지금 설정값을 쓴다 */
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
    return buildDailySummary(date, records, names, targetWaitMin(), now());
  });
}
