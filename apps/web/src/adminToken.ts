/**
 * 설정 변경 보호(ADR-007)용 관리 비밀번호.
 * 입력값은 sessionStorage에만 둔다 (탭을 닫으면 사라짐). 현장 PC는 여러 사람이 함께 쓰므로 localStorage에는 두지 않는다.
 * 값은 화면 · 로그에 남기지 않는다.
 */
import { ADMIN_TOKEN_HEADER } from '@ax/shared';

export const ADMIN_TOKEN_STORAGE_KEY = 'ax.adminToken';

type TokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const session = (): TokenStorage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

export function readAdminToken(storage: TokenStorage | null = session()): string | null {
  try {
    return storage?.getItem(ADMIN_TOKEN_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function writeAdminToken(token: string, storage: TokenStorage | null = session()): void {
  try {
    storage?.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
  } catch {
    /* 저장하지 못하면 다음 저장 때 다시 묻는다 */
  }
}

export function clearAdminToken(storage: TokenStorage | null = session()): void {
  try {
    storage?.removeItem(ADMIN_TOKEN_STORAGE_KEY);
  } catch {
    /* noop */
  }
}

export const adminHeaders = (token: string | null): Record<string, string> => (token ? { [ADMIN_TOKEN_HEADER]: token } : {});

/** 요청 머리말에 실을 수 있는 값인가 (ASCII 표시 문자와 공백). 한글 등은 머리말로 보낼 수 없으므로 서버 토큰과 같을 수 없다 */
export const isSendableToken = (token: string): boolean => /^[\x20-\x7e]+$/.test(token);

/** 서버가 401을 돌려줬을 때의 문구. sent: 비밀번호를 사용자가 입력해 보냈는가 */
export const tokenErrorText = (sent: boolean): string => (sent ? '관리 비밀번호가 맞지 않습니다' : '관리 비밀번호를 입력한 뒤 다시 저장하세요');
