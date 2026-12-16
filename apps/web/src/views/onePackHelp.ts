/**
 * "원패킹 분석이란?" 설명 카드(OnePackExplainer)의 문구와 펼침 기억 (phase 8 step 6).
 * 문구는 docs/explain/onepack-analysis.html 1부(그림 설명)를 줄인 것이고, 용어는 화면과 같은 ONEPACK_TERMS만 쓴다.
 * 펼침 상태는 서버 설정이 아니라 이 브라우저의 localStorage(`ax.onepackHelp`)에만 둔다.
 */
import { localStore } from '../motion/reduceMotion';
import { ONEPACK_TERMS } from './onePackText';

export const ONEPACK_HELP_KEY = 'ax.onepackHelp';

type HelpStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 펼쳐 둘까: 접어 둔 기록('0')이 있을 때만 접힘. 처음 방문 · 저장소 없음 · 읽기 실패는 펼침 */
export function readHelpOpen(storage: HelpStorage | null = localStore()): boolean {
  try {
    return storage?.getItem(ONEPACK_HELP_KEY) !== '0';
  } catch {
    return true;
  }
}

/** 접으면 '0', 펼치면 '1'. 저장하지 못해도 이번 창에서만 따른다 */
export function writeHelpOpen(open: boolean, storage: HelpStorage | null = localStore()): void {
  try {
    storage?.setItem(ONEPACK_HELP_KEY, open ? '1' : '0');
  } catch {
    /* noop */
  }
}

export type HelpLabel = { term: string; note: string };

/** 설명 카드의 그림 3장. text는 2~3문장, 추정 · 대용값은 그대로 밝힌다 */
export const HELP_FIGURES = {
  onePack: {
    title: '원패킹 — 한 번에 도착',
    text:
      '한 고객이 같은 출국일에 산 빌이 2건 이상일 때, 모든 빌이 같은 접수 시각(분 단위)에 인도장에 들어오면 원패킹입니다. ' +
      '고객은 창구에서 한 번에 받아 갑니다.',
  },
  split: {
    title: '분할 — 나뉘어 도착',
    text:
      '같은 고객의 빌이 두 번 이상으로 나뉘어 접수되면 분할입니다 (접수 시각이 1분만 달라도 분할). ' +
      '늦게 온 빌은 인도장에서 다시 합쳐야 하고, 고객은 기다리거나 다시 와야 하며 출국 전에 다 받지 못하면 미인도가 됩니다. ' +
      '이 화면은 분할 고객의 미인도가 더 많은지 비교하는 자료이며, 분할을 미인도의 원인으로 단정하지 않습니다.',
  },
  read: {
    title: '이 화면 숫자 읽는 법',
    text:
      `${ONEPACK_TERMS.lateBills}은 첫 회차보다 늦게 접수된 빌 수이며 실제로 합친 건수가 아닙니다. ` +
      `원패킹 vs 분할은 출국이 지났고 모든 빌이 접수된 고객만 비교하고, ${ONEPACK_TERMS.diff}의 ${ONEPACK_TERMS.interval}이 0을 걸치면 판정하지 않습니다. ` +
      `${ONEPACK_TERMS.workload}은 ${ONEPACK_TERMS.lateBills} × 건당 시간(설정의 임시값)으로 낸 추정입니다.`,
    labels: [
      { term: ONEPACK_TERMS.splitRate, note: '분할 고객 ÷ 대상 고객 (출국 전 고객 포함)' },
      { term: ONEPACK_TERMS.lateBills, note: '첫 회차보다 늦게 접수된 빌 — 실제로 합친 건수 아님' },
      { term: ONEPACK_TERMS.undeliveredRate, note: '빌이 한 건이라도 미인도인 고객 ÷ 고객' },
      { term: ONEPACK_TERMS.diff, note: `분할 − 원패킹, ${ONEPACK_TERMS.interval}(추정) · 0을 걸치면 판정 없음` },
      { term: ONEPACK_TERMS.partial, note: `비교 밖 (${ONEPACK_TERMS.noneReceived}도 따로) · 판정 없음` },
      { term: ONEPACK_TERMS.shortSample, note: '한 집단이라도 최소 고객 수(설정) 미만 — 차이를 숨김' },
      { term: ONEPACK_TERMS.workload, note: `${ONEPACK_TERMS.lateBills} × 건당 시간 — 추정, 잰 값 아님` },
    ] satisfies HelpLabel[],
  },
} as const;
