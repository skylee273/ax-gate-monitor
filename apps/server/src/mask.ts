/**
 * 개인정보 가리기 (ADR-006).
 * VOC 본문처럼 개인정보가 섞일 수 있는 글은 외부 API로 보내기 전에 반드시 여기를 거친다.
 *
 * - 순수 함수다. 입력 문자열만 보고, 로그를 남기지 않는다 (원문이 새지 않게).
 * - 가리는 것: 전화번호, 이메일, 여권번호, 주민등록번호 형식, 카드번호, 빌 · 주문번호, 호칭 · 표지와 붙은 이름.
 * - 남기는 것: 편명(KE123), 시각, 인도장 이름, 금액. 원인 분석에 필요하다.
 * - 규칙 기반이라 완전하지 않다. 호칭 · 표지 없이 본문에 그냥 적힌 이름, 조사처럼 끝나는 두 글자 이름("이도 고객"),
 *   전각 숫자 · 한글로 풀어 쓴 번호는 가리지 못한다. 반대로 "○○○ 고객" 꼴의 일반 낱말을 이름으로 가릴 수 있다.
 *   그 위험까지 없애야 하면 본문을 아예 보내지 않는다 (`AI_SEND_VOC_TEXT=false`, insight.ts).
 */

export type MaskKind = 'phone' | 'email' | 'passport' | 'rrn' | 'card' | 'bill' | 'name';

export interface MaskResult {
  text: string;
  counts: Record<MaskKind, number>;
}

/** 치환 문자열 */
export const MASK_TOKEN: Record<MaskKind, string> = {
  phone: '[전화]', email: '[이메일]', passport: '[여권]', rrn: '[주민번호]', card: '[카드]', bill: '[번호]', name: '[이름]',
};

/** 로그 · 화면에 쓰는 종류 이름 (표시 순서 = 키 순서) */
export const MASK_LABEL: Record<MaskKind, string> = {
  phone: '전화', email: '이메일', passport: '여권', rrn: '주민번호', card: '카드', bill: '번호', name: '이름',
};

export function emptyMaskCounts(): Record<MaskKind, number> {
  return { phone: 0, email: 0, passport: 0, rrn: 0, card: 0, bill: 0, name: 0 };
}

/** 건수 합산 (요청 단위 로그용) */
export function addMaskCounts(a: Record<MaskKind, number>, b: Record<MaskKind, number>): Record<MaskKind, number> {
  const out = emptyMaskCounts();
  for (const k of Object.keys(out) as MaskKind[]) out[k] = a[k] + b[k];
  return out;
}

/* ───────── 형식이 정해진 것 ─────────
 * 순서가 중요하다: 긴 숫자열을 먼저 잡는 규칙이 뒤 규칙의 대상을 삼키지 않도록
 * 이메일 → 주민번호 → 전화 → (표지가 붙은) 번호 → 카드 → 여권 → 번호 순으로 적용한다. */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** 6자리-7자리 */
const RRN = /(?<!\d)\d{6}\s?-\s?\d{7}(?!\d)/g;
/** 휴대전화: 010-1234-5678, 01012345678, 010.1234.5678, +82 10 1234 5678, +82-(0)10-… */
const MOBILE = /(?<![\dA-Za-z])(?:\+?82[\s.-]*(?:\(0\)|0)?[\s.-]*|0)1[016789][\s.-]?\d{3,4}[\s.-]?\d{4}(?!\d)/g;
/** 지역번호 · 인터넷전화: 02-345-6789, 031-123-4567, 070-1234-5678 */
const LANDLINE = /(?<![\dA-Za-z])0(?:2|[3-6]\d|70)[\s.-]\d{3,4}[\s.-]\d{4}(?!\d)/g;
/** "주문번호 2026…", "빌 B26…" 처럼 표지가 붙은 번호는 자릿수가 카드번호와 겹쳐도 번호로 본다 */
const BILL_LABELED = /((?:빌|주문|교환권|영수증|예약|접수|인도)\s?(?:번호|넘버|No\.?)?\s?[:：#]?\s?(?:은|는|가)?\s?)([A-Za-z]{0,2}\d{10,})(?!\d)/g;
/** 카드: 구분자로 나뉜 4-4-4-(1~4) · 4-6-5, 또는 붙여 쓴 13~16자리 */
const CARD = /(?<![A-Za-z0-9])(?:\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,4}|\d{4}[ -]\d{6}[ -]\d{5}|\d{13,16})(?!\d)/g;
/** 영문 1~2자 + 숫자 7~8자. 편명(KE123, OZ1234)은 숫자가 3~4자라 걸리지 않는다 */
const PASSPORT = /(?<![A-Za-z0-9])[A-Za-z]{1,2}\d{7,8}(?![A-Za-z0-9])/g;
/** 10자리 이상 연속 숫자 (앞에 붙은 영문 1~2자 포함: B261214000123) */
const BILL = /(?<![A-Za-z0-9])[A-Za-z]{0,2}\d{10,}(?!\d)/g;

/* ───────── 이름 ─────────
 * 형식이 없으므로 호칭(뒤) · 표지(앞)와 붙은 한글 2~4자만 가린다. */

/** 이름 자리에 올 수 있는 글자: 한글과 이미 일부 가려 쓴 기호 (김○○, 홍*동, 김OO) */
const NAME = '(?:[가-힣][가-힣○〇◯●*＊OX]{1,3}|[○〇◯●*＊OX]{2,4})';
/** 같은 것을 가장 짧게 (뒤에 서술 어미가 붙는 자리에서 쓴다: 홍길동입니다) */
const NAME_SHORT = '(?:[가-힣][가-힣○〇◯●*＊OX]{1,3}?|[○〇◯●*＊OX]{2,4}?)';
/** 이름이 낱말의 처음에서 시작해야 한다 (긴 낱말의 끝 2~4자를 이름으로 보지 않는다) */
const NAME_START = '(?<![가-힣A-Za-z0-9○〇◯●*＊\\]])';

/** 호칭 앞에 오지만 이름이 아닌 말 */
const NOT_NAME = new Set([
  // 호칭 · 직함 자체
  '고객', '회원', '승객', '손님', '직원', '담당', '담당자', '책임자', '관계자', '기사', '선생', '사장', '점장', '팀장', '실장', '과장', '부장', '대리', '매니저', '상담원', '상담사', '안내원', '승무원', '판매원',
  '부모', '어머', '아버', '할머', '할아버', '하느', '사모', '아드', '아저', '아가', '여러분', '본인', '일행', '동반', '동반자', '대리인', '가족', '지인', '친구', '남편', '아내', '어르신',
  // 꾸미는 말
  '다른', '모든', '일반', '해당', '많은', '어떤', '어느', '일부', '여러', '몇몇', '같은', '전체', '기존', '신규', '저희', '우리', '그런', '이런', '저런', '아무', '무슨', '각각', '대부분', '나머지',
  '외국인', '내국인', '한국인', '중국인', '일본인', '단체', '개별', '개인', '대기', '탑승', '출국', '환승', '수령', '방문', '예약', '주문', '구매', '불만', '항의', '우수', '단골', '먼저', '나중',
  // 때 · 정도
  '지금', '오늘', '어제', '내일', '방금', '이번', '이번에', '이전', '이전에', '이미', '정말', '진짜', '조금', '너무', '계속', '아직', '현재', '당시', '그때', '이때', '항상', '자꾸', '결국', '일단', '우선',
  '여기', '여기서', '거기', '거기서', '저기', '주문한', '구매한', '방문한', '도착한', '예약한', '결제한', '수령한', '기다린', '항의한', '지나간', '화가난', '화난', '오신', '계신', '남은', '없는', '있는',
  // 장소 · 회사
  '면세점', '인도장', '탑승동', '공항', '매장', '창고', '센터', '터미널', '동편', '서편', '항공사',
]);

/** 흔한 성 (한 글자). 이 글자로 시작하는 3자 낱말은 조사로 끝나도 이름으로 본다 (꾸미는 어미로 끝나면 제외) */
const SURNAMES = new Set('김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민나진지엄채원천방공현함변염'.split(''));
/** 두 글자 성 */
const SURNAMES2 = new Set(['남궁', '황보', '제갈', '선우', '서문', '독고', '사공', '동방']);
/** 낱말 끝에 오면 이름보다 조사 · 어미일 가능성이 큰 글자 */
const PARTICLE_END = new Set('이가은는을를에의도로와과고며면만게히들서께한된던른든운린진할될'.split(''));
/** 이름보다 꾸미는 말(오시는, 기다리던)의 끝일 가능성이 큰 글자 */
const MODIFIER_END = new Set('는던된할될른든'.split(''));
const MASKED_CHAR = /[○〇◯●*＊OX]/;

function isStopWord(token: string): boolean {
  return NOT_NAME.has(token);
}

/** 띄어 쓴 호칭("○○○ 고객") 앞 낱말이 이름으로 보이는가 */
function looksLikeName(token: string): boolean {
  if (isStopWord(token)) return false;
  if (MASKED_CHAR.test(token)) return true;
  if (token.length === 3 && SURNAMES.has(token[0])) return !MODIFIER_END.has(token[2]);
  if (token.length >= 3 && SURNAMES2.has(token.slice(0, 2))) return true;
  return !PARTICLE_END.has(token[token.length - 1]);
}

/** 붙여 쓴 호칭: 홍길동님, 김○○님, 홍길동고객님, 최영희씨가 */
const NAME_HONORIFIC_ATTACHED = new RegExp(
  `${NAME_START}(${NAME})((?:고객님|고객|회원님|회원|승객님|승객|손님)(?!센터|응대|서비스|만족|의 소리)|님|씨(?=[가는를와도의께에]|이[^가-힣]|[^가-힣]|$))`, 'g');
/** 띄어 쓴 호칭: 홍길동 고객, 최영희 씨가, 홍길동 님 */
const NAME_HONORIFIC_SPACED = new RegExp(
  `${NAME_START}(${NAME})( (?:(?:고객님|고객|회원님|회원|승객님|승객|손님)(?!센터|응대|서비스|만족|의 소리)|님(?![가-힣])|씨(?=[가는를와도의께에]|이[^가-힣]|[^가-힣]|$)))`, 'g');
/** 이름 뒤에 올 수 있는 것: 낱말 끝 또는 서술 어미 */
const NAME_END = '(?=입니다|이에요|예요|이고|이며|이구요|이라고|라고|인데|이요|이라|이신|님|씨|[^가-힣○〇◯●*＊OX]|$)';
/** 표지 + 은/는/쌍점: 성함은 OOO, 이름: 홍길동 */
const NAME_LABEL_EXPLICIT = new RegExp(
  `((?<![가-힣\\[])(?:성함|이름|성명|예약자명|예약자|주문자명|주문자|수령인|수령자|구매자|대리인)(?:(?:은|는)\\s?|(?:은|는)?\\s?[:：]\\s?))(${NAME_SHORT})${NAME_END}`, 'g');
/** 표지 + 공백만: 예약자 이서인 (낱말이 이름으로 보일 때만) */
const NAME_LABEL_BARE = new RegExp(
  `((?<![가-힣\\[])(?:성함|성명|예약자명|예약자|주문자명|주문자|수령인|수령자|구매자|대리인) )(${NAME_SHORT})${NAME_END}`, 'g');
/** 자기소개: 저는 홍길동입니다 / 홍길동이라고 합니다 (낱말이 이름으로 보일 때만) */
const NAME_INTRO = new RegExp(`((?<![가-힣])(?:저는|전|제가) )(${NAME_SHORT})(?=입니다|이라고 합|라고 합)`, 'g');

function maskNames(text: string, hit: () => void): string {
  const T = MASK_TOKEN.name;
  let out = text.replace(NAME_HONORIFIC_SPACED, (m, name: string, tail: string) => {
    if (!looksLikeName(name)) return m;
    hit();
    return T + tail;
  });
  out = out.replace(NAME_HONORIFIC_ATTACHED, (m, name: string, tail: string) => {
    if (isStopWord(name)) return m;
    hit();
    return T + tail;
  });
  out = out.replace(NAME_LABEL_EXPLICIT, (m, label: string, name: string) => {
    if (isStopWord(name)) return m;
    hit();
    return label + T;
  });
  out = out.replace(NAME_LABEL_BARE, (m, label: string, name: string) => {
    if (!looksLikeName(name)) return m;
    hit();
    return label + T;
  });
  out = out.replace(NAME_INTRO, (m, lead: string, name: string) => {
    if (!looksLikeName(name)) return m;
    hit();
    return lead + T;
  });
  return out;
}

/** 글에서 개인정보를 가리고, 종류별로 가린 건수를 함께 돌려준다 */
export function maskPii(text: string): MaskResult {
  const counts = emptyMaskCounts();
  const sub = (s: string, re: RegExp, kind: MaskKind) =>
    s.replace(re, () => {
      counts[kind]++;
      return MASK_TOKEN[kind];
    });

  let out = String(text ?? '');
  out = sub(out, EMAIL, 'email');
  out = sub(out, RRN, 'rrn');
  out = sub(out, MOBILE, 'phone');
  out = sub(out, LANDLINE, 'phone');
  out = out.replace(BILL_LABELED, (_m, label: string) => {
    counts.bill++;
    return label + MASK_TOKEN.bill;
  });
  out = sub(out, CARD, 'card');
  out = sub(out, PASSPORT, 'passport');
  out = sub(out, BILL, 'bill');
  out = maskNames(out, () => void counts.name++);
  return { text: out, counts };
}
