import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Snapshot, type VocItem } from '@ax/shared';
import { buildAiInput, buildContext, formatMaskLog, InsightService, sendVocTextFromEnv } from './insight.js';
import { emptyMaskCounts, maskPii } from './mask.js';
import type { Signals } from './signals.js';

/* 이 파일의 개인정보는 모두 지어낸 값이다. */

const zero = emptyMaskCounts();

describe('maskPii — 대상별 가리기', () => {
  it('전화번호: 하이픈 · 붙여 쓴 것 · 국가번호', () => {
    const r = maskPii('연락처 010-1234-5678 또는 01098765432, 해외에서는 +82 10 2222 3333 으로 주세요');
    expect(r.text).toBe('연락처 [전화] 또는 [전화], 해외에서는 [전화] 으로 주세요');
    expect(r.counts).toEqual({ ...zero, phone: 3 });
  });

  it('전화번호: 점 · 공백 구분, +82-10, 지역번호', () => {
    expect(maskPii('010.1234.5678').text).toBe('[전화]');
    expect(maskPii('010 1234 5678').text).toBe('[전화]');
    expect(maskPii('+82-10-1234-5678').text).toBe('[전화]');
    expect(maskPii('사무실 02-345-6789').text).toBe('사무실 [전화]');
  });

  it('이메일', () => {
    const r = maskPii('답변은 gildong.hong+dfs@example.co.kr 로 보내 주세요');
    expect(r.text).toBe('답변은 [이메일] 로 보내 주세요');
    expect(r.counts).toEqual({ ...zero, email: 1 });
  });

  it('여권번호: 영문 1~2자 + 숫자 7~8자', () => {
    const r = maskPii('여권 M12345678 인데 동반자는 AB1234567 입니다');
    expect(r.text).toBe('여권 [여권] 인데 동반자는 [여권] 입니다');
    expect(r.counts).toEqual({ ...zero, passport: 2 });
  });

  it('주민등록번호 형식: 6자리-7자리', () => {
    const r = maskPii('본인 확인 900101-1234567 했어요');
    expect(r.text).toBe('본인 확인 [주민번호] 했어요');
    expect(r.counts).toEqual({ ...zero, rrn: 1 });
  });

  it('카드번호: 13~16자리, 구분자 허용', () => {
    const r = maskPii('결제 카드 1234-5678-9012-3456, 다른 카드 1234 5678 9012 3456, 붙여 쓰면 1234567890123456');
    expect(r.text).toBe('결제 카드 [카드], 다른 카드 [카드], 붙여 쓰면 [카드]');
    expect(r.counts).toEqual({ ...zero, card: 3 });
  });

  it('빌번호 · 주문번호로 보이는 10자리 이상 연속 숫자', () => {
    const r = maskPii('교환권 261214000123 조회가 안 돼요. 주문번호 20261214000123, 빌 B261214000456');
    expect(r.text).toBe('교환권 [번호] 조회가 안 돼요. 주문번호 [번호], 빌 [번호]');
    expect(r.counts).toEqual({ ...zero, bill: 3 });
  });

  it('이름: 호칭 · 표지와 붙은 한글 2~4자, 호칭은 남긴다', () => {
    expect(maskPii('홍길동 고객이 30분째 대기 중').text).toBe('[이름] 고객이 30분째 대기 중');
    expect(maskPii('김○○님 문의입니다').text).toBe('[이름]님 문의입니다');
    expect(maskPii('성함은 OOO 이고 내일 출국').text).toBe('성함은 [이름] 이고 내일 출국');
    expect(maskPii('성함은 남궁민수입니다').text).toBe('성함은 [이름]입니다');
    expect(maskPii('예약자 이서인, 수령인: 박하늘').text).toBe('예약자 [이름], 수령인: [이름]');
    expect(maskPii('최영희 씨가 대신 왔어요').text).toBe('[이름] 씨가 대신 왔어요');
    expect(maskPii('황보석님께 전달 바랍니다').text).toBe('[이름]님께 전달 바랍니다');
    expect(maskPii('홍길동 고객이 왔고 김○○님도 왔어요').counts).toEqual({ ...zero, name: 2 });
  });

  it('호칭만 있거나 일반 명사인 경우는 이름으로 보지 않는다', () => {
    const keep = ['고객님이 기다리세요', '직원님이 안내했어요', '다른 고객도 불만입니다', '앞에 고객이 많아요', '담당자님 연결해 주세요', '날씨가 안 좋아요', '이름이 안 나와요'];
    for (const s of keep) expect(maskPii(s)).toEqual({ text: s, counts: zero });
  });

  it('편명 · 시각 · 인도장 이름 · 금액은 남긴다', () => {
    const s = 'KE123편 15:30 출발인데 T1 인도장 동편에서 350,000원짜리 상품이 아직 안 왔대요. OZ1234, 7C1101도 같아요 (2026-12-14, $1,250, 1500000원, 탑승동 인도장, T2)';
    expect(maskPii(s)).toEqual({ text: s, counts: zero });
  });

  it('여러 종류가 섞인 문장, 건수 집계', () => {
    const r = maskPii('홍길동 고객(010-1234-5678, hong@example.com) KE081편 14:20 탑승, 여권 M12345678, 빌 B261214000123');
    expect(r.text).toBe('[이름] 고객([전화], [이메일]) KE081편 14:20 탑승, 여권 [여권], 빌 [번호]');
    expect(r.counts).toEqual({ phone: 1, email: 1, passport: 1, rrn: 0, card: 0, bill: 1, name: 1 });
  });

  it('가린 결과를 다시 가려도 같다, 빈 문자열', () => {
    const once = maskPii('성함은 홍길동, 010-1234-5678, 900101-1234567, 김○○님');
    expect(maskPii(once.text)).toEqual({ text: once.text, counts: zero });
    expect(maskPii('')).toEqual({ text: '', counts: zero });
  });
});

/* ───────── 실제 전송 본문 ───────── */

const PHONE = '010-1234-5678';
const EMAIL = 'gildong.hong@example.com';
const NAME = '홍길동';
const voc = (id: string, text: string, keywords: string[]): VocItem => ({
  id, at: '2026-12-14T15:10:00+09:00', channel: '콜센터', sentiment: '부정', text, billNo: null, clusterId: 'gT1E', matchedBy: 'inferred', confidence: 0.6, keywords,
});
const FEED: VocItem[] = [
  voc('V1', `${NAME} 고객입니다. KE123편 15:30 탑승인데 동편 인도장에 상품이 아직 안 왔어요. ${PHONE} 로 연락 주세요`, ['상품 미도착']),
  voc('V2', `답변은 ${EMAIL} 로 주세요. 줄이 너무 길어요`, ['대기 줄']),
  voc('V3', `성함은 ${NAME}, 여권 M12345678, 탑승동 인도장 20분째 대기 중`, ['대기 줄']),
];
/** buildContext가 읽는 필드만 채운 스냅샷 */
const snap = {
  asOf: '2026-12-14T15:20:00+09:00',
  settings: DEFAULT_SETTINGS,
  kpi: {},
  clusters: [],
  delay: { stageCompare: [] },
  voc: {
    total1h: 3, baseline1h: 2, vsBaselinePct: 50, congestedSharePct: 0, correlationR: null, byCluster: [],
    lag: { clusterId: 'gT1E', buckets: [] }, feed: FEED, mapping: { bill: 0, inferred: 3, none: 0 },
  },
  departureRisk: { windowMin: 60, total: 0, items: [] },
  undelivered: { total: 0, byGate: [], returnRegistered: 0, returnConfirmed: 0 },
} as unknown as Snapshot;
const signals: Signals = { dispatch: [], processTime: [] } as unknown as Signals;

describe('AI 전송 본문', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('buildContext 결과 문자열에 전화번호 · 이메일 · 이름 원문이 없다', () => {
    const body = JSON.stringify(buildContext(snap, signals));
    expect(body).not.toContain(PHONE);
    expect(body).not.toContain(EMAIL);
    expect(body).not.toContain(NAME);
    expect(body).not.toContain('M12345678');
    expect(body).toContain('[전화]');
    expect(body).toContain('[이메일]');
    expect(body).toContain('[이름]');
    // 원인 분석에 필요한 단서는 남는다
    expect(body).toContain('KE123');
    expect(body).toContain('15:30');
    expect(body).toContain('동편 인도장');
  });

  it('가린 건수 합계를 함께 돌려준다 (로그용)', () => {
    const input = buildAiInput(snap, signals, { sendVocText: true });
    expect(input.vocTextSent).toBe(3);
    expect(input.maskCounts).toEqual({ phone: 1, email: 1, passport: 1, rrn: 0, card: 0, bill: 0, name: 2 });
    expect(formatMaskLog(input)).toBe('[insight] VOC 3건 전송, 가림 전화 1 · 이메일 1 · 여권 1 · 이름 2');
  });

  it('로그 문구: 가린 것이 없을 때와 본문을 보내지 않을 때', () => {
    expect(formatMaskLog({ vocTextSent: 12, maskCounts: { ...zero, phone: 3, name: 5 } })).toBe('[insight] VOC 12건 전송, 가림 전화 3 · 이름 5');
    expect(formatMaskLog({ vocTextSent: 2, maskCounts: zero })).toBe('[insight] VOC 2건 전송, 가림 없음');
    expect(formatMaskLog({ vocTextSent: null, maskCounts: zero })).toBe('[insight] VOC 본문 미전송 (AI_SEND_VOC_TEXT=false), 건수 · 키워드 집계만 전송');
  });

  it('AI_SEND_VOC_TEXT=false이면 본문을 보내지 않고 건수 · 키워드 집계만 보낸다', () => {
    vi.stubEnv('AI_SEND_VOC_TEXT', 'false');
    const ctx = buildContext(snap, signals);
    const body = JSON.stringify(ctx);
    for (const raw of [PHONE, EMAIL, NAME, 'KE123', '안 왔어요', '줄이 너무', '[전화]', '[이름]']) expect(body).not.toContain(raw);
    expect(ctx.recentVoc).toBeNull();
    // 손 계산: 3건 중 '대기 줄' 2건, '상품 미도착' 1건
    expect(ctx.recentVocStats).toEqual({ count: 3, keywords: [{ keyword: '대기 줄', count: 2 }, { keyword: '상품 미도착', count: 1 }] });
    expect(ctx.vocSummary.total1h).toBe(3);
  });

  it('환경변수 해석: false · 0 · off · no만 끈다 (기본은 전송)', () => {
    expect(sendVocTextFromEnv({})).toBe(true);
    expect(sendVocTextFromEnv({ AI_SEND_VOC_TEXT: 'true' })).toBe(true);
    expect(sendVocTextFromEnv({ AI_SEND_VOC_TEXT: '' })).toBe(true);
    for (const v of ['false', 'FALSE', ' false ', '0', 'off', 'no']) expect(sendVocTextFromEnv({ AI_SEND_VOC_TEXT: v })).toBe(false);
  });

  it('실제 요청 본문(messages.content)이 가려져 있고, 로그에는 건수만 남는다', async () => {
    const svc = new InsightService({ mode: 'llm', model: 'test-model', effort: 'low' });
    let sent = '';
    const parse = vi.fn(async (req: { messages: { content: string }[] }) => {
      sent = req.messages[0].content;
      return {
        stop_reason: 'end_turn', model: 'test-model',
        parsed_output: { headline: { title: '시험', clusterId: null }, summary: '', causes: [], actions: [], cards: [], clusterNotes: [] },
      };
    });
    (svc as unknown as { client: unknown }).client = { beta: { messages: { parse } } };
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));

    const ins = await svc.generate(snap, signals);
    expect(ins.source).toBe('llm');
    expect(parse).toHaveBeenCalledTimes(1);
    for (const raw of [PHONE, EMAIL, NAME]) expect(sent).not.toContain(raw);
    expect(sent).toContain('[전화]');
    expect(logs).toEqual(['[insight] VOC 3건 전송, 가림 전화 1 · 이메일 1 · 여권 1 · 이름 2']);
    for (const raw of [PHONE, EMAIL, NAME, '안 왔어요']) expect(logs.join('\n')).not.toContain(raw);
  });
});
