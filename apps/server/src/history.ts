/**
 * 이력 저장 (ADR-005): 날짜별 JSONL 파일에 요약 기록을 한 줄씩 쌓는다.
 * 파일 이름은 기록 시각 t의 KST 날짜 (YYYYMMDD.jsonl).
 *
 * 장기 보관되는 파일이므로 스냅샷 전체 · 빌번호 · 고객번호 · VOC 본문은 쓰지 않는다. 아래 요약 기록만 쓴다.
 */
import { appendFile, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { formatDbTime, kstDayStart, type ClusterId, type FlowLinkCount, type GateCode, type Level, type OnePackAnalysis } from '@ax/shared';

export type HistoryRecord =
  /** 구간별 현황 요약 (10분마다) */
  | { kind: 'clusters'; t: number; items: { id: ClusterId; count: number; avgDwellMin: number; ratio: number; level: Level; voc1h: number }[] }
  /**
   * t 시점에 낸 예측 (추정값). targetWaitMin은 그때의 목표 대기(분, Settings) — 정확도의 정체 판정은 이 값으로 한다 (결정 #50).
   * 이 필드가 생기기 전의 옛 기록에는 없다 (읽을 때 지금 설정으로 본다)
   */
  | { kind: 'forecast'; t: number; gate: GateCode; bucketStart: number; arrivals: number; pickups: number; waitMin: number; requiredCounters: number; counters: number; targetWaitMin?: number }
  /** 구간이 끝난 뒤의 실제 값 */
  | { kind: 'actual'; t: number; gate: GateCode; bucketStart: number; arrivals: number; delivered: number; avgWaitMin: number | null }
  /** 새로 만들어진 인사이트의 머리 문장 */
  | { kind: 'insight'; t: number; headline: string; source: string }
  /** 원패킹 분석 집계 (10분마다, 그 시각의 오늘 출국분). 집계 수치뿐이다 — 고객 단위 자료(고객번호 · 묶음 키 · 빌번호)는 쓰지 않는다 */
  | { kind: 'onepack'; t: number; analysis: OnePackAnalysis }
  /**
   * 시뮬레이터(더미 데이터) 설정 적용. t는 적용 직후의 시뮬레이터 시각, generation은 적용 뒤 세대,
   * changes는 "판매량 배율 1 → 1.5" 같은 변경 문장(describeSimChanges)이다. 설정 값뿐이다 — 개인정보 없음.
   * 화면 · 원패킹 · 예측 정확도 읽기는 이 종류를 쓰지 않는다 (정확도는 적용 전후 기록이 섞일 수 있다)
   */
  | { kind: 'sim-change'; t: number; generation: number; changes: string[] }
  /**
   * 한 시간(KST) 동안의 구간 이동 건수 (흐름 분석). t는 그 시의 시작 시각, hour는 KST 시(0~23).
   * 시가 끝날 때(또는 날이 바뀔 때) 1건 쓴다. 건수 · 판매형태별 · 인도장별 건수뿐이다 — 빌번호 · 고객번호는 쓰지 않는다
   */
  | { kind: 'flows'; t: number; hour: number; links: FlowLinkCount[] };

const KINDS: ReadonlySet<string> = new Set<HistoryRecord['kind']>(['clusters', 'forecast', 'actual', 'insight', 'onepack', 'sim-change', 'flows']);
const FILE_RE = /^(\d{8})\.jsonl$/;
const DAY_MS = 24 * 3600_000;

/** clusters 기록 간격(분). 수집 주기마다 쓰지 않고 이 간격의 칸이 바뀔 때 1건 쓴다 */
export const HISTORY_CLUSTERS_EVERY_MIN = 10;
/** 시각 t가 속한 10분 칸 번호 (KST 시계로 매시 00 · 10 · 20 …분에 바뀐다) */
export const clustersSlot = (t: number) => Math.floor(t / (HISTORY_CLUSTERS_EVERY_MIN * 60_000));

/** 한 줄을 기록으로 읽는다. 깨졌거나 모르는 형식이면 null */
function parseLine(line: string): HistoryRecord | null {
  if (!line.trim()) return null;
  try {
    const v: unknown = JSON.parse(line);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const r = v as { kind?: unknown; t?: unknown };
    if (typeof r.kind !== 'string' || !KINDS.has(r.kind)) return null;
    if (typeof r.t !== 'number' || !Number.isFinite(r.t)) return null;
    return v as HistoryRecord;
  } catch {
    return null;
  }
}

export class HistoryStore {
  /** 쓰기를 한 줄로 세운다: 동시에 불러도 부른 순서대로, 줄이 섞이지 않게 */
  private queue: Promise<void> = Promise.resolve();

  constructor(private dir: string) {}

  /** 한 줄 추가. 파일은 기록의 t가 속한 KST 날짜 (YYYYMMDD.jsonl) */
  append(rec: HistoryRecord): Promise<void> {
    const write = async () => {
      if (!Number.isFinite(rec.t)) throw new Error('이력 기록의 t가 시각이 아닙니다');
      await mkdir(this.dir, { recursive: true });
      await appendFile(join(this.dir, `${formatDbTime(rec.t, 8)}.jsonl`), `${JSON.stringify(rec)}\n`, 'utf8');
    };
    const done = this.queue.then(write);
    // 앞선 쓰기가 실패해도 다음 쓰기는 이어 간다 (실패는 그 호출의 Promise로만 알린다)
    this.queue = done.catch(() => {});
    return done;
  }

  /** 날짜 범위(YYYYMMDD, 양끝 포함)의 기록을 시간순으로 읽는다. 깨진 줄은 건너뛴다 */
  async read(fromDay: string, toDay: string, kind?: HistoryRecord['kind']): Promise<HistoryRecord[]> {
    const out: HistoryRecord[] = [];
    for (const day of await this.days()) {
      if (day < fromDay || day > toDay) continue;
      let text: string;
      try {
        text = await readFile(join(this.dir, `${day}.jsonl`), 'utf8');
      } catch {
        continue; // 읽는 사이에 지워진 파일
      }
      for (const line of text.split('\n')) {
        const rec = parseLine(line);
        if (rec && (!kind || rec.kind === kind)) out.push(rec);
      }
    }
    // 같은 시각이면 쓴 순서를 지킨다 (Array.prototype.sort는 안정 정렬)
    return out.sort((a, b) => a.t - b.t);
  }

  /**
   * keepDays보다 오래된 파일 삭제. 지운 파일 수를 돌려준다.
   * now의 KST 날짜(오늘)와 그 앞 keepDays일은 남긴다: 오늘이 14일, keepDays 3이면 11~14일은 남고 10일 이전을 지운다.
   */
  async prune(now: number, keepDays: number): Promise<number> {
    if (!Number.isFinite(now) || !Number.isFinite(keepDays) || keepDays < 0) return 0;
    const oldest = formatDbTime(kstDayStart(now) - Math.floor(keepDays) * DAY_MS, 8);
    let removed = 0;
    for (const day of await this.days()) {
      if (day >= oldest) continue;
      try {
        await unlink(join(this.dir, `${day}.jsonl`));
        removed += 1;
      } catch {
        // 이미 없으면 넘어간다
      }
    }
    return removed;
  }

  /** 이력 파일이 있는 날짜(YYYYMMDD) 목록, 오래된 것부터. 폴더가 없으면 빈 목록 */
  async days(): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    return names.flatMap((n) => FILE_RE.exec(n)?.[1] ?? []).sort();
  }
}
